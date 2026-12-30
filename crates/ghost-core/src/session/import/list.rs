//! What older chats there are on this computer. Each session's file is read from its start to the
//! first thing a person said, and at its end, never whole: thousands take seconds. Nothing is
//! written, and no agent is run.
//!
//! A session counts as a chat when a person said something in it. Side sessions agents start for
//! themselves do not, and neither do the ones Ghost started.
use std::collections::HashMap;
use std::io::{self, Read};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use ghost_drivers::json_line::read;
use ghost_protocol::Millis;
use serde_json::Value;

use super::lines::{Line, Lines, packed, tail};
use crate::session::normalize::cap_chars;
use crate::session::terminal_import::{
    Reading, Vendor, modified_millis, pi_files, plain_id, rfc3339_millis, rollouts,
};

/// How far into a file the first words are looked for: they stand behind what the agent loaded as
/// it started, which can be a megabyte.
const HEAD_BYTES: u64 = 8 * 1024 * 1024;
/// How much of a file's end is read for its last time and its name.
const TAIL_BYTES: u64 = 64 * 1024;
/// The small record that stands beside some sessions (its folder, its times, its name).
const RECORD_BYTES: u64 = 1024 * 1024;
/// Sessions one look goes through, the newest first.
const SESSIONS_LIMIT: usize = 50_000;
/// Files read at once.
const READERS: usize = 8;
/// The length a chat's name is cut to, as a chat begun in Ghost cuts its own.
const NAME_CHARS: usize = 80;
/// Folders gone through in one agent's own folder.
const DIRS_LIMIT: usize = 16_384;

/// The names Ghost has given itself where an agent writes down who started a session.
const GHOST: [&str; 4] = ["ghost", "o7", "auracode", "aura"];

/// Where one agent keeps its sessions.
#[derive(Debug, Clone)]
pub(in crate::session) struct Home {
    /// By agent id.
    pub agent: &'static str,
    pub vendor: Vendor,
    pub base: PathBuf,
}

/// A session a person said something in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::session) struct Found {
    /// By agent id.
    pub agent: &'static str,
    /// The agent's own id for it.
    pub session: String,
    /// The folder it ran in, as the agent wrote it down.
    pub cwd: String,
    /// The agent's own title for it.
    pub title: Option<String>,
    /// The first line that was said.
    pub first: String,
    pub first_at: Millis,
    pub last_at: Millis,
    pub source: Source,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::session) enum Source {
    File {
        vendor: Vendor,
        path: PathBuf,
    },
    /// Only the agent's own command reads it.
    Command,
}

#[derive(Debug, Default)]
pub(in crate::session) struct Listed {
    pub found: Vec<Found>,
    /// Sessions Ghost has, or started itself.
    pub known: u32,
    /// Files that could not be read.
    pub unreadable: u32,
    /// There were more sessions than a look goes through.
    pub more: bool,
}

/// A session's file before it is opened.
struct Session {
    agent: &'static str,
    vendor: Vendor,
    id: String,
    path: PathBuf,
    modified: Millis,
}

/// What the start of a file says.
enum Seen {
    Chat(Box<Found>),
    /// Ghost started it.
    Ghost,
    /// Nobody said anything in it, or an agent started it for itself.
    Nothing,
}

/// Goes through every home. `known` says which sessions Ghost has; `progress` hears how many were
/// looked at and how many of them are chats. `None` when `stop` said so before the end.
pub(in crate::session) fn list(
    homes: &[Home],
    known: &(dyn Fn(&str, &str) -> bool + Sync),
    stop: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(u32, u32),
) -> Option<Listed> {
    let mut sessions = Vec::new();
    for home in homes {
        if stop() {
            return None;
        }
        sessions.extend(files(home));
    }
    sessions.sort_by_key(|session| std::cmp::Reverse(session.modified));
    let mut listed = Listed {
        more: sessions.len() > SESSIONS_LIMIT,
        ..Listed::default()
    };
    sessions.truncate(SESSIONS_LIMIT);
    let names = codex_names(homes);
    let mut seen = 0u32;
    let whole = heads(&sessions, known, &mut |head| {
        match head {
            Ok(Seen::Chat(mut found)) => {
                if found.title.is_none() {
                    found.title = names.get(&found.session).cloned();
                }
                listed.found.push(*found);
            }
            Ok(Seen::Ghost) => listed.known += 1,
            Ok(Seen::Nothing) => {}
            Err(_) => listed.unreadable += 1,
        }
        seen += 1;
        if seen.is_multiple_of(16) {
            progress(seen, count(&listed.found));
        }
        !stop()
    });
    if !whole {
        return None;
    }
    progress(seen, count(&listed.found));
    Some(listed)
}

