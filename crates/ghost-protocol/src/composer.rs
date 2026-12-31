//! Explicit composer attachments. Stored identifiers are scoped to a chat by the backend.
use serde::{Deserialize, Serialize};
use specta::Type;

crate::lenient::lenient_enum! {
    /// Pending after a crash or a closed turn is unconfirmed, never proof of delivery.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
    #[serde(rename_all = "snake_case")]
    pub enum SteeringState {
        Pending = "pending",
        Accepted = "accepted",
        Rejected = "rejected",
        Unconfirmed = "unconfirmed",
    }
    fallback = Unconfirmed;
}

crate::lenient::lenient_enum! {
    /// How far a message sent into a running turn is, where its state says too little.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
    #[serde(rename_all = "snake_case")]
    pub enum SteeringStep {
        /// With `pending`: the agent has the message and reads it at its next step.
        Waiting = "waiting",
        /// With `rejected`: the turn did not take the message, and it is not lost. It stands in
        /// the queue or in a later turn now, so its turn no longer shows it.
        Moved = "moved",
    }
    fallback = Waiting;
}

/// `accepted` once the agent has the message, also before it reads it: from then on the message is
/// Ghost's to deliver, and nobody has to send it again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SteeringAck {
    pub message_id: String,
    pub state: SteeringState,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ComposerAttachment {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub bytes: u32,
    pub image: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ComposerInput {
    pub text: String,
    pub attachments: Vec<String>,
    pub mentions: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub annotations: Vec<ComposerAnnotation>,
    /// Issues (and pull requests) the message is about. Only which ones: the computer reads them
    /// itself when the message is sent, and quotes what they say.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub issues: Vec<crate::pulls::IssuePick>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ComposerAnnotation {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    #[specta(optional)]
    pub note: String,
    pub label: String,
    pub details: String,
    pub image: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct MessageAnnotation {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    #[specta(optional)]
    pub note: String,
    pub label: String,
    pub details: String,
    pub image: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct MessageFile {
    pub name: String,
    pub bytes: u32,
    /// Length of the file body in the displayed prompt, in JavaScript string units.
    pub text_units: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct MessageMedia {
    pub images: Vec<ChatImage>,
    pub annotations: Vec<MessageAnnotation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub files: Vec<MessageFile>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub issues: Vec<MessageIssue>,
    /// Only metadata travels here. The renderer takes file text from the visible transcript.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub typed_units: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ComposerDraft {
    pub input: ComposerInput,
    pub files: Vec<ComposerAttachment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct FileMention {
    pub path: String,
    pub directory: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ProjectFilePreview {
    pub path: String,
    pub bytes: u64,
    pub text: Option<String>,
    pub truncated: bool,
}

/// An issue or a pull request that went with a message, as its agent got it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct MessageIssue {
    pub issue: crate::workspace::IssueRef,
    pub author: String,
    /// What was quoted: other people's words, to be shown as text and nothing else.
    pub text: String,
}

/// A persisted user message's image references, scoped to its owning chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatImageContext {
    Turn { turn_id: String },
    Steering { message_id: String },
    Queued { prompt_id: String },
}

/// Every reference, including a stored content hash, is checked against the chat's ownership
/// metadata or confined project folder before the backend reads image bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatImageSource {
    Stored {
        sha256: String,
    },
    Attachment {
        id: String,
    },
    Message {
        context: ChatImageContext,
        index: u32,
    },
    Project {
        path: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImage {
    pub source: ChatImageSource,
    pub name: String,
    /// How large a sent picture is, where its file says so: its room in the chat is kept before the
    /// picture itself is read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub height: Option<u32>,
}

/// A bounded, decoded and re-encoded PNG. Original metadata and active formats are not exposed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ChatImagePreview {
    pub png_base64: String,
    pub width: u32,
    pub height: u32,
}
