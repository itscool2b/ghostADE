//! A usage limit in a chat: what holds the prompt it stopped, the account the chat goes on with, the
//! short continuation that goes in the stopped prompt's place, and going on by itself once the limit
//! is over (`session/after_limit.rs` is its clock).
use super::*;
use crate::chatstore::goes_on::{GoOn, SetBy};
use crate::session::after_limit::{AGAIN, Ask, GOT_NOWHERE, MARGIN, MOST_TRIES, full_until};

/// What Ghost sends for the person when a chat goes on after a usage limit, on another account or
/// another model: the agent's resumed session still holds the prompt the limit stopped.
const CONTINUE_TEXT: &str = "Your usage limit stopped the last turn. The session continues now. Carry on with the request above from where you stopped.";

/// What a chat knows of going on by itself after a usage limit.
#[derive(Debug, Default)]
pub(super) struct GoingOn {
    /// When it goes on, as saved.
    plan: Option<GoOn>,
    /// Ghost goes on just now: what it sends is on its way to the agent.
    going: Option<Went>,
    /// What went to the agent last, past a limit.
    turn: GoneOn,
}

/// A prompt that went to the agent past a limit, for the end of its turn.
#[derive(Debug, Default)]
pub(super) struct GoneOn {
    prompt_id: String,
    /// Ghost went on by itself.
    by_itself: Option<Went>,
    /// The prompt it stands for: it is the short continuation.
    stands_for: Vec<QueuedRow>,
}

impl GoneOn {
    /// `row`, back in the queue because a limit ended its turn. A continuation makes way for the
    /// prompt it stood for, which is what the person sees wait.
    pub(super) fn stood_for(&mut self, row: QueuedRow) -> Vec<QueuedRow> {
        if self.stands_for.is_empty() {
            return vec![row];
        }
        std::mem::take(&mut self.stands_for)
            .into_iter()
            .map(|original| QueuedRow {
                held: row.held,
                ..original
            })
            .collect()
    }
}

impl GoingOn {
    pub(super) fn loaded(plan: Option<GoOn>) -> GoingOn {
        GoingOn {
            plan,
            ..GoingOn::default()
        }
    }

    /// Ghost goes on by itself just now: a line of its own says so as its message goes.
    pub(super) fn under_way(&self) -> bool {
        self.going.is_some()
    }

    /// A turn ended: what was kept for it, if it went past a limit.
    pub(super) fn turn_ended(&mut self, prompt_id: &str) -> GoneOn {
        let turn = std::mem::take(&mut self.turn);
        if turn.prompt_id == prompt_id {
            turn
        } else {
            GoneOn::default()
        }
    }
}

/// A go-on by itself.
#[derive(Debug, Clone, Copy)]
pub(super) struct Went {
    tries: u32,
    set_by: SetBy,
    /// The reset it waited for.
    reset: Option<Millis>,
    at: Instant,
}

impl Went {
    /// Whether the limit that ended its turn shows that it got nowhere: the turn had hardly begun, or
    /// the agent still names the reset Ghost waited for.
    fn got_nowhere(&self, limit: Option<&ghost_protocol::UsageLimit>) -> bool {
        self.at.elapsed() < GOT_NOWHERE
            || limit
                .and_then(|limit| limit.resets_at)
                .is_some_and(|reset| self.reset.is_some_and(|before| reset <= before))
    }
}

impl ChatActor {
    /// The prompt a usage limit stopped waits in the queue, held: itself, or the continuation in its
    /// place that an agent which did not start never got.
    pub(super) fn limit_holds(&self) -> bool {
        let stands_in = self.continued_from.first().map(|row| row.id.as_str());
        self.queue.iter().any(|row| {
            row.held
                && (self.hold_cause == HoldCause::UsageLimit
                    || self.limit_held.contains(&row.id)
                    || stands_in == Some(row.id.as_str()))
        })
    }

    /// When the chat can go on after its usage limit, and whether it does by itself. `None`: no
    /// limit holds it, nobody said when the limit ends, or it goes on just now.
    pub(super) fn goes_on(&self) -> Option<ghost_protocol::GoesOn> {
        if self.going_on.under_way() || !self.limit_holds() {
            return None;
        }
        if let Some(at) = self.goes_on_at() {
            return Some(ghost_protocol::GoesOn { at, planned: true });
        }
        self.usage_limit.as_ref()?;
        self.room_at()
            .map(|at| ghost_protocol::GoesOn { at, planned: false })
    }