/// Reads what the sessions begin and end with, some at a time, and hands each over as it comes. The
/// first time Windows opens a file it looks it over for viruses, and thousands of files wait for
/// that in turn. False when `each` ended it.
fn heads(
    sessions: &[Session],
    known: &(dyn Fn(&str, &str) -> bool + Sync),
    each: &mut dyn FnMut(io::Result<Seen>) -> bool,
) -> bool {
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        let (sender, seen) = std::sync::mpsc::sync_channel(READERS);
        for _ in 0..READERS.min(sessions.len()) {
            let (sender, next) = (sender.clone(), &next);
            scope.spawn(move || {
                while let Some(session) = sessions.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let seen = if known(session.agent, &session.id) || own_name(session) {
                        Ok(Seen::Ghost)
                    } else {
                        // A file no parser has met yet costs itself and no other.
                        catch_unwind(AssertUnwindSafe(|| head(session)))
                            .unwrap_or_else(|_| Err(io::ErrorKind::InvalidData.into()))
                    };
                    if sender.send(seen).is_err() {
                        return;
                    }
                }
            });
        }
        drop(sender);
        seen.into_iter().all(each)
    })
}

pub(super) fn count(found: &[Found]) -> u32 {
    u32::try_from(found.len()).unwrap_or(u32::MAX)
}

/// Whether a session's name alone says that Ghost started it. Claude Code makes random ids (v4) and
/// Ghost gives it ones that begin with the time (v7).
fn own_name(session: &Session) -> bool {
    session.vendor == Vendor::Claude
        && uuid::Uuid::parse_str(&session.id).is_ok_and(|id| id.get_version_num() == 7)
}

/// The session files an agent has, unopened.
fn files(home: &Home) -> Vec<Session> {
    let session = |id: &str, path: PathBuf| {
        plain_id(id).then(|| Session {
            agent: home.agent,
            vendor: home.vendor,
            id: id.to_owned(),
            modified: modified_millis(&path).unwrap_or(0),
            path,
        })
    };
    let stem = |path: &Path| path.file_stem()?.to_str().map(str::to_owned);
    match home.vendor {
        Vendor::Claude => folders(&home.base.join("projects"))
            .flat_map(|folder| entries(&folder))
            .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
            // Older versions keep what their own helpers did beside the sessions.
            .filter_map(|path| Some((stem(&path)?, path)))
            .filter(|(id, _)| !id.starts_with("agent-"))
            .filter_map(|(id, path)| session(&id, path))
            .collect(),
        Vendor::Codex => {
            // Both forms of one rollout can stand side by side: the plain one is the newer.
            let mut by_id: HashMap<String, Session> = HashMap::new();
            for path in rollouts(&home.base, usize::MAX) {
                let Some(id) = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .and_then(rollout_id)
                else {
                    continue;
                };
                let Some(found) = session(id, path.clone()) else {
                    continue;
                };
                if !packed(&found.path) || !by_id.contains_key(&found.id) {
                    by_id.insert(found.id.clone(), found);
                }
            }
            by_id.into_values().collect()
        }
        Vendor::Grok => folders(&home.base.join("sessions"))
            .flat_map(|folder| folders(&folder))
            .filter_map(|dir| {
                let id = dir.file_name()?.to_str()?.to_owned();
                let path = dir.join("chat_history.jsonl");
                path.is_file().then(|| session(&id, path)).flatten()
            })
            .collect(),
        Vendor::Pi => pi_files(&home.base)
            .into_iter()
            .filter_map(|path| {
                let id = stem(&path)?.rsplit_once('_')?.1.to_owned();
                session(&id, path)
            })
            .collect(),
        Vendor::Cursor => folders(&home.base.join(".cursor").join("projects"))
            .flat_map(|folder| folders(&folder.join("agent-transcripts")))
            .filter_map(|dir| {
                let id = dir.file_name()?.to_str()?.to_owned();
                let path = dir.join(format!("{id}.jsonl"));
                path.is_file().then(|| session(&id, path)).flatten()
            })
            .collect(),
        // Read by their own commands, or not at all.
        Vendor::Hermes | Vendor::OpenCode | Vendor::Antigravity => Vec::new(),
    }
}

