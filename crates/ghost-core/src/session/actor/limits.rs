//! A usage limit in a chat: what holds the prompt it stopped, the account the chat goes on with, and
//! the short continuation that goes in the stopped prompt's place.
use super::*;

/// What Ghost sends for the person when a chat goes on after a usage limit, on another account or
/// another model: the agent's resumed session still holds the prompt the limit stopped.
const CONTINUE_TEXT: &str = "Your usage limit stopped the last turn. The session continues now. Carry on with the request above from where you stopped.";

impl ChatActor {
    pub(super) fn require_claude(&self) -> Result<(), SessionError> {
        if ghost_agents::agent_of(&self.chat.agent_id) != "claude" {
            return Err(SessionError::OptionInvalid(
                "Only a Claude chat can use a saved Claude account.".into(),
            ));
        }
        Ok(())
    }

    /// Check the actual chat again at admission. Another window may have sent a prompt or
    /// changed agent while the phone was reading the account list.
    pub(super) fn remote_account(
        &mut self,
        account: crate::agent_accounts::ChatAccount,
        name: Option<String>,
    ) -> Result<(), SessionError> {
        self.require_claude()?;
        if !(self.idles_but_shown()
            || matches!(
                self.status,
                SessionStatus::Stopped | SessionStatus::Failed | SessionStatus::AuthRequired
            ))
            || self.steering_pending
            || self.room.is_some()
            || self.account_restart
            || self.pending_start.is_some()
            || self.turn.is_some()
            || self.normalizer.has_open_requests()
            // Only a limit recovery may release messages held for that limit.
            || (self.usage_limit.is_none() && !self.queue.is_empty())
            || self.queue.iter().any(|row| !row.held)
        {
            return Err(SessionError::OptionInvalid(
                "Wait for the chat to finish before switching accounts.".into(),
            ));
        }
        let previous = (self.chosen_account.clone(), self.chosen_name.clone());
        if let Err(error) = self.continue_on_account(account, name) {
            (self.chosen_account, self.chosen_name) = previous;
            self.save_chat_account();
            self.info_dirty = true;
            self.schedule_flush();
            return Err(error);
        }
        Ok(())
    }

    /// "Continue on ...": the chat signs in with `account` from now on and its agent starts again
    /// on it, resuming the same session. A turn under way is never cut short: the switch waits for
    /// it to end ([`Self::on_turn_ended`]), for steering on its way and for the agent's background
    /// work, as a restart for changed variables does.
    pub(super) fn continue_on_account(
        &mut self,
        account: crate::agent_accounts::ChatAccount,
        name: Option<String>,
    ) -> Result<(), SessionError> {
        let agent = ghost_agents::agent_of(&self.chat.agent_id);
        if !crate::agent_accounts::SUPPORTED.contains(&agent) {
            return Err(SessionError::OptionInvalid(format!(
                "{} does not take added accounts.",
                self.agent_label()
            )));
        }
        if self.terminal.is_some() {
            return Err(SessionError::OptionInvalid(
                "This chat is open in the terminal. Close it, or switch to Chat, to continue here."
                    .into(),
            ));
        }
        self.require_workspace()?;
        if self.organizing {
            return Err(SessionError::Organization(
                "Wait for the chat change to finish.".into(),
            ));
        }
        if self.quitting || self.shared.is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        // Already running on it, with nothing the limit stopped: nothing to start again.
        let running_on_it = self.driver.is_some()
            && self.account.as_ref().map(|(id, _)| id.as_str()) == account.id();
        let name = match &account {
            crate::agent_accounts::ChatAccount::Added { .. } => name,
            crate::agent_accounts::ChatAccount::Own => None,
        };
        self.chosen_account = Some(account);
        self.chosen_name = name;
        self.info_dirty = true;
        self.save_chat_account();
        // A stopped chat with nothing a limit or a stop held starts on it next time, when the
        // person starts it: choosing an account is not a start.
        if self.driver.is_none()
            && self.usage_limit.is_none()
            && !self.queue.iter().any(|row| row.held)
            && matches!(self.status, SessionStatus::Stopped | SessionStatus::Failed)
        {
            self.account_restart = false;
            self.schedule_flush();
            return Ok(());
        }
        if running_on_it && self.usage_limit.is_none() {
            self.account_restart = false;
            self.schedule_flush();
            return Ok(());
        }
        if self.turn.is_some()
            || self.steering_pending
            || self.works_in_background()
            || matches!(
                self.status,
                SessionStatus::Running | SessionStatus::Cancelling
            )
        {
            // A subagent can meet the limit while the turn goes on: the switch waits for its end.
            self.account_restart = true;
            self.schedule_flush();
            return Ok(());
        }
        self.restart_on_account(true)
    }

