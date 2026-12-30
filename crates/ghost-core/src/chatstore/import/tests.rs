use ghost_protocol::workspace::WorkspaceFilter;

use super::*;
use crate::chatstore::folder_resolution;
use crate::chatstore::organization::OrganizationCommand;
use crate::chatstore::retention::{Policy, apply, due};
use crate::chatstore::test_support::TestDb;
use crate::chatstore::workspace_removal;

const DAY: Millis = 86_400_000;
/// The day the tests bring chats in, long after they were held.
const TODAY: Millis = 400 * DAY;

fn said(prompt: &str, answer: &str, at: Millis) -> Said {
    Said {
        prompt: prompt.into(),
        answer: answer.into(),
        started_at: at,
        ended_at: at + 500,
        edits: Vec::new(),
    }
}

fn at(folder: &str) -> Place {
    Place {
        folder: folder.into(),
        project: folder.into(),
    }
}

fn older(session: &str, place: Place) -> Brought {
    Brought {
        agent: "claude".into(),
        session: session.into(),
        place,
        title: Some(("Fix the parser".into(), TitleSource::Agent)),
        turns: vec![
            said("why does it fail", "an empty line", 10 * DAY),
            said("mend it", "", 11 * DAY),
        ],
        notice: "Brought in from Claude Code.".into(),
        visit: "visit".into(),
        at: TODAY,
    }
}

fn write(db: &TestDb, brought: Brought) -> String {
    let chat = Chat::new(brought);
    let id = chat.id.clone();
    assert!(execute(db.conn(), "dev", TODAY, &Command::Bring(Box::new(chat))).expect("bring"));
    id
}

fn one<T: rusqlite::types::FromSql>(db: &TestDb, sql: &str, id: &str) -> T {
    db.conn()
        .query_row(sql, [id], |row| row.get(0))
        .expect("one value")
}

fn count(db: &TestDb, sql: &str) -> i64 {
    db.conn()
        .query_row(sql, [], |row| row.get(0))
        .expect("count")
}

fn take_back(db: &TestDb, id: &str) -> bool {
    let candidate = Candidate {
        id: id.into(),
        updated_at: one(db, "SELECT updated_at FROM chats WHERE id=?1", id),
        action: Action::TakeBack,
    };
    apply(db.conn(), "dev", TODAY + 5, &candidate, None).expect("take back")
}

#[test]
fn a_chat_reads_as_if_it_had_been_said_here_at_its_own_time() {
    let db = TestDb::new();
    let mut brought = older("s1", at("/work/app"));
    brought.turns[0].edits = vec![(10 * DAY, 4), (0, 3)];
    let id = write(&db, brought);

    let events = db.events(&id);
    let kinds: Vec<&str> = events.iter().map(|(_, _, event)| event.kind()).collect();
    assert_eq!(
        kinds,
        [
            "turn_started",
            "user_message_delta",
            "prompt_lifecycle",
            "message_delta",
            "message_completed",
            "turn_ended",
            "prompt_lifecycle",
            "turn_started",
            "user_message_delta",
            "prompt_lifecycle",
            "turn_ended",
            "prompt_lifecycle",
            "notice",
        ]
    );
    assert!(events.iter().map(|(seq, ..)| *seq).eq(0..13));
    // The note belongs to no turn.
    assert_eq!(events[12].1, None);
    assert!(matches!(
        &events[5].2,
        GhostEvent::TurnEnded {
            duration_ms: Some(500),
            ..
        }
    ));

    type Turn = (u32, String, Millis, Millis, u32, u32, Option<Millis>);
    let turns: Vec<Turn> = db
        .conn()
        .prepare(
            "SELECT seq, status, started_at, ended_at, first_event_seq, last_event_seq, compacted_at \
             FROM turns WHERE chat_id=?1 ORDER BY seq",
        )
        .unwrap()
        .query_map([&id], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    // Merging them, which also makes them findable, is left to the pass that does it for every turn.
    assert_eq!(
        turns,
        [
            (1, "completed".into(), 10 * DAY, 10 * DAY + 500, 0, 6, None),
            (2, "completed".into(), 11 * DAY, 11 * DAY + 500, 7, 11, None),
        ]
    );

    let load = rows::load_chat(db.conn(), "dev", &id, 0).unwrap().unwrap();
    assert_eq!(load.chat.title.as_deref(), Some("Fix the parser"));
    assert_eq!(load.chat.title_source, Some(TitleSource::Agent));
    assert_eq!(load.chat.agent_id, "claude");
    assert_eq!(load.chat.folder, PathBuf::from("/work/app"));
    assert_eq!(
        (load.chat.created_at, load.chat.updated_at),
        (10 * DAY, 11 * DAY + 500)
    );
    assert_eq!((load.next_seq, load.next_turn_ordinal), (13, 3));
    assert!(load.marks.brought_in);

    // Its edits count on the days they were made: 400 days ago is not today.
    let edits: Vec<(Millis, i64, String)> = db
        .conn()
        .prepare("SELECT at, lines, agent FROM line_edits ORDER BY at")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(edits, [(10 * DAY, 7, "claude".into())]);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM turns WHERE edits_counted_at IS NULL"
        ),
        0,
        "nothing is left to count"
    );
}

