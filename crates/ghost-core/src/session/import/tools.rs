//! Agents that keep their sessions where only their own command reads them: Hermes and OpenCode.
//! The command runs when the person asks for it and never before. It prints what it has and changes
//! nothing, and one that says nothing for too long is ended.
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use ghost_drivers::json_line::read;
use ghost_protocol::chat_import::ChatImportReason;
use serde_json::Value;

use super::list::{Found, Listed, Source, first_words};
use crate::session::terminal_import::{
    Cli, Imported, Reading, Vendor, epoch_millis, hermes_turns, json_in, opencode_export, plain_id,
};

/// How long a command may say nothing. Hermes reads all it has before it prints the first line.
const SILENCE: Duration = Duration::from_secs(120);
/// Folders OpenCode is asked about one by one, where it cannot be asked for all at once.
const FOLDERS_LIMIT: usize = 64;

/// OpenCode's sessions with the first thing the person said in each. Its own command answers it;
/// side sessions of its helpers have a parent.
const OPENCODE_SESSIONS: &str = "SELECT s.id, s.title, s.directory, s.time_created AS created, s.time_updated AS updated, \
(SELECT substr(json_extract(p.data,'$.text'),1,1000) FROM message m JOIN part p ON p.message_id=m.id \
WHERE m.session_id=s.id AND json_extract(m.data,'$.role')='user' AND json_extract(p.data,'$.type')='text' \
AND json_extract(p.data,'$.synthetic') IS NOT 1 ORDER BY m.time_created, m.id, p.id LIMIT 1) AS first \
FROM session s WHERE s.parent_id IS NULL ORDER BY s.time_updated DESC LIMIT 50000";

/// What Hermes calls the sessions nobody holds: its own helpers', its schedules' and its services'.
const HERMES_OWN: [&str; 10] = [
    "cron",
    "subagent",
    "kanban",
    "tool",
    "oneshot",
    "batch",
    "curator",
    "a2a",
    "webhook",
    "api_server",
];

/// An agent that is asked, with its own command.
#[derive(Debug, Clone)]
pub(super) struct Tool {
    /// By agent id.
    pub agent: &'static str,
    pub vendor: Vendor,
    pub cli: Cli,
}

/// What reading one session gave.
pub(super) type Whole = Result<Imported, ChatImportReason>;

impl Tool {
    /// The chats it has. `folders` are the ones other chats were found in. `None` when `progress`
    /// said to stop, and an error when no answer could be read.
    pub fn list(
        &self,
        folders: &[PathBuf],
        known: &dyn Fn(&str, &str) -> bool,
        progress: &mut dyn FnMut(u32, u32) -> bool,
    ) -> Option<Result<Listed, ()>> {
        match self.vendor {
            Vendor::Hermes => self.hermes(known, progress),
            Vendor::OpenCode => self.opencode(folders, known, progress),
            _ => Some(Err(())),
        }
    }

    fn found(&self, session: &Value, title: &Value, first: String, times: (i64, i64)) -> Found {
        let text = |value: &Value| value.as_str().unwrap_or_default().trim().to_owned();
        Found {
            agent: self.agent,
            session: text(&session["id"]),
            cwd: text(match self.vendor {
                Vendor::Hermes => &session["cwd"],
                _ => &session["directory"],
            }),
            title: Some(first_words(&text(title))).filter(|title| !title.is_empty()),
            first,
            first_at: times.0,
            last_at: times.1.max(times.0),
            source: Source::Command,
        }
    }

    fn hermes(
        &self,
        known: &dyn Fn(&str, &str) -> bool,
        progress: &mut dyn FnMut(u32, u32) -> bool,
    ) -> Option<Result<Listed, ()>> {
        let mut listed = Listed::default();
        let mut seen = 0u32;
        let mut stopped = false;
        let ended = self.exported(&|| false, &mut |line| {
            seen += 1;
            match line.and_then(|line| read(line).ok()) {
                Some(session) => {
                    if let Some(found) = self.hermes_chat(&session) {
                        if known(self.agent, &found.session) {
                            listed.known += 1;
                        } else {
                            listed.found.push(found);
                        }
                    }
                }
                None => listed.unreadable += 1,
            }
            let chats = u32::try_from(listed.found.len()).unwrap_or(u32::MAX);
            stopped = !progress(seen, chats);
            !stopped
        });
        if stopped {
            return None;
        }
        Some(if ended { Ok(listed) } else { Err(()) })
    }

    /// A session of Hermes a person held about a folder. What was said to it in a messenger stays
    /// there.
    fn hermes_chat(&self, session: &Value) -> Option<Found> {
        let own = session["source"]
            .as_str()
            .is_some_and(|source| HERMES_OWN.contains(&source));
        let messenger = session["chat_id"].as_str().is_some_and(|id| !id.is_empty());
        if own
            || messenger
            || session["hidden"] == 1
            || !session["id"].as_str().is_some_and(plain_id)
        {
            return None;
        }
        let mut reading = Reading::new(Vendor::Hermes);
        for message in session["messages"].as_array().into_iter().flatten() {
            reading.value(message);
            if reading.first().is_some() {
                break;
            }
        }
        let first = first_words(&reading.first()?.prompt);
        let time = |name: &str| epoch_millis(&session[name]).unwrap_or(0);
        let last = session["messages"]
            .as_array()
            .and_then(|messages| epoch_millis(&messages.last()?["timestamp"]))
            .unwrap_or(0);
        let times = (time("started_at"), time("last_activity_at").max(last));
        Some(self.found(session, &session["title"], first, times)).filter(|one| !one.cwd.is_empty())
    }