    /// When the chat goes on by itself.
    pub(super) fn goes_on_at(&self) -> Option<Millis> {
        self.going_on
            .plan
            .filter(|plan| !self.going_on.under_way() && self.keeps_to(plan) && self.limit_holds())
            .map(|plan| plan.at)
    }

    /// A plan the setting made counts while the setting says so; the person's own always does.
    fn keeps_to(&self, plan: &GoOn) -> bool {
        plan.set_by == SetBy::Person || self.shared.after_limit.waits()
    }

    /// The account the chat's next turn runs on, as a start picks it.
    fn next_account(&self) -> Option<String> {
        if let Some(chosen) = &self.chosen_account {
            return chosen.id().map(str::to_owned);
        }
        if self.driver.is_some() {
            return self.account.as_ref().map(|(id, _)| id.clone());
        }
        let agent = ghost_agents::agent_of(&self.chat.agent_id);
        self.shared
            .agent_accounts()
            .and_then(|store| store.list(agent).ok())
            .and_then(|accounts| accounts.active)
    }

    /// Until when the chat's own account has no room: the reset its agent named with the limit, or
    /// the last one of the account's windows that are used up. `None`: it has room, as far as is
    /// known.
    fn no_room_until(&self, now: Millis) -> Option<Millis> {
        let named = self
            .usage_limit
            .as_ref()
            .and_then(|limit| limit.resets_at)
            .filter(|at| *at > now);
        let model = ghost_protocol::model_text(&self.options);
        let full = self
            .shared
            .agent_usage
            .windows(
                ghost_agents::agent_of(&self.chat.agent_id),
                self.next_account().as_deref(),
            )
            .and_then(|windows| full_until(&windows, model.as_deref(), now));
        named.max(full)
    }

    /// When the chat can go on: a little after its account has room again. A limit that is over
    /// already says when that was. `None`: nobody said.
    fn room_at(&self) -> Option<Millis> {
        self.no_room_until(self.shared.now())
            .or_else(|| self.usage_limit.as_ref()?.resets_at)
            .map(|at| at.saturating_add(MARGIN))
    }

    /// When Ghost goes on by itself by what the settings say: as [`Self::room_at`], or sooner when
    /// another account the chat may move to has room again before its own.
    fn next_try_at(&self) -> Option<Millis> {
        let own = self.room_at();
        let other = self.other_account_at().map(|at| at.saturating_add(MARGIN));
        match (own, other) {
            (Some(own), Some(other)) => Some(own.min(other)),
            (own, other) => own.or(other),
        }
    }

    /// When the first other account has room again, with "Another account" chosen.
    fn other_account_at(&self) -> Option<Millis> {
        if !self.may_change_account() {
            return None;
        }
        let agent = ghost_agents::agent_of(&self.chat.agent_id);
        let accounts = self.shared.agent_accounts()?.list(agent).ok()?;
        crate::session::agent_accounts::next_room(
            &accounts,
            &self.shared.agent_usage.usage(agent),
            self.next_account().as_deref(),
            ghost_protocol::model_text(&self.options).as_deref(),
            self.shared.now(),
        )
    }

    pub(super) fn on_goes_on(&mut self, ask: Ask) -> Result<bool, SessionError> {
        match ask {
            Ask::Plan(true) => self.plan_for_the_person().map(|()| false),
            Ask::Plan(false) | Ask::CallOff => {
                self.call_off_go_on();
                Ok(false)
            }
            Ask::Look => {
                self.info_dirty = true;
                self.schedule_flush();
                self.publish();
                Ok(false)
            }
            Ask::Due => Ok(self.go_on_if_due()),
        }
    }

    /// The person's "Go on at 14:05": for this chat alone, whatever the setting says.
    fn plan_for_the_person(&mut self) -> Result<(), SessionError> {
        if self.going_on.under_way() || !self.limit_holds() {
            return Err(SessionError::OptionInvalid(
                "This chat does not wait for a usage limit any more.".into(),
            ));
        }
        self.require_workspace()?;
        let Some(at) = self.room_at() else {
            return Err(SessionError::OptionInvalid(format!(
                "{} did not say when its usage limit ends, so Ghost cannot know when to go on. Press Send in the queue once it has.",
                self.agent_label()
            )));
        };
        self.set_go_on(Some(GoOn {
            at,
            set_at: self.shared.now(),
            set_by: SetBy::Person,
            tries: 0,
        }));
        Ok(())
    }

