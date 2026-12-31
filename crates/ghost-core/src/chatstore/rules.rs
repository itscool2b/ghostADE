//! "Rules from your chats" (docs/instructions.md) as the database keeps it (migration 27), and the
//! person's own messages it is made of.
//!
//! - **Whose words.** Only what the person wrote: the words of a prompt whose turn names them as
//!   its sender, and what they sent into a running turn. Never what Ghost sent (a Software Factory
//!   event, a check, a pull request, a schedule, the message that goes on after a usage limit),
//!   never what a linked bot sent in their name, never a side chat, never an attached file, a
//!   page's markup or the memory Ghost puts beside a prompt.
//! - **What is kept.** Where a proposal's messages are, not the messages: a deleted chat takes its
//!   quotes along, and a proposal none of whose messages is left is not shown any more.
//! - Everything is read beside the writer ([`super::readers`]); only what changes goes through it.

use std::collections::{BTreeMap, HashSet};

use ghost_protocol::rules::{RuleChange, RuleWidens, RulesAsked, RulesChoice, RulesLook};
use ghost_protocol::{GhostEvent, Millis, PromptOrigin, PromptPart};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::composer::{FILE_PREFIX, NOTE};
use super::memory;
use crate::ids::new_id;

/// The most messages one look reads, the newest.
pub(crate) const MOST_MESSAGES: usize = 4000;
/// A prompt with more than this around it (files, pages) is passed over: its words are not worth
/// reading that much for.
const MOST_PARTS: i64 = 2 * 1024 * 1024;
/// As much of one message as a look keeps.
const MOST_WORDS: usize = 16 * 1024;
/// The most messages kept with one proposal.
const MOST_SOURCES: usize = 40;
/// The most rules remembered as refused. The oldest go first.
const MOST_REFUSED: i64 = 300;

/// One message the person wrote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Said {
    /// The turn it started, or its own id when it went into a running one.
    pub id: String,
    pub chat_id: String,
    pub project_id: String,
    /// None for a chat without a folder of the person's: the one Ghost made for it holds no
    /// instructions of theirs.
    pub folder_id: Option<String>,
    pub at: Millis,
    pub text: String,
    /// Something was said in the chat before it, so it may correct that.
    pub answers: bool,
}

/// Which messages a look reads.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Whose {
    pub since: Millis,
    /// None: every project's.
    pub project_id: Option<String>,
    /// Chats somebody else writes in, in the person's name.
    pub not_theirs: HashSet<String>,
}

/// One message as it is kept with a proposal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Source {
    pub message_id: String,
    pub chat_id: String,
    pub at: Millis,
}

impl From<&Said> for Source {
    fn from(said: &Said) -> Self {
        Self {
            message_id: said.id.clone(),
            chat_id: said.chat_id.clone(),
            at: said.at,
        }
    }
}

/// A rule a look found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Found {
    pub rule: String,
    pub chosen: bool,
    pub folder_id: Option<String>,
    pub widens: Option<RuleWidens>,
    pub against: Option<String>,
    /// Its opposites among the rules found with it, by their place in the list.
    pub opposes: Vec<usize>,
    /// Its opposites among those that wait already.
    pub waiting: Vec<String>,
    pub sources: Vec<Source>,
}

/// A proposal that waits, as it is kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Kept {
    pub id: String,
    pub rule: String,
    pub proposed: String,
    pub chosen: bool,
    pub folder_id: Option<String>,
    pub widens: Option<RuleWidens>,
    pub against: Option<String>,
    pub opposes: Vec<String>,
    /// Its messages in chats that are still there, newest first.
    pub messages: Vec<Quote>,
}

/// One of a proposal's messages with where it was said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Quote {
    pub project_id: String,
    pub chat_id: String,
    pub chat: String,
    pub project: String,
    pub folder_id: Option<String>,
    pub at: Millis,
    pub text: String,
}

