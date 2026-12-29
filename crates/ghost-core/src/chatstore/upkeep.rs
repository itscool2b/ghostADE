//! What the store tidies by itself: the rows of deleted chats, the question which old files a
//! message still uses, and the files that nothing uses any more.
//!
//! It works beside the writer, in small steps ([`super::background`]). What is interrupted is found
//! again by what it left. A deleted chat still has rows: its search rows go first and its turns last,
//! so nothing of it is left behind that no longer says so. A file still waits to be removed. The
//! question about old files keeps its place in `settings`.
//!
//! | `attachments.tool_blob` | |
//! |---|---|
//! | `NULL` | nobody noted whether a message uses the file (every file from before migration 26) |
//! | `2` | the same, and the question is on its way through the messages |
//! | `1` | a message uses it, or a tool wrote it |
//! | `0` | none does |
//!
//! Only `0` lets a file go. It takes one pass through every message to answer for a file from
//! before, so the pass asks for all of them at once, the first time a deleted chat had one, and
//! never again. A message is never searched for one file.
//!
//! **What counts as a use.** A chat's own messages name the files it attached, and keep them no
//! longer than the attachment does. So a message uses a file when its chat did not attach the file
//! itself, and is not deleted. The pass goes by the rows' numbers, and SQLite gives a number again
//! once the last rows are gone, so whoever writes a row notes the files it names ([`note_named`]):
//! the pass only answers for the rows that were there before it.

use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::background::{
    Background, SLICE_BYTES, STEP_BYTES, STEP_ROWS, STEP_TEXT, rest_after, windows,
};
use super::files::Attachments;
use super::readers::Reader;
use super::writer::{Request, Shared};
use super::{ChatStore, StoreError};

/// A turn takes its line edits with it.
const STEP_TURNS: usize = 64;
/// Removing a file waits for the disk.
const STEP_FILES: usize = 8;

/// How often the question's place is saved.
const SAVE_PLACE: Duration = Duration::from_secs(2);

/// The question's place in `settings`: this device's own, like the files.
fn place_key(device: &str) -> String {
    format!("device/{device}/file-question")
}

/// How far the question got. A repair of the database may number its rows anew, so the place names
/// the row itself too: when that row no longer has this number, the question starts again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Place {
    after: i64,
    row: Option<String>,
}

const START: Place = Place {
    after: 0,
    row: None,
};

/// One step on the writer, in a transaction of its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Step {
    /// Rows of a deleted chat in the two tables that have no index by chat, by their own keys.
    Unlist {
        chat_id: String,
        search: Vec<i64>,
        snapshots: Vec<String>,
    },
    /// The next window of everything else a deleted chat left.
    Purge { chat_id: String },
    /// These files belong to the question from now on.
    Ask { files: Vec<String> },
    /// A message uses these files. With a place: every message up to it was read, and all that was
    /// found is noted.
    Used {
        files: Vec<String>,
        place: Option<Place>,
    },
    /// Every message was read, and none uses these.
    Unused { files: Vec<String> },
    /// The question is answered.
    Answered,
    /// Removes what nothing uses; answers with the files that could not be removed.
    Remove { files: Vec<String> },
}

/// What a step answers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Done {
    /// All of it.
    All,
    /// A window of it: there is more.
    More,
    /// All but these.
    But(Vec<String>),
}

impl Step {
    /// The step's name for the log.
    pub(crate) fn name(&self) -> &'static str {
        match self {
            Step::Unlist { .. } => "unlist_chat",
            Step::Purge { .. } => "purge_chat",
            Step::Ask { .. } => "ask_for_files",
            Step::Used { .. } => "files_used",
            Step::Unused { .. } => "files_unused",
            Step::Answered => "files_answered",
            Step::Remove { .. } => "remove_files",
        }
    }

    /// Roughly how much room the step takes in the line.
    pub(crate) fn bytes(&self) -> usize {
        let names = |names: &[String]| names.iter().map(|name| name.len() + 24).sum::<usize>();
        256 + match self {
            Step::Unlist {
                search, snapshots, ..
            } => search.len() * 8 + names(snapshots),
            Step::Ask { files }
            | Step::Used { files, .. }
            | Step::Unused { files }
            | Step::Remove { files } => names(files),
            Step::Purge { .. } | Step::Answered => 0,
        }
    }
}

