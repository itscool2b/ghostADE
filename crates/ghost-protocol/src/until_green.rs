//! A chat that keeps working on its pull request until it is green (docs/until-green.md).

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::Millis;
use crate::lenient::lenient_enum;

lenient_enum! {
    /// How far a chat is with its pull request.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
    #[serde(rename_all = "snake_case")]
    pub enum UntilGreenState {
        /// Ghost looks at the pull request every few minutes.
        Watching = "watching",
        /// The agent works on what failed.
        Working = "working",
        /// Nothing is left to do: it is green, or merged.
        Done = "done",
        /// Ghost stopped before that; the sentence with it says why.
        Stopped = "stopped",
    }
    fallback = Stopped;
}

/// The pull request a chat keeps working on, or kept working on last.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct UntilGreen {
    /// `owner/name`.
    pub repository: String,
    pub number: u64,
    pub url: String,
    /// The branch Ghost pushes to: this one and no other.
    pub branch: String,
    pub state: UntilGreenState,
    /// How often the agent was handed what failed, and how often it may be.
    pub tries: u32,
    pub most: u32,
    /// What Ghost saw last, or why it ended: a sentence.
    #[serde(default)]
    pub says: Option<String>,
    pub updated_at: Millis,
}

/// A chat and its pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatUntilGreen {
    pub chat_id: String,
    pub until_green: UntilGreen,
}
