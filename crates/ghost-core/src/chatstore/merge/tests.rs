use std::collections::BTreeMap;

use ghost_protocol::{NoticeLevel, PromptPart, ToolContent, ToolStatus};

use super::*;
use crate::chatstore::compact::reducer::{Transcript, reduce};
use crate::chatstore::compact::tests::{Timeline, call, delta, generate, row, update};
use crate::chatstore::test_support::{TestDb, event_row};
use crate::chatstore::{rows, steering};

/// So small that every merge takes many steps.
const TINY: Size = Size {
    rows: 4,
    bytes: 400,
    words: 40,
};

/// Pieces that fit such a step.
const SHORT: CompactLimits = CompactLimits {
    piece_bytes: 60,
    piece_rows: 3,
    ..CompactLimits::STANDARD
};

fn end_turns(db: &TestDb) {
    db.conn()
        .execute("UPDATE turns SET status='completed'", [])
        .expect("end");
}

fn planned(conn: &Connection, turn: &Turn, limits: &CompactLimits, size: Size) -> Vec<Step> {
    plan(conn, turn, limits, size, &[], &|_| Ok(())).expect("plan")
}

/// Merges a small turn that no page ever cut.
fn inline(
    conn: &Connection,
    chat_id: &str,
    turn_id: &str,
    limits: &CompactLimits,
    now: Millis,
) -> rusqlite::Result<bool> {
    super::inline(conn, chat_id, turn_id, limits, &Cuts::default(), now)
}

fn turn(chat: &str, id: &str) -> Turn {
    Turn {
        chat_id: chat.into(),
        id: id.into(),
    }
}

fn found(conn: &Connection, chat: &str) -> Vec<(String, String)> {
    conn.prepare("SELECT message_id, text FROM message_fts WHERE chat_id=?1 ORDER BY rowid")
        .expect("prepare")
        .query_map([chat], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("query")
        .collect::<rusqlite::Result<_>>()
        .expect("rows")
}

fn started(turn: &str) -> GhostEvent {
    GhostEvent::TurnStarted {
        turn_id: turn.into(),
        prompt_id: None,
        origin: None,
        sender: None,
    }
}

/// Merging changes a turn's rows once, leaves rows outside the turn alone and brings the messages
/// into the search index; an update to an earlier turn's tool stays an update.
#[test]
fn a_turn_is_merged_once_and_its_words_are_found() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    db.turn(&chat, "t1", 1, 0);
    db.turn(&chat, "t2", 2, 4);
    let mut late = update("t1.tool");
    late.status = Some(ToolStatus::Completed);
    let notice = GhostEvent::Notice {
        level: NoticeLevel::Info,
        message: "late".into(),
    };
    db.append(
        &chat,
        &[
            event_row(0, Some("t1"), &started("t1")),
            event_row(
                1,
                Some("t1"),
                &GhostEvent::ToolCall(call("t1.tool", "Build")),
            ),
            event_row(2, Some("t1"), &delta("t1.m1", "Building ")),
            event_row(3, Some("t1"), &delta("t1.m1", "now")),
            event_row(4, Some("t2"), &started("t2")),
            event_row(5, None, &notice),
            event_row(6, Some("t2"), &GhostEvent::ToolUpdate(late.clone())),
            event_row(7, Some("t2"), &GhostEvent::ToolUpdate(update("t1.tool"))),
        ],
    );
    end_turns(&db);
    let conn = db.conn();
    let numbers = |conn: &Connection| {
        conn.prepare("SELECT seq, rowid, id, created_at FROM events ORDER BY seq")
            .expect("prepare")
            .query_map([], |row| {
                Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?)))
            })
            .expect("query")
            .collect::<rusqlite::Result<BTreeMap<u32, (i64, String, i64)>>>()
            .expect("rows")
    };
    let before = numbers(conn);
    let limits = CompactLimits::STANDARD;
    assert!(inline(conn, &chat, "t2", &limits, 99).expect("merge"));
    assert!(
        !inline(conn, &chat, "t2", &limits, 99).expect("again"),
        "once"
    );
    assert!(inline(conn, &chat, "t1", &limits, 99).expect("t1"));
    let stored = db.events(&chat);
    let seqs: Vec<u32> = stored.iter().map(|(seq, _, _)| *seq).collect();
    assert_eq!(seqs, [0, 1, 2, 4, 5, 6]);
    assert_eq!(stored[2].2, delta("t1.m1", "Building now"));
    assert_eq!(stored[4], (5, None, notice));
    assert_eq!(
        stored[5].2,
        GhostEvent::ToolUpdate(late),
        "never a synthesized call"
    );
    for (seq, row) in numbers(conn) {
        assert_eq!(before[&seq], row, "row {seq} is changed where it stands");
    }
    assert_eq!(
        found(conn, &chat),
        [("t1.m1".to_owned(), "Building now".to_owned())]
    );
    assert!(waiting(conn).expect("waiting").is_empty());
    let last: Vec<u32> = conn
        .prepare("SELECT last_event_seq FROM turns ORDER BY seq")
        .expect("prepare")
        .query_map([], |row| row.get(0))
        .expect("query")
        .collect::<rusqlite::Result<_>>()
        .expect("rows");
    assert_eq!(last, [3, 7], "the highest row of each turn, merged or not");
}

