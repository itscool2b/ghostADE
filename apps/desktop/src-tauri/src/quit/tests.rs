use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use ghost_core::paths::DataRoot;
use ghost_core::session::{Of, SessionError, WorkKind};
use ghost_core::store::OpenOutcome;
use tokio::sync::oneshot;

use super::*;
use crate::boot::{boot, boot_next};
use crate::sessions::{ChatRuntime, RUN_DIR, testing};
use crate::sync::lock;

/// What the person in front of the window does with a question.
#[derive(Debug, Clone, Copy)]
enum Person {
    Goes,
    Keeps,
    /// Is not there.
    Away,
    /// Chooses after a while.
    After(Duration, bool),
}

/// Notes everything the flow does to it. The chats are real when given.
struct Host {
    notes: Mutex<Vec<String>>,
    person: Person,
    drafts_saved: bool,
    stops: Stops,
    work: Mutex<Vec<Finishing>>,
    stirred: watch::Sender<u64>,
    storage: Mutex<StorageStatus>,
    /// Whether what was written is on the disk.
    saved: AtomicBool,
    sessions_take: Duration,
    store_takes: Duration,
    rest_takes: Duration,
    chats: Option<ChatRuntime>,
}

impl Host {
    fn new(person: Person) -> Host {
        Host {
            notes: Mutex::default(),
            person,
            drafts_saved: true,
            stops: Stops::default(),
            work: Mutex::default(),
            stirred: watch::Sender::new(0),
            storage: Mutex::default(),
            saved: AtomicBool::new(true),
            sessions_take: Duration::ZERO,
            store_takes: Duration::ZERO,
            rest_takes: Duration::ZERO,
            chats: None,
        }
    }

    fn working(person: Person, chats: &[&str]) -> Host {
        Host {
            stops: Stops {
                working: chats.iter().map(|chat| (*chat).to_owned()).collect(),
                ..Stops::default()
            },
            ..Host::new(person)
        }
    }

    fn note(&self, note: impl Into<String>) {
        lock(&self.notes).push(note.into());
    }

    fn notes(&self) -> Vec<String> {
        lock(&self.notes).clone()
    }

    /// The questions among the notes.
    fn asked(&self) -> Vec<String> {
        self.notes()
            .into_iter()
            .filter(|note| note.contains(": "))
            .collect()
    }

    fn finishing(&self, work: &[(WorkKind, &str)]) {
        *lock(&self.work) = work
            .iter()
            .map(|(kind, name)| Finishing {
                kind: *kind,
                name: Some((*name).to_owned()),
            })
            .collect();
        self.stirred.send_modify(|count| *count += 1);
    }

    fn unsaved(&self, state: StorageState, unsaved_bytes: u64) {
        self.saved.store(false, Ordering::Release);
        *lock(&self.storage) = StorageStatus {
            state,
            unsaved_bytes,
        };
    }
}

/// Written down when what it stands for is over.
struct Until<'a>(&'a Host, &'static str);

impl Drop for Until<'_> {
    fn drop(&mut self) {
        self.0.note(self.1);
    }
}

impl Asks for Host {
    async fn ask(&self, mut question: watch::Receiver<QuitQuestion>) -> bool {
        let _shown = Until(self, "off the screen");
        loop {
            let shown = question.borrow_and_update().clone();
            self.note(format!(
                "{}: {} [{}]",
                shown.title,
                shown.message,
                shown.go.unwrap_or("nothing")
            ));
            assert_eq!(shown.keep, "Keep Ghost open");
            let answer = async {
                match self.person {
                    Person::Goes => true,
                    Person::Keeps => false,
                    Person::Away => std::future::pending().await,
                    Person::After(wait, goes) => {
                        sleep(wait).await;
                        goes
                    }
                }
            };
            tokio::select! {
                goes = answer => return goes,
                changed = question.changed() => changed.expect("the question stands"),
            }
        }
    }
}

impl QuitHost for Host {
    fn close_gate(&self) -> impl Send {
        self.note("gate closed");
        let sessions = self
            .chats
            .as_ref()
            .and_then(|chats| chats.manager.close_gate());
        (sessions, Until(self, "gate open"))
    }

    async fn save_drafts(&self) -> bool {
        self.drafts_saved
    }

