//! Durable user inputs. Native request IDs and pending control handles never enter storage.
use ghost_protocol::{PromptPart, composer::SteeringState};
use rusqlite::{Connection, params};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(tag = "command", rename_all = "snake_case")]
pub enum Command {
    Begin {
        chat_id: String,
        turn_id: String,
        message_id: String,
        seq: u32,
        parts: Vec<PromptPart>,
    },
    Finish {
        chat_id: String,
        message_id: String,
        state: SteeringState,
        detail: Option<String>,
        /// The queued row this message is, once the agent has read it. It goes with the outcome, so
        /// after a crash the message is delivered or still queued, never both.
        taken: Option<String>,
    },
}

impl Command {
    pub fn bytes(&self) -> usize {
        match self {
            Self::Begin { parts, .. } => {
                serde_json::to_vec(parts).map_or(4 * 1024 * 1024, |value| value.len()) + 1024
            }
            Self::Finish { detail, .. } => detail.as_ref().map_or(0, String::len) + 1024,
        }
    }
}

pub(crate) fn state_name(state: SteeringState) -> &'static str {
    match state {
        SteeringState::Pending => "pending",
        SteeringState::Accepted => "accepted",
        SteeringState::Rejected => "rejected",
        SteeringState::Unconfirmed => "unconfirmed",
    }
}

/// Writes one command that must find what it changes: an attempt is saved before it is sent.
pub(crate) fn execute(conn: &Connection, now: i64, command: &Command) -> rusqlite::Result<()> {
    if apply(conn, now, command)? {
        Ok(())
    } else {
        Err(rusqlite::Error::QueryReturnedNoRows)
    }
}

