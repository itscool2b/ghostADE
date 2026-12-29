use std::collections::BTreeSet;
use std::slice::from_ref;

use ghost_protocol::GhostEvent;

use super::*;
use crate::chatstore::retention::{self, Action, Candidate};
use crate::chatstore::rows;
use crate::chatstore::test_support::{TestDb, event_row};

/// Deletes a chat as the person does, from the archive.
fn delete(db: &TestDb, chat: &str) {
    let conn = db.conn();
    conn.execute("UPDATE chats SET archived=1 WHERE id=?1", [chat])
        .expect("archive");
    let updated_at = conn
        .query_row("SELECT updated_at FROM chats WHERE id=?1", [chat], |row| {
            row.get(0)
        })
        .expect("chat");
    let candidate = Candidate {
        id: chat.into(),
        updated_at,
        action: Action::Manual,
    };
    let tx = conn.unchecked_transaction().expect("begin");
    assert!(retention::apply(&tx, "dev", 9, &candidate, None).expect("apply"));
    tx.commit().expect("commit");
}

fn run(conn: &Connection, files: &Attachments, step: &Step) -> Done {
    let tx = conn.unchecked_transaction().expect("begin");
    let done = execute(&tx, files, "dev", 1, step).expect("step");
    tx.commit().expect("commit");
    done
}

/// The question, asked on one connection: `slice` bytes of messages at a time.
fn ask(conn: &Connection, files: &Attachments, slice: usize) {
    let Some(question) = question(conn, "dev").expect("question") else {
        return;
    };
    let asking = |names: &[String]| Step::Ask {
        files: names.to_vec(),
    };
    run(conn, files, &asking(&question.new));
    let names = [question.asked, question.new].concat();
    let mut search = Search::new(&names, question.owners, question.place.unwrap_or(START));
    loop {
        let (found, end) = search.read(conn, slice).expect("read");
        run(
            conn,
            files,
            &Step::Used {
                files: found,
                place: Some(search.place.clone()),
            },
        );
        if end {
            break;
        }
    }
    run(
        conn,
        files,
        &Step::Unused {
            files: search.unused(),
        },
    );
    run(conn, files, &Step::Answered);
}

fn purge_all(conn: &Connection, files: &Attachments) {
    for chat_id in remains(conn).expect("remains") {
        for step in unlisting(conn, &chat_id).expect("unlisting") {
            run(conn, files, &step);
        }
        let step = Step::Purge { chat_id };
        while run(conn, files, &step) == Done::More {}
    }
}

fn remove_all(conn: &Connection, files: &Attachments) {
    let step = Step::Remove {
        files: removable(conn).expect("removable"),
    };
    assert_eq!(run(conn, files, &step), Done::All);
}

/// One whole round on one connection, as [`Upkeep::tidy`] sends it.
pub(crate) fn tidy(conn: &Connection, files: &Attachments) {
    purge_all(conn, files);
    remove_all(conn, files);
    ask(conn, files, SLICE_BYTES);
    remove_all(conn, files);
}

/// The tables that still hold rows of a chat, with how many, the chat itself aside.
fn left_of(conn: &Connection, chat: &str) -> Vec<(String, i64)> {
    conn.prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' \
         AND EXISTS(SELECT 1 FROM pragma_table_info(sqlite_schema.name) WHERE name='chat_id') \
         ORDER BY name",
    )
    .expect("tables")
    .query_map([], |row| row.get::<_, String>(0))
    .expect("tables")
    .map(|table| {
        let table = table.expect("table");
        let count = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE chat_id=?1"),
                [chat],
                |row| row.get(0),
            )
            .expect("count");
        (table, count)
    })
    .filter(|(_, count)| *count > 0)
    .collect()
}

fn delta(text: &str) -> GhostEvent {
    GhostEvent::MessageDelta {
        message_id: "m".into(),
        text: text.into(),
    }
}

