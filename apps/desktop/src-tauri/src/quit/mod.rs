//! Closing Ghost: quitting, and restarting for an update. Both are one flow, [`leave`], with one
//! promise: it always ends, and while it waits it says for what.
//!
//! 1. The gate closes ([`QuitHost::close_gate`]): nothing new begins, and what runs goes on.
//! 2. What is being dictated goes into its draft, and every draft is saved.
//! 3. One question, only where the person has something to decide: a chat works or waits for them, a
//!    terminal of theirs is open, or an unsent message may be lost.
//! 4. What nobody may cut short is waited for: a commit, a worktree, an agent's own update, and then
//!    saving. The first moment passes in silence. After it the window says what Ghost waits for, and
//!    the dialog closes by itself once that is over.
//! 5. Until here the person can keep Ghost open, and it costs them nothing: the gate opens and
//!    everything goes on. From here there is no way back. The window hides and everything stops side
//!    by side, each part under a limit of its own.
//!
//! What an agent left running (a dev server) never holds Ghost open: it ends with it.
//!
//! The parts with decisions in them are written against small seams ([`QuitHost`], [`Asks`],
//! [`SignalHost`]), so their tests drive them without an app. [`AppQuitHost`] is the app's.

mod again;
mod host;
mod question;
mod signals;
#[cfg(test)]
mod tests;

use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use ghost_core::journal;
use ghost_core::session::{Finishing, Leaving, ShutdownSummary, Stops};
use ghost_protocol::session::{PauseReason, StorageState, StorageStatus};
use tokio::sync::watch;
use tokio::time::{Instant, sleep, timeout};

pub use again::{forget as forget_restart, mark as mark_restart, opens_its_window, restart};
pub use host::{AppQuitHost, Window, at_exit, end, exit_last_resort, on_exit_requested};
pub use signals::{AppSignals, SignalHost, on_signal};
#[cfg(unix)]
pub use signals::{SIGHUP, SIGINT, SIGTERM, SignalListener};

/// How long the window has to save what was typed and not sent, before the person is told that it
/// may be lost.
const DRAFTS_WITHIN: Duration = Duration::from_secs(3);
/// Waiting this long passes in silence. Most of what Ghost finishes is done by then.
pub const PATIENCE: Duration = Duration::from_millis(1500);
/// How long one look takes at whether everything is saved, and the pause before the next.
const SAVED_WITHIN: Duration = Duration::from_secs(1);
const SAVED_AGAIN: Duration = Duration::from_millis(250);
/// How long every chat has to stop; what is left of its agents is ended then.
pub const SESSIONS_DEADLINE: Duration = Duration::from_secs(8);
/// How long the store has to save what the chats wrote last, and to close.
pub const STORE_DEADLINE: Duration = Duration::from_secs(5);
/// How much longer than a step's own deadline the flow waits for one that does not keep it.
pub const STEP_MARGIN: Duration = Duration::from_secs(1);
/// How long everything beside the chats has to end. An emulator that saves its state takes longest.
pub const REST_DEADLINE: Duration = Duration::from_secs(24);

const KEEP: &str = "Keep Ghost open";

/// Where closing stands, shared by the run-event callback, the flow and the signals.
#[derive(Debug)]
pub struct Quit {
    phase: watch::Sender<Phase>,
    store_closed: AtomicBool,
    everything_stopped: AtomicBool,
    /// The person agreed to stop everything before anyone asked (the data cleanup's review). Until
    /// Ghost is kept open.
    confirmed: AtomicBool,
    /// Signals since Ghost last kept running: the second one exits at once.
    signals: AtomicU32,
    /// Ghost was opened once more when there was no way back: it opens again when it has closed.
    wanted_again: AtomicBool,
    /// A question stands, or what Ghost waits for.
    asks: AtomicBool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Running,
    /// Somebody asked for it. Everything still runs, and the person can keep Ghost open.
    Leaving(Leaving),
    /// Everything stops. There is no way back.
    Stopping,
    /// The app may exit.
    Done,
}

