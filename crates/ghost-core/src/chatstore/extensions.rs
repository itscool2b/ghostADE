//! Extensions as the database keeps them (migration 0027, `plugins.sql`): what was added, what their
//! programs did, and their cards under chats. What a file says was checked by [`crate::extensions`]
//! before it comes here.

use ghost_protocol::Millis;
use ghost_protocol::extensions::{
    ExtensionFile, ExtensionGiven, ExtensionOutcome, ExtensionRun, ExtensionTrigger,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::extensions::fetch::Origin;
use crate::extensions::package::Entry;

/// How many starts of an extension's programs are kept, the newest.
pub(crate) const RUNS_KEPT: u32 = 100;

/// One extension as the profile keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Kept {
    pub(crate) file: ExtensionFile,
    pub(crate) origin: Origin,
    /// Names exactly its files, and the folder they are in.
    pub(crate) digest: String,
    pub(crate) files: Vec<Entry>,
    pub(crate) given: ExtensionGiven,
    pub(crate) on: bool,
    pub(crate) stopped: Option<String>,
    pub(crate) added_at: Millis,
    pub(crate) updated_at: Millis,
    pub(crate) last_used_at: Option<Millis>,
    /// When its schedule last started it.
    pub(crate) scheduled_at: Option<Millis>,
}

/// A card as it is kept; its extension's name is the service's to add.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Card {
    pub(crate) chat_id: String,
    pub(crate) extension_id: String,
    pub(crate) markdown: String,
    pub(crate) cut: bool,
    pub(crate) at: Millis,
}

/// What the engine has to know about a chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct About {
    pub(crate) project_id: String,
    /// It works for another chat, not for the person: a side chat, or a worker of a coordinated
    /// project.
    pub(crate) aside: bool,
}

pub(crate) enum Command {
    /// Every extension, in no order.
    List,
    /// Adds one, or puts a new version in the place of the last: when it was added stays.
    Put(Box<Kept>),
    /// Switches one on or off; `stopped` says why when Ghost did it.
    Switch {
        id: String,
        on: bool,
        stopped: Option<String>,
    },
    Give {
        id: String,
        given: ExtensionGiven,
    },
    /// Forgets it with its log and its cards.
    Remove(String),
    /// A program starts, or was about to.
    Begin {
        extension_id: String,
        run: Box<ExtensionRun>,
    },
    /// It ended. One that was forgotten meanwhile stays forgotten.
    End(Box<ExtensionRun>),
    /// What a Ghost that did not close by itself left as running.
    Settle,
    /// The log of one, newest first.
    Runs(String),
    Cards(String),
    /// Puts a card under a chat in place of the extension's last one there.
    PutCard(Box<Card>),
    DropCard {
        chat_id: String,
        extension_id: String,
    },
    About(String),
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Reply {
    List(Vec<Kept>),
    Runs(Vec<ExtensionRun>),
    Cards(Vec<Card>),
    About(Option<About>),
    /// Whether anything was there to change.
    Done(bool),
}

impl Command {
    pub(crate) fn read_only(&self) -> bool {
        matches!(
            self,
            Self::List | Self::Runs(_) | Self::Cards(_) | Self::About(_)
        )
    }

