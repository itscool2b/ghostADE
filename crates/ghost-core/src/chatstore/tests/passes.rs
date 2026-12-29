//! What the store does by itself, through a store as Ghost runs it: beside whoever works with it,
//! across a restart, and in the middle of what somebody reads.

use std::collections::BTreeMap;

use ghost_protocol::session::HistoryItem;

use super::*;
use crate::chatstore::retention::{Action, Candidate};
use crate::chatstore::test_support::queries;
use crate::chatstore::workspace_removal::{Command, Reply};

/// The passes run at once.
const AT_ONCE: WriterConfig = WriterConfig {
    background: true,
    settle_after: Duration::ZERO,
    ..WriterConfig::STANDARD
};

/// What two agents say in turn `t` at the same time, a kilobyte at a time.
fn said(seq: u32) -> GhostEvent {
    GhostEvent::MessageDelta {
        message_id: format!("t.m{}", seq % 2),
        text: format!("{seq} {}", "streamed ".repeat(110)),
    }
}

/// A running turn `t` with `pieces` rows of [`said`].
async fn long_turn(store: &ChatStore, pieces: u32) -> String {
    let chat = new_chat(store).await.id;
    on_store(store, {
        let chat = chat.clone();
        move |conn| {
            conn.execute(
                "INSERT INTO turns (id, chat_id, seq, status, started_at, device_id, first_event_seq) \
                 VALUES ('t', ?1, 1, 'running', 1, 'dev', 0)",
                [&chat],
            )
            .expect("turn");
            let rows: Vec<EventRow> = (0..pieces)
                .map(|seq| event_row(seq, Some("t"), &said(seq)))
                .collect();
            rows::append_events(conn, "dev", &chat, &rows).expect("events");
        }
    })
    .await;
    chat
}

async fn end_turn(store: &ChatStore) {
    on_store(store, |conn| {
        conn.execute("UPDATE turns SET status='completed' WHERE id='t'", [])
            .expect("end");
    })
    .await;
}

fn texts<'a>(events: impl IntoIterator<Item = &'a GhostEvent>) -> BTreeMap<String, String> {
    let mut texts: BTreeMap<String, String> = BTreeMap::new();
    for event in events {
        if let GhostEvent::MessageDelta { message_id, text } = event {
            texts.entry(message_id.clone()).or_default().push_str(text);
        }
    }
    texts
}

/// Somebody opens a chat in the middle of a long turn, scrolls up once while it runs, and again
/// when it has ended and is merged. What comes then goes up to what they have and no further,
/// whether the turn is merged in the writer's line or beside it.
#[tokio::test]
async fn what_comes_before_a_cut_says_nothing_twice() {
    const PIECES: u32 = 220;
    for inline in [true, false] {
        let compact = compact::CompactLimits {
            inline_limit: if inline { u64::MAX } else { 1 },
            ..compact::CompactLimits::STANDARD
        };
        let fixture = start(WriterConfig { compact, ..AT_ONCE });
        let store = &fixture.store;
        let chat = long_turn(store, PIECES).await;

        let opened = store
            .read_saved_page(&chat, PIECES, 64 * 1024)
            .await
            .expect("page");
        assert_eq!(opened.cut_turn_id.as_deref(), Some("t"));
        let (reply, answer) = oneshot::channel();
        let before_seq = opened.before_seq.expect("cursor");
        let read = Op::ReadPage {
            chat_id: chat.clone(),
            before_seq,
            max_bytes: 64 * 1024,
            reply,
        };
        send(store, read).await;
        let scrolled = answer.await.expect("answer").expect("page");
        assert_eq!(scrolled.cut_turn_id.as_deref(), Some("t"));

        end_turn(store).await;
        let merge = Op::CompactTurn {
            chat_id: chat.clone(),
            turn_id: "t".into(),
        };
        send(store, merge).await;
        let rows = compacted(store).await;
        assert!(rows <= 8, "{rows} rows after merging");

        let mut held: Vec<HistoryItem> = [scrolled.items, opened.items].concat();
        let mut cursor = scrolled.before_seq;
        while let Some(before) = cursor {
            let earlier = page(store, &chat, before).await;
            assert!(earlier.items.iter().all(|item| item.seq < before));
            cursor = earlier.before_seq.filter(|_| earlier.has_more);
            held.splice(0..0, earlier.items);
        }
        let whole: Vec<GhostEvent> = (0..PIECES).map(said).collect();
        assert_eq!(
            texts(held.iter().map(|item| &item.event)),
            texts(&whole),
            "merged {}",
            if inline { "in the line" } else { "beside it" }
        );
        assert!(store.shutdown(Duration::from_secs(10)).await);
    }
}

