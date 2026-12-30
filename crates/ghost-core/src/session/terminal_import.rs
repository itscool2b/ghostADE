//! A terminal chat's conversation, read back from its agent's own session record
//! (docs/superpowers/plans/2026-11-06-terminal-chats.md, decision 4 and "Every agent"): Claude
//! Code's `<config>/projects/<folder>/<session>.jsonl`, Codex's
//! `<home>/sessions/**/rollout-*-<thread>.jsonl`, Grok Build's
//! `<home>/sessions/<folder>/<id>/chat_history.jsonl`, Pi's and oh-my-pi's
//! `<agent dir>/sessions/<folder>/<time>_<id>.jsonl`, and Hermes' and OpenCode's through their own
//! export commands.
//! Only what the terminal added is read (from the file's length when it opened), as turns of a
//! prompt and the agent's answer text; tool calls, thinking, injected context and lines that do not
//! parse are left out and counted. Reads are bounded; nothing here writes.
//!
//! Each turn also keeps the line edits its agent's edit tools made, for the Dashboard's AI line
//! edits (`chatstore::line_edits`), counted as Chat counts them: Claude Code's edits that got a
//! result without an error, Codex's completed file changes, Pi's and oh-my-pi's edits whose result
//! is not an error, and Cursor's, Hermes' and OpenCode's edit tools (Cursor and Hermes record no
//! result to check). Grok Build's history records no tool calls, and Antigravity's is not read.
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use std::collections::HashMap;

use ghost_drivers::json_line::read;
use ghost_protocol::Millis;
use serde_json::Value;

use crate::chatstore::line_edits::{edit_tool, input_lines, line_count, patch_lines};

/// The most a terminal's session can add that one import reads.
pub(crate) const READ_LIMIT: u64 = 64 * 1024 * 1024;
/// Folders a session file is looked for in, at most.
const DIRS_LIMIT: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Vendor {
    Claude,
    Codex,
    Grok,
    /// Pi and oh-my-pi.
    Pi,
    /// Read through `hermes sessions export`.
    Hermes,
    /// Read through `opencode export`.
    OpenCode,
    /// Its conversations are binary: a new one's ID is learned, its turns are not read.
    Antigravity,
    /// Cursor: `<home>/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl`.
    Cursor,
}

/// One exchange from the terminal: what the person typed, and the agent's answer text.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ImportedTurn {
    pub prompt: String,
    pub answer: String,
    pub started_at: Millis,
    pub ended_at: Millis,
    /// The lines each completed edit changed, with when it was made (0 when the record does not
    /// say: the turn's start stands in).
    pub edits: Vec<(Millis, u64)>,
}

/// The lines an edit call's input changes, by its tool's name: 0 for a tool that does not edit.
fn tool_edit(name: &str, input: &Value) -> u64 {
    if edit_tool(name) {
        input_lines(input)
    } else {
        0
    }
}

/// The lines Codex's file changes made: a hunk per updated file, a new or deleted file's text.
fn codex_changes(changes: &Value) -> u64 {
    let list: Vec<&Value> = match changes {
        Value::Object(map) => map.values().collect(),
        Value::Array(list) => list.iter().collect(),
        _ => Vec::new(),
    };
    list.into_iter()
        .map(|change| match change["type"].as_str() {
            Some("update") => patch_lines(change["unified_diff"].as_str().unwrap_or("")),
            _ => line_count(change["content"].as_str().unwrap_or("")),
        })
        .fold(0, u64::saturating_add)
}

/// The turns read, and how many lines were left out because they did not parse.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Imported {
    pub turns: Vec<ImportedTurn>,
    pub skipped: usize,
    /// Not all that was said is here: the read stopped at `READ_LIMIT`, or it was more than one
    /// session keeps. The rest stays in the agent's file.
    pub truncated: bool,
}

/// Claude Code's session file for `session_id` under its config folder (an added account's
/// `CLAUDE_CONFIG_DIR`, or `~/.claude`): found by name in any project folder, since the folder's
/// name is Claude Code's own spelling of the path.
pub(crate) fn claude_session(config: &Path, session_id: &str) -> Option<PathBuf> {
    if !plain_id(session_id) {
        return None;
    }
    let name = format!("{session_id}.jsonl");
    std::fs::read_dir(config.join("projects"))
        .ok()?
        .flatten()
        .take(DIRS_LIMIT)
        .map(|entry| entry.path().join(&name))
        .find(|path| path.is_file())
}

/// Codex's rollout for `thread_id` under its home (`CODEX_HOME`, or `~/.codex`).
pub(crate) fn codex_session(home: &Path, thread_id: &str) -> Option<PathBuf> {
    if !plain_id(thread_id) {
        return None;
    }
    let (plain, packed) = (
        format!("-{thread_id}.jsonl"),
        format!("-{thread_id}.jsonl.zst"),
    );
    let mut found = None;
    for path in rollouts(home, usize::MAX) {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.ends_with(&plain) {
            return Some(path);
        }
        // Codex packs a rollout it has not touched for a while, and may still hold both.
        if name.ends_with(&packed) {
            found = Some(path);
        }
    }
    found
}

/// A new Codex terminal session names itself: the newest rollout begun in `folder` at or after
/// `since` (milliseconds), with its thread ID.
pub(crate) fn newest_codex_session(
    home: &Path,
    folder: &Path,
    since: Millis,
) -> Option<(PathBuf, String)> {
    let mut found: Option<(Millis, PathBuf, String)> = None;
    for path in rollouts(home, NEWEST_DAYS) {
        let Some((id, cwd, at)) = codex_meta(&path) else {
            continue;
        };
        if at + 2000 < since || !same_folder(&cwd, folder) {
            continue;
        }
        if found.as_ref().is_none_or(|(best, _, _)| at > *best) {
            found = Some((at, path, id));
        }
    }
    found.map(|(_, path, id)| (path, id))
}

/// The file's length now: an import later starts after what is already there.
pub(crate) fn length(path: &Path) -> u64 {
    std::fs::metadata(path).map_or(0, |meta| meta.len())
}

/// The turns the file gained after `from` bytes. A file now shorter than `from` was rewritten, and
/// is read from its start.
pub(crate) fn read_since(vendor: Vendor, path: &Path, from: u64) -> Imported {
    let Ok(mut file) = std::fs::File::open(path) else {
        return Imported::default();
    };
    let len = file.metadata().map_or(0, |meta| meta.len());
    let start = if from > len { 0 } else { from };
    if file.seek(SeekFrom::Start(start)).is_err() {
        return Imported::default();
    }
    let mut bytes = Vec::new();
    let truncated = len.saturating_sub(start) > READ_LIMIT;
    if file.take(READ_LIMIT).read_to_end(&mut bytes).is_err() {
        return Imported::default();
    }
    // A partly written last line (the agent still writing) is left for later.
    if let Some(end) = bytes.iter().rposition(|byte| *byte == b'\n') {
        bytes.truncate(end + 1);
    } else {
        bytes.clear();
    }
    let mut imported = parse(vendor, &String::from_utf8_lossy(&bytes));
    imported.truncated |= truncated;
    imported
}

/// The most of one session's words that is kept, the newest. No conversation comes near it.
const WORDS_LIMIT: usize = 8 * 1024 * 1024;
/// What a turn counts for besides its words, so the number of turns has an end too.
const TURN_COST: usize = 1024;
/// The longest prompt and the longest answer that are kept. What is longer was pasted, or is a
/// file.
const PROMPT_LIMIT: usize = 1024 * 1024;
const ANSWER_LIMIT: usize = 2 * 1024 * 1024;

/// A session while it is read, a line at a time: the turns so far, the one still open, and the edit
/// calls that wait for their result (id, when, lines). What was said in a session is small, and the
/// file around it can be larger than memory should hold.
pub(crate) struct Reading {
    vendor: Vendor,
    out: Imported,
    open: Option<ImportedTurn>,
    /// The open turn is a slash command. It stands only once the agent answered it: `/clear` and
    /// its like are for the program.
    command: bool,
    pending: HashMap<String, (Millis, u64)>,
    /// What the turns that are kept come to, and how many were let go of for it.
    words: usize,
    gone: usize,
}

/// Reads a whole text of lines.
pub(crate) fn parse(vendor: Vendor, text: &str) -> Imported {
    let mut reading = Reading::new(vendor);
    for line in text.lines() {
        reading.line(line);
    }
    reading.finish()
}

impl Reading {
    pub(crate) fn new(vendor: Vendor) -> Self {
        Self {
            vendor,
            out: Imported::default(),
            open: None,
            command: false,
            pending: HashMap::new(),
            words: 0,
            gone: 0,
        }
    }

    /// The session's next line. One that does not parse is left out and counted.
    pub(crate) fn line(&mut self, line: &str) {
        if line.trim().is_empty() {
            return;
        }
        match read(line) {
            Ok(value) => self.value(&value),
            Err(_) => self.out.skipped += 1,
        }
    }

    /// A line that was passed over.
    pub(crate) fn unread(&mut self) {
        self.out.skipped += 1;
    }

    /// The session's next record: a line of its file, or a message of what the agent's own command
    /// printed for it.
    pub(crate) fn value(&mut self, value: &Value) {
        match self.vendor {
            Vendor::Claude => self.claude(value),
            Vendor::Codex => self.codex(value),
            Vendor::Grok => self.grok(value),
            Vendor::Pi => self.pi(value),
            Vendor::Hermes => self.hermes(value),
            Vendor::OpenCode => self.opencode(value),
            Vendor::Cursor => self.cursor(value),
            Vendor::Antigravity => {}
        }
    }