    /// A usage limit stopped the chat where it is: it goes on by itself once the limit is over, if
    /// the setting says so, or if this ended a go-on the person asked for before it got anywhere.
    pub(super) fn plan_after_limit(&mut self, turn: &GoneOn) {
        let nowhere = turn
            .by_itself
            .filter(|went| went.got_nowhere(self.usage_limit.as_ref()));
        let tries = nowhere.map_or(0, |went| went.tries);
        let set_by = match nowhere {
            Some(went) if went.set_by == SetBy::Person => SetBy::Person,
            _ if self.shared.after_limit.waits() => SetBy::Setting,
            _ => return,
        };
        if tries >= MOST_TRIES {
            self.give_up_going_on();
            return;
        }
        let now = self.shared.now();
        // Without a reset the card says that Ghost cannot know when.
        let Some(at) = self.next_try_at() else {
            return;
        };
        self.set_go_on(Some(GoOn {
            // The agent still names a reset that has passed: a while later, not at once again.
            at: if at <= now {
                now.saturating_add(AGAIN)
            } else {
                at
            },
            set_at: now,
            set_by,
            tries,
        }));
    }

    /// The clock says that the chat's time may have come. Everything is looked at again: the prompt
    /// is still held for the limit, nothing keeps the chat busy, and its account has room. True when
    /// it goes on. What only keeps it for now is asked again in the next round.
    fn go_on_if_due(&mut self) -> bool {
        if self.going_on.under_way() {
            // Its agent is still coming up.
            return false;
        }
        let now = self.shared.now();
        let Some(plan) = self
            .going_on
            .plan
            .filter(|plan| plan.at <= now && self.keeps_to(plan))
        else {
            return false;
        };
        if !self.limit_holds()
            || self.require_workspace().is_err()
            || self.require_remote_handoff().is_err()
        {
            self.call_off_go_on();
            return false;
        }
        if !self.can_go_on_now() {
            return false;
        }
        if plan.tries >= MOST_TRIES {
            // Ghost ended each time before the message was on its way.
            self.give_up_going_on();
            return false;
        }
        if let Some(until) = self.no_room_until(now) {
            if self.may_change_account() && self.move_to_roomiest() {
                self.call_off_go_on();
                return true;
            }
            let at = self
                .next_try_at()
                .unwrap_or_else(|| until.saturating_add(MARGIN));
            self.set_go_on(Some(GoOn { at, ..plan }));
            return false;
        }
        let tries = plan.tries.saturating_add(1);
        // Kept until the message goes, counted: Ghost closed in between goes on at its next start,
        // and one that ends here every time does not do so for ever.
        self.set_go_on(Some(GoOn { tries, ..plan }));
        self.going_on.going = Some(Went {
            tries,
            set_by: plan.set_by,
            reset: self.usage_limit.as_ref().and_then(|limit| limit.resets_at),
            at: Instant::now(),
        });
        tracing::info!(chat_id = %self.chat_id, tries, "going on after the usage limit");
        self.resume_queue();
        self.info_dirty = true;
        self.publish();
        true
    }

    /// Nothing keeps the chat from going on this moment. Nothing here is for long: a commit in its
    /// folder, a chat change being saved, Ghost about to close, every agent slot taken by one that
    /// works.
    fn can_go_on_now(&self) -> bool {
        !self.held()
            && !self.organizing
            && !self.steering_pending()
            && !self.account_restart
            && !self.quitting
            && !self.shared.is_shutting_down()
            && !self.store.is_paused()
            && self.terminal.is_none()
            && self.pending_start.is_none()
            && self.start_after_hold.is_none()
            && !self
                .worktree_setup
                .as_ref()
                .is_some_and(|attempt| attempt.blocks_agent())
            && match self.status {
                SessionStatus::Ready => self.can_dispatch(),
                SessionStatus::Stopped | SessionStatus::Failed | SessionStatus::AuthRequired => {
                    self.driver.is_none()
                        && self.preparing.is_none()
                        && self.room.is_none()
                        && self.shared.live.has_room(Some(&self.chat_id))
                }
                _ => false,
            }
    }

    /// `row` goes to the agent now. When it is what a limit had stopped, the limit's card goes with
    /// it (a limit met again brings it back), and when Ghost went on by itself, the chat says so.
    pub(super) fn goes_past_limit(&mut self, row: &QueuedRow) {
        let mut turn = GoneOn {
            prompt_id: row.id.clone(),
            ..GoneOn::default()
        };
        if row.origin == PromptOrigin::Continuation {
            turn.stands_for = std::mem::take(&mut self.continued_from);
            if self.usage_limit.take().is_some() {
                self.info_dirty = true;
            }
            self.save_chat_account();
        }
        self.sent_on(&row.id);
        let going = self.going_on.going.take();
        turn.by_itself = going.map(|going| Went {
            at: Instant::now(),
            ..going
        });
        self.going_on.turn = turn;
        if going.is_none() {
            return;
        }
        self.set_go_on(None);
        self.push(
            GhostEvent::Notice {
                level: NoticeLevel::Info,
                message: "Went on after the limit.".into(),
            },
            None,
        );
    }

