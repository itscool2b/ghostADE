//! Schedules (docs/automations.md): the engine that starts work by itself at a time.
//!
//! A run is an ordinary chat with a message Ghost sent. This is the only place that decides that
//! one starts; the page, and whoever else gets to use the functions in `page.rs`, only say what
//! they want. It needs neither a window nor remote access, and starts with the preferences.
//!
//! What holds, whoever asks:
//! - A run works at the access its schedule was given, set before its message is sent (`run.rs`).
//! - A schedule has one run at a time and starts [`limits::RUNS_A_DAY`] in a day at most; of all
//!   together [`limits::AT_ONCE`] work at the same time. A time that comes while the last run still
//!   goes is left out, and nothing that works is ever interrupted.
//! - A time that went by while the computer slept or Ghost was closed gives one run, however many
//!   there were, when it is less than a day old. An older one is left out.
//! - A time is behind a schedule once a chat has taken its message, or that failed: not before, so
//!   a run that Ghost's own end cut short starts again.
//! - A schedule stops by itself: its last [`limits::FAILURES`] runs failed (held in the store, with
//!   the write that ends a run), or its project, folder or agent is gone.
//! - Closing Ghost waits for no schedule: nothing starts while its gate is closed (`closing.rs`).
use super::*;
use crate::chatstore::schedules::{
    Command, Counted, Ending, Queued, Reply, Run, RunState, Stored, Turn,
};
use ghost_protocol::GhostEvent;
use ghost_protocol::agents::AgentUpdateState;
use ghost_protocol::schedules::{
    ScheduleChat, ScheduleSkip, ScheduleSkipReason, ScheduleStopReason, ScheduleWait, limits,
};
use tokio::sync::watch;
use when::Slot;
pub(super) use when::Zone;

mod page;
mod run;
mod when;

/// The rows of a turn reach the database a moment after its end is told.
const SETTLE: Duration = Duration::from_millis(400);
/// When something is only a moment away: an agent still being looked for, an end not saved yet.
const SOON: Duration = Duration::from_secs(2);
/// The clock is read this often, however far off the next time is: the computer may have slept, or
/// have been moved to another zone.
const TICK: Duration = Duration::from_secs(60);
/// How long a message may be neither in the queue nor in a turn before somebody took it back.
const UNDECIDED: Millis = 30_000;
/// Longest text of an error a row keeps.
const ERROR_CHARS: usize = 300;

/// The clock of this computer. Tests have one of their own.
pub(crate) trait Clock: Zone + Send + Sync {
    fn now(&self) -> Millis;
}

struct ComputersClock;

impl Zone for ComputersClock {
    fn offset(&self, at: Millis) -> i64 {
        crate::time::utc_offset(at)
    }
}

impl Clock for ComputersClock {
    fn now(&self) -> Millis {
        now_millis()
    }
}

/// What the engine keeps between looks. All of it can be found again: what counts is in the
/// database.
pub(crate) struct Schedules {
    clock: Mutex<Arc<dyn Clock>>,
    started: AtomicBool,
    /// Asks the engine to look. It goes with the manager, which ends the engine.
    wake: watch::Sender<u64>,
    /// Held while runs are looked at and started: one after another.
    starting: tokio::sync::Mutex<()>,
    /// The chats whose state says how a run stands, or whether one can start.
    watched: Mutex<HashSet<String>>,
    /// Why what is due did not start at the last look.
    waits: Mutex<HashMap<String, ScheduleWait>>,
}

impl Default for Schedules {
    fn default() -> Schedules {
        Schedules {
            clock: Mutex::new(Arc::new(ComputersClock)),
            started: AtomicBool::new(false),
            wake: watch::Sender::new(0),
            starting: tokio::sync::Mutex::new(()),
            watched: Mutex::new(HashSet::new()),
            waits: Mutex::new(HashMap::new()),
        }
    }
}

impl Schedules {
    fn clock(&self) -> Arc<dyn Clock> {
        Arc::clone(&lock(&self.clock))
    }

    fn nudge(&self) {
        self.wake
            .send_modify(|count| *count = count.wrapping_add(1));
    }

