//! One session of an agent's, read whole and made into a chat of Ghost's.
use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::Arc;

use ghost_drivers::json_line::read;
use ghost_process::Redactor;
use ghost_protocol::Millis;
use ghost_protocol::chat_import::ChatImportReason;

use super::folders::Chat;
use super::lines::{self, Line, Lines};
use super::list::{Found, Source};
use super::tools::Tool;
use crate::chatstore::TitleSource;
use crate::chatstore::import::{self as stored, Brought, Said};
use crate::session::terminal_import::{Imported, ImportedTurn, Vendor, rfc3339_millis};

/// One visit's chats, made one after the other.
pub(super) struct Making {
    /// Tokens and keys somebody pasted into another agent are not copied a second time.
    pub redactor: Arc<Redactor>,
    /// Each agent's name, by its id.
    pub names: HashMap<&'static str, String>,
    pub visit: String,
    pub at: Millis,
}

/// A chat ready to be written, or why there is none.
pub(super) type Made = Result<Ready, ChatImportReason>;

pub(super) struct Ready {
    pub chat: Box<stored::Chat>,
    /// Something the session holds is not in it.
    pub partly: bool,
}

impl Making {
    /// Makes every one of `chosen` and hands it over as it comes, until `stop` or `each` says that it
    /// is enough. The ones only an agent's own command reads come last: it takes its time.
    pub fn all(
        &self,
        chosen: &[Chat],
        tools: &[Tool],
        stop: &dyn Fn() -> bool,
        each: &mut dyn FnMut(Made) -> bool,
    ) {
        for chat in chosen {
            let Source::File { vendor, path } = &chat.found.source else {
                continue;
            };
            // A file no parser has met yet costs its own chat and no other.
            let made = catch_unwind(AssertUnwindSafe(|| self.file(chat, *vendor, path, stop)))
                .unwrap_or(Some(Err(ChatImportReason::Unreadable)));
            let Some(made) = made.filter(|_| !stop()) else {
                return;
            };
            if !each(made) {
                return;
            }
        }
        let mut asked = HashMap::<&str, HashMap<&str, &Chat>>::new();
        for chat in chosen {
            if chat.found.source == Source::Command {
                let found = &chat.found;
                let sessions = asked.entry(found.agent).or_default();
                sessions.insert(&found.session, chat);
            }
        }
        for (agent, sessions) in asked {
            let mut going = true;
            let ids: HashSet<String> = sessions.keys().map(|id| (*id).to_owned()).collect();
            match tools.iter().find(|tool| tool.agent == agent) {
                Some(tool) => tool.read(&ids, stop, &mut |id, read| {
                    let made = match sessions.get(id) {
                        Some(chat) => catch_unwind(AssertUnwindSafe(|| self.chat(chat, read?)))
                            .unwrap_or(Err(ChatImportReason::Unreadable)),
                        None => return true,
                    };
                    going = each(made);
                    going
                }),
                None => going = ids.iter().all(|_| each(Err(ChatImportReason::NoAnswer))),
            }
            if !going || stop() {
                return;
            }
        }
    }

    fn file(
        &self,
        chat: &Chat,
        vendor: Vendor,
        path: &Path,
        stop: &dyn Fn() -> bool,
    ) -> Option<Made> {
        let mut read = match lines::whole(vendor, path, stop) {
            Ok(read) => read?,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return Some(Err(ChatImportReason::Gone));
            }
            Err(_) => return Some(Err(ChatImportReason::Unreadable)),
        };
        if vendor == Vendor::Grok {
            grok_times(path, &mut read.turns);
        }
        Some(self.chat(chat, read))
    }

    fn chat(&self, chat: &Chat, mut read: Imported) -> Made {
        let found = &chat.found;
        let partly = read.truncated || read.skipped > 0;
        if read.turns.is_empty() {
            return Err(if partly {
                ChatImportReason::Unreadable
            } else {
                ChatImportReason::Empty
            });
        }
        tell_times(&mut read.turns, found, self.at);
        let clean = |text: &str| self.redactor.redact_text(text).into_owned();
        let title = match &found.title {
            Some(title) => (clean(title), TitleSource::Agent),
            None => (clean(&found.first), TitleSource::FirstLine),
        };
        let mut notice = format!(
            "Brought in from {}. The steps between the messages stay in its own history.",
            self.names
                .get(found.agent)
                .map_or(found.agent, String::as_str)
        );
        if partly {
            notice.push_str(" Some of it was damaged or too long to bring in.");
        }
        let turns = read.turns.into_iter().map(|turn| Said {
            prompt: clean(&turn.prompt),
            answer: clean(&turn.answer),
            started_at: turn.started_at,
            ended_at: turn.ended_at,
            edits: turn.edits,
        });
        Ok(Ready {
            partly,
            chat: Box::new(stored::Chat::new(Brought {
                agent: found.agent.to_owned(),
                session: found.session.clone(),
                place: chat.place.clone(),
                title: Some(title).filter(|(title, _)| !title.is_empty()),
                turns: turns.collect(),
                notice,
                visit: self.visit.clone(),
                at: self.at,
            })),
        })
    }
}

/// Gives every turn a time: the one its agent wrote down, never before what was said ahead of it and
/// never after `now`. One without a time takes the last that is known, and where the agent names
/// none at all, the session's end is the last turn's.
fn tell_times(turns: &mut [ImportedTurn], found: &Found, now: Millis) {
    let known = |at: Millis| Some(at.min(now)).filter(|at| *at > 0);
    let last_at = known(found.last_at).unwrap_or(now);
    let mut before = known(found.first_at).unwrap_or(last_at);
    let untimed = turns.iter().all(|turn| turn.ended_at <= 0);
    let end = turns.len();
    for (index, turn) in turns.iter_mut().enumerate() {
        if untimed && index + 1 == end {
            before = before.max(last_at);
        }
        turn.started_at = known(turn.started_at).map_or(before, |at| at.max(before));
        turn.ended_at = known(turn.ended_at).map_or(turn.started_at, |at| at.max(turn.started_at));
        before = turn.ended_at;
        for (at, _) in &mut turn.edits {
            *at = known(*at).unwrap_or(turn.started_at);
        }
    }
}

/// Grok Build writes when its turns began and ended into a file of their own.
fn grok_times(history: &Path, turns: &mut [ImportedTurn]) {
    let Ok(mut lines) = Lines::open(&history.with_file_name("events.jsonl")) else {
        return;
    };
    let mut times: Vec<(Millis, Millis)> = Vec::new();
    while let Ok(Some(line)) = lines.next() {
        let Line::Text(line) = line else { continue };
        let Ok(event) = read(&line) else { continue };
        let at = event["ts"].as_str().and_then(rfc3339_millis).unwrap_or(0);
        match event["type"].as_str() {
            Some("turn_started") => times.push((at, at)),
            Some("turn_ended") => {
                if let Some((_, end)) = times.last_mut() {
                    *end = at;
                }
            }
            _ => {}
        }
    }
    // Another number of turns than were read: nothing says whose times these are.
    if times.len() == turns.len() {
        for (turn, (start, end)) in turns.iter_mut().zip(times) {
            (turn.started_at, turn.ended_at) = (start, end);
        }
    }
}

#[cfg(test)]
mod tests;