/// `rollout-2026-05-07T17-24-21-<thread>.jsonl[.zst]`: the thread's id.
fn rollout_id(name: &str) -> Option<&str> {
    let rest = name.strip_prefix("rollout-")?;
    let rest = rest.strip_suffix(".zst").unwrap_or(rest);
    rest.strip_suffix(".jsonl")?.get(20..)
}

fn entries(dir: &Path) -> impl Iterator<Item = PathBuf> + use<> {
    std::fs::read_dir(dir)
        .into_iter()
        .flat_map(|read| read.flatten())
        .map(|entry| entry.path())
}

fn folders(dir: &Path) -> impl Iterator<Item = PathBuf> + use<> {
    std::fs::read_dir(dir)
        .into_iter()
        .flat_map(|read| read.flatten().take(DIRS_LIMIT))
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
}

/// What the lines at a file's start and end say beside the words.
#[derive(Default)]
struct Facts {
    /// The folders it names, in order. Claude Code can move a session to another.
    cwds: Vec<String>,
    /// The name the person gave it, and the one the agent made.
    given: Option<String>,
    made: Option<String>,
    first_at: Millis,
    last_at: Millis,
    /// Ghost started it.
    ghost: bool,
    /// An agent started it for itself.
    side: bool,
}

impl Facts {
    fn cwd(&mut self, value: &Value) {
        if let Some(cwd) = value.as_str().filter(|cwd| !cwd.is_empty())
            && self.cwds.last().is_none_or(|last| last != cwd)
        {
            self.cwds.push(cwd.to_owned());
        }
    }

    fn at(&mut self, at: Millis) {
        if at > 0 {
            if self.first_at == 0 {
                self.first_at = at;
            }
            self.last_at = self.last_at.max(at);
        }
    }

    fn take(&mut self, vendor: Vendor, value: &Value) {
        if let Some(at) = value["timestamp"].as_str().and_then(rfc3339_millis) {
            self.at(at);
        }
        let kind = value["type"].as_str().unwrap_or("");
        match (vendor, kind) {
            (Vendor::Claude, "custom-title") => name(&mut self.given, &value["customTitle"]),
            (Vendor::Claude, "ai-title") => name(&mut self.made, &value["aiTitle"]),
            (Vendor::Claude, "relocated") => self.cwd(&value["relocatedCwd"]),
            (Vendor::Claude, _) => self.cwd(&value["cwd"]),
            (Vendor::Codex, "session_meta") => {
                let meta = &value["payload"];
                self.cwd(&meta["cwd"]);
                self.ghost = meta["originator"]
                    .as_str()
                    .is_some_and(|who| GHOST.contains(&who));
                let by = &meta["thread_source"];
                self.side =
                    !(by.is_null() || by == "user") || !meta["source"]["subagent"].is_null();
            }
            (Vendor::Pi, "session") => {
                self.cwd(&value["cwd"]);
                name(&mut self.made, &value["title"]);
            }
            (Vendor::Pi, "session_info") => name(&mut self.given, &value["name"]),
            _ => {}
        }
    }
}

fn name(into: &mut Option<String>, value: &Value) {
    if let Some(text) = value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        *into = Some(text.to_owned());
    }
}

