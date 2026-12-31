use ghost_protocol::workspace::{ProjectInput, WorkspaceFilter};
use ghost_protocol::workspace_removal::WorkspaceRemovalTarget;

use super::*;
use crate::chatstore::organization::{self, Organization, OrganizationCommand};
use crate::chatstore::retention::{Action, Candidate, apply as retain};
use crate::chatstore::test_support::TestDb;
use crate::chatstore::{
    conversation, coordinator, memory, project_env, rows, search, workspace_removal,
};
use crate::store::{OpenOutcome, migrations, open_with};

const DEVICE: &str = "dev";

fn run(db: &TestDb, now: Millis, command: Command) -> rusqlite::Result<Organization> {
    organization::execute(db.conn(), DEVICE, now, OrganizationCommand::Loose(command))
}

/// A chat without a folder in `folder`; answers the chat and its hidden project.
fn loose(db: &TestDb, id: &str, folder: &str) -> (String, String) {
    let project = format!("hidden-{id}");
    run(
        db,
        1,
        Command::Create {
            id: id.into(),
            project_id: project.clone(),
            folder: folder.into(),
            agent_id: "claude".into(),
        },
    )
    .expect("a chat without a folder");
    (id.into(), project)
}

fn snapshot(db: &TestDb) -> Organization {
    organization::execute(
        db.conn(),
        DEVICE,
        9,
        OrganizationCommand::Snapshot(WorkspaceFilter {
            include_archived: true,
            project_id: None,
        }),
    )
    .unwrap()
}

/// A database as the version before left it: what it held were projects a person sees, and they
/// still are, in the same order, with their chats.
#[test]
fn a_database_from_before_shows_the_projects_it_had() {
    let dir = tempfile::tempdir().unwrap();
    let (db, backups) = (dir.path().join("ghost.db"), dir.path().join("backups"));
    {
        let (store, info) = open_with(&db, &backups, &migrations()[..26]).unwrap();
        assert_eq!(info.schema_version, 26);
        store
            .conn()
            .execute_batch(
                "INSERT INTO projects (id,name,created_at,updated_at,device_id) VALUES
                   ('p1','Website',1,1,'dev'),('p2','App',1,1,'dev'),('p3','Gone',1,1,'dev');
                 UPDATE projects SET deleted=1 WHERE id='p3';
                 INSERT INTO project_folders (id,project_id,kind,display_name,created_at,updated_at,device_id) VALUES
                   ('f1','p1','local','site',1,1,'dev'),('f2','p2','local','app',1,1,'dev');
                 INSERT INTO folder_locations (folder_id,device_id,path,last_seen_at) VALUES
                   ('f1','dev','/work/site',1),('f2','dev','/work/app',1);
                 INSERT INTO chats (id,project_id,folder_id,title,active_agent,created_at,updated_at,device_id) VALUES
                   ('c1','p1','f1','Fix the header','claude',1,1,'dev');",
            )
            .unwrap();
    }
    let (store, info) = open_with(&db, &backups, migrations()).unwrap();
    assert!(
        matches!(info.outcome, OpenOutcome::Migrated { from: 26, .. }),
        "{:?}",
        info.outcome
    );
    let now = organization::execute(
        store.conn(),
        DEVICE,
        2,
        OrganizationCommand::Snapshot(WorkspaceFilter {
            include_archived: true,
            project_id: None,
        }),
    )
    .unwrap();
    assert_eq!(
        now.projects
            .iter()
            .map(|project| (project.name.as_str(), project.loose, project.folders.len()))
            .collect::<Vec<_>>(),
        [("App", false, 1), ("Website", false, 1)]
    );
    assert_eq!(now.chats.len(), 1);
    assert!(now.chats[0].marks.none());
    assert!(listed(store.conn(), "p1").unwrap());
    assert_eq!(loose_project(store.conn(), "c1").unwrap(), None);
}