/// What to do with an exit request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitRequest {
    /// Everything is over: let the app exit.
    Allow,
    /// The first request: prevent it and begin to quit.
    StartQuit,
    /// Ghost closes already: prevent this one too. It exits when that is done.
    Wait,
}

impl Default for Quit {
    fn default() -> Quit {
        Quit {
            phase: watch::Sender::new(Phase::Running),
            store_closed: AtomicBool::default(),
            everything_stopped: AtomicBool::default(),
            confirmed: AtomicBool::default(),
            signals: AtomicU32::default(),
            wanted_again: AtomicBool::default(),
            asks: AtomicBool::default(),
        }
    }
}

/// While one lives, a question stands.
struct Standing<'a>(&'a Quit);

impl Drop for Standing<'_> {
    fn drop(&mut self) {
        self.0.asks.store(false, Ordering::Release);
    }
}

impl Quit {
    fn phase(&self) -> Phase {
        *self.phase.borrow()
    }

    /// Changes the phase with `change`, whole, and returns what that says.
    fn moved<T>(&self, change: impl FnOnce(&mut Phase) -> T) -> T {
        let mut said = None;
        self.phase.send_if_modified(|phase| {
            let before = *phase;
            said = Some(change(phase));
            *phase != before
        });
        // `send_if_modified` calls it exactly once.
        said.unwrap_or_else(|| unreachable!("the phase was not looked at"))
    }

    /// Decides on one `RunEvent::ExitRequested`, whatever its code or cause.
    pub fn on_exit_requested(&self) -> ExitRequest {
        self.moved(|phase| match *phase {
            Phase::Running => {
                *phase = Phase::Leaving(Leaving::Quit);
                ExitRequest::StartQuit
            }
            // An update waits, and the person would rather quit. What it waits for is waited for
            // all the same. The update is offered again at the next start.
            Phase::Leaving(Leaving::Restart) => {
                *phase = Phase::Leaving(Leaving::Quit);
                ExitRequest::Wait
            }
            Phase::Leaving(Leaving::Quit) | Phase::Stopping => ExitRequest::Wait,
            Phase::Done => ExitRequest::Allow,
        })
    }

    /// Ghost is about to restart. `false`: it closes already.
    pub fn begin_restart(&self) -> bool {
        self.moved(|phase| {
            let free = *phase == Phase::Running;
            if free {
                *phase = Phase::Leaving(Leaving::Restart);
            }
            free
        })
    }

    /// Whether Ghost closes for good: everything stops, or has stopped.
    pub fn is_quitting(&self) -> bool {
        matches!(self.phase(), Phase::Stopping | Phase::Done)
    }

    /// Whether somebody asked Ghost to close, be it that they can still keep it open.
    pub fn is_leaving(&self) -> bool {
        self.phase() != Phase::Running
    }

    /// Whether the app may exit.
    pub fn is_done(&self) -> bool {
        self.phase() == Phase::Done
    }

    /// Whether the flow closed the chat store (`RunEvent::Exit` then leaves it alone).
    pub fn store_closed(&self) -> bool {
        self.store_closed.load(Ordering::Acquire)
    }

    /// Whether the flow stopped everything, so nothing is left to do at the exit.
    pub fn everything_stopped(&self) -> bool {
        self.everything_stopped.load(Ordering::Acquire)
    }