    /// The first turn, once there is one that will stay.
    pub(crate) fn first(&self) -> Option<&ImportedTurn> {
        self.out.turns.first().or_else(|| {
            self.open
                .as_ref()
                .filter(|turn| !self.command || !turn.answer.is_empty())
        })
    }

    pub(crate) fn finish(mut self) -> Imported {
        self.close();
        self.out.turns.drain(..self.gone);
        self.out
    }

    /// The person said something, which ends the open turn and begins the next.
    fn asked(&mut self, prompt: &str, at: Millis) {
        let prompt = prompt.trim();
        if prompt.is_empty() {
            return;
        }
        self.close();
        let kept = &prompt[..prompt.floor_char_boundary(PROMPT_LIMIT)];
        self.out.truncated |= kept.len() < prompt.len();
        self.open = Some(ImportedTurn {
            prompt: kept.to_owned(),
            answer: String::new(),
            started_at: at,
            ended_at: at,
            edits: Vec::new(),
        });
    }

    /// The agent said something, in answer to the open turn.
    fn answered(&mut self, text: &str, at: Millis) {
        if let Some(turn) = self.open.as_mut() {
            if turn.answer.len() < ANSWER_LIMIT {
                append(&mut turn.answer, text);
            } else {
                self.out.truncated |= !text.trim().is_empty();
            }
            if turn.answer.len() > ANSWER_LIMIT {
                let end = turn.answer.floor_char_boundary(ANSWER_LIMIT);
                turn.answer.truncate(end);
                self.out.truncated = true;
            }
            turn.ended_at = turn.ended_at.max(at);
        }
    }

    /// The agent changed `lines` lines of a file.
    fn edited(&mut self, at: Millis, lines: u64) {
        if let Some(turn) = self.open.as_mut().filter(|_| lines > 0) {
            turn.edits.push((at, lines));
        }
    }

    /// An edit began, and counts once its result says that it was made.
    fn editing(&mut self, id: &Value, at: Millis, lines: u64) {
        if let (Some(id), true) = (id.as_str(), lines > 0) {
            self.pending.insert(id.to_owned(), (at, lines));
        }
    }

    fn edit_done(&mut self, id: &Value, made: bool) {
        if let Some((at, lines)) = id.as_str().and_then(|id| self.pending.remove(id))
            && made
        {
            self.edited(at, lines);
        }
    }

    fn close(&mut self) {
        if let Some(turn) = self.open.take()
            && !(self.command && turn.answer.is_empty() && turn.edits.is_empty())
        {
            self.words += cost(&turn);
            self.out.turns.push(turn);
            while self.words > WORDS_LIMIT {
                let Some(oldest) = self.out.turns.get_mut(self.gone) else {
                    break;
                };
                self.words -= cost(&std::mem::take(oldest));
                self.gone += 1;
                self.out.truncated = true;
            }
        }
        self.command = false;
    }

    /// Claude Code's lines: a user line with text (a string, or text parts) opens a turn; assistant
    /// text parts are its answer. Words typed while the agent worked stand in a line of their own
    /// (`queued_command`). Tool results, thinking, tool calls, sidechains, meta lines, the summary
    /// that opens a compacted conversation, and what Claude Code itself writes as user lines are
    /// left out.
    fn claude(&mut self, value: &Value) {
        if value["isSidechain"] == true || value["isMeta"] == true {
            return;
        }
        let at = line_millis(value);
        let content = &value["message"]["content"];
        let parts = content.as_array().map(Vec::as_slice).unwrap_or_default();
        match value["type"].as_str() {
            Some("user") => {
                for part in parts.iter().filter(|part| part["type"] == "tool_result") {
                    self.edit_done(&part["tool_use_id"], part["is_error"] != true);
                }
                if typed(value) {
                    self.claude_prompt(&text_of(content), at);
                }
            }
            Some("attachment") => {
                let queued = &value["attachment"];
                if queued["type"] == "queued_command"
                    && queued["commandMode"] == "prompt"
                    && queued["isMeta"] != true
                    && typed(queued)
                {
                    self.claude_prompt(&text_of(&queued["prompt"]), at);
                }
            }
            Some("assistant") => {
                for part in parts.iter().filter(|part| part["type"] == "tool_use") {
                    let lines = tool_edit(part["name"].as_str().unwrap_or(""), &part["input"]);
                    self.editing(&part["id"], at, lines);
                }
                self.answered(&text_of(content), at);
            }
            _ => {}
        }
    }

    fn claude_prompt(&mut self, text: &str, at: Millis) {
        let text = text.trim();
        if let Some(command) = slash_command(text) {
            self.asked(&command, at);
            self.command = true;
        } else if !wrapper(text) {
            self.asked(text, at);
        }
    }

    /// Codex's rollout: a user message opens a turn, its parts without what Codex puts around the
    /// person's words ([`codex_words`]); assistant `output_text` is its answer.
    fn codex(&mut self, value: &Value) {
        let at = line_millis(value);
        let payload = &value["payload"];
        if value["type"] == "event_msg" && payload["type"] == "item_completed" {
            let item = &payload["item"];
            if item["type"] == "FileChange" && item["status"] == "completed" {
                let when = payload["completed_at_ms"].as_i64().unwrap_or(at);
                self.edited(when, codex_changes(&item["changes"]));
            }
            return;
        }
        if value["type"] != "response_item" || payload["type"] != "message" {
            return;
        }
        let Value::Array(parts) = &payload["content"] else {
            return;
        };
        match payload["role"].as_str() {
            Some("user") => {
                let prompt = parts
                    .iter()
                    .filter(|part| part["type"] == "input_text")
                    .filter_map(|part| part["text"].as_str())
                    .filter_map(codex_words)
                    .collect::<Vec<_>>()
                    .join("\n\n");
                self.asked(&prompt, at);
            }
            Some("assistant") => self.answered(&joined(parts, "output_text"), at),
            _ => {}
        }
    }

    /// Grok Build's history: a prompt (a user line with `prompt_index`, its text in `<user_query>`)
    /// opens a turn; assistant content is its answer. What Grok Build writes itself as user lines is
    /// left out: lines with `synthetic_reason` (reminders) and tagged context without a prompt index
    /// (`<user_info>`, `<rules>`), as are reasoning and system lines.
    fn grok(&mut self, value: &Value) {
        match value["type"].as_str() {
            Some("user") if value["synthetic_reason"].is_null() => {
                let text = text_of(&value["content"]);
                match user_query(&text) {
                    Some(inner) => self.asked(inner, 0),
                    None if value["prompt_index"].is_null() && text.trim().starts_with('<') => {}
                    None => self.asked(&text, 0),
                }
            }
            Some("assistant") => self.answered(&text_of(&value["content"]), 0),
            _ => {}
        }
    }

    /// Pi's (and oh-my-pi's) session: a user message opens a turn; assistant text parts are its
    /// answer. Tool calls, tool results, thinking and session entries are left out.
    fn pi(&mut self, value: &Value) {
        if value["type"] != "message" {
            return;
        }
        let message = &value["message"];
        let at = match line_millis(value) {
            0 => message["timestamp"].as_i64().unwrap_or(0),
            at => at,
        };
        match message["role"].as_str() {
            Some("user") => self.asked(&text_of(&message["content"]), at),
            Some("assistant") => {
                for part in message["content"].as_array().into_iter().flatten() {
                    if part["type"] == "toolCall" {
                        let name = part["name"].as_str().unwrap_or("");
                        self.editing(&part["id"], at, tool_edit(name, &part["arguments"]));
                    }
                }
                self.answered(&text_of(&message["content"]), at);
            }
            Some("toolResult") => {
                self.edit_done(&message["toolCallId"], message["isError"] != true);
            }
            _ => {}
        }
    }

    /// A message of a session `hermes sessions export` printed, unless the person took it back or
    /// Hermes wrote it to itself.
    fn hermes(&mut self, message: &Value) {
        const TO_ITSELF: [&str; 9] = [
            "hidden",
            "note",
            "auto_continue",
            "model_switch",
            "synthesized",
            "process_complete",
            "async_delegation_complete",
            "internal_notification",
            "final",
        ];
        let undone = message["active"] == 0 && message["compacted"] != 1;
        if undone || message["_compressed_summary"] == true {
            return;
        }
        let at = epoch_millis(&message["timestamp"]).unwrap_or(0);
        let text = text_of(&message["content"]);
        match message["role"].as_str() {
            Some("user") => {
                let kind = message["display_kind"].as_str().unwrap_or("");
                if !TO_ITSELF.contains(&kind) && message["observed"] != 1 {
                    self.asked(&text, at);
                }
            }
            Some("assistant") => {
                self.answered(&text, at);
                for call in message["tool_calls"].as_array().into_iter().flatten() {
                    let function = if call["function"].is_object() {
                        &call["function"]
                    } else {
                        call
                    };
                    let arguments = match &function["arguments"] {
                        Value::String(json) => read(json).unwrap_or_default(),
                        other => other.clone(),
                    };
                    self.edited(
                        at,
                        tool_edit(function["name"].as_str().unwrap_or(""), &arguments),
                    );
                }
            }
            _ => {}
        }
    }