    #[cfg(test)]
    pub(super) fn set_clock(&self, clock: Arc<dyn Clock>) {
        *lock(&self.clock) = clock;
    }

    /// A chat's status, or whether it waits for the person, changed.
    pub(super) fn chat_changed(&self, chat_id: &str) {
        if lock(&self.watched).contains(chat_id) {
            self.nudge();
        }
    }
}

async fn engine(manager: Weak<Inner>, mut wake: watch::Receiver<u64>) {
    // Whether Ghost has just started: what stands open then was cut short by its end.
    let mut back = true;
    let mut told = false;
    loop {
        let next = {
            let Some(inner) = manager.upgrade() else {
                return;
            };
            let manager = SessionManager { inner };
            if manager.shared().is_shutting_down() {
                return;
            }
            let looked = manager.look_at_schedules(back).await;
            if told {
                // How a run stands is partly its chat's state, which no write tells of.
                manager.deps().store.schedules_moved();
            }
            match looked {
                Ok(next) => {
                    back = false;
                    next
                }
                Err(error) => {
                    tracing::warn!(%error, "could not look at the schedules");
                    Some(TICK)
                }
            }
        };
        let rest = async {
            match next {
                Some(next) => tokio::time::sleep(next.min(TICK)).await,
                None => std::future::pending().await,
            }
        };
        told = tokio::select! {
            changed = wake.changed() => {
                if changed.is_err() {
                    return;
                }
                tokio::time::sleep(SETTLE).await;
                wake.borrow_and_update();
                true
            }
            () = rest => false,
        };
    }
}

/// When to look again, at the latest: the soonest of what was named.
#[derive(Default)]
struct Again(Option<Duration>);

impl Again {
    fn within(&mut self, wait: Duration) {
        self.0 = Some(self.0.map_or(wait, |before| before.min(wait)));
    }

    fn at(&mut self, at: Millis, now: Millis) {
        self.within(Duration::from_millis(
            u64::try_from(at - now).unwrap_or(0).max(1),
        ));
    }
}

/// Where a schedule's agent is.
enum Agent {
    Here,
    /// Ghost still looks for it, or it is being updated.
    Soon,
    /// The sentence for the person.
    Gone(String),
}

/// What became of a start.
#[derive(Debug)]
enum Start {
    /// The chat that took the message.
    Sent(String),
    /// Nothing was sent, and its time still counts: what for, if a row says so.
    Waits(Option<ScheduleWait>),
    /// Nothing was sent: why, in a sentence.
    Refused(String),
}

impl SessionManager {
    /// Starts the engine, once. It ends with the manager.
    pub fn run_schedules(&self) {
        let schedules = &self.shared().schedules;
        if !schedules.started.swap(true, Ordering::AcqRel) {
            self.deps().rt.spawn(engine(
                Arc::downgrade(&self.inner),
                schedules.wake.subscribe(),
            ));
        }
    }

    async fn schedule_store(&self, command: Command) -> Result<Reply, SessionError> {
        self.deps()
            .store
            .schedules(command)
            .await
            .map_err(|error| storage_error(&error))
    }

    async fn stored_schedules(&self, now: Millis) -> Result<Vec<Stored>, SessionError> {
        match self.schedule_store(Command::List { now }).await? {
            Reply::List(schedules) => Ok(schedules),
            _ => Err(stopped()),
        }
    }