    fn stops(&self) -> Stops {
        self.stops.clone()
    }

    async fn unfinished(&self) -> Vec<Finishing> {
        match &self.chats {
            Some(chats) => chats.manager.unfinished().await,
            None => lock(&self.work).clone(),
        }
    }

    fn unfinished_changes(&self) -> watch::Receiver<u64> {
        match &self.chats {
            Some(chats) => chats.manager.unfinished_changes(),
            None => self.stirred.subscribe(),
        }
    }

    fn storage(&self) -> StorageStatus {
        lock(&self.storage).clone()
    }

    async fn saved(&self, within: Duration) -> bool {
        if let Some(chats) = &self.chats {
            return chats.store.flush(within).await.is_ok();
        }
        if !self.saved.load(Ordering::Acquire) {
            sleep(within).await;
        }
        self.saved.load(Ordering::Acquire)
    }

    fn stopping(&self, leaving: Leaving) {
        self.note(format!("stopping to {}", leaving.word()));
    }

    async fn stop_sessions(&self, deadline: Duration) -> ShutdownSummary {
        self.note("sessions stop");
        if let Some(chats) = &self.chats {
            return chats.manager.shutdown_all(deadline).await;
        }
        sleep(self.sessions_take).await;
        ShutdownSummary {
            sessions: 2,
            graceful: 1,
            forced: 1,
            took: self.sessions_take,
        }
    }

    async fn close_store(&self, deadline: Duration) -> bool {
        self.note("store closes");
        if let Some(chats) = &self.chats {
            return chats.store.shutdown(deadline).await;
        }
        sleep(self.store_takes).await;
        self.saved.load(Ordering::Acquire)
    }

    async fn stop_the_rest(&self) {
        self.note("the rest stops");
        sleep(self.rest_takes).await;
    }

    fn close_the_rest(&self) {
        self.note("the rest closes");
        if let Some(chats) = &self.chats {
            chats.registry.close().expect("close the registry");
        }
    }
}

fn quitting() -> Quit {
    let quit = Quit::default();
    assert_eq!(quit.on_exit_requested(), ExitRequest::StartQuit);
    quit
}

fn restarting() -> Quit {
    let quit = Quit::default();
    assert!(quit.begin_restart());
    quit
}

const STOPPED: Left = Left::Stopped {
    leaving: Leaving::Quit,
    saved: true,
};

/// What the flow does once nothing is in its way: one after the other for the chats, and the rest
/// beside them.
fn assert_stopped_in_order(host: &Host) {
    let notes = host.notes();
    let rest = notes.iter().position(|note| note == "the rest stops");
    assert!(rest.is_some_and(|at| (2..5).contains(&at)), "{notes:?}");
    let chats: Vec<&String> = notes
        .iter()
        .filter(|note| *note != "the rest stops")
        .collect();
    assert_eq!(
        chats,
        [
            "gate closed",
            "stopping to quit",
            "sessions stop",
            "store closes",
            "the rest closes",
            "gate open",
        ]
    );
}

// ---------- what is asked ----------

#[tokio::test(start_paused = true)]
async fn with_nothing_at_work_ghost_closes_without_a_word_and_at_once() {
    let quit = quitting();
    let mut host = Host::new(Person::Away);
    // What an agent left running is no reason to ask, and none to stay.
    host.stops.commands = vec!["pnpm dev".into(), "pnpm preview".into()];
    let began = Instant::now();
    assert_eq!(leave(&quit, &host, None).await, STOPPED);
    assert!(began.elapsed() < Duration::from_millis(10));
    assert_stopped_in_order(&host);
    assert!(quit.store_closed() && quit.everything_stopped());
    // Whoever asked for it exits now. Until then, closing the window ends nothing.
    assert_eq!(quit.on_exit_requested(), ExitRequest::Wait);
    quit.finish();
    assert_eq!(quit.on_exit_requested(), ExitRequest::Allow);
}