/// A chat with `turns` finished turns of `rows` messages each, and something in every other table a
/// chat fills.
fn full_chat(db: &TestDb, name: &str, turns: u32, rows: u32) -> String {
    let chat = db.chat(&format!("/{name}"));
    let conn = db.conn();
    conn.execute(
        "INSERT INTO agent_sessions(id,chat_id,agent_id,host,cwd,created_at,updated_at,device_id) \
         VALUES(?1,?2,'mock','{\"type\":\"native\"}','/',1,1,'dev')",
        params![format!("{name}-session"), chat],
    )
    .expect("session");
    let mut seq = 0;
    for ordinal in 1..=turns {
        let turn = format!("{name}-{ordinal}");
        db.turn(&chat, &turn, ordinal, seq);
        let events: Vec<_> = (0..rows)
            .map(|row| event_row(seq + row, Some(&turn), &delta(&"x".repeat(100))))
            .collect();
        db.append(&chat, &events);
        seq += rows;
        conn.execute(
            "UPDATE turns SET status='completed',compacted_at=1,agent_session_id=?2 WHERE id=?1",
            params![turn, format!("{name}-session")],
        )
        .expect("end");
        conn.execute(
            "INSERT INTO steering_inputs(message_id,chat_id,turn_id,seq,parts_json,state,created_at,updated_at) \
             VALUES(?1,?2,?1,?3,'[]','accepted',1,1)",
            params![turn, chat, ordinal],
        )
        .expect("steering");
        conn.execute(
            "INSERT INTO line_edits(turn_id,chat_id,agent,at,lines) VALUES(?1,?2,'mock',900000,3)",
            params![turn, chat],
        )
        .expect("line edits");
        conn.execute(
            "INSERT INTO message_fts(chat_id,message_id,text) VALUES(?1,?2,'needle')",
            params![chat, turn],
        )
        .expect("search");
        conn.execute(
            "INSERT INTO project_memory_snapshots(prompt_id,chat_id,project_id,revision,markdown,visible_text,created_at) \
             SELECT ?1,id,project_id,'r','memory','words',1 FROM chats WHERE id=?2",
            params![turn, chat],
        )
        .expect("snapshot");
    }
    // Words outside any turn.
    db.append(&chat, &[event_row(seq, None, &delta("outside"))]);
    rows::save_chat_account(conn, "dev", &chat, Some(&Default::default())).expect("account");
    chat
}

/// A file a chat attached, with what is noted about its use.
fn attach(db: &TestDb, files: &Attachments, chat: &str, hash: &str, tool_blob: Option<i64>) {
    let conn = db.conn();
    files.write(hash, b"bytes").expect("file");
    rows::insert_attachment(conn, hash, "image/png", 5, 1).expect("attachment");
    conn.execute(
        "UPDATE attachments SET tool_blob=?2 WHERE sha256=?1",
        params![hash, tool_blob],
    )
    .expect("note");
    conn.execute(
        "INSERT INTO composer_attachments(id,chat_id,sha256,display_name,mime,byte_length,created_at) \
         VALUES(?1,?2,?3,'image.png','image/png',5,1)",
        params![format!("{chat}{hash}"), chat, hash],
    )
    .expect("composer");
}

fn noted(conn: &Connection, hash: &str) -> Option<Option<i64>> {
    conn.query_row(
        "SELECT tool_blob FROM attachments WHERE sha256=?1",
        [hash],
        |row| row.get(0),
    )
    .optional()
    .expect("attachment")
}

/// A message of `chat` that names `hash`.
fn name_in(db: &TestDb, chat: &str, seq: u32, hash: &str) {
    db.append(
        chat,
        &[event_row(
            seq,
            None,
            &delta(&format!("see /attachments/{hash}.")),
        )],
    );
}

fn folder() -> (tempfile::TempDir, Attachments) {
    let dir = tempfile::tempdir().expect("tempdir");
    let files = Attachments::new(dir.path().into());
    (dir, files)
}

fn hash(digit: char) -> String {
    digit.to_string().repeat(64)
}

