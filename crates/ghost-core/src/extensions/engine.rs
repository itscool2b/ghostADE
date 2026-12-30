//! Starts what an extension adds and holds all of them to their places: at most four programs at
//! once, two of one extension that nobody pressed for, ten such starts a minute. And ends them, each
//! with everything it started, the moment its extension is switched off, removed or replaced, the
//! experiment is turned off, another profile opens, or Ghost quits.
//!
//! No extension is started by what it did itself, nor by what another did because of it: two that
//! answer each other would never end. Who had a part in what goes on in a chat is known by the link
//! a message came through ([`Extensions::turn_began`]).

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use ghost_process::{ProcessControl, ResolvedEnv};
use ghost_protocol::extensions::{
    ExtensionAnswer, ExtensionCommand, ExtensionEvent, ExtensionGiven, ExtensionOutcome,
    ExtensionOutput, ExtensionPlace, ExtensionRun, ExtensionTrigger,
};
use ghost_protocol::{Millis, SessionStatus, StopReason};
use tokio::sync::{Semaphore, watch};

use super::chats::{Chain, SETTLE};
use super::{
    A_MINUTE, AT_ONCE, ExtensionLink, Extensions, Inner, blocking, manifest, odd, package, run,
};
use crate::chatstore::extensions::{Card, Command, Kept, Reply};
use crate::time::now_millis;

/// The most programs of one extension that nobody pressed for, and how many more of its starts may
/// wait for a place.
const OF_ONE: usize = 2;
const WAITING: usize = 10;

const MINUTE: Duration = Duration::from_secs(60);

/// How often the schedules are looked at, and how long after the switch went on nothing starts by
/// itself.
const TICK: Duration = Duration::from_secs(30);
const CALM: Duration = Duration::from_secs(60);

/// How long an extension that had a part in a start is remembered: a message may wait in a chat's
/// queue long after the program that sent it ended.
const REMEMBERED: Duration = Duration::from_secs(60 * 60);

/// How much of a program's text a card holds, and the log, in characters.
const CARD: usize = 8_000;
const LOGGED: usize = 4_000;

/// What there is of one extension that is on and started something.
pub(super) struct Life {
    /// Set once: what waits for a place gets none any more.
    stop: watch::Sender<bool>,
    queue: Arc<Queue>,
    /// When it started by itself in the last minute.
    starts: VecDeque<Instant>,
    running: HashMap<String, Running>,
    /// The other extensions that had a part in its starts, and when that last was.
    with: HashMap<String, Instant>,
}

/// The starts of one extension that nobody pressed for.
struct Queue {
    places: Arc<Semaphore>,
    waiting: AtomicUsize,
    /// One of its schedule waits or runs.
    scheduled: AtomicBool,
}

struct Running {
    stop: watch::Sender<bool>,
    control: Option<ProcessControl>,
}

impl Default for Life {
    fn default() -> Life {
        Life {
            stop: watch::Sender::new(false),
            queue: Arc::new(Queue {
                places: Arc::new(Semaphore::new(OF_ONE)),
                waiting: AtomicUsize::new(0),
                scheduled: AtomicBool::new(false),
            }),
            starts: VecDeque::new(),
            running: HashMap::new(),
            with: HashMap::new(),
        }
    }
}

impl Life {
    pub(super) fn runs(&self) -> bool {
        !self.running.is_empty()
    }

    /// Whether one of its schedule waits or runs.
    pub(super) fn scheduled(&self) -> bool {
        self.queue.scheduled.load(Ordering::Acquire)
    }

    /// Ends every program of it, before this returns: whoever quits does not wait for a task.
    pub(super) fn end(self) {
        self.stop.send_replace(true);
        for running in self.running.into_values() {
            running.stop.send_replace(true);
            if let Some(control) = running.control {
                control.kill_tree();
            }
        }
    }
}

/// What is started, and why.
#[derive(Clone)]
enum What {
    Pressed(ExtensionCommand),
    Happened(ExtensionEvent),
}

impl What {
    fn run(&self) -> &[String] {
        match self {
            What::Pressed(command) => &command.run,
            What::Happened(event) => &event.run,
        }
    }

    fn seconds(&self) -> u32 {
        match self {
            What::Pressed(command) => command.seconds,
            What::Happened(event) => event.seconds,
        }
    }

    fn output(&self) -> ExtensionOutput {
        match self {
            What::Pressed(command) => command.output,
            What::Happened(event) => event.output,
        }
    }

