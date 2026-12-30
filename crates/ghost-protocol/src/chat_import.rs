//! Bringing a person's older chats into Ghost from the agents' own records (docs/chat-import.md):
//! what was found, folder by folder, what is taken, and how it went.
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::Millis;

/// Where it stands. Sent to the window whenever it changes, so it stays small: what was found is
/// asked for ([`ChatImportFound`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportStatus {
    /// Grows with every change: a late answer never replaces a newer one.
    pub revision: u32,
    pub step: ChatImportStep,
    /// The last chats that came in, while they can still be removed together.
    pub last: Option<ChatImportVisit>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatImportStep {
    /// Nothing was looked at yet. Nothing is, before the person asks.
    #[default]
    Idle,
    /// Going through the agents' folders.
    Looking {
        /// Sessions looked at so far.
        files: u32,
        /// Chats found among them.
        chats: u32,
        /// The agent whose own command is being asked, by agent id.
        asking: Option<String>,
    },
    /// Looked through; [`ChatImportFound`] says what there is.
    Ready {
        chats: u32,
    },
    Bringing {
        done: u32,
        total: u32,
        /// The person stopped it, and the chat in hand is still being finished.
        stopping: bool,
    },
    Done {
        result: ChatImportResult,
    },
    /// The last visit's chats are being taken away again.
    Removing {
        done: u32,
        total: u32,
    },
}

/// What was found, without the chats themselves ([`ChatImportPage`]).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportFound {
    /// The folders with the newest chat first; the gone and the temporary ones come last.
    pub folders: Vec<ChatImportFolder>,
    /// Agents that only answer for their chats themselves: each is asked when the person says so.
    pub ask: Vec<ChatImportAsk>,
    /// Agents on this computer whose chats nobody but they can read, by agent id.
    pub closed: Vec<String>,
    /// Sessions left out because Ghost has them or started them itself.
    pub known: u32,
    /// Session files that could not be read.
    pub unreadable: u32,
    /// There were more sessions than one look goes through: the newest are here.
    pub more: bool,
}

/// One folder agents were used in, with every chat that belongs to it (a repository's worktrees
/// belong to the repository).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportFolder {
    /// Names the folder in the other commands. The path as it is stored.
    pub key: String,
    pub name: String,
    pub path: String,
    pub place: ChatImportPlace,
    pub chats: u32,
    #[specta(type = specta_typescript::Number)]
    pub first_at: Millis,
    #[specta(type = specta_typescript::Number)]
    pub last_at: Millis,
    /// The agents that worked in it, by agent id, the busiest first.
    pub agents: Vec<String>,
    /// The project in Ghost that has this folder already, by name.
    pub project: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ChatImportPlace {
    Here,
    /// The folder is no longer on this computer.
    Gone,
    /// In a folder the system empties by itself.
    Temporary,
}

/// An agent that keeps its chats where only its own command can read them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportAsk {
    /// By agent id.
    pub agent: String,
    pub answer: ChatImportAnswer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ChatImportAnswer {
    NotAsked,
    /// It answered; its chats are among the folders.
    Asked,
    /// It gave no answer that could be read.
    Failed,
}

/// Some of a folder's chats, the newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportPage {
    pub chats: Vec<ChatImportChat>,
    /// How many the folder has.
    pub total: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportChat {
    /// Names the chat in a pick: the agent and its session.
    pub key: String,
    /// By agent id.
    pub agent: String,
    /// The agent's own title, else the first words.
    pub title: String,
    #[specta(type = specta_typescript::Number)]
    pub last_at: Millis,
    /// The worktree it ran in, by name, when that is not the folder itself.
    pub worktree: Option<String>,
}

/// What to bring in from one folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportPick {
    pub folder: String,
    /// Every chat but those in `chats`; otherwise only those in `chats`.
    pub all: bool,
    pub chats: Vec<String>,
}

/// How bringing them in ended.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportResult {
    /// Chats that are in Ghost now.
    pub brought: u32,
    /// Those of them with something their file held that could not be read.
    pub partly: u32,
    /// Chats that did not come, by reason.
    pub left: Vec<ChatImportLeft>,
    /// The person stopped it: chats that were not reached.
    pub stopped: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportLeft {
    pub reason: ChatImportReason,
    pub chats: u32,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "snake_case")]
pub enum ChatImportReason {
    /// The agent's file was no longer there.
    Gone,
    /// The agent's file is damaged, or of a kind Ghost does not know.
    Unreadable,
    /// Nobody said anything in it.
    Empty,
    /// The agent's own command gave no answer.
    NoAnswer,
    /// Ghost could not save it.
    NotSaved,
}

/// One time chats were brought in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportVisit {
    pub id: String,
    #[specta(type = specta_typescript::Number)]
    pub at: Millis,
    /// Its chats that nobody went on with: what removing them takes away.
    pub chats: u32,
}

/// What removing the last visit's chats did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImportRemoved {
    pub removed: u32,
    /// Chats somebody went on with, or that are in use: they stay.
    pub kept: u32,
}