    /// Starts the agent again on the chat's account, resuming its session. What the usage limit
    /// held goes on as a continuation once the agent is ready; everything typed since follows it.
    /// The start comes first: one refused leaves the queue as it was.
    pub(super) fn restart_on_account(&mut self, explicit: bool) -> Result<(), SessionError> {
        self.account_restart = false;
        let continuing = self.usage_limit.is_some();
        match self.status {
            SessionStatus::Starting => {
                // The start under way may have read the earlier account: begin it again.
                self.stop();
                if self.status == SessionStatus::Stopping {
                    self.pending_start = Some(false);
                } else {
                    self.start(false, explicit)?;
                }
            }
            SessionStatus::Stopping => self.pending_start = Some(false),
            _ => self.start(false, explicit)?,
        }
        self.continuing = continuing;
        self.swap_in_continuation();
        // Released only now: a live agent is stopping, so nothing goes on the old account; the
        // next ready agent sends them.
        self.release_holds();
        self.flush();
        Ok(())
    }

    /// A switch that waited for a turn, steering or background work: it goes now, or says why not.
    pub(super) fn run_waiting_switch(&mut self) {
        if let Err(error) = self.restart_on_account(false) {
            let message = error.to_string();
            self.last_error = Some(ErrorInfo {
                kind: ErrorKind::Other,
                message: message.clone(),
                detail: None,
            });
            self.push(
                GhostEvent::Error {
                    kind: ErrorKind::Other,
                    message,
                    detail: None,
                    recoverable: true,
                },
                None,
            );
            self.flush();
        }
    }

    /// Releases every held prompt without sending one: the next ready agent sends them. The
    /// session's `queue_held` going false tells every view.
    pub(super) fn release_holds(&mut self) {
        if !self.queue.iter().any(|row| row.held) {
            return;
        }
        for row in &mut self.queue {
            row.held = false;
        }
        self.queue_op(Op::QueueReleaseAll {
            chat_id: self.chat_id.clone(),
        });
        self.info_dirty = true;
        self.schedule_flush();
    }

    /// The prompt the usage limit stopped is held in the queue; the session the agent resumes
    /// already holds it (Claude Code keeps the prompt with the limit's reply), so sending it again
    /// would ask twice. In its place, under the same id and so in the same place in every view,
    /// goes a short continuation. The prompt is kept until the agent says it resumed.
    pub(super) fn swap_in_continuation(&mut self) {
        let Some(held) = self.limit_held.take() else {
            return;
        };
        self.save_chat_account();
        let Some(row) = self.queue.iter_mut().find(|row| row.id == held) else {
            return;
        };
        let original = row.clone();
        row.text = CONTINUE_TEXT.into();
        row.parts = Vec::new();
        row.origin = PromptOrigin::Continuation;
        let row = row.clone();
        self.queue_op(Op::QueuePut(row.clone()));
        self.push(
            GhostEvent::PromptLifecycle {
                prompt_id: row.id.clone(),
                state: PromptState::Queued,
                preview: Some(CONTINUE_TEXT.into()),
                held: Some(row.held),
                origin: Some(PromptOrigin::Continuation),
            },
            None,
        );
        self.continued_from = Some(original);
        self.info_dirty = true;
    }