    /// Its line in the log, as long as nothing is known of how it went.
    fn line(&self, chat_id: Option<&str>) -> ExtensionRun {
        ExtensionRun {
            id: crate::ids::new_id(),
            command: match self {
                What::Pressed(command) => Some(command.title.clone()),
                What::Happened(_) => None,
            },
            event: match self {
                What::Pressed(_) => None,
                What::Happened(event) => Some(event.on),
            },
            chat_id: chat_id.map(str::to_owned),
            started_at: now_millis(),
            took: None,
            outcome: ExtensionOutcome::Running,
            exit_code: None,
            output: String::new(),
            errors: String::new(),
        }
    }
}

impl Extensions {
    /// The person pressed one of its commands, in the menu of `chat_id` or in the palette. Answers
    /// when its program is done.
    pub async fn press(
        &self,
        id: &str,
        command: &str,
        chat_id: Option<String>,
    ) -> Result<ExtensionAnswer, String> {
        self.0.open()?;
        let kept = self.0.known(id).await?;
        if !kept.on {
            return Err(format!("{} is switched off.", kept.file.name));
        }
        let command = kept
            .file
            .commands
            .iter()
            .find(|known| known.id == command)
            .cloned()
            .ok_or("This extension does not have this command any more.")?;
        // A command that does not say it runs for a chat is told of none.
        let chat_id = match command.places.contains(&ExtensionPlace::Chat) {
            true => Some(chat_id.ok_or("Open the chat it should run for first.")?),
            false => None,
        };
        if let Some(chat_id) = &chat_id {
            let about = match self.0.store(Command::About(chat_id.clone())).await? {
                Reply::About(about) => about.ok_or("This chat is no longer here.")?,
                _ => return Err(odd()),
            };
            if !sees(&kept.given, &about.project_id) {
                return Err(format!(
                    "{} may not see this project. Its page in Settings says which ones it may.",
                    kept.file.name
                ));
            }
        }
        let place = Arc::clone(&self.0.places)
            .try_acquire_owned()
            .map_err(|_| {
                format!("{AT_ONCE} programs of extensions run already. Try again when one is done.")
            })?;
        let inner = Arc::clone(&self.0);
        let what = What::Pressed(command.clone());
        // On its own, so that a window that closes does not end it.
        let ended = self
            .0
            .parts
            .rt
            .spawn(async move {
                let ended = inner.go(kept, what, chat_id, Chain::new()).await;
                drop(place);
                ended
            })
            .await
            .map_err(|_| odd())?;
        Ok(answer(ended, &command))
    }

    /// Ends what runs of an extension now. It stays on.
    pub fn stop(&self, id: &str) {
        if let Some(life) = self.0.lock().lives.get(id) {
            for running in life.running.values() {
                running.stop.send_replace(true);
            }
        }
    }

    /// Whether `extension` may use its link now: it is on, the person gave it something, and one of
    /// its programs runs.
    pub fn may_call(&self, extension: &str) -> bool {
        if self.0.open().is_err() {
            return false;
        }
        let state = self.0.lock();
        state.lives.get(extension).is_some_and(Life::runs)
            && state
                .list
                .iter()
                .any(|kept| kept.on && kept.file.id == extension && !kept.given.rights.none())
    }

    /// The programs that run, with whose they are. Whatever one of them started is in its tree, so
    /// the door knows an extension by the process that calls.
    pub fn programs(&self) -> Vec<(String, ProcessControl)> {
        let state = self.0.lock();
        let of = |(id, life): (&String, &Life)| {
            let id = id.clone();
            let running = life.running.values();
            let controls: Vec<ProcessControl> = running
                .filter_map(|running| running.control.clone())
                .collect();
            controls
                .into_iter()
                .map(move |control| (id.clone(), control))
        };
        state.lives.iter().flat_map(of).collect()
    }

    // ---------- What happens in the chats ----------

    /// How a chat stands now, as the list of chats is told.
    pub(crate) fn chat_stands(&self, chat_id: &str, status: SessionStatus, needs_attention: bool) {
        if !self.on() {
            return;
        }
        let change = self.0.lock().chats.stands(chat_id, status, needs_attention);
        let Some(change) = change else {
            return;
        };
        let (inner, chat_id) = (Arc::clone(&self.0), chat_id.to_owned());
        self.0.parts.rt.spawn(async move {
            tokio::time::sleep(SETTLE).await;
            let told = {
                let mut state = inner.lock();
                let trigger = state.chats.settled(&chat_id, change);
                trigger.map(|trigger| (trigger, state.chats.chain(&chat_id)))
            };
            if let Some((trigger, chain)) = told {
                inner.happened(trigger, &chat_id, &chain).await;
            }
        });
    }

