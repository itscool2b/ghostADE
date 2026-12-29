//! Whether the window still answers, and what its thread was doing when it did not.
//!
//! Everything a person sees of Ghost goes through one thread: the window, its menus, the browser's
//! pages and every message the app's own page sends. Whatever waits there holds all of it up, and
//! after five seconds Windows calls Ghost frozen and offers to end it. So what may wait runs
//! elsewhere: [`ON_THE_WINDOW`] names the commands that run there, and a test refuses any other.
//!
//! What is left is watched. A thread of its own asks the window's for a sign about once a second.
//! When none comes for two seconds, Ghost's log says so at once, for a person may end Ghost a moment
//! later: what the window's thread was doing, and what saving was. It says once more when the window
//! answers again. The time is counted in the watch's own rounds and not taken from the clock, since a
//! computer that slept was not frozen.
//!
//! What the window's thread does is known by its name in this program, where Ghost gave it one: a
//! command's ([`marked`]), and that of anything else sent there ([`on_window`], [`doing`]).

use std::sync::Mutex;
use std::sync::mpsc::{RecvTimeoutError, sync_channel};
use std::time::Duration;

use ghost_core::journal;
use tauri::ipc::Invoke;
use tauri::{AppHandle, Manager as _, Wry};

use crate::state::AppState;
use crate::sync::lock;
use crate::window::MAIN_WINDOW;

/// The commands that run on the window's own thread: every one written as a plain function under
/// `#[tauri::command]`. Each takes a short lock at most, or its place among the others matters (what
/// is typed into a terminal). None reads or writes a file, or waits for a lock that somebody holds
/// while they do, or for another program: such a command is `#[tauri::command(async)]`, or an
/// `async fn`.
pub const ON_THE_WINDOW: &[&str] = &[
    "agent_terminal_stop",
    "agent_terminal_write",
    "agent_terminals",
    "agent_update_output",
    "app_update_status",
    "cancel_demo_stream",
    "chat_detach",
    "chat_terminal_ended",
    "chat_terminal_reserve",
    "dictation_cancel",
    "dictation_larger_cancel",
    "dictation_start",
    "dictation_stop",
    "env_refresh",
    "env_status",
    "instructions_cancel",
    "legal_published",
    "look_settled",
    "project_terminal_reserve",
    "remote_local_program",
    "shell_take_navigation",
    "smoke_report",
    "speech_prepare",
    "speech_speak",
    "speech_stop",
    "start_demo_stream",
    "status_subscribe",
    "storage_status",
    "terminal_close",
    "terminal_reserve",
    "terminal_resize",
    "terminal_write",
    "window_ready",
];

/// Any other command: the window's thread only hands it on.
const HANDS_ON: &str = "command";
/// Nothing of Ghost's: the system, or the engine that draws the pages.
const NOTHING: &str = "nothing_of_ours";

/// What the window's thread is doing now.
static DOING: Mutex<&'static str> = Mutex::new(NOTHING);

/// The window's thread does something until this is dropped.
#[must_use = "it ends when this is dropped"]
pub struct Doing(&'static str);

/// Marks what the window's thread does from here on. Only that thread calls it.
pub fn doing(what: &'static str) -> Doing {
    Doing(std::mem::replace(&mut *lock(&DOING), what))
}

impl Drop for Doing {
    fn drop(&mut self) {
        *lock(&DOING) = self.0;
    }
}

/// Has the window's thread do `work` when its turn comes. `what` is its name in Ghost's log. The one
/// way there in this program, so that nothing runs there without one.
pub fn on_window(
    app: &AppHandle,
    what: &'static str,
    work: impl FnOnce() + Send + 'static,
) -> tauri::Result<()> {
    app.run_on_main_thread(move || {
        let _doing = doing(what);
        work();
    })
}

/// The page's commands, each under its own name for as long as it holds the window's thread.
pub fn marked(
    commands: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let _doing = doing(name(invoke.message.command()));
        commands(invoke)
    }
}

fn name(command: &str) -> &'static str {
    ON_THE_WINDOW
        .iter()
        .find(|known| **known == command)
        .copied()
        .unwrap_or(HANDS_ON)
}

