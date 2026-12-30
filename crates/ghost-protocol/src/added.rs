//! Agents a person adds themselves (docs/more-agents.md): one of the public list the Agent Client
//! Protocol keeps, which Ghost installs into its own folder, or a command of their own.
//!
//! Every word here that came from the list or from a program (a name, a description, a sign-in
//! method) is somebody else's text: it is shown as text and never read as an instruction.

use crate::Millis;
use serde::{Deserialize, Serialize};
use specta::Type;

/// Where an added agent's program comes from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentOrigin {
    /// A package of npm's registry at exactly this version.
    Npm { package: String, version: String },
    /// A package of Python's index at exactly this version, installed with the person's uv.
    Python { package: String, version: String },
    /// A file from this address's host, which matches the checksum the list names.
    Download { host: String },
    /// A command of the person's own. Ghost installed nothing.
    Command,
}

/// The public list, as the Agents page shows it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct MoreAgents {
    /// By name. Agents Ghost drives itself are left out.
    pub agents: Vec<OfferedAgent>,
    /// When Ghost last read the list; `None` while it holds no copy.
    pub read_at: Option<Millis>,
    /// Why this is an older copy, or why there is none.
    pub notice: Option<String>,
}

/// One agent of the public list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct OfferedAgent {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    /// Who made it, by name.
    pub maker: Option<String>,
    pub license: Option<String>,
    pub license_url: Option<String>,
    pub website: Option<String>,
    pub repository: Option<String>,
    /// Once Ghost holds a copy it can draw.
    pub mark: Option<MarkImage>,
    pub origin: AgentOrigin,
    pub offer: Offer,
}

/// A mark somebody else drew. The window draws it as an image and never puts it in the page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct MarkImage {
    /// The image's own address (`data:`).
    pub address: String,
    /// It has one colour or none of its own, so its shape can take the look's ink.
    pub plain: bool,
}

/// Whether an agent of the list can be added here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Offer {
    Open,
    /// It stands among the person's agents.
    Added,
    /// It cannot be added on this computer, and why.
    Closed {
        reason: String,
    },
}

/// How far an agent being added is, or why it was not added.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum AddStep {
    /// Its file is on its way.
    Downloading {
        received: u64,
        total: Option<u64>,
    },
    /// npm, uv or Ghost is putting it in its folder; none of them says how far it is.
    Installing,
    /// Ghost starts it once and asks what it can do.
    Checking,
    Failed {
        message: String,
    },
}

/// One agent being added.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AddingAgent {
    pub id: String,
    pub name: String,
    pub step: AddStep,
}

/// What an added agent is, beside what every agent's entry says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AddedAgent {
    pub origin: AgentOrigin,
    pub maker: Option<String>,
    pub license: Option<String>,
    pub website: Option<String>,
    pub mark: Option<MarkImage>,
    /// What its folder holds, in bytes. `None` for a command of the person's own.
    pub size: Option<u64>,
    /// The command and its arguments as the person wrote them. `None` for one of the list.
    pub command: Option<OwnCommand>,
    /// The names of the variables it starts with. Their values are asked for one agent at a time.
    pub variables: Vec<String>,
    /// What it said when Ghost last asked it. `None`: it has not answered yet.
    pub answer: Option<AgentAnswer>,
    /// Why it gave no answer when Ghost last asked it.
    pub trouble: Option<String>,
    /// Bots and Software Factory may start it on their own. Off until the person allows it.
    pub unattended: bool,
}

/// A command of the person's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct OwnCommand {
    /// A program's name, or the path of one.
    pub program: String,
    /// Its arguments as one line, written as they would be in a terminal.
    pub arguments: String,
}

/// A variable an added agent starts with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentVariable {
    pub name: String,
    pub secret: bool,
    /// The value of a plain variable. `None` for a secret, whose value never comes back out.
    pub value: Option<String>,
    /// Sealed under a key this computer no longer has: give its value again.
    pub unreadable: bool,
}

/// A variable to set. Its value never reaches a log: `Debug` leaves it out.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentVariableInput {
    pub name: String,
    /// `None` keeps the value it has.
    pub value: Option<String>,
    pub secret: bool,
}

impl std::fmt::Debug for AgentVariableInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AgentVariableInput")
            .field("name", &self.name)
            .field("secret", &self.secret)
            .field("kept", &self.value.is_none())
            .finish_non_exhaustive()
    }
}

/// An agent of the person's own, to add or to change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct OwnAgentInput {
    /// The one to change; `None` adds one.
    pub id: Option<String>,
    pub name: String,
    pub command: OwnCommand,
    pub variables: Vec<AgentVariableInput>,
}