/// A page that is cut after a merge was worked out has the merge worked out again: the step that
/// comes too late changes nothing.
#[tokio::test]
async fn a_merge_that_does_not_know_a_cut_is_not_written() {
    let fixture = start(WriterConfig::STANDARD);
    let store = &fixture.store;
    let chat = long_turn(store, 100).await;
    end_turn(store).await;
    let step = |cuts: Vec<u32>| {
        let turn = merge::Turn {
            chat_id: chat.clone(),
            id: "t".into(),
        };
        let step = merge::Step::Done {
            words: Vec::new(),
            last: Some(99),
        };
        let (reply, answer) = oneshot::channel();
        let request = Request::Merge {
            turn,
            step,
            cuts,
            reply,
        };
        async move {
            store.enqueue(1, request).await.expect("in line");
            answer.await.expect("answer").expect("step")
        }
    };
    let opened = store
        .read_saved_page(&chat, 100, 64 * 1024)
        .await
        .expect("page");
    let cut = opened.before_seq.expect("cursor");
    assert_eq!(step(Vec::new()).await, merge::Went::Cut);
    assert_eq!(step(vec![cut]).await, merge::Went::On);
    assert_eq!(step(vec![cut]).await, merge::Went::Over, "it is merged now");
    assert!(store.shutdown(Duration::from_secs(10)).await);
}

/// How many rows each of the tables that a chat fills still has of these chats.
async fn left_of(store: &ChatStore, chats: &[String]) -> i64 {
    let chats = serde_json::to_string(chats).expect("json");
    on_store(store, move |conn| {
        [
            "events",
            "turns",
            "steering_inputs",
            "agent_sessions",
            "message_fts",
            "composer_attachments",
        ]
        .iter()
        .map(|table| {
            conn.query_row(
                &format!(
                    "SELECT count(*) FROM {table} \
                     WHERE chat_id IN (SELECT value FROM json_each(?1))"
                ),
                [&chats],
                |row| row.get::<_, i64>(0),
            )
            .expect("count")
        })
        .sum()
    })
    .await
}

