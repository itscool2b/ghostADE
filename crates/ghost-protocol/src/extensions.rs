//! Extensions: small programs a person added to Ghost (docs/extensions.md), as the window sees them
//! and as the profile keeps them.
//!
//! Whatever an extension says about itself, and whatever its programs print, is a stranger's text:
//! it is shown as text and never acted on.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::Millis;

/// What an extension may do through Ghost, in the terms of a bot's rights. Nothing here limits what
/// its programs do by themselves: they are programs on this computer like any other.
///
/// The first three are steps: `chats` is `read` and more, `full` is `chats` and more. The others are
/// added to `chats`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ExtensionRights {
    /// Reads chats, projects and usage.
    pub read: bool,
    /// Starts and answers work, steers, stops and queues.
    pub chats: bool,
    /// Also a chat's settings, its history, running the project, the browser and memory.
    pub full: bool,
    /// Says yes to what agents ask for.
    pub approve: bool,
    /// Lets a chat it starts run without asking. Needs `full` and `approve`.
    pub full_access: bool,
    /// Commits, pushes and opens pull requests, each after the person confirmed a preview.
    pub ship: bool,
    /// The same without the preview. Needs `ship`.
    pub ship_unasked: bool,
}

impl ExtensionRights {
    /// Whether nothing is allowed: such an extension has no way into Ghost at all.
    pub fn none(&self) -> bool {
        *self == ExtensionRights::default()
    }

    /// What asking for these means in full: with every right that one of them stands on.
    pub fn whole(self) -> ExtensionRights {
        let full = self.full || self.full_access;
        let ship = self.ship || self.ship_unasked;
        let chats = self.chats || full || ship || self.approve;
        ExtensionRights {
            read: self.read || chats,
            chats,
            full,
            ship,
            ..self
        }
    }

    /// What is left of these when a right is only had together with what it stands on: never more
    /// than was given.
    pub fn standing(self) -> ExtensionRights {
        let chats = self.chats && self.read;
        let full = self.full && chats;
        let ship = self.ship && chats;
        ExtensionRights {
            read: self.read,
            chats,
            full,
            approve: self.approve && chats,
            full_access: self.full_access && full && self.approve,
            ship,
            ship_unasked: self.ship_unasked && ship,
        }
    }

    /// What of `self` is also in `other`.
    pub fn and(&self, other: &ExtensionRights) -> ExtensionRights {
        ExtensionRights {
            read: self.read && other.read,
            chats: self.chats && other.chats,
            full: self.full && other.full,
            approve: self.approve && other.approve,
            full_access: self.full_access && other.full_access,
            ship: self.ship && other.ship,
            ship_unasked: self.ship_unasked && other.ship_unasked,
        }
    }

    /// What of `self` is not in `other`.
    pub fn beyond(&self, other: &ExtensionRights) -> ExtensionRights {
        ExtensionRights {
            read: self.read && !other.read,
            chats: self.chats && !other.chats,
            full: self.full && !other.full,
            approve: self.approve && !other.approve,
            full_access: self.full_access && !other.full_access,
            ship: self.ship && !other.ship,
            ship_unasked: self.ship_unasked && !other.ship_unasked,
        }
    }
}

/// What the person gave an extension: its rights, where they hold, and how much it may start.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ExtensionGiven {
    pub rights: ExtensionRights,
    /// The projects it may see. None: all of them, new ones too.
    pub projects: Option<Vec<String>>,
    /// How many chats and turns it may start in a day. None: Ghost's own number; 0: no limit.
    pub day_limit: Option<u32>,
}

/// Where one of an extension's commands is shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionPlace {
    /// The command palette.
    Palette,
    /// A chat's menu. Such a command always runs for a chat.
    Chat,
}

/// Where what a program prints goes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionOutput {
    /// On a small card under the chat it ran for.
    #[default]
    Card,
    /// To the clipboard: only of a command the person pressed.
    Clipboard,
    /// Only into the extension's log.
    Log,
}

/// What an extension can react to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionTrigger {
    /// A chat's turn ended and nothing is left to do in it.
    ChatFinished,
    /// An agent asks the person something.
    ChatAsks,
    /// A chat's turn ended with an error, or its agent stopped working.
    ChatFailed,
    /// The project's own checks, or those of a chat's pull request, did not pass.
    ChecksFailed,
    /// Every so many minutes, while Ghost is open.
    Schedule,
}