    /// One look at every schedule: what ended is recorded, what cannot go on is switched off, and
    /// what is due starts, the longest due first. Answers when to look again; `None` when only a
    /// change can bring anything.
    pub(super) async fn look_at_schedules(
        &self,
        back: bool,
    ) -> Result<Option<Duration>, SessionError> {
        let schedules = &self.shared().schedules;
        let _starting = schedules.starting.lock().await;
        let clock = schedules.clock();
        let mut again = Again::default();
        for schedule in self.stored_schedules(clock.now()).await? {
            if self.settle(&schedule, back).await? {
                again.within(SOON);
            }
            if schedule.enabled
                && let Some(gone) = schedule.gone
            {
                let (why, text) = page::gone_text(gone);
                self.switch_off(&schedule, why, text.to_owned()).await?;
            }
        }
        // One at a time, each from what the last one left. What is looked at once and stays due
        // waits for the next look.
        let mut seen = HashSet::new();
        let mut waits = HashMap::new();
        let mut looked = false;
        loop {
            let now = clock.now();
            let list = self.stored_schedules(now).await?;
            let due = list
                .iter()
                .filter(|schedule| {
                    schedule.enabled && schedule.gone.is_none() && !seen.contains(&schedule.id)
                })
                .filter_map(|schedule| {
                    let slot = when::due(&schedule.draft.when, schedule.counted, now, &*clock)?;
                    Some((slot, schedule))
                })
                .min_by_key(|(slot, _)| slot.at);
            let Some((slot, schedule)) = due else {
                self.plan_next(&list, now, &*clock, &mut again);
                break;
            };
            seen.insert(schedule.id.clone());
            if now - slot.at > limits::DAY {
                self.skip(schedule, slot, ScheduleSkipReason::Missed)
                    .await?;
            } else if !schedule.run.as_ref().is_none_or(Run::over) {
                self.skip(schedule, slot, ScheduleSkipReason::Busy).await?;
            } else if schedule.rests_until.is_some() {
                // `plan_next` knows until when.
            } else if self.shared().may_begin().is_err() {
                again.within(TICK);
            } else if self.runs_working(&list, now) >= limits::AT_ONCE as usize {
                waits.insert(schedule.id.clone(), ScheduleWait::Others);
            } else {
                match self
                    .schedule_agent(&schedule.draft.agent, &mut looked)
                    .await
                {
                    Agent::Here => match self.start_run(schedule, Some(slot)).await? {
                        Start::Waits(wait) => {
                            waits.extend(wait.map(|wait| (schedule.id.clone(), wait)));
                        }
                        Start::Sent(_) | Start::Refused(_) => {}
                    },
                    Agent::Soon => again.within(SOON),
                    Agent::Gone(text) => {
                        self.switch_off(schedule, ScheduleStopReason::Agent, text)
                            .await?;
                    }
                }
            }
        }
        *lock(&schedules.waits) = waits;
        Ok(again.0)
    }

    /// When the next time of any schedule comes, and which chats to watch until then.
    fn plan_next(&self, list: &[Stored], now: Millis, zone: &dyn Zone, again: &mut Again) {
        let mut watched = HashSet::new();
        for schedule in list {
            let run = schedule.run.as_ref();
            // An ended one too: its message can be sent on by hand, and then it goes on.
            watched.extend(run.and_then(|run| run.chat_id.clone()));
            watched.extend(schedule.chat_id.clone());
            if run.is_some_and(|run| !run.over()) {
                again.within(TICK);
            }
            if !schedule.enabled {
                continue;
            }
            again.within(TICK);
            if let Some(at) = schedule.rests_until {
                again.at(at, now);
            } else if let Some(slot) = when::next(&schedule.draft.when, schedule.counted, now, zone)
            {
                again.at(slot.at, now);
            }
        }
        *lock(&self.shared().schedules.watched) = watched;
    }

    async fn skip(
        &self,
        schedule: &Stored,
        slot: Slot,
        why: ScheduleSkipReason,
    ) -> Result<(), SessionError> {
        self.schedule_store(Command::Skip {
            id: schedule.id.clone(),
            skip: ScheduleSkip { at: slot.at, why },
            counted: Counted {
                from: slot.at,
                day: slot.day,
            },
        })
        .await
        .map(|_| ())
    }

    async fn switch_off(
        &self,
        schedule: &Stored,
        why: ScheduleStopReason,
        text: String,
    ) -> Result<(), SessionError> {
        tracing::info!(schedule = %schedule.id, ?why, "a schedule was switched off");
        self.schedule_store(Command::Stop {
            id: schedule.id.clone(),
            why,
            text,
            now: self.shared().schedules.clock().now(),
        })
        .await
        .map(|_| ())
    }

    /// Whether an agent can work now. That it is gone is only believed after a fresh look, one for
    /// all of a pass (`looked`).
    async fn schedule_agent(&self, agent_id: &str, looked: &mut bool) -> Agent {
        let found = self.agent_found(agent_id, false).await;
        if *looked || !matches!(found, Agent::Gone(_)) {
            return found;
        }
        *looked = true;
        self.agent_found(agent_id, true).await
    }