    /// Counts a signal; returns how many arrived since Ghost last kept running, this one
    /// included.
    pub fn count_signal(&self) -> u32 {
        self.signals
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1)
    }

    /// The next quit stops agents and terminals without asking: the person agreed already, in a
    /// review that said so (Settings' "Delete all Ghost data", an uninstall). It answers a question
    /// that stands already too.
    pub fn confirm_ahead(&self) {
        self.confirmed.store(true, Ordering::Release);
        // Nothing moved, but whoever waits for the phase looks again.
        self.phase.send_modify(|_| {});
    }

    fn confirmed_ahead(&self) -> bool {
        self.confirmed.load(Ordering::Acquire)
    }

    /// Somebody opened Ghost once more. `true` while everything stops, so there is no window left to
    /// show them: it opens again as soon as it has closed.
    pub fn wants_again(&self) -> bool {
        let closing = self.phase() == Phase::Stopping;
        if closing {
            self.wanted_again.store(true, Ordering::Release);
        }
        closing
    }

    /// Whether the person has something to read or to answer before Ghost closes.
    fn asks(&self) -> bool {
        self.asks.load(Ordering::Acquire)
    }

    /// A question stands until the returned guard is dropped.
    fn asking(&self) -> Standing<'_> {
        self.asks.store(true, Ordering::Release);
        Standing(self)
    }

    /// Whether Ghost opens again once it has closed. Never after a quit agreed to ahead: what it
    /// would open is being deleted.
    fn opens_again(&self) -> bool {
        self.wanted_again.load(Ordering::Acquire) && !self.confirmed_ahead()
    }

    /// What Ghost is about to do. Quit, unless an update asked for it and nobody since for more.
    fn leaving(&self) -> Leaving {
        match self.phase() {
            Phase::Leaving(leaving) => leaving,
            _ => Leaving::Quit,
        }
    }

    /// From here Ghost closes, whatever anybody presses. Returns what it does then.
    fn no_way_back(&self) -> Leaving {
        self.moved(|phase| {
            let leaving = match *phase {
                Phase::Leaving(leaving) => leaving,
                _ => Leaving::Quit,
            };
            *phase = Phase::Stopping;
            leaving
        })
    }

    /// The person kept Ghost open: the next exit request, and the next signal, begin anew.
    pub fn keep_running(&self) {
        self.signals.store(0, Ordering::Release);
        self.confirmed.store(false, Ordering::Release);
        self.phase.send_replace(Phase::Running);
    }

    /// Everything that comes before the exit is done, or was given up: the next exit request
    /// passes, and `RunEvent::Exit` ends whatever is left.
    pub fn finish(&self) {
        self.phase.send_replace(Phase::Done);
    }

    fn mark_store_closed(&self) {
        self.store_closed.store(true, Ordering::Release);
    }
}

/// What the window asks before Ghost closes, or says while it waits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuitQuestion {
    pub title: &'static str,
    /// One fact a paragraph, with a blank line between them.
    pub message: String,
    /// The button that goes on at once. `None` where there is nothing to hurry.
    pub go: Option<&'static str>,
    /// The button that keeps Ghost open: the default, and what every other way to close it means.
    pub keep: &'static str,
}

/// Puts a question to the person, in the window or, where that cannot, in a dialog of the system.
pub trait Asks: Send + Sync {
    /// Shows `question`, and what becomes of it, until it is answered: `true` goes on, `false`
    /// keeps Ghost open. Dropping the future takes it off the screen.
    fn ask(&self, question: watch::Receiver<QuitQuestion>) -> impl Future<Output = bool> + Send;
}

/// What [`leave`] acts on. The app's is [`AppQuitHost`]; tests record calls.
pub trait QuitHost: Asks {
    /// Keeps everything new from beginning until it is dropped. What runs goes on.
    fn close_gate(&self) -> impl Send;
    /// Ends a dictation with its words kept, and saves what was typed and not sent. `false` when
    /// that could not be confirmed.
    fn save_drafts(&self) -> impl Future<Output = bool> + Send;
    /// What stopping everything would end.
    fn stops(&self) -> Stops;
    /// What nobody may cut short, and a sign whenever that changes.
    fn unfinished(&self) -> impl Future<Output = Vec<Finishing>> + Send;
    fn unfinished_changes(&self) -> watch::Receiver<u64>;
    fn storage(&self) -> StorageStatus;
    /// Whether everything written so far is saved, waited for that long.
    fn saved(&self, within: Duration) -> impl Future<Output = bool> + Send;
    /// There is no way back: the window hides, or says that it installs.
    fn stopping(&self, leaving: Leaving);
    fn stop_sessions(&self, deadline: Duration) -> impl Future<Output = ShutdownSummary> + Send;
    /// Saves what is left and closes the store; `false` when not everything was saved.
    fn close_store(&self, deadline: Duration) -> impl Future<Output = bool> + Send;
    /// Ends everything beside the chats: terminals, the browser, devices, games.
    fn stop_the_rest(&self) -> impl Future<Output = ()> + Send;
    /// After everything else: what tells others about the chats, and what this copy noted down.
    fn close_the_rest(&self);
}