    /// A turn began in a chat, on a message that came through the link `sender`, or through none.
    /// `more`: Ghost itself carries on what the last turn began.
    pub(crate) fn turn_began(&self, chat_id: &str, sender: Option<&str>, more: bool) {
        if !self.on() {
            return;
        }
        let by = sender.and_then(|link| self.0.parts.links.whose(link));
        let mut state = self.0.lock();
        let chain = by.map(|id| {
            let mut chain = Chain::new();
            if let Some(life) = state.lives.get(&id) {
                let lately = |at: &Instant| at.elapsed() < REMEMBERED;
                let with = life.with.iter().filter(|(_, at)| lately(at));
                chain.extend(with.map(|(other, _)| other.clone()));
            }
            chain.insert(id);
            chain
        });
        state.chats.began(chat_id, chain, more);
    }

    pub(crate) fn turn_ended(&self, chat_id: &str, reason: StopReason) {
        if self.on() {
            self.0.lock().chats.ended(chat_id, reason);
        }
    }

    /// The checks of a chat's work did not pass.
    pub(crate) fn checks_failed(&self, chat_id: &str) {
        if !self.on() {
            return;
        }
        let (inner, chat_id) = (Arc::clone(&self.0), chat_id.to_owned());
        self.0.parts.rt.spawn(async move {
            let chain = inner.lock().chats.chain(&chat_id);
            let trigger = ExtensionTrigger::ChecksFailed;
            inner.happened(trigger, &chat_id, &chain).await;
        });
    }

    /// Starts what is due, for as long as the switch stays as it is.
    pub(super) async fn schedules(self, turn: u64) {
        // Not a reason for the service to live on.
        let inner = Arc::downgrade(&self.0);
        drop(self);
        tokio::time::sleep(CALM).await;
        while let Some(inner) = inner.upgrade() {
            if inner.turn.load(Ordering::Acquire) != turn || inner.closed.load(Ordering::Acquire) {
                return;
            }
            inner.due(now_millis());
            drop(inner);
            tokio::time::sleep(TICK).await;
        }
    }
}

impl Inner {
    /// Ends everything of every extension, and forgets what was read.
    pub(super) fn end_all(&self) {
        let state = std::mem::take(&mut *self.lock());
        state.lives.into_values().for_each(Life::end);
    }

    /// From here on nothing of it starts, and what runs of it ends.
    pub(super) fn halt(&self, id: &str, stopped: Option<String>) {
        let life = {
            let mut state = self.lock();
            if let Some(kept) = state.list.iter_mut().find(|kept| kept.file.id == id) {
                kept.on = false;
                kept.stopped = stopped;
            }
            state.lives.remove(id)
        };
        if let Some(life) = life {
            life.end();
        }
    }

    /// Switches one off by Ghost itself, with the reason the person reads on its page.
    async fn switch_off(&self, id: &str, why: String) {
        self.halt(id, Some(why.clone()));
        let written = self
            .store(Command::Switch {
                id: id.to_owned(),
                on: false,
                stopped: Some(why),
            })
            .await;
        if let Err(error) = written {
            tracing::warn!(%error, "an extension's switch could not be written down");
        }
        self.tell(None);
    }

    /// Something happened in a chat: starts what waits for it.
    pub(super) async fn happened(
        self: &Arc<Self>,
        trigger: ExtensionTrigger,
        chat_id: &str,
        chain: &Chain,
    ) {
        let waits: Vec<(Kept, ExtensionEvent)> = {
            let state = self.lock();
            let on = state.list.iter().filter(|kept| kept.on);
            on.filter_map(|kept| {
                let event = kept.file.events.iter().find(|event| event.on == trigger)?;
                Some((kept.clone(), event.clone()))
            })
            .collect()
        };
        if waits.is_empty() {
            return;
        }
        // A chat that works for another chat is not one the person waits for.
        let about = match self.store(Command::About(chat_id.to_owned())).await {
            Ok(Reply::About(Some(about))) if !about.aside => about,
            _ => return,
        };
        for (kept, event) in waits {
            if !chain.contains(&kept.file.id) && sees(&kept.given, &about.project_id) {
                self.by_itself(kept, event, Some(chat_id.to_owned()), chain.clone());
            }
        }
    }