    async fn agent_found(&self, agent_id: &str, refresh: bool) -> Agent {
        let agent = ghost_agents::agent_of(agent_id);
        let entry = self
            .agents(refresh)
            .await
            .into_iter()
            .find(|entry| ghost_agents::agent_of(&entry.id) == agent);
        match entry {
            Some(entry)
                if matches!(
                    entry.update,
                    Some(AgentUpdateState::Queued { .. } | AgentUpdateState::Updating { .. })
                ) =>
            {
                Agent::Soon
            }
            Some(entry) => match entry.availability {
                Availability::Checking => Agent::Soon,
                // One that does not answer is started all the same: its chat says what is wrong.
                Availability::Ready { .. } | Availability::Broken { .. } => Agent::Here,
                Availability::Missing { .. } => Agent::Gone(self.agent_gone(agent_id)),
            },
            None => Agent::Gone(self.agent_gone(agent_id)),
        }
    }

    fn agent_gone(&self, agent_id: &str) -> String {
        format!(
            "{} is not on this computer any more.",
            self.agent_name(agent_id)
        )
    }

    /// Runs that take one of the places there are for all schedules together: those that work, not
    /// those that wait for the person.
    fn runs_working(&self, list: &[Stored], now: Millis) -> usize {
        list.iter()
            .filter_map(|schedule| schedule.run.as_ref())
            .filter(|run| self.run_works(run, now))
            .count()
    }

    fn run_works(&self, run: &Run, now: Millis) -> bool {
        match run.state {
            RunState::Ended(_) => false,
            RunState::Starting => true,
            RunState::Open => match run.queued {
                Some(Queued::Goes) => true,
                Some(Queued::Held | Queued::Behind) => false,
                None => {
                    let state = run
                        .chat_id
                        .as_deref()
                        .and_then(|chat| self.shared().state(chat));
                    match state {
                        Some(state) if state.needs_attention => false,
                        Some(state) => chat_works(state.status) || now - run.started_at < UNDECIDED,
                        None => false,
                    }
                }
            },
        }
    }

    /// Records what became of a schedule's newest run since the last look. Answers whether to look
    /// again soon, because its chat and the database do not agree yet.
    async fn settle(&self, schedule: &Stored, back: bool) -> Result<bool, SessionError> {
        let Some(run) = &schedule.run else {
            return Ok(false);
        };
        let chat = run.chat_id.as_deref();
        let status = chat
            .and_then(|chat| self.shared().state(chat))
            .map_or(SessionStatus::Stopped, |state| state.status);
        let stuck = matches!(status, SessionStatus::Failed | SessionStatus::AuthRequired);
        if run.over() {
            // Its message was sent on, by the person or after a usage limit: it goes on.
            if run.turn == Some(Turn::Running) && !run.chat_left {
                self.schedule_store(Command::Reopen {
                    run_id: run.id.clone(),
                })
                .await?;
            }
            return Ok(false);
        }
        // Its chat took the message, and Ghost ended before that was on record.
        if run.state == RunState::Starting
            && let Some(prompt_id) = &run.prompt_id
        {
            let zone = self.shared().schedules.clock();
            self.schedule_store(Command::Taken {
                run_id: run.id.clone(),
                prompt_id: prompt_id.clone(),
                set: None,
                counted: (!run.by_hand).then(|| Counted {
                    from: run.due_at,
                    day: Some(when::day_of(&*zone, run.due_at)),
                }),
            })
            .await?;
        }
        let ending = match (run.turn, run.queued) {
            (Some(Turn::Running), _) => {
                let Some(chat) = chat.filter(|_| !chat_works(status)) else {
                    return Ok(false);
                };
                // Its end is not saved yet, or its chat ended without saying so: asked for
                // anything, such a chat puts itself in order.
                let _ = self.lists(chat).await;
                return Ok(true);
            }
            // The next turn goes on where a usage limit ended this one.
            (Some(Turn::Ended(Ending::Failed)), Some(Queued::Goes)) if !stuck && !back => {
                return Ok(false);
            }
            (Some(Turn::Ended(ending)), _) => ending,
            (None, Some(_)) if run.chat_left => Ending::Stopped,
            // Ghost ended before the message could go. It is held now, like every message then.
            (None, Some(_)) if back => {
                self.take_back(schedule, run).await;
                if !run.by_hand {
                    self.undo(run, true).await?;
                    return Ok(false);
                }
                Ending::Stopped
            }
            (None, Some(Queued::Goes | Queued::Held)) if stuck => Ending::Failed,
            (None, Some(Queued::Held)) if status == SessionStatus::Stopped => Ending::Stopped,
            (None, Some(_)) => return Ok(false),
            // Only what Ghost's own end left: one that is being made ready is not looked at.
            (None, None) if run.state == RunState::Starting => {
                self.put_away(schedule, run).await;
                self.end_run(
                    run,
                    Ending::Failed,
                    Some("Ghost closed before it could start.".into()),
                )
                .await?;
                return Ok(false);
            }
            (None, None) => {
                let since = self.shared().schedules.clock().now() - run.started_at;
                if !run.chat_left && (0..UNDECIDED).contains(&since) {
                    return Ok(true);
                }
                Ending::Stopped
            }
        };
        let error = match (ending, chat) {
            (Ending::Failed, Some(chat)) => Some(self.last_error(chat, run.started_at).await),
            (Ending::Stopped, _) if back => Some("Ghost closed before it was done.".into()),
            _ => None,
        };
        self.end_run(run, ending, error).await?;
        Ok(false)
    }