/// How [`leave`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Left {
    /// The person kept Ghost open. Nothing was stopped.
    Kept,
    /// Everything stopped. Whoever asked now exits, or installs and restarts.
    Stopped {
        /// What to do: an update that waited may have been told to quit instead.
        leaving: Leaving,
        /// Whether the store saved everything before it closed.
        saved: bool,
    },
}

/// Closes Ghost, all but the exit itself. `said`: what the person has read about what this ends,
/// beside the button they pressed; it is not asked again.
///
/// The caller has [`Quit`] leaving already (an exit request, or [`Quit::begin_restart`]), and
/// calls [`Quit::finish`] before it exits.
pub async fn leave(quit: &Quit, host: &impl QuitHost, said: Option<&Stops>) -> Left {
    let began = Instant::now();
    journal::entry("closing")
        .word("leaving", quit.leaving().word())
        .yes("confirmed", quit.confirmed_ahead())
        .write();
    let gate = host.close_gate();
    let goes = agreed(quit, host, said).await
        && let_finish(quit, host).await
        && let_save(quit, host).await;
    if !goes {
        // The gate first: whoever asks next closes it again.
        drop(gate);
        quit.keep_running();
        tracing::info!("kept Ghost open");
        journal::entry("kept_open")
            .took("ms", began.elapsed())
            .write();
        return Left::Kept;
    }
    let leaving = quit.no_way_back();
    journal::entry("stopping")
        .word("leaving", leaving.word())
        .took("ms", began.elapsed())
        .write();
    host.stopping(leaving);
    // What was written is safe as soon as the chats have stopped, however long an emulator takes.
    let (saved, ()) = tokio::join!(stop_chats(quit, host), async {
        let began = Instant::now();
        let ended = timeout(REST_DEADLINE, host.stop_the_rest()).await.is_ok();
        if !ended {
            tracing::warn!("not everything beside the chats ended in time; closing anyway");
        }
        journal::entry("rest_stopped")
            .took("ms", began.elapsed())
            .yes("in_time", ended)
            .write();
    });
    host.close_the_rest();
    quit.everything_stopped.store(true, Ordering::Release);
    Left::Stopped { leaving, saved }
}

/// Step 5 for the chats: they stop, then the store saves what they wrote last and closes.
async fn stop_chats(quit: &Quit, host: &impl QuitHost) -> bool {
    let began = Instant::now();
    let summary = timeout(
        SESSIONS_DEADLINE + STEP_MARGIN,
        host.stop_sessions(SESSIONS_DEADLINE),
    )
    .await;
    let stopped = began.elapsed();
    let saved = timeout(
        STORE_DEADLINE + STEP_MARGIN,
        host.close_store(STORE_DEADLINE),
    )
    .await;
    if saved.is_ok() {
        quit.mark_store_closed();
    } else {
        tracing::warn!("the chat store did not close in time; it gets one more second at the exit");
    }
    let saved = saved.unwrap_or(false);
    if summary.is_err() {
        tracing::warn!("the chats did not stop in time; closing anyway");
    }
    let (chats, forced) = summary
        .as_ref()
        .map_or((0, 0), |summary| (summary.sessions, summary.forced));
    journal::entry("chats_stopped")
        .took("ms", stopped)
        .yes("in_time", summary.is_ok())
        .count("chats", chats)
        .count("forced", forced)
        .took("store_ms", began.elapsed().saturating_sub(stopped))
        .yes("saved", saved)
        .write();
    saved
}