    fn opencode(
        &self,
        folders: &[PathBuf],
        known: &dyn Fn(&str, &str) -> bool,
        progress: &mut dyn FnMut(u32, u32) -> bool,
    ) -> Option<Result<Listed, ()>> {
        let somewhere = std::env::temp_dir();
        let sessions = |text: String| match json_in(&text) {
            Some(Value::Array(sessions)) => Some(sessions),
            _ => None,
        };
        if !progress(0, 0) {
            return None;
        }
        let all = self
            .cli
            .run(&somewhere, &["db", OPENCODE_SESSIONS, "--format", "json"])
            .and_then(sessions);
        let rows = match all {
            Some(rows) => rows,
            // Without that command it answers for one folder's repository at a time.
            None => {
                let mut rows = Vec::new();
                let mut answered = false;
                for folder in folders.iter().take(FOLDERS_LIMIT) {
                    if !progress(0, u32::try_from(rows.len()).unwrap_or(u32::MAX)) {
                        return None;
                    }
                    let args = ["session", "list", "--format", "json", "-n", "1000"];
                    if let Some(some) = self.cli.run(folder, &args).and_then(sessions) {
                        answered = true;
                        rows.extend(some);
                    }
                }
                if !answered {
                    return Some(Err(()));
                }
                rows
            }
        };
        let mut listed = Listed::default();
        let mut ids = HashSet::new();
        for row in &rows {
            let Some(id) = row["id"].as_str().filter(|id| plain_id(id)) else {
                continue;
            };
            if !ids.insert(id.to_owned()) {
                continue;
            }
            if let Some(found) = self.opencode_chat(row) {
                if known(self.agent, id) {
                    listed.known += 1;
                } else {
                    listed.found.push(found);
                }
            }
        }
        progress(
            u32::try_from(rows.len()).unwrap_or(u32::MAX),
            u32::try_from(listed.found.len()).unwrap_or(u32::MAX),
        )
        .then_some(Ok(listed))
    }

    /// A session of OpenCode, unless it says that nobody said anything in it.
    fn opencode_chat(&self, row: &Value) -> Option<Found> {
        // Until it finds a name, OpenCode calls a session "New session - <the time>".
        let named = row["title"]
            .as_str()
            .is_some_and(|title| !title.starts_with("New session - "));
        let first = match row.get("first") {
            Some(first) => first_words(first.as_str()?),
            None => first_words(row["title"].as_str().unwrap_or_default()),
        };
        if first.is_empty() {
            return None;
        }
        let time = |name: &str| epoch_millis(&row[name]).unwrap_or(0);
        let title = if named { &row["title"] } else { &Value::Null };
        Some(self.found(row, title, first, (time("created"), time("updated"))))
            .filter(|one| !one.cwd.is_empty())
    }

    /// Reads the chosen sessions whole and hands each over as it comes, until `each` says to stop.
    /// Every one is answered for, once.
    pub fn read(
        &self,
        chosen: &HashSet<String>,
        stop: &dyn Fn() -> bool,
        each: &mut dyn FnMut(&str, Whole) -> bool,
    ) {
        if self.vendor == Vendor::OpenCode {
            for id in chosen {
                if stop() || !each(id, self.opencode_whole(id)) {
                    return;
                }
            }
            return;
        }
        let mut left = chosen.clone();
        let mut going = true;
        let ended = self.exported(stop, &mut |line| {
            let session = line.and_then(|line| read(line).ok());
            if let Some(session) = session
                && let Some(id) = session["id"].as_str().and_then(|id| left.take(id))
            {
                going = each(&id, said(hermes_turns(&session, 0)));
            }
            going && !left.is_empty()
        });
        // It has all that was asked for, or its answer broke off.
        let reason = if ended {
            ChatImportReason::Gone
        } else {
            ChatImportReason::NoAnswer
        };
        for id in left {
            if !going || stop() {
                return;
            }
            going = each(&id, Err(reason));
        }
    }

    fn opencode_whole(&self, id: &str) -> Whole {
        let somewhere = std::env::temp_dir();
        // Version 2 has the command under `session`.
        let text = [&["export", id][..], &["session", "export", id]]
            .into_iter()
            .find_map(|args| self.cli.run(&somewhere, args))
            .ok_or(ChatImportReason::NoAnswer)?;
        let read = opencode_export(&text, 0);
        if read.turns.is_empty() && read.skipped > 0 {
            return Err(ChatImportReason::Unreadable);
        }
        said(read)
    }

    /// Every session Hermes has, a line for each. True when it said all it had to, or `each` had
    /// enough.
    fn exported(
        &self,
        stop: &dyn Fn() -> bool,
        each: &mut dyn FnMut(Option<&str>) -> bool,
    ) -> bool {
        let args = ["sessions", "export", "--format", "jsonl", "--yes", "-"];
        self.cli
            .lines(&std::env::temp_dir(), &args, SILENCE, stop, each)
    }
}

/// A session is a chat when a person said something in it.
fn said(read: Imported) -> Whole {
    if read.turns.is_empty() {
        Err(ChatImportReason::Empty)
    } else {
        Ok(read)
    }
}

/// Whether Antigravity has conversations here. They are binary, and only it reads them.
pub(super) fn antigravity_has_some(home: &Path) -> bool {
    std::fs::read_dir(home.join("conversations"))
        .is_ok_and(|files| files.flatten().any(|file| file.path().is_file()))
}

#[cfg(test)]
mod tests;