    /// Starts the schedules that are due at `now`.
    pub(super) fn due(self: &Arc<Self>, now: Millis) {
        let due: Vec<(Kept, ExtensionEvent)> = {
            let mut state = self.lock();
            let super::State { list, lives, .. } = &mut *state;
            list.iter_mut()
                .filter(|kept| kept.on)
                .filter_map(|kept| {
                    let mut events = kept.file.events.iter();
                    let event = events.find(|event| event.on == ExtensionTrigger::Schedule)?;
                    let busy = lives.get(&kept.file.id).is_some_and(Life::scheduled);
                    let last = kept.scheduled_at.unwrap_or(kept.updated_at);
                    if busy || !is_due(now, last, event.every_minutes?) {
                        return None;
                    }
                    let event = event.clone();
                    kept.scheduled_at = Some(now);
                    Some((kept.clone(), event))
                })
                .collect()
        };
        for (kept, event) in due {
            self.by_itself(kept, event, None, Chain::new());
        }
    }

    /// Starts a program nobody pressed for once there is a place for it, and counts it.
    fn by_itself(
        self: &Arc<Self>,
        kept: Kept,
        event: ExtensionEvent,
        chat_id: Option<String>,
        chain: Chain,
    ) {
        if self.open().is_err() {
            return;
        }
        let id = kept.file.id.clone();
        let scheduled = event.on == ExtensionTrigger::Schedule;
        let inner = Arc::clone(self);
        let (queue, mut stop) = {
            let mut state = self.lock();
            // Looked at again with the lock held: it may just have been switched off.
            if !state.list.iter().any(|now| now.on && now.file.id == id) {
                return;
            }
            let life = state.lives.entry(id.clone()).or_default();
            life.starts.retain(|at| at.elapsed() < MINUTE);
            if life.starts.len() >= A_MINUTE {
                drop(state);
                let why = format!(
                    "{} started more than {A_MINUTE} times in a minute, so Ghost switched it off.",
                    kept.file.name
                );
                self.parts
                    .rt
                    .spawn(async move { inner.switch_off(&id, why).await });
                return;
            }
            life.starts.push_back(Instant::now());
            (Arc::clone(&life.queue), life.stop.subscribe())
        };
        let what = What::Happened(event);
        if queue.waiting.fetch_add(1, Ordering::AcqRel) >= WAITING {
            queue.waiting.fetch_sub(1, Ordering::AcqRel);
            let why = format!(
                "{WAITING} of its starts were waiting for their turn already, so this one was left out."
            );
            self.parts
                .rt
                .spawn(async move { inner.left_out(&id, &what, chat_id.as_deref(), why).await });
            return;
        }
        if scheduled {
            queue.scheduled.store(true, Ordering::Release);
        }
        self.parts.rt.spawn(async move {
            // Its own place first, so that one extension that waits never holds one of the others'.
            let places = async {
                let own = Arc::clone(&queue.places).acquire_owned().await;
                let all = Arc::clone(&inner.places).acquire_owned().await;
                (own, all)
            };
            let placed = tokio::select! {
                biased;
                _ = stop.wait_for(|stop| *stop) => None,
                places = places => Some(places),
            };
            queue.waiting.fetch_sub(1, Ordering::AcqRel);
            if let Some(_places) = placed {
                inner.go(kept, what, chat_id, chain).await;
            }
            if scheduled {
                queue.scheduled.store(false, Ordering::Release);
            }
        });
    }

    /// Notes a start that did not come to be.
    async fn left_out(&self, id: &str, what: &What, chat_id: Option<&str>, why: String) {
        let _ = self
            .store(Command::Begin {
                extension_id: id.to_owned(),
                run: Box::new(ExtensionRun {
                    outcome: ExtensionOutcome::NotStarted,
                    took: Some(0),
                    errors: why,
                    ..what.line(chat_id)
                }),
            })
            .await;
        self.tell(None);
    }