    pub(crate) fn bytes(&self) -> usize {
        512 + match self {
            Self::Put(kept) => kept.files.len() * 256 + 64 * 1024,
            Self::Begin { run, .. } | Self::End(run) => run.output.len() + run.errors.len(),
            Self::PutCard(card) => card.markdown.len(),
            _ => 0,
        }
    }
}

pub(crate) fn execute(conn: &Connection, command: Command) -> rusqlite::Result<Reply> {
    match command {
        Command::List => list(conn).map(Reply::List),
        Command::Put(kept) => {
            conn.prepare_cached(
                "INSERT INTO extensions (id, source, digest, manifest, files, given, enabled, \
                 stopped, added_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) \
                 ON CONFLICT (id) DO UPDATE SET source = excluded.source, \
                 digest = excluded.digest, manifest = excluded.manifest, files = excluded.files, \
                 given = excluded.given, enabled = excluded.enabled, stopped = excluded.stopped, \
                 updated_at = excluded.updated_at",
            )?
            .execute(params![
                kept.file.id,
                json(&kept.origin)?,
                kept.digest,
                json(&kept.file)?,
                json(&kept.files)?,
                json(&kept.given)?,
                kept.on,
                kept.stopped,
                kept.added_at,
                kept.updated_at,
            ])?;
            Ok(Reply::Done(true))
        }
        Command::Switch { id, on, stopped } => {
            let changed = conn
                .prepare_cached("UPDATE extensions SET enabled = ?2, stopped = ?3 WHERE id = ?1")?
                .execute(params![id, on, stopped])?;
            Ok(Reply::Done(changed > 0))
        }
        Command::Give { id, given } => {
            let changed = conn
                .prepare_cached("UPDATE extensions SET given = ?2 WHERE id = ?1")?
                .execute(params![id, json(&given)?])?;
            Ok(Reply::Done(changed > 0))
        }
        Command::Remove(id) => {
            for sql in [
                "DELETE FROM extension_cards WHERE extension_id = ?1",
                "DELETE FROM extension_runs WHERE extension_id = ?1",
            ] {
                conn.prepare_cached(sql)?.execute(params![id])?;
            }
            let changed = conn
                .prepare_cached("DELETE FROM extensions WHERE id = ?1")?
                .execute(params![id])?;
            Ok(Reply::Done(changed > 0))
        }
        Command::Begin { extension_id, run } => begin(conn, &extension_id, &run),
        Command::End(run) => {
            let changed = conn
                .prepare_cached(
                    "UPDATE extension_runs SET took = ?2, outcome = ?3, exit_code = ?4, \
                     output = ?5, errors = ?6 WHERE id = ?1",
                )?
                .execute(params![
                    run.id,
                    run.took,
                    run.outcome.word(),
                    run.exit_code,
                    run.output,
                    run.errors
                ])?;
            Ok(Reply::Done(changed > 0))
        }
        Command::Settle => {
            let changed = conn
                .prepare_cached("UPDATE extension_runs SET outcome = ?1 WHERE outcome = ?2")?
                .execute(params![
                    ExtensionOutcome::Stopped.word(),
                    ExtensionOutcome::Running.word()
                ])?;
            Ok(Reply::Done(changed > 0))
        }
        Command::Runs(id) => runs(conn, &id).map(Reply::Runs),
        Command::Cards(chat_id) => cards(conn, &chat_id).map(Reply::Cards),
        Command::PutCard(card) => {
            // Either may be gone by the time the program is done.
            let changed = conn
                .prepare_cached(
                    "INSERT OR REPLACE INTO extension_cards \
                     (chat_id, extension_id, markdown, cut, created_at) \
                     SELECT c.id, e.id, ?3, ?4, ?5 FROM chats c, extensions e \
                     WHERE c.id = ?1 AND c.deleted = 0 AND e.id = ?2",
                )?
                .execute(params![
                    card.chat_id,
                    card.extension_id,
                    card.markdown,
                    card.cut,
                    card.at
                ])?;
            Ok(Reply::Done(changed > 0))
        }
        Command::DropCard {
            chat_id,
            extension_id,
        } => {
            let changed = conn
                .prepare_cached(
                    "DELETE FROM extension_cards WHERE chat_id = ?1 AND extension_id = ?2",
                )?
                .execute(params![chat_id, extension_id])?;
            Ok(Reply::Done(changed > 0))
        }
        Command::About(chat_id) => about(conn, &chat_id).map(Reply::About),
    }
}

fn list(conn: &Connection) -> rusqlite::Result<Vec<Kept>> {
    let mut statement = conn.prepare_cached(
        "SELECT manifest, source, digest, files, given, enabled, stopped, added_at, updated_at, \
         last_used_at, scheduled_at FROM extensions",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(Kept {
                file: read(row, 0)?,
                origin: read(row, 1)?,
                digest: row.get(2)?,
                files: read(row, 3)?,
                given: read(row, 4)?,
                on: row.get(5)?,
                stopped: row.get(6)?,
                added_at: row.get(7)?,
                updated_at: row.get(8)?,
                last_used_at: row.get(9)?,
                scheduled_at: row.get(10)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<Kept>>>()?;
    Ok(rows)
}

fn begin(conn: &Connection, extension_id: &str, run: &ExtensionRun) -> rusqlite::Result<Reply> {
    // Nothing is noted for one that was removed a moment ago.
    let known = conn
        .prepare_cached(
            "UPDATE extensions SET last_used_at = ?2, \
             scheduled_at = CASE WHEN ?3 THEN ?2 ELSE scheduled_at END WHERE id = ?1",
        )?
        .execute(params![
            extension_id,
            run.started_at,
            run.event == Some(ExtensionTrigger::Schedule)
        ])?;
    if known == 0 {
        return Ok(Reply::Done(false));
    }
    conn.prepare_cached(
        "INSERT INTO extension_runs (id, extension_id, command, event, chat_id, started_at, took, \
         outcome, exit_code, output, errors) \
         VALUES (?1, ?2, ?3, ?4, (SELECT id FROM chats WHERE id = ?5), ?6, ?7, ?8, ?9, ?10, ?11)",
    )?
    .execute(params![
        run.id,
        extension_id,
        run.command,
        run.event.map(ExtensionTrigger::word),
        run.chat_id,
        run.started_at,
        run.took,
        run.outcome.word(),
        run.exit_code,
        run.output,
        run.errors
    ])?;
    conn.prepare_cached(
        "DELETE FROM extension_runs WHERE extension_id = ?1 AND id NOT IN \
         (SELECT id FROM extension_runs WHERE extension_id = ?1 \
          ORDER BY started_at DESC, id DESC LIMIT ?2)",
    )?
    .execute(params![extension_id, RUNS_KEPT])?;
    Ok(Reply::Done(true))
}

fn runs(conn: &Connection, extension_id: &str) -> rusqlite::Result<Vec<ExtensionRun>> {
    let mut statement = conn.prepare_cached(
        "SELECT id, command, event, chat_id, started_at, took, outcome, exit_code, output, errors \
         FROM extension_runs WHERE extension_id = ?1 ORDER BY started_at DESC, id DESC LIMIT ?2",
    )?;
    statement
        .query_map(params![extension_id, RUNS_KEPT], |row| {
            let event: Option<String> = row.get(2)?;
            let outcome: String = row.get(6)?;
            Ok(ExtensionRun {
                id: row.get(0)?,
                command: row.get(1)?,
                event: event.as_deref().and_then(ExtensionTrigger::of),
                chat_id: row.get(3)?,
                started_at: row.get(4)?,
                took: row.get(5)?,
                outcome: ExtensionOutcome::of(&outcome).unwrap_or(ExtensionOutcome::Failed),
                exit_code: row.get(7)?,
                output: row.get(8)?,
                errors: row.get(9)?,
            })
        })?
        .collect()
}

fn cards(conn: &Connection, chat_id: &str) -> rusqlite::Result<Vec<Card>> {
    let mut statement = conn.prepare_cached(
        "SELECT chat_id, extension_id, markdown, cut, created_at FROM extension_cards \
         WHERE chat_id = ?1 ORDER BY created_at DESC, extension_id",
    )?;
    statement
        .query_map(params![chat_id], |row| {
            Ok(Card {
                chat_id: row.get(0)?,
                extension_id: row.get(1)?,
                markdown: row.get(2)?,
                cut: row.get(3)?,
                at: row.get(4)?,
            })
        })?
        .collect()
}

fn about(conn: &Connection, chat_id: &str) -> rusqlite::Result<Option<About>> {
    conn.prepare_cached(
        "SELECT c.project_id, EXISTS (SELECT 1 FROM side_chats s WHERE s.chat_id = c.id) \
         OR EXISTS (SELECT 1 FROM coordinator_workers w WHERE w.chat_id = c.id) \
         FROM chats c WHERE c.id = ?1 AND c.deleted = 0",
    )?
    .query_row(params![chat_id], |row| {
        Ok(About {
            project_id: row.get(0)?,
            aside: row.get(1)?,
        })
    })
    .optional()
}

fn json<T: serde::Serialize>(value: &T) -> rusqlite::Result<String> {
    serde_json::to_string(value)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
}

fn read<T: serde::de::DeserializeOwned>(row: &rusqlite::Row, column: usize) -> rusqlite::Result<T> {
    let text: String = row.get(column)?;
    serde_json::from_str(&text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

#[cfg(test)]
mod tests {
    use ghost_protocol::extensions::ExtensionRights;

    use super::*;
    use crate::chatstore::test_support::TestDb;

    fn kept(id: &str) -> Kept {
        let file = format!(
            r#"{{"id":"{id}","name":"Tell","version":"1.0.0","description":"Tells.","author":"Ada","rights":{{"read":true}},"events":[{{"on":"schedule","every_minutes":60,"run":["node","main.mjs"]}}]}}"#
        );
        Kept {
            file: crate::extensions::manifest::read(file.as_bytes()).expect("the file"),
            origin: Origin::Folder {
                path: "/home/ada/tell".into(),
            },
            digest: "d1".into(),
            files: vec![Entry {
                path: "main.mjs".into(),
                bytes: 3,
                sha256: "00".into(),
                executable: false,
            }],
            given: ExtensionGiven {
                rights: ExtensionRights {
                    read: true,
                    ..Default::default()
                },
                projects: Some(vec!["p1".into()]),
                day_limit: Some(3),
            },
            on: true,
            stopped: None,
            added_at: 10,
            updated_at: 10,
            last_used_at: None,
            scheduled_at: None,
        }
    }

    fn run(id: &str, at: Millis, chat: Option<&str>) -> Box<ExtensionRun> {
        Box::new(ExtensionRun {
            id: id.into(),
            command: None,
            event: Some(ExtensionTrigger::ChatFinished),
            chat_id: chat.map(str::to_owned),
            started_at: at,
            took: None,
            outcome: ExtensionOutcome::Running,
            exit_code: None,
            output: String::new(),
            errors: String::new(),
        })
    }

    fn put(conn: &Connection, kept: &Kept) {
        execute(conn, Command::Put(Box::new(kept.clone()))).expect("put");
    }

    fn listed(conn: &Connection) -> Vec<Kept> {
        match execute(conn, Command::List).expect("list") {
            Reply::List(list) => list,
            other => panic!("{other:?}"),
        }
    }

    fn logged(conn: &Connection, id: &str) -> Vec<ExtensionRun> {
        match execute(conn, Command::Runs(id.into())).expect("runs") {
            Reply::Runs(runs) => runs,
            other => panic!("{other:?}"),
        }
    }

    fn carded(conn: &Connection, chat: &str) -> Vec<Card> {
        match execute(conn, Command::Cards(chat.into())).expect("cards") {
            Reply::Cards(cards) => cards,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn what_was_added_reads_back_and_a_new_version_takes_its_place() {
        let db = TestDb::new();
        let conn = db.conn();
        assert!(listed(conn).is_empty());
        let first = kept("tell");
        put(conn, &first);
        put(conn, &kept("other"));
        assert_eq!(listed(conn).len(), 2);
        assert!(listed(conn).contains(&first));
        execute(
            conn,
            Command::Begin {
                extension_id: "tell".into(),
                run: run("r1", 20, None),
            },
        )
        .expect("begin");

        let mut second = kept("tell");
        second.digest = "d2".into();
        second.origin = Origin::Github {
            repository: "ada/tools".into(),
            folder: "tell".into(),
            reference: Some("main".into()),
            ssh: false,
            commit: "c".into(),
            tree: "t".into(),
        };
        second.added_at = 99;
        second.updated_at = 30;
        put(conn, &second);
        let now = listed(conn)
            .into_iter()
            .find(|kept| kept.file.id == "tell")
            .expect("still there");
        assert_eq!((now.digest.as_str(), now.updated_at), ("d2", 30));
        assert_eq!(now.origin, second.origin);
        assert_eq!(now.added_at, 10, "when it was added stays");
        assert_eq!(now.last_used_at, Some(20), "and when it was used");
        assert_eq!(logged(conn, "tell").len(), 1, "and its log");
    }

    #[test]
    fn switching_and_giving_change_one_extension_and_say_when_it_is_gone() {
        let db = TestDb::new();
        let conn = db.conn();
        put(conn, &kept("tell"));
        put(conn, &kept("other"));
        let off = |id: &str| Command::Switch {
            id: id.into(),
            on: false,
            stopped: Some("Too busy.".into()),
        };
        assert_eq!(execute(conn, off("tell")).unwrap(), Reply::Done(true));
        assert_eq!(execute(conn, off("gone")).unwrap(), Reply::Done(false));
        let given = ExtensionGiven::default();
        execute(
            conn,
            Command::Give {
                id: "tell".into(),
                given: given.clone(),
            },
        )
        .unwrap();
        for kept in listed(conn) {
            let tell = kept.file.id == "tell";
            assert_eq!(kept.on, !tell);
            assert_eq!(kept.stopped.as_deref(), tell.then_some("Too busy."));
            assert_eq!(kept.given == given, tell);
        }
    }

    #[test]
    fn the_log_keeps_the_newest_and_a_run_ends_once_it_is_there() {
        let db = TestDb::new();
        let conn = db.conn();
        let chat = db.chat("a chat");
        put(conn, &kept("tell"));
        put(conn, &kept("other"));
        execute(
            conn,
            Command::Begin {
                extension_id: "other".into(),
                run: run("theirs", 1, None),
            },
        )
        .unwrap();
        for n in 0..RUNS_KEPT + 5 {
            let begun = execute(
                conn,
                Command::Begin {
                    extension_id: "tell".into(),
                    run: run(&format!("r{n:03}"), 100 + i64::from(n), Some(&chat)),
                },
            )
            .unwrap();
            assert_eq!(begun, Reply::Done(true));
        }
        let runs = logged(conn, "tell");
        assert_eq!(runs.len(), RUNS_KEPT as usize);
        assert_eq!(runs[0].id, format!("r{:03}", RUNS_KEPT + 4), "newest first");
        assert_eq!(runs[0].chat_id.as_deref(), Some(chat.as_str()));
        assert_eq!(logged(conn, "other").len(), 1, "another one's log stays");

        let mut ended = *run(&runs[0].id, 0, None);
        ended.outcome = ExtensionOutcome::Failed;
        ended.exit_code = Some(2);
        ended.took = Some(15);
        ended.errors = "no luck".into();
        execute(conn, Command::End(Box::new(ended))).unwrap();
        let first = &logged(conn, "tell")[0];
        assert_eq!(
            (first.outcome, first.exit_code, first.took, &*first.errors),
            (ExtensionOutcome::Failed, Some(2), Some(15), "no luck")
        );
        assert_eq!(first.started_at, 204, "what the start said stays");

        execute(conn, Command::Settle).unwrap();
        assert!(
            logged(conn, "tell")
                .iter()
                .all(|run| run.outcome != ExtensionOutcome::Running)
        );
        let gone = execute(
            conn,
            Command::Begin {
                extension_id: "gone".into(),
                run: run("late", 1, None),
            },
        )
        .unwrap();
        assert_eq!(gone, Reply::Done(false));
    }

    #[test]
    fn one_card_for_each_extension_and_chat_until_either_is_gone() {
        let db = TestDb::new();
        let conn = db.conn();
        let chat = db.chat("a chat");
        put(conn, &kept("tell"));
        put(conn, &kept("other"));
        let card = |extension: &str, text: &str, at| {
            Command::PutCard(Box::new(Card {
                chat_id: chat.clone(),
                extension_id: extension.into(),
                markdown: text.into(),
                cut: false,
                at,
            }))
        };
        execute(conn, card("tell", "one", 1)).unwrap();
        execute(conn, card("other", "two", 2)).unwrap();
        execute(conn, card("tell", "three", 3)).unwrap();
        assert_eq!(
            execute(conn, card("gone", "four", 4)).unwrap(),
            Reply::Done(false)
        );
        let texts = |conn: &Connection| -> Vec<String> {
            carded(conn, &chat)
                .into_iter()
                .map(|card| card.markdown)
                .collect()
        };
        assert_eq!(texts(conn), ["three", "two"]);
        execute(
            conn,
            Command::DropCard {
                chat_id: chat.clone(),
                extension_id: "other".into(),
            },
        )
        .unwrap();
        assert_eq!(texts(conn), ["three"]);
        execute(
            conn,
            Command::Begin {
                extension_id: "tell".into(),
                run: run("r1", 1, Some(&chat)),
            },
        )
        .unwrap();
        assert_eq!(
            execute(conn, Command::Remove("tell".into())).unwrap(),
            Reply::Done(true)
        );
        assert!(texts(conn).is_empty(), "its cards go with it");
        assert!(logged(conn, "tell").is_empty(), "and its log");
        assert_eq!(listed(conn).len(), 1);

        conn.execute("UPDATE chats SET deleted = 1 WHERE id = ?1", [&chat])
            .unwrap();
        assert_eq!(
            execute(conn, card("other", "late", 5)).unwrap(),
            Reply::Done(false),
            "a chat that was deleted gets none"
        );
    }

    #[test]
    fn a_chat_that_works_for_another_is_known_as_that() {
        let db = TestDb::new();
        let conn = db.conn();
        let about = |chat: &str| match execute(conn, Command::About(chat.into())).unwrap() {
            Reply::About(about) => about,
            other => panic!("{other:?}"),
        };
        let chat = db.chat("a chat");
        let side = db.chat("a side chat");
        conn.execute(
            "INSERT INTO side_chats (chat_id, about_chat_id, created_at) VALUES (?1, ?2, 1)",
            [&side, &chat],
        )
        .unwrap();
        assert!(!about(&chat).expect("known").aside);
        assert!(about(&side).expect("known").aside);
        assert_eq!(about("no such chat"), None);
        conn.execute("UPDATE chats SET deleted = 1 WHERE id = ?1", [&chat])
            .unwrap();
        assert_eq!(about(&chat), None);
    }

    /// It holds over a restart, and however much the log has turned over since.
    #[test]
    fn a_schedules_last_start_is_known_after_a_restart() {
        let db = TestDb::new();
        let conn = db.conn();
        put(conn, &kept("tell"));
        assert_eq!(listed(conn)[0].scheduled_at, None);
        for (id, at, event) in [
            ("a", 40, ExtensionTrigger::Schedule),
            ("b", 50, ExtensionTrigger::Schedule),
            ("c", 60, ExtensionTrigger::ChatFinished),
        ] {
            let mut run = run(id, at, None);
            run.event = Some(event);
            execute(
                conn,
                Command::Begin {
                    extension_id: "tell".into(),
                    run,
                },
            )
            .unwrap();
        }
        assert_eq!(listed(conn)[0].scheduled_at, Some(50));
        assert_eq!(listed(conn)[0].last_used_at, Some(60));
        put(conn, &kept("tell"));
        assert_eq!(
            listed(conn)[0].scheduled_at,
            Some(50),
            "a new version goes on from there"
        );
    }
}
