//! What is chosen for a chat before its agent runs.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::session::{ConfigValue, SessionLists};

/// What somebody chose for a chat that does not exist yet, or whose agent never started. What is not
/// here follows the project's and Settings' defaults, and after those the agent's own.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct StartChoices {
    /// By option id: the model, the thinking level, the speed and the agent's other options.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[specta(optional)]
    pub options: BTreeMap<String, ConfigValue>,
    /// One of the access choices the lists showed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub access: Option<String>,
    /// One of the working modes the lists showed (Plan).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub workflow: Option<String>,
}

impl StartChoices {
    pub fn is_empty(&self) -> bool {
        self == &StartChoices::default()
    }
}

/// What a new chat of one agent would show and start with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct NewChatLists {
    /// The lists an open chat has, standing at what this one would start with.
    pub lists: SessionLists,
    /// Whether the agent's models are known. Until then the lists have no options.
    pub known: bool,
    /// Whether the agent can say what it offers before it ever had a chat.
    pub can_ask: bool,
}
