//! One run of a schedule: its chat, what the chat is set to, and the message.
use super::*;
use crate::chatstore::schedules::{ChatSet, Draft};
use crate::session::actor::AccessWithin;
use ghost_protocol::PromptOrigin;
use ghost_protocol::git::{WorktreeChatInput, WorktreeChatPreview};
use ghost_protocol::workspace::ProjectChatCreate;

/// Whether this Ghost can start a chat without a folder. Where one would begin: `schedule_chat`.
pub(super) const WITHOUT_FOLDER: bool = false;
/// A start later than this is counted from when it was, so "every 45 minutes" leaves 45 minutes.
const LATE: Millis = 60_000;

/// Why a run did not get as far as its message.
#[derive(Debug)]
enum Trouble {
    /// Nobody's fault, and over by itself: its time still counts.
    Later(Option<ScheduleWait>),
    /// Its schedule was deleted or switched off meanwhile.
    Unwanted(String),
    /// The reason, in a sentence.
    Failed(String),
}

impl From<SessionError> for Trouble {
    fn from(error: SessionError) -> Trouble {
        match error {
            SessionError::Closing | SessionError::ShuttingDown => Trouble::Later(None),
            error => Trouble::Failed(one_line(&error.to_string())),
        }
    }
}

/// What a chat needs before it takes a schedule's message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Needs {
    Nothing,
    /// Its access goes further than the schedule's: the person raised it there.
    Access,
    /// It is new, or the schedule was changed since.
    Everything,
}

fn chat_set(draft: &Draft) -> ChatSet {
    ChatSet {
        access: draft.access,
        model: draft.model.clone(),
        effort: draft.effort.clone(),
    }
}

/// The chat a schedule goes on in, once it has one.
fn goes_on_in(schedule: &Stored) -> Option<&str> {
    schedule
        .chat_id
        .as_deref()
        .filter(|_| schedule.draft.chat == ScheduleChat::Same)
}

/// What is sent: the person's words, untouched, and after them that nobody may be there. The chat
/// reads the schedule's name from that last line (`apps/desktop/src/lib/chat/projectEvent.ts`), so
/// the two change together.
fn message(draft: &Draft, fresh_worktree: bool) -> String {
    // A command of the agent's own takes every word after it for itself.
    if draft.message.trim_start().starts_with('/') {
        return draft.message.clone();
    }
    let mut text = format!(
        "{}\n\nGhost sent this by itself, on the schedule \"{}\". The person may not be there: do the work without waiting for an answer, and end with what you did and what needs them.",
        draft.message.trim_end(),
        draft.name
    );
    if fresh_worktree {
        text.push_str(
            " You are in a fresh Git worktree, so nothing is installed there yet: install what the work needs.",
        );
    }
    text
}

impl SessionManager {
    /// Starts one run of `schedule`: for the time it was due at, or because the person asked for
    /// it. What cannot be sent as the schedule says is not sent at all: never with another model,
    /// with more access, or in the project's folder instead of a worktree.
    pub(super) async fn start_run(
        &self,
        schedule: &Stored,
        slot: Option<Slot>,
    ) -> Result<Start, SessionError> {
        let now = self.shared().schedules.clock().now();
        // Before the run is on record, so a row does not start and take it back on every look.
        let chat = goes_on_in(schedule);
        if let Some(chat) = chat
            && let Err(Trouble::Later(wait)) = self.chat_needs(schedule, chat, false).await
        {
            return Ok(Start::Waits(wait));
        }
        let live = &self.shared().live;
        if !live.has_room(chat) {
            return Ok(Start::Waits(Some(ScheduleWait::Others)));
        }
        let begun = self
            .schedule_store(Command::Begin {
                id: schedule.id.clone(),
                as_read: slot.map(|_| schedule.updated_at),
                due_at: slot.map_or(now, |slot| slot.at),
                now,
            })
            .await?;
        let (run_id, schedule) = match begun {
            Reply::Begun(run_id, current) => {
                // The manual path has no due slot. A concurrent edit could have changed
                // the project or raised access after the caller was checked.
                if current.project_id != schedule.project_id || current.draft != schedule.draft {
                    self.schedule_store(Command::Undo {
                        run_id,
                        due_again: false,
                    })
                    .await?;
                    return Ok(Start::Refused(
                        "The schedule changed. Read it again.".into(),
                    ));
                }
                (run_id, current)
            }
            Reply::Refused(why) => return Ok(Start::Refused(why)),
            _ => return Err(stopped()),
        };
        let counted = slot.map(|slot| Counted {
            from: if now - slot.at > LATE { now } else { slot.at },
            day: slot.day,
        });
        let mut made = None;
        let trouble = match self
            .run_schedule(&run_id, &schedule, counted, &mut made)
            .await
        {
            Ok(chat) => {
                tracing::info!(schedule = %schedule.id, run = %run_id, chat, "a schedule started");
                return Ok(Start::Sent(chat));
            }
            Err(trouble) => trouble,
        };
        if let Some(chat) = made {
            self.drop_chat(&chat).await;
        }
        let (command, start) = match trouble {
            Trouble::Later(wait) => (
                Command::Undo {
                    run_id,
                    due_again: false,
                },
                Start::Waits(wait),
            ),
            Trouble::Unwanted(why) => (
                Command::Undo {
                    run_id,
                    due_again: false,
                },
                Start::Refused(why),
            ),
            Trouble::Failed(why) => {
                tracing::info!(schedule = %schedule.id, run = %run_id, why, "a schedule could not start");
                (
                    Command::End {
                        run_id,
                        ending: Ending::Failed,
                        error: Some(why.clone()),
                        counted,
                        now: self.shared().schedules.clock().now(),
                    },
                    Start::Refused(why),
                )
            }
        };
        self.schedule_store(command).await?;
        Ok(start)
    }