/// Steps 2 and 3: drafts are saved, and the person agrees with what ends. `false`: they keep Ghost
/// open.
async fn agreed(quit: &Quit, host: &impl QuitHost, said: Option<&Stops>) -> bool {
    let drafts = timeout(DRAFTS_WITHIN, host.save_drafts())
        .await
        .unwrap_or(false);
    if quit.confirmed_ahead() {
        return true;
    }
    let mut stops = host.stops();
    if said.is_some_and(|said| stops.within(said)) {
        stops = Stops::default();
    }
    let question = |leaving| what_ends(&stops, drafts, leaving);
    let mut phase = quit.phase.subscribe();
    let Some(first) = question(quit.leaving()) else {
        return true;
    };
    let began = Instant::now();
    let (words, shown) = watch::channel(first);
    // An update may be told to quit instead while its question stands: the words follow. And a
    // cleanup or an uninstall may answer it.
    let agreed_ahead = async {
        while !quit.confirmed_ahead() {
            if phase.changed().await.is_err() {
                return std::future::pending().await;
            }
            if let Some(question) = question(quit.leaving()) {
                say(&words, question);
            }
        }
    };
    let goes = tokio::select! {
        goes = host.ask(shown) => goes,
        () = agreed_ahead => true,
    };
    journal::entry("asked")
        .count("chats", stops.working.len() + stops.in_terminal.len())
        .count("waiting", stops.waiting.len())
        .count("terminals", stops.terminals)
        .yes("drafts_saved", drafts)
        .yes("goes_on", goes)
        .took("ms", began.elapsed())
        .write();
    goes
}

/// Step 4, first half: nothing is cut short, unless the person says so. `false`: they keep Ghost
/// open.
async fn let_finish(quit: &Quit, host: &impl QuitHost) -> bool {
    let mut changes = host.unfinished_changes();
    let mut phase = quit.phase.subscribe();
    let mut work = host.unfinished().await;
    if work.is_empty() {
        return true;
    }
    let (words, shown) = watch::channel(still_finishing(&work, quit.leaving()));
    let finished = async {
        while !work.is_empty() {
            journal::entry("waiting")
                .words("for", work.iter().map(|work| work.kind.word()))
                .write();
            say(&words, still_finishing(&work, quit.leaving()));
            tokio::select! {
                changed = changes.changed() => if changed.is_err() {
                    return;
                },
                _ = phase.changed() => {}
            }
            work = host.unfinished().await;
        }
    };
    let waited = wait(host, shown, finished).await;
    if waited == Waited::Hurried {
        tracing::warn!("the person did not wait for work that was under way");
        journal::entry("cut_short").write();
    }
    waited != Waited::Kept
}

/// Step 4, second half: everything is saved, as far as waiting can save it. `false`: the person
/// keeps Ghost open.
async fn let_save(quit: &Quit, host: &impl QuitHost) -> bool {
    let (words, shown) = watch::channel(not_saved_yet(&host.storage(), quit.leaving()));
    let saved = async {
        let mut noted = false;
        // Whoever agreed ahead is about to delete it all.
        while !quit.confirmed_ahead() && !host.saved(SAVED_WITHIN).await {
            let storage = host.storage();
            if !waiting_helps(&storage) {
                return;
            }
            if say(&words, not_saved_yet(&storage, quit.leaving())) || !noted {
                noted = true;
                journal::entry("waiting")
                    .words("for", [saving_word(&storage)])
                    .write();
            }
            sleep(SAVED_AGAIN).await;
        }
    };
    let waited = wait(host, shown, saved).await;
    if waited == Waited::Hurried {
        tracing::warn!("the person did not wait until everything was saved");
        journal::entry("not_saved").write();
    }
    waited != Waited::Kept
}

