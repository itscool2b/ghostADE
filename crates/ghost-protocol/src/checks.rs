//! A project's own checks (docs/checks.md): commands the person added, which Ghost runs by itself
//! after a turn that changed files, and what came out of them.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::Millis;

/// The most checks a project has.
pub const MAX_CHECKS: usize = 6;
/// How long a check may run unless the person says otherwise, and the most they may say.
pub const LIMIT_MINUTES: u32 = 10;
pub const MAX_LIMIT_MINUTES: u32 = 240;
/// The most times a failure goes back to the agent by itself.
pub const MAX_SEND_BACK: u32 = 5;
pub const MAX_NAME_CHARS: usize = 40;
pub const MAX_COMMAND_BYTES: usize = 4 * 1024;

/// How a check stands, and a whole run of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CheckState {
    /// Another run in this folder goes first, or enough run elsewhere.
    Waiting,
    Running,
    Passed,
    Failed,
    /// It ran longer than it may, so Ghost ended it.
    TimedOut,
    Stopped,
}

impl CheckState {
    pub const fn word(self) -> &'static str {
        match self {
            CheckState::Waiting => "waiting",
            CheckState::Running => "running",
            CheckState::Passed => "passed",
            CheckState::Failed => "failed",
            CheckState::TimedOut => "timed_out",
            CheckState::Stopped => "stopped",
        }
    }

    /// The state a stored word names; an unknown one says nothing about the code.
    pub fn of(word: &str) -> CheckState {
        match word {
            "waiting" => CheckState::Waiting,
            "running" => CheckState::Running,
            "passed" => CheckState::Passed,
            "failed" => CheckState::Failed,
            "timed_out" => CheckState::TimedOut,
            _ => CheckState::Stopped,
        }
    }

    /// Whether it goes on, or will.
    pub const fn open(self) -> bool {
        matches!(self, CheckState::Waiting | CheckState::Running)
    }

    /// Whether it says that something is wrong with the code.
    pub const fn wrong(self) -> bool {
        matches!(self, CheckState::Failed | CheckState::TimedOut)
    }
}

/// Why a run was stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CheckStop {
    /// The person stopped it, or the chat it belongs to went away.
    Person,
    /// The files changed again, so what it would have said is worth nothing.
    Changed,
    /// Ghost closed.
    Closed,
    /// Its folder was moved, removed or put back.
    Folder,
    /// It could not begin.
    Start,
    /// A command of it runs something else than the person knows, so it waits for them.
    Command,
}

impl CheckStop {
    pub const fn word(self) -> &'static str {
        match self {
            CheckStop::Person => "person",
            CheckStop::Changed => "changed",
            CheckStop::Closed => "closed",
            CheckStop::Folder => "folder",
            CheckStop::Start => "start",
            CheckStop::Command => "command",
        }
    }

    pub fn of(word: &str) -> CheckStop {
        match word {
            "changed" => CheckStop::Changed,
            "closed" => CheckStop::Closed,
            "folder" => CheckStop::Folder,
            "start" => CheckStop::Start,
            "command" => CheckStop::Command,
            _ => CheckStop::Person,
        }
    }
}

/// What began a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CheckCause {
    /// A turn that changed files.
    Turn,
    /// The person pressed Run.
    Person,
    /// An agent, a bot or a phone asked for it.
    Asked,
}

impl CheckCause {
    pub const fn word(self) -> &'static str {
        match self {
            CheckCause::Turn => "turn",
            CheckCause::Person => "person",
            CheckCause::Asked => "asked",
        }
    }

    pub fn of(word: &str) -> CheckCause {
        match word {
            "turn" => CheckCause::Turn,
            "asked" => CheckCause::Asked,
            _ => CheckCause::Person,
        }
    }
}

/// One check of a project, as the person wrote it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ProjectCheck {
    pub id: String,
    pub name: String,
    pub command: String,
    pub limit_minutes: u32,
    /// It runs by itself after a turn that changed files. Off: only when it is asked for.
    pub automatic: bool,
    /// The project's folder it runs in; a chat in a worktree of that folder runs it there.
    pub folder_id: String,
    pub folder: String,
    /// What it said the last time it ran to its end, in a chat or from the project's page.
    pub last: Option<CheckLast>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CheckLast {
    pub state: CheckState,
    pub exit_code: Option<i32>,
    pub started_at: Millis,
    pub ended_at: Millis,
    /// The chat it ran for, if any.
    pub chat_id: Option<String>,
}