    /// From the run's record to its sent message; `made` is the chat it made, if it did. Answers
    /// the chat.
    async fn run_schedule(
        &self,
        run_id: &str,
        schedule: &Stored,
        counted: Option<Counted>,
        made: &mut Option<String>,
    ) -> Result<String, Trouble> {
        self.shared().may_begin()?;
        let draft = &schedule.draft;
        let chat = match goes_on_in(schedule) {
            Some(chat) => chat.to_owned(),
            None => made.insert(self.schedule_chat(draft).await?).clone(),
        };
        let fresh = made.is_some();
        self.still_wanted(Command::Chat {
            run_id: run_id.to_owned(),
            chat_id: chat.clone(),
            keep: fresh && draft.chat == ScheduleChat::Same,
        })
        .await?;
        if fresh {
            let _ = self.chat_rename(&chat, &draft.name).await;
        }
        let needs = self.chat_needs(schedule, &chat, fresh).await?;
        if needs == Needs::Everything {
            self.set_model(schedule, &chat, fresh).await?;
        }
        if needs != Needs::Nothing {
            self.set_autonomy(&chat, draft.access).await?;
        }
        // The message of its last run, if that never went: it would go first, or hold this one up.
        if let Some(run) = &schedule.run
            && run.queued.is_some()
            && run.chat_id.as_ref() == Some(&chat)
            && let Some(left) = &run.prompt_id
        {
            let _ = self.cancel_queued(&chat, left).await;
        }
        self.still_wanted(Command::Wanted {
            run_id: run_id.to_owned(),
        })
        .await?;
        let ack = self
            .send_from(
                &chat,
                message(draft, fresh && draft.worktree),
                PromptOrigin::Schedule,
            )
            .await?;
        // Sent: from here on it is a run, whatever becomes of the record. One that is not written
        // is found again by the message itself (`chatstore/schedules.rs`).
        let recorded = self
            .schedule_store(Command::Taken {
                run_id: run_id.to_owned(),
                prompt_id: ack.prompt_id.clone(),
                set: (draft.chat == ScheduleChat::Same).then(|| chat_set(draft)),
                counted,
            })
            .await;
        match recorded {
            Ok(Reply::Refused(why)) if self.cancel_queued(&chat, &ack.prompt_id).await.is_ok() => {
                Err(Trouble::Unwanted(why))
            }
            Ok(_) => Ok(chat),
            Err(error) => {
                tracing::warn!(run_id, %error, "a schedule's run was not recorded");
                Ok(chat)
            }
        }
    }

    async fn still_wanted(&self, command: Command) -> Result<(), Trouble> {
        match self.schedule_store(command).await? {
            Reply::Refused(why) => Err(Trouble::Unwanted(why)),
            _ => Ok(()),
        }
    }