    /// Runs one program, from the last look at whether it may to its last line in the log.
    async fn go(
        self: &Arc<Self>,
        kept: Kept,
        what: What,
        chat_id: Option<String>,
        chain: Chain,
    ) -> run::Ended {
        let id = kept.file.id.clone();
        let mut line = what.line(chat_id.as_deref());
        if let Err(why) = self.open() {
            return not_started(&why);
        }
        let mut stop = {
            let mut state = self.lock();
            let as_decided = state
                .list
                .iter()
                .any(|now| now.on && now.file.id == id && now.digest == kept.digest);
            if !as_decided {
                return not_started("It was switched off or changed before it could start.");
            }
            // From here on it counts as running: its link answers, and everybody can end it.
            let life = state.lives.entry(id.clone()).or_default();
            let others = chain.into_iter().filter(|other| *other != id);
            life.with
                .extend(others.map(|other| (other, Instant::now())));
            let running = Running {
                stop: watch::Sender::new(false),
                control: None,
            };
            let stop = running.stop.subscribe();
            life.running.insert(line.id.clone(), running);
            stop
        };
        self.edit(&id, |kept| kept.last_used_at = Some(line.started_at));
        let begun = self
            .store(Command::Begin {
                extension_id: id.clone(),
                run: Box::new(line.clone()),
            })
            .await;
        self.tell(None);
        let ended = match begun {
            Ok(Reply::Done(true)) => {
                self.whole(&kept, &what, chat_id.as_deref(), &line.id, &mut stop)
                    .await
            }
            // What runs is in its log, or it does not run.
            _ => not_started("Its log could not be written, so it was not started."),
        };
        if let Some(life) = self.lock().lives.get_mut(&id) {
            life.running.remove(&line.id);
            for at in life.with.values_mut() {
                *at = Instant::now();
            }
        }

        line.took = Some(u32::try_from(ended.took.as_millis()).unwrap_or(u32::MAX));
        line.outcome = ended.outcome;
        line.exit_code = ended.exit_code;
        line.output = self.kept_text(&ended.output, Part::Beginning);
        line.errors = self.kept_text(&ended.errors, Part::End);
        let _ = self.store(Command::End(Box::new(line))).await;
        if let Some(chat_id) = chat_id
            && ended.outcome == ExtensionOutcome::Done
            && what.output() == ExtensionOutput::Card
        {
            self.card(&id, &chat_id, &ended).await;
        }
        self.tell(None);
        ended
    }

    /// From its files to its end.
    async fn whole(
        &self,
        kept: &Kept,
        what: &What,
        chat_id: Option<&str>,
        line: &str,
        stop: &mut watch::Receiver<bool>,
    ) -> run::Ended {
        let (env, start) = match self.prepare(kept, what, chat_id).await {
            Ok(ready) => ready,
            Err(why) => return not_started(&why),
        };
        let stopped = async {
            // Also when its extension was ended as a whole, which drops the other side.
            let _ = stop.wait_for(|stop| *stop).await;
        };
        tokio::pin!(stopped);
        let program = tokio::select! {
            biased;
            () = &mut stopped => return run::Ended {
                outcome: ExtensionOutcome::Stopped,
                ..not_started("")
            },
            program = run::start(&self.spawner, &env, start) => match program {
                Ok(program) => program,
                Err(why) => return not_started(&why),
            },
        };
        if let Some(life) = self.lock().lives.get_mut(&kept.file.id)
            && let Some(running) = life.running.get_mut(line)
        {
            running.control = Some(program.control.clone());
        }
        program.finish(stopped).await
    }

    /// Everything a start needs, or why it cannot be.
    async fn prepare(
        &self,
        kept: &Kept,
        what: &What,
        chat_id: Option<&str>,
    ) -> Result<(Arc<ResolvedEnv>, run::Start), String> {
        let id = &kept.file.id;
        if let Err(why) = self.unchanged(kept).await {
            // Something wrote into its folder. It stays off until the person looked at it again.
            self.switch_off(id, why.clone()).await;
            return Err(why);
        }
        // What it was given may have changed since the start was decided.
        let given = self
            .find(id)
            .ok_or("It was removed before it could start.")?
            .given;
        let link = match given.rights.none() {
            true => ExtensionLink::default(),
            false => {
                let links = &self.parts.links;
                links.open(id, &kept.file.name, &given).await?
            }
        };
        let data = self.data(id).await?;
        let mut set: Vec<(OsString, OsString)> = vec![
            ("GHOST_EXTENSION".into(), id.into()),
            ("GHOST_EXTENSION_DATA".into(), data.into_os_string()),
            // What it prints is read as UTF-8, and its folder stays as it was kept.
            ("PYTHONUTF8".into(), "1".into()),
            ("PYTHONDONTWRITEBYTECODE".into(), "1".into()),
            ("NO_COLOR".into(), "1".into()),
        ];
        set.push(match what {
            What::Pressed(command) => ("GHOST_EXTENSION_COMMAND".into(), (&command.id).into()),
            What::Happened(event) => ("GHOST_EXTENSION_EVENT".into(), event.on.word().into()),
        });
        if let Some(chat_id) = chat_id {
            set.push(("GHOST_EXTENSION_CHAT".into(), chat_id.into()));
        }
        set.extend(link.set);
        Ok((
            self.parts.env.get().await,
            run::Start {
                label: format!("Extension {}", kept.file.name),
                dir: self.version(id, &kept.digest),
                run: what.run().to_vec(),
                seconds: what.seconds(),
                set,
                first: link.command.into_iter().collect(),
            },
        ))
    }