/// Everything the section shows of what is kept.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Shelf {
    pub choice: Option<RulesChoice>,
    pub last: Option<RulesLook>,
    /// Up to when the scope's messages were read.
    pub read_to: Option<Millis>,
    pub open: Vec<Kept>,
    /// Newest first, in the words they were proposed in.
    pub refused: Vec<String>,
}

pub(crate) enum Command {
    /// Who reads the messages from now on.
    Choose(RulesChoice),
    /// What a look came to: its rules, and new messages for proposals that wait already.
    Look {
        look: RulesLook,
        read_to: Millis,
        found: Vec<Found>,
        more: Vec<(String, Vec<Source>)>,
    },
    Change {
        id: String,
        change: RuleChange,
        words: NewWords,
    },
    /// They stand in the instruction files now.
    Added(Vec<String>),
    /// Every look, every proposal and every answer goes.
    Forget,
}

/// What new words for a proposal bring along.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct NewWords {
    /// They say something else. What was said about the words it was proposed in goes, and so does
    /// what they contradicted.
    pub another: bool,
    /// They let agents do more than the old ones, and nobody has chosen that yet.
    pub unchosen: bool,
}

impl Command {
    pub(crate) fn bytes(&self) -> usize {
        512 + match self {
            Self::Look { found, more, .. } => {
                found
                    .iter()
                    .map(|rule| 256 + rule.rule.len() + 160 * rule.sources.len())
                    .sum::<usize>()
                    + more.iter().map(|(_, new)| 160 * new.len()).sum::<usize>()
            }
            Self::Added(ids) => 48 * ids.len(),
            _ => 512,
        }
    }
}

/// What became of a change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Reply {
    Done,
    /// It was refused, and why, as it can be shown.
    Refused(String),
}

/// The chats that count: not deleted, their project neither, and no side chat, which asks about
/// another chat and tells nobody how to work.
const CHATS: &str = "FROM chats c JOIN projects p ON p.id = c.project_id \
     WHERE c.deleted = 0 AND p.deleted = 0 \
     AND NOT EXISTS (SELECT 1 FROM side_chats s WHERE s.chat_id = c.id)";

/// What the person wrote since `whose.since`, newest first.
pub(crate) fn said(conn: &Connection, whose: &Whose) -> rusqlite::Result<Vec<Said>> {
    // First which, then what: a prompt can hold megabytes of files, which a sort would carry.
    let sql = format!(
        "SELECT t.id, t.started_at, t.chat_id FROM (SELECT c.id AS id {CHATS} \
           AND c.updated_at >= ?1 AND (?2 IS NULL OR c.project_id = ?2)) c \
         JOIN turns t ON t.chat_id = c.id WHERE t.started_at >= ?1 \
         UNION ALL \
         SELECT i.message_id, i.created_at, i.chat_id FROM (SELECT c.id AS id {CHATS} \
           AND c.updated_at >= ?1 AND (?2 IS NULL OR c.project_id = ?2)) c \
         JOIN steering_inputs i ON i.chat_id = c.id \
         WHERE i.created_at >= ?1 AND i.state IN ('accepted', 'unconfirmed') \
         ORDER BY 2 DESC, 1 DESC LIMIT ?3"
    );
    let ids: Vec<(String, String)> = conn
        .prepare_cached(&sql)?
        .query_map(
            params![whose.since, whose.project_id, MOST_MESSAGES as i64],
            |row| Ok((row.get(0)?, row.get(2)?)),
        )?
        .collect::<rusqlite::Result<_>>()?;
    let mut said: Vec<Said> = Vec::new();
    // A prompt that was edited or tried again is one message, not two.
    let mut heard = HashSet::new();
    for (id, chat) in ids {
        if whose.not_theirs.contains(&chat) {
            continue;
        }
        let Some(message) = one(conn, &id)? else {
            continue;
        };
        if heard.insert((message.chat_id.clone(), message.text.trim().to_owned())) {
            said.push(message);
        }
    }
    Ok(said)
}