    /// A new chat where the schedule works, its agent not started.
    async fn schedule_chat(&self, draft: &Draft) -> Result<String, Trouble> {
        let Some(folder_id) = draft.folder_id.clone() else {
            // Here a chat without a folder begins, once Ghost has them (`WITHOUT_FOLDER`).
            return Err(Trouble::Failed(page::NO_FOLDER.into()));
        };
        let agent_id = draft.agent.clone();
        if !draft.worktree {
            let request = ProjectChatCreate {
                agent_id,
                folder_id,
                allow_busy_folder: true,
            };
            return Ok(self.create_project_chat(request, false).await?.chat.id);
        }
        let preview = self
            .worktree_chat_preview(WorktreeChatInput {
                folder_id,
                agent_id,
                start_branch: None,
                branch: None,
                title: Some(draft.name.clone()),
                bring_changes: false,
                // A saved setup command waits in a terminal for somebody to look at it first.
                run_setup: false,
                from_remote: true,
            })
            .await?;
        match preview {
            WorktreeChatPreview::Worktree { plan } => {
                let made = self.worktree_chat_apply_stopped(&plan.token).await?;
                Ok(made.chat.chat.id)
            }
            WorktreeChatPreview::InFolder { .. } => Err(Trouble::Failed(
                "The project needs a separate worktree for this schedule.".into(),
            )),
            WorktreeChatPreview::NotGitRepository { .. } => Err(Trouble::Failed(
                "Its folder is not a Git repository, so no worktree could be made there.".into(),
            )),
        }
    }

    /// What `chat` needs before the message. Its settings only change while its agent does not
    /// work, so one that needs something waits until then.
    async fn chat_needs(
        &self,
        schedule: &Stored,
        chat: &str,
        fresh: bool,
    ) -> Result<Needs, Trouble> {
        let most = schedule.draft.access;
        let AccessWithin { within, free } = self
            .ask(chat, |reply| ChatMsg::AccessWithin { most, reply })
            .await?;
        // What the person changed in the chat since the last run stays, except more access: that
        // was for what they did there, not for what goes on without them.
        let needs = if fresh || schedule.chat_set.as_ref() != Some(&chat_set(&schedule.draft)) {
            Needs::Everything
        } else if within {
            Needs::Nothing
        } else {
            Needs::Access
        };
        if needs == Needs::Nothing || free {
            Ok(needs)
        } else {
            Err(Trouble::Later(Some(ScheduleWait::Chat)))
        }
    }

    /// Sets the schedule's model and thinking level, or fails: never another one quietly.
    async fn set_model(&self, schedule: &Stored, chat: &str, fresh: bool) -> Result<(), Trouble> {
        let draft = &schedule.draft;
        // One that had a model chosen and goes back to the usual one, in the chat it goes on in.
        let usual = || {
            let before = schedule.chat_set.as_ref().filter(|_| !fresh)?;
            before.model.as_ref()?;
            let catalog = self.agent_catalog(&draft.agent)?;
            catalog.default_model().map(str::to_owned)
        };
        for (category, what, value) in [
            (
                ConfigCategory::Model,
                "model",
                draft.model.clone().or_else(usual),
            ),
            (
                ConfigCategory::Effort,
                "thinking level",
                draft.effort.clone(),
            ),
        ] {
            if let Some(value) = value
                && let Err(error) = self.route_option(chat, category, &value).await
            {
                return Err(Trouble::Failed(one_line(&format!(
                    "{} could not be set to the {what} {value}. {error}",
                    self.agent_name(&draft.agent)
                ))));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_protocol::schedules::ScheduleWhen;

    fn draft(text: &str) -> Draft {
        Draft {
            name: "Morning \"triage\"".into(),
            message: text.into(),
            folder_id: None,
            agent: "mock".into(),
            model: None,
            effort: None,
            access: Autonomy::Ask,
            when: ScheduleWhen::Every { minutes: 60 },
            chat: ScheduleChat::New,
            worktree: false,
        }
    }

    /// The window reads these words again: `projectEvent.test.ts` holds the same ones.
    #[test]
    fn a_message_ends_by_saying_that_nobody_may_be_there() {
        assert_eq!(
            message(&draft("Look at the new issues.\n"), false),
            "Look at the new issues.\n\nGhost sent this by itself, on the schedule \"Morning \"triage\"\". The person may not be there: do the work without waiting for an answer, and end with what you did and what needs them."
        );
        assert!(message(&draft("Look."), true).ends_with(
            " You are in a fresh Git worktree, so nothing is installed there yet: install what the work needs."
        ));
    }

    #[test]
    fn a_command_goes_exactly_as_it_was_written() {
        assert_eq!(message(&draft("/review main"), true), "/review main");
    }
}