/// Runs one step in the caller's transaction.
pub(crate) fn execute(
    conn: &Connection,
    files: &Attachments,
    device: &str,
    now: i64,
    step: &Step,
) -> rusqlite::Result<Done> {
    match step {
        Step::Unlist {
            chat_id,
            search,
            snapshots,
        } => {
            if is_deleted(conn, chat_id)? {
                // A row's number may have been given to another chat's since it was read.
                let mut unlist =
                    conn.prepare_cached("DELETE FROM message_fts WHERE rowid=?1 AND chat_id=?2")?;
                for row in search {
                    unlist.execute(params![row, chat_id])?;
                }
                let mut forget = conn.prepare_cached(
                    "DELETE FROM project_memory_snapshots WHERE prompt_id=?1 AND chat_id=?2",
                )?;
                for prompt in snapshots {
                    forget.execute(params![prompt, chat_id])?;
                }
            }
            Ok(Done::All)
        }
        Step::Purge { chat_id } => purge(conn, chat_id),
        Step::Ask { files } => {
            let mut ask = conn.prepare_cached(
                "UPDATE attachments SET tool_blob=2 WHERE sha256=?1 AND tool_blob IS NULL",
            )?;
            for file in files {
                ask.execute([file])?;
            }
            Ok(Done::All)
        }
        Step::Used { files, place } => {
            let mut mark = conn.prepare_cached(
                "UPDATE attachments SET tool_blob=1 \
                 WHERE sha256=?1 AND (tool_blob IS NULL OR tool_blob=2)",
            )?;
            for file in files {
                mark.execute([file])?;
            }
            if let Some(place) = place {
                let place = serde_json::to_string(place).unwrap_or_default();
                conn.prepare_cached(
                    "INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3) \
                     ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                )?
                .execute(params![place_key(device), place, now])?;
            }
            Ok(Done::All)
        }
        Step::Unused { files } => {
            let mut free = conn.prepare_cached(
                "UPDATE attachments SET tool_blob=0 WHERE sha256=?1 AND tool_blob=2",
            )?;
            for file in files {
                free.execute([file])?;
            }
            Ok(Done::All)
        }
        Step::Answered => {
            conn.execute("DELETE FROM settings WHERE key=?1", [place_key(device)])?;
            Ok(Done::All)
        }
        Step::Remove { files: waiting } => {
            let kept = remove(conn, files, waiting)?;
            Ok(if kept.is_empty() {
                Done::All
            } else {
                Done::But(kept)
            })
        }
    }
}

/// Rows go only while their chat is deleted, which every step asks again.
pub(crate) fn is_deleted(conn: &Connection, chat_id: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .prepare_cached("SELECT deleted FROM chats WHERE id=?1")?
        .query_row([chat_id], |row| row.get(0))
        .optional()?
        .unwrap_or(false))
}