    /// A message of a session OpenCode exported.
    fn opencode(&mut self, message: &Value) {
        let info = &message["info"];
        let at = opencode_created(info).unwrap_or(0);
        let parts = message["parts"].as_array().into_iter().flatten();
        let text = parts
            .clone()
            .filter(|part| part["type"] == "text" && part["synthetic"] != true)
            .filter_map(|part| part["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        match info["role"].as_str() {
            Some("user") => self.asked(&text, at),
            Some("assistant") => {
                let done = epoch_millis(&info["time"]["completed"]).unwrap_or(at);
                self.answered(&text, done);
                for part in parts {
                    let state = &part["state"];
                    if part["type"] == "tool" && state["status"] == "completed" {
                        let when = epoch_millis(&state["time"]["end"]).unwrap_or(done);
                        let name = part["tool"].as_str().unwrap_or("");
                        self.edited(when, tool_edit(name, &state["input"]));
                    }
                }
            }
            _ => {}
        }
    }

    /// Cursor's transcript: a user line opens a turn with the person's words (inside the
    /// `<user_query>` Cursor wraps them in, after its `<timestamp>`); assistant text is its answer.
    fn cursor(&mut self, value: &Value) {
        let content = &value["message"]["content"];
        let text = text_of(content);
        match value["role"].as_str() {
            Some("user") => match user_query(&text) {
                Some(inner) => self.asked(inner, 0),
                None if text.trim_start().starts_with('<') => {}
                None => self.asked(&text, 0),
            },
            Some("assistant") => {
                self.answered(&text, 0);
                for part in content.as_array().into_iter().flatten() {
                    if part["type"] == "tool_use" {
                        let name = part["name"].as_str().unwrap_or("");
                        self.edited(0, tool_edit(name, &part["input"]));
                    }
                }
            }
            _ => {}
        }
    }
}

fn cost(turn: &ImportedTurn) -> usize {
    turn.prompt.len() + turn.answer.len() + TURN_COST
}

/// When a line was written, 0 when it does not say.
fn line_millis(value: &Value) -> Millis {
    value["timestamp"]
        .as_str()
        .and_then(rfc3339_millis)
        .unwrap_or(0)
}

fn joined(parts: &[Value], kind: &str) -> String {
    parts
        .iter()
        .filter(|part| part["type"] == kind)
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn append(answer: &mut String, more: &str) {
    let more = more.trim();
    if more.is_empty() {
        return;
    }
    if !answer.is_empty() {
        answer.push_str("\n\n");
    }
    answer.push_str(more);
}

/// Whether a person typed what a user line of Claude Code holds. Newer versions say whose words
/// they are; the summary a compacted conversation goes on from is nobody's.
fn typed(value: &Value) -> bool {
    let kind = &value["origin"]["kind"];
    (kind.is_null() || kind == "human")
        && value["promptSource"] != "system"
        && value["isCompactSummary"] != true
        && value["isVisibleInTranscriptOnly"] != true
}

/// What Claude Code writes as user lines itself: local commands and their output, notes of its own,
/// and the word it warms its cache with.
fn wrapper(text: &str) -> bool {
    text == "Warmup"
        || [
            "<command-name>",
            "<command-message>",
            "<local-command-",
            "<bash-",
            "<task-notification>",
            "Caveat: ",
            "[Request interrupted by user",
        ]
        .iter()
        .any(|prefix| text.starts_with(prefix))
}

/// A slash command as it was typed, from the tags Claude Code keeps it in.
fn slash_command(text: &str) -> Option<String> {
    if !text.starts_with("<command-name>") && !text.starts_with("<command-message>") {
        return None;
    }
    let name = tagged(text, "command-name")?.trim_start_matches('/');
    let words = tagged(text, "command-args").unwrap_or("");
    (!name.is_empty()).then(|| format!("/{name} {words}").trim_end().to_owned())
}

/// What stands in the first `<tag>` of a text.
fn tagged<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let start = text.find(&format!("<{tag}>"))? + tag.len() + 2;
    let end = start + text[start..].find(&format!("</{tag}>"))?;
    Some(text[start..end].trim())
}

/// The person's words in one part of a Codex prompt. Codex adds parts of its own (tagged blocks,
/// instruction files), and its app puts the files a person added, or the page beside the chat,
/// before what they wrote.
fn codex_words(part: &str) -> Option<String> {
    const REPLY: &str = "send_user_message_question_reply";
    let text = part.trim();
    let own = text.starts_with('<')
        || text.starts_with("# AGENTS.md")
        || text.starts_with("# Instructions");
    let files = text.starts_with("# Files ") && text.contains(" by the user:");
    let words = if text.starts_with(&format!("<{REPLY}>")) {
        // An answer to a question the agent asked: a list of questions with what was answered.
        let answers = read(tagged(text, REPLY)?).ok()?;
        let answers = answers.as_array()?.iter();
        answers
            .filter_map(|answer| answer["answer"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    } else if own || files || text.starts_with("# Context from my IDE setup") {
        let request = ["\n## My request:", "\n## My request for Codex:"]
            .iter()
            .find_map(|heading| text.split_once(heading))
            .map(|(_, words)| words.trim())
            .filter(|words| !words.is_empty());
        match request {
            Some(words) => words.to_owned(),
            // Files and nothing else: their names stand for the prompt.
            None if files => text
                .lines()
                .filter_map(|line| line.strip_prefix("## ")?.split_once(": "))
                .map(|(name, _)| name)
                .collect::<Vec<_>>()
                .join(", "),
            None if own => return None,
            None => text.to_owned(),
        }
    } else {
        text.to_owned()
    };
    (!words.is_empty()).then_some(words)
}

/// A vendor session ID Ghost will look a file up by: no path separators or dots.
pub(crate) fn plain_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The day folders a session that began just now can stand in, generously.
const NEWEST_DAYS: usize = 62;

/// Every rollout, packed or not, in the newest `days` of `<home>/sessions/YYYY/MM/DD`, the newest
/// days first.
pub(crate) fn rollouts(home: &Path, days: usize) -> Vec<PathBuf> {
    let level = |dir: &Path| -> Vec<PathBuf> {
        let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
            .map(|read| {
                read.flatten()
                    .take(DIRS_LIMIT)
                    .map(|e| e.path())
                    .filter(|p| p.is_dir())
                    .collect()
            })
            .unwrap_or_default();
        entries.sort_by(|a, b| b.cmp(a));
        entries
    };
    level(&home.join("sessions"))
        .into_iter()
        .flat_map(|year| level(&year))
        .flat_map(|month| level(&month))
        .take(days)
        .filter_map(|day| std::fs::read_dir(day).ok())
        .flat_map(|read| read.flatten().take(FILES_LIMIT))
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
                n.starts_with("rollout-") && (n.ends_with(".jsonl") || n.ends_with(".jsonl.zst"))
            })
        })
        .collect()
}

/// A rollout's thread ID, folder and start, from its first line (`session_meta`).
fn codex_meta(path: &Path) -> Option<(String, PathBuf, Millis)> {
    let file = std::fs::File::open(path).ok()?;
    let mut first = String::new();
    std::io::BufRead::read_line(
        &mut std::io::BufReader::new(file.take(256 * 1024)),
        &mut first,
    )
    .ok()?;
    let value = read(first.trim()).ok()?;
    if value["type"] != "session_meta" {
        return None;
    }
    let payload = &value["payload"];
    let id = payload["id"]
        .as_str()
        .or_else(|| payload["session_id"].as_str())?
        .to_owned();
    let cwd = PathBuf::from(payload["cwd"].as_str()?);
    let at = payload["timestamp"]
        .as_str()
        .or_else(|| value["timestamp"].as_str())
        .and_then(rfc3339_millis)?;
    plain_id(&id).then_some((id, cwd, at))
}

/// Whether `a` and `b` name one folder: as written (case aside on Windows), or on Unix once their
/// links are resolved. An agent records the resolved folder it runs in, and on macOS the temporary
/// and many other folders sit behind a link (`/var` is `/private/var`). Windows compares the text
/// only, so a path on an unreachable share never stalls the read.
fn same_folder(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        let text = p.to_string_lossy().replace('\\', "/");
        let text = text.trim_end_matches('/').to_owned();
        if cfg!(windows) {
            text.to_ascii_lowercase()
        } else {
            text
        }
    };
    norm(a) == norm(b)
        || (cfg!(unix) && matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b))
}

/// `2026-11-06T07:45:16.764Z` (or with an offset) in milliseconds since the epoch.
pub(crate) fn rfc3339_millis(text: &str) -> Option<Millis> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 || bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' {
        return None;
    }
    let num = |range: std::ops::Range<usize>| text.get(range)?.parse::<i64>().ok();
    let (year, month, day) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (hour, minute, second) = (num(11..13)?, num(14..16)?, num(17..19)?);
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let mut rest = &text[19..];
    let mut millis = 0i64;
    if let Some(fraction) = rest.strip_prefix('.') {
        let digits: String = fraction.chars().take_while(char::is_ascii_digit).collect();
        rest = &fraction[digits.len()..];
        let padded = format!("{digits:0<3}");
        millis = padded.get(..3)?.parse().ok()?;
    }
    let offset = match rest {
        "Z" | "z" => 0,
        zone if zone.len() == 6 && (zone.starts_with('+') || zone.starts_with('-')) => {
            let hours: i64 = zone.get(1..3)?.parse().ok()?;
            let minutes: i64 = zone.get(4..6)?.parse().ok()?;
            let sign = if zone.starts_with('-') { -1 } else { 1 };
            sign * (hours * 60 + minutes)
        }
        _ => return None,
    };
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset * 60;
    Some(seconds * 1000 + millis)
}