/// Deleting a chat takes a moment, and what it held goes in the background: whatever is asked of
/// the store meanwhile is answered in between, closing waits for none of it, and the next start goes
/// on where this one stopped. Nobody else's chat loses anything.
#[tokio::test(flavor = "multi_thread")]
async fn deleted_chats_go_while_everybody_else_works() {
    const DELETED: usize = 5;
    const ROWS: u32 = 20_000;
    let dir = tempfile::tempdir().expect("tempdir");
    let names: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let made = Arc::clone(&names);
    // Attached by one chat each, by two, and by one while a message of another names it.
    let (own, shared, named) = ("aa".repeat(32), "bb".repeat(32), "cc".repeat(32));
    let files = [own.clone(), shared.clone(), named.clone()];
    let fixture = start_in(dir, AT_ONCE, |store| {
        let conn = store.conn();
        for chat in 0..=DELETED {
            let id = interrupted_turn_in(store, &format!("t{chat}"));
            conn.execute(
                "WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i + 1 FROM n WHERE i < ?3) \
                 INSERT INTO events (id, chat_id, turn_id, seq, kind, payload, created_at, device_id) \
                 SELECT ?1 || '-' || i, ?1, ?2, i, 'notice', \
                     '{\"type\":\"notice\",\"level\":\"info\",\"message\":\"m\"}', 1, 'dev' FROM n",
                params![id, format!("t{chat}"), ROWS],
            )
            .expect("events");
            conn.execute(
                "UPDATE turns SET status='completed', compacted_at=1 WHERE chat_id=?1",
                [&id],
            )
            .expect("merged");
            conn.execute(
                "INSERT INTO message_fts (chat_id, message_id, text) VALUES (?1, 'm', 'findable')",
                [&id],
            )
            .expect("words");
            made.lock().expect("names").push(id);
        }
        let made = made.lock().expect("names");
        conn.execute(
            "UPDATE chats SET archived=1, updated_at=7 WHERE id<>?1",
            [&made[DELETED]],
        )
        .expect("archive");
        for file in &files {
            rows::insert_attachment(conn, file, "text/plain", 1, 1).expect("file");
        }
        for (place, (chat, file)) in [(0, &own), (1, &shared), (DELETED, &shared), (2, &named)]
            .into_iter()
            .enumerate()
        {
            conn.execute(
                "INSERT INTO composer_attachments \
                     (id, chat_id, sha256, display_name, mime, byte_length, created_at) \
                 VALUES (?1, ?2, ?3, 'f', 'text/plain', 1, 1)",
                params![format!("a{place}"), made[chat], file],
            )
            .expect("attach");
        }
        let names_it = GhostEvent::Notice {
            level: NoticeLevel::Info,
            message: format!("see {named}"),
        };
        rows::append_events(
            conn,
            "dev",
            &made[DELETED],
            &[event_row(ROWS + 1, None, &names_it)],
        )
        .expect("a message that names a file");
        // As a file from a version that did not note whether a message uses it.
        conn.execute("UPDATE attachments SET tool_blob=NULL", [])
            .expect("not noted");
    });
    let folder = fixture.profile.attachments_dir();
    let on_disk = |file: &str| folder.join(file);
    std::fs::create_dir_all(&folder).expect("folder");
    for file in &files {
        std::fs::write(on_disk(file), b"x").expect("file");
    }
    let mut chats = names.lock().expect("names").clone();
    let living = chats.pop().expect("one stays");
    let store = &fixture.store;
    let kept = left_of(store, std::slice::from_ref(&living)).await;
    for id in &chats {
        let candidate = Candidate {
            id: id.clone(),
            updated_at: 7,
            action: Action::Manual,
        };
        let expected_loads = store.chat_load_count(id);
        let deleted = store
            .workspace_removal(Command::Retain {
                candidate,
                policy: None,
                expected_loads,
            })
            .await
            .expect("delete");
        assert!(matches!(deleted, Reply::Changed(true)));
    }
    let mut answered = 0;
    while answered < 20 {
        assert_eq!(store.chats().await.expect("chats").len(), 1);
        let page = page(store, &living, ROWS + 2).await;
        assert!(!page.items.is_empty());
        answered += 1;
    }
    let left = left_of(store, &chats).await;
    assert!(left > 1_000, "{left} rows left: too few to stop in between");
    assert!(store.shutdown(Duration::from_secs(20)).await);
    let Fixture {
        _dir: dir,
        profile,
        store,
    } = fixture;
    drop(store);
    let (reopened, info) = Store::open(&profile).expect("reopen");
    assert!(
        !info.unclean_shutdown,
        "closing did not wait, and lost nothing"
    );
    drop(reopened);

    let fixture = start_in(dir, AT_ONCE, |_| {});
    let store = &fixture.store;
    let until = std::time::Instant::now() + Duration::from_secs(120);
    let settled = || {
        on_store(store, |conn| {
            conn.query_row(
                "SELECT count(*) FROM pending_attachment_cleanup",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("waiting files")
        })
    };
    while left_of(store, &chats).await > 0 || settled().await > 0 {
        assert!(std::time::Instant::now() < until, "it never ended");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(left_of(store, std::slice::from_ref(&living)).await, kept);
    assert_eq!(
        files.map(|file| on_disk(&file).is_file()),
        [false, true, true],
        "only what nothing uses any more is gone"
    );
    assert_eq!(store.chats().await.expect("chats").len(), 1);
    assert!(store.shutdown(Duration::from_secs(20)).await);
}

/// Three chats with `rows` messages each, more than a page holds, as many files, and a quarter as
/// many turns, line edits and texts to search. One is open, one is to be deleted, and in one an
/// agent was at work when Ghost went away. What Ghost still has to do for them is as much whatever
/// `rows` is. Returns the first two.
fn years(store: &Store, rows: u32) -> [String; 2] {
    let conn = store.conn();
    let run = |sql: &str, params: &[&dyn rusqlite::ToSql]| {
        let up_to = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)";
        conn.execute(&format!("{up_to} {sql}"), params)
            .unwrap_or_else(|error| panic!("{sql}: {error}"))
    };
    let chats = ["open", "old", "gone"].map(|turn| {
        let chat = interrupted_turn_in(store, turn);
        run(
            "INSERT INTO turns (id, chat_id, seq, status, started_at, device_id, first_event_seq, \
                 edits_counted_at) \
             SELECT ?3 || i, ?2, 10 + i, 'completed', 1, 'dev', 96 + 4 * i, 1 FROM n",
            &[&(rows / 4), &chat, &turn],
        );
        run(
            "INSERT INTO events (id, chat_id, turn_id, seq, kind, payload, created_at, device_id) \
             SELECT ?2 || '-' || i, ?2, ?3 || ((i + 3) / 4), 100 + i, 'notice', \
                 '{\"type\":\"notice\",\"level\":\"info\",\"message\":\"' || printf('%.300c', 'm') || '\"}', \
                 1, 'dev' FROM n",
            &[&rows, &chat, &turn],
        );
        run(
            "INSERT INTO message_fts (chat_id, message_id, text) \
             SELECT ?2, ?3 || i, printf('word%06d', i) FROM n",
            &[&(rows / 4), &chat, &turn],
        );
        run(
            "INSERT INTO line_edits (turn_id, chat_id, agent, at, lines) \
             SELECT ?3 || i, ?2, 'mock', i, 1 FROM n",
            &[&(rows / 4), &chat, &turn],
        );
        run(
            "INSERT INTO steering_inputs \
                 (message_id, chat_id, turn_id, seq, parts_json, state, created_at, updated_at) \
             SELECT ?3 || i, ?2, ?3, i, '[]', 'accepted', 1, 1 FROM n",
            &[&300, &chat, &turn],
        );
        chat
    });
    run(
        "INSERT INTO attachments (sha256, mime, size, created_at, tool_blob) \
         SELECT printf('%064x', i), 'text/plain', 1, 1, CASE i % 3 WHEN 0 THEN NULL ELSE 1 END FROM n",
        &[&rows],
    );
    let [open, old, gone] = chats;
    // Files the old chat attached, from before Ghost noted what uses one.
    run(
        "INSERT INTO composer_attachments (id, chat_id, sha256, display_name, mime, byte_length, created_at) \
         SELECT 'a' || i, ?2, printf('%064x', i * 3), 'f', 'text/plain', 1, 1 FROM n",
        &[&30, &old],
    );
    conn.execute_batch(&format!(
        "UPDATE turns SET status='completed', compacted_at=1; \
         UPDATE chats SET archived=1, updated_at=7 WHERE id='{old}'; \
         INSERT INTO turns (id, chat_id, seq, status, started_at, device_id, first_event_seq) VALUES \
             ('t', '{open}', 2, 'completed', 2, 'dev', {next}), \
             ('cut off', '{gone}', 2, 'running', 2, 'dev', {next});",
        next = rows + 200,
    ))
    .expect("turns");
    // An ended turn too large to merge in the line, and one Ghost was closed in.
    for (chat, turn, pieces) in [(&open, "t", 900), (&gone, "cut off", 200)] {
        let pieces: Vec<EventRow> = (0..pieces)
            .map(|seq| event_row(rows + 200 + seq, Some(turn), &said(seq)))
            .collect();
        rows::append_events(conn, "dev", chat, &pieces).expect("pieces");
    }
    [open, old]
}

/// Has the store do everything it does by itself, and what using a chat asks of it, after [`years`]
/// of work. Returns the most steps SQLite took for one piece of each kind of work in the line.
async fn costs(rows: u32) -> BTreeMap<&'static str, queries::Cost> {
    let mut chats = None;
    // What opening and reading a chat costs goes by whether its long turn was merged by then. The
    // passes come to that at a moment of their own, so they begin once it was read: unmerged, which
    // costs the most, in every store.
    let later = WriterConfig {
        background: false,
        ..AT_ONCE
    };
    let fixture = start_in(tempfile::tempdir().expect("tempdir"), later, |store| {
        chats = Some(years(store, rows));
    });
    let [open, old] = chats.expect("chats");
    let store = &fixture.store;
    let next = rows + 2_000;

    let policy = crate::chatstore::retention::Policy::from(
        &crate::onboarding::GeneralPreferences::default(),
    );
    let due = store.workspace_removal(Command::Due(policy)).await;
    assert!(matches!(due, Ok(Reply::Due(_))));
    let delete = Command::Retain {
        candidate: Candidate {
            id: old.clone(),
            updated_at: 7,
            action: Action::Manual,
        },
        policy: None,
        expected_loads: store.chat_load_count(&old),
    };
    let deleted = store.workspace_removal(delete).await.expect("delete");
    assert!(matches!(deleted, Reply::Changed(true)));

    assert_eq!(store.chats().await.expect("chats").len(), 2);
    let everything = ghost_protocol::workspace::WorkspaceFilter::default();
    let snapshot = crate::chatstore::organization::OrganizationCommand::Snapshot(everything);
    store.organize(snapshot).await.expect("the sidebar");
    let load = store.load_chat(&open).await.expect("open");
    page(store, &open, load.next_seq).await;
    store
        .read_saved_page(&open, rows / 2, 64 * 1024)
        .await
        .expect("scroll up");
    let found = store.search("word000007".into(), false).await;
    assert!(!found.expect("search").chats.is_empty());
    store.begin_passes();
    let indexes = Work::Request(Request::EnsureIndexes);
    store.shared.push(indexes, None);
    let begun = TurnRow {
        continuation_prefix: None,
        checkpoint_ref: None,
        parts: Vec::new(),
        id: "new".into(),
        chat_id: open.clone(),
        agent_session_id: None,
        ordinal: 3,
        prompt_id: "p".into(),
        first_event_seq: next,
        started_at: 3,
    };
    let pieces = |from: u32| -> Vec<EventRow> {
        (from..from + 100)
            .map(|seq| event_row(seq, Some("new"), &said(seq)))
            .collect()
    };
    let ended = TurnEnd {
        turn_id: "new".into(),
        status: TurnStatus::Completed,
        stop_reason: ghost_protocol::StopReason::EndTurn,
        ended_at: 4,
        last_event_seq: next + 199,
    };
    for op in [
        Op::BeginTurn {
            turn: begun,
            rows: pieces(next),
        },
        Op::AppendEvents {
            chat_id: open.clone(),
            rows: pieces(next + 100),
        },
        Op::PutBlob {
            sha256: "ab".repeat(32),
            mime: "text/plain".into(),
            bytes: Arc::from(&b"written by a tool"[..]),
        },
        Op::EndTurn(ended),
        Op::CompactTurn {
            chat_id: open.clone(),
            turn_id: "new".into(),
        },
    ] {
        send(store, op).await;
    }
    store.line_edits(i64::from(rows)).await.expect("line edits");

    compacted(store).await;
    let until = std::time::Instant::now() + Duration::from_secs(120);
    loop {
        let waiting: i64 = on_store(store, |conn| {
            conn.query_row(
                "SELECT (SELECT count(*) FROM pending_attachment_cleanup) \
                 + (SELECT count(*) FROM turns WHERE status<>'running' AND compacted_at IS NULL)",
                [],
                |row| row.get(0),
            )
            .expect("waiting")
        })
        .await;
        if waiting == 0 && left_of(store, std::slice::from_ref(&old)).await == 0 {
            break;
        }
        assert!(std::time::Instant::now() < until, "it never ended");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(store.shutdown(Duration::from_secs(20)).await);
    let costs = store.shared.costs.lock().expect("costs");
    costs.clone()
}

/// Whoever types waits in the same line as what Ghost does by itself, so none of that may take
/// longer because there is more in the store.
#[tokio::test(flavor = "multi_thread")]
async fn nothing_takes_longer_in_a_store_with_years_of_work() {
    let small = costs(2_000).await;
    let large = costs(16_000).await;
    for work in [
        "recovery",
        "ensure_indexes",
        "workspace removal",
        "unlist_chat",
        "purge_chat",
        "ask_for_files",
        "files_used",
        "files_unused",
        "files_answered",
        "remove_files",
        "merge_rows",
        "merge_done",
        "load_chat",
        "read_page",
        "saved_page",
        "append_events",
        "compact_turn",
        "save_line_edits",
    ] {
        assert!(small.contains_key(work), "{work} did not run: {small:#?}");
    }
    let longer: Vec<_> = large
        .iter()
        .map(|(work, cost)| {
            (
                work,
                small.get(work).cloned().unwrap_or_default().steps,
                cost,
            )
        })
        .filter(|(_, before, cost)| {
            cost.steps > before + before / 4 + 500 || cost.steps + cost.index / 10 > 100_000
        })
        .collect();
    assert!(
        longer.is_empty(),
        "steps in a small store, and with eight times as much in it: {longer:#?}\nall: {large:#?}"
    );
}