/// The message `id`: a turn's prompt, or one sent into a running turn. None when it is gone, says
/// nothing or is not the person's.
fn one(conn: &Connection, id: &str) -> rusqlite::Result<Option<Said>> {
    match prompt(conn, id)? {
        Some(found) => Ok(found),
        None => steered(conn, id),
    }
}

struct Row {
    chat_id: String,
    project_id: String,
    folder_id: Option<String>,
    at: Millis,
    parts: Option<String>,
}

/// The words of turn `id`'s prompt. The outer None: there is no such turn.
fn prompt(conn: &Connection, id: &str) -> rusqlite::Result<Option<Option<Said>>> {
    let row = conn
        .prepare_cached(
            "SELECT t.chat_id, c.project_id, CASE WHEN p.loose = 0 THEN c.folder_id END, \
             t.started_at, \
             CASE WHEN octet_length(t.prompt_parts_json) <= ?2 THEN t.prompt_parts_json END, \
             t.first_event_seq, t.continuation_prefix, \
             EXISTS(SELECT 1 FROM turns e WHERE e.chat_id = t.chat_id AND e.seq < t.seq) \
             FROM turns t JOIN chats c ON c.id = t.chat_id JOIN projects p ON p.id = c.project_id \
             WHERE t.id = ?1",
        )?
        .query_row(params![id, MOST_PARTS], |row| {
            Ok((
                Row {
                    chat_id: row.get(0)?,
                    project_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    at: row.get(3)?,
                    parts: row.get(4)?,
                },
                row.get::<_, Option<u32>>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, bool>(7)?,
            ))
        })
        .optional()?;
    let Some((row, first, prefix, answers)) = row else {
        return Ok(None);
    };
    let Some(parts) = row
        .parts
        .as_deref()
        .and_then(|json| serde_json::from_str::<Vec<PromptPart>>(json).ok())
    else {
        return Ok(Some(None));
    };
    let mut text = words(&parts, prefix.as_deref());
    if parts.is_empty() {
        text = as_shown(conn, &row.chat_id, id)?;
    }
    let started = match first {
        Some(first) => conn
            .prepare_cached(
                "SELECT payload FROM events WHERE chat_id = ?1 AND seq = ?2 \
                 AND kind = 'turn_started'",
            )?
            .query_row(params![row.chat_id, first], |row| row.get::<_, String>(0))
            .optional()?,
        None => None,
    };
    if !theirs(started.as_deref(), &text) {
        return Ok(Some(None));
    }
    Ok(Some(message(row, id, text, answers)))
}

/// What the person sent into a running turn as message `id`.
fn steered(conn: &Connection, id: &str) -> rusqlite::Result<Option<Said>> {
    if PromptOrigin::of_message(id).is_ghost() {
        return Ok(None);
    }
    let row = conn
        .prepare_cached(
            "SELECT i.chat_id, c.project_id, CASE WHEN p.loose = 0 THEN c.folder_id END, \
             i.created_at, \
             CASE WHEN octet_length(i.parts_json) <= ?2 THEN i.parts_json END, i.turn_id \
             FROM steering_inputs i JOIN chats c ON c.id = i.chat_id \
             JOIN projects p ON p.id = c.project_id WHERE i.message_id = ?1",
        )?
        .query_row(params![id, MOST_PARTS], |row| {
            Ok((
                Row {
                    chat_id: row.get(0)?,
                    project_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    at: row.get(3)?,
                    parts: row.get(4)?,
                },
                row.get::<_, String>(5)?,
            ))
        })
        .optional()?;
    let Some((row, turn)) = row else {
        return Ok(None);
    };
    let Some(parts) = row
        .parts
        .as_deref()
        .and_then(|json| serde_json::from_str::<Vec<PromptPart>>(json).ok())
    else {
        return Ok(None);
    };
    // Who sent it stands in the turn, beside what became of it. `+chat_id` keeps to the turn's own
    // index, as the conversation's reads do.
    let mut told = conn.prepare_cached(
        "SELECT payload FROM events WHERE +chat_id = ?1 AND turn_id = ?2 \
         AND kind = 'steering_status'",
    )?;
    let mut told = told.query(params![row.chat_id, turn])?;
    while let Some(status) = told.next()? {
        let status: String = status.get(0)?;
        let Ok(status) = serde_json::from_str::<Value>(&status) else {
            continue;
        };
        if status.get("message_id").and_then(Value::as_str) == Some(id) && a_bots(&status) {
            return Ok(None);
        }
    }
    let text = words(&parts, None);
    Ok(message(row, id, text, true))
}