/// Session files a folder scan looks at, at most.
const FILES_LIMIT: usize = 65_536;
/// How long an agent's own command gets to answer when its sessions are read through it.
const CLI_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
/// A session that began this long before the terminal opened still counts as the terminal's: the
/// two clocks are the same machine's, but an agent can stamp a session as it starts.
const CLOCK_SLACK: Millis = 2000;

/// Grok Build's history for `session_id` under its home (`~/.grok`): found by ID in any folder's
/// sessions, since the folder's name is Grok Build's own spelling of the path.
pub(crate) fn grok_session(home: &Path, session_id: &str) -> Option<PathBuf> {
    if !plain_id(session_id) {
        return None;
    }
    std::fs::read_dir(home.join("sessions"))
        .ok()?
        .flatten()
        .take(DIRS_LIMIT)
        .map(|entry| entry.path().join(session_id).join("chat_history.jsonl"))
        .find(|path| path.is_file())
}

/// Pi's (or oh-my-pi's) session file for `session_id` under its agent folder: `<time>_<id>.jsonl`
/// in any folder's sessions.
pub(crate) fn pi_session(base: &Path, session_id: &str) -> Option<PathBuf> {
    if !plain_id(session_id) {
        return None;
    }
    let suffix = format!("_{session_id}.jsonl");
    pi_files(base).into_iter().find(|path| {
        path.file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(&suffix))
    })
}

/// A new oh-my-pi terminal session names itself: the newest session file begun in `folder` at or
/// after `since`, with its ID, from the file's first line (`{"type":"session","id","cwd"}`).
pub(crate) fn newest_pi_session(
    base: &Path,
    folder: &Path,
    since: Millis,
) -> Option<(PathBuf, String)> {
    let mut found: Option<(Millis, PathBuf, String)> = None;
    for path in pi_files(base) {
        let modified = modified_millis(&path).unwrap_or(0);
        if modified + CLOCK_SLACK < since {
            continue;
        }
        let Some((id, cwd)) = first_line(&path).and_then(|value| {
            (value["type"] == "session").then(|| {
                (
                    value["id"].as_str().map(str::to_owned),
                    value["cwd"].as_str().map(PathBuf::from),
                )
            })
        }) else {
            continue;
        };
        let (Some(id), Some(cwd)) = (id, cwd) else {
            continue;
        };
        if !plain_id(&id) || !same_folder(&cwd, folder) {
            continue;
        }
        if found.as_ref().is_none_or(|(best, _, _)| modified > *best) {
            found = Some((modified, path, id));
        }
    }
    found.map(|(_, path, id)| (path, id))
}

/// Every `*.jsonl` directly in a folder of `<base>/sessions`, bounded.
pub(crate) fn pi_files(base: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let Ok(dirs) = std::fs::read_dir(base.join("sessions")) else {
        return files;
    };
    for dir in dirs.flatten().take(DIRS_LIMIT) {
        let Ok(read) = std::fs::read_dir(dir.path()) else {
            continue;
        };
        for entry in read.flatten() {
            if files.len() >= FILES_LIMIT {
                return files;
            }
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "jsonl") {
                files.push(path);
            }
        }
    }
    files
}

/// Antigravity's conversation `id` under its CLI's folder (`~/.gemini/antigravity-cli`).
pub(crate) fn antigravity_conversation(base: &Path, id: &str) -> Option<PathBuf> {
    if !plain_id(id) {
        return None;
    }
    std::fs::read_dir(base.join("conversations"))
        .ok()?
        .flatten()
        .take(FILES_LIMIT)
        .map(|entry| entry.path())
        .find(|path| path.file_stem().and_then(|s| s.to_str()) == Some(id))
}

/// A new Antigravity terminal conversation: the newest one written at or after `since`. Its
/// conversations are binary, so only its ID is learned, never its turns.
pub(crate) fn newest_antigravity_conversation(base: &Path, since: Millis) -> Option<String> {
    let mut found: Option<(Millis, String)> = None;
    for entry in std::fs::read_dir(base.join("conversations"))
        .ok()?
        .flatten()
        .take(FILES_LIMIT)
    {
        let path = entry.path();
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !plain_id(id) {
            continue;
        }
        let at = created_millis(&path).unwrap_or(0);
        if at + CLOCK_SLACK < since {
            continue;
        }
        if found.as_ref().is_none_or(|(best, _)| at > *best) {
            found = Some((at, id.to_owned()));
        }
    }
    found.map(|(_, id)| id)
}

pub(crate) fn modified_millis(path: &Path) -> Option<Millis> {
    let time = std::fs::metadata(path).ok()?.modified().ok()?;
    Millis::try_from(time.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis()).ok()
}

/// When a file was made, or last written where the system does not keep that.
fn created_millis(path: &Path) -> Option<Millis> {
    let meta = std::fs::metadata(path).ok()?;
    let time = meta.created().or_else(|_| meta.modified()).ok()?;
    Millis::try_from(time.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis()).ok()
}

fn first_line(path: &Path) -> Option<Value> {
    let file = std::fs::File::open(path).ok()?;
    let mut first = String::new();
    std::io::BufRead::read_line(
        &mut std::io::BufReader::new(file.take(256 * 1024)),
        &mut first,
    )
    .ok()?;
    read(first.trim()).ok()
}

/// Text from a string, or the `text` of an array's text parts.
fn text_of(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(parts) => joined(parts, "text"),
        _ => String::new(),
    }
}

/// An agent's own command line, for agents whose sessions are read through it (Hermes, OpenCode):
/// its program and the chat's environment.
#[derive(Debug, Clone)]
pub(crate) struct Cli {
    pub program: PathBuf,
    /// What stands before each call's own arguments (an npm shim's entry script).
    pub args: Vec<std::ffi::OsString>,
    pub env: Vec<(std::ffi::OsString, std::ffi::OsString)>,
}

impl Cli {
    /// Starts the command in `folder` with the chat's environment, without a console window.
    fn start(&self, folder: &Path, args: &[&str]) -> Option<std::process::Child> {
        use std::process::{Command, Stdio};
        let mut command = Command::new(&self.program);
        command
            .args(&self.args)
            .args(args)
            .current_dir(folder)
            .env_clear()
            .envs(self.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        command.spawn().ok()
    }

    /// Runs the command and returns what it printed, bounded in time and size. Anything else (it
    /// failed to start, ran too long) reads as nothing.
    pub(crate) fn run(&self, folder: &Path, args: &[&str]) -> Option<String> {
        let mut child = self.start(folder, args)?;
        let mut stdout = child.stdout.take()?;
        let reader = std::thread::spawn(move || {
            let mut bytes = Vec::new();
            drop((&mut stdout).take(READ_LIMIT).read_to_end(&mut bytes));
            bytes
        });
        let deadline = std::time::Instant::now() + CLI_TIMEOUT;
        let finished = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.success(),
                Ok(None) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                _ => {
                    drop(child.kill());
                    drop(child.wait());
                    break false;
                }
            }
        };
        let bytes = reader.join().ok()?;
        finished.then(|| String::from_utf8_lossy(&bytes).into_owned())
    }

    /// Runs the command and hands over what it prints as it comes, a line at a time (`None` for one
    /// too long to hold), until `each` has enough. The command is ended when it says nothing for
    /// `silence`, or when `stop` says so. True when it said all it had to, or `each` had enough.
    pub(crate) fn lines(
        &self,
        folder: &Path,
        args: &[&str],
        silence: std::time::Duration,
        stop: &dyn Fn() -> bool,
        each: &mut dyn FnMut(Option<&str>) -> bool,
    ) -> bool {
        use super::import::lines::{Line, Lines};
        use std::sync::mpsc::{RecvTimeoutError, sync_channel};
        use std::time::{Duration, Instant};
        let Some(mut child) = self.start(folder, args) else {
            return false;
        };
        let (sender, printed) = sync_channel::<Option<String>>(2);
        if let Some(stdout) = child.stdout.take() {
            std::thread::spawn(move || {
                let mut lines = Lines::of(Box::new(std::io::BufReader::new(stdout)));
                while let Ok(Some(line)) = lines.next() {
                    let line = match line {
                        Line::Text(text) => Some(text.into_owned()),
                        Line::TooLong => None,
                    };
                    if sender.send(line).is_err() {
                        return;
                    }
                }
            });
        }
        let mut heard = Instant::now();
        let ended = loop {
            match printed.recv_timeout(Duration::from_millis(50)) {
                Ok(line) => {
                    if !each(line.as_deref()) {
                        break Some(true);
                    }
                    heard = Instant::now();
                }
                Err(RecvTimeoutError::Disconnected) => break None,
                Err(RecvTimeoutError::Timeout) if heard.elapsed() > silence => break Some(false),
                Err(RecvTimeoutError::Timeout) => {}
            }
            if stop() {
                break Some(false);
            }
        };
        // It closed its output: how it ends says whether that was all.
        while ended.is_none() && heard.elapsed() <= silence && !stop() {
            match child.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                Err(_) => break,
            }
        }
        drop(child.kill());
        drop(child.wait());
        ended.unwrap_or(false)
    }
}

/// Milliseconds from a number of seconds or of milliseconds (agents write either).
pub(crate) fn epoch_millis(value: &Value) -> Option<Millis> {
    let number = value.as_f64()?;
    if !number.is_finite() || number <= 0.0 {
        return None;
    }
    #[allow(clippy::cast_possible_truncation, reason = "an epoch time fits")]
    let millis = if number < 1e11 {
        (number * 1000.0) as Millis
    } else {
        number as Millis
    };
    Some(millis)
}