/// One round of waiting for a sign.
const ROUND: Duration = Duration::from_millis(500);
/// The window does not answer when this many rounds brought no sign: two seconds.
const SILENT_AFTER: u32 = 4;
/// From one sign to the next question, while the person sees the window and while nobody does.
const WHILE_SEEN: Duration = Duration::from_secs(1);
const WHILE_HIDDEN: Duration = Duration::from_secs(10);

/// One question to the window's thread, and what came of it so far.
#[derive(Debug, Default)]
struct Question {
    rounds: u32,
}

/// What a round brought.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Round {
    /// Nothing worth a word yet.
    Wait,
    /// The window has not answered for too long. Said once.
    Silent,
    /// The sign. `after`: how long the window was silent, when that was said before.
    Answered { seen: bool, after: Option<Duration> },
    /// The window is gone, and nobody will answer any more.
    Over,
}

impl Question {
    /// `sign`: whether the person sees the window, which is what it answers with.
    fn round(&mut self, sign: Result<bool, RecvTimeoutError>) -> Round {
        match sign {
            Ok(seen) => Round::Answered {
                seen,
                after: (self.rounds >= SILENT_AFTER).then(|| ROUND * self.rounds),
            },
            Err(RecvTimeoutError::Timeout) => {
                self.rounds += 1;
                if self.rounds == SILENT_AFTER {
                    Round::Silent
                } else {
                    Round::Wait
                }
            }
            Err(RecvTimeoutError::Disconnected) => Round::Over,
        }
    }
}

/// Watches the window from now on, until the app ends.
pub fn start(app: AppHandle) {
    let watched = std::thread::Builder::new()
        .name("window-watch".into())
        .spawn(move || {
            while let Some(rest) = ask(&app) {
                std::thread::sleep(rest);
            }
        });
    if let Err(error) = watched {
        tracing::warn!(%error, "nobody watches whether the window answers");
    }
}

/// Asks the window's thread for one sign, waits for it however long it takes, and answers how long
/// to rest before the next. `None`: the app ends. Never more than one question at a time, so a window
/// that hangs is not given a pile of them.
fn ask(app: &AppHandle) -> Option<Duration> {
    let (answer, sign) = sync_channel(1);
    let window = app.clone();
    app.run_on_main_thread(move || {
        let _ = answer.try_send(seen(&window));
    })
    .ok()?;
    let mut question = Question::default();
    loop {
        match question.round(sign.recv_timeout(ROUND)) {
            Round::Wait => {}
            Round::Silent => silent(app),
            Round::Answered { seen, after } => {
                if let Some(after) = after {
                    tracing::warn!(ms = after.as_millis(), "the window answers again");
                    journal::entry("window_back").took("ms", after).write();
                }
                return Some(if seen { WHILE_SEEN } else { WHILE_HIDDEN });
            }
            Round::Over => return None,
        }
    }
}

/// On the window's thread, where nothing of this waits.
fn seen(app: &AppHandle) -> bool {
    app.get_webview_window(MAIN_WINDOW).is_some_and(|window| {
        window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false)
    })
}

