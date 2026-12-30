//! A project's variables as the database keeps them (migration 0023): sealed by
//! [`crate::project_env`] before they arrive, and never opened here.

use crate::project_env::{MAX_BYTES, MAX_VARS, SealedVar};
use ghost_protocol::Millis;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::BTreeMap;

pub(crate) enum Command {
    /// A project's variables, by name; `None` when there is no such project.
    List(String),
    /// A chat's project and its variables.
    ForChat(String),
    /// The chats of a project, to tell them of a change.
    Chats(String),
    /// What text from these projects must not show (from each there is, when none are named): their
    /// secrets, and those of every other project that has one of their folders too.
    Secrets {
        projects: Option<Vec<String>>,
    },
    /// Adds or replaces variables: all of them, or none when one would break a limit.
    Set {
        project_id: String,
        vars: Vec<SealedVar>,
    },
    Remove {
        project_id: String,
        name: String,
    },
}

pub(crate) enum Reply {
    Vars(Option<Vec<SealedVar>>),
    ForChat {
        project_id: Option<String>,
        vars: Vec<SealedVar>,
    },
    Chats(Vec<String>),
    /// The projects asked for that are here, by id and name, and the secrets of each.
    Secrets {
        projects: Vec<(String, String)>,
        secrets: Vec<SecretOf>,
    },
    /// The write was refused, and why, said as it can be shown.
    Refused(String),
    Done,
}

/// A secret, and the project whose text must not show it.
pub(crate) struct SecretOf {
    pub(crate) hidden_in: String,
    /// The project it belongs to, which it is sealed for: another one when both have a folder.
    pub(crate) project_id: String,
    pub(crate) var: SealedVar,
}

impl Command {
    pub(crate) fn read_only(&self) -> bool {
        matches!(
            self,
            Self::List(_) | Self::ForChat(_) | Self::Chats(_) | Self::Secrets { .. }
        )
    }

    pub(crate) fn bytes(&self) -> usize {
        512 + match self {
            Self::Set { vars, .. } => vars
                .iter()
                .map(|var| var.name.len() + var.nonce.len() + var.sealed.len())
                .sum(),
            Self::Secrets { projects } => projects.iter().flatten().map(String::len).sum(),
            _ => 0,
        }
    }
}

pub(crate) fn execute(conn: &Connection, command: Command) -> rusqlite::Result<Reply> {
    match command {
        Command::List(project_id) => {
            if !exists(conn, &project_id)? {
                return Ok(Reply::Vars(None));
            }
            Ok(Reply::Vars(Some(vars(conn, &project_id)?)))
        }
        Command::ForChat(chat_id) => {
            let project_id: Option<String> = conn
                .prepare_cached("SELECT project_id FROM chats WHERE id = ?1 AND deleted = 0")?
                .query_row(params![chat_id], |row| row.get(0))
                .optional()?;
            let vars = match &project_id {
                Some(project_id) => vars(conn, project_id)?,
                None => Vec::new(),
            };
            Ok(Reply::ForChat { project_id, vars })
        }
        Command::Chats(project_id) => {
            let mut statement =
                conn.prepare_cached("SELECT id FROM chats WHERE project_id = ?1 AND deleted = 0")?;
            let chats = statement
                .query_map(params![project_id], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(Reply::Chats(chats))
        }
        Command::Secrets { projects } => secrets(conn, projects),
        Command::Set {
            project_id,
            vars: new,
        } => {
            if !exists(conn, &project_id)? {
                return Ok(Reply::Refused(
                    "This project is no longer here. Refresh and try again.".into(),
                ));
            }
            let mut sizes: BTreeMap<String, usize> = vars(conn, &project_id)?
                .into_iter()
                .map(|var| (var.name.clone(), var.size()))
                .collect();
            for var in &new {
                sizes.insert(var.name.clone(), var.size());
            }
            if sizes.len() > MAX_VARS {
                return Ok(Reply::Refused(format!(
                    "A project holds at most {MAX_VARS} variables. Delete one to add another."
                )));
            }
            if sizes.values().sum::<usize>() > MAX_BYTES {
                return Ok(Reply::Refused(format!(
                    "A project's variables hold at most {} KB in all, names and values together.",
                    MAX_BYTES / 1024
                )));
            }
            let mut put = conn.prepare_cached(
                "INSERT INTO project_env (project_id, name, secret, nonce, sealed, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
                 ON CONFLICT (project_id, name) DO UPDATE SET secret = excluded.secret, \
                 nonce = excluded.nonce, sealed = excluded.sealed, updated_at = excluded.updated_at",
            )?;
            for var in new {
                put.execute(params![
                    project_id,
                    var.name,
                    var.secret,
                    var.nonce,
                    var.sealed,
                    var.updated_at
                ])?;
            }
            Ok(Reply::Done)
        }
        Command::Remove { project_id, name } => {
            conn.prepare_cached("DELETE FROM project_env WHERE project_id = ?1 AND name = ?2")?
                .execute(params![project_id, name])?;
            Ok(Reply::Done)
        }
    }
}

/// A project that is here: one removed to Removed projects keeps its variables, sealed, for when
/// it is restored, but takes no new ones.
fn exists(conn: &Connection, project_id: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .prepare_cached("SELECT 1 FROM projects WHERE id = ?1 AND deleted = 0")?
        .query_row(params![project_id], |_| Ok(()))
        .optional()?
        .is_some())
}