fn message(row: Row, id: &str, text: String, answers: bool) -> Option<Said> {
    let text = cut(text.trim(), MOST_WORDS).to_owned();
    (!text.is_empty()).then(|| Said {
        id: id.to_owned(),
        chat_id: row.chat_id,
        project_id: row.project_id,
        folder_id: row.folder_id,
        at: row.at,
        text,
        answers,
    })
}

/// The start of `text`, at most `most` bytes, never through a character.
fn cut(text: &str, most: usize) -> &str {
    let mut end = most.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// What the person typed: the first part, and what they noted on a part of a page. Everything else
/// of a prompt is a file, a page, a picture or Ghost's own.
fn words(parts: &[PromptPart], prefix: Option<&str>) -> String {
    let parts = match (parts.first(), prefix) {
        // The conversation a chat was continued from goes before the words.
        (Some(PromptPart::Text { text }), Some(prefix)) if text == prefix => &parts[1..],
        _ => parts,
    };
    let mut said = Vec::new();
    for (index, part) in parts.iter().enumerate() {
        let PromptPart::Text { text } = part else {
            continue;
        };
        if let Some(note) = text.strip_prefix(NOTE) {
            said.push(note.trim());
        } else if index == 0 && !text.starts_with(FILE_PREFIX) {
            said.push(memory::without_context(text).trim());
        }
    }
    said.retain(|text| !text.is_empty());
    said.join("\n")
}

/// The prompt of a turn that kept no parts, as the chat shows it.
fn as_shown(conn: &Connection, chat_id: &str, turn_id: &str) -> rusqlite::Result<String> {
    let mut statement = conn.prepare_cached(
        "SELECT payload FROM events WHERE +chat_id = ?1 AND turn_id = ?2 \
         AND kind = 'user_message_delta' ORDER BY seq LIMIT 64",
    )?;
    let mut rows = statement.query(params![chat_id, turn_id])?;
    let mut text = String::new();
    while let Some(row) = rows.next()? {
        let payload: String = row.get(0)?;
        if let Ok(GhostEvent::UserMessageDelta { text: piece, .. }) = serde_json::from_str(&payload)
        {
            text.push_str(&piece);
        }
        if text.len() > MOST_WORDS {
            break;
        }
    }
    Ok(memory::without_context(&text).to_owned())
}

/// Whether a turn's prompt is the person's. A turn from before December 2026 does not say who sent
/// it: then what Ghost sent for the Software Factory is told by how it begins.
fn theirs(started: Option<&str>, text: &str) -> bool {
    let started = started.and_then(|json| serde_json::from_str::<Value>(json).ok());
    if started.as_ref().is_some_and(a_bots) {
        return false;
    }
    match started
        .as_ref()
        .and_then(|started| started.get("origin"))
        .and_then(Value::as_str)
    {
        // Read as it stands: an origin a newer Ghost wrote is not the person's until it says so.
        Some(origin) => origin == PromptOrigin::Person.as_str(),
        None => !text.starts_with(crate::session::EVENT_PREFIX),
    }
}

/// Whether an event names a linked bot as the sender. Read from its JSON, so that what another
/// version of Ghost wrote about a bot counts too.
fn a_bots(event: &Value) -> bool {
    event.get("sender").is_some_and(|sender| !sender.is_null())
}

/// Something of a project's, as the page names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Scope {
    Folder(String),
    Chat(String),
}