/// Deletes the next window of a deleted chat's rows, children before parents.
fn purge(conn: &Connection, chat_id: &str) -> rusqlite::Result<Done> {
    if !is_deleted(conn, chat_id)? {
        return Ok(Done::All);
    }
    // Every table here is read and emptied through an index that begins with the chat.
    for (window, delete, rows) in [
        (
            "SELECT seq, octet_length(payload) FROM events WHERE chat_id=?1 ORDER BY seq LIMIT ?2",
            "DELETE FROM events WHERE chat_id=?1 AND seq<=?2",
            STEP_ROWS,
        ),
        (
            "SELECT seq, octet_length(parts_json) FROM steering_inputs WHERE chat_id=?1 \
             ORDER BY seq LIMIT ?2",
            "DELETE FROM steering_inputs WHERE chat_id=?1 AND seq<=?2",
            STEP_ROWS,
        ),
        (
            "SELECT seq, octet_length(prompt_parts_json) FROM turns WHERE chat_id=?1 \
             ORDER BY seq LIMIT ?2",
            "DELETE FROM turns WHERE chat_id=?1 AND seq<=?2",
            STEP_TURNS,
        ),
    ] {
        let last = conn
            .prepare_cached(window)?
            .query_map(params![chat_id, rows as i64], |row| {
                Ok((row.get(0)?, row.get::<_, Option<i64>>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<(i64, Option<i64>)>>>()?;
        let sized = last
            .into_iter()
            .map(|(seq, bytes)| (seq, u64::try_from(bytes.unwrap_or(0)).unwrap_or(0)));
        if let Some(last) = windows(sized, rows, STEP_BYTES)
            .into_iter()
            .next()
            .and_then(|window| window.last().copied())
        {
            conn.prepare_cached(delete)?
                .execute(params![chat_id, last])?;
            return Ok(Done::More);
        }
    }
    let sessions = conn
        .prepare_cached(
            "DELETE FROM agent_sessions WHERE id IN \
             (SELECT id FROM agent_sessions WHERE chat_id=?1 LIMIT ?2)",
        )?
        .execute(params![chat_id, STEP_ROWS as i64])?;
    Ok(if sessions == STEP_ROWS {
        Done::More
    } else {
        Done::All
    })
}

/// Removes the files that nothing uses, and forgets those that something does. Runs on the writer,
/// where files are also imported, so neither ever meets the other halfway. Returns the files that
/// could not be removed: they wait on.
fn remove(
    conn: &Connection,
    files: &Attachments,
    waiting: &[String],
) -> rusqlite::Result<Vec<String>> {
    let mut kept = Vec::new();
    for file in waiting {
        let attached: Option<bool> = conn
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM composer_attachments WHERE sha256=?1) \
                 OR EXISTS(SELECT 1 FROM sync_turn_files WHERE hash=?1) \
                 FROM pending_attachment_cleanup WHERE sha256=?1",
            )?
            .query_row([file], |row| row.get(0))
            .optional()?;
        // Attached again meanwhile, or settled already.
        let Some(attached) = attached else { continue };
        let noted: Option<Option<i64>> = conn
            .prepare_cached("SELECT tool_blob FROM attachments WHERE sha256=?1")?
            .query_row([file], |row| row.get(0))
            .optional()?;
        match noted {
            Some(Some(0)) if !attached => {
                if !files.remove(file) {
                    kept.push(file.clone());
                    continue;
                }
                conn.prepare_cached("DELETE FROM attachments WHERE sha256=?1")?
                    .execute([file])?;
            }
            // Nobody has looked whether a message uses it: it waits for the answer.
            Some(None | Some(2)) if !attached => continue,
            _ => {}
        }
        conn.prepare_cached("DELETE FROM pending_attachment_cleanup WHERE sha256=?1")?
            .execute([file])?;
    }
    Ok(kept)
}

/// Notes the files a message of `chat_id` names, where nobody had looked yet and the chat did not
/// attach them itself. Every row that is written comes through here, in the same transaction.
pub(crate) fn note_named(conn: &Connection, chat_id: &str, payload: &str) -> rusqlite::Result<()> {
    for file in named(payload) {
        conn.prepare_cached(
            "UPDATE attachments SET tool_blob=1 \
             WHERE sha256=?1 AND (tool_blob IS NULL OR tool_blob=2) \
             AND NOT EXISTS(SELECT 1 FROM composer_attachments WHERE sha256=?1 AND chat_id=?2)",
        )?
        .execute(params![file, chat_id])?;
    }
    Ok(())
}

/// The deleted chats that still have rows, the longest deleted first.
pub(crate) fn remains(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    conn.prepare_cached(
        "SELECT id FROM chats c WHERE deleted=1 AND ( \
             EXISTS(SELECT 1 FROM events WHERE chat_id=c.id) \
             OR EXISTS(SELECT 1 FROM turns WHERE chat_id=c.id) \
             OR EXISTS(SELECT 1 FROM steering_inputs WHERE chat_id=c.id) \
             OR EXISTS(SELECT 1 FROM agent_sessions WHERE chat_id=c.id)) \
         ORDER BY updated_at, id",
    )?
    .query_map([], |row| row.get(0))?
    .collect()
}

/// The steps that take a deleted chat out of the two tables without an index by chat: finding its
/// rows there reads all of them, so it happens beside the writer.
pub(crate) fn unlisting(conn: &Connection, chat_id: &str) -> rusqlite::Result<Vec<Step>> {
    let size = |bytes: Option<i64>| u64::try_from(bytes.unwrap_or(0)).unwrap_or(0);
    // The search index's own table of texts: `c0` to `c2` are its columns in order.
    let search = conn
        .prepare("SELECT id, octet_length(c2) FROM message_fts_content WHERE c0=?1 ORDER BY id")?
        .query_map([chat_id], |row| Ok((row.get(0)?, size(row.get(1)?))))?
        .collect::<rusqlite::Result<Vec<(i64, u64)>>>()?;
    let snapshots = conn
        .prepare(
            "SELECT prompt_id, octet_length(markdown)+octet_length(visible_text) \
             FROM project_memory_snapshots WHERE chat_id=?1",
        )?
        .query_map([chat_id], |row| Ok((row.get(0)?, size(row.get(1)?))))?
        .collect::<rusqlite::Result<Vec<(String, u64)>>>()?;
    let step = |search: Vec<i64>, snapshots: Vec<String>| Step::Unlist {
        chat_id: chat_id.to_owned(),
        search,
        snapshots,
    };
    Ok(windows(search, STEP_ROWS, STEP_TEXT)
        .into_iter()
        .map(|rows| step(rows, Vec::new()))
        .chain(
            windows(snapshots, STEP_ROWS, STEP_BYTES)
                .into_iter()
                .map(|prompts| step(Vec::new(), prompts)),
        )
        .collect())
}

/// The files of deleted chats whose answer is known: they go, or something else uses them.
pub(crate) fn removable(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    conn.prepare_cached(
        "SELECT p.sha256 FROM pending_attachment_cleanup p \
         LEFT JOIN attachments a ON a.sha256=p.sha256 \
         WHERE a.sha256 IS NULL OR a.tool_blob IN (0,1) \
             OR EXISTS(SELECT 1 FROM composer_attachments WHERE sha256=p.sha256) \
         ORDER BY p.rowid",
    )?
    .query_map([], |row| row.get(0))?
    .collect()
}

/// What the question is about, and how far it got.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Question {
    /// Files that belong to it already.
    asked: Vec<String>,
    /// Files to add before it starts.
    new: Vec<String>,
    /// Which chats attached one of them, as file and chat.
    owners: Vec<(String, String)>,
    /// Where it goes on; `None` before it started.
    place: Option<Place>,
}

/// The question to ask, when a file of a deleted chat waits for its answer. It is about every file
/// a chat attached that nobody looked for yet, so one pass through the messages settles them all.
pub(crate) fn question(conn: &Connection, device: &str) -> rusqlite::Result<Option<Question>> {
    let needed: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pending_attachment_cleanup p \
         JOIN attachments a ON a.sha256=p.sha256 WHERE a.tool_blob IS NULL OR a.tool_blob=2)",
        [],
        |row| row.get(0),
    )?;
    if !needed {
        return Ok(None);
    }
    let place = conn
        .query_row(
            "SELECT value FROM settings WHERE key=?1",
            [place_key(device)],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .and_then(|json| serde_json::from_str::<Place>(&json).ok());
    let started = place.is_some();
    let place = match place {
        Some(place) if !still_there(conn, &place)? => Some(START),
        place => place,
    };
    let mut question = Question {
        asked: Vec::new(),
        new: Vec::new(),
        owners: Vec::new(),
        place,
    };
    let mut open = conn.prepare(
        "SELECT a.sha256, a.tool_blob FROM \
             (SELECT sha256 FROM composer_attachments \
              UNION SELECT sha256 FROM pending_attachment_cleanup) f \
         JOIN attachments a ON a.sha256=f.sha256 WHERE a.tool_blob IS NULL OR a.tool_blob=2",
    )?;
    let rows = open.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
    })?;
    for row in rows {
        match row? {
            (file, Some(_)) => question.asked.push(file),
            // One that came later was not asked for in what is read already: it waits for the next.
            (file, None) if !started => question.new.push(file),
            _ => {}
        }
    }
    question.owners = conn
        .prepare(
            "SELECT c.sha256, c.chat_id FROM composer_attachments c \
             JOIN attachments a ON a.sha256=c.sha256 WHERE a.tool_blob IS NULL OR a.tool_blob=2",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(question))
}

