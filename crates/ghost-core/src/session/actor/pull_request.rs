//! The pull request a chat keeps working on until it is green (`session/until_green.rs`): how far it
//! got, how often the agent was handed what failed, and what ends it. The engine looks at GitHub and
//! at the folder. Whether what it found still counts is decided here, in line with everything else
//! the chat does: the person's word comes first, and a try is counted before its message goes.
use super::*;
use crate::chatstore::until_green::Watch;
use crate::session::until_green::{Ask, MOST_TRIES, Reading, Rest, shown};
use ghost_protocol::until_green::{UntilGreen, UntilGreenState};

/// What a chat knows of the pull request it keeps working on, or worked on last.
#[derive(Debug, Default)]
pub(super) struct Greening {
    watch: Option<Box<Watch>>,
    /// Goes up with every change: what the engine decided on an older one no longer counts.
    revision: u64,
    /// The message Ghost handed to the agent, until its turn ends.
    prompt: Option<String>,
    /// Ghost has just started: what it was at when it closed is not settled yet.
    reopened: bool,
}

impl Greening {
    pub(super) fn loaded(watch: Option<Watch>, queue: &[QueuedRow]) -> Greening {
        Greening {
            reopened: watch.as_ref().is_some_and(Watch::runs),
            watch: watch.map(Box::new),
            prompt: queue
                .iter()
                .find(|row| row.origin == PromptOrigin::PullRequest)
                .map(|row| row.id.clone()),
            revision: 0,
        }
    }

    /// The record, while Ghost still has something to do for it.
    fn runs(&self) -> Option<&Watch> {
        self.watch.as_deref().filter(|watch| watch.runs())
    }
}

impl ChatActor {
    /// The switch as every view shows it.
    pub(super) fn until_green(&self) -> Option<UntilGreen> {
        self.greening.watch.as_deref().map(shown)
    }

    /// Whether the chat can take something from Ghost, or what it did can be looked at.
    fn rest(&self) -> Rest {
        let quiet = self.turn.is_none()
            && self.queue.is_empty()
            && matches!(self.status, SessionStatus::Ready | SessionStatus::Stopped)
            && !self.normalizer.has_open_requests()
            && !self.steering_pending()
            && !self.organizing
            && !self.quitting
            && !self.account_restart
            && !self.mcp_pending
            && !self.rewind_pending
            && self.control_pending.is_none()
            && self.checkpointing.is_none()
            && self.preparing.is_none()
            && self.pending_start.is_none()
            && self.start_after_hold.is_none()
            && self.room.is_none()
            && self.terminal.is_none()
            && self.terminal_request.is_none()
            && !self.store.is_paused()
            && !self
                .worktree_setup
                .as_ref()
                .is_some_and(|attempt| attempt.blocks_agent());
        if !quiet {
            Rest::Busy
        } else if self
            .driver
            .as_ref()
            .is_some_and(|driver| driver.background > 0 || driver.run_idle == Some(false))
        {
            Rest::Background
        } else {
            Rest::Idle
        }
    }

    fn reading(&self, taken: bool) -> Reading {
        Reading {
            watch: self.greening.watch.clone(),
            revision: self.greening.revision,
            rest: self.rest(),
            taken,
        }
    }