/// A cut is remembered from the page to the merge, and no longer.
#[test]
fn a_cut_is_kept_until_its_turn_is_merged() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let conn = db.conn();
    for (ordinal, id) in ["waits", "merged", "gone"].into_iter().enumerate() {
        db.turn(&chat, id, ordinal as u32 + 1, ordinal as u32 * 10);
    }
    let cuts = Cuts::default();
    let page = |turn: Option<&str>, at: Option<u32>| HistoryPage {
        chat_id: chat.clone(),
        items: Vec::new(),
        has_more: true,
        before_seq: at,
        cut_turn_id: turn.map(str::to_owned),
        unsaved_from: None,
        skipped: 0,
        turn_agents: Vec::new(),
    };
    for (turn, at) in [("waits", 7), ("waits", 3), ("merged", 12), ("gone", 25)] {
        cuts.note(conn, &page(Some(turn), Some(at))).expect("note");
    }
    cuts.note(conn, &page(None, Some(1))).expect("no cut");
    assert_eq!(cuts.of("waits"), [3, 7]);
    assert_eq!(cuts.of("gone"), [25]);

    conn.execute("UPDATE turns SET compacted_at=1 WHERE id='merged'", [])
        .expect("merged");
    conn.execute("DELETE FROM turns WHERE id='gone'", [])
        .expect("gone");
    cuts.note(conn, &page(Some("merged"), Some(15)))
        .expect("note");
    assert_eq!(cuts.of("merged"), [12], "its rows stay as they are now");
    cuts.tidy(conn).expect("tidy");
    assert_eq!(cuts.of("waits"), [3, 7]);
    assert!(cuts.of("merged").is_empty() && cuts.of("gone").is_empty());
}

