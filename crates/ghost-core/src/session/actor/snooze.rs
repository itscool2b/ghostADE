//! A chat's own part in being set aside: what has happened in it since, for
//! [`crate::session::snooze::back`], which decides.

use std::collections::HashSet;

use ghost_protocol::worktree_setup::WorktreeSetupState;

use super::*;
use crate::chatstore::organization::{OrganizationCommand, OrganizedChat};
use crate::session::snooze::{Since, back};

/// What stood in the chat when it was set aside, and what has happened since.
#[derive(Debug, Default)]
pub(super) struct Watch {
    /// The requests that waited for an answer then. Only another one is news.
    known: HashSet<String>,
    /// The agent could not go on without the person, then or when last looked at.
    stuck: bool,
    /// The agent was at work then, or has been since.
    worked: bool,
    /// The agent failed since.
    pub(super) failed: bool,
    /// The person did something in the chat since.
    person: bool,
    /// The chat is being set aside: what was known of it before no longer counts, and what brings
    /// it back waits until that is saved.
    saving: bool,
}

impl Watch {
    /// For a chat that was already set aside when Ghost started. No turn is open then, so the one
    /// its agent worked on is over.
    pub(super) fn loaded(chat: &crate::chatstore::ChatRecord) -> Watch {
        Watch {
            worked: chat.aside.is_some_and(|aside| aside.worked),
            ..Watch::default()
        }
    }
}

impl ChatActor {
    /// A change of the chat is about to be saved. Setting it aside begins a new watch.
    pub(super) fn before_organizing(
        &mut self,
        command: &OrganizationCommand,
    ) -> Result<(), SessionError> {
        let OrganizationCommand::SnoozeChat { until, .. } = command else {
            return Ok(());
        };
        let stuck = self.stuck();
        if until.is_none() && (stuck || self.normalizer.has_open_requests()) {
            return Err(SessionError::Organization(
                "This chat needs you already. See to it first, or choose a time.".into(),
            ));
        }
        self.aside = snooze::Watch {
            known: self.normalizer.open_ids().map(str::to_owned).collect(),
            stuck,
            worked: self.at_work(),
            saving: true,
            ..snooze::Watch::default()
        };
        Ok(())
    }

    /// The change is saved, or was refused (`None`).
    pub(super) fn after_organizing(&mut self, record: Option<&OrganizedChat>) {
        self.aside.saving = false;
        if let Some(record) = record {
            self.marks = record.marks.clone();
        }
    }

    /// Takes note of the person's own doing in the chat: writing into it, answering it, sending on
    /// what waits. Their phone and their bots count as the person; what Ghost sends does not.
    pub(super) fn note_the_person(&mut self, msg: &ChatMsg) {
        self.aside.person |= matches!(
            msg,
            ChatMsg::Send {
                origin: PromptOrigin::Person,
                ..
            } | ChatMsg::Steer { .. }
                | ChatMsg::RespondPermission { .. }
                | ChatMsg::RespondUi { .. }
                | ChatMsg::ResumeQueue { .. }
                | ChatMsg::SendNow { .. }
                | ChatMsg::ContinueOnAccount { .. }
        );
    }

    /// Looks whether a chat that is set aside comes back, before anything about it is published:
    /// the update that says its agent is done is the one that brings it back.
    pub(super) fn look_at_snooze(&mut self) {
        let Some(snooze) = self.marks.snoozed else {
            return;
        };
        let stuck = self.stuck();
        self.aside.failed |= stuck && !self.aside.stuck;
        self.aside.stuck = stuck;
        self.aside.worked |= self.at_work();
        // Closing Ghost ends every turn. The row says at the next start what that means.
        if self.aside.saving || self.quitting {
            return;
        }
        let now = now_millis();
        let Some(why) = back(&snooze, self.since_set_aside(), now) else {
            return;
        };
        tracing::info!(chat_id = %self.chat_id, ?why, "a chat that was set aside is back");
        self.marks.snoozed = None;
        self.chat.updated_at = self.chat.updated_at.max(now);
        self.queue_op(Op::EndSnooze {
            chat_id: self.chat_id.clone(),
            at: now,
        });
    }

    /// After every event of the actor's: whatever happened, a chat that comes back says so.
    pub(super) fn follow_snooze(&mut self) {
        if self.marks.snoozed.is_some() {
            self.look_at_snooze();
            if self.marks.snoozed.is_none() {
                self.publish();
            }
        }
    }

    fn since_set_aside(&self) -> Since {
        Since {
            person: self.aside.person,
            asks: self
                .normalizer
                .open_ids()
                .any(|id| !self.aside.known.contains(id)),
            failed: self.aside.failed,
            done: self.aside.worked && self.at_rest(),
        }
    }

    /// The agent works on something, a turn of Ghost's or work of its own.
    fn at_work(&self) -> bool {
        self.turn.is_some()
            || matches!(
                self.status,
                SessionStatus::Running | SessionStatus::Cancelling
            )
    }

    /// The agent cannot go on without the person, and says nothing more by itself.
    fn stuck(&self) -> bool {
        matches!(
            self.status,
            SessionStatus::Failed | SessionStatus::AuthRequired
        ) || self.worktree_setup.as_ref().is_some_and(|attempt| {
            attempt.blocks_agent() && attempt.state != WorktreeSetupState::Running
        })
    }

    /// Nothing runs in the chat, and nothing in it goes on without the person.
    fn at_rest(&self) -> bool {
        !self.at_work()
            && !matches!(
                self.status,
                SessionStatus::Starting | SessionStatus::Stopping
            )
            && self.pending_start.is_none()
            && self.room.is_none()
            && !self.account_restart
            && !self.continuing
            && self.checkpointing.is_none()
            && !self.queue_goes_on()
    }

    /// The prompts that wait go to the agent by themselves.
    fn queue_goes_on(&self) -> bool {
        !self.queue.is_empty()
            && match self.compute_queue_wait() {
                None
                | Some(
                    QueueWait::ChatChanging
                    | QueueWait::Starting { .. }
                    | QueueWait::Stopping
                    | QueueWait::SavingCheckpoint
                    | QueueWait::Working
                    | QueueWait::FinishingTurn { .. },
                ) => true,
                Some(QueueWait::Setup { state, .. }) => state == WorktreeSetupState::Running,
                Some(_) => false,
            }
    }
}