impl ExtensionTrigger {
    /// The word the extension's file and its program know it by.
    pub fn word(self) -> &'static str {
        match self {
            ExtensionTrigger::ChatFinished => "chat_finished",
            ExtensionTrigger::ChatAsks => "chat_asks",
            ExtensionTrigger::ChatFailed => "chat_failed",
            ExtensionTrigger::ChecksFailed => "checks_failed",
            ExtensionTrigger::Schedule => "schedule",
        }
    }

    pub fn of(word: &str) -> Option<ExtensionTrigger> {
        [
            ExtensionTrigger::ChatFinished,
            ExtensionTrigger::ChatAsks,
            ExtensionTrigger::ChatFailed,
            ExtensionTrigger::ChecksFailed,
            ExtensionTrigger::Schedule,
        ]
        .into_iter()
        .find(|trigger| trigger.word() == word)
    }
}

/// Something the person can press.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionCommand {
    pub id: String,
    pub title: String,
    pub places: Vec<ExtensionPlace>,
    /// The program and its arguments, one by one.
    pub run: Vec<String>,
    /// How long it may take.
    pub seconds: u32,
    pub output: ExtensionOutput,
}

/// Something that runs when a thing happens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionEvent {
    pub on: ExtensionTrigger,
    /// Only of a schedule: how often.
    pub every_minutes: Option<u32>,
    pub run: Vec<String>,
    pub seconds: u32,
    pub output: ExtensionOutput,
}

/// An extension's `ghost-extension.json`, read and checked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionFile {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    /// Who the file says made it. Nothing proves it.
    pub author: String,
    pub homepage: Option<String>,
    /// The oldest Ghost it works with, such as `0.32`.
    pub ghost: Option<String>,
    /// What it asks for.
    pub rights: ExtensionRights,
    pub commands: Vec<ExtensionCommand>,
    pub events: Vec<ExtensionEvent>,
}

/// What a person may name as the place an extension comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionSourceKind {
    /// A folder on this computer.
    Folder,
    /// A repository on GitHub.
    Github,
}

/// Where an extension comes from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionSource {
    pub kind: ExtensionSourceKind,
    /// The folder's path, or `owner/repository` with the folder inside it when there is one.
    pub address: String,
    /// The branch or tag it follows, when the address named one.
    pub reference: Option<String>,
    /// The commit its files were taken at.
    pub commit: Option<String>,
    /// The page that shows exactly those files.
    pub page: Option<String>,
}

/// One extension of the profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Extension {
    /// The file as it was when the person said yes to it.
    pub file: ExtensionFile,
    pub source: ExtensionSource,
    /// What the person gave it: never more than the file asks for.
    pub given: ExtensionGiven,
    pub on: bool,
    /// Why Ghost switched it off by itself.
    pub stopped: Option<String>,
    #[specta(type = specta_typescript::Number)]
    pub added_at: Millis,
    #[specta(type = specta_typescript::Number)]
    pub updated_at: Millis,
    #[specta(type = Option<specta_typescript::Number>)]
    pub last_used_at: Option<Millis>,
    /// Whether one of its programs runs right now.
    pub running: bool,
    /// Programs it starts that are not on this computer.
    pub missing: Vec<String>,
    /// Its link's id while it has one, which is how the log of what it did through Ghost names it.
    pub link: Option<String>,
}

/// Every extension, and whether they are switched on at all.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionList {
    /// The experiment in Settings. While it is off this holds nothing else.
    pub on: bool,
    pub extensions: Vec<Extension>,
}

/// One file of an extension, by its path inside the folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionEntry {
    pub path: String,
    pub bytes: u32,
}

/// What a version brings that the one the person said yes to does not have.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionChange {
    /// The version that is installed.
    pub version: String,
    pub commit: Option<String>,
    /// Rights the new file asks for that the installed one did not.
    pub more_rights: ExtensionRights,
    /// Whether what it runs, or when, is different.
    pub runs_differ: bool,
    pub added: Vec<String>,
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

/// An extension the person is looking at. Nothing of it was started or kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionPreview {
    /// Names exactly these files: only they can be added with it.
    pub token: String,
    pub file: ExtensionFile,
    pub source: ExtensionSource,
    pub files: Vec<ExtensionEntry>,
    pub missing: Vec<String>,
    /// What the person gave the installed version, to begin with.
    pub given: Option<ExtensionGiven>,
    /// Set when an extension with this id is installed.
    pub change: Option<ExtensionChange>,
}

/// A newer version of an installed extension, where it came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionUpdate {
    pub id: String,
    pub version: String,
    pub commit: Option<String>,
}

/// How one start of a program went.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionOutcome {
    Running,
    Done,
    /// It ended with an error of its own.
    Failed,
    /// It took longer than it may.
    TimedOut,
    /// Ghost stopped it: switched off, removed, another workspace, quitting.
    Stopped,
    /// It could not be started.
    NotStarted,
}