/// A turn that runs, one whose steering message is still on its way and one of a deleted chat are
/// left alone, however far a merge had come.
#[test]
fn only_an_ended_turn_of_a_living_chat_is_merged() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    db.turn(&chat, "t1", 1, 0);
    let rows: Vec<_> = (0..9)
        .map(|seq| event_row(seq, Some("t1"), &delta("t1.m1", "word ")))
        .collect();
    db.append(&chat, &rows);
    let conn = db.conn();
    let limits = CompactLimits::STANDARD;
    let untouched = |why: &str| {
        assert!(
            !inline(conn, &chat, "t1", &limits, 1).expect("merge"),
            "{why}"
        );
        assert!(waiting(conn).expect("waiting").is_empty(), "{why}");
        for step in planned(conn, &turn(&chat, "t1"), &SHORT, TINY) {
            assert!(
                !write(conn, &turn(&chat, "t1"), &step, 1).expect("step"),
                "{why}"
            );
        }
        assert_eq!(db.events(&chat).len(), 9, "{why}");
    };
    untouched("it runs");

    let begin = steering::Command::Begin {
        chat_id: chat.clone(),
        turn_id: "t1".into(),
        message_id: "m".into(),
        seq: 3,
        parts: vec![PromptPart::Text {
            text: "wait".into(),
        }],
    };
    steering::execute(conn, 1, &begin).expect("steer");
    end_turns(&db);
    untouched("its steering message is on its way");

    conn.execute("UPDATE steering_inputs SET state='accepted'", [])
        .expect("accepted");
    conn.execute("UPDATE chats SET deleted=1", [])
        .expect("delete");
    untouched("its chat is deleted");

    conn.execute("UPDATE chats SET deleted=0", [])
        .expect("back");
    assert_eq!(waiting(conn).expect("waiting"), [turn(&chat, "t1")]);
    assert!(inline(conn, &chat, "t1", &limits, 1).expect("merge"));
    assert_eq!(db.events(&chat).len(), 1);
}

/// What the writer's line takes at once has a bound in rows and in bytes.
#[test]
fn a_larger_turn_is_left_to_the_pass() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    db.turn(&chat, "t1", 1, 0);
    let rows: Vec<_> = (0..10)
        .map(|seq| event_row(seq, Some("t1"), &delta("t1.m1", "word ")))
        .collect();
    db.append(&chat, &rows);
    end_turns(&db);
    let limits = |inline_rows, inline_limit| CompactLimits {
        inline_rows,
        inline_limit,
        ..CompactLimits::STANDARD
    };
    for small in [limits(9, 1 << 20), limits(10, 100)] {
        assert!(!inline(db.conn(), &chat, "t1", &small, 1).expect("merge"));
        assert_eq!(db.events(&chat).len(), 10);
        assert_eq!(waiting(db.conn()).expect("waiting").len(), 1);
    }
    assert!(inline(db.conn(), &chat, "t1", &limits(10, 1 << 20), 1).expect("merge"));
    assert_eq!(db.events(&chat).len(), 1);
}

/// A turn over the merge limit keeps every row and gets only its words, each message cut to its
/// limit, however its rows fall into slices.
#[test]
fn a_turn_too_large_to_merge_keeps_its_rows_and_its_words_are_found() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    db.turn(&chat, "t1", 1, 0);
    let rows: Vec<_> = (0..40)
        .map(|seq| event_row(seq, Some("t1"), &delta("t1.m1", &"z".repeat(100))))
        .collect();
    db.append(&chat, &rows);
    end_turns(&db);
    let limits = CompactLimits {
        merge_limit: 2_000,
        fts_bytes: 250,
        ..CompactLimits::STANDARD
    };
    let conn = db.conn();
    let whole = words(conn, "t1", &limits, usize::MAX, &|_| panic!("no rest")).expect("words");
    for slice in [1, 700] {
        let rests = std::cell::Cell::new(0);
        let sliced = words(conn, "t1", &limits, slice, &|_| {
            rests.set(rests.get() + 1);
            Ok(())
        });
        assert_eq!(sliced.expect("words"), whole);
        assert!(rests.get() >= 5, "{} rests", rests.get());
    }
    merge(conn, &chat, "t1", &limits);
    assert_eq!(db.events(&chat).len(), 40, "not merged");
    assert_eq!(found(conn, &chat), [("t1.m1".to_owned(), "z".repeat(250))]);
    assert!(waiting(conn).expect("waiting").is_empty());
}