/// Whether the row a place names still has the number it had.
fn still_there(conn: &Connection, place: &Place) -> rusqlite::Result<bool> {
    let Some(row) = &place.row else {
        return Ok(place.after == 0);
    };
    let number: Option<i64> = conn
        .query_row("SELECT rowid FROM events WHERE id=?1", [row], |row| {
            row.get(0)
        })
        .optional()?;
    Ok(number == Some(place.after))
}

/// The question on its way through the messages.
pub(crate) struct Search {
    /// The files no message was found to use so far, each with the chats that attached it.
    open: HashMap<[u8; 64], Vec<String>>,
    place: Place,
}

impl Search {
    fn new(files: &[String], owners: Vec<(String, String)>, place: Place) -> Search {
        let name = |file: &str| <[u8; 64]>::try_from(file.as_bytes()).ok();
        let mut open: HashMap<[u8; 64], Vec<String>> = files
            .iter()
            .filter_map(|file| Some((name(file)?, Vec::new())))
            .collect();
        for (file, chat_id) in owners {
            if let Some(owners) = name(&file).and_then(|file| open.get_mut(&file)) {
                owners.push(chat_id);
            }
        }
        Search { open, place }
    }

    /// Reads the next `bytes` of messages. Returns the files it found one to use, and whether it
    /// reached the end.
    fn read(&mut self, conn: &Connection, bytes: usize) -> rusqlite::Result<(Vec<String>, bool)> {
        let mut used = Vec::new();
        let mut read = 0usize;
        let mut end = true;
        let mut gone: HashMap<String, bool> = HashMap::new();
        let mut events = conn
            .prepare("SELECT rowid, chat_id, payload FROM events WHERE rowid>?1 ORDER BY rowid")?;
        let mut rows = events.query([self.place.after])?;
        while let Some(row) = rows.next()? {
            let payload = row.get_ref(2)?.as_bytes().unwrap_or_default();
            read = read.saturating_add(payload.len());
            let mut found: Vec<[u8; 64]> = Vec::new();
            runs(payload, |run| {
                for name in payload[run].windows(64) {
                    if let Ok(name) = <[u8; 64]>::try_from(name)
                        && self.open.contains_key(&name)
                    {
                        found.push(name);
                    }
                }
            });
            if !found.is_empty() {
                let chat_id: String = row.get(1)?;
                let deleted = match gone.get(&chat_id) {
                    Some(deleted) => *deleted,
                    None => {
                        let deleted = is_deleted(conn, &chat_id)?;
                        gone.insert(chat_id.clone(), deleted);
                        deleted
                    }
                };
                for name in found {
                    if !deleted
                        && let Some(owners) = self.open.get(&name)
                        && !owners.contains(&chat_id)
                    {
                        self.open.remove(&name);
                        used.push(String::from_utf8_lossy(&name).into_owned());
                    }
                }
            }
            self.place.after = row.get(0)?;
            if self.open.is_empty() {
                break;
            }
            if read >= bytes {
                end = false;
                break;
            }
        }
        drop(rows);
        self.place.row = conn
            .query_row(
                "SELECT id FROM events WHERE rowid=?1",
                [self.place.after],
                |row| row.get(0),
            )
            .optional()?;
        Ok((used, end))
    }