    /// `revision`: what the engine had read when it decided this. Anything that changed since, the
    /// person's word above all, makes it a matter of the past.
    pub(super) fn on_until_green(
        &mut self,
        ask: Ask,
        revision: Option<u64>,
    ) -> Result<Reading, SessionError> {
        if self.greening.reopened {
            self.settle_until_green();
        }
        if revision.is_some_and(|revision| revision != self.greening.revision) {
            return Ok(self.reading(false));
        }
        let working = self
            .greening
            .runs()
            .map(|watch| (watch.state == UntilGreenState::Working, watch.finished));
        let taken = match (ask, working) {
            (Ask::Read, _) => true,
            (Ask::Keep(watch), None) => {
                self.require_workspace()?;
                if self.marks.about.is_some() {
                    return Err(SessionError::OptionInvalid(
                        "A side chat changes nothing. Switch this on in the chat it is about."
                            .into(),
                    ));
                }
                if self.terminal.is_some() {
                    return Err(SessionError::OptionInvalid(
                        "This chat is open in the terminal. Close it, or switch to Chat, first."
                            .into(),
                    ));
                }
                self.greening.prompt = None;
                self.set_watch(Some(watch));
                true
            }
            (Ask::Off, _) => {
                self.greening.prompt = None;
                self.set_watch(None);
                true
            }
            (Ask::Archived, _) => {
                self.person_ends_watch("This chat went to the archive");
                true
            }
            (Ask::Saw { says, head }, Some((false, _))) => {
                self.change_watch(|watch| {
                    watch.says = Some(says);
                    if let Some(head) = head {
                        watch.head = head;
                    }
                });
                true
            }
            (
                Ask::Hand {
                    prompt,
                    failure,
                    reviews,
                    clean,
                },
                Some((false, _)),
            ) => self.hand_over(prompt, failure, reviews, clean),
            (Ask::Still, Some((true, true))) => self.rest() != Rest::Busy,
            // It happened, whatever the person did in that second: the chat says so in any case.
            (Ask::Pushed { head, says }, state) => {
                if state == Some((true, true)) {
                    self.change_watch(|watch| {
                        watch.state = UntilGreenState::Watching;
                        watch.finished = false;
                        watch.head = head;
                        watch.says = None;
                    });
                }
                self.push(
                    GhostEvent::Notice {
                        level: NoticeLevel::Info,
                        message: says,
                    },
                    None,
                );
                true
            }
            (Ask::End { state, says }, Some(_)) => {
                let level = if state == UntilGreenState::Done {
                    NoticeLevel::Info
                } else {
                    NoticeLevel::Warning
                };
                self.end_watch(state, says, level);
                true
            }
            _ => false,
        };
        Ok(self.reading(taken))
    }

    /// Hands `prompt` to the agent as a message of Ghost's own. Never past the last try, and never
    /// into a chat that does something else. The try is counted and saved first: Ghost closed in
    /// between never hands the same thing over twice for one try.
    fn hand_over(
        &mut self,
        prompt: String,
        failure: String,
        reviews: Vec<String>,
        clean: bool,
    ) -> bool {
        if self.rest() == Rest::Busy
            || self
                .greening
                .runs()
                .is_none_or(|watch| watch.tries >= MOST_TRIES)
        {
            return false;
        }
        let now = self.shared.now();
        self.change_watch(|watch| {
            watch.state = UntilGreenState::Working;
            watch.tries = watch.tries.saturating_add(1);
            watch.failure = Some(failure);
            watch.handed = reviews;
            watch.handed_at = now;
            watch.clean = clean;
            watch.finished = false;
            watch.says = None;
        });
        let parts = vec![PromptPart::Text {
            text: prompt.clone(),
        }];
        match self.send(prompt, parts, PromptOrigin::PullRequest, None) {
            Ok(ack) => {
                self.greening.prompt = Some(ack.prompt_id);
                tracing::info!(chat_id = %self.chat_id, "handed what the pull request needs to the agent");
            }
            // Nothing that passes by itself: the chat rested a moment ago.
            Err(error) => {
                let number = self.pull_request_number();
                self.end_watch(
                    UntilGreenState::Stopped,
                    format!("Ghost could not hand pull request {number} to the agent: {error}"),
                    NoticeLevel::Warning,
                );
            }
        }
        true
    }

    /// A turn ended without an error. When it was the one Ghost asked for and the agent came to its
    /// own end, what it did is looked at next. A turn cut off at a bound left something half done.
    pub(super) fn fix_ended(&mut self, prompt_id: &str, reason: StopReason) {
        if self.greening.prompt.as_deref() != Some(prompt_id)
            || !matches!(
                reason,
                StopReason::EndTurn | StopReason::Refusal | StopReason::Other
            )
        {
            return;
        }
        self.greening.prompt = None;
        if self.greening.runs().is_none() {
            return;
        }
        self.change_watch(|watch| {
            watch.finished = true;
            let handed = std::mem::take(&mut watch.handed);
            watch.answered.extend(handed);
        });
        self.shared.until_green.look_soon(&self.chat_id);
    }