/// Gives a question that stands its new words. `false`: they are the ones it has.
fn say(words: &watch::Sender<QuitQuestion>, question: QuitQuestion) -> bool {
    words.send_if_modified(|said| {
        let new = *said != question;
        *said = question;
        new
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Waited {
    Done,
    /// The person goes on without it.
    Hurried,
    Kept,
}

/// Waits for `done`. The first moment passes in silence; after it the person sees `words`, however
/// they change, until it is over or they press something.
async fn wait(
    asks: &impl Asks,
    words: watch::Receiver<QuitQuestion>,
    done: impl Future<Output = ()>,
) -> Waited {
    let asked = async {
        sleep(PATIENCE).await;
        asks.ask(words).await
    };
    tokio::select! {
        // What the person pressed counts, even where it is over in the same moment.
        biased;
        goes = asked => if goes { Waited::Hurried } else { Waited::Kept },
        () = done => Waited::Done,
    }
}

/// Waits for `done`, which nothing can hurry, and says `message` when it takes longer than a
/// moment. `None`: the person keeps Ghost open instead.
pub async fn unless_kept<T>(
    asks: &impl Asks,
    leaving: Leaving,
    message: &str,
    done: impl Future<Output = T>,
) -> Option<T> {
    let mut got = None;
    let (_words, shown) = watch::channel(QuitQuestion {
        title: waiting_title(leaving),
        message: message.into(),
        go: None,
        keep: KEEP,
    });
    let waited = wait(asks, shown, async { got = Some(done.await) }).await;
    if waited == Waited::Done { got } else { None }
}

const fn waiting_title(leaving: Leaving) -> &'static str {
    match leaving {
        Leaving::Quit => "Closing Ghost",
        Leaving::Restart => "Restarting Ghost",
    }
}

/// The question about what ends, if there is anything to decide.
fn what_ends(stops: &Stops, drafts_saved: bool, leaving: Leaving) -> Option<QuitQuestion> {
    let draft = (!drafts_saved).then(|| {
        format!(
            "An unsent message may not be saved yet. If you {} now, its last words may be lost.",
            leaving.word()
        )
    });
    let message: Vec<String> = stops.question(leaving).into_iter().chain(draft).collect();
    let (title, go) = match leaving {
        Leaving::Quit => ("Quit Ghost?", "Quit"),
        Leaving::Restart => ("Restart Ghost?", "Restart"),
    };
    (!message.is_empty()).then(|| QuitQuestion {
        title,
        message: message.join("\n\n"),
        go: Some(go),
        keep: KEEP,
    })
}

/// What the window says while `work` is being finished.
fn still_finishing(work: &[Finishing], leaving: Leaving) -> QuitQuestion {
    let message: Vec<String> = Finishing::waited_for(work, leaving)
        .into_iter()
        .chain(Finishing::cut_short(work, leaving))
        .collect();
    QuitQuestion {
        title: waiting_title(leaving),
        message: message.join("\n\n"),
        go: Some(match leaving {
            Leaving::Quit => "Quit now",
            Leaving::Restart => "Restart now",
        }),
        keep: KEEP,
    }
}

/// Whether what is not saved yet can still be. A damaged store saves nothing any more, and one that
/// is held up with nothing in its line has nothing to lose.
fn waiting_helps(storage: &StorageStatus) -> bool {
    match storage.state {
        StorageState::Ok => true,
        StorageState::Paused { .. } => storage.unsaved_bytes > 0,
        StorageState::Failed { .. } => false,
    }
}

/// What holds saving up, for Ghost's log.
fn saving_word(storage: &StorageStatus) -> &'static str {
    match storage.state {
        StorageState::Paused {
            reason: PauseReason::DiskFull,
            ..
        } => "saving_disk_full",
        StorageState::Paused {
            reason: PauseReason::Busy,
            ..
        } => "saving_busy",
        _ => "saving",
    }
}

/// What the window says while messages are being saved. Quitting can lose them if the person wants
/// that; an update is never worth it.
fn not_saved_yet(storage: &StorageStatus, leaving: Leaving) -> QuitQuestion {
    let does = leaving.does();
    let mut message = match storage.state {
        StorageState::Paused {
            reason: PauseReason::DiskFull,
            ..
        } => format!(
            "The disk is full, so your latest messages are not saved yet. Free some space, and Ghost saves them and {does}."
        ),
        StorageState::Paused {
            reason: PauseReason::Busy,
            ..
        } => format!(
            "Another program is using the file Ghost saves to, so your latest messages are not saved yet. Ghost {does} as soon as they are."
        ),
        _ => format!("Your latest messages are not saved yet. Ghost {does} as soon as they are."),
    };
    if leaving == Leaving::Quit {
        message.push_str("\n\nIf you quit now, they are lost.");
    }
    QuitQuestion {
        title: waiting_title(leaving),
        message,
        go: (leaving == Leaving::Quit).then_some("Quit now"),
        keep: KEEP,
    }
}