#[test]
fn a_text_longer_than_a_row_is_cut_into_rows_and_reads_whole() {
    let db = TestDb::new();
    let long = "ü".repeat(PIECE_BYTES);
    let mut brought = older("s1", at("/work/app"));
    brought.turns = vec![said("tell me", &long, DAY)];
    let id = write(&db, brought);
    let pieces: Vec<String> = db
        .events(&id)
        .into_iter()
        .filter_map(|(_, _, event)| match event {
            GhostEvent::MessageDelta { text, .. } => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(pieces.len(), 2);
    assert!(pieces.iter().all(|piece| piece.len() <= PIECE_BYTES));
    assert_eq!(pieces.concat(), long);
}

#[test]
fn a_session_never_comes_twice() {
    let db = TestDb::new();
    write(&db, older("s1", at("/work/app")));
    let again = Chat::new(older("s1", at("/work/app")));
    assert!(!execute(db.conn(), "dev", TODAY, &Command::Bring(Box::new(again))).unwrap());
    assert_eq!(count(&db, "SELECT COUNT(*) FROM chats"), 1);
    // Another agent may use the same name.
    let mut other = older("s1", at("/work/app"));
    other.agent = "codex".into();
    write(&db, other);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM chats"), 2);
}

#[test]
fn a_chat_joins_the_project_that_has_its_folder_or_its_repository() {
    let db = TestDb::new();
    let here = db.chat("/work/app");
    let project_of =
        |chat: &str| -> String { one(&db, "SELECT project_id FROM chats WHERE id=?1", chat) };
    let folder_of = |chat: &str| -> String {
        one(
            &db,
            "SELECT path FROM folder_locations l JOIN chats c ON c.folder_id=l.folder_id WHERE c.id=?1",
            chat,
        )
    };
    let same = write(&db, older("s1", at("/work/app")));
    assert_eq!(project_of(&same), project_of(&here));

    // A worktree of a repository a project has: the same project, in the worktree's own folder.
    let worktree = Place {
        folder: "/work/trees/feature".into(),
        project: "/work/app".into(),
    };
    let tree = write(&db, older("s2", worktree));
    assert_eq!(project_of(&tree), project_of(&here));
    assert_eq!(folder_of(&tree), "/work/trees/feature");

    // Of one nobody has: a project named after the repository, with the repository first.
    let worktree = Place {
        folder: "/work/trees/other".into(),
        project: "/work/library".into(),
    };
    let new = write(&db, older("s3", worktree.clone()));
    assert_ne!(project_of(&new), project_of(&here));
    let name: String = one(
        &db,
        "SELECT name FROM projects WHERE id=?1",
        &project_of(&new),
    );
    assert_eq!(name, "library");
    let folders: Vec<String> = db
        .conn()
        .prepare(
            "SELECT l.path FROM project_folders f JOIN folder_locations l ON l.folder_id=f.id \
             WHERE f.project_id=?1 ORDER BY f.sort_key, f.created_at, f.id",
        )
        .unwrap()
        .query_map([project_of(&new)], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(folders, ["/work/library", "/work/trees/other"]);
    // The next one from there finds it.
    let next = write(&db, older("s4", worktree));
    assert_eq!(project_of(&next), project_of(&new));

    // Windows does not tell the case of a path apart.
    let shouted = write(&db, older("s5", at("/WORK/App")));
    assert_eq!(project_of(&shouted) == project_of(&here), cfg!(windows));
}

#[test]
fn a_chat_never_joins_a_project_made_for_one_chat_or_one_that_was_removed() {
    let db = TestDb::new();
    let here = db.chat("/work/app");
    for change in ["loose=1", "loose=0, deleted=1"] {
        db.conn()
            .execute(&format!("UPDATE projects SET {change}"), [])
            .unwrap();
        let session = format!("s {change}");
        let id = write(&db, older(&session, at("/work/app")));
        let project = "SELECT project_id FROM chats WHERE id=?1";
        assert_ne!(
            one::<String>(&db, project, &id),
            one::<String>(&db, project, &here),
            "{change}"
        );
    }
}

#[test]
fn ghost_knows_its_own_sessions_the_ones_it_brought_and_the_ones_it_deleted() {
    let db = TestDb::new();
    let own = db.chat("/work/app");
    db.conn()
        .execute_batch(&format!(
            "INSERT INTO agent_sessions (id,chat_id,agent_id,native_session_id,cwd,created_at,updated_at,device_id,host) \
             VALUES ('a','{own}','mock','own','/work/app',1,1,'dev','native');
             INSERT INTO settings (key,value,updated_at) VALUES \
             ('device/dev/terminal-session/{own}','{{\"connection\":\"cursor\",\"session\":\"terminal\"}}',1),
             ('device/other/terminal-session/{own}','{{\"connection\":\"cursor\",\"session\":\"elsewhere\"}}',1),
             ('device/dev/terminal-session-notes','{{\"session\":\"no session\"}}',1);"
        ))
        .unwrap();
    let brought = write(&db, older("brought", at("/work/app")));
    let taken = write(&db, older("taken back", at("/work/app")));
    let set = |names: &[&str]| -> HashSet<String> {
        names.iter().map(|name| (*name).to_owned()).collect()
    };
    assert_eq!(
        known(db.conn(), "dev").unwrap(),
        set(&["own", "terminal", "brought", "taken back"])
    );

    // What was taken back may come again; what was deleted may not, even once nothing is left of
    // the chat but its tombstone.
    assert!(take_back(&db, &taken));
    for chat in [&own, &brought] {
        db.conn()
            .execute("UPDATE chats SET archived=1 WHERE id=?1", [chat])
            .unwrap();
        let candidate = Candidate {
            id: chat.clone(),
            updated_at: one(&db, "SELECT updated_at FROM chats WHERE id=?1", chat),
            action: Action::Manual,
        };
        assert!(apply(db.conn(), "dev", TODAY, &candidate, None).unwrap());
    }
    db.conn()
        .execute_batch("DELETE FROM events; DELETE FROM line_edits; DELETE FROM turns; DELETE FROM agent_sessions;")
        .unwrap();
    assert_eq!(
        known(db.conn(), "dev").unwrap(),
        set(&["own", "terminal", "brought"])
    );
}

#[test]
fn automatic_archiving_counts_from_the_day_a_chat_came_in() {
    let db = TestDb::new();
    let policy = Policy::from(&crate::onboarding::GeneralPreferences {
        auto_archive_days: 30,
        auto_delete_days: 0,
        ..Default::default()
    });
    let own = db.chat("/work/own");
    let brought = write(&db, older("s1", at("/work/app")));
    let archives = |now: Millis| -> Vec<String> {
        due(db.conn(), now, policy)
            .unwrap()
            .into_iter()
            .map(|candidate| candidate.id)
            .collect()
    };
    // Both were last used a year ago. Only Ghost's own has been here for as long.
    let only_own = std::slice::from_ref(&own);
    assert_eq!(archives(TODAY), only_own);
    assert_eq!(archives(TODAY + 30 * DAY - 1), only_own);
    assert_eq!(archives(TODAY + 30 * DAY), [own, brought.clone()]);
    let candidate = Candidate {
        updated_at: one(&db, "SELECT updated_at FROM chats WHERE id=?1", &brought),
        id: brought,
        action: Action::Archive,
    };
    // The same is asked again where it is archived.
    let archive = |now| apply(db.conn(), "dev", now, &candidate, Some(policy)).unwrap();
    assert!(!archive(TODAY + 30 * DAY - 1));
    assert!(archive(TODAY + 30 * DAY));
}

#[test]
fn a_visit_is_taken_back_but_for_what_the_person_went_on_with_or_kept() {
    let db = TestDb::new();
    let mut earlier = older("earlier", at("/work/earlier"));
    (earlier.visit, earlier.at) = ("before".into(), TODAY - DAY);
    write(&db, earlier);
    let names = ["plain", "answered", "pinned", "draft"];
    let [plain, answered, pinned, draft] =
        names.map(|name| write(&db, older(name, at(&format!("/work/{name}")))));
    let last = || last_visit(db.conn()).unwrap().unwrap();
    assert_eq!(
        (last().id.as_str(), last().chats, last().at),
        ("visit", 4, TODAY)
    );

    db.turn(&answered, "in Ghost", 3, 13);
    db.conn()
        .execute("UPDATE turns SET status='completed'", [])
        .unwrap();
    db.conn()
        .execute("UPDATE chats SET pinned=1 WHERE id=?1", [&pinned])
        .unwrap();
    db.conn()
        .execute(
            "INSERT INTO composer_drafts (chat_id, input_json, updated_at) \
             VALUES (?1, '{\"text\":\"half a thought\",\"attachments\":[],\"mentions\":[]}', 1)",
            [&draft],
        )
        .unwrap();
    assert_eq!(last().chats, 2);
    let (chats, all) = visit(db.conn(), "visit").unwrap();
    assert_eq!(all, 4);
    assert_eq!(
        chats
            .iter()
            .filter(|candidate| apply(db.conn(), "dev", TODAY + 5, candidate, None).unwrap())
            .map(|candidate| candidate.id.clone())
            .collect::<Vec<_>>(),
        std::slice::from_ref(&plain)
    );
    // Asked for by name, the others stay as well.
    for kept in [&answered, &pinned, &draft] {
        assert!(!take_back(&db, kept));
    }
    assert_eq!(
        one::<i64>(&db, "SELECT deleted FROM chats WHERE id=?1", &plain),
        1
    );
    assert_eq!(
        one::<i64>(
            &db,
            "SELECT COUNT(*) FROM chat_imports WHERE chat_id=?1",
            &plain
        ),
        0
    );

    // Once nothing of the visit can go, the one before it is the last.
    db.conn()
        .execute("DELETE FROM composer_drafts", [])
        .unwrap();
    assert!(take_back(&db, &draft));
    assert_eq!((last().id.as_str(), last().chats), ("before", 1));
    // It may come in again.
    write(&db, older("plain", at("/work/plain")));
    assert_eq!(last().id, "visit");
}

#[test]
fn the_projects_a_visit_made_go_with_its_chats_unless_they_were_used() {
    let db = TestDb::new();
    let names = ["empty", "kept", "renamed", "remembers"];
    let chats = names.map(|name| write(&db, older(name, at(&format!("/work/{name}")))));
    let project =
        |chat: &str| -> String { one(&db, "SELECT project_id FROM chats WHERE id=?1", chat) };
    let [empty, kept, renamed, remembers] = [0, 1, 2, 3].map(|chat| project(&chats[chat]));
    let own = project(&db.chat("/work/own"));
    db.conn()
        .execute(
            "UPDATE projects SET updated_at=updated_at+1 WHERE id=?1",
            [&renamed],
        )
        .unwrap();
    db.conn()
        .execute(
            "INSERT INTO project_memory_notes (project_id,name,description,revision,markdown,source,updated_at) \
             VALUES (?1,'a','a','r','a','person',1)",
            [&remembers],
        )
        .unwrap();
    for chat in [0, 2, 3] {
        assert!(take_back(&db, &chats[chat]));
    }
    assert!(execute(db.conn(), "dev", TODAY + 9, &Command::Tidy(TODAY)).unwrap());
    let deleted = |id: &str| one::<i64>(&db, "SELECT deleted FROM projects WHERE id=?1", id) == 1;
    assert!(deleted(&empty));
    for stays in [&kept, &renamed, &remembers, &own] {
        assert!(!deleted(stays));
    }
    // It is not among the projects a person removed and can bring back.
    let workspace_removal::Reply::List(removed) =
        workspace_removal::execute(db.conn(), "dev", TODAY, workspace_removal::Command::List)
            .unwrap()
    else {
        panic!("a list");
    };
    assert_eq!(removed, []);
    assert!(!execute(db.conn(), "dev", TODAY + 9, &Command::Tidy(TODAY)).unwrap());
}

#[test]
fn a_chat_nobody_went_on_with_may_get_another_folder() {
    let db = TestDb::new();
    let id = write(&db, older("s1", at("/gone/app")));
    let folder: String = one(&db, "SELECT folder_id FROM chats WHERE id=?1", &id);
    let locate = || {
        folder_resolution::execute(
            db.conn(),
            "dev",
            TODAY,
            folder_resolution::Command::MayLocate {
                folder_id: folder.clone(),
                path: "/work/app".into(),
                previous: Some("/gone/app".into()),
            },
        )
    };
    let other: String = one(
        &db,
        "SELECT folder_id FROM chats WHERE id=?1",
        &db.chat("/work/other"),
    );
    let project: String = one(
        &db,
        "SELECT project_id FROM project_folders WHERE id=?1",
        &other,
    );
    let move_there = || {
        organization::execute(
            db.conn(),
            "dev",
            TODAY,
            OrganizationCommand::MoveChat {
                id: id.clone(),
                project_id: project.clone(),
                folder_id: Some(other.clone()),
                preserves_folder: false,
            },
        )
    };
    assert!(locate().is_ok());
    // Once its agent worked there, the folder keeps its place, as for every chat.
    db.turn(&id, "in Ghost", 3, 13);
    assert!(locate().is_err());
    assert!(move_there().is_err());
    db.conn()
        .execute("DELETE FROM turns WHERE id='in Ghost'", [])
        .unwrap();
    assert!(move_there().is_ok());
}

#[test]
fn a_chat_goes_on_from_its_old_session_until_its_agent_has_one_here() {
    let db = TestDb::new();
    let id = write(&db, older("old session", at("/work/app")));
    let load = || rows::load_chat(db.conn(), "dev", &id, 0).unwrap().unwrap();
    assert_eq!(load().brought.as_deref(), Some("old session"));
    assert_eq!((load().agent_session, load().replay_check), (None, None));

    // The agent was started for it, and nothing was said yet: another start asks again.
    let session = |row: &str, native: &str| AgentSessionRow {
        id: row.into(),
        chat_id: id.clone(),
        native_session_id: Some(native.into()),
        created_at: TODAY,
        updated_at: TODAY,
        ..Chat::new(older("x", at("/work/app"))).session
    };
    rows::insert_agent_session(db.conn(), "dev", &session("started", "new session")).unwrap();
    assert_eq!(load().brought.as_deref(), Some("old session"));

    // Now it went on.
    db.turn(&id, "in Ghost", 3, 13);
    assert_eq!(load().brought, None);
    assert_eq!(
        load().agent_session.and_then(|row| row.native_session_id),
        Some("new session".into())
    );

    // The terminal of an agent that keeps it apart from Chat went on, and Chat never did.
    let id = write(&db, older("apart", at("/work/app")));
    db.turn(&id, "in the terminal", 3, 13);
    let load = rows::load_chat(db.conn(), "dev", &id, 0).unwrap().unwrap();
    assert_eq!(load.brought.as_deref(), Some("apart"));
    assert!(!load.marks.brought_in, "somebody went on with it");
}

#[test]
fn an_agent_is_told_the_newest_turns_in_order() {
    let db = TestDb::new();
    let mut brought = older("s1", at("/work/app"));
    brought.turns = (1..=5)
        .map(|n| said(&format!("question {n}"), &format!("answer {n}"), n * DAY))
        .collect();
    let id = write(&db, brought);
    let told = super::said(db.conn(), &id, 3).unwrap();
    assert_eq!(
        told.iter()
            .map(|turn| (turn.ordinal, turn.prompt.as_str(), turn.answer.as_str()))
            .collect::<Vec<_>>(),
        [
            (3, "question 3", "answer 3"),
            (4, "question 4", "answer 4"),
            (5, "question 5", "answer 5")
        ]
    );
    assert!(told.iter().all(|turn| turn.agent_id == "claude"));
}

#[test]
fn the_folders_projects_have_are_named_for_the_list() {
    let db = TestDb::new();
    db.chat("/work/app");
    let gone = db.chat("/work/removed");
    db.conn()
        .execute(
            "UPDATE projects SET deleted=1 WHERE id=(SELECT project_id FROM chats WHERE id=?1)",
            [&gone],
        )
        .unwrap();
    assert_eq!(
        places(db.conn(), "dev").unwrap(),
        [("/work/app".to_owned(), "app".to_owned())]
    );
    assert_eq!(places(db.conn(), "another device").unwrap(), []);
    // The list of chats shows the chat with its mark.
    let id = write(&db, older("s1", at("/work/app")));
    let everything = organization::execute(
        db.conn(),
        "dev",
        TODAY,
        OrganizationCommand::Snapshot(WorkspaceFilter {
            include_archived: true,
            project_id: None,
        }),
    )
    .unwrap();
    let marks: Vec<bool> = everything
        .chats
        .iter()
        .map(|chat| chat.marks.brought_in)
        .collect();
    assert_eq!(everything.chats[0].chat.id, id);
    assert_eq!(marks, [true, false]);
}