    async fn end_run(
        &self,
        run: &Run,
        ending: Ending,
        error: Option<String>,
    ) -> Result<(), SessionError> {
        tracing::info!(run = %run.id, ?ending, "a schedule's run ended");
        self.schedule_store(Command::End {
            run_id: run.id.clone(),
            ending,
            error,
            counted: None,
            now: self.shared().schedules.clock().now(),
        })
        .await
        .map(|_| ())
    }

    async fn undo(&self, run: &Run, due_again: bool) -> Result<(), SessionError> {
        self.schedule_store(Command::Undo {
            run_id: run.id.clone(),
            due_again,
        })
        .await
        .map(|_| ())
    }

    /// Takes a run's message back while it still waits. Answers whether it did: once the agent has
    /// it, the chat goes on as any other.
    async fn take_back(&self, schedule: &Stored, run: &Run) -> bool {
        let (Some(chat), Some(prompt)) = (&run.chat_id, &run.prompt_id) else {
            return false;
        };
        let taken = self.cancel_queued(chat, prompt).await.is_ok();
        if taken {
            self.put_away(schedule, run).await;
        }
        taken
    }

    /// Puts a chat away that was made for a run in which nothing was said.
    async fn put_away(&self, schedule: &Stored, run: &Run) {
        if schedule.draft.chat == ScheduleChat::New
            && run.turn.is_none()
            && let Some(chat) = &run.chat_id
        {
            self.drop_chat(chat).await;
        }
    }

    async fn drop_chat(&self, chat_id: &str) {
        let _ = self.stop(chat_id).await;
        if let Err(error) = self.chat_archive(chat_id, true).await {
            tracing::warn!(chat_id, %error, "an empty chat of a schedule stays");
        }
    }

    /// What the chat last said went wrong, since a run began there.
    async fn last_error(&self, chat_id: &str, since: Millis) -> String {
        let page = self.history(chat_id, u32::MAX, None).await;
        page.ok()
            .and_then(|page| {
                page.items
                    .into_iter()
                    .rev()
                    .take_while(|item| item.at >= since)
                    .find_map(|item| match item.event {
                        GhostEvent::Error { message, .. } => Some(message),
                        _ => None,
                    })
            })
            .map(|message| one_line(&message))
            .filter(|message| !message.is_empty())
            .unwrap_or_else(|| "It ended with an error. Its chat says more.".into())
    }
}

fn chat_works(status: SessionStatus) -> bool {
    matches!(
        status,
        SessionStatus::Starting | SessionStatus::Running | SessionStatus::Cancelling
    )
}

/// Somebody else's words as one line a row can hold.
fn one_line(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(ERROR_CHARS) {
        Some((end, _)) => format!("{}...", line[..end].trim_end()),
        None => line,
    }
}