/// The project `scope` belongs to. None: it is gone.
pub(crate) fn project_of(conn: &Connection, scope: &Scope) -> rusqlite::Result<Option<String>> {
    let (sql, id) = match scope {
        Scope::Folder(id) => (
            "SELECT project_id FROM project_folders WHERE id = ?1 AND deleted = 0",
            id,
        ),
        Scope::Chat(id) => (
            "SELECT project_id FROM chats WHERE id = ?1 AND deleted = 0",
            id,
        ),
    };
    conn.prepare_cached(sql)?
        .query_row([id], |row| row.get(0))
        .optional()
}

/// Where the folders `ids` are on this computer, in the same order. One that is not here is left
/// out.
pub(crate) fn folders(
    conn: &Connection,
    device: &str,
    ids: &[String],
) -> rusqlite::Result<Vec<(String, String)>> {
    let mut statement = conn.prepare_cached(
        "SELECT l.path FROM folder_locations l JOIN project_folders f ON f.id = l.folder_id \
         WHERE l.folder_id = ?1 AND l.device_id = ?2 AND f.deleted = 0",
    )?;
    let mut here = Vec::new();
    for id in ids {
        if let Some(path) = statement
            .query_row(params![id, device], |row| row.get(0))
            .optional()?
        {
            here.push((id.clone(), path));
        }
    }
    Ok(here)
}

/// What is kept, for the chats of `project_id` or, without one, of every project.
pub(crate) fn shelf(
    conn: &Connection,
    device: &str,
    project_id: Option<&str>,
) -> rusqlite::Result<Shelf> {
    let choice: Option<String> = conn
        .prepare_cached("SELECT value FROM settings WHERE key = ?1")?
        .query_row([choice_key(device)], |row| row.get(0))
        .optional()?;
    // A look at every project read this one's too.
    let last = conn
        .prepare_cached(
            "SELECT created_at, project_id, messages, sent, chats, found, agent, model \
             FROM rule_looks WHERE project_id IS NULL OR project_id = ?1 \
             ORDER BY created_at DESC LIMIT 1",
        )?
        .query_row(params![project_id], |row| {
            let agent: Option<String> = row.get(6)?;
            let (messages, chats) = (row.get(3)?, row.get(4)?);
            let model = row.get::<_, Option<String>>(7)?.unwrap_or_default();
            Ok(RulesLook {
                at: row.get(0)?,
                project_id: row.get(1)?,
                read: row.get(2)?,
                asked: agent.map(|agent| RulesAsked {
                    agent,
                    model,
                    messages,
                    chats,
                }),
                found: row.get(5)?,
            })
        })
        .optional()?;
    let read_to = conn
        .prepare_cached(
            "SELECT MAX(read_to) FROM rule_looks WHERE project_id IS NULL OR project_id = ?1",
        )?
        .query_row(params![project_id], |row| row.get(0))?;
    let refused = conn
        .prepare_cached(
            "SELECT proposed FROM rule_proposals WHERE state = 'refused' \
             ORDER BY created_at DESC, position LIMIT ?1",
        )?
        .query_map([MOST_REFUSED], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Shelf {
        choice: choice.and_then(|json| serde_json::from_str(&json).ok()),
        last,
        read_to,
        open: open(conn)?,
        refused,
    })
}