/// Reads one file's start and end.
fn head(session: &Session) -> io::Result<Seen> {
    let mut lines = Lines::open(&session.path)?;
    let mut reading = Reading::new(session.vendor);
    let mut facts = Facts::default();
    let mut any = false;
    let mut broken = 0u32;
    while reading.first().is_none() && lines.read() < HEAD_BYTES {
        let line = match lines.next()? {
            Some(Line::Text(line)) => line,
            Some(Line::TooLong) => continue,
            None => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = read(&line) else {
            broken += 1;
            continue;
        };
        any = true;
        facts.take(session.vendor, &value);
        if facts.ghost {
            return Ok(Seen::Ghost);
        }
        if facts.side {
            return Ok(Seen::Nothing);
        }
        reading.value(&value);
    }
    let Some(first) = reading.first().map(|turn| first_words(&turn.prompt)) else {
        // A file that holds something, none of which can be read, is not an empty session.
        return if any || broken == 0 {
            Ok(Seen::Nothing)
        } else {
            Err(io::ErrorKind::InvalidData.into())
        };
    };
    beside(session, &mut facts);
    if !packed(&session.path) {
        for line in tail(&session.path, TAIL_BYTES)? {
            if let Ok(value) = read(&line) {
                facts.take(session.vendor, &value);
            }
        }
    }
    let Some(cwd) = folder_of(session, &facts) else {
        return Ok(Seen::Nothing);
    };
    // A packed file keeps the time it was last written at; one that names no times has only that.
    let last_at = if packed(&session.path) || facts.last_at == 0 {
        session.modified.max(facts.last_at)
    } else {
        facts.last_at
    };
    Ok(Seen::Chat(Box::new(Found {
        agent: session.agent,
        session: session.id.clone(),
        cwd,
        title: facts.given.or(facts.made).map(|title| first_words(&title)),
        first,
        first_at: if facts.first_at == 0 {
            last_at
        } else {
            facts.first_at
        },
        last_at,
        source: Source::File {
            vendor: session.vendor,
            path: session.path.clone(),
        },
    })))
}

/// What stands beside a session's file about it.
fn beside(session: &Session, facts: &mut Facts) {
    let Some(dir) = session.path.parent() else {
        return;
    };
    let time = |value: &Value| value.as_str().and_then(rfc3339_millis).unwrap_or(0);
    match session.vendor {
        Vendor::Grok => {
            if let Some(summary) = record(&dir.join("summary.json")) {
                facts.cwd(&summary["info"]["cwd"]);
                facts.at(time(&summary["created_at"]));
                facts.at(time(&summary["updated_at"]));
                facts.at(time(&summary["last_active_at"]));
                name(&mut facts.made, &summary["session_summary"]);
                name(&mut facts.made, &summary["generated_title"]);
            }
        }
        Vendor::Cursor => {
            // `projects/<folder>/agent-transcripts/<id>/<id>.jsonl`, and `chats/<any>/<id>/meta.json`.
            let Some(project) = dir.parent().and_then(Path::parent) else {
                return;
            };
            let chats = project
                .parent()
                .and_then(Path::parent)
                .map(|cursor| cursor.join("chats"));
            let meta = chats
                .into_iter()
                .flat_map(|chats| folders(&chats))
                .find_map(|workspace| record(&workspace.join(&session.id).join("meta.json")));
            if let Some(meta) = meta {
                facts.cwd(&meta["cwd"]);
                facts.at(meta["createdAtMs"].as_i64().unwrap_or(0));
                facts.at(meta["updatedAtMs"].as_i64().unwrap_or(0));
                name(&mut facts.made, &meta["name"]);
            } else if let Some(trusted) = record(&project.join(".workspace-trusted")) {
                facts.cwd(&trusted["workspacePath"]);
            }
        }
        _ => {}
    }
}

fn record(path: &Path) -> Option<Value> {
    let file = std::fs::File::open(path).ok()?.take(RECORD_BYTES);
    serde_json::from_reader(io::BufReader::new(file)).ok()
}

/// The folder a session belongs to. Claude Code finds a session again only from the folder its file
/// lies under, whose name spells it, so of several the one spelled so counts.
fn folder_of(session: &Session, facts: &Facts) -> Option<String> {
    let first = facts.cwds.first()?;
    if session.vendor != Vendor::Claude || facts.cwds.len() == 1 {
        return Some(first.clone());
    }
    let under = session.path.parent()?.file_name()?.to_str()?;
    let spelled = |cwd: &&String| {
        cwd.chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect::<String>()
            .eq_ignore_ascii_case(under)
    };
    Some(facts.cwds.iter().find(spelled).unwrap_or(first).clone())
}

/// The names Codex keeps for its threads, the last one given to each.
fn codex_names(homes: &[Home]) -> HashMap<String, String> {
    let mut names = HashMap::new();
    for home in homes.iter().filter(|home| home.vendor == Vendor::Codex) {
        let Ok(mut lines) = Lines::open(&home.base.join("session_index.jsonl")) else {
            continue;
        };
        while let Ok(Some(line)) = lines.next() {
            let Line::Text(line) = line else { continue };
            let Ok(value) = read(&line) else { continue };
            let mut title = None;
            name(&mut title, &value["thread_name"]);
            if let (Some(id), Some(title)) = (value["id"].as_str(), title) {
                names.insert(id.to_owned(), first_words(&title));
            }
        }
    }
    names
}

/// The first line that says something, cut to a name's length.
pub(in crate::session) fn first_words(text: &str) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    cap_chars(line.to_owned(), NAME_CHARS)
}

#[cfg(test)]
mod tests;
