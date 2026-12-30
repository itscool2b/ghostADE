//! Getting to the running Ghost: its door, the link this command acts through, and starting Ghost
//! when it is closed.
//!
//! The command has no right of its own. It acts through one link, kept in a file only its person
//! can read, and Ghost checks that link's rights on every call. Which link: the file named by
//! `GHOST_EXTENSION_LINK` (an extension of Ghost's acts through its own), else the one Ghost made
//! when its person turned the command on, which the running Ghost names, because each workspace has
//! its own. The address in the file is sent to a door that proved itself, and shown nowhere.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ghost_door::link::{self, Address};
use ghost_door::{Door, Unreached};
use serde_json::{Value, json};

use crate::start::{App, Show};
use crate::tool::Tool;
use crate::words::Wrong;

/// How long a Ghost that is starting is waited for.
const START: Duration = Duration::from_secs(25);
/// How long between two looks for it.
const LOOK: Duration = Duration::from_millis(250);
/// How long a question to Ghost itself may take.
const QUESTION: Duration = Duration::from_secs(20);
/// How long a tool may take: a wait lasts up to 200 seconds.
const CALL: Duration = Duration::from_secs(260);

/// Why there is nothing to show, each with its exit code ([`crate::exit`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Trouble {
    /// The words were not understood.
    Wrong(String),
    /// Ghost cannot be reached.
    Away(String),
    /// Ghost said no, or could not do it.
    Failed(String),
}

impl From<Wrong> for Trouble {
    fn from(Wrong(text): Wrong) -> Self {
        Self::Wrong(text)
    }
}

/// What this program knows about where it runs.
#[derive(Debug, Clone)]
pub struct Place {
    /// Ghost's data folder: its door and its links' files.
    pub data: Option<PathBuf>,
    pub app: App,
    /// A link's file to act through instead of the command's own.
    pub link: Option<PathBuf>,
    /// The chat whose agent runs this, when one does.
    pub chat: Option<String>,
    /// The folder the words were typed in.
    pub here: Option<String>,
    /// How long a Ghost that is starting is waited for.
    pub patience: Duration,
}

impl Place {
    pub fn new(app: App) -> Self {
        let text = |name: &str| std::env::var(name).ok().filter(|text| !text.is_empty());
        Self {
            data: ghost_door::place::resolve().ok(),
            app,
            link: std::env::var_os(link::FILE_ENV)
                .filter(|file| !file.is_empty())
                .map(PathBuf::from),
            chat: text(link::CHAT_ENV),
            here: std::env::current_dir()
                .ok()
                .and_then(|folder| folder.into_os_string().into_string().ok()),
            patience: START,
        }
    }

    fn data(&self) -> Result<&Path, Trouble> {
        self.data.as_deref().ok_or_else(|| {
            Trouble::Away("This system does not say where programs keep their data.".into())
        })
    }

    /// What goes with every request: where it was typed, and from which chat.
    pub fn sign(&self, mut request: Value) -> Value {
        if let Some(request) = request.as_object_mut() {
            if let Some(here) = &self.here {
                request.insert("cwd".into(), json!(here));
            }
            if let Some(chat) = &self.chat {
                request.insert("chat".into(), json!(chat));
            }
        }
        request
    }

    /// Whether Ghost ever made a link on this computer: without one there is nothing this
    /// command could do, and no reason to start Ghost for it.
    fn ever_on(&self) -> bool {
        self.link.is_some()
            || self
                .data
                .as_ref()
                .and_then(|data| std::fs::read_dir(data.join(link::FOLDER)).ok())
                .is_some_and(|mut files| files.next().is_some())
    }