    /// Ghost's message waits or its turn runs. A continuation after a usage limit goes under the
    /// same id.
    fn fix_under_way(&self) -> bool {
        self.greening.prompt.as_deref().is_some_and(|id| {
            self.queue.iter().any(|row| row.id == id)
                || self.turn.as_ref().is_some_and(|turn| turn.prompt_id == id)
        })
    }

    /// Whether `prompt_id` is the message Ghost handed over: sending it on is no word against it.
    pub(super) fn is_fix(&self, prompt_id: &str) -> bool {
        self.greening.prompt.as_deref() == Some(prompt_id)
    }

    /// After whatever the chat just did: a chat in the terminal is the person's, and a turn of
    /// Ghost's that ended in any other way than its own was the end of it.
    pub(super) fn settle_until_green(&mut self) {
        let Some(watch) = self.greening.runs() else {
            return;
        };
        let cut = watch.state == UntilGreenState::Working && !watch.finished;
        if std::mem::take(&mut self.greening.reopened) {
            if cut {
                self.settle_reopened();
            }
            return;
        }
        if self.terminal.is_some() {
            self.person_ends_watch("You opened this chat in the terminal");
            return;
        }
        // What Ghost cuts itself as it closes goes on at its next start.
        if !cut
            || self.fix_under_way()
            || self.quitting
            || self.shared.is_shutting_down()
            || self.shared.live.closing_now()
        {
            return;
        }
        let number = self.pull_request_number();
        self.end_watch(
            UntilGreenState::Stopped,
            format!(
                "The agent's turn did not end well, so Ghost stopped working on pull request {number}. What it changed is in the folder, not pushed."
            ),
            NoticeLevel::Warning,
        );
    }

    /// Ghost closed while the agent worked, or before it began. A message that a usage limit holds
    /// waits on. Otherwise the pull request is looked at anew: what failed then may be handed over
    /// again, and a message the agent never got was no try.
    fn settle_reopened(&mut self) {
        let waits = self.fix_under_way();
        if waits && self.limit_holds() {
            return;
        }
        if let Some(prompt) = self.greening.prompt.take().filter(|_| waits) {
            let _ = self.cancel_queued(&prompt);
        }
        self.change_watch(|watch| {
            watch.state = UntilGreenState::Watching;
            watch.failure = None;
            watch.handed = Vec::new();
            if waits {
                watch.tries = watch.tries.saturating_sub(1);
            }
        });
    }

    /// The person took the chat back, as `what` says. What the agent does goes on; Ghost no longer
    /// hands it anything, and pushes nothing.
    pub(super) fn person_ends_watch(&mut self, what: &str) {
        if self.greening.runs().is_none() {
            return;
        }
        let number = self.pull_request_number();
        self.end_watch(
            UntilGreenState::Stopped,
            format!("{what}, so Ghost no longer works on pull request {number} by itself."),
            NoticeLevel::Info,
        );
    }

    fn pull_request_number(&self) -> u64 {
        self.greening.watch.as_ref().map_or(0, |watch| watch.number)
    }

    /// It is over, and both the switch and the chat say why.
    fn end_watch(&mut self, state: UntilGreenState, says: String, level: NoticeLevel) {
        self.greening.prompt = None;
        self.change_watch(|watch| {
            watch.state = state;
            watch.says = Some(says.clone());
            watch.finished = false;
            watch.handed = Vec::new();
        });
        self.push(
            GhostEvent::Notice {
                level,
                message: says,
            },
            None,
        );
    }

    fn change_watch(&mut self, change: impl FnOnce(&mut Watch)) {
        let Some(mut watch) = self.greening.watch.clone() else {
            return;
        };
        change(&mut watch);
        if self.greening.watch.as_ref() == Some(&watch) {
            return;
        }
        watch.updated_at = self.shared.now();
        self.set_watch(Some(watch));
    }

    fn set_watch(&mut self, watch: Option<Box<Watch>>) {
        self.greening.watch.clone_from(&watch);
        self.greening.revision = self.greening.revision.wrapping_add(1);
        self.queue_op(Op::SaveUntilGreen {
            chat_id: self.chat_id.clone(),
            watch,
        });
        self.info_dirty = true;
        self.schedule_flush();
    }
}
