//! A desktop request for two or three separate agents working on the same task.
use crate::{changes::ChangesSnapshot, session::ChatSummary, start::StartChoices};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Serialize, Deserialize, Type)]
pub struct SeveralAgent {
    pub agent_id: String,
    #[serde(default)]
    pub start: StartChoices,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, Type)]
pub struct SeveralTask {
    pub folder_id: Option<String>,
    pub start_branch: Option<String>,
    pub agents: Vec<SeveralAgent>,
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SeveralAction {
    Send { text: String },
    Compare,
    Keep { chat_id: String },
    KeepAll,
    Undo,
}

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
pub struct SeveralComparison {
    pub changes: Option<ChangesSnapshot>,
    pub checks: Vec<String>,
    pub answer: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, Type)]
pub struct SeveralReport {
    pub group_id: String,
    pub chats: Vec<ChatSummary>,
    pub refused: BTreeMap<String, String>,
    pub comparison: BTreeMap<String, SeveralComparison>,
}
