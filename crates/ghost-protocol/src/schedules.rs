//! Schedules (docs/automations.md): work that starts by itself at a time. The person writes what to
//! do, chooses the agent, the place and when, on the Automations page; Ghost's core decides when one
//! is due, what it may do and when it stops by itself.

use crate::{Autonomy, Millis};
use serde::{Deserialize, Serialize};
use specta::Type;

/// What nobody can raise, the person included: a schedule starts agents while nobody looks.
pub mod limits {
    use crate::Millis;

    /// Schedules a profile keeps.
    pub const SCHEDULES: u32 = 30;
    /// Runs one schedule starts in any 24 hours, those started by hand included.
    pub const RUNS_A_DAY: u32 = 20;
    /// Runs that work at the same time, of all schedules together.
    pub const AT_ONCE: u32 = 3;
    /// Runs in a row that failed before a schedule switches itself off.
    pub const FAILURES: u32 = 3;
    /// The shortest time between two starts, in minutes.
    pub const EVERY_LEAST: u32 = 15;
    /// The longest, in minutes: a week.
    pub const EVERY_MOST: u32 = 7 * 24 * 60;
    pub const NAME_CHARS: usize = 80;
    pub const MESSAGE_BYTES: usize = 32 * 1024;
    /// A day, in milliseconds: how late a run may still start, and what `RUNS_A_DAY` counts over.
    pub const DAY: Millis = 24 * 60 * 60 * 1000;
}

/// When a schedule starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ScheduleWhen {
    /// At a time of this computer's own clock, on these days: 0 is Monday, 6 is Sunday.
    At { hour: u8, minute: u8, days: Vec<u8> },
    /// So many minutes after it last started.
    Every { minutes: u32 },
}

/// Where a schedule's work goes on.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleChat {
    /// A new chat each time.
    #[default]
    New,
    /// The same chat each time. Its queue holds the message while the chat is busy.
    Same,
}

/// A schedule as the person writes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ScheduleInput {
    /// The one to change. None makes a new one.
    pub id: Option<String>,
    /// Empty: the message's first line.
    pub name: String,
    pub message: String,
    /// The project folder it works in. None: a chat without a folder.
    pub folder_id: Option<String>,
    pub agent_id: String,
    /// None: the model a new chat starts with. Likewise the thinking level.
    pub model: Option<String>,
    pub effort: Option<String>,
    /// None: what the person chose for new chats, but never full access. A schedule only gets that
    /// where it was chosen for this schedule.
    pub access: Option<Autonomy>,
    pub when: ScheduleWhen,
    pub chat: ScheduleChat,
    /// In a worktree of its own, for a project with Git.
    pub worktree: bool,
}

/// How a run stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleRunState {
    /// Its chat is being made ready.
    Starting,
    /// Its message waits in its chat's queue.
    Queued,
    Working,
    /// The agent asked something only the person can answer.
    NeedsYou,
    Done,
    Failed,
    /// Somebody stopped it, or Ghost closed while it worked.
    Stopped,
}

impl ScheduleRunState {
    /// Whether it is over.
    pub const fn over(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Stopped)
    }
}

/// One start of a schedule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ScheduleRun {
    pub id: String,
    /// The time it was due at, or was asked for by hand.
    pub due_at: Millis,
    pub started_at: Millis,
    pub ended_at: Option<Millis>,
    pub by_hand: bool,
    /// The chat it works in. None before there is one, and once that chat is deleted.
    pub chat_id: Option<String>,
    pub state: ScheduleRunState,
    /// Why it failed, in a sentence.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleSkipReason {
    /// The computer slept or Ghost was closed, for more than a day.
    Missed,
    /// Its last run had not ended.
    Busy,
}

/// A time it was due at and did not run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ScheduleSkip {
    pub at: Millis,
    pub why: ScheduleSkipReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleStopReason {
    /// Its last three runs failed.
    Failed,
    /// Its project, or its folder there, was removed.
    Project,
    /// Its agent is not on this computer any more.
    Agent,
}

/// Why Ghost switched a schedule off by itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ScheduleStop {
    pub why: ScheduleStopReason,
    pub at: Millis,
    /// The whole of it in words for the person.
    pub text: String,
    /// The person has not seen the page since.
    pub unseen: bool,
}

/// Why one that is due has not started yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleWait {
    /// As many work as may at the same time. It starts when one of them ends.
    Others,
    /// The chat it goes on in works with other access than the schedule has, which cannot change
    /// before that ends.
    Chat,
}

/// One schedule, as its row and its form show it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Schedule {
    pub id: String,
    pub name: String,
    pub message: String,
    /// None of the project, nor of the folder in it: chats without a folder.
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub folder_id: Option<String>,
    pub folder_name: Option<String>,
    pub agent_id: String,
    pub agent_name: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub access: Autonomy,
    pub when: ScheduleWhen,
    pub chat: ScheduleChat,
    pub worktree: bool,
    pub enabled: bool,
    /// When it starts next. None while it is off.
    pub next_at: Option<Millis>,
    /// It is due and waits.
    pub waiting: Option<ScheduleWait>,
    pub last: Option<ScheduleRun>,
    /// The last time it was due and did not run, when that was after its last run.
    pub skipped: Option<ScheduleSkip>,
    pub stopped: Option<ScheduleStop>,
    pub created_at: Millis,
    pub updated_at: Millis,
}

/// Every schedule of the profile, oldest first, and what holds for all of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ScheduleList {
    pub schedules: Vec<Schedule>,
    /// How many there may be.
    pub most: u32,
    /// Runs one starts in any 24 hours.
    pub runs_a_day: u32,
    /// Runs that work at the same time.
    pub at_once: u32,
    /// This Ghost can start a chat without a folder, so a schedule needs no project.
    pub without_folder: bool,
}

/// What a schedule would do, asked while it is still being written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SchedulePreview {
    /// When it would start. None for no day at all.
    pub next_at: Option<Millis>,
    /// It would start more often than `limits::RUNS_A_DAY` allows, so it rests in between.
    pub rests: bool,
    /// Its folder is a Git repository, so it can have a worktree of its own.
    pub git: bool,
    /// The access levels its agent has: all of them while it has not said.
    pub access: Vec<Autonomy>,
}

/// A schedule switched itself off. Said once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ScheduleStopped {
    pub id: String,
    pub name: String,
    pub text: String,
    /// The chat of its last run, to look at.
    pub chat_id: Option<String>,
}

/// Something about the schedules changed: read the list again.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SchedulesChanged {
    pub stopped: Option<ScheduleStopped>,
}
