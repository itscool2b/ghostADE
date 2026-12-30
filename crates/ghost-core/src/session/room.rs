//! What the chats take up on the disk, for Settings, Data & privacy: how large they are, clearing
//! the logs, and giving back the room that deleted chats left in the database's file.

use ghost_process::RetentionPolicy;
use serde::Serialize;

use super::*;
use crate::chatstore::weight::Weight;
use crate::onboarding::GeneralPreferences;
use crate::store::{Fullness, NotShrunk, Shrinking, Shrunk};

/// What clearing the logs took away.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct Cleared {
    pub files: u32,
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
}

impl SessionManager {
    /// How much of the database's file nothing uses.
    pub async fn chats_fullness(&self) -> Result<Fullness, SessionError> {
        self.deps()
            .store
            .fullness()
            .await
            .map_err(|error| storage_error(&error))
    }

    /// Adds up how large the chats are. `tell` hears how far it is and answers whether anybody
    /// still listens; `preferences` say what Ghost archives and deletes by itself.
    pub async fn weigh_chats(
        &self,
        preferences: &GeneralPreferences,
        tell: impl FnMut(Weight) -> bool,
    ) -> Result<(), SessionError> {
        self.deps()
            .store
            .weigh(preferences, tell)
            .await
            .map_err(|error| storage_error(&error))
    }

    /// Makes the database's file as small as what is in it, unless an agent works, waits for an
    /// answer or is open in its own terminal. `stop` ends it at any time; whatever ends it early
    /// leaves the file as it was.
    pub async fn shrink_chats(
        &self,
        stop: Arc<AtomicBool>,
        tell: Arc<dyn Fn(Shrinking) + Send + Sync>,
    ) -> Result<Shrunk, NotShrunk> {
        self.deps()
            .store
            .shrink(stop, tell, || nothing_runs(&self.stops(0)))
            .await
    }

    /// Removes what is logged of what agents and Ghost said to each other. An agent that runs keeps
    /// writing into its own.
    pub async fn clear_logs(&self) -> Cleared {
        let report = self
            .deps()
            .logs
            .prune(RetentionPolicy {
                max_total_bytes: 0,
                max_age: Duration::ZERO,
            })
            .await;
        for error in &report.errors {
            tracing::warn!(%error, "a log could not be cleared");
        }
        Cleared {
            files: report.files_removed,
            bytes: report.bytes_removed,
        }
    }
}

/// Commands agents left running save nothing, so they may go on.
fn nothing_runs(stops: &Stops) -> Result<(), NotShrunk> {
    let sentence = |chats: &[String], one: &str, several: &str| match chats {
        [] => None,
        [chat] => Some(format!("{chat} {one}")),
        [chat, other] => Some(format!("{chat} and {other} {several}")),
        [chat, others @ ..] => Some(format!("{chat} and {} more {several}", others.len())),
    };
    let busy = sentence(&stops.working, "is still at work", "are still at work")
        .or_else(|| {
            sentence(
                &stops.waiting,
                "waits for your answer",
                "wait for your answer",
            )
        })
        .or_else(|| {
            sentence(
                &stops.in_terminal,
                "is open in its agent's terminal",
                "are open in their agents' terminals",
            )
        });
    match busy {
        Some(busy) => Err(NotShrunk::Busy(format!(
            "{busy}, and this needs all agents at rest."
        ))),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_says_who_keeps_it_from_starting() {
        let stops = |working: &[&str], waiting: &[&str], in_terminal: &[&str]| {
            let named = |names: &[&str]| names.iter().map(|&name| name.to_owned()).collect();
            Stops {
                working: named(working),
                waiting: named(waiting),
                in_terminal: named(in_terminal),
                ..Stops::default()
            }
        };
        let said = |stops: &Stops| {
            nothing_runs(stops)
                .expect_err("something runs")
                .to_string()
        };
        assert_eq!(nothing_runs(&stops(&[], &[], &[])), Ok(()));
        // What an agent left running, and terminals of the person's own, save nothing.
        assert_eq!(
            nothing_runs(&Stops {
                commands: vec!["npm run dev".into()],
                terminals: 2,
                ..Stops::default()
            }),
            Ok(())
        );
        assert_eq!(
            said(&stops(&["“Fix the login”"], &["“Other”"], &[])),
            "“Fix the login” is still at work, and this needs all agents at rest. Nothing was changed."
        );
        assert_eq!(
            said(&stops(&[], &["“A”", "“B”"], &[])),
            "“A” and “B” wait for your answer, and this needs all agents at rest. Nothing was changed."
        );
        assert_eq!(
            said(&stops(&[], &[], &["“A”", "“B”", "“C”"])),
            "“A” and 2 more are open in their agents' terminals, and this needs all agents at rest. Nothing was changed."
        );
    }
}