/// Deleting a chat is one small transaction that only marks it. Its rows then go in windows, and
/// until the last one is gone it says so itself, so a stop anywhere is found again. Another chat
/// loses nothing.
#[test]
fn a_deleted_chat_goes_in_small_steps_and_says_so_until_the_last_one() {
    let db = TestDb::new();
    let (_dir, files) = folder();
    let conn = db.conn();
    let gone = full_chat(&db, "gone", 3, 300);
    let kept = full_chat(&db, "kept", 2, 300);
    let before = left_of(conn, &kept);
    let changed = conn.total_changes();
    delete(&db, &gone);
    assert!(
        conn.total_changes() - changed < 20,
        "deleting only marks the chat"
    );
    assert_eq!(remains(conn).expect("remains"), from_ref(&gone));
    assert_eq!(rows::load_chat(conn, "dev", &gone, 0).expect("load"), None);

    // The search forgets it first, whatever happens to the rest.
    let unlisting = unlisting(conn, &gone).expect("unlisting");
    assert!(!unlisting.is_empty());
    for step in &unlisting {
        run(conn, &files, step);
    }
    let left: BTreeSet<String> = left_of(conn, &gone).into_iter().map(|row| row.0).collect();
    assert!(!left.contains("message_fts") && !left.contains("project_memory_snapshots"));

    let step = Step::Purge {
        chat_id: gone.clone(),
    };
    let mut steps = 0;
    loop {
        assert_eq!(remains(conn).expect("remains"), from_ref(&gone));
        let changed = conn.total_changes();
        let done = run(conn, &files, &step);
        assert!(
            conn.total_changes() - changed <= STEP_ROWS as u64,
            "a step touches a bounded number of rows"
        );
        steps += 1;
        if done == Done::All {
            break;
        }
    }
    assert!(steps >= 5, "901 messages take at least four windows");
    assert_eq!(left_of(conn, &gone), []);
    assert!(remains(conn).expect("remains").is_empty());
    assert_eq!(left_of(conn, &kept), before);
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM settings", [], |row| row
            .get::<_, i64>(0))
            .expect("settings"),
        1,
        "only the other chat's account choice is left"
    );
    let loose = conn
        .query_row("PRAGMA foreign_key_check", [], |_| Ok(()))
        .optional()
        .expect("check");
    assert!(loose.is_none(), "a row points at one that is gone");
}

/// A step that comes for a chat that is not deleted, or for a row whose number is another chat's by
/// now, changes nothing.
#[test]
fn a_step_that_comes_too_late_changes_nothing() {
    let db = TestDb::new();
    let (_dir, files) = folder();
    let conn = db.conn();
    let chat = full_chat(&db, "chat", 1, 3);
    let before = left_of(conn, &chat);
    let rows: Vec<i64> = conn
        .prepare("SELECT rowid FROM message_fts")
        .expect("rows")
        .query_map([], |row| row.get(0))
        .expect("rows")
        .collect::<rusqlite::Result<_>>()
        .expect("rows");
    let step = |chat_id: &str| Step::Unlist {
        chat_id: chat_id.into(),
        search: rows.clone(),
        snapshots: vec!["chat-1".into()],
    };
    run(conn, &files, &step(&chat));
    let purge = Step::Purge {
        chat_id: chat.clone(),
    };
    assert_eq!(run(conn, &files, &purge), Done::All);
    let other = full_chat(&db, "other", 0, 0);
    delete(&db, &other);
    run(conn, &files, &step(&other));
    assert_eq!(left_of(conn, &chat), before);
}

/// What large rows weigh counts as well as how many there are, and one row always fits.
#[test]
fn a_window_of_large_messages_is_small() {
    let db = TestDb::new();
    let (_dir, files) = folder();
    let chat = full_chat(&db, "chat", 0, 0);
    let large = "x".repeat(700 * 1024);
    let events: Vec<_> = (1..=4)
        .map(|seq| event_row(seq, None, &delta(&large)))
        .collect();
    db.append(&chat, &events);
    delete(&db, &chat);
    let step = Step::Purge { chat_id: chat };
    let changed = |step: &Step| {
        let before = db.conn().total_changes();
        run(db.conn(), &files, step);
        db.conn().total_changes() - before
    };
    assert_eq!(changed(&step), 2, "the small one and a large one");
    assert_eq!(changed(&step), 1);
    assert_eq!(changed(&step), 1);
}