    /// Puts what it printed under the chat, or takes its last card away when it has nothing to say.
    pub(super) async fn card(&self, id: &str, chat_id: &str, ended: &run::Ended) {
        let shown: String = ended
            .output
            .chars()
            .filter(|c| !manifest::hidden(*c))
            .collect();
        let text = self.parts.redactor.redact_text(shown.trim_end());
        let text = text.trim_start_matches('\n');
        let command = match text.trim().is_empty() {
            true => Command::DropCard {
                chat_id: chat_id.to_owned(),
                extension_id: id.to_owned(),
            },
            false => Command::PutCard(Box::new(Card {
                chat_id: chat_id.to_owned(),
                extension_id: id.to_owned(),
                markdown: text.chars().take(CARD).collect(),
                cut: ended.cut || text.chars().count() > CARD,
                at: now_millis(),
            })),
        };
        if let Ok(Reply::Done(true)) = self.store(command).await {
            self.tell(Some(chat_id));
        }
    }

    /// A program's text as the log keeps it, without the secrets Ghost knows.
    fn kept_text(&self, text: &str, part: Part) -> String {
        let text = self.parts.redactor.redact_text(text.trim_end());
        match part {
            Part::Beginning => text.chars().take(LOGGED).collect(),
            Part::End => {
                let more = text.chars().count().saturating_sub(LOGGED);
                text.chars().skip(more).collect()
            }
        }
    }

    /// Deletes the versions of `id` that are not the one that is installed.
    pub(super) async fn sweep(&self, id: &str) {
        let Some(kept) = self.find(id) else {
            return;
        };
        let (home, now) = (self.dir.join(id), self.version(id, &kept.digest));
        let _ = blocking(move || {
            for entry in std::fs::read_dir(home).into_iter().flatten().flatten() {
                if entry.path() != now && entry.file_name() != super::DATA {
                    let _ = package::away(&entry.path());
                }
            }
            Ok(())
        })
        .await;
    }
}

/// Which part of a long text is kept: a program says first what it found, and last what went wrong.
#[derive(Clone, Copy)]
enum Part {
    Beginning,
    End,
}

/// What a press comes to for the person who pressed.
fn answer(ended: run::Ended, command: &ExtensionCommand) -> ExtensionAnswer {
    let done = ended.outcome == ExtensionOutcome::Done;
    let said = !ended.output.trim().is_empty();
    let message = match ended.outcome {
        ExtensionOutcome::Done => match command.output {
            ExtensionOutput::Clipboard if !said => Some("It had nothing to copy.".to_owned()),
            ExtensionOutput::Card if !said => Some("It had nothing to show.".to_owned()),
            _ => None,
        },
        ExtensionOutcome::TimedOut => Some(format!(
            "It took longer than {} seconds, so Ghost stopped it.",
            command.seconds
        )),
        ExtensionOutcome::Stopped => Some("It was stopped.".to_owned()),
        ExtensionOutcome::NotStarted => Some(ended.errors.clone()),
        ExtensionOutcome::Failed | ExtensionOutcome::Running => {
            let last = last_words(&ended.errors);
            Some(match last.is_empty() {
                true => "It ended with an error and said nothing.".to_owned(),
                false => format!("It ended with an error: {last}"),
            })
        }
    };
    ExtensionAnswer {
        outcome: ended.outcome,
        card: done && said && command.output == ExtensionOutput::Card,
        copy: (done && said && command.output == ExtensionOutput::Clipboard)
            .then_some(ended.output),
        message,
    }
}