    /// The files no message uses, once all were read.
    fn unused(self) -> Vec<String> {
        let mut files: Vec<String> = self
            .open
            .keys()
            .map(|name| String::from_utf8_lossy(name).into_owned())
            .collect();
        files.sort_unstable();
        files
    }
}

fn is_digit(byte: u8) -> bool {
    matches!(byte, b'0'..=b'9' | b'a'..=b'f')
}

/// Where `text` holds 64 or more lowercase hex digits in a row, which is how it names a file. So
/// long a run covers one of any 64 bytes, so only every 64th is looked at outside of one.
fn runs(text: &[u8], mut each: impl FnMut(Range<usize>)) {
    let mut at = 63;
    let mut from = 0;
    while let Some(byte) = text.get(at) {
        if !is_digit(*byte) {
            at += 64;
            continue;
        }
        let before = text[from..at]
            .iter()
            .rev()
            .take_while(|byte| is_digit(**byte))
            .count();
        let after = text[at..]
            .iter()
            .take_while(|byte| is_digit(**byte))
            .count();
        let end = at + after;
        if before + after >= 64 {
            each(at - before..end);
        }
        from = end;
        at = end + 64;
    }
}

/// The files a stored event names: 64 hex digits that stand alone.
pub(crate) fn named(payload: &str) -> Vec<&str> {
    let mut files = Vec::new();
    runs(payload.as_bytes(), |run| {
        if run.len() == 64 {
            files.extend(payload.get(run));
        }
    });
    files
}

/// Tidies until the store closes: each time something may be waiting, everything that is.
pub(super) async fn run(store: Weak<ChatStore>, shared: Arc<Shared>) {
    let upkeep = Upkeep(Background::new(store, &shared));
    loop {
        shared.upkeep.notified().await;
        match upkeep.tidy().await {
            Ok(()) => {}
            Err(StoreError::Closed) => return,
            Err(error) => {
                tracing::warn!(%error, "tidying up stopped; it goes on the next time");
            }
        }
    }
}

/// What a failed read of the upkeep begins with, in the log.
const READING: &str = "Couldn't look for what to tidy up";

struct Upkeep(Background);

impl Upkeep {
    async fn read<T: Send + 'static>(
        &self,
        read: impl FnOnce(&Reader) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T, StoreError> {
        self.0.read(READING, read).await
    }