/// What an agent says about itself when it is asked: its ACP `initialize`, in plain parts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentAnswer {
    pub name: Option<String>,
    pub version: Option<String>,
    /// It takes pictures.
    pub images: bool,
    /// It can go on with a saved chat.
    pub resumes: bool,
    /// The ways it lets a person sign in, in its own order.
    pub sign_in: Vec<AgentSignIn>,
    pub at: Millis,
}

/// One way an agent lets a person sign in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentSignIn {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub kind: SignInKind,
}

/// Who does what for a sign-in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SignInKind {
    /// The agent signs in itself when it is asked to, usually by opening the browser.
    Agent,
    /// Its own command in a terminal.
    Terminal,
    /// It reads these variables: the person gives their values.
    Variables { names: Vec<String> },
    /// A way this version of Ghost does not know.
    Unknown,
}

impl<'de> Deserialize<'de> for SignInKind {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(tag = "type", rename_all = "snake_case")]
        enum Wire {
            Agent,
            Terminal,
            Variables {
                names: Vec<String>,
            },
            #[serde(other)]
            Unknown,
        }
        Ok(match Wire::deserialize(deserializer)? {
            Wire::Agent => Self::Agent,
            Wire::Terminal => Self::Terminal,
            Wire::Variables { names } => Self::Variables { names },
            Wire::Unknown => Self::Unknown,
        })
    }
}

/// Somebody else's words as one plain line of at most `max` characters: no control characters, and
/// none of the invisible ones that hide text or turn its direction around. `None` when nothing
/// is left.
pub fn plain_line(text: &str, max: usize) -> Option<String> {
    let mut plain = String::new();
    for c in text.chars().take(max.saturating_mul(4)) {
        let c = if c.is_whitespace() || c.is_control() {
            ' '
        } else if hidden(c) {
            continue;
        } else {
            c
        };
        if c == ' ' && (plain.is_empty() || plain.ends_with(' ')) {
            continue;
        }
        plain.push(c);
    }
    let plain = plain.trim_end();
    if plain.is_empty() {
        return None;
    }
    if plain.chars().count() <= max {
        return Some(plain.to_owned());
    }
    let cut: String = plain.chars().take(max.saturating_sub(1)).collect();
    Some(format!("{}\u{2026}", cut.trim_end()))
}

/// Zero-width characters, joiners between nothing, direction marks and tags.
fn hidden(c: char) -> bool {
    matches!(
        c,
        '\u{00ad}'
            | '\u{061c}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}'
            | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{e0000}'..='\u{e007f}'
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn somebody_elses_words_are_one_plain_line() {
        assert_eq!(
            plain_line("  two\n\twords  ", 20).as_deref(),
            Some("two words")
        );
        // Nothing hides in it and nothing turns the text around it.
        let turned = "safe\u{202e}exe.txt\u{200b}\u{1b}[31m";
        assert_eq!(plain_line(turned, 40).as_deref(), Some("safeexe.txt [31m"));
        assert_eq!(plain_line("abcdef", 4).as_deref(), Some("abc\u{2026}"));
        assert_eq!(plain_line(" \u{feff}\n", 4), None);
        assert_eq!(
            plain_line(&"x".repeat(1_000_000), 10)
                .unwrap()
                .chars()
                .count(),
            10
        );
    }

    #[test]
    fn a_variables_value_never_prints() {
        let input = AgentVariableInput {
            name: "GEMINI_KEY".into(),
            value: Some(concat!("never", "-printed").into()),
            secret: true,
        };
        let printed = format!("{input:?}");
        assert!(printed.contains("GEMINI_KEY"), "{printed}");
        assert!(!printed.contains(concat!("never", "-printed")), "{printed}");
        let own = OwnAgentInput {
            id: None,
            name: "Mine".into(),
            command: OwnCommand {
                program: "mine".into(),
                arguments: "acp".into(),
            },
            variables: vec![input],
        };
        assert!(!format!("{own:?}").contains(concat!("never", "-printed")));
    }

    #[test]
    fn a_way_to_sign_in_from_a_newer_ghost_is_still_read() {
        let read: AgentSignIn = serde_json::from_value(json!({
            "id": "passkey", "name": "Passkey", "description": null, "kind": {"type": "passkey"}
        }))
        .expect("an unknown kind is read");
        assert_eq!(read.kind, SignInKind::Unknown);
        assert_eq!(
            serde_json::to_value(SignInKind::Variables {
                names: vec!["KEY".into()]
            })
            .expect("serialize"),
            json!({"type": "variables", "names": ["KEY"]})
        );
    }
}
