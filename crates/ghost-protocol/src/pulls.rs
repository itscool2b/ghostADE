//! The pull requests and issues of the person's projects, as their page shows them
//! (docs/pull-requests.md).
//!
//! Strangers write most of what stands here: a title, a label, a name. It arrives as plain text,
//! already cut and without anything that could hide or reorder it, to be shown and nothing else.
//! Every address is one Ghost made itself, from a repository and a number it checked.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::Millis;
use crate::workspace::IssueRef;

/// Why GitHub or Linear had nothing to say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AskTrouble {
    /// GitHub CLI is not on this computer.
    NoProgram,
    /// GitHub CLI is not signed in, or Linear refuses the key.
    SignedOut,
    /// No project here has a repository on GitHub.
    NoRepository,
    /// This sign-in may not see it, or it is not there.
    NoAccess,
    /// Asked too often. `AskProblem::until` says when it may be asked again.
    RateLimited,
    Offline,
    /// Anything else: a fault on the other side, an answer Ghost does not know.
    Failed,
}

/// What went wrong and what to do about it, as a sentence to show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AskProblem {
    pub kind: AskTrouble,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub until: Option<Millis>,
}

/// How far an ask that is under way has come.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Asking {
    pub done: u32,
    pub of: u32,
}

/// A repository on GitHub that a project here works in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AskedRepository {
    /// `owner/repository`.
    pub name: String,
    pub project_ids: Vec<String>,
    /// When it last answered; `None` when it never did.
    pub asked_at: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub problem: Option<AskProblem>,
    /// How many are open in all, and how many of them are listed.
    pub open: u32,
    pub listed: u32,
}

/// What a pull request asks of the person, which is how the page is ordered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PullGroup {
    NeedsYou,
    Working,
    Waiting,
    Drafts,
    /// Merged or closed in the last seven days.
    Done,
}

/// Why a pull request stands in its group, the weightiest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PullReason {
    /// Its chat waits for an answer.
    ChatAsks,
    /// It cannot be merged as it is.
    Conflicts,
    ChangesAsked,
    ChecksFailed,
    /// The person's own review is wanted.
    ReviewAsked,
    /// Nothing stands in the way of merging it.
    Ready,
    /// Its repository wants the branch brought up to date first.
    Behind,
    /// Its chat's agent is at work.
    AgentAtWork,
    /// Ghost keeps its chat on it until its checks pass.
    KeptGreen,
    ChecksRunning,
    /// GitHub has not worked out yet whether it can be merged.
    Unsettled,
    /// Somebody else's review is wanted.
    ReviewWaiting,
    /// The repository's own rules hold it.
    Blocked,
    Merged,
    Closed,
}

/// How a pull request's checks stand. Those that were skipped count as passed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct PullChecks {
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub running: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PullReview {
    /// Nobody asked for one and nobody gave one.
    #[default]
    None,
    Required,
    Approved,
    ChangesAsked,
}

/// The chat that works on a pull request or an issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct WorkChat {
    pub id: String,
    pub title: Option<String>,
    /// Its agent is at work.
    pub working: bool,
    /// It waits for the person's answer.
    pub asks: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct PullRow {
    /// `owner/repository`, where it would be merged.
    pub repository: String,
    pub number: u32,
    pub title: String,
    pub url: String,
    pub author: String,
    /// The person opened it, or a chat here works on its branch.
    pub mine: bool,
    pub branch: String,
    pub base: String,
    /// Its branch is in somebody else's repository: Ghost reads it and never pushes to it.
    pub fork: bool,
    pub group: PullGroup,
    pub reasons: Vec<PullReason>,
    /// `None` until GitHub said how its checks stand.
    pub checks: Option<PullChecks>,
    pub review: PullReview,
    pub opened_at: Millis,
    /// When it was merged or closed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub ended_at: Option<Millis>,
    pub project_ids: Vec<String>,
    pub chat: Option<WorkChat>,
}

/// The page's first tab: what is known now, and what is being asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct PullsPage {
    pub pulls: Vec<PullRow>,
    pub repositories: Vec<AskedRepository>,
    /// What kept every repository from being asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub problem: Option<AskProblem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub asking: Option<Asking>,
    /// When GitHub last answered for any of them.
    pub asked_at: Option<Millis>,
}

/// An issue as its row shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct IssueRow {
    pub issue: IssueRef,
    /// The repository, or the team in Linear.
    pub place: String,
    pub author: String,
    pub labels: Vec<String>,
    /// Assigned to the person.
    pub assigned: bool,
    pub opened_at: Millis,
    pub updated_at: Millis,
    /// The projects whose repository it is in; none for one from Linear.
    pub project_ids: Vec<String>,
    /// The newest chat started from it.
    pub chat: Option<WorkChat>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearTeam {
    pub id: String,
    pub name: String,
}

/// Linear, once the person gave a key. The key itself never comes back.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearState {
    /// The workspace the key opens; `None` without a key.
    pub workspace: Option<String>,
    /// Whose key it is, as Linear names them.
    pub person: Option<String>,
    pub teams: Vec<LinearTeam>,
    /// The team whose issues are listed; `None` lists those assigned to the person.
    pub team: Option<String>,
    /// There are more issues than are listed.
    pub more: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub problem: Option<AskProblem>,
    /// Why a key cannot be kept on this computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub unavailable: Option<String>,
}

/// The page's second tab.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct IssuesPage {
    pub issues: Vec<IssueRow>,
    pub repositories: Vec<AskedRepository>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub problem: Option<AskProblem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub asking: Option<Asking>,
    pub asked_at: Option<Millis>,
    pub linear: LinearState,
}

/// The two halves of the page, asked apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PullsTab {
    Pulls,
    Issues,
}

/// Said to the window when more is known than before, so an open page reads again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct PullsChanged {
    pub tab: PullsTab,
}

/// What came of searching for an issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct IssueSearch {
    pub issues: Vec<IssueRow>,
    /// What one of the two could not say; what the other said is still here.
    pub problems: Vec<AskProblem>,
}

/// An issue or a pull request to give an agent. The window says which one; the computer reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct IssuePick {
    /// `github` or `linear`.
    pub source: String,
    /// `owner/repository#12` or `ENG-12`.
    pub key: String,
    /// As its row showed it, for the chip. The agent is given what the computer read.
    #[serde(default)]
    pub title: String,
    /// It is a pull request.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub pull: bool,
}

/// Everything an agent is given of an issue or a pull request, for the person to read first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct IssueText {
    pub issue: IssueRef,
    pub author: String,
    pub opened_at: Millis,
    /// What it says and what was said about it, as plain text.
    pub text: String,
    /// Some of it was left out because it is long.
    pub cut: bool,
    /// How many comments were left out because whoever wrote them has no say there.
    pub others: u32,
}

/// Where a chat on an issue or a pull request starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct IssueChatStart {
    pub project_id: String,
    pub folder_id: String,
    /// The pull request's; empty for an issue, whose chat gets a branch of its own.
    pub branch: String,
    /// Somebody else's repository: the chat reads and reviews, on a branch of its own.
    pub fork: bool,
    /// The project folder is on that branch already, so the chat works there.
    pub in_folder: bool,
}