/// A check as it is added or changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CheckInput {
    /// The one to change; without it a new one is added.
    pub id: Option<String>,
    pub name: String,
    pub command: String,
    pub limit_minutes: u32,
    pub automatic: bool,
    /// The project's folder it runs in; without it the project's first.
    pub folder_id: Option<String>,
}

/// A command a project's own files name. Nothing runs before the person adds it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CheckSuggestion {
    pub name: String,
    pub command: String,
    pub folder_id: String,
    pub folder: String,
    /// The file that names it: `package.json`.
    pub from: String,
    /// What the command runs, where that file says it: the text of the script it names.
    pub runs: Option<String>,
}

/// A project's checks as its page shows them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ProjectChecks {
    pub project_id: String,
    pub checks: Vec<ProjectCheck>,
    /// What the project's files name that is not a check yet.
    pub suggestions: Vec<CheckSuggestion>,
    /// How often a failure goes back to the agent by itself. None: the person is told.
    pub send_back: u32,
    /// The newest run from the project's page, in no chat.
    pub run: Option<CheckRun>,
    pub max_checks: u32,
    pub max_send_back: u32,
    pub limit_minutes: u32,
    pub max_limit_minutes: u32,
}

/// One run of a project's checks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CheckRun {
    pub id: String,
    pub project_id: String,
    /// The chat it ran for, and the turn it stands under. A run from the project's page has none.
    pub chat_id: Option<String>,
    pub turn_id: Option<String>,
    pub cause: CheckCause,
    pub state: CheckState,
    /// Why it was stopped.
    pub reason: Option<CheckStop>,
    /// Something the person should know about it, as a sentence.
    pub note: Option<String>,
    /// What changed, for a run that waits for the person because of it ([`Self::asks`]).
    pub changed: Option<CheckChanged>,
    pub results: Vec<CheckResult>,
    /// How often this failure's line of tries was sent back already, this one included.
    pub tries: u32,
    /// How often the project sent a failure back when this ran.
    pub most: u32,
    /// Its failure went back to the agent.
    pub sent: bool,
    /// It failed and nobody else will act on it: the person is needed.
    pub needs: bool,
    /// There is a picture of the project's page as it was after the run, this large. The picture
    /// itself is asked for by the run.
    pub picture: Option<CheckPicture>,
    pub started_at: Millis,
    pub ended_at: Option<Millis>,
}

impl CheckRun {
    /// Nothing began, because what the commands run may have changed: the person looks at the change
    /// and runs the checks, or leaves it.
    pub fn asks(&self) -> bool {
        self.state == CheckState::Stopped && self.reason == Some(CheckStop::Command)
    }

    /// Whether a list of chats says something about it: it goes on, found something wrong or asks.
    pub fn stands(&self) -> bool {
        self.state.open() || self.state.wrong() || self.asks()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CheckPicture {
    pub width: u32,
    pub height: u32,
}

/// One check in a run, with its words as they were then.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CheckResult {
    pub check_id: String,
    pub name: String,
    pub command: String,
    pub limit_minutes: u32,
    pub state: CheckState,
    pub exit_code: Option<i32>,
    /// Its terminal in the chat's terminal pane, while Ghost still has it.
    pub terminal_id: Option<String>,
    pub started_at: Option<Millis>,
    pub ended_at: Option<Millis>,
}

/// The files that can decide what a project's checks run, and are others than the person knows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CheckChanged {
    /// Whether these inputs changed during the turn that requested this run.
    #[serde(default)]
    pub by_turn: bool,
    /// None when nobody can say which they are.
    pub parts: Vec<CheckPart>,
    /// So many more changed than are listed.
    pub more: u32,
}

/// A file, or a part of a package.json or a composer.json.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CheckPart {
    /// What it is: `Makefile`, `package.json, script test`.
    pub what: String,
    /// The text of a script as it was and as it is; none where there was none, or is none any more.
    /// Of a whole file only its name is told.
    pub was: Option<String>,
    pub now: Option<String>,
}

/// A run began, went on or ended, or a project's checks changed (then without a run).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChecksChange {
    pub project_id: String,
    pub run: Option<CheckRun>,
}