    /// The limit was still reached every time: from here on the chat is the person's.
    fn give_up_going_on(&mut self) {
        self.set_go_on(None);
        self.push(
            GhostEvent::Notice {
                level: NoticeLevel::Warning,
                message: format!(
                    "Ghost went on {MOST_TRIES} times and the usage limit was still reached. The chat waits for you."
                ),
            },
            None,
        );
    }

    /// The person sent something: the chat is theirs again. What Ghost has on its way goes first.
    pub(super) fn person_took_over(&mut self) {
        if !self.going_on.under_way() {
            self.call_off_go_on();
        }
    }

    /// The chat does not go on by itself: the person wrote, stopped it, moved it or said so, or it
    /// went to the archive. Its card offers it again.
    pub(super) fn call_off_go_on(&mut self) {
        self.going_on.going = None;
        self.set_go_on(None);
    }

    /// After whatever the chat just did: a plan lasts as long as the limit holds the chat, and a
    /// go-on that did not get the agent to start was the one try.
    pub(super) fn settle_go_on(&mut self) {
        let over = if self.going_on.under_way() {
            !self.message_on_its_way()
        } else {
            self.going_on.plan.is_some() && (self.terminal.is_some() || !self.limit_holds())
        };
        if over {
            self.call_off_go_on();
        }
    }

    /// The queue's first message goes as soon as the agent can take it.
    fn message_on_its_way(&self) -> bool {
        self.queue.first().is_some_and(|row| !row.held)
            && (!matches!(
                self.status,
                SessionStatus::Stopped | SessionStatus::Failed | SessionStatus::AuthRequired
            ) || self.pending_start.is_some()
                || self.start_after_hold.is_some())
    }