fn open(conn: &Connection) -> rusqlite::Result<Vec<Kept>> {
    let mut opposes: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut statement = conn.prepare_cached(
        "SELECT o.proposal_id, o.other_id FROM rule_opposites o \
         JOIN rule_proposals p ON p.id = o.other_id WHERE p.state = 'open' ORDER BY p.position",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        opposes.entry(row.get(0)?).or_default().push(row.get(1)?);
    }
    let kept: Vec<Kept> = conn
        .prepare_cached(
            "SELECT p.id, p.rule, p.proposed, p.chosen, f.id, p.widens, p.against \
             FROM rule_proposals p \
             LEFT JOIN project_folders f ON f.id = p.folder_id AND f.deleted = 0 \
             WHERE p.state = 'open' ORDER BY p.created_at DESC, p.position",
        )?
        .query_map([], |row| {
            let id: String = row.get(0)?;
            Ok(Kept {
                rule: row.get(1)?,
                proposed: row.get(2)?,
                chosen: row.get(3)?,
                folder_id: row.get(4)?,
                widens: row
                    .get::<_, Option<String>>(5)?
                    .map(|name| RuleWidens::from_wire(&name)),
                against: row.get(6)?,
                opposes: opposes.remove(&id).unwrap_or_default(),
                messages: Vec::new(),
                id,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut open = Vec::new();
    for mut proposal in kept {
        proposal.messages = quotes(conn, &proposal.id)?;
        // Nothing is proposed for a reason nobody can look at any more.
        if !proposal.messages.is_empty() {
            open.push(proposal);
        }
    }
    let here: HashSet<String> = open.iter().map(|proposal| proposal.id.clone()).collect();
    for proposal in &mut open {
        proposal.opposes.retain(|other| here.contains(other));
    }
    Ok(open)
}

/// A proposal's messages in chats that are still there, newest first.
fn quotes(conn: &Connection, proposal: &str) -> rusqlite::Result<Vec<Quote>> {
    let mut statement = conn.prepare_cached(
        "SELECT s.message_id, s.chat_id, COALESCE(c.title, ''), \
         CASE WHEN p.loose = 1 THEN '' ELSE p.name END FROM rule_sources s \
         JOIN chats c ON c.id = s.chat_id JOIN projects p ON p.id = c.project_id \
         WHERE s.proposal_id = ?1 AND c.deleted = 0 AND p.deleted = 0",
    )?;
    let rows: Vec<(String, String, String, String)> = statement
        .query_map([proposal], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut quotes = Vec::new();
    for (message, chat_id, chat, project) in rows {
        if let Some(said) = one(conn, &message)? {
            quotes.push(Quote {
                project_id: said.project_id,
                chat_id,
                chat,
                project,
                folder_id: said.folder_id,
                at: said.at,
                text: said.text,
            });
        }
    }
    quotes.sort_by_key(|quote| std::cmp::Reverse(quote.at));
    Ok(quotes)
}

fn choice_key(device: &str) -> String {
    format!("device/{device}/rules-reader-v1")
}

pub(crate) fn execute(
    conn: &Connection,
    device: &str,
    now: Millis,
    command: Command,
) -> rusqlite::Result<Reply> {
    match command {
        Command::Choose(choice) => {
            let json = serde_json::to_string(&choice)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
            conn.prepare_cached(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value, \
                 updated_at = excluded.updated_at",
            )?
            .execute(params![choice_key(device), json, now])?;
        }
        Command::Look {
            look,
            read_to,
            found,
            more,
        } => keep(conn, &look, read_to, found, more)?,
        Command::Change { id, change, words } => {
            return self::change(conn, now, &id, change, words);
        }
        Command::Added(ids) => {
            for id in ids {
                // The person took this one of two that say the opposite: the other is answered.
                conn.prepare_cached(
                    "UPDATE rule_proposals SET state = 'refused', chosen = 0, updated_at = ?2 \
                     WHERE state = 'open' \
                     AND id IN (SELECT other_id FROM rule_opposites WHERE proposal_id = ?1)",
                )?
                .execute(params![id, now])?;
                drop_proposal(conn, &id)?;
            }
        }
        Command::Forget => {
            for table in [
                "rule_opposites",
                "rule_sources",
                "rule_proposals",
                "rule_looks",
            ] {
                conn.execute(&format!("DELETE FROM {table}"), [])?;
            }
        }
    }
    Ok(Reply::Done)
}

fn keep(
    conn: &Connection,
    look: &RulesLook,
    read_to: Millis,
    found: Vec<Found>,
    more: Vec<(String, Vec<Source>)>,
) -> rusqlite::Result<()> {
    // Only the last look of its kind says anything.
    conn.prepare_cached("DELETE FROM rule_looks WHERE project_id IS ?1")?
        .execute(params![look.project_id])?;
    let asked = look.asked.as_ref();
    conn.prepare_cached(
        "INSERT INTO rule_looks (id, project_id, read_to, messages, sent, chats, found, agent, \
         model, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )?
    .execute(params![
        new_id(),
        look.project_id,
        read_to,
        look.read,
        asked.map_or(0, |asked| asked.messages),
        asked.map_or(0, |asked| asked.chats),
        look.found,
        asked.map(|asked| &asked.agent),
        asked.map(|asked| &asked.model),
        look.at,
    ])?;
    let ids: Vec<String> = found.iter().map(|_| new_id()).collect();
    for (position, (id, rule)) in ids.iter().zip(&found).enumerate() {
        conn.prepare_cached(
            "INSERT INTO rule_proposals (id, rule, proposed, chosen, folder_id, widens, against, \
             position, created_at, updated_at) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        )?
        .execute(params![
            id,
            rule.rule,
            rule.chosen,
            rule.folder_id,
            rule.widens.map(RuleWidens::as_str),
            rule.against,
            position as i64,
            look.at,
        ])?;
        add_sources(conn, id, &rule.sources)?;
    }
    // One that waited when the look began may have been answered since.
    let waits = |id: &String| -> rusqlite::Result<bool> {
        conn.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM rule_proposals WHERE id = ?1 AND state = 'open')",
        )?
        .query_row([id], |row| row.get(0))
    };
    for (id, rule) in ids.iter().zip(&found) {
        let beside = rule.opposes.iter().filter_map(|other| ids.get(*other));
        for other in beside.chain(&rule.waiting) {
            if other == id || !waits(other)? {
                continue;
            }
            for (one, two) in [(id, other), (other, id)] {
                conn.prepare_cached(
                    "INSERT OR IGNORE INTO rule_opposites (proposal_id, other_id) VALUES (?1, ?2)",
                )?
                .execute(params![one, two])?;
            }
        }
    }
    for (id, new) in more {
        if waits(&id)? {
            add_sources(conn, &id, &new)?;
        }
    }
    // What was answered long ago goes, the oldest first.
    let old: Vec<String> = conn
        .prepare_cached(
            "SELECT id FROM rule_proposals WHERE state = 'refused' \
             ORDER BY created_at DESC, position LIMIT -1 OFFSET ?1",
        )?
        .query_map([MOST_REFUSED], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for id in &old {
        drop_proposal(conn, id)?;
    }
    Ok(())
}

/// A proposal contradicts no other any more.
fn part(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.prepare_cached("DELETE FROM rule_opposites WHERE proposal_id = ?1 OR other_id = ?1")?
        .execute([id])?;
    Ok(())
}

fn drop_proposal(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    part(conn, id)?;
    conn.prepare_cached("DELETE FROM rule_sources WHERE proposal_id = ?1")?
        .execute([id])?;
    conn.prepare_cached("DELETE FROM rule_proposals WHERE id = ?1")?
        .execute([id])?;
    Ok(())
}

fn add_sources(conn: &Connection, proposal: &str, sources: &[Source]) -> rusqlite::Result<()> {
    let mut insert = conn.prepare_cached(
        "INSERT OR IGNORE INTO rule_sources (proposal_id, message_id, chat_id, at) \
         SELECT ?1, ?2, ?3, ?4 WHERE EXISTS(SELECT 1 FROM chats WHERE id = ?3 AND deleted = 0) \
         AND (SELECT COUNT(*) FROM rule_sources WHERE proposal_id = ?1) < ?5",
    )?;
    for source in sources {
        insert.execute(params![
            proposal,
            source.message_id,
            source.chat_id,
            source.at,
            MOST_SOURCES as i64
        ])?;
    }
    Ok(())
}

const ANSWERED: &str = "This rule was answered already.";

fn change(
    conn: &Connection,
    now: Millis,
    id: &str,
    change: RuleChange,
    words: NewWords,
) -> rusqlite::Result<Reply> {
    let done = |changed: usize| {
        Ok(if changed == 1 {
            Reply::Done
        } else {
            Reply::Refused(ANSWERED.into())
        })
    };
    match change {
        RuleChange::Words { rule } => {
            let changed = conn
                .prepare_cached(
                    "UPDATE rule_proposals SET rule = ?2, updated_at = ?3, \
                     widens = CASE WHEN ?4 THEN NULL ELSE widens END, \
                     against = CASE WHEN ?4 THEN NULL ELSE against END, \
                     chosen = CASE WHEN ?5 THEN 0 ELSE chosen END \
                     WHERE id = ?1 AND state = 'open'",
                )?
                .execute(params![id, rule, now, words.another, words.unchosen])?;
            if changed == 1 && words.another {
                part(conn, id)?;
            }
            done(changed)
        }
        RuleChange::Place { folder_id } => {
            if let Some(folder) = &folder_id {
                let here: bool = conn
                    .prepare_cached(
                        "SELECT EXISTS(SELECT 1 FROM project_folders WHERE id = ?1 AND deleted = 0)",
                    )?
                    .query_row([folder], |row| row.get(0))?;
                if !here {
                    return Ok(Reply::Refused("This folder is no longer here.".into()));
                }
            }
            done(
                conn.prepare_cached(
                    "UPDATE rule_proposals SET folder_id = ?2, updated_at = ?3 \
                     WHERE id = ?1 AND state = 'open'",
                )?
                .execute(params![id, folder_id, now])?,
            )
        }
        RuleChange::Chosen { chosen } => {
            let changed = conn
                .prepare_cached(
                    "UPDATE rule_proposals SET chosen = ?2, updated_at = ?3 \
                     WHERE id = ?1 AND state = 'open'",
                )?
                .execute(params![id, chosen, now])?;
            if changed == 1 && chosen {
                conn.prepare_cached(
                    "UPDATE rule_proposals SET chosen = 0, updated_at = ?2 WHERE state = 'open' \
                     AND id IN (SELECT other_id FROM rule_opposites WHERE proposal_id = ?1)",
                )?
                .execute(params![id, now])?;
            }
            done(changed)
        }
        RuleChange::Refused { refused: true } => done(
            conn.prepare_cached(
                "UPDATE rule_proposals SET state = 'refused', updated_at = ?2 \
                 WHERE id = ?1 AND state = 'open'",
            )?
            .execute(params![id, now])?,
        ),
        // Taken back, it is as it was, unless its opposite was chosen meanwhile.
        RuleChange::Refused { refused: false } => done(
            conn.prepare_cached(
                "UPDATE rule_proposals SET state = 'open', updated_at = ?2, \
                 chosen = CASE WHEN EXISTS(SELECT 1 FROM rule_opposites o \
                   JOIN rule_proposals p ON p.id = o.other_id WHERE o.proposal_id = ?1 \
                   AND p.state = 'open' AND p.chosen = 1) THEN 0 ELSE chosen END \
                 WHERE id = ?1 AND state = 'refused'",
            )?
            .execute(params![id, now])?,
        ),
    }
}

#[cfg(test)]
mod tests;