fn silent(app: &AppHandle) {
    let doing = *lock(&DOING);
    tracing::warn!(doing, "the window does not answer");
    let mut entry = journal::entry("window_silent")
        .took("ms", ROUND * SILENT_AFTER)
        .word("doing", doing);
    // Never waiting for the lock: it may be the very thing the window waits for.
    match app.try_state::<AppState>().map(|state| state.at_work()) {
        Some(Ok(Some((work, since)))) => {
            entry = entry.word("saving", work).took("saving_ms", since);
        }
        Some(Err(())) => entry = entry.yes("state_locked", true),
        Some(Ok(None)) | None => {}
    }
    entry.write();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    fn sources(dir: &Path, found: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("a source folder").flatten() {
            let path = entry.path();
            if path.is_dir() {
                sources(&path, found);
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                found.push(path);
            }
        }
    }

    /// Every source file of the app, with its text.
    fn code() -> Vec<(PathBuf, String)> {
        let mut found = Vec::new();
        sources(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut found,
        );
        assert!(found.len() > 50, "the sources are where they were");
        found
            .into_iter()
            .map(|path| {
                let text = std::fs::read_to_string(&path).expect("a source file");
                (path, text)
            })
            .collect()
    }

    /// The commands in `text` that run on the window's thread: plain functions whose attribute does
    /// not send them elsewhere.
    fn plain_commands(text: &str) -> Vec<String> {
        let mut plain = Vec::new();
        let mut lines = text.lines().map(str::trim);
        while let Some(line) = lines.next() {
            let Some(rest) = line.strip_prefix("#[tauri::command") else {
                continue;
            };
            let Some(function) = lines
                .by_ref()
                .find(|line| line.starts_with("pub ") || line.starts_with("fn "))
            else {
                continue;
            };
            if rest.contains("async") || function.contains("async fn ") {
                continue;
            }
            let name = function
                .split("fn ")
                .nth(1)
                .and_then(|rest| rest.split(['(', '<']).next())
                .expect("a command's name");
            plain.push(name.to_owned());
        }
        plain
    }

    #[test]
    fn only_what_never_waits_runs_on_the_windows_thread() {
        let mut plain: Vec<String> = code()
            .iter()
            // The examples below are none.
            .filter(|(path, _)| !path.ends_with("watchdog.rs"))
            .flat_map(|(_, text)| plain_commands(text))
            .collect();
        plain.sort();
        let mut listed = ON_THE_WINDOW.to_vec();
        listed.sort_unstable();
        assert_eq!(
            plain, listed,
            "a command that may wait for a file, a lock or another program is `#[tauri::command(async)]`"
        );
    }

    #[test]
    fn a_plain_command_is_told_from_one_that_runs_elsewhere() {
        let text = "
            #[tauri::command]
            #[specta::specta]
            pub fn waits_here(app: AppHandle) -> bool {
            /// Reads.
            #[tauri::command(async)]
            #[specta::specta]
            pub fn reads(app: AppHandle) {
            #[tauri::command]
            #[specta::specta]
            #[allow(clippy::too_many_arguments)]
            pub async fn asks(
            #[tauri::command(rename_all = \"snake_case\")]
            pub fn named() {}";
        assert_eq!(plain_commands(text), ["waits_here", "named"]);
    }

    #[test]
    fn nothing_is_sent_to_the_windows_thread_without_a_name() {
        let direct = concat!(".run_on_main", "_thread(");
        let senders: Vec<PathBuf> = code()
            .into_iter()
            .filter(|(_, text)| text.contains(direct))
            .map(|(path, _)| path)
            .collect();
        assert_eq!(senders.len(), 1, "send it with `on_window`: {senders:?}");
        assert!(senders[0].ends_with("watchdog.rs"));
    }

    #[test]
    fn what_the_window_does_is_known_by_its_innermost_name() {
        assert_eq!(*lock(&DOING), NOTHING);
        let outer = doing(name("terminal_write"));
        assert_eq!(*lock(&DOING), "terminal_write");
        {
            let _inner = doing("browser_place");
            assert_eq!(*lock(&DOING), "browser_place");
        }
        assert_eq!(*lock(&DOING), "terminal_write");
        drop(outer);
        assert_eq!(*lock(&DOING), NOTHING);
        // What the page sends is never written down as it came.
        assert_eq!(name("chat_send"), HANDS_ON);
        assert_eq!(name("C:\\Users\\ada"), HANDS_ON);
    }

    #[test]
    fn two_silent_seconds_are_said_once_and_their_end_as_well() {
        assert_eq!(ROUND * SILENT_AFTER, Duration::from_secs(2));
        let mut question = Question::default();
        let mut wait = || question.round(Err(RecvTimeoutError::Timeout));
        assert_eq!(
            [wait(), wait(), wait(), wait(), wait(), wait()],
            [
                Round::Wait,
                Round::Wait,
                Round::Wait,
                Round::Silent,
                Round::Wait,
                Round::Wait
            ]
        );
        assert_eq!(
            question.round(Ok(true)),
            Round::Answered {
                seen: true,
                after: Some(Duration::from_secs(3))
            }
        );
    }

    #[test]
    fn a_short_wait_is_nothing_to_speak_of() {
        let mut question = Question::default();
        for _ in 0..3 {
            assert_eq!(question.round(Err(RecvTimeoutError::Timeout)), Round::Wait);
        }
        assert_eq!(
            question.round(Ok(false)),
            Round::Answered {
                seen: false,
                after: None
            }
        );
    }

    #[test]
    fn the_watch_ends_with_the_window() {
        assert_eq!(
            Question::default().round(Err(RecvTimeoutError::Disconnected)),
            Round::Over
        );
    }
}