    fn set_go_on(&mut self, plan: Option<GoOn>) {
        if self.going_on.plan == plan {
            return;
        }
        self.going_on.plan = plan;
        self.queue_op(Op::SaveGoOn {
            chat_id: self.chat_id.clone(),
            plan,
        });
        self.info_dirty = true;
        self.schedule_flush();
        self.publish();
    }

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
            || self.steering_pending()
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
            || self.steering_pending()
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
        self.release_steered();
        let unsure = &self.unsure;
        let stays = |row: &QueuedRow| unsure.contains(&row.id);
        if !self.queue.iter().any(|row| row.held && !stays(row)) {
            return;
        }
        for row in &mut self.queue {
            row.held = stays(row);
        }
        let held: Vec<QueuedRow> = self.queue.iter().filter(|row| row.held).cloned().collect();
        self.queue_op(Op::QueueReleaseAll {
            chat_id: self.chat_id.clone(),
        });
        for row in held {
            self.queue_op(Op::QueuePut(row));
        }
        self.info_dirty = true;
        self.schedule_flush();
    }

    /// The prompt the usage limit stopped is held in the queue; the session the agent resumes
    /// already holds it (Claude Code keeps the prompt with the limit's reply), so sending it again
    /// would ask twice. In its place, under the same id and so in the same place in every view,
    /// goes a short continuation, one for all that the limit stopped. The prompts are kept until
    /// the agent says it resumed.
    pub(super) fn swap_in_continuation(&mut self) {
        if self.limit_held.is_empty() {
            return;
        }
        let held = std::mem::take(&mut self.limit_held);
        let originals: Vec<QueuedRow> = self
            .queue
            .iter()
            .filter(|row| held.contains(&row.id))
            .cloned()
            .collect();
        let Some((first, others)) = originals.split_first() else {
            return;
        };
        for other in others {
            self.queue.retain(|row| row.id != other.id);

            self.push(
                GhostEvent::PromptLifecycle {
                    sender: other.sender.clone(),
                    prompt_id: other.id.clone(),
                    state: PromptState::Cancelled,
                    preview: None,
                    held: None,
                    origin: None,
                    place: None,
                },
                None,
            );
        }
        let Some(row) = self.queue.iter_mut().find(|row| row.id == first.id) else {
            return;
        };
        row.text = CONTINUE_TEXT.into();
        row.parts = Vec::new();
        row.origin = PromptOrigin::Continuation;
        // The sender's speed applied to their original message only. The automatic continuation
        // follows its own rule, even when the stopped message explicitly requested Fast.
        row.speed = None;
        let row = row.clone();

        self.push(
            GhostEvent::PromptLifecycle {
                sender: row.sender.clone(),
                prompt_id: row.id.clone(),
                state: PromptState::Queued,
                preview: Some(CONTINUE_TEXT.into()),
                held: Some(row.held),
                origin: Some(PromptOrigin::Continuation),
                place: None,
            },
            None,
        );
        self.continued_from = originals;
        self.save_chat_account();
        self.info_dirty = true;
    }

    /// The agent started a new session, which does not hold the stopped prompts: they go again, in
    /// the continuation's place.
    fn restore_continued(&mut self, originals: Vec<QueuedRow>) {
        let Some(at) = originals.first().and_then(|first| {
            self.queue
                .iter()
                .position(|row| row.id == first.id && row.origin == PromptOrigin::Continuation)
        }) else {
            // The person removed the continuation meanwhile: nothing goes in its place.
            return;
        };
        let held = self.queue.remove(at).held;
        for (place, original) in (at..).zip(originals) {
            let row = QueuedRow { held, ..original };
            self.queue.insert(place, row.clone());
            self.push(
                GhostEvent::PromptLifecycle {
                    sender: row.sender.clone(),
                    prompt_id: row.id.clone(),
                    state: PromptState::Queued,
                    preview: Some(cap_chars(row.text.clone(), PREVIEW_CHARS)),
                    held: Some(row.held),
                    origin: ghost_origin(row.origin),
                    place: u32::try_from(place).ok(),
                },
                None,
            );
            self.queue_op(Op::QueuePut(row));
        }
        self.info_dirty = true;
    }

    /// The agent started a new session, which does not hold the prompt the limit stopped: whenever
    /// that prompt goes, it goes itself.
    pub(super) fn stopped_prompt_forgotten(&mut self) {
        let original = std::mem::take(&mut self.continued_from);
        self.restore_continued(original);
        self.limit_held.clear();
        self.save_chat_account();
    }

    /// The person changed the text of the prompt the limit stopped. The session holds the earlier
    /// one, so the new text goes itself.
    pub(super) fn held_prompt_changed(&mut self, prompt_id: &str) {
        self.sent_on(prompt_id);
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
        let now = self.shared.now();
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

    /// With "Another account" chosen (Settings > Agents), a usage limit moves the chat to the
    /// account with the most room, as the person would, and says so in a quiet line. With no
    /// account that has room, or a limit of the chat's model alone, the chat stays where it is.
    pub(super) fn continue_by_itself(&mut self) {
        if self.may_change_account() {
            self.move_to_roomiest();
        }
    }

    /// Whether Ghost may move the chat to another account by itself. A limit of the chat's model
    /// alone is no reason: another model works on the same account.
    fn may_change_account(&self) -> bool {
        self.shared
            .continue_on_another_account
            .load(Ordering::Acquire)
            && !self
                .usage_limit
                .as_ref()
                .is_some_and(|limit| limit.kind == Some(ghost_protocol::LimitKind::Model))
    }

    /// Moves the chat to the account with the most room; false when none has any.
    fn move_to_roomiest(&mut self) -> bool {
        let agent = ghost_agents::agent_of(&self.chat.agent_id);
        let Some(store) = self.shared.agent_accounts() else {
            return false;
        };
        // A short read of the account list (no token): the start that follows reads the token on a
        // blocking worker.
        let Ok(accounts) = store.list(agent) else {
            return false;
        };
        let usage = self.shared.agent_usage.usage(agent);
        let model = ghost_protocol::model_text(&self.options);
        let current = self.next_account();
        let Some((account, name)) = crate::session::agent_accounts::roomiest_account(
            &accounts,
            &usage,
            current.as_deref(),
            model.as_deref(),
            self.shared.now(),
        ) else {
            return false;
        };
        if self.continue_on_account(account, name).is_err() {
            return false;
        }
        self.push(
            GhostEvent::Notice {
                level: NoticeLevel::Info,
                message: "The usage limit was reached: Ghost continues on the account with the most room.".into(),
            },
            None,
        );
        true
    }

    /// Writes the chat's account choice, its usage limit and the prompt the limit holds, when they
    /// changed, so the card comes back with the chat after Ghost restarts.
    pub(super) fn save_chat_account(&mut self) {
        let mut ids = self
            .limit_held
            .iter()
            .chain(self.continued_from.iter().map(|row| &row.id))
            .cloned();
        let record = crate::chatstore::ChatAccountRecord {
            account: self.chosen_account.clone(),
            name: self.chosen_name.clone(),
            limit: self.usage_limit.clone(),
            // Still held as far as the database goes while its continuation is on its way.
            held_prompt: ids.next(),
            held_after: ids.collect(),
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