/// Only a file that nothing uses goes. What nobody noted waits for its answer.
#[test]
fn a_file_goes_once_nothing_uses_it() {
    let db = TestDb::new();
    let (_dir, files) = folder();
    let conn = db.conn();
    let gone = db.chat("/gone");
    let kept = db.chat("/kept");
    let [unique, shared, tool, old] = ['a', 'b', 'c', 'd'].map(hash);
    attach(&db, &files, &gone, &unique, Some(0));
    attach(&db, &files, &gone, &shared, Some(0));
    attach(&db, &files, &kept, &shared, Some(0));
    attach(&db, &files, &gone, &tool, Some(1));
    attach(&db, &files, &gone, &old, None);
    delete(&db, &gone);
    remove_all(conn, &files);
    let there = |hash: &str| files.read_all(hash, 10).is_some();
    assert!(!there(&unique) && there(&shared) && there(&tool) && there(&old));
    assert_eq!(noted(conn, &unique), None);
    let waiting = |conn: &Connection| -> Vec<String> {
        conn.prepare("SELECT sha256 FROM pending_attachment_cleanup")
            .expect("waiting")
            .query_map([], |row| row.get(0))
            .expect("waiting")
            .collect::<rusqlite::Result<_>>()
            .expect("waiting")
    };
    assert_eq!(waiting(conn), from_ref(&old), "nobody looked for it yet");
    ask(conn, &files, SLICE_BYTES);
    assert_eq!(noted(conn, &old), Some(Some(0)));
    remove_all(conn, &files);
    assert!(!there(&old) && waiting(conn).is_empty());
    // A file that cannot be removed waits on.
    let stuck = hash('e');
    let last = db.chat("/last");
    attach(&db, &files, &last, &stuck, Some(0));
    assert!(files.remove(&stuck));
    std::fs::create_dir(_dir.path().join(&stuck)).expect("a folder in its place");
    delete(&db, &last);
    let step = Step::Remove {
        files: removable(conn).expect("removable"),
    };
    assert_eq!(
        run(conn, &files, &step),
        Done::But(vec![stuck.clone()]),
        "it is not a file"
    );
    assert_eq!(waiting(conn), [stuck]);
}

/// One pass answers for every old file at once, those of living chats too, so deleting them later
/// asks nothing any more. A chat's own messages are no use beyond its own attachment.
#[test]
fn one_pass_through_the_messages_answers_for_every_old_file() {
    let db = TestDb::new();
    let (_dir, files) = folder();
    let conn = db.conn();
    let gone = db.chat("/gone");
    let living = db.chat("/living");
    let reader = db.chat("/reader");
    let past = db.chat("/past");
    let [named, own, dead, unnamed, mine] = ['a', 'b', 'c', 'd', 'e'].map(hash);
    for file in [&named, &own, &dead, &unnamed] {
        attach(&db, &files, &gone, file, None);
    }
    attach(&db, &files, &living, &mine, None);
    name_in(&db, &gone, 0, &own);
    name_in(&db, &living, 0, &mine);
    // Written before anybody noted what a message names.
    let old = |chat: &str, seq: u32, file: &str| {
        name_in(&db, chat, seq, file);
        conn.execute("UPDATE attachments SET tool_blob=NULL", [])
            .expect("nobody noted it");
    };
    old(&reader, 0, &named);
    old(&past, 0, &dead);
    delete(&db, &past);
    delete(&db, &gone);
    purge_all(conn, &files);
    // What is left of a deleted chat is no use either, should some of it still stand there.
    conn.execute(
        "INSERT INTO events(id,chat_id,seq,kind,payload,created_at,device_id) \
         VALUES('left',?1,9,'message_delta',?2,1,'dev')",
        params![past, format!("\"{dead}\"")],
    )
    .expect("left over");
    let question = question(conn, "dev").expect("read").expect("a question");
    assert!(question.asked.is_empty() && question.place.is_none());
    assert_eq!(question.new.len(), 5);
    for slice in [1, SLICE_BYTES] {
        conn.execute("UPDATE attachments SET tool_blob=NULL", [])
            .expect("ask anew");
        ask(conn, &files, slice);
        assert_eq!(noted(conn, &named), Some(Some(1)), "another chat reads it");
        for file in [&own, &dead, &unnamed, &mine] {
            assert_eq!(noted(conn, file), Some(Some(0)));
        }
    }
    remove_all(conn, &files);
    let there = |hash: &str| files.read_all(hash, 10).is_some();
    assert!(there(&named) && there(&mine));
    assert!(!there(&own) && !there(&dead) && !there(&unnamed));
    delete(&db, &living);
    assert!(super::question(conn, "dev").expect("read").is_none());
    remove_all(conn, &files);
    assert!(!there(&mine), "deleting its chat takes it along at once");
}