/// A step's room holds for every step, except for a single row or a single text larger than it.
#[test]
fn a_step_stays_within_its_room() {
    for seed in 1..=200u64 {
        let timeline = generate(seed);
        for id in &timeline.turns {
            let all = tagged(&timeline, id);
            let size_of: BTreeMap<u32, usize> = all
                .iter()
                .map(|(seq, event)| (*seq, row(*seq, event).payload.len()))
                .collect();
            let rows = all.iter().map(|(seq, event)| row(*seq, event)).collect();
            for step in steps(compact(id, rows, &SHORT, &[]).rows, TINY) {
                let Step::Rows { put, gone } = &step else {
                    panic!("only rows here");
                };
                let rows = put.len() + gone.len();
                let bytes = put.iter().map(|row| row.payload.len()).sum::<usize>()
                    + gone.iter().map(|seq| size_of[seq]).sum::<usize>();
                assert!(rows > 0 && rows <= TINY.rows, "seed {seed}: {rows} rows");
                assert!(
                    bytes as u64 <= TINY.bytes || rows == 1 || put.iter().all(|row| row.sum),
                    "seed {seed}: {bytes} bytes in {rows} rows"
                );
            }
        }
    }
}

fn tagged(timeline: &Timeline, id: &str) -> Vec<(u32, GhostEvent)> {
    timeline
        .events
        .iter()
        .filter(|(_, tag, _)| tag.as_deref() == Some(id))
        .map(|(seq, _, event)| (*seq, event.clone()))
        .collect()
}

/// Whatever step a merge stops after, the chat reads as it did before; and at the end the rows are
/// exactly the merged ones.
#[test]
fn a_chat_reads_the_same_after_every_step() {
    let mut taken = 0;
    for seed in 1..=400u64 {
        let timeline = generate(seed);
        let mut stored: BTreeMap<u32, GhostEvent> = timeline
            .events
            .iter()
            .map(|(seq, _, event)| (*seq, event.clone()))
            .collect();
        let live = reduce(stored.values());
        for id in &timeline.turns {
            let rows: Vec<InRow> = tagged(&timeline, id)
                .iter()
                .map(|(seq, event)| row(*seq, event))
                .collect();
            let merged = compact(id, rows.clone(), &SHORT, &[]).rows;
            // Every row is kept or has its part taken, exactly once.
            let mut all: Vec<u32> = merged
                .iter()
                .flat_map(|row| {
                    std::iter::once(row.seq).chain(row.takes.iter().map(|(seq, _)| *seq))
                })
                .collect();
            all.sort_unstable();
            assert_eq!(
                all,
                rows.iter().map(|row| row.seq).collect::<Vec<_>>(),
                "seed {seed}"
            );
            for step in steps(merged.clone(), TINY) {
                let Step::Rows { put, gone } = step else {
                    panic!("only rows here");
                };
                for row in put {
                    let event = serde_json::from_str(&row.payload).expect("parses");
                    assert!(stored.insert(row.seq, event).is_some(), "seed {seed}");
                }
                for seq in gone {
                    assert!(stored.remove(&seq).is_some(), "seed {seed}");
                }
                assert_eq!(reduce(stored.values()), live, "seed {seed}, {id}");
                taken += 1;
            }
            for row in merged {
                assert_eq!(
                    stored[&row.seq],
                    serde_json::from_str(&row.payload).expect("parses"),
                    "seed {seed}: row {}",
                    row.seq
                );
            }
        }
    }
    assert!(taken > 1_000, "only {taken} steps");
}