fn place(db: &TestDb, chat: &str) -> (String, String) {
    db.conn()
        .query_row(
            "SELECT project_id,folder_id FROM chats WHERE id=?1",
            [chat],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
}

fn gone(db: &TestDb, project: &str) -> bool {
    db.conn()
        .query_row("SELECT deleted FROM projects WHERE id=?1", [project], |r| {
            r.get(0)
        })
        .unwrap()
}

fn read(db: &TestDb, chat: &str) -> AsRead {
    AsRead {
        updated_at: rows::chat(db.conn(), DEVICE, chat)
            .unwrap()
            .unwrap()
            .updated_at,
        last_turn: db
            .conn()
            .query_row(
                "SELECT COALESCE(MAX(seq),0) FROM turns WHERE chat_id=?1",
                [chat],
                |r| r.get(0),
            )
            .unwrap(),
    }
}

fn move_to(
    db: &TestDb,
    chat: &str,
    project: &str,
    folder: &str,
    carried: Option<PendingContinuation>,
) -> rusqlite::Result<Organization> {
    run(
        db,
        20,
        Command::Move {
            chat_id: chat.into(),
            project_id: project.into(),
            folder_id: folder.into(),
            as_read: read(db, chat),
            carried,
        },
    )
}

/// A finished turn of the agent's session `native` in `cwd`.
fn session(db: &TestDb, chat: &str, agent: &str, native: &str, cwd: &str) {
    db.conn()
        .execute(
            "INSERT INTO agent_sessions (id,chat_id,agent_id,native_session_id,autonomy,config_json,cwd,created_at,updated_at,device_id,host,controls_json) \
             VALUES (?1,?2,?3,?4,'auto_edit','{}',?5,1,1,'dev','{\"type\":\"native\"}','{}')",
            params![format!("s-{chat}"), chat, agent, native, cwd],
        )
        .unwrap();
}

fn refusal(result: rusqlite::Result<Organization>) -> String {
    match result {
        Ok(_) => panic!("it was not refused"),
        Err(error) => error.to_string(),
    }
}

#[test]
fn a_chat_without_a_folder_has_a_folder_and_a_hidden_project_of_its_own() {
    let db = TestDb::new();
    let (chat, project) = loose(&db, "one", "/home/me/Ghost/2026-12-30-b2d4");
    let (other, second) = loose(&db, "two", "/home/me/Ghost/2026-12-30-c3f5");
    assert_ne!(project, second);
    let view = snapshot(&db);
    let hidden = view.projects.iter().find(|p| p.id == project).unwrap();
    assert!(hidden.loose);
    assert_eq!(hidden.name, NAME);
    assert_eq!(hidden.folders.len(), 1, "one folder, and nobody else's");
    let made = view.chats.iter().find(|c| c.chat.id == chat).unwrap();
    assert!(made.marks.loose);
    assert_eq!(
        made.chat.folder,
        PathBuf::from("/home/me/Ghost/2026-12-30-b2d4")
    );
    assert_eq!(made.chat.agent_id, "claude");
    assert!(view.chats.iter().any(|c| c.chat.id == other));
}

/// Every list and every lookup of projects there is: none shows the hidden one, offers it, or lets
/// anything in. A new reader of `projects` belongs in here.
#[test]
fn nothing_that_lists_finds_or_fills_projects_hands_out_a_hidden_one() {
    let db = TestDb::new();
    let conn = db.conn();
    let own = "/home/me/Ghost/2026-12-30-b2d4";
    let (chat, hidden) = loose(&db, "one", own);
    let (_, hidden_folder) = place(&db, &chat);
    let ordinary = db.chat("/code/no folder in the name");
    let (project, folder) = place(&db, &ordinary);

    // Search finds projects by name, and lists them all for an empty question.
    for query in ["", "no folder"] {
        let found = search::execute(conn, query, true).unwrap();
        assert_eq!(
            found
                .projects
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            [project.as_str()],
            "{query}"
        );
        assert!(
            found.chats.iter().any(|c| c.id == chat),
            "the chat itself is found: {query}"
        );
    }

    // The snapshot is what the core finds folders in, so the project is there, and it says so.
    let view = snapshot(&db);
    assert_eq!(
        view.projects
            .iter()
            .filter(|p| !p.loose)
            .map(|p| p.id.as_str())
            .collect::<Vec<_>>(),
        [project.as_str()]
    );
    assert!(!listed(conn, &hidden).unwrap());
    assert!(listed(conn, &project).unwrap());
    assert!(!listed(conn, "no such project").unwrap());

    // Another chat in the same path, by its path: a project of its own, never this one.
    let same_path = db.chat(own);
    let (theirs, _) = place(&db, &same_path);
    assert_ne!(theirs, hidden);
    assert!(
        !rows::load_chat(conn, DEVICE, &same_path, 0)
            .unwrap()
            .unwrap()
            .marks
            .loose
    );

    // Nothing goes into it, and it is not changed like a project.
    let input = ProjectInput {
        name: "Mine".into(),
        color: None,
        default_agent: None,
        default_model: None,
    };
    for (what, command) in [
        (
            "a chat by its folder",
            OrganizationCommand::CreateChat {
                repos: None,
                id: "x1".into(),
                folder_id: hidden_folder.clone(),
                agent_id: "claude".into(),
            },
        ),
        (
            "a worktree of its folder",
            OrganizationCommand::CreateWorktreeChat {
                setup_worktree_id: None,
                id: "x2".into(),
                source_folder_id: hidden_folder.clone(),
                path: "/elsewhere".into(),
                agent_id: "claude".into(),
                title: None,
            },
        ),
        (
            "a second folder",
            OrganizationCommand::AddFolder {
                project_id: hidden.clone(),
                folder: "/elsewhere".into(),
                identity: None,
            },
        ),
        (
            "an ordinary chat moved into it",
            OrganizationCommand::MoveChat {
                id: ordinary.clone(),
                project_id: hidden.clone(),
                folder_id: None,
                preserves_folder: true,
            },
        ),
        (
            "a new name",
            OrganizationCommand::UpdateProject {
                id: hidden.clone(),
                input,
            },
        ),
        (
            "a chat without a folder moved into another's",
            OrganizationCommand::Loose(Command::Move {
                chat_id: loose(&db, "two", "/home/me/Ghost/2026-12-30-c3f5").0,
                project_id: hidden.clone(),
                folder_id: hidden_folder.clone(),
                as_read: read(&db, "two"),
                carried: None,
            }),
        ),
    ] {
        assert!(
            organization::execute(conn, DEVICE, 2, command).is_err(),
            "{what}"
        );
    }
    assert_eq!(place(&db, &ordinary), (project.clone(), folder));

    // What a project has and this chat has not: memory, variables, a factory, a removal to undo.
    for command in [
        memory::Command::Read(hidden.clone()),
        memory::Command::ReadChat(chat.clone()),
        memory::Command::History(hidden.clone()),
        memory::Command::Export(hidden.clone()),
    ] {
        assert!(memory::execute(conn, command, 2).is_err());
    }
    assert!(matches!(
        project_env::execute(conn, project_env::Command::List(hidden.clone())).unwrap(),
        project_env::Reply::Vars(None)
    ));
    assert!(coordinator::execute(conn, coordinator::Command::Snapshot(hidden.clone()), 2).is_err());
    for target in [
        WorkspaceRemovalTarget::Project { id: hidden.clone() },
        WorkspaceRemovalTarget::Folder {
            id: hidden_folder.clone(),
        },
    ] {
        assert!(workspace_removal::inspect(conn, DEVICE, target).is_err());
    }
    conn.execute_batch(&format!(
        "UPDATE projects SET deleted=1 WHERE id='{hidden}'; UPDATE project_folders SET deleted=1 WHERE id='{hidden_folder}';"
    ))
    .unwrap();
    let workspace_removal::Reply::List(removed) =
        workspace_removal::execute(conn, DEVICE, 3, workspace_removal::Command::List).unwrap()
    else {
        panic!("not a list");
    };
    assert!(removed.is_empty(), "Removed projects: {removed:?}");
}

/// Its prompt goes out like any other, without a memory that nobody shares.
#[test]
fn a_prompt_in_a_chat_without_a_folder_takes_no_project_memory() {
    let db = TestDb::new();
    let (chat, _) = loose(&db, "one", "/home/me/Ghost/2026-12-30-b2d4");
    let ordinary = db.chat("/code/app");
    let prepare = |chat: &str| {
        memory::execute(
            db.conn(),
            memory::Command::Snapshot {
                chat_id: chat.into(),
                prompt_id: format!("p-{chat}"),
                previous: None,
                embedded_context: None,
                tools: false,
            },
            2,
        )
        .unwrap()
    };
    assert!(matches!(prepare(&chat), memory::Reply::Snapshot(None)));
    assert!(matches!(
        prepare(&ordinary),
        memory::Reply::Snapshot(Some(_))
    ));
}

#[test]
fn made_a_project_it_is_one_like_any_other_and_stays_where_it_is() {
    let db = TestDb::new();
    let own = "/home/me/Ghost/2026-12-30-b2d4";
    let (chat, project) = loose(&db, "one", own);
    let before = place(&db, &chat);
    let make = || {
        run(
            &db,
            5,
            Command::MakeProject {
                chat_id: chat.clone(),
                name: "Crash log".into(),
                identity: Some(FolderIdentity::Local),
            },
        )
    };
    let view = make().unwrap();
    let made = view.projects.iter().find(|p| p.id == project).unwrap();
    assert!(!made.loose);
    assert_eq!(made.name, "Crash log");
    assert_eq!(made.created_at, 5, "made now, so it stands first");
    assert_eq!(made.default_agent.as_deref(), Some("claude"));
    assert_eq!(made.folders[0].path.as_deref(), Some(own));
    assert_eq!(place(&db, &chat), before);
    assert!(listed(db.conn(), &project).unwrap());
    // From here on the folder is a project's: another chat there joins it.
    assert_eq!(place(&db, &db.chat(own)).0, project);
    assert!(refusal(make()).contains(IN_A_PROJECT));
}

#[test]
fn moved_with_its_own_session_it_goes_on_in_the_other_folder() {
    let db = TestDb::new();
    let (chat, hidden) = loose(&db, "one", "/home/me/Ghost/2026-12-30-b2d4");
    session(
        &db,
        &chat,
        "claude",
        "native-1",
        "/home/me/Ghost/2026-12-30-b2d4",
    );
    let (project, folder) = place(&db, &db.chat("/code/app"));
    let carried = PendingContinuation {
        handoff: "Working folder changes".into(),
        ..Default::default()
    };
    let moved = move_to(&db, &chat, &project, &folder, Some(carried.clone())).unwrap();
    assert_eq!(place(&db, &chat), (project, folder));
    assert!(gone(&db, &hidden), "nothing is left in the hidden project");
    let load = moved.load.expect("what its actor goes on with");
    assert_eq!(load.chat.folder, PathBuf::from("/code/app"));
    assert_eq!(load.continuation, Some(carried));
    assert!(!load.marks.loose);
    let session = load.agent_session.unwrap();
    assert_eq!(session.native_session_id.as_deref(), Some("native-1"));
    assert_eq!(session.cwd, PathBuf::from("/code/app"));
}

#[test]
fn moved_as_text_the_old_session_stays_as_it_was() {
    let db = TestDb::new();
    let conn = db.conn();
    let own = "/home/me/Ghost/2026-12-30-b2d4";
    let (chat, _) = loose(&db, "one", own);
    session(&db, &chat, "claude", "native-1", own);
    let key = crate::chatstore::terminal_session_key(DEVICE, &chat);
    conn.execute(
        "INSERT INTO settings (key,value,updated_at) VALUES (?1,'{}',1)",
        [&key],
    )
    .unwrap();
    let (project, folder) = place(&db, &db.chat("/code/app"));
    let carried = PendingContinuation {
        handoff: "Everything said so far".into(),
        force_fresh: true,
        ..Default::default()
    };
    let load = move_to(&db, &chat, &project, &folder, Some(carried))
        .unwrap()
        .load
        .unwrap();
    assert_eq!(load.agent_session.unwrap().cwd, PathBuf::from(own));
    assert!(load.continuation.unwrap().force_fresh);
    assert!(
        conn.query_row("SELECT 1 FROM settings WHERE key=?1", [&key], |_| Ok(()))
            .is_err(),
        "the terminal begins anew where the chat is now"
    );
}

#[test]
fn a_move_that_does_not_fit_changes_nothing() {
    let db = TestDb::new();
    let (chat, hidden) = loose(&db, "one", "/home/me/Ghost/2026-12-30-b2d4");
    let before = place(&db, &chat);
    let (project, folder) = place(&db, &db.chat("/code/app"));
    let (other, _) = place(&db, &db.chat("/code/other"));
    // A folder of another project, one that is not on this computer, a project that is gone.
    assert!(refusal(move_to(&db, &chat, &other, &folder, None)).contains(FOLDER_GONE));
    db.conn()
        .execute(
            "UPDATE folder_locations SET device_id='another' WHERE folder_id=?1",
            [&folder],
        )
        .unwrap();
    assert!(refusal(move_to(&db, &chat, &project, &folder, None)).contains(FOLDER_GONE));
    db.conn()
        .execute("UPDATE folder_locations SET device_id='dev'", [])
        .unwrap();
    db.conn()
        .execute("UPDATE projects SET deleted=1 WHERE id=?1", [&project])
        .unwrap();
    assert!(refusal(move_to(&db, &chat, &project, &folder, None)).contains(PROJECT_GONE));
    db.conn()
        .execute("UPDATE projects SET deleted=0 WHERE id=?1", [&project])
        .unwrap();
    // The chat went on after the move was worked out.
    let as_read = read(&db, &chat);
    db.turn(&chat, "t", 1, 0);
    let late = run(
        &db,
        20,
        Command::Move {
            chat_id: chat.clone(),
            project_id: project.clone(),
            folder_id: folder.clone(),
            as_read,
            carried: None,
        },
    );
    assert!(refusal(late).contains(WENT_ON));
    assert_eq!(place(&db, &chat), before);
    assert!(!gone(&db, &hidden));
    // A chat in a project takes the ordinary road.
    let ordinary = db.chat("/code/app");
    assert!(refusal(move_to(&db, &ordinary, &other, &folder, None)).contains(IN_A_PROJECT));
}

fn delete(db: &TestDb, chat: &str) -> bool {
    db.conn()
        .execute("UPDATE chats SET archived=1 WHERE id=?1", [chat])
        .unwrap();
    let updated_at = read(db, chat).updated_at;
    retain(
        db.conn(),
        DEVICE,
        30,
        &Candidate {
            id: chat.into(),
            updated_at,
            action: Action::Manual,
        },
        None,
    )
    .unwrap()
}

#[test]
fn the_hidden_project_goes_with_its_last_chat() {
    let db = TestDb::new();
    let (chat, hidden) = loose(&db, "one", "/home/me/Ghost/2026-12-30-b2d4");
    // A fork works in the same folder, in the same hidden project.
    db.conn()
        .execute(
            "INSERT INTO chats (id,project_id,folder_id,active_agent,created_at,updated_at,device_id,agent_host) \
             SELECT 'fork',project_id,folder_id,active_agent,2,2,device_id,agent_host FROM chats WHERE id=?1",
            [&chat],
        )
        .unwrap();
    assert!(delete(&db, &chat));
    assert!(!gone(&db, &hidden), "the fork is still in it");
    assert!(delete(&db, "fork"));
    assert!(gone(&db, &hidden));
    let folder: String = db
        .conn()
        .query_row("SELECT path FROM folder_locations", [], |r| r.get(0))
        .unwrap();
    assert_eq!(folder, "/home/me/Ghost/2026-12-30-b2d4");
    // An ordinary project stays when its last chat is deleted.
    let ordinary = db.chat("/code/app");
    let (project, _) = place(&db, &ordinary);
    assert!(delete(&db, &ordinary));
    assert!(!gone(&db, &project));
}

/// What a chat's own next prompt carries never keeps it from being deleted: a moved chat, or one
/// that went on with another agent, could otherwise never go.
#[test]
fn a_chat_that_moved_can_still_be_deleted_and_one_that_was_forked_cannot() {
    let db = TestDb::new();
    let (chat, _) = loose(&db, "one", "/home/me/Ghost/2026-12-30-b2d4");
    let (project, folder) = place(&db, &db.chat("/code/app"));
    move_to(
        &db,
        &chat,
        &project,
        &folder,
        Some(PendingContinuation {
            handoff: "Working folder changes".into(),
            force_fresh: true,
            ..Default::default()
        }),
    )
    .unwrap();
    assert!(
        conversation::pending(db.conn(), &chat).unwrap().is_some(),
        "it waits for the next message"
    );
    db.conn()
        .execute(
            "INSERT INTO chats (id,project_id,folder_id,active_agent,created_at,updated_at,device_id,agent_host) \
             SELECT 'fork',project_id,folder_id,active_agent,2,2,device_id,agent_host FROM chats WHERE id=?1",
            [&chat],
        )
        .unwrap();
    db.conn()
        .execute(
            "INSERT INTO chat_continuations (chat_id,source_chat_id,source_turn_id,pending_json,created_at,device_id) VALUES ('fork',?1,NULL,'{}',1,'dev')",
            [&chat],
        )
        .unwrap();
    assert!(!delete(&db, &chat));
    assert!(!delete(&db, "fork"));
    db.conn()
        .execute("DELETE FROM chat_continuations WHERE chat_id='fork'", [])
        .unwrap();
    assert!(delete(&db, &chat));
}