/// A stop in the middle goes on where it was, unless the rows were numbered anew meanwhile.
#[test]
fn the_question_goes_on_where_it_stopped() {
    let db = TestDb::new();
    let (_dir, files) = folder();
    let conn = db.conn();
    let gone = db.chat("/gone");
    let reader = db.chat("/reader");
    let file = hash('a');
    attach(&db, &files, &gone, &file, None);
    for seq in 0..10 {
        db.append(&reader, &[event_row(seq, None, &delta("words"))]);
    }
    delete(&db, &gone);
    let first = question(conn, "dev").expect("read").expect("a question");
    run(
        conn,
        &files,
        &Step::Ask {
            files: first.new.clone(),
        },
    );
    let mut search = Search::new(&first.new, Vec::new(), START);
    let (found, end) = search.read(conn, 200).expect("read");
    assert!(found.is_empty() && !end);
    let place = search.place.clone();
    assert!(place.after > 0 && place.after < 10);
    let used = Step::Used {
        files: found,
        place: Some(place.clone()),
    };
    run(conn, &files, &used);
    let resumed = question(conn, "dev").expect("read").expect("a question");
    assert_eq!((&resumed.asked, &resumed.place), (&first.new, &Some(place)));
    assert!(resumed.new.is_empty());

    // Another file came along: what was read so far never looked for it, so it waits for the next
    // question.
    let later = hash('b');
    let second = db.chat("/second");
    attach(&db, &files, &second, &later, None);
    let resumed = question(conn, "dev").expect("read").expect("a question");
    assert!(resumed.new.is_empty() && !resumed.asked.contains(&later));

    conn.execute("UPDATE events SET rowid=rowid+100", [])
        .expect("a repair numbers the rows anew");
    let again = question(conn, "dev").expect("read").expect("a question");
    assert_eq!(again.place, Some(START));
    ask(conn, &files, SLICE_BYTES);
    assert_eq!(noted(conn, &file), Some(Some(0)));
    assert_eq!(noted(conn, &later), Some(None));
}

/// SQLite gives a number again once the last rows are gone, so a row can come to stand before the
/// question's place. Whoever writes it notes the files it names.
#[test]
fn a_message_written_behind_the_question_is_noted_by_its_writer() {
    let db = TestDb::new();
    let (_dir, files) = folder();
    let conn = db.conn();
    let gone = db.chat("/gone");
    let reader = db.chat("/reader");
    let [file, own] = ['a', 'b'].map(hash);
    attach(&db, &files, &gone, &file, None);
    attach(&db, &files, &reader, &own, None);
    for seq in 0..3 {
        db.append(&gone, &[event_row(seq, None, &delta("words"))]);
    }
    delete(&db, &gone);
    let first = question(conn, "dev").expect("read").expect("a question");
    run(conn, &files, &Step::Ask { files: first.new });
    purge_all(conn, &files);
    name_in(&db, &reader, 0, &file);
    name_in(&db, &reader, 1, &own);
    assert_eq!(noted(conn, &file), Some(Some(1)));
    assert_eq!(noted(conn, &own), Some(Some(2)), "its own chat attached it");
    run(
        conn,
        &files,
        &Step::Unused {
            files: vec![file.clone(), own.clone()],
        },
    );
    assert_eq!(
        noted(conn, &file),
        Some(Some(1)),
        "a use is never taken back"
    );
    assert_eq!(noted(conn, &own), Some(Some(0)));
}

/// Every run of 64 or more digits is found, wherever it stands, and nothing else.
#[test]
fn the_names_in_a_message_are_found_wherever_they_stand() {
    let naive = |text: &[u8]| {
        let mut found = Vec::new();
        let mut at = 0;
        while at < text.len() {
            let end = at + text[at..].iter().take_while(|b| is_digit(**b)).count();
            if end - at >= 64 {
                found.push(at..end);
            }
            at = end + 1;
        }
        found
    };
    // A small generator of its own: runs of digits and of other letters, of every length.
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut next = |below: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        usize::try_from(state % below as u64).unwrap_or(0)
    };
    for _ in 0..2_000 {
        let mut text = Vec::new();
        for part in 0..next(8) {
            let length = [next(5), 60 + next(8), 120 + next(20)][next(3)];
            let letters: &[u8] = if part % 2 == 0 { b"0a9f" } else { b"gZ \"" };
            text.extend((0..length).map(|i| letters[(i * 7 + part) % letters.len()]));
        }
        let mut found = Vec::new();
        runs(&text, |run| found.push(run));
        assert_eq!(found, naive(&text), "{}", String::from_utf8_lossy(&text));
    }
    let [a, b] = ['a', '1'].map(hash);
    let text = format!("{a} \u{fc}{b}\u{fc} {a}0 {}", &a[1..]);
    assert_eq!(
        named(&text),
        [a.as_str(), b.as_str()],
        "one of 65 is no name"
    );
}