/// A merge that was stopped after any step goes on from what is there: nothing is lost, and no
/// message comes into the search index twice.
#[test]
fn a_merge_that_was_stopped_goes_on() {
    for seed in 1..=30u64 {
        let timeline = generate(seed);
        let db = TestDb::new();
        let chat = db.chat("/work");
        for (ordinal, id) in timeline.turns.iter().enumerate() {
            let first = tagged(&timeline, id)[0].0;
            db.turn(&chat, id, ordinal as u32 + 1, first);
        }
        let rows: Vec<_> = timeline
            .events
            .iter()
            .map(|(seq, tag, event)| event_row(*seq, tag.as_deref(), event))
            .collect();
        db.append(&chat, &rows);
        end_turns(&db);
        let conn = db.conn();
        let read = || -> Transcript {
            let events = db.events(&chat);
            reduce(events.iter().map(|(_, _, event)| event))
        };
        let live = read();
        let mut said: Vec<(String, String)> = Vec::new();
        for id in &timeline.turns {
            let rows = tagged(&timeline, id);
            let rows = rows.iter().map(|(seq, event)| row(*seq, event)).collect();
            said.extend(
                compact(id, rows, &SHORT, &[])
                    .fts
                    .into_iter()
                    .filter(|row| !row.text.is_empty())
                    .map(|row| (row.message_id, row.text)),
            );
            // Stopped after one step, then after two of the new plan, and so on.
            let mut stop = 1;
            loop {
                let steps = planned(conn, &turn(&chat, id), &SHORT, TINY);
                let ends = steps.len() <= stop;
                for step in steps.iter().take(stop) {
                    assert!(write(conn, &turn(&chat, id), step, 9).expect("step"));
                    assert_eq!(read(), live, "seed {seed}, {id}");
                }
                if ends {
                    break;
                }
                stop += 1;
            }
        }
        assert!(waiting(conn).expect("waiting").is_empty());
        let mut there = found(conn, &chat);
        there.sort_unstable();
        said.sort_unstable();
        assert_eq!(there, said, "seed {seed}");
    }
}

/// A merged row names what the rows it takes in named, though it stands where the question about
/// old files has passed already. So whoever writes it notes the files.
#[test]
fn a_file_that_only_a_merged_row_names_is_noted() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    db.turn(&chat, "t1", 1, 0);
    let file = "ab".repeat(32);
    let mut done = update("t1.tool");
    done.status = Some(ToolStatus::Completed);
    done.content = Some(vec![ToolContent::Text {
        text: "cut".into(),
        truncated: Some(ghost_protocol::Truncation {
            total_bytes: 9,
            blob: Some(file.clone()),
        }),
    }]);
    db.append(
        &chat,
        &[
            event_row(0, Some("t1"), &GhostEvent::ToolCall(call("t1.tool", "Run"))),
            event_row(1, Some("t1"), &GhostEvent::ToolUpdate(done)),
        ],
    );
    end_turns(&db);
    let conn = db.conn();
    rows::insert_attachment(conn, &file, "text/plain", 1, 1).expect("file");
    let noted = |state: Option<i64>| {
        conn.execute("UPDATE attachments SET tool_blob=?1", [state])
            .expect("state");
    };
    noted(Some(2));
    merge(conn, &chat, "t1", &CompactLimits::STANDARD);
    assert_eq!(db.events(&chat).len(), 1);
    let state: Option<i64> = conn
        .query_row("SELECT tool_blob FROM attachments", [], |row| row.get(0))
        .expect("file");
    assert_eq!(state, Some(1));
}

/// The rows a merged one takes in never go without it.
#[test]
fn a_step_whose_row_is_gone_changes_nothing() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    db.turn(&chat, "t1", 1, 0);
    let rows: Vec<_> = (0..3)
        .map(|seq| event_row(seq, Some("t1"), &delta("t1.m1", "word ")))
        .collect();
    db.append(&chat, &rows);
    end_turns(&db);
    let conn = db.conn();
    let steps = planned(conn, &turn(&chat, "t1"), &SHORT, TINY);
    conn.execute("DELETE FROM events WHERE seq=0", [])
        .expect("gone");
    let tx = conn.unchecked_transaction().expect("begin");
    assert!(write(&tx, &turn(&chat, "t1"), &steps[0], 1).is_err());
    drop(tx);
    assert_eq!(db.events(&chat).len(), 2);
}