/// Hermes' terminal session, through `hermes sessions export`: the known session, or the newest one
/// begun in `folder` at or after `since`, which is learned. Its messages from `since` on (all of a
/// learned one's) become turns.
pub(crate) fn read_hermes(
    cli: &Cli,
    folder: &Path,
    native_id: Option<&str>,
    since: Millis,
) -> (Imported, Option<String>) {
    let folder_text = folder.to_string_lossy().into_owned();
    let mut args = vec!["sessions", "export", "--format", "jsonl", "--yes"];
    match native_id {
        Some(id) => args.extend(["--session-id", id]),
        None => args.extend(["--cwd", folder_text.as_str(), "--newer-than", "2d"]),
    }
    args.push("-");
    let Some(text) = cli.run(folder, &args) else {
        return (Imported::default(), None);
    };
    hermes_export(&text, folder, native_id, since)
}

/// What `hermes sessions export --format jsonl` printed, as [`read_hermes`] reads it.
pub(crate) fn hermes_export(
    text: &str,
    folder: &Path,
    native_id: Option<&str>,
    since: Millis,
) -> (Imported, Option<String>) {
    let mut skipped = 0;
    let sessions: Vec<Value> = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| {
            let parsed = read(line).ok();
            skipped += usize::from(parsed.is_none());
            parsed
        })
        .collect();
    let chosen = match native_id {
        Some(id) => sessions.into_iter().find(|session| session["id"] == id),
        None => sessions
            .into_iter()
            .filter(|session| {
                session["id"].as_str().is_some_and(plain_id)
                    && epoch_millis(&session["started_at"])
                        .is_some_and(|at| at + CLOCK_SLACK >= since)
                    && session["cwd"]
                        .as_str()
                        .is_some_and(|cwd| same_folder(Path::new(cwd), folder))
            })
            .max_by_key(|session| epoch_millis(&session["started_at"]).unwrap_or(0)),
    };
    let Some(session) = chosen else {
        return (Imported::default(), None);
    };
    let learned = native_id
        .is_none()
        .then(|| session["id"].as_str().map(str::to_owned))
        .flatten();
    let from = if native_id.is_some() { since } else { 0 };
    let mut imported = hermes_turns(&session, from);
    imported.skipped = skipped;
    (imported, learned)
}

/// The turns of one session `hermes sessions export` printed, from `from` on.
pub(crate) fn hermes_turns(session: &Value, from: Millis) -> Imported {
    let mut reading = Reading::new(Vendor::Hermes);
    for message in session["messages"].as_array().into_iter().flatten() {
        // The terminal opened before it wrote anything: no slack for a message.
        let at = epoch_millis(&message["timestamp"]).unwrap_or(0);
        if at == 0 || at >= from {
            reading.value(message);
        }
    }
    reading.finish()
}

/// OpenCode's terminal session, through `opencode export`: the known session, or the newest one
/// `opencode session list` shows begun at or after `since` in the chat's folder, which is learned.
/// Its messages from `since` on (all of a learned one's) become turns.
pub(crate) fn read_opencode(
    cli: &Cli,
    folder: &Path,
    native_id: Option<&str>,
    since: Millis,
) -> (Imported, Option<String>) {
    let (id, learned) = match native_id {
        Some(id) => (id.to_owned(), None),
        None => {
            let newest = cli
                .run(folder, &["session", "list", "--format", "json", "-n", "20"])
                .and_then(|text| opencode_newest(&text, folder, since));
            let Some(id) = newest else {
                return (Imported::default(), None);
            };
            (id.clone(), Some(id))
        }
    };
    if !plain_id(&id) {
        return (Imported::default(), learned);
    }
    let Some(export) = cli.run(folder, &["export", &id]) else {
        return (Imported::default(), learned);
    };
    let from = if native_id.is_some() { since } else { 0 };
    (opencode_export(&export, from), learned)
}

fn opencode_created(value: &Value) -> Option<Millis> {
    epoch_millis(&value["time"]["created"]).or_else(|| epoch_millis(&value["created"]))
}

/// The newest session `opencode session list --format json` shows begun at or after `since` in
/// `folder`.
pub(crate) fn opencode_newest(text: &str, folder: &Path, since: Millis) -> Option<String> {
    json_in(text)?
        .as_array()?
        .iter()
        .filter(|session| {
            session["id"].as_str().is_some_and(plain_id)
                && opencode_created(session).is_some_and(|at| at + CLOCK_SLACK >= since)
                && session["directory"]
                    .as_str()
                    .is_none_or(|dir| same_folder(Path::new(dir), folder))
        })
        .max_by_key(|session| opencode_created(session).unwrap_or(0))
        .and_then(|session| session["id"].as_str().map(str::to_owned))
}

/// What `opencode export` printed, as turns from `from` on.
pub(crate) fn opencode_export(text: &str, from: Millis) -> Imported {
    let Some(export) = json_in(text) else {
        return Imported {
            skipped: usize::from(!text.trim().is_empty()),
            ..Imported::default()
        };
    };
    let mut reading = Reading::new(Vendor::OpenCode);
    for message in export["messages"].as_array().into_iter().flatten() {
        let at = opencode_created(&message["info"]).unwrap_or(0);
        if at == 0 || at >= from {
            reading.value(message);
        }
    }
    reading.finish()
}

/// The JSON a command printed, after anything it printed first.
pub(crate) fn json_in(text: &str) -> Option<Value> {
    let start = text.find(['{', '['])?;
    read(text[start..].trim()).ok()
}

/// The person's own words in a prompt an agent wrapped in `<user_query>` (Grok Build, Cursor),
/// whatever context it put around them.
fn user_query(text: &str) -> Option<&str> {
    let start = text.find("<user_query>")? + "<user_query>".len();
    let end = start + text[start..].find("</user_query>")?;
    Some(text[start..end].trim())
}

/// Cursor's transcript for `chat_id` under the person's home:
/// `.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl`, found by ID in any folder's.
pub(crate) fn cursor_transcript(home: &Path, chat_id: &str) -> Option<PathBuf> {
    if !plain_id(chat_id) {
        return None;
    }
    let name = format!("{chat_id}.jsonl");
    std::fs::read_dir(home.join(".cursor").join("projects"))
        .ok()?
        .flatten()
        .take(DIRS_LIMIT)
        .map(|entry| {
            entry
                .path()
                .join("agent-transcripts")
                .join(chat_id)
                .join(&name)
        })
        .find(|path| path.is_file())
}