#[tokio::test(start_paused = true)]
async fn one_question_holds_everything_there_is_to_decide() {
    let quit = quitting();
    let mut host = Host::working(Person::Goes, &["“Fix login”", "“Docs”"]);
    host.stops.terminals = 1;
    host.drafts_saved = false;
    assert_eq!(leave(&quit, &host, None).await, STOPPED);
    assert_eq!(
        host.asked(),
        [
            "Quit Ghost?: 2 chats are working: “Fix login” and “Docs”. Quitting stops them. What \
             they wrote is kept; send a message to go on.\n\nA terminal of yours is open. Quitting \
             closes it and ends what runs in it.\n\nAn unsent message may not be saved yet. If you \
             quit now, its last words may be lost. [Quit]"
        ]
    );
    assert_eq!(host.notes()[2], "off the screen");
    assert_eq!(host.notes()[3], "stopping to quit", "only after the answer");
}

#[tokio::test(start_paused = true)]
async fn keeping_ghost_open_stops_nothing_and_the_next_quit_begins_anew() {
    let quit = quitting();
    let host = Host::working(Person::Keeps, &["“Docs”"]);
    assert_eq!(leave(&quit, &host, None).await, Left::Kept);
    let notes = host.notes();
    assert_eq!(notes.len(), 4, "{notes:?}");
    assert_eq!(notes[0], "gate closed");
    assert_eq!(notes[2..], ["off the screen", "gate open"]);
    assert!(!quit.is_leaving() && !quit.store_closed() && !quit.everything_stopped());
    assert_eq!(quit.on_exit_requested(), ExitRequest::StartQuit);
}

/// A commit, a clone or an installation may still run while the question stands, and everything
/// new is refused until it is answered.
#[tokio::test]
async fn while_the_question_stands_nothing_new_begins_and_afterwards_everything_goes_on() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut booted = boot(Ok(DataRoot::at(dir.path().join("data"))));
    let chats = testing::start(&mut booted).expect("chats");
    let manager = chats.manager.clone();
    let quit = Arc::new(quitting());
    let mut host = Host::working(
        Person::After(Duration::from_millis(200), false),
        &["“Docs”"],
    );
    host.chats = Some(chats);
    let host = Arc::new(host);
    let flow = tokio::spawn({
        let (quit, host) = (Arc::clone(&quit), Arc::clone(&host));
        async move { leave(&quit, &*host, None).await }
    });
    while host.asked().is_empty() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let refused = manager.begin(WorkKind::Commit, Of::Nobody);
    assert!(matches!(refused, Err(SessionError::Closing)), "{refused:?}");
    assert!(!quit.is_quitting(), "the person may still keep Ghost open");
    assert_eq!(flow.await.expect("the flow"), Left::Kept);
    drop(
        manager
            .begin(WorkKind::Commit, Of::Nobody)
            .expect("goes on"),
    );
    assert_eq!(leave(&quitting(), &*host, None).await, Left::Kept);
}

#[tokio::test(start_paused = true)]
async fn what_the_person_agreed_to_ahead_is_not_asked() {
    let quit = quitting();
    quit.confirm_ahead();
    let mut host = Host::working(Person::Away, &["“Docs”"]);
    host.drafts_saved = false;
    host.unsaved(full(), 4096);
    let left = leave(&quit, &host, None).await;
    assert!(matches!(left, Left::Stopped { .. }), "{left:?}");
    assert_eq!(host.asked(), Vec::<String>::new());

    // Kept open for another reason, the next quit asks as usual.
    let quit = quitting();
    quit.confirm_ahead();
    quit.keep_running();
    let host = Host::working(Person::Keeps, &["“Docs”"]);
    assert_eq!(leave(&quit, &host, None).await, Left::Kept);
    assert_eq!(host.asked().len(), 1);
}

/// Somebody who pressed Quit, went away from the question and then uninstalls Ghost has answered
/// it with that.
#[tokio::test(start_paused = true)]
async fn agreeing_ahead_answers_a_question_that_stands_already() {
    let quit = quitting();
    let host = Host::working(Person::Away, &["“Docs”"]);
    let (left, ()) = tokio::join!(leave(&quit, &host, None), async {
        sleep(Duration::from_secs(60)).await;
        assert_eq!(host.asked().len(), 1);
        quit.confirm_ahead();
        assert_eq!(quit.on_exit_requested(), ExitRequest::Wait);
    });
    assert_eq!(left, STOPPED);
    assert_eq!(host.notes()[2], "off the screen");
}

