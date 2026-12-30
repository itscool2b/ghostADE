//! Side chats are private question threads owned by an ordinary chat. Their ids cannot be used
//! to open regular sessions or grant extra permissions.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::Millis;

/// Who answers in a side chat, and how. A part that is `None` is as the agent has it by itself.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SideChoice {
    pub agent_id: String,
    #[serde(default)]
    pub model: Option<String>,
    /// The thinking level.
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub speed: Option<String>,
}

/// One side chat of a chat, as its small menu lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SideChat {
    pub chat_id: String,
    /// The chat it is about.
    pub about: String,
    /// The first line of its first question.
    pub title: Option<String>,
    pub created_at: Millis,
    /// When it was last asked something.
    pub updated_at: Millis,
    pub choice: SideChoice,
}

/// An agent that has a lock and so may answer in side chats (docs/side-chat.md, "The lock").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SideAsker {
    pub agent_id: String,
    pub name: String,
    /// It can answer here and now.
    pub ready: bool,
    /// Why it cannot, as a sentence.
    pub reason: Option<String>,
    pub models: Vec<crate::session::ConfigChoice>,
    pub levels: std::collections::BTreeMap<String, Vec<crate::session::ConfigChoice>>,
    pub speeds: std::collections::BTreeMap<String, Vec<crate::session::ConfigChoice>>,
}

/// What the pane beside a chat shows before anything is asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SideChats {
    pub about: String,
    /// The one asked last first.
    pub chats: Vec<SideChat>,
    /// Every agent with a lock, those that can answer first.
    pub askers: Vec<SideAsker>,
    /// What a new side chat asks: what the person chose last, else Ghost's own pick for this chat.
    /// `None` while no agent with a lock can answer on this computer.
    pub choice: Option<SideChoice>,
}

/// "Did it do what it said?": Ghost collects what a turn really changed and ran, and the asker
/// holds it against what the agent says.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SideCheck {
    /// The turn to check; `None`: the newest one that ended.
    #[serde(default)]
    pub turn_id: Option<String>,
}

/// One question about a chat.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SideAsk {
    /// The chat it is about.
    pub about: String,
    /// The side chat to go on in. `None` starts another, which exists from this question on.
    #[serde(default)]
    pub side_chat_id: Option<String>,
    pub question: String,
    /// Who answers from this question on. `None`: whoever this side chat asks already.
    #[serde(default)]
    pub choice: Option<SideChoice>,
    #[serde(default)]
    pub check: Option<SideCheck>,
}

/// A completed question in a private side conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SideExchange {
    pub question: String,
    pub answer: SideAnswer,
}

/// What was answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SideAnswer {
    pub side_chat_id: String,
    pub prompt_id: String,
    pub agent_id: String,
    pub text: String,
}
