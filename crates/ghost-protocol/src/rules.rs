//! Rules from the person's own chats (docs/instructions.md, "Rules from your chats"): what they
//! keep repeating, proposed as lines for their instruction files. Ghost looks only when the person
//! presses, and a proposal changes nothing until they add it.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::Millis;
use crate::lenient::lenient_enum;

/// How far back a look reads, in days.
pub const DAYS: i64 = 30;
/// How many proposals wait for an answer at most.
pub const MOST_OPEN: usize = 8;
/// The longest rule, in characters: one sentence, as it stands in the file.
pub const RULE_CHARS: usize = 300;

lenient_enum! {
    /// Why a rule wants a second look: with it agents may do more than now.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
    #[serde(rename_all = "snake_case")]
    pub enum RuleWidens {
        /// They stop asking the person first.
        Asking = "asking",
        /// They skip a test, a check or a review.
        Checks = "checks",
        /// They do what cannot be taken back, or what protects something is switched off.
        Harm = "harm",
        /// The agent that read the messages says so; how is for the person to see.
        More = "more",
    }
    fallback = More;
}

/// One of the person's own messages that a rule comes from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RuleMessage {
    pub chat_id: String,
    /// The chat's title; empty for one that has none.
    pub chat: String,
    /// The project's name.
    pub project: String,
    pub at: Millis,
    /// What they wrote, cut when it is long. What looks like a key is taken out.
    pub text: String,
}

/// A rule that waits for the person's answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RuleProposal {
    pub id: String,
    /// One sentence, as it would stand in the file.
    pub rule: String,
    /// Added with the next press. Never set by itself for a rule that widens what agents may do or
    /// that says the opposite of another.
    pub chosen: bool,
    /// The project folder whose files it goes into. None: the person's own files, for every
    /// project.
    pub folder_id: Option<String>,
    /// The folders its messages come from, the one with most first.
    pub folders: Vec<String>,
    /// In how many chats the person said it.
    pub chats: u32,
    /// The messages that say it, newest first.
    pub messages: Vec<RuleMessage>,
    /// Other proposals that say the opposite. At most one of them is ever chosen.
    pub opposes: Vec<String>,
    /// The line of the person's own instructions that says the opposite.
    pub against: Option<String>,
    pub widens: Option<RuleWidens>,
}

/// What the person changes about a proposal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RuleChange {
    Words {
        rule: String,
    },
    /// None: everywhere.
    Place {
        folder_id: Option<String>,
    },
    Chosen {
        chosen: bool,
    },
    /// No: it goes, and the same is not proposed again. Taking it back brings it back.
    Refused {
        refused: bool,
    },
}

/// Who reads the messages.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RulesChoice {
    pub agent: String,
    /// None: the smallest model Ghost knows the agent has.
    pub model: Option<String>,
}

/// One model an agent can read the messages on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RulesModel {
    pub value: String,
    pub name: String,
}

/// An agent that can be held to reading a text and answering, without tools, files or the web.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RulesAgent {
    pub agent: String,
    pub name: String,
    /// Who the messages go to: the agent's maker, or whoever the person set it up with.
    pub maker: String,
    /// Installed on this computer.
    pub ready: bool,
    /// Its models, when Ghost knows them.
    pub models: Vec<RulesModel>,
    /// The one of them Ghost takes unless the person chooses: the smallest.
    pub light: Option<String>,
}

/// A look under way.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RulesLooking {
    pub started_at: Millis,
    /// The project whose chats are read. None: all of them.
    pub project_id: Option<String>,
    /// Who was asked, once somebody was: until then Ghost reads on this computer.
    pub asked: Option<RulesAsked>,
}

/// What went to an agent, and to which.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RulesAsked {
    /// The agent's name.
    pub agent: String,
    /// The model's name; empty when the agent chooses.
    pub model: String,
    /// How many of the person's messages.
    pub messages: u32,
    /// From how many chats.
    pub chats: u32,
}

/// The last look that ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RulesLook {
    pub at: Millis,
    /// The project whose chats were read. None: all of them.
    pub project_id: Option<String>,
    /// How many messages the person wrote in that time.
    pub read: u32,
    /// What of it was sent, and to whom. None: too little was new to ask anybody.
    pub asked: Option<RulesAsked>,
    /// How many rules it proposed.
    pub found: u32,
}

/// The section as it stands.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RulesView {
    /// The agents that can read the messages, the ones that are here first.
    pub agents: Vec<RulesAgent>,
    /// The one that does. None: none of them is installed.
    pub choice: Option<RulesChoice>,
    pub looking: Option<RulesLooking>,
    /// Why the last look came to nothing.
    pub failed: Option<String>,
    /// The last look at the chats the page shows, all of them or a project's.
    pub last: Option<RulesLook>,
    /// The next look reads what the person wrote after this. None: the last thirty days.
    pub since: Option<Millis>,
    pub proposals: Vec<RuleProposal>,
    /// How many the person said No to. They are kept so that they are not proposed again.
    pub refused: u32,
}

/// The section changed: read it again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RulesChanged {
    /// Rises with every change.
    pub revision: u32,
}