/// The last line a program wrote before it failed, as the text of a stranger: short, and nothing in
/// it that hides.
fn last_words(errors: &str) -> String {
    let mut lines = errors.lines().rev().map(str::trim);
    let line = lines.find(|line| !line.is_empty()).unwrap_or_default();
    line.chars()
        .filter(|c| !c.is_control() && !manifest::hidden(*c))
        .take(200)
        .collect()
}

fn not_started(why: &str) -> run::Ended {
    run::Ended {
        outcome: ExtensionOutcome::NotStarted,
        exit_code: None,
        output: String::new(),
        cut: false,
        errors: why.to_owned(),
        took: Duration::ZERO,
    }
}

/// Whether an extension may know of what happens in a project.
fn sees(given: &ExtensionGiven, project_id: &str) -> bool {
    given
        .projects
        .as_ref()
        .is_none_or(|projects| projects.iter().any(|id| id == project_id))
}

/// Whether a schedule of `every` minutes that last began at `last` has to begin at `now`. A clock
/// that was set back makes it due, rather than silent for as long as the clock was ahead.
fn is_due(now: Millis, last: Millis, every: u32) -> bool {
    let since = now.saturating_sub(last);
    since < 0 || since >= Millis::from(every) * 60_000
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_command(output: ExtensionOutput) -> ExtensionCommand {
        ExtensionCommand {
            id: "go".into(),
            title: "Go".into(),
            places: vec![ExtensionPlace::Chat],
            run: vec!["node".into()],
            seconds: 7,
            output,
        }
    }

    fn ended(outcome: ExtensionOutcome, output: &str, errors: &str) -> run::Ended {
        run::Ended {
            outcome,
            output: output.into(),
            ..not_started(errors)
        }
    }

    #[test]
    fn a_press_comes_to_a_copy_a_card_or_a_sentence() {
        use ExtensionOutcome::{Done, Failed, NotStarted, Stopped, TimedOut};
        use ExtensionOutput::{Card, Clipboard, Log};
        let of = |outcome, output, text: &str, errors: &str| {
            let answer = answer(ended(outcome, text, errors), &a_command(output));
            (answer.copy, answer.card, answer.message)
        };
        let copied = Some("# Hi\n".to_owned());
        assert_eq!(of(Done, Clipboard, "# Hi\n", ""), (copied, false, None));
        assert_eq!(of(Done, Card, "# Hi\n", ""), (None, true, None));
        assert_eq!(of(Done, Log, "# Hi\n", ""), (None, false, None));
        for (outcome, output, text, errors, says) in [
            (Done, Clipboard, " \n", "", "nothing to copy"),
            (Done, Card, "", "", "nothing to show"),
            // Whatever it printed before it failed is not what was asked for.
            (
                Failed,
                Clipboard,
                "half",
                "one\n\u{1b}[31mno\u{202e} luck\n\n",
                "error: [31mno luck",
            ),
            (Failed, Card, "half", "", "said nothing"),
            (TimedOut, Clipboard, "half", "", "longer than 7 seconds"),
            (Stopped, Card, "half", "", "was stopped"),
            (
                NotStarted,
                Card,
                "",
                "Node is not here.",
                "Node is not here.",
            ),
        ] {
            let (copy, card, message) = of(outcome, output, text, errors);
            assert_eq!((copy, card), (None, false), "{outcome:?}");
            let message = message.expect("a sentence");
            assert!(message.contains(says), "{message}");
        }
    }

    #[test]
    fn a_schedule_is_due_once_its_time_is_over_whatever_the_clock_does() {
        let minute = 60_000;
        assert!(!is_due(5 * minute - 1, 0, 5));
        assert!(is_due(5 * minute, 0, 5));
        // Asleep for a day: once, not for every time that was missed.
        assert!(is_due(24 * 60 * minute, 0, 5));
        // Set back by an hour.
        assert!(is_due(0, 60 * minute, 5));
    }

    #[test]
    fn a_project_that_was_not_given_is_not_seen() {
        let given = |projects: Option<&[&str]>| ExtensionGiven {
            projects: projects.map(|ids| ids.iter().map(|id| (*id).to_owned()).collect()),
            ..Default::default()
        };
        assert!(sees(&given(None), "p1"));
        assert!(sees(&given(Some(&["p2", "p1"])), "p1"));
        assert!(!sees(&given(Some(&["p2"])), "p1"));
        assert!(!sees(&given(Some(&[])), "p1"));
    }
}