/// Writes one command. `false`: there was nothing to change, because its turn is gone or its
/// outcome is written already.
pub(crate) fn apply(conn: &Connection, now: i64, command: &Command) -> rusqlite::Result<bool> {
    match command {
        Command::Begin {
            chat_id,
            turn_id,
            message_id,
            seq,
            parts,
        } => {
            let json = serde_json::to_string(parts)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
            let changed = conn.execute("INSERT INTO steering_inputs (message_id,chat_id,turn_id,seq,parts_json,state,created_at,updated_at) SELECT ?1,?2,?3,?4,?5,'pending',?6,?6 WHERE EXISTS(SELECT 1 FROM turns WHERE id=?3 AND chat_id=?2)", params![message_id,chat_id,turn_id,seq,json,now])?;
            Ok(changed == 1)
        }
        Command::Finish {
            chat_id,
            message_id,
            state,
            detail,
            taken,
        } => {
            if *state == SteeringState::Pending {
                return Err(rusqlite::Error::InvalidParameterName(
                    "A final steering outcome is required.".into(),
                ));
            }
            if let Some(prompt_id) = taken {
                super::rows::queue_remove(conn, prompt_id)?;
            }
            let changed = conn.execute("UPDATE steering_inputs SET state=?3,detail=?4,updated_at=?5 WHERE message_id=?1 AND chat_id=?2 AND state='pending'", params![message_id,chat_id,state_name(*state),detail,now])?;
            Ok(changed == 1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::{
        compact::CompactLimits,
        recover::{Scope, recover},
        test_support::{TestDb, event_row},
    };
    use ghost_protocol::GhostEvent;

    #[test]
    fn steering_recovery_restores_saved_acknowledgements_and_marks_pending_unconfirmed() {
        let mut db = TestDb::new();
        let chat = db.chat("/project");
        db.turn(&chat, "turn", 1, 0);
        for (index, id) in ["accepted", "pending", "unsaved"].into_iter().enumerate() {
            let seq = index as u32;
            db.append(
                &chat,
                &[event_row(
                    seq,
                    Some("turn"),
                    &GhostEvent::SteeringStatus {
                        message_id: id.into(),
                        state: SteeringState::Pending,
                        detail: None,
                        sender: None,
                        step: None,
                    },
                )],
            );
            if id != "unsaved" {
                execute(
                    db.conn(),
                    1,
                    &Command::Begin {
                        chat_id: chat.clone(),
                        turn_id: "turn".into(),
                        message_id: id.into(),
                        seq,
                        parts: vec![PromptPart::Text {
                            text: "Visible input".into(),
                        }],
                    },
                )
                .unwrap();
            }
        }
        execute(
            db.conn(),
            2,
            &Command::Finish {
                chat_id: chat.clone(),
                message_id: "accepted".into(),
                state: SteeringState::Accepted,
                detail: None,
                taken: None,
            },
        )
        .unwrap();
        recover(
            db.store.conn_mut(),
            Scope::All,
            "dev",
            &CompactLimits::STANDARD,
            3,
        )
        .unwrap();
        let outcomes = db
            .events(&chat)
            .into_iter()
            .filter_map(|(_, _, event)| match event {
                GhostEvent::SteeringStatus {
                    message_id, state, ..
                } if state != SteeringState::Pending => Some((message_id, state)),
                _ => None,
            })
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(outcomes.get("accepted"), Some(&SteeringState::Accepted));
        assert_eq!(outcomes.get("pending"), Some(&SteeringState::Unconfirmed));
        assert_eq!(outcomes.get("unsaved"), Some(&SteeringState::Unconfirmed));
        let count = db.events(&chat).len();
        recover(
            db.store.conn_mut(),
            Scope::All,
            "dev",
            &CompactLimits::STANDARD,
            4,
        )
        .unwrap();
        assert_eq!(db.events(&chat).len(), count, "recovery is idempotent");
    }

    #[test]
    fn steering_store_refuses_cross_chat_turns_and_repeated_final_outcomes() {
        let db = TestDb::new();
        let chat = db.chat("/project");
        let other = db.chat("/other");
        db.turn(&chat, "turn", 1, 0);
        let begin = |chat_id| Command::Begin {
            chat_id,
            turn_id: "turn".into(),
            message_id: "message".into(),
            seq: 0,
            parts: vec![],
        };
        assert!(execute(db.conn(), 1, &begin(other)).is_err());
        execute(db.conn(), 1, &begin(chat.clone())).unwrap();
        let finish = || Command::Finish {
            chat_id: chat.clone(),
            message_id: "message".into(),
            state: SteeringState::Rejected,
            detail: None,
            taken: None,
        };
        execute(db.conn(), 2, &finish()).unwrap();
        assert!(execute(db.conn(), 3, &finish()).is_err());
        assert!(!apply(db.conn(), 3, &finish()).unwrap());
    }

    #[test]
    fn a_message_the_agent_read_leaves_the_queue_with_its_outcome() {
        let db = TestDb::new();
        let chat = db.chat("/project");
        db.turn(&chat, "turn", 1, 0);
        let row = crate::chatstore::QueuedRow {
            sender: None,
            speed: None,
            id: "prompt".into(),
            chat_id: chat.clone(),
            text: "Use the other file".into(),
            parts: vec![],
            held: false,
            created_at: 1,
            origin: ghost_protocol::PromptOrigin::Person,
        };
        crate::chatstore::rows::queue_put(db.conn(), "dev", &row).unwrap();
        let queued = || -> i64 {
            db.conn()
                .query_row("SELECT COUNT(*) FROM queued_prompts", [], |row| row.get(0))
                .unwrap()
        };
        let begin = Command::Begin {
            chat_id: chat.clone(),
            turn_id: "turn".into(),
            message_id: "message".into(),
            seq: 0,
            parts: vec![],
        };
        assert!(apply(db.conn(), 1, &begin).unwrap());
        assert_eq!(queued(), 1, "a crash before the outcome brings it back");
        let read = Command::Finish {
            chat_id: chat,
            message_id: "message".into(),
            state: SteeringState::Accepted,
            detail: None,
            taken: Some("prompt".into()),
        };
        assert!(apply(db.conn(), 2, &read).unwrap());
        assert_eq!(queued(), 0);
    }
}