    /// The door of the running Ghost and the link to act through, without starting anything.
    pub fn look(&self) -> Result<Reached<'_>, Miss> {
        let data = self.data().map_err(Miss::Trouble)?;
        let door = Door::of(data).map_err(Miss::Away)?;
        let file = match &self.link {
            Some(file) => file.clone(),
            None => {
                let request = self.sign(json!({ "op": "command" }));
                let answer = door
                    .knock()
                    .and_then(|talk| talk.ask_plainly(request, QUESTION))
                    .map_err(Miss::Away)?;
                if answer["ok"] != true {
                    return Err(match answer["why"].as_str() {
                        Some("starting") => Miss::Starting,
                        _ => Miss::Trouble(Trouble::Failed(text_of(&answer))),
                    });
                }
                answer["link"]
                    .as_str()
                    .and_then(|id| link::path(data, id))
                    .ok_or_else(|| Miss::Trouble(gone()))?
            }
        };
        let address = link::read(&file).ok_or_else(|| {
            Miss::Trouble(if self.link.is_some() {
                Trouble::Failed("The link this program was given is gone.".into())
            } else {
                gone()
            })
        })?;
        Ok(Reached {
            place: self,
            door,
            address,
        })
    }

    /// [`Place::look`], starting Ghost out of sight when it is closed and waiting for it.
    pub fn reach(&self, mut told: impl FnMut(&str)) -> Result<Reached<'_>, Trouble> {
        let mut until: Option<Instant> = None;
        loop {
            match self.look() {
                Ok(reached) => return Ok(reached),
                Err(Miss::Trouble(trouble)) => return Err(trouble),
                Err(Miss::Starting) => {
                    until.get_or_insert_with(|| Instant::now() + self.patience);
                }
                // Something else at the port is a Ghost that is gone and left its file.
                Err(Miss::Away(Unreached::Closed | Unreached::Stranger)) => {
                    if until.is_none() {
                        if !self.ever_on() {
                            return Err(Trouble::Away(OFF.into()));
                        }
                        told("Starting Ghost.");
                        self.app.start(Show::Background).map_err(|_| {
                            Trouble::Away("Ghost is not open. Open it, then try again.".into())
                        })?;
                        until = Some(Instant::now() + self.patience);
                    }
                }
                Err(Miss::Away(other)) => return Err(away(other)),
            }
            if until.is_none_or(|until| Instant::now() >= until) {
                return Err(Trouble::Away(
                    "Ghost was started and does not answer yet. Try again in a moment.".into(),
                ));
            }
            std::thread::sleep(LOOK);
        }
    }

    /// Has the running Ghost show its window, on `folder` when there is one. Needs no link: it
    /// asks for nothing but the window. Nothing answers when Ghost is closed.
    pub fn show(&self, folder: Option<&str>) -> Result<Value, Unreached> {
        let request = self.sign(json!({ "op": "open", "folder": folder }));
        let data = self.data.as_deref().ok_or(Unreached::Closed)?;
        Door::of(data)?.knock()?.ask_plainly(request, QUESTION)
    }
}

/// Why [`Place::look`] found nobody.
#[derive(Debug)]
pub enum Miss {
    Away(Unreached),
    /// Ghost is there and has not opened a workspace yet.
    Starting,
    Trouble(Trouble),
}

/// A running Ghost, and the link to act through.
pub struct Reached<'a> {
    pub place: &'a Place,
    pub door: Door,
    pub address: Address,
}

impl Reached<'_> {
    /// The tools this link has now.
    pub fn tools(&self) -> Result<Vec<Tool>, Trouble> {
        let answer = self
            .door
            .ask(&self.request(json!({ "op": "tools" })), QUESTION)
            .map_err(away)?;
        if answer["ok"] == true {
            Ok(Tool::list(&answer["tools"]))
        } else {
            Err(Trouble::Failed(text_of(&answer)))
        }
    }

    /// Calls a tool and returns Ghost's answer as it is.
    pub fn call(&self, tool: &str, arguments: Value) -> Result<Value, Trouble> {
        let request = json!({ "op": "call", "tool": tool, "args": arguments });
        self.door.ask(&self.request(request), CALL).map_err(away)
    }

    /// A request signed with the link, where it was typed and which chat it came from.
    pub fn request(&self, mut request: Value) -> Value {
        if let Some(request) = request.as_object_mut() {
            request.insert("link".into(), json!(self.address.secret()));
        }
        self.place.sign(request)
    }
}

/// What to do when the command was never turned on.
const OFF: &str = "The ghost command is off. Turn it on in Ghost: Settings, Terminal, \"Use ghost in a terminal\".";

fn gone() -> Trouble {
    Trouble::Failed(
        "The ghost command's link is gone from this computer. In Ghost, turn the command off and on again: Settings, Terminal.".into(),
    )
}

pub fn away(error: Unreached) -> Trouble {
    match error {
        Unreached::Closed => {
            Trouble::Away("Ghost closed. Open it again, then try once more.".into())
        }
        Unreached::Stranger => Trouble::Away(
            "Something other than Ghost answered at its door. Nothing was sent. Open Ghost again."
                .into(),
        ),
        Unreached::Silent => Trouble::Away("Ghost did not answer.".into()),
        Unreached::TooLarge => Trouble::Wrong(
            "That is more than Ghost takes at once. Put it in a file of the project and name the file."
                .into(),
        ),
    }
}

/// The words of an answer.
pub fn text_of(answer: &Value) -> String {
    match answer["text"].as_str() {
        Some(text) if !text.trim().is_empty() => text.to_owned(),
        _ => "Ghost gave no reason.".into(),
    }
}