impl ExtensionOutcome {
    /// The word it is kept by.
    pub fn word(self) -> &'static str {
        match self {
            ExtensionOutcome::Running => "running",
            ExtensionOutcome::Done => "done",
            ExtensionOutcome::Failed => "failed",
            ExtensionOutcome::TimedOut => "timed_out",
            ExtensionOutcome::Stopped => "stopped",
            ExtensionOutcome::NotStarted => "not_started",
        }
    }

    pub fn of(word: &str) -> Option<ExtensionOutcome> {
        [
            ExtensionOutcome::Running,
            ExtensionOutcome::Done,
            ExtensionOutcome::Failed,
            ExtensionOutcome::TimedOut,
            ExtensionOutcome::Stopped,
            ExtensionOutcome::NotStarted,
        ]
        .into_iter()
        .find(|outcome| outcome.word() == word)
    }
}

/// One line of an extension's own log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionRun {
    pub id: String,
    /// The command's title. Absent when something that happened started it.
    pub command: Option<String>,
    pub event: Option<ExtensionTrigger>,
    pub chat_id: Option<String>,
    #[specta(type = specta_typescript::Number)]
    pub started_at: Millis,
    /// How long it took, in milliseconds.
    pub took: Option<u32>,
    pub outcome: ExtensionOutcome,
    pub exit_code: Option<i32>,
    /// The beginning of what it printed.
    pub output: String,
    /// The end of what it printed as errors, or Ghost's own sentence when it could not start.
    pub errors: String,
}

/// What an extension printed for a chat, as Markdown, until the person takes it away.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionCard {
    pub chat_id: String,
    pub extension_id: String,
    pub extension: String,
    pub markdown: String,
    /// Whether it printed more than a card holds.
    pub cut: bool,
    #[specta(type = specta_typescript::Number)]
    pub at: Millis,
}

/// What a press came to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionAnswer {
    pub outcome: ExtensionOutcome,
    /// For the clipboard, when that is where the command's output goes.
    pub copy: Option<String>,
    /// Whether a card was put under the chat.
    pub card: bool,
    /// What to say when it did not work.
    pub message: Option<String>,
}

/// Something about the extensions changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExtensionsChanged {
    /// The chat whose cards changed; otherwise the list did.
    pub chat_id: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rights_compare_field_by_field() {
        let asked = ExtensionRights {
            read: true,
            chats: true,
            ship: true,
            ..Default::default()
        };
        let given = ExtensionRights {
            read: true,
            full: true,
            ..Default::default()
        };
        assert_eq!(
            asked.and(&given),
            ExtensionRights {
                read: true,
                ..Default::default()
            }
        );
        assert_eq!(
            asked.beyond(&given),
            ExtensionRights {
                chats: true,
                ship: true,
                ..Default::default()
            }
        );
        assert!(!asked.none() && ExtensionRights::default().none());
    }

    #[test]
    fn a_right_stands_on_others_or_falls_with_them() {
        let asked = ExtensionRights {
            ship_unasked: true,
            ..Default::default()
        };
        let whole = asked.whole();
        assert_eq!(
            whole,
            ExtensionRights {
                read: true,
                chats: true,
                ship: true,
                ship_unasked: true,
                ..Default::default()
            }
        );
        assert_eq!(whole.standing(), whole);
        assert_eq!(asked.standing(), ExtensionRights::default());
        let all = ExtensionRights {
            read: true,
            chats: true,
            full: true,
            approve: true,
            full_access: true,
            ship: true,
            ship_unasked: true,
        };
        assert_eq!((all.whole(), all.standing()), (all, all));
        assert_eq!(
            ExtensionRights { full: false, ..all }.standing(),
            ExtensionRights {
                full: false,
                full_access: false,
                ..all
            }
        );
        assert!(ExtensionRights { read: false, ..all }.standing().none());
        assert!(ExtensionRights::default().whole().none());
    }

    #[test]
    fn what_is_kept_by_its_word_is_found_by_it_and_reads_as_the_window_reads_it() {
        for word in [
            "chat_finished",
            "chat_asks",
            "chat_failed",
            "checks_failed",
            "schedule",
        ] {
            let trigger = ExtensionTrigger::of(word).expect(word);
            assert_eq!(serde_json::to_value(trigger).unwrap(), word);
        }
        for word in [
            "running",
            "done",
            "failed",
            "timed_out",
            "stopped",
            "not_started",
        ] {
            let outcome = ExtensionOutcome::of(word).expect(word);
            assert_eq!(serde_json::to_value(outcome).unwrap(), word);
        }
        assert_eq!(ExtensionTrigger::of("else"), None);
        assert_eq!(ExtensionOutcome::of("else"), None);
    }

    #[test]
    fn rights_saved_by_another_version_still_read() {
        let read: ExtensionRights =
            serde_json::from_str(r#"{"read":true,"something_newer":true}"#).expect("rights");
        assert_eq!(
            read,
            ExtensionRights {
                read: true,
                ..Default::default()
            }
        );
    }
}