fn vars(conn: &Connection, project_id: &str) -> rusqlite::Result<Vec<SealedVar>> {
    let mut statement = conn.prepare_cached(
        "SELECT name, secret, nonce, sealed, updated_at FROM project_env \
         WHERE project_id = ?1 ORDER BY name",
    )?;
    statement
        .query_map(params![project_id], |row| {
            Ok(SealedVar {
                name: row.get(0)?,
                secret: row.get(1)?,
                nonce: row.get(2)?,
                sealed: row.get(3)?,
                updated_at: row.get::<_, Millis>(4)?,
            })
        })?
        .collect()
}

fn secrets(conn: &Connection, projects: Option<Vec<String>>) -> rusqlite::Result<Reply> {
    let asked = projects.map(|projects| serde_json::json!(projects).to_string());
    let known = conn
        .prepare_cached(
            "SELECT id, name FROM projects WHERE deleted = 0 \
             AND (?1 IS NULL OR id IN (SELECT value FROM json_each(?1)))",
        )?
        .query_map(params![asked], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(String, String)>>>()?;
    // One folder can be in two projects (a chat that moves takes its folder along): what one of
    // them calls a secret is one in the other's files too.
    let found = conn
        .prepare_cached(
            "WITH hidden(hidden_in, project_id) AS (\
               SELECT id, id FROM projects \
               UNION \
               SELECT mine.project_id, other.project_id FROM project_folders mine \
               JOIN folder_locations here ON here.folder_id = mine.id \
               JOIN folder_locations there \
                 ON there.path = here.path AND there.device_id = here.device_id \
               JOIN project_folders other ON other.id = there.folder_id \
               WHERE mine.deleted = 0 AND other.deleted = 0) \
             SELECT hidden.hidden_in, hidden.project_id, e.name, e.secret, e.nonce, e.sealed, \
               e.updated_at \
             FROM hidden \
             JOIN project_env e ON e.project_id = hidden.project_id AND e.secret = 1 \
             JOIN projects p ON p.id = hidden.project_id AND p.deleted = 0 \
             JOIN projects shown ON shown.id = hidden.hidden_in AND shown.deleted = 0 \
             WHERE ?1 IS NULL OR hidden.hidden_in IN (SELECT value FROM json_each(?1)) \
             ORDER BY hidden.hidden_in, hidden.project_id, e.name",
        )?
        .query_map(params![asked], |row| {
            Ok(SecretOf {
                hidden_in: row.get(0)?,
                project_id: row.get(1)?,
                var: SealedVar {
                    name: row.get(2)?,
                    secret: row.get(3)?,
                    nonce: row.get(4)?,
                    sealed: row.get(5)?,
                    updated_at: row.get::<_, Millis>(6)?,
                },
            })
        })?
        .collect::<rusqlite::Result<Vec<SecretOf>>>()?;
    Ok(Reply::Secrets {
        projects: known,
        secrets: found,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The tables the variables touch, then migration 0023 itself.
    fn db() -> Connection {
        let conn = Connection::open_in_memory().expect("open");
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '',
               deleted INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE project_folders (id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
               deleted INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE folder_locations (folder_id TEXT NOT NULL, device_id TEXT NOT NULL,
               path TEXT NOT NULL);
             CREATE TABLE chats (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects (id),
               deleted INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE line_edits (turn_id TEXT NOT NULL, chat_id TEXT NOT NULL,
               at INTEGER NOT NULL, PRIMARY KEY (turn_id, at));",
        )
        .expect("tables");
        conn.execute_batch(include_str!("../../migrations/0023_projects.sql"))
            .expect("migration 0023");
        conn.execute_batch("INSERT INTO projects (id) VALUES ('p'), ('q');")
            .expect("projects");
        conn
    }

    fn var(name: &str, bytes: usize) -> SealedVar {
        SealedVar {
            name: name.into(),
            secret: false,
            nonce: vec![0; 12],
            sealed: vec![1; bytes + 16],
            updated_at: 5,
        }
    }

    fn list(conn: &Connection, project: &str) -> Option<Vec<String>> {
        match execute(conn, Command::List(project.into())).expect("list") {
            Reply::Vars(vars) => vars.map(|vars| vars.into_iter().map(|var| var.name).collect()),
            _ => panic!("not a list"),
        }
    }

    #[test]
    fn variables_belong_to_their_project_and_replace_by_name() {
        let conn = db();
        let set = |project: &str, vars| {
            execute(
                &conn,
                Command::Set {
                    project_id: project.into(),
                    vars,
                },
            )
            .expect("set")
        };
        assert!(matches!(
            set("p", vec![var("B", 3), var("A", 3)]),
            Reply::Done
        ));
        assert!(matches!(set("p", vec![var("A", 9)]), Reply::Done));
        assert_eq!(list(&conn, "p"), Some(vec!["A".into(), "B".into()]));
        assert_eq!(list(&conn, "q"), Some(vec![]));
        assert_eq!(list(&conn, "gone"), None);
        assert!(matches!(set("gone", vec![var("A", 1)]), Reply::Refused(_)));
        execute(
            &conn,
            Command::Remove {
                project_id: "p".into(),
                name: "B".into(),
            },
        )
        .expect("remove");
        assert_eq!(list(&conn, "p"), Some(vec!["A".into()]));
    }

    #[test]
    fn limits_refuse_the_whole_write() {
        let conn = db();
        let many: Vec<SealedVar> = (0..=MAX_VARS).map(|n| var(&format!("V{n}"), 1)).collect();
        let reply = execute(
            &conn,
            Command::Set {
                project_id: "p".into(),
                vars: many,
            },
        )
        .expect("set");
        assert!(matches!(reply, Reply::Refused(_)));
        assert_eq!(list(&conn, "p"), Some(vec![]));
        let big = execute(
            &conn,
            Command::Set {
                project_id: "p".into(),
                vars: vec![var("A", MAX_BYTES / 2), var("B", MAX_BYTES / 2)],
            },
        )
        .expect("set");
        assert!(matches!(big, Reply::Refused(_)));
    }

    #[test]
    fn a_folder_in_two_projects_hides_the_secrets_of_both() {
        let conn = db();
        let secret = |name: &str| SealedVar {
            secret: true,
            ..var(name, 9)
        };
        for (project, vars) in [
            ("p", vec![secret("P_KEY"), var("PLAIN", 9)]),
            ("q", vec![secret("Q_KEY")]),
        ] {
            execute(
                &conn,
                Command::Set {
                    project_id: project.into(),
                    vars,
                },
            )
            .expect("set");
        }
        let hidden = |projects: Option<&[&str]>| {
            let projects = projects.map(|ids| ids.iter().map(|id| (*id).into()).collect());
            match execute(&conn, Command::Secrets { projects }).expect("secrets") {
                Reply::Secrets { projects, secrets } => (
                    projects.into_iter().map(|(id, _)| id).collect::<Vec<_>>(),
                    secrets
                        .into_iter()
                        .map(|of| (of.hidden_in, of.project_id, of.var.name))
                        .collect::<Vec<_>>(),
                ),
                _ => panic!("not secrets"),
            }
        };
        let own = |project: &str, of: &str, name: &str| -> (String, String, String) {
            (project.into(), of.into(), name.into())
        };
        assert_eq!(
            hidden(Some(&["p", "gone"])),
            (vec!["p".into()], vec![own("p", "p", "P_KEY")]),
            "a variable that is no secret is not one, and a project that is gone is not named"
        );
        conn.execute_batch(
            "INSERT INTO project_folders (id, project_id) VALUES ('f', 'p'), ('g', 'q');
             INSERT INTO folder_locations VALUES ('f', 'here', '/work'), ('g', 'here', '/work');",
        )
        .expect("one folder in both");
        assert_eq!(
            hidden(Some(&["p"])).1,
            [own("p", "p", "P_KEY"), own("p", "q", "Q_KEY")]
        );
        assert_eq!(hidden(None).1.len(), 4);
        conn.execute_batch("UPDATE projects SET deleted = 1 WHERE id = 'q';")
            .expect("removed");
        assert_eq!(
            hidden(None),
            (vec!["p".into()], vec![own("p", "p", "P_KEY")])
        );
    }

    #[test]
    fn a_chat_finds_its_projects_variables_and_a_deleted_project_takes_them() {
        let conn = db();
        conn.execute_batch("INSERT INTO chats (id, project_id) VALUES ('c', 'p');")
            .expect("chat");
        execute(
            &conn,
            Command::Set {
                project_id: "p".into(),
                vars: vec![var("A", 1)],
            },
        )
        .expect("set");
        match execute(&conn, Command::ForChat("c".into())).expect("for chat") {
            Reply::ForChat { project_id, vars } => {
                assert_eq!(project_id.as_deref(), Some("p"));
                assert_eq!(vars.len(), 1);
            }
            _ => panic!("not a chat's"),
        }
        match execute(&conn, Command::Chats("p".into())).expect("chats") {
            Reply::Chats(chats) => assert_eq!(chats, ["c"]),
            _ => panic!("not chats"),
        }
        conn.execute_batch("DELETE FROM chats; DELETE FROM projects WHERE id = 'p';")
            .expect("delete");
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM project_env", [], |row| row.get(0))
            .expect("count");
        assert_eq!(left, 0);
    }
}