    /// The agent started a new session, which does not hold the stopped prompt: the prompt goes
    /// again, in the continuation's place.
    pub(super) fn restore_continued(&mut self, original: QueuedRow) {
        let Some(row) = self
            .queue
            .iter_mut()
            .find(|row| row.id == original.id && row.origin == PromptOrigin::Continuation)
        else {
            // The person removed the continuation meanwhile: nothing goes in its place.
            return;
        };
        let held = row.held;
        *row = QueuedRow { held, ..original };
        let row = row.clone();
        self.queue_op(Op::QueuePut(row.clone()));
        self.push(
            GhostEvent::PromptLifecycle {
                prompt_id: row.id.clone(),
                state: PromptState::Queued,
                preview: Some(cap_chars(row.text.clone(), PREVIEW_CHARS)),
                held: Some(row.held),
                origin: ghost_origin(row.origin),
            },
            None,
        );
        self.info_dirty = true;
    }

    /// Claude reports the window that ran out as the session's even when only the chat's model's
    /// own week is full (Fable's). Read against the windows Ghost knows of the account, such a
    /// limit names the model, so the card offers another model on the same account.
    pub(super) fn placed_limit(
        &self,
        mut limit: ghost_protocol::UsageLimit,
    ) -> ghost_protocol::UsageLimit {
        if limit.model.is_some() {
            return limit;
        }
        let Some(windows) = self.limits.as_deref() else {
            return limit;
        };
        let now = now_millis();
        let live = |window: &&LimitWindow| window.resets_at.is_none_or(|at| at > now);
        let full = |window: &&LimitWindow| window.used_percent >= 100.0;
        let shared_full = windows
            .iter()
            .filter(live)
            .filter(|window| window.kind != ghost_protocol::LimitKind::Model)
            .any(|window| full(&window));
        if shared_full {
            return limit;
        }
        let model = ghost_protocol::model_text(&self.options);
        if let Some(window) = windows.iter().filter(live).filter(full).find(|window| {
            window.kind == ghost_protocol::LimitKind::Model && window.binds(model.as_deref())
        }) {
            limit.kind = Some(ghost_protocol::LimitKind::Model);
            limit.model = window.model.clone();
            if limit.resets_at.is_none() {
                limit.resets_at = window.resets_at;
            }
        }
        limit
    }

    /// With "Continue on another account" on (Settings > Agents), a usage limit moves the chat to
    /// the account with the most room, as the person would, and says so in a quiet line. With no
    /// account that has room, or a limit of the chat's model alone, the card waits for the person.
    pub(super) fn continue_by_itself(&mut self) {
        if !self
            .shared
            .continue_on_another_account
            .load(Ordering::Acquire)
            || self
                .usage_limit
                .as_ref()
                .is_some_and(|limit| limit.kind == Some(ghost_protocol::LimitKind::Model))
        {
            return;
        }
        let agent = ghost_agents::agent_of(&self.chat.agent_id);
        let Some(store) = self.shared.agent_accounts() else {
            return;
        };
        // A short read of the account list (no token): the start that follows reads the token on a
        // blocking worker.
        let Ok(accounts) = store.list(agent) else {
            return;
        };
        let usage = self.shared.agent_usage.usage(agent);
        let model = ghost_protocol::model_text(&self.options);
        let current = self.account.as_ref().map(|(id, _)| id.clone());
        let Some((account, name)) = crate::session::agent_accounts::roomiest_account(
            &accounts,
            &usage,
            current.as_deref(),
            model.as_deref(),
            now_millis(),
        ) else {
            return;
        };
        if self.continue_on_account(account, name).is_ok() {
            self.push(
                GhostEvent::Notice {
                    level: NoticeLevel::Info,
                    message: "The usage limit was reached: Ghost continues on the account with the most room.".into(),
                },
                None,
            );
        }
    }

    /// Writes the chat's account choice, its usage limit and the prompt the limit holds, when they
    /// changed, so the card comes back with the chat after Ghost restarts.
    pub(super) fn save_chat_account(&mut self) {
        let record = crate::chatstore::ChatAccountRecord {
            account: self.chosen_account.clone(),
            name: self.chosen_name.clone(),
            limit: self.usage_limit.clone(),
            held_prompt: self.limit_held.clone(),
        };
        if record == self.saved_account {
            return;
        }
        let empty = record == crate::chatstore::ChatAccountRecord::default();
        self.saved_account = record.clone();
        self.queue_op(Op::SaveChatAccount {
            chat_id: self.chat_id.clone(),
            record: (!empty).then_some(record),
        });
    }
}