/// A new Cursor terminal chat names itself: the newest chat begun in `folder` at or after `since`,
/// from its `.cursor/chats/<workspace>/<id>/meta.json` (`cwd`, `createdAtMs`).
pub(crate) fn newest_cursor_chat(home: &Path, folder: &Path, since: Millis) -> Option<String> {
    let mut found: Option<(Millis, String)> = None;
    let mut seen = 0usize;
    for workspace in std::fs::read_dir(home.join(".cursor").join("chats"))
        .ok()?
        .flatten()
        .take(DIRS_LIMIT)
    {
        let Ok(chats) = std::fs::read_dir(workspace.path()) else {
            continue;
        };
        for chat in chats.flatten() {
            seen += 1;
            if seen > FILES_LIMIT {
                return found.map(|(_, id)| id);
            }
            let Some(id) = chat.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !plain_id(&id) {
                continue;
            }
            let Some(meta) = std::fs::read(chat.path().join("meta.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            else {
                continue;
            };
            let Some(at) = meta["createdAtMs"].as_i64() else {
                continue;
            };
            if at + CLOCK_SLACK < since
                || !meta["cwd"]
                    .as_str()
                    .is_some_and(|cwd| same_folder(Path::new(cwd), folder))
            {
                continue;
            }
            if found.as_ref().is_none_or(|(best, _)| at > *best) {
                found = Some((at, id));
            }
        }
    }
    found.map(|(_, id)| id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_read_as_the_epoch_milliseconds_they_name() {
        assert_eq!(rfc3339_millis("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            rfc3339_millis("2026-11-06T07:45:16.764Z"),
            Some(1_793_951_116_764)
        );
        assert_eq!(
            rfc3339_millis("2026-11-06T02:45:16.764-05:00"),
            Some(1_793_951_116_764)
        );
        assert_eq!(
            rfc3339_millis("2026-11-06T07:45:16.7Z"),
            Some(1_793_951_116_700)
        );
        assert_eq!(rfc3339_millis("yesterday"), None);
        assert_eq!(rfc3339_millis("2026-13-06T07:45:16Z"), None);
    }

    #[test]
    fn claude_turns_keep_prompts_and_answer_text_only() {
        let lines = [
            r#"{"type":"user","message":{"role":"user","content":"Fix the header"},"timestamp":"2026-11-06T07:00:00.000Z"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"Looking."}]},"timestamp":"2026-11-06T07:00:01.000Z"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read"}]},"timestamp":"2026-11-06T07:00:02.000Z"}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"file"}]},"timestamp":"2026-11-06T07:00:03.000Z"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Fixed it."}]},"timestamp":"2026-11-06T07:00:09.000Z"}"#,
            r#"{"type":"user","isSidechain":true,"message":{"content":"subagent prompt"}}"#,
            r#"{"type":"user","message":{"content":"<command-name>/clear</command-name>"}}"#,
            "not json",
            r#"{"type":"user","message":{"content":[{"type":"text","text":"Now the footer"}]},"timestamp":"2026-11-06T07:01:00.000Z"}"#,
        ]
        .join("\n");
        let imported = parse(Vendor::Claude, &lines);
        assert_eq!(imported.skipped, 1);
        assert_eq!(imported.turns.len(), 2);
        assert_eq!(imported.turns[0].prompt, "Fix the header");
        assert_eq!(imported.turns[0].answer, "Looking.\n\nFixed it.");
        assert_eq!(
            imported.turns[0].ended_at - imported.turns[0].started_at,
            9000
        );
        assert_eq!(imported.turns[1].prompt, "Now the footer");
        assert_eq!(imported.turns[1].answer, "");
    }

    /// Each agent cuts long texts itself, and half an emoji at the cut must not cost the turn.
    #[test]
    fn a_turn_with_half_an_emoji_is_read_like_any_other() {
        let read_back = [
            parse(Vendor::Claude,
                r#"{"type":"user","message":{"content":"cut \ud83d"}}
{"type":"assistant","message":{"content":[{"type":"text","text":"Done \ud83d"}]}}"#,
            ),
            parse(Vendor::Codex,
                r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"cut \ud83d"}]}}
{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Done \ud83d"}]}}"#,
            ),
            parse(Vendor::Grok,
                r#"{"type":"user","content":[{"type":"text","text":"cut \ud83d"}]}
{"type":"assistant","content":"Done \ud83d"}"#,
            ),
            parse(Vendor::Pi,
                r#"{"type":"message","message":{"role":"user","content":[{"type":"text","text":"cut \ud83d"}]}}
{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"Done \ud83d"}]}}"#,
            ),
            parse(Vendor::Cursor,
                r#"{"role":"user","message":{"content":[{"type":"text","text":"cut \ud83d"}]}}
{"role":"assistant","message":{"content":[{"type":"text","text":"Done \ud83d"}]}}"#,
            ),
            hermes_export(
                r#"{"id":"h","messages":[{"role":"user","content":"cut \ud83d"},{"role":"assistant","content":"Done \ud83d"}]}"#,
                Path::new("/w"),
                Some("h"),
                0,
            )
            .0,
            opencode_export(
                r#"{"messages":[{"info":{"role":"user"},"parts":[{"type":"text","text":"cut \ud83d"}]},{"info":{"role":"assistant"},"parts":[{"type":"text","text":"Done \ud83d"}]}]}"#,
                0,
            ),
        ];
        for (at, imported) in read_back.iter().enumerate() {
            assert_eq!(imported.skipped, 0, "{at}");
            assert_eq!(imported.turns.len(), 1, "{at}");
            assert_eq!(imported.turns[0].prompt, "cut \u{fffd}", "{at}");
            assert_eq!(imported.turns[0].answer, "Done \u{fffd}", "{at}");
        }
    }

    #[test]
    fn codex_turns_leave_out_injected_context() {
        let lines = [
            r#"{"type":"session_meta","payload":{"id":"t1","cwd":"/w","timestamp":"2026-11-06T07:00:00Z"}}"#,
            r#"{"type":"response_item","timestamp":"2026-11-06T07:00:01Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>cwd</environment_context>"},{"type":"input_text","text":"Add a test"}]}}"#,
            r#"{"type":"response_item","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"rules"}]}}"#,
            r#"{"type":"response_item","timestamp":"2026-11-06T07:00:05Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Added."}]}}"#,
        ]
        .join("\n");
        let imported = parse(Vendor::Codex, &lines);
        assert_eq!(
            imported.turns,
            vec![ImportedTurn {
                prompt: "Add a test".into(),
                answer: "Added.".into(),
                started_at: rfc3339_millis("2026-11-06T07:00:01Z").unwrap(),
                ended_at: rfc3339_millis("2026-11-06T07:00:05Z").unwrap(),
                edits: Vec::new(),
            }]
        );
    }

    #[test]
    fn reads_only_what_the_terminal_added_and_never_a_half_written_line() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let before = r#"{"type":"user","message":{"content":"from Chat"}}"#.to_owned() + "\n";
        let added =
            r#"{"type":"user","message":{"content":"from the terminal"}}"#.to_owned() + "\n";
        let partial = r#"{"type":"user","message":{"content":"still wri"#;
        std::fs::write(&path, format!("{before}{added}{partial}")).unwrap();
        let imported = read_since(Vendor::Claude, &path, before.len() as u64);
        let prompts: Vec<_> = imported.turns.iter().map(|t| t.prompt.as_str()).collect();
        assert_eq!(prompts, ["from the terminal"]);
        // A file rewritten shorter than where the import began is read from its start.
        std::fs::write(&path, &added).unwrap();
        assert_eq!(read_since(Vendor::Claude, &path, 10_000).turns.len(), 1);
        assert_eq!(
            read_since(Vendor::Claude, &dir.path().join("missing"), 0),
            Imported::default()
        );
    }

    #[test]
    fn session_files_are_found_by_id_and_a_new_codex_session_by_folder_and_time() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("projects").join("C--work-app");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("abc-123.jsonl"), "").unwrap();
        assert_eq!(
            claude_session(dir.path(), "abc-123"),
            Some(project.join("abc-123.jsonl"))
        );
        assert_eq!(claude_session(dir.path(), "../escape"), None);

        let day = dir
            .path()
            .join("sessions")
            .join("2026")
            .join("11")
            .join("06");
        std::fs::create_dir_all(&day).unwrap();
        // What else its first line says may end in half an emoji.
        let meta = |id: &str, cwd: &str, at: &str| {
            format!(
                r#"{{"type":"session_meta","payload":{{"id":"{id}","cwd":"{cwd}","timestamp":"{at}","instructions":"cut \ud83d"}}}}"#
            ) + "\n"
        };
        std::fs::write(
            day.join("rollout-2026-11-06T07-00-00-old.jsonl"),
            meta("old", "/work/app", "2026-11-06T06:00:00Z"),
        )
        .unwrap();
        std::fs::write(
            day.join("rollout-2026-11-06T07-10-00-other.jsonl"),
            meta("other", "/work/elsewhere", "2026-11-06T07:10:00Z"),
        )
        .unwrap();
        std::fs::write(
            day.join("rollout-2026-11-06T07-05-00-new.jsonl"),
            meta("new", "/work/app/", "2026-11-06T07:05:00Z"),
        )
        .unwrap();
        let since = rfc3339_millis("2026-11-06T07:04:00Z").unwrap();
        let (path, id) = newest_codex_session(dir.path(), Path::new("/work/app"), since).unwrap();
        assert_eq!(id, "new");
        assert_eq!(codex_session(dir.path(), "new"), Some(path));
    }

    #[test]
    fn grok_turns_leave_out_what_grok_wrote_itself() {
        let text = [
            r#"{"type":"system","content":"You are Grok Build"}"#,
            r#"{"type":"user","content":[{"type":"text","text":"<instructions>"}],"synthetic_reason":"instructions"}"#,
            r#"{"type":"user","content":[{"type":"text","text":"<user_info>\nOS Version: windows\n</user_info>\n<rules>be brief</rules>"}]}"#,
            r#"{"type":"user","content":[{"type":"text","text":"<user_query>\nRename the file\n</user_query>"}],"prompt_index":0}"#,
            r#"{"type":"reasoning","id":"r1","summary":[]}"#,
            r#"{"type":"assistant","content":"Renamed it."}"#,
            r#"{"type":"user","content":[{"type":"text","text":"Thanks"}]}"#,
            "not json",
        ]
        .join("\n");
        let imported = parse(Vendor::Grok, &text);
        assert_eq!(imported.skipped, 1);
        assert_eq!(imported.turns.len(), 2);
        assert_eq!(imported.turns[0].prompt, "Rename the file");
        assert_eq!(imported.turns[0].answer, "Renamed it.");
        assert_eq!(imported.turns[1].prompt, "Thanks");
        assert_eq!(imported.turns[1].answer, "");
    }

    #[test]
    fn pi_turns_keep_prompts_and_answer_text_only() {
        let text = [
            r#"{"type":"session","version":3,"id":"p1","timestamp":"2026-11-08T10:00:00Z","cwd":"/work/app"}"#,
            r#"{"type":"model_change","id":"m","parentId":null,"provider":"x","modelId":"y"}"#,
            r#"{"type":"message","id":"a","timestamp":"2026-11-08T10:00:01Z","message":{"role":"user","content":[{"type":"text","text":"Fix the test"}]}}"#,
            r#"{"type":"message","id":"b","timestamp":"2026-11-08T10:00:05Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hmm"},{"type":"toolCall","name":"bash"}]}}"#,
            r#"{"type":"message","id":"c","message":{"role":"toolResult","content":[{"type":"text","text":"ok"}]}}"#,
            r#"{"type":"message","id":"d","timestamp":"2026-11-08T10:00:09Z","message":{"role":"assistant","content":[{"type":"text","text":"Fixed."}]}}"#,
        ]
        .join("\n");
        let imported = parse(Vendor::Pi, &text);
        assert_eq!(imported.skipped, 0);
        assert_eq!(imported.turns.len(), 1);
        let turn = &imported.turns[0];
        assert_eq!(turn.prompt, "Fix the test");
        assert_eq!(turn.answer, "Fixed.");
        assert_eq!(turn.ended_at - turn.started_at, 8000);
    }

    #[test]
    fn grok_pi_and_antigravity_sessions_are_found_by_id_and_new_ones_by_folder_and_time() {
        let dir = tempfile::tempdir().unwrap();
        let grok = dir.path().join("sessions").join("C%3A%5Cwork").join("g-1");
        std::fs::create_dir_all(&grok).unwrap();
        std::fs::write(grok.join("chat_history.jsonl"), "").unwrap();
        assert_eq!(
            grok_session(dir.path(), "g-1"),
            Some(grok.join("chat_history.jsonl"))
        );
        assert_eq!(grok_session(dir.path(), "g-2"), None);
        assert_eq!(grok_session(dir.path(), "../g-1"), None);

        let pi = tempfile::tempdir().unwrap();
        let folder = pi.path().join("sessions").join("--work-app--");
        std::fs::create_dir_all(&folder).unwrap();
        // What else its first line says may end in half an emoji.
        let header = |id: &str, cwd: &str| {
            format!(
                r#"{{"type":"session","version":3,"id":"{id}","cwd":"{cwd}","name":"cut \ud83d"}}"#
            ) + "\n"
        };
        std::fs::write(
            folder.join("2026-11-08T10-00-00-000Z_p-old.jsonl"),
            header("p-old", "/work/app"),
        )
        .unwrap();
        assert_eq!(
            pi_session(pi.path(), "p-old"),
            Some(folder.join("2026-11-08T10-00-00-000Z_p-old.jsonl"))
        );
        let since =
            modified_millis(&folder.join("2026-11-08T10-00-00-000Z_p-old.jsonl")).unwrap() + 60_000;
        assert_eq!(
            newest_pi_session(pi.path(), Path::new("/work/app"), since),
            None,
            "a session older than the terminal is not its"
        );
        std::thread::sleep(std::time::Duration::from_millis(20));
        let now = modified_millis(&folder.join("2026-11-08T10-00-00-000Z_p-old.jsonl")).unwrap();
        std::fs::write(
            folder.join("2026-11-08T11-00-00-000Z_p-new.jsonl"),
            header("p-new", "/work/app"),
        )
        .unwrap();
        std::fs::write(
            folder.join("2026-11-08T11-00-01-000Z_p-else.jsonl"),
            header("p-else", "/work/elsewhere"),
        )
        .unwrap();
        let (_, id) = newest_pi_session(pi.path(), Path::new("/work/app"), now).unwrap();
        assert!(id == "p-new" || id == "p-old", "{id}");
        assert_ne!(id, "p-else");

        let agy = tempfile::tempdir().unwrap();
        let conversations = agy.path().join("conversations");
        std::fs::create_dir_all(&conversations).unwrap();
        std::fs::write(conversations.join("c-1.pb"), b"\x01").unwrap();
        assert_eq!(
            antigravity_conversation(agy.path(), "c-1"),
            Some(conversations.join("c-1.pb"))
        );
        assert_eq!(
            newest_antigravity_conversation(agy.path(), 0),
            Some("c-1".to_owned())
        );
        assert_eq!(
            newest_antigravity_conversation(agy.path(), Millis::MAX / 2),
            None
        );
    }

    #[test]
    fn hermes_export_learns_a_new_session_in_the_folder_and_reads_its_turns() {
        let since = 1_762_600_000_000;
        let session = |id: &str, cwd: &str, started: f64, messages: &str| {
            format!(
                r#"{{"id":"{id}","source":"cli","cwd":"{cwd}","started_at":{started},"messages":{messages}}}"#
            )
        };
        let messages = r#"[
            {"role":"system","content":"You are Hermes","timestamp":1762600001.0},
            {"role":"user","content":"Plan the release","timestamp":1762600002.5},
            {"role":"assistant","content":"","tool_calls":[{"id":"t"}],"timestamp":1762600003.0},
            {"role":"tool","content":"done","timestamp":1762600004.0},
            {"role":"assistant","content":"Here is the plan.","timestamp":1762600005.0}
        ]"#
        .replace('\n', " ");
        let text = [
            session("local-old", "/work/app", 1_762_500_000.0, "[]"),
            session("local-new", "/work/app", 1_762_600_001.0, &messages),
            session("local-sub", "/work/app/sub", 1_762_600_009.0, "[]"),
        ]
        .join("\n");
        let (imported, learned) = hermes_export(&text, Path::new("/work/app"), None, since);
        assert_eq!(learned.as_deref(), Some("local-new"));
        assert_eq!(imported.turns.len(), 1);
        assert_eq!(imported.turns[0].prompt, "Plan the release");
        assert_eq!(imported.turns[0].answer, "Here is the plan.");
        // A resumed session: only what came after the terminal opened.
        let (imported, learned) = hermes_export(
            &text,
            Path::new("/work/app"),
            Some("local-new"),
            1_762_600_006_000,
        );
        assert_eq!(learned, None);
        assert!(imported.turns.is_empty(), "{imported:?}");
    }

    #[test]
    fn opencode_learns_the_newest_session_begun_in_the_folder_and_reads_its_text() {
        let list = r#"Loading...
[{"id":"ses_old","directory":"/work/app","time":{"created":1762500000000,"updated":1762500000000}},
 {"id":"ses_new","directory":"/work/app","time":{"created":1762600001000,"updated":1762600009000}},
 {"id":"ses_else","directory":"/work/else","time":{"created":1762600002000,"updated":1762600002000}}]"#;
        assert_eq!(
            opencode_newest(list, Path::new("/work/app"), 1_762_600_000_000).as_deref(),
            Some("ses_new")
        );
        assert_eq!(
            opencode_newest(list, Path::new("/work/app"), 1_762_700_000_000),
            None
        );
        let export = r#"{"info":{"id":"ses_new"},"messages":[
            {"info":{"id":"m1","role":"user","time":{"created":1762600002000}},"parts":[{"type":"text","text":"Add a test"},{"type":"text","text":"<context>","synthetic":true}]},
            {"info":{"id":"m2","role":"assistant","time":{"created":1762600003000,"completed":1762600008000}},"parts":[{"type":"reasoning","text":"thinking"},{"type":"tool","tool":"bash"},{"type":"text","text":"Added."}]}
        ]}"#;
        let imported = opencode_export(export, 0);
        assert_eq!(imported.turns.len(), 1);
        assert_eq!(imported.turns[0].prompt, "Add a test");
        assert_eq!(imported.turns[0].answer, "Added.");
        assert_eq!(imported.turns[0].ended_at, 1_762_600_008_000);
        assert!(opencode_export(export, 1_762_700_000_000).turns.is_empty());
        assert_eq!(opencode_export("garbage", 0).skipped, 1);
    }

    #[test]
    fn epoch_times_read_as_seconds_or_milliseconds() {
        assert_eq!(
            epoch_millis(&serde_json::json!(1_762_600_002.5)),
            Some(1_762_600_002_500)
        );
        assert_eq!(
            epoch_millis(&serde_json::json!(1_762_600_002_500_i64)),
            Some(1_762_600_002_500)
        );
        assert_eq!(epoch_millis(&serde_json::json!("soon")), None);
        assert_eq!(epoch_millis(&serde_json::json!(-1)), None);
    }

    #[test]
    fn an_agents_own_command_runs_in_the_folder_with_the_chats_environment_and_no_more() {
        let dir = tempfile::tempdir().unwrap();
        // The agent's command, as a script that prints its folder, one variable and its arguments.
        #[cfg(windows)]
        let (program, body) = (
            dir.path().join("agent.cmd"),
            "@echo off\r\necho %CD%^|%GHOST_TEST_VALUE%^|%*\r\n",
        );
        #[cfg(not(windows))]
        let (program, body) = (
            dir.path().join("agent.sh"),
            "#!/bin/sh\necho \"$(pwd)|$GHOST_TEST_VALUE|$*\"\n",
        );
        std::fs::write(&program, body).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let mut env: Vec<(std::ffi::OsString, std::ffi::OsString)> = std::env::vars_os()
            .filter(|(key, _)| {
                let key = key.to_string_lossy().to_ascii_uppercase();
                key == "PATH" || key == "SYSTEMROOT" || key == "COMSPEC"
            })
            .collect();
        env.push(("GHOST_TEST_VALUE".into(), "seen".into()));
        // An npm shim's entry script stands before what is asked.
        let cli = Cli {
            program,
            args: vec!["entry.js".into()],
            env,
        };
        let printed = cli.run(dir.path(), &["export"]).expect("output");
        let said: Vec<&str> = printed.trim().split('|').collect();
        assert!(same_folder(Path::new(said[0]), dir.path()), "{}", said[0]);
        assert_eq!(said[1..], ["seen", "entry.js export"]);
        let missing = Cli {
            program: dir.path().join("missing"),
            args: Vec::new(),
            env: Vec::new(),
        };
        assert_eq!(missing.run(dir.path(), &[]), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_reached_through_a_link_is_the_same_folder() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("project");
        std::fs::create_dir(&real).unwrap();
        let link = dir.path().join("linked");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(same_folder(&link, &real));
        assert!(same_folder(&real.join(""), &real));
        assert!(!same_folder(&link, dir.path()));
        // A folder that is gone matches only as written.
        let gone = dir.path().join("gone");
        assert!(same_folder(&gone, &gone));
        assert!(!same_folder(&gone, &real));
    }

    #[test]
    fn cursor_turns_keep_the_persons_words_and_a_new_chat_is_learned_from_its_meta() {
        let text = [
            r#"{"role":"user","message":{"content":[{"type":"text","text":"<timestamp>Sunday</timestamp>\n<user_query>\nReply with only the word ok.\n</user_query>"}]}}"#,
            r#"{"role":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}"#,
            r#"{"type":"turn_ended","status":"success"}"#,
        ]
        .join("\n");
        let imported = parse(Vendor::Cursor, &text);
        assert_eq!(imported.turns.len(), 1);
        assert_eq!(imported.turns[0].prompt, "Reply with only the word ok.");
        assert_eq!(imported.turns[0].answer, "ok");

        let home = tempfile::tempdir().unwrap();
        let transcript = home
            .path()
            .join(".cursor/projects/C-work-app/agent-transcripts/c-1");
        std::fs::create_dir_all(&transcript).unwrap();
        std::fs::write(transcript.join("c-1.jsonl"), "").unwrap();
        assert_eq!(
            cursor_transcript(home.path(), "c-1"),
            Some(transcript.join("c-1.jsonl"))
        );
        let chat = |id: &str, cwd: &str, at: i64| {
            let dir = home.path().join(".cursor/chats/ws").join(id);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join("meta.json"),
                serde_json::json!({"createdAtMs": at, "cwd": cwd, "hasConversation": true})
                    .to_string(),
            )
            .unwrap();
        };
        chat("c-old", "/work/app", 1_794_180_000_000);
        chat("c-new", "/work/app", 1_794_180_439_416);
        chat("c-else", "/work/else", 1_794_180_440_000);
        assert_eq!(
            newest_cursor_chat(home.path(), Path::new("/work/app"), 1_794_180_430_000).as_deref(),
            Some("c-new")
        );
        assert_eq!(
            newest_cursor_chat(home.path(), Path::new("/work/app"), 1_794_180_500_000),
            None
        );
    }

    #[test]
    fn claude_terminal_edits_count_once_their_result_came_back_without_an_error() {
        let lines = [
            r#"{"type":"user","message":{"content":"Fix the header"},"timestamp":"2026-11-06T07:00:00.000Z"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"e1","name":"Edit","input":{"file_path":"a.rs","old_string":"a","new_string":"b\nc"}}]},"timestamp":"2026-11-06T07:00:02.000Z"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"e2","name":"Write","input":{"file_path":"b.rs","content":"1\n2\n3\n"}}]},"timestamp":"2026-11-06T07:00:03.000Z"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"r1","name":"Read","input":{"file_path":"c.rs"}}]},"timestamp":"2026-11-06T07:00:04.000Z"}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"e1","content":"ok"},{"type":"tool_result","tool_use_id":"e2","is_error":true,"content":"denied"},{"type":"tool_result","tool_use_id":"r1","content":"file"}]},"timestamp":"2026-11-06T07:00:05.000Z"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Fixed it."}]},"timestamp":"2026-11-06T07:00:09.000Z"}"#,
        ]
        .join("\n");
        let imported = parse(Vendor::Claude, &lines);
        assert_eq!(imported.turns.len(), 1);
        assert_eq!(imported.turns[0].answer, "Fixed it.");
        assert_eq!(
            imported.turns[0].edits,
            vec![(rfc3339_millis("2026-11-06T07:00:02.000Z").unwrap(), 2)]
        );
    }

    #[test]
    fn codex_terminal_edits_are_its_completed_file_changes() {
        let lines = [
            r#"{"type":"response_item","timestamp":"2026-11-06T07:00:01Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Add a test"}]}}"#,
            r#"{"type":"event_msg","timestamp":"2026-11-06T07:00:03Z","payload":{"type":"item_completed","completed_at_ms":1793951000000,"item":{"type":"FileChange","status":"completed","changes":{"/w/a.rs":{"type":"update","unified_diff":"@@ -1 +1,2 @@\n-a\n+b\n+c\n","move_path":null},"/w/new.rs":{"type":"add","content":"x\ny\nz\n"}}}}}"#,
            r#"{"type":"event_msg","timestamp":"2026-11-06T07:00:04Z","payload":{"type":"item_completed","item":{"type":"FileChange","status":"failed","changes":{"/w/b.rs":{"type":"add","content":"no\n"}}}}}"#,
            r#"{"type":"event_msg","timestamp":"2026-11-06T07:00:04Z","payload":{"type":"item_completed","item":{"type":"CommandExecution","status":"completed"}}}"#,
            r#"{"type":"response_item","timestamp":"2026-11-06T07:00:05Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Added."}]}}"#,
        ]
        .join("\n");
        let imported = parse(Vendor::Codex, &lines);
        assert_eq!(imported.turns.len(), 1);
        assert_eq!(imported.turns[0].answer, "Added.");
        assert_eq!(imported.turns[0].edits, vec![(1_793_951_000_000, 5)]);
    }

    #[test]
    fn pi_terminal_edits_count_once_their_result_is_not_an_error() {
        let lines = [
            r#"{"type":"message","timestamp":"2026-11-06T07:00:00.000Z","message":{"role":"user","content":[{"type":"text","text":"Tidy it"}]}}"#,
            r#"{"type":"message","timestamp":"2026-11-06T07:00:01.000Z","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"edit","arguments":{"path":"a.ts","edits":[{"oldText":"a","newText":"b"},{"oldText":"c\nd","newText":"e"}]}},{"type":"toolCall","id":"c2","name":"write","arguments":{"path":"b.ts","content":"1\n2\n"}}]}}"#,
            r#"{"type":"message","timestamp":"2026-11-06T07:00:02.000Z","message":{"role":"toolResult","toolCallId":"c1","toolName":"edit","isError":false,"content":[]}}"#,
            r#"{"type":"message","timestamp":"2026-11-06T07:00:02.000Z","message":{"role":"toolResult","toolCallId":"c2","toolName":"write","isError":true,"content":[]}}"#,
            r#"{"type":"message","timestamp":"2026-11-06T07:00:03.000Z","message":{"role":"assistant","content":[{"type":"text","text":"Done."}]}}"#,
        ]
        .join("\n");
        let imported = parse(Vendor::Pi, &lines);
        assert_eq!(imported.turns.len(), 1);
        assert_eq!(imported.turns[0].answer, "Done.");
        assert_eq!(
            imported.turns[0].edits,
            vec![(rfc3339_millis("2026-11-06T07:00:01.000Z").unwrap(), 3)]
        );
    }

    #[test]
    fn cursor_terminal_edits_are_its_edit_tools() {
        let lines = [
            r#"{"role":"user","message":{"content":[{"type":"text","text":"<user_query>Rename it</user_query>"}]}}"#,
            r#"{"role":"assistant","message":{"content":[{"type":"text","text":"Renaming."},{"type":"tool_use","name":"StrReplace","input":{"path":"a.rs","old_string":"old","new_string":"new"}},{"type":"tool_use","name":"Read","input":{"path":"a.rs"}}]}}"#,
        ]
        .join("\n");
        let imported = parse(Vendor::Cursor, &lines);
        assert_eq!(imported.turns.len(), 1);
        assert_eq!(imported.turns[0].edits, vec![(0, 1)]);
    }

    #[test]
    fn opencode_and_hermes_terminal_edits_are_their_edit_tools() {
        let export = r#"{"messages":[
            {"info":{"role":"user","time":{"created":1793951000000}},"parts":[{"type":"text","text":"Fix it"}]},
            {"info":{"role":"assistant","time":{"created":1793951001000,"completed":1793951009000}},"parts":[
                {"type":"text","text":"Fixed."},
                {"type":"tool","tool":"edit","state":{"status":"completed","input":{"filePath":"a.ts","oldString":"a","newString":"b\nc"},"time":{"start":1793951002000,"end":1793951003000}}},
                {"type":"tool","tool":"write","state":{"status":"error","input":{"filePath":"b.ts","content":"x\n"}}},
                {"type":"tool","tool":"read","state":{"status":"completed","input":{"filePath":"a.ts"}}}
            ]}
        ]}"#;
        let imported = opencode_export(export, 0);
        assert_eq!(imported.turns.len(), 1);
        assert_eq!(imported.turns[0].edits, vec![(1_793_951_003_000, 2)]);

        let session = serde_json::json!({
            "id": "20261106_070000_abcdef",
            "cwd": "/w",
            "started_at": 1_793_951_000,
            "messages": [
                {"role": "user", "content": "Fix it", "timestamp": 1_793_951_000},
                {"role": "assistant", "content": "Fixed.", "timestamp": 1_793_951_002, "tool_calls": [
                    {"id": "t1", "type": "function", "function": {"name": "patch", "arguments": "{\"path\":\"a.py\",\"old_string\":\"a\",\"new_string\":\"b\"}"}},
                    {"id": "t2", "type": "function", "function": {"name": "write_file", "arguments": {"path": "b.py", "content": "1\n2\n"}}},
                    {"id": "t3", "type": "function", "function": {"name": "terminal", "arguments": "{\"command\":\"ls\"}"}},
                    {"id": "t4", "type": "function", "function": {"name": "patch", "arguments": "{\"path\":\"c.py\",\"old_string\":\"cut \\ud83d\",\"new_string\":\"c\"}"}}
                ]}
            ]
        });
        let (imported, _) = hermes_export(
            &session.to_string(),
            Path::new("/w"),
            Some("20261106_070000_abcdef"),
            0,
        );
        assert_eq!(imported.turns.len(), 1);
        let lines: u64 = imported.turns[0].edits.iter().map(|(_, lines)| lines).sum();
        assert_eq!(lines, 4);
    }
}
