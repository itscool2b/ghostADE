use super::*;
use crate::chatstore::{files::Attachments, rows, test_support::TestDb, upkeep::tests::tidy};

const POLICY: Policy = Policy {
    archive: 10,
    delete: 30,
};
const ARCHIVE: i64 = 1 + 10 * DAY;
const DELETE: i64 = ARCHIVE + 30 * DAY;

fn sweep(db: &TestDb, now: i64, policy: Policy) -> usize {
    due(db.conn(), now, policy)
        .unwrap()
        .into_iter()
        .filter(|row| apply(db.conn(), "dev", now, row, Some(policy)).unwrap())
        .count()
}

fn manual(db: &TestDb, chat: &str, at: i64) -> bool {
    apply(
        db.conn(),
        "dev",
        DELETE,
        &Candidate {
            id: chat.into(),
            updated_at: at,
            action: Action::Manual,
        },
        None,
    )
    .unwrap()
}

#[test]
fn retention_counts_full_days_in_each_state_and_never_expires_manual_archives() {
    let db = TestDb::new();
    let idle = db.chat("/idle");
    let manual_chat = db.chat("/manual");
    db.conn()
        .execute("UPDATE chats SET archived=1 WHERE id=?1", [&manual_chat])
        .unwrap();
    assert_eq!(sweep(&db, ARCHIVE - 1, POLICY), 0);
    assert_eq!(sweep(&db, ARCHIVE, POLICY), 1);
    assert_eq!(sweep(&db, DELETE - 1, POLICY), 0);
    assert_eq!(
        sweep(
            &db,
            DELETE,
            Policy {
                archive: 10,
                delete: 0
            }
        ),
        0
    );
    assert_eq!(sweep(&db, DELETE, POLICY), 1);
    assert!(!available(db.conn(), &idle).unwrap());
    assert!(available(db.conn(), &manual_chat).unwrap());
    assert!(manual(&db, &manual_chat, 1));
    assert!(!manual(&db, &manual_chat, 1));
}

/// Somebody who sets a chat aside for a month finds it in its place, whatever the days say. One
/// set aside after it was found to be due is left alone too.
#[test]
fn a_chat_that_is_set_aside_is_never_put_away() {
    use crate::chatstore::organization::{OrganizationCommand, execute};
    let db = TestDb::new();
    let (chat, found) = (db.chat("/aside"), db.chat("/found"));
    let snooze = |id: &str, until| {
        let command = OrganizationCommand::SnoozeChat {
            id: id.into(),
            until,
        };
        execute(db.conn(), "dev", ARCHIVE, command).unwrap();
    };
    snooze(&chat, Some(DELETE));
    let candidates = due(db.conn(), ARCHIVE, POLICY).unwrap();
    assert_eq!(
        candidates.iter().map(|row| &row.id).collect::<Vec<_>>(),
        [&found]
    );
    snooze(&found, None);
    for candidate in &candidates {
        assert!(!apply(db.conn(), "dev", ARCHIVE, candidate, Some(POLICY)).unwrap());
    }
    assert_eq!(sweep(&db, DELETE, POLICY), 0);
}