#[tokio::test(start_paused = true)]
async fn what_a_button_said_is_not_asked_again_and_what_is_new_is() {
    let said = Stops {
        working: vec!["“Docs”".into()],
        ..Stops::default()
    };
    let host = Host::working(Person::Away, &["“Docs”"]);
    let left = leave(&restarting(), &host, Some(&said)).await;
    assert_eq!(
        left,
        Left::Stopped {
            leaving: Leaving::Restart,
            saved: true
        }
    );
    let host = Host::working(Person::Keeps, &["“Docs”", "“Site”"]);
    let left = leave(&restarting(), &host, Some(&said)).await;
    assert_eq!(left, Left::Kept);
    assert_eq!(
        host.asked(),
        [
            "Restart Ghost?: 2 chats are working: “Docs” and “Site”. Restarting stops them. What \
             they wrote is kept; send a message to go on. [Restart]"
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn an_update_can_be_told_to_quit_instead_and_says_so() {
    let quit = restarting();
    assert!(!quit.begin_restart(), "one at a time");
    let host = Host::working(Person::After(Duration::from_secs(9), true), &["“Docs”"]);
    let (left, ()) = tokio::join!(leave(&quit, &host, None), async {
        sleep(Duration::from_secs(3)).await;
        assert_eq!(quit.on_exit_requested(), ExitRequest::Wait);
    });
    assert_eq!(left, STOPPED, "it closes and does not install");
    let asked = host.asked();
    assert_eq!(asked.len(), 2, "{asked:?}");
    assert!(asked[0].starts_with("Restart Ghost?: “Docs” is working. Restarting stops it."));
    assert!(asked[1].starts_with("Quit Ghost?: “Docs” is working. Quitting stops it."));
}

// ---------- what is waited for ----------

#[tokio::test(start_paused = true)]
async fn what_ends_within_a_moment_is_waited_for_in_silence() {
    let quit = quitting();
    let host = Host::new(Person::Away);
    host.finishing(&[(WorkKind::Commit, "“Site”")]);
    let (left, ()) = tokio::join!(leave(&quit, &host, None), async {
        sleep(PATIENCE - Duration::from_millis(1)).await;
        assert_eq!(host.notes(), ["gate closed"]);
        host.finishing(&[]);
    });
    assert_eq!(left, STOPPED);
    assert_stopped_in_order(&host);
}

#[tokio::test(start_paused = true)]
async fn longer_work_is_named_until_it_is_done_and_then_ghost_closes_by_itself() {
    let quit = quitting();
    let host = Host::new(Person::Away);
    host.finishing(&[
        (WorkKind::Commit, "“Site”"),
        (WorkKind::AgentUpdate, "Codex"),
    ]);
    let (left, ()) = tokio::join!(leave(&quit, &host, None), async {
        sleep(Duration::from_secs(60)).await;
        host.finishing(&[(WorkKind::AgentUpdate, "Codex")]);
        sleep(Duration::from_secs(60)).await;
        host.finishing(&[]);
    });
    assert_eq!(left, STOPPED);
    assert_eq!(
        host.asked(),
        [
            "Closing Ghost: Finishing a commit in “Site” and an update of Codex. Ghost closes as \
             soon as they are done.\n\nIf you quit now, they may be left half done. [Quit now]",
            "Closing Ghost: Finishing an update of Codex. Ghost closes as soon as it is \
             done.\n\nIf you quit now, it may be left half done. [Quit now]",
        ]
    );
    assert_eq!(host.notes()[3..5], ["off the screen", "stopping to quit"]);
}

#[tokio::test(start_paused = true)]
async fn the_person_need_not_wait_for_work_and_may_think_again() {
    for (person, stops) in [(Person::Goes, true), (Person::Keeps, false)] {
        let quit = quitting();
        let host = Host::new(person);
        host.finishing(&[(WorkKind::Clone, "“ghost”")]);
        let began = Instant::now();
        let left = leave(&quit, &host, None).await;
        assert_eq!(began.elapsed(), PATIENCE);
        assert_eq!(left == STOPPED, stops, "{left:?}");
        assert_eq!(quit.is_leaving(), stops);
        assert_eq!(host.notes().contains(&"sessions stop".into()), stops);
    }
}

fn full() -> StorageState {
    StorageState::Paused {
        reason: PauseReason::DiskFull,
        since: 1,
    }
}

fn busy() -> StorageState {
    StorageState::Paused {
        reason: PauseReason::Busy,
        since: 1,
    }
}

#[tokio::test(start_paused = true)]
async fn ghost_waits_until_everything_is_saved_and_says_what_is_in_the_way() {
    let quit = quitting();
    let host = Host::new(Person::Away);
    host.unsaved(StorageState::Ok, 700);
    let (left, ()) = tokio::join!(leave(&quit, &host, None), async {
        sleep(Duration::from_secs(20)).await;
        host.unsaved(full(), 700);
        sleep(Duration::from_secs(20)).await;
        host.unsaved(busy(), 700);
        sleep(Duration::from_secs(20)).await;
        host.saved.store(true, Ordering::Release);
    });
    assert_eq!(left, STOPPED);
    assert_eq!(
        host.asked(),
        [
            "Closing Ghost: Your latest messages are not saved yet. Ghost closes as soon as they \
             are.\n\nIf you quit now, they are lost. [Quit now]",
            "Closing Ghost: The disk is full, so your latest messages are not saved yet. Free some \
             space, and Ghost saves them and closes.\n\nIf you quit now, they are lost. [Quit now]",
            "Closing Ghost: Another program is using the file Ghost saves to, so your latest \
             messages are not saved yet. Ghost closes as soon as they are.\n\nIf you quit now, \
             they are lost. [Quit now]",
        ]
    );
}

/// An update is never worth a lost message, so there is nothing to hurry.
#[tokio::test(start_paused = true)]
async fn an_update_offers_no_way_to_lose_what_is_not_saved() {
    let quit = restarting();
    let host = Host::new(Person::Keeps);
    host.unsaved(full(), 700);
    assert_eq!(leave(&quit, &host, None).await, Left::Kept);
    assert_eq!(
        host.asked(),
        [
            "Restarting Ghost: The disk is full, so your latest messages are not saved yet. Free \
             some space, and Ghost saves them and restarts. [nothing]"
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn ghost_does_not_wait_for_what_waiting_cannot_save() {
    let damaged = StorageState::Failed {
        message: "damaged".into(),
    };
    for (state, unsaved_bytes) in [(damaged, 0), (full(), 0), (busy(), 0)] {
        let quit = quitting();
        let host = Host::new(Person::Away);
        host.unsaved(state, unsaved_bytes);
        let left = leave(&quit, &host, None).await;
        assert_eq!(
            left,
            Left::Stopped {
                leaving: Leaving::Quit,
                saved: false
            }
        );
        assert_eq!(host.asked(), Vec::<String>::new());
    }
}

#[tokio::test(start_paused = true)]
async fn what_nothing_can_hurry_offers_only_to_stay() {
    let host = Host::new(Person::Away);
    let done = async {
        sleep(Duration::from_secs(30)).await;
        7
    };
    assert_eq!(
        unless_kept(&host, Leaving::Quit, "Ghost is busy.", done).await,
        Some(7)
    );
    assert_eq!(
        host.notes(),
        ["Closing Ghost: Ghost is busy. [nothing]", "off the screen"]
    );
    let host = Host::new(Person::Keeps);
    let never = std::future::pending::<()>();
    assert_eq!(
        unless_kept(&host, Leaving::Restart, "Ghost is busy.", never).await,
        None
    );
}

// ---------- stopping ----------

/// The window is gone and every other exit request waits for the flow, so a step that never
/// finishes is left behind, and Ghost closes all the same.
#[tokio::test(start_paused = true)]
async fn ghost_closes_past_steps_that_never_finish() {
    let hour = Duration::from_secs(3600);
    let quit = quitting();
    let mut host = Host::new(Person::Away);
    (host.sessions_take, host.store_takes, host.rest_takes) = (hour, hour, hour);
    let began = Instant::now();
    assert_eq!(
        leave(&quit, &host, None).await,
        Left::Stopped {
            leaving: Leaving::Quit,
            saved: false
        }
    );
    assert_eq!(began.elapsed(), REST_DEADLINE);
    assert!(
        !quit.store_closed(),
        "RunEvent::Exit still closes the store"
    );
    assert_stopped_in_order(&host);
}

/// An emulator that takes its time does not hold up what the chats wrote.
#[tokio::test(start_paused = true)]
async fn what_was_written_is_safe_long_before_the_slowest_part_has_stopped() {
    let quit = quitting();
    let mut host = Host::new(Person::Away);
    host.sessions_take = Duration::from_secs(2);
    host.rest_takes = Duration::from_secs(20);
    let (left, ()) = tokio::join!(leave(&quit, &host, None), async {
        sleep(Duration::from_secs(3)).await;
        assert!(quit.store_closed() && !quit.everything_stopped());
        assert!(quit.is_quitting());
        assert_eq!(quit.on_exit_requested(), ExitRequest::Wait);
    });
    assert_eq!(left, STOPPED);
    assert!(quit.everything_stopped());
}

#[test]
fn ghost_opens_again_only_when_it_was_wanted_after_there_was_no_way_back() {
    let quit = Quit::default();
    assert!(!quit.wants_again(), "the window comes forward");
    quit.on_exit_requested();
    assert!(!quit.wants_again(), "the question does");
    assert!(!quit.opens_again());
    quit.no_way_back();
    assert!(quit.wants_again());
    quit.finish();
    assert!(quit.opens_again());

    let quit = restarting();
    quit.no_way_back();
    quit.finish();
    assert!(
        !quit.wants_again(),
        "its window says that the update failed"
    );

    let quit = quitting();
    assert!(!quit.asks());
    let stands = quit.asking();
    assert!(quit.asks(), "who asks again is shown it");
    drop(stands);
    assert!(!quit.asks());

    let quit = quitting();
    quit.confirm_ahead();
    quit.no_way_back();
    assert!(quit.wants_again(), "there is no window to show");
    assert!(!quit.opens_again(), "its data is being deleted");
}

/// This instance's leftover registry files in `run`: `<pid>-<start>.json` (spec 3.5).
fn own_registry_files(run: &Path) -> Vec<String> {
    let prefix = format!("{}-", std::process::id());
    std::fs::read_dir(run)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .filter_map(|entry| entry.file_name().into_string().ok())
                .filter(|name| name.starts_with(&prefix) && name.ends_with(".json"))
                .collect()
        })
        .unwrap_or_default()
}

/// Closing with no live session still commits the store and closes it: the write-ahead log is
/// folded back, so the next launch sees a clean shutdown and checks nothing; and this instance's
/// registry file, which the leftover registry wrote at startup (Unix), is gone.
#[tokio::test]
async fn closing_without_sessions_commits_and_closes_the_store() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = DataRoot::at(dir.path().join("data"));
    let mut booted = boot(Ok(root.clone()));
    let db = PathBuf::from(&booted.db.as_ref().expect("db").path);
    let wal = PathBuf::from(format!("{}-wal", db.display()));
    let run = booted.data_dir.clone().expect("data root").join(RUN_DIR);
    let chats = testing::start(&mut booted).expect("chats");
    if cfg!(unix) {
        assert_eq!(
            own_registry_files(&run).len(),
            1,
            "the leftover registry wrote this instance's file"
        );
    }
    assert!(
        std::fs::metadata(&wal).is_ok_and(|meta| meta.len() > 0),
        "the session wrote to its log"
    );

    let quit = quitting();
    let mut host = Host::new(Person::Away);
    host.chats = Some(chats);
    assert_eq!(leave(&quit, &host, None).await, STOPPED);
    assert!(!wal.exists(), "the log was folded back into the database");
    assert_eq!(
        own_registry_files(&run),
        Vec::<String>::new(),
        "the registry file is removed"
    );
    let chats = host.chats.take().expect("chats");
    assert!(
        matches!(
            chats.manager.begin(WorkKind::Commit, Of::Nobody),
            Err(SessionError::ShuttingDown)
        ),
        "the gate opens on nothing"
    );
    assert!(
        !exit_last_resort(&quit, &chats),
        "RunEvent::Exit leaves a closed store alone"
    );
    drop(chats);

    let next = boot_next(&root);
    assert_eq!(next.fatal, None);
    assert_eq!(next.db.expect("db").outcome, OpenOutcome::Opened);
    assert_eq!(next.integrity_check, None, "a clean shutdown");
}

/// When the app ends without the flow (macOS can), `RunEvent::Exit` still kills the agents and
/// closes the store.
#[tokio::test]
async fn an_exit_without_the_flow_closes_the_store() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = DataRoot::at(dir.path().join("data"));
    let mut booted = boot(Ok(root.clone()));
    let chats = testing::start(&mut booted).expect("chats");
    let quit = Quit::default();
    assert!(exit_last_resort(&quit, &chats));
    assert!(quit.store_closed());
    assert!(!exit_last_resort(&quit, &chats), "only once");
    drop(chats);
    let next = boot_next(&root);
    assert_eq!(next.integrity_check, None);
}

// ---------- the window's answer ----------

/// The window's own dialog answers when the page shows it in time, however long the choice takes;
/// a page that never shows it, or a question that could not be sent, falls back to the system's
/// dialog; a page that goes away in the middle keeps Ghost open.
#[tokio::test(start_paused = true)]
async fn the_window_answers_when_it_shows_the_question_in_time() {
    let within = question::SHOWN_WITHIN;
    let (shown_tx, shown) = oneshot::channel();
    let (answer_tx, answer) = oneshot::channel();
    let asking = tokio::spawn(question::answered(true, shown, answer, within));
    shown_tx.send(()).unwrap();
    // Long after the show deadline the person still decides.
    sleep(within * 20).await;
    answer_tx.send(true).unwrap();
    assert_eq!(asking.await.unwrap(), Some(true));

    // Shown, then the page is gone without a choice: keep Ghost open.
    let (shown_tx, shown) = oneshot::channel();
    let (answer_tx, answer) = oneshot::channel::<bool>();
    shown_tx.send(()).unwrap();
    drop(answer_tx);
    assert_eq!(
        question::answered(true, shown, answer, within).await,
        Some(false)
    );

    // Never shown: the system's dialog asks, after exactly the deadline.
    let (_shown_tx, shown) = oneshot::channel::<()>();
    let (_answer_tx, answer) = oneshot::channel::<bool>();
    let began = Instant::now();
    assert_eq!(question::answered(true, shown, answer, within).await, None);
    assert_eq!(began.elapsed(), within);

    let (_shown_tx, shown) = oneshot::channel::<()>();
    let (_answer_tx, answer) = oneshot::channel::<bool>();
    assert_eq!(
        question::answered(false, shown, answer, within).await,
        None,
        "not sent"
    );
}

#[test]
fn only_an_answer_to_this_question_counts() {
    let said = |payload| question::answer_to("t1", payload);
    assert!(said(r#"{"token":"t1","quit":true}"#).is_some_and(|said| said["quit"] == true));
    for other in [
        r#"{"token":"t0","quit":true}"#,
        r#"{"quit":true}"#,
        r#"["t1"]"#,
        "t1",
        "",
    ] {
        assert_eq!(said(other), None, "{other:?}");
    }
}

/// The system's dialog lists Keep first, its default: only the other button goes on.
#[test]
fn the_system_dialog_goes_on_only_on_its_own_button() {
    use tauri_plugin_dialog::MessageDialogResult as Chosen;
    let go = Some("Quit now");
    assert!(question::goes_on(&Chosen::Custom("Quit now".into()), go));
    for kept in [
        Chosen::Custom("Keep Ghost open".into()),
        Chosen::Cancel,
        Chosen::Ok,
        Chosen::Yes,
        Chosen::No,
    ] {
        assert!(!question::goes_on(&kept, go), "{kept:?}");
        assert!(!question::goes_on(&kept, None), "{kept:?}");
    }
}

/// The folder picker and the question are called from Rust: the page gets no dialog permission, so
/// it cannot open dialogs of its own.
#[test]
fn the_page_has_no_dialog_permission() {
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../../capabilities/default.json")).expect("JSON");
    for entry in capability["permissions"].as_array().expect("permissions") {
        let id = entry
            .as_str()
            .or_else(|| entry["identifier"].as_str())
            .expect("an identifier");
        assert!(!id.starts_with("dialog:"), "the capability grants {id}");
    }
}

// ---------- signals ----------

#[derive(Default)]
struct FakeSignals {
    calls: Mutex<Vec<String>>,
}

impl SignalHost for Arc<FakeSignals> {
    fn request_exit(&self) {
        lock(&self.calls).push("request_exit".into());
    }
    fn kill_now(&self) {
        lock(&self.calls).push("kill_now".into());
    }
    fn close_store_now(&self) {
        lock(&self.calls).push("close_store_now".into());
    }
    fn exit_now(&self, code: i32) {
        lock(&self.calls).push(format!("exit_now {code}"));
    }
}

#[test]
fn the_first_signal_quits_and_a_second_exits_at_once() {
    let quit = Quit::default();
    let host = Arc::new(FakeSignals::default());
    assert_eq!(on_signal(&quit, &host, 15), None);
    assert_eq!(*lock(&host.calls), ["request_exit"]);
    assert_eq!(on_signal(&quit, &host, 2), Some(130));
    assert_eq!(
        *lock(&host.calls),
        [
            "request_exit",
            "kill_now",
            "close_store_now",
            "exit_now 130"
        ]
    );
}

/// Keeping Ghost open ends that flow: the next signal, however much later, starts a new one rather
/// than exiting at once and losing what the question protected. A second signal during the new
/// flow still exits at once.
#[tokio::test(start_paused = true)]
async fn a_signal_after_keeping_ghost_open_quits_again() {
    let quit = Quit::default();
    let host = Arc::new(FakeSignals::default());
    assert_eq!(on_signal(&quit, &host, 15), None);
    assert_eq!(quit.on_exit_requested(), ExitRequest::StartQuit);
    let kept = Host::working(Person::Keeps, &["“Docs”"]);
    assert_eq!(leave(&quit, &kept, None).await, Left::Kept);

    assert_eq!(on_signal(&quit, &host, 2), None, "a new flow");
    assert_eq!(*lock(&host.calls), ["request_exit", "request_exit"]);
    assert_eq!(quit.on_exit_requested(), ExitRequest::StartQuit);
    assert_eq!(on_signal(&quit, &host, 1), Some(129));
    assert_eq!(
        *lock(&host.calls),
        [
            "request_exit",
            "request_exit",
            "kill_now",
            "close_store_now",
            "exit_now 129"
        ]
    );
}

/// Marks the re-executed copy of the test binary that receives real signals.
#[cfg(unix)]
const SIGNAL_CHILD: &str = "GHOST_DESKTOP_TEST_SIGNAL_CHILD";

/// Real signals, in a child copy of the test binary: once the handlers are installed, SIGTERM asks
/// for the quit flow; after the person keeps Ghost open, SIGHUP asks for it again; and SIGINT
/// during that flow exits with 130 after killing the agents and closing the store. A child, because
/// a handled SIGINT would stop Ctrl+C from ending the test run itself.
#[cfg(unix)]
#[test]
fn signal_starts_quit_flow() {
    if std::env::var_os(SIGNAL_CHILD).is_none() {
        crate::test_support::run_child("quit::tests::signal_starts_quit_flow", |child| {
            child.env(SIGNAL_CHILD, "1");
        });
        return;
    }
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    rt.block_on(async {
        let quit = Arc::new(Quit::default());
        let host = Arc::new(FakeSignals::default());
        let listener = SignalListener::new().expect("install the handlers");
        let task = tokio::spawn(listener.run(Arc::clone(&quit), Arc::clone(&host)));
        let me = std::process::id().to_string();
        let send = |name: &str| {
            let status = std::process::Command::new("kill")
                .args(["-s", name, &me])
                .status()
                .expect("run kill");
            assert!(status.success(), "kill -s {name}");
        };
        let wait_for = |count: usize| {
            let host = Arc::clone(&host);
            async move {
                for _ in 0..500 {
                    if lock(&host.calls).len() >= count {
                        return;
                    }
                    sleep(Duration::from_millis(10)).await;
                }
                panic!("signal not handled: {:?}", lock(&host.calls));
            }
        };
        send("TERM");
        wait_for(1).await;
        assert_eq!(*lock(&host.calls), ["request_exit"]);
        // The question was answered with Keep Ghost open.
        quit.keep_running();
        send("HUP");
        wait_for(2).await;
        assert_eq!(*lock(&host.calls), ["request_exit", "request_exit"]);
        send("INT");
        timeout(Duration::from_secs(5), task)
            .await
            .expect("the listener ends after a hard exit")
            .expect("join");
        assert_eq!(
            *lock(&host.calls),
            [
                "request_exit",
                "request_exit",
                "kill_now",
                "close_store_now",
                "exit_now 130"
            ]
        );
    });
}
