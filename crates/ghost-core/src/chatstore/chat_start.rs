//! What a chat asks its agent for at its first start: this device's setting for the chat, until the
//! agent has a session of its own to keep it in. And the project's model, which a new chat of the
//! project's default agent starts on.

use std::collections::BTreeMap;

use ghost_protocol::Autonomy;
use ghost_protocol::session::{ConfigValue, SessionControlPreferences};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// What was chosen for a chat whose agent has no session yet.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatStartRecord {
    /// The agent it was chosen for. A chat that moved to another agent starts that one afresh.
    pub agent_id: String,
    #[serde(default)]
    pub options: BTreeMap<String, ConfigValue>,
    #[serde(default)]
    pub controls: SessionControlPreferences,
    #[serde(default)]
    pub autonomy: Autonomy,
}

/// The device setting that keeps them.
pub(super) fn key(device: &str, chat_id: &str) -> String {
    format!("device/{device}/chat-start/{chat_id}")
}

pub(super) fn save(
    conn: &Connection,
    device: &str,
    chat_id: &str,
    record: Option<&ChatStartRecord>,
) -> rusqlite::Result<()> {
    let key = key(device, chat_id);
    let Some(record) = record else {
        conn.execute("DELETE FROM settings WHERE key=?1", [key])?;
        return Ok(());
    };
    let value = serde_json::to_string(record)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    conn.execute(
        "INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3) \
         ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
        params![key, value, crate::time::now_millis()],
    )?;
    Ok(())
}

/// What is kept for the chat, when it is for `agent_id`. A record that cannot be read is none: the
/// chat then starts as a new one does.
pub(super) fn load(
    conn: &Connection,
    device: &str,
    chat_id: &str,
    agent_id: &str,
) -> rusqlite::Result<Option<ChatStartRecord>> {
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key=?1",
            [key(device, chat_id)],
            |row| row.get(0),
        )
        .optional()?;
    Ok(value
        .and_then(|value| serde_json::from_str::<ChatStartRecord>(&value).ok())
        .filter(|record| {
            ghost_agents::agent_of(&record.agent_id) == ghost_agents::agent_of(agent_id)
        }))
}

/// The model a project's new chats of `agent_id` start on. A project's model is its default agent's,
/// however either id is stored.
pub(super) fn project_model(
    model: Option<String>,
    default_agent: Option<&str>,
    agent_id: &str,
) -> Option<String> {
    model.filter(|_| {
        default_agent.is_none_or(|default| {
            ghost_agents::agent_of(default) == ghost_agents::agent_of(agent_id)
        })
    })
}

/// [`project_model`] of the project `folder_id` belongs to.
pub(super) fn folder_model(
    conn: &Connection,
    folder_id: &str,
    agent_id: &str,
) -> rusqlite::Result<Option<String>> {
    let row: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT p.default_model, p.default_agent FROM project_folders f \
             JOIN projects p ON p.id = f.project_id WHERE f.id = ?1 AND p.deleted = 0",
            [folder_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    Ok(row.and_then(|(model, default)| project_model(model, default.as_deref(), agent_id)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::rows;
    use crate::chatstore::test_support::TestDb;

    fn record(agent: &str) -> ChatStartRecord {
        ChatStartRecord {
            agent_id: agent.into(),
            options: BTreeMap::from([(
                "speed".into(),
                ConfigValue::Choice {
                    value: "fast".into(),
                },
            )]),
            controls: SessionControlPreferences {
                workflow: Some("plan".into()),
                ..Default::default()
            },
            autonomy: Autonomy::Ask,
        }
    }

    #[test]
    fn what_was_chosen_waits_for_the_agents_first_session_and_goes_with_it() {
        let db = TestDb::new();
        let conn = db.conn();
        let chat = db.chat("a chat");
        let agent = rows::chat(conn, "dev", &chat).unwrap().unwrap().agent_id;
        assert_eq!(load(conn, "dev", &chat, &agent).unwrap(), None);
        save(conn, "dev", &chat, Some(&record(&agent))).unwrap();
        assert_eq!(
            load(conn, "dev", &chat, &agent).unwrap(),
            Some(record(&agent))
        );
        // Another computer runs other versions, and another agent has other options.
        assert_eq!(load(conn, "other", &chat, &agent).unwrap(), None);
        assert_eq!(load(conn, "dev", &chat, "pi").unwrap(), None);
        // Loading the chat brings it along, until the agent has a session of its own.
        let start = |chat: &str| {
            rows::load_chat(conn, "dev", chat, 0)
                .unwrap()
                .unwrap()
                .start
        };
        assert_eq!(start(&chat), Some(record(&agent)));
        let session = crate::chatstore::AgentSessionRow {
            capabilities: None,
            host: ghost_protocol::agents::AgentHost::Native,
            id: "session".into(),
            chat_id: chat.clone(),
            agent_id: agent.clone(),
            native_session_id: None,
            model: None,
            effort: None,
            autonomy: Autonomy::Ask,
            config_json: None,
            controls_json: None,
            cwd: "/work".into(),
            created_at: 1,
            updated_at: 1,
        };
        rows::insert_agent_session(conn, "dev", &session).unwrap();
        assert_eq!(start(&chat), None);
        assert_eq!(load(conn, "dev", &chat, &agent).unwrap(), None);
    }

    #[test]
    fn a_broken_record_and_a_forgotten_one_are_none() {
        let db = TestDb::new();
        let conn = db.conn();
        save(conn, "dev", "chat", Some(&record("mock"))).unwrap();
        conn.execute(
            "UPDATE settings SET value='{' WHERE key=?1",
            [key("dev", "chat")],
        )
        .unwrap();
        assert_eq!(load(conn, "dev", "chat", "mock").unwrap(), None);
        save(conn, "dev", "chat", Some(&record("mock"))).unwrap();
        save(conn, "dev", "chat", None).unwrap();
        assert_eq!(load(conn, "dev", "chat", "mock").unwrap(), None);
    }

    #[test]
    fn a_projects_model_is_its_default_agents() {
        let model = || Some("large".to_owned());
        assert_eq!(project_model(model(), None, "codex"), model());
        assert_eq!(
            project_model(model(), Some("claude"), "claude-acp"),
            model()
        );
        assert_eq!(project_model(model(), Some("claude"), "codex"), None);
        assert_eq!(project_model(None, None, "codex"), None);
        let db = TestDb::new();
        let conn = db.conn();
        let chat = db.chat("a chat");
        let folder = rows::chat(conn, "dev", &chat)
            .unwrap()
            .and_then(|chat| chat.folder_id)
            .unwrap();
        assert_eq!(folder_model(conn, &folder, "codex").unwrap(), None);
        conn.execute(
            "UPDATE projects SET default_model='large', default_agent='codex'",
            [],
        )
        .unwrap();
        assert_eq!(folder_model(conn, &folder, "codex").unwrap(), model());
        assert_eq!(folder_model(conn, &folder, "claude").unwrap(), None);
        assert_eq!(folder_model(conn, "gone", "codex").unwrap(), None);
    }
}