    async fn write(&self, step: Step) -> Result<Done, StoreError> {
        self.0
            .step(step.bytes(), |reply| Request::Upkeep { step, reply })
            .await
    }

    /// One round: deleted chats, then their files, then the question some of them wait for. What
    /// fails is tried once in a round.
    async fn tidy(&self) -> Result<(), StoreError> {
        let mut tried: HashSet<String> = HashSet::new();
        let mut asked = false;
        loop {
            let remains = self.read(|conn| remains(conn)).await?;
            if let Some(chat_id) = remains.into_iter().find(|chat| !tried.contains(chat)) {
                tried.insert(chat_id.clone());
                match self.purge(chat_id).await {
                    Err(StoreError::Closed) => return Err(StoreError::Closed),
                    Err(error) => {
                        tracing::warn!(%error, "could not remove all of a deleted chat; a later round tries again");
                    }
                    Ok(()) => {}
                }
                continue;
            }
            let files: Vec<String> = self
                .read(|conn| removable(conn))
                .await?
                .into_iter()
                .filter(|file| tried.insert(file.clone()))
                .collect();
            if !files.is_empty() {
                for files in files.chunks(STEP_FILES) {
                    let step = Step::Remove {
                        files: files.to_vec(),
                    };
                    if let Done::But(kept) = self.write(step).await? {
                        tracing::warn!(
                            files = kept.len(),
                            "could not remove a deleted chat's files; a later round tries again"
                        );
                    }
                }
                continue;
            }
            if asked {
                return Ok(());
            }
            let device = self.0.store()?.device_id.clone();
            let Some(question) = self.read(move |conn| question(conn, &device)).await? else {
                return Ok(());
            };
            // One that had been answered already only needs its place put away.
            asked = !(question.asked.is_empty() && question.new.is_empty());
            self.ask(question).await?;
        }
    }

    /// Removes all that is left of a deleted chat.
    async fn purge(&self, chat_id: String) -> Result<(), StoreError> {
        let chat = chat_id.clone();
        for step in self.read(move |conn| unlisting(conn, &chat)).await? {
            self.write(step).await?;
        }
        let step = Step::Purge { chat_id };
        while self.write(step.clone()).await? == Done::More {}
        Ok(())
    }

    /// Reads every message once and notes which files one uses.
    async fn ask(&self, question: Question) -> Result<(), StoreError> {
        let Question {
            asked,
            new,
            owners,
            place,
        } = question;
        let started = Instant::now();
        let mut files = asked;
        for new in new.chunks(STEP_ROWS) {
            self.write(Step::Ask {
                files: new.to_vec(),
            })
            .await?;
        }
        files.extend(new);
        let count = files.len();
        let mut search = Search::new(&files, owners, place.clone().unwrap_or(START));
        // From here on the question is about these files and no others.
        let mut save = place.is_none();
        let mut used = Vec::new();
        let mut saved = Instant::now();
        loop {
            if save || saved.elapsed() >= SAVE_PLACE {
                self.used(std::mem::take(&mut used), search.place.clone())
                    .await?;
                saved = Instant::now();
                save = false;
            }
            let (next, found, end) = self
                .read(move |conn| {
                    let started = Instant::now();
                    let (found, end) = search.read(conn, SLICE_BYTES)?;
                    if !end {
                        conn.rest(rest_after(started.elapsed()))?;
                    }
                    Ok((search, found, end))
                })
                .await?;
            search = next;
            used.extend(found);
            if end {
                break;
            }
        }
        self.used(used, search.place.clone()).await?;
        let in_use = count - search.open.len();
        for files in search.unused().chunks(STEP_ROWS) {
            self.write(Step::Unused {
                files: files.to_vec(),
            })
            .await?;
        }
        self.write(Step::Answered).await?;
        tracing::info!(
            files = count,
            in_use,
            elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            "looked once which old files a message uses"
        );
        Ok(())
    }

    /// Notes these files and then the place, so a stop in between loses none of them.
    async fn used(&self, files: Vec<String>, place: Place) -> Result<(), StoreError> {
        let mut steps: Vec<Step> = files
            .chunks(STEP_ROWS)
            .map(|files| Step::Used {
                files: files.to_vec(),
                place: None,
            })
            .collect();
        steps.push(Step::Used {
            files: Vec::new(),
            place: Some(place),
        });
        for step in steps {
            self.write(step).await?;
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests;