#[test]
fn retention_rechecks_activity_pin_disablement_restore_and_parent_removal() {
    let db = TestDb::new();
    let chat = db.chat("/activity");
    assert!(!manual(&db, &chat, 1));
    assert_eq!(
        sweep(
            &db,
            DELETE,
            Policy {
                archive: 0,
                delete: 30
            }
        ),
        0
    );
    assert_eq!(
        sweep(
            &db,
            DELETE,
            Policy {
                archive: 1,
                delete: 1
            }
        ),
        0
    );
    assert_eq!(sweep(&db, ARCHIVE, POLICY), 1);
    let stale = due(db.conn(), DELETE, POLICY).unwrap().pop().unwrap();
    db.conn().execute("UPDATE chats SET pinned=1", []).unwrap();
    assert!(!apply(db.conn(), "dev", DELETE, &stale, Some(POLICY)).unwrap());
    assert!(!manual(&db, &chat, ARCHIVE));
    db.conn().execute("UPDATE chats SET pinned=0", []).unwrap();
    db.conn()
        .execute("UPDATE projects SET deleted=1", [])
        .unwrap();
    assert_eq!(sweep(&db, DELETE, POLICY), 0);
    db.conn()
        .execute("UPDATE projects SET deleted=0", [])
        .unwrap();
    rows::touch_chat(db.conn(), &chat, DELETE).unwrap();
    assert!(!apply(db.conn(), "dev", DELETE, &stale, Some(POLICY)).unwrap());
    assert!(!manual(&db, &chat, ARCHIVE));
    let state: (bool, Option<i64>) = db
        .conn()
        .query_row("SELECT archived,auto_archived_at FROM chats", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(state, (false, None));
    assert_eq!(sweep(&db, DELETE, POLICY), 0);
}

#[test]
fn retention_keeps_running_queued_pending_and_unsent_work() {
    let db = TestDb::new();
    let chat = db.chat("/draft");
    let conn = db.conn();
    db.turn(&chat, "t", 1, 0);
    assert_eq!(sweep(&db, ARCHIVE, POLICY), 0);
    conn.execute("UPDATE turns SET status='completed'", [])
        .unwrap();
    conn.execute("INSERT INTO queued_prompts(id,chat_id,text,held,created_at,device_id) VALUES ('q',?1,'keep',1,1,'dev')", [&chat]).unwrap();
    assert_eq!(sweep(&db, ARCHIVE, POLICY), 0);
    conn.execute("DELETE FROM queued_prompts", []).unwrap();
    for json in [
        "not-json",
        r#"{"text":"keep","attachments":[],"mentions":[]}"#,
        r#"{"text":"","attachments":["img"],"mentions":[]}"#,
        r#"{"text":"","attachments":[],"mentions":["path"]}"#,
        r#"{"text":"","attachments":[],"mentions":[],"issues":[{"source":"github","key":"a/b#1"}]}"#,
    ] {
        conn.execute(
            "INSERT OR REPLACE INTO composer_drafts VALUES (?1,?2,1)",
            params![chat, json],
        )
        .unwrap();
        assert_eq!(sweep(&db, ARCHIVE, POLICY), 0);
    }
    conn.execute(
        "UPDATE composer_drafts SET input_json=?1",
        [serde_json::to_string(&ComposerInput::default()).unwrap()],
    )
    .unwrap();
    assert_eq!(sweep(&db, ARCHIVE, POLICY), 1);
    let fork = db.chat("/fork");
    conn.execute("INSERT INTO chat_continuations (chat_id,source_chat_id,source_turn_id,pending_json,created_at,device_id) VALUES (?1,?2,'t','{}',1,'dev')",params![fork,chat]).unwrap();
    assert!(!manual(&db, &chat, ARCHIVE));
    assert_eq!(sweep(&db, DELETE, POLICY), 0);
}

/// It is only idle until the schedule's next time.
#[test]
fn retention_keeps_the_chat_a_schedule_goes_on_in() {
    let db = TestDb::new();
    let chat = db.chat("/weekly");
    let conn = db.conn();
    conn.execute(
        "INSERT INTO schedules(id,name,message,agent,access,every_minutes,same_chat,chat_id,counted_from,created_at,updated_at) \
         VALUES ('s','n','m','mock','ask',60,1,?1,1,1,1)",
        [&chat],
    )
    .unwrap();
    assert_eq!(sweep(&db, ARCHIVE, POLICY), 0);
    conn.execute("UPDATE schedules SET enabled=0", []).unwrap();
    assert_eq!(sweep(&db, ARCHIVE, POLICY), 1);
}

#[test]
fn retention_releases_only_unshared_content_after_commit_and_scrubs_search() {
    let db = TestDb::new();
    let chat = db.chat("/purge");
    let kept = db.chat("/keep");
    let conn = db.conn();
    let dir = tempfile::tempdir().unwrap();
    let files = Attachments::new(dir.path().into());
    let unique = "a".repeat(64);
    let shared = "b".repeat(64);
    let spill = "c".repeat(64);
    let pending = "d".repeat(64);
    for hash in [&unique, &shared, &spill, &pending] {
        files.write(hash, b"photo").unwrap();
        rows::insert_attachment(conn, hash, "image/png", 5, 1).unwrap();
        conn.execute(
            "INSERT INTO composer_attachments VALUES (?1,?2,?1,'image.png','image/png',5,1)",
            params![hash, chat],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO composer_attachments VALUES ('kept',?1,?2,'image.png','image/png',5,1)",
        params![kept, shared],
    )
    .unwrap();
    conn.execute(
        "UPDATE attachments SET tool_blob=NULL WHERE sha256=?1",
        [&spill],
    )
    .unwrap();
    conn.execute(
        "UPDATE attachments SET tool_blob=1 WHERE sha256=?1",
        [&pending],
    )
    .unwrap();
    conn.execute("INSERT INTO events (id,chat_id,seq,kind,payload,created_at,device_id) VALUES ('e',?1,1,'text',?2,1,'dev')",params![kept,format!(r#"{{"blob":"{spill}"}}"#)]).unwrap();
    db.turn(&chat, "t", 1, 0);
    conn.execute("UPDATE turns SET status='completed'", [])
        .unwrap();
    conn.execute("INSERT INTO message_fts VALUES (?1,'t','needle')", [&chat])
        .unwrap();
    conn.execute("UPDATE chats SET archived=1 WHERE id=?1", [&chat])
        .unwrap();
    let tx = conn.unchecked_transaction().unwrap();
    assert!(manual(&db, &chat, 1));
    tx.rollback().unwrap();
    tidy(conn, &files);
    assert!(files.read_all(&unique, 10).is_some());
    assert!(manual(&db, &chat, 1));
    assert!(files.read_all(&unique, 10).is_some());
    tidy(conn, &files);
    assert!(files.read_all(&unique, 10).is_none());
    assert!(files.read_all(&shared, 10).is_some());
    assert!(files.read_all(&spill, 10).is_some());
    assert!(files.read_all(&pending, 10).is_some());
    assert!(!files.remove("../not-a-hash"));
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM message_fts WHERE message_fts MATCH 'needle'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM turns", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert!(available(conn, &kept).unwrap());
}

#[test]
fn a_deleted_chat_takes_what_was_marked_on_it_along_and_nobody_elses() {
    let db = TestDb::new();
    let chat = db.chat("/gone");
    let kept = db.chat("/kept");
    // Two surviving members stay grouped. One alone is dissolved when a chat leaves.
    let third = db.chat("/third");
    let conn = db.conn();
    conn.execute(
        "INSERT INTO chat_groups (chat_id,group_id,created_at) VALUES (?1,'g',1)",
        [&third],
    )
    .unwrap();
    for id in [&chat, &kept] {
        for insert in [
            "INSERT INTO chat_snoozes (chat_id,set_at) VALUES (?1,1)",
            "INSERT INTO chat_groups (chat_id,group_id,created_at) VALUES (?1,'g',1)",
            "INSERT INTO chat_issues (chat_id,source,key,title,url,created_at) VALUES (?1,'github','o/r#1','t','u',1)",
            "INSERT INTO side_chats (chat_id,about_chat_id,created_at) VALUES (?1,?1,1)",
            "INSERT INTO bot_chats (bot,chat_id,at) VALUES ('a link',?1,1)",
            "INSERT INTO check_runs (id,project_id,chat_id,folder,cause,state,started_at) SELECT id,project_id,id,'/','turn','failed',1 FROM chats WHERE id=?1",
            "INSERT INTO check_results (run_id,position,check_id,name,command,limit_minutes,state,output) VALUES (?1,0,'c','Tests','npm test',10,'failed','private')",
            "INSERT INTO chat_goes_on (chat_id,at,set_at,set_by,tries) VALUES (?1,1,1,'person',0)",
            "INSERT INTO chat_until_green (chat_id,repository,number,head_repository,branch,local_branch,base,head,state,tries,answered,handed,handed_at,clean,finished,set_at,updated_at) VALUES (?1,'o/r',1,'o/r','b','b','main','h','watching',0,'[]','[]',0,1,0,1,1)",
        ] {
            conn.execute(insert, [id]).unwrap();
        }
    }
    conn.execute("UPDATE chats SET archived=1 WHERE id=?1", [&chat])
        .unwrap();
    assert!(manual(&db, &chat, 1));
    assert!(super::super::marks::read(conn, &chat).unwrap().none());
    assert!(super::super::goes_on::read(conn, &chat).unwrap().is_none());
    assert!(super::super::goes_on::read(conn, &kept).unwrap().is_some());
    assert!(
        super::super::until_green::read(conn, &chat)
            .unwrap()
            .is_none()
    );
    assert!(
        super::super::until_green::read(conn, &kept)
            .unwrap()
            .is_some()
    );
    let marks = super::super::marks::read(conn, &kept).unwrap();
    assert!(
        marks.snoozed.is_some()
            && marks.group.is_some()
            && marks.issue.is_some()
            && marks.about.is_some()
    );
    conn.execute("UPDATE chats SET archived=1 WHERE id=?1", [&third])
        .unwrap();
    assert!(
        super::super::marks::read(conn, &kept)
            .unwrap()
            .group
            .is_none()
    );
    let of_bots: Vec<String> = conn
        .prepare("SELECT chat_id FROM bot_chats")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    // What the project's checks printed is the chat's too.
    let left: Vec<String> = conn
        .prepare("SELECT run_id FROM check_results")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(of_bots.as_slice(), std::slice::from_ref(&kept));
    assert_eq!(left, [kept]);
}
