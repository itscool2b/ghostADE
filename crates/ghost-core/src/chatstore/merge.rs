//! Writing a merge ([`super::compact`]) into the store.
//!
//! A small turn is merged where it stands in the writer's line, as soon as it ends. Any other is
//! read and worked out beside the writer and written in small steps ([`super::background`]).
//!
//! **Whatever step it stops after, the turn reads as it did before.** Rows are changed where they
//! stand, and one only goes when another has taken its part:
//!
//! - A text is the sum of its rows, so a piece and the rows joined in it change in one step.
//! - Of everything else the last row that says something counts. So the merged row is written
//!   first, and the rows it takes the place of go after it, the oldest first: whatever is left of
//!   them still ends with what the merged row says.
//!
//! The turn counts as merged (`turns.compacted_at`) with the last step, which also brings its words
//! into the search index. A merge that was interrupted starts again from what is there by then.
//!
//! A turn above [`CompactLimits::merge_limit`] keeps its rows, so memory stays bounded: only its
//! words are read, slice by slice.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

use ghost_protocol::session::HistoryPage;
use ghost_protocol::{GhostEvent, Millis};
use rusqlite::{Connection, OptionalExtension, params};

use super::background::{
    Background, SLICE_BYTES, STEP_BYTES, STEP_ROWS, STEP_TEXT, rest_after, windows,
};
use super::compact::{CompactLimits, FtsCollector, FtsRow, InRow, KeptRow, compact};
use super::upkeep::note_named;
use super::writer::{Request, Shared};
use super::{ChatStore, StoreError};

/// An ended turn that is not merged yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Turn {
    pub(crate) chat_id: String,
    pub(crate) id: String,
}

/// Where pages of history cut turns that were not merged yet. Whoever was handed such a page holds
/// the turn from there on as it was written, and asks for what comes before with the next page. A
/// merge keeps to the cuts ([`compact`]), or the end of a message would come a second time.
///
/// In memory only: who joins a chat again after Ghost was restarted starts with a new page.
#[derive(Debug, Default)]
pub(crate) struct Cuts(Mutex<HashMap<String, BTreeSet<u32>>>);

impl Cuts {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, BTreeSet<u32>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Notes where this page cuts a turn, unless that is merged already. The caller read the page
    /// on the writer's thread, where the merge is written too: neither comes in between.
    pub(crate) fn note(&self, conn: &Connection, page: &HistoryPage) -> rusqlite::Result<()> {
        if let (Some(turn_id), Some(at)) = (&page.cut_turn_id, page.before_seq)
            && !is_merged(conn, turn_id)?
        {
            self.lock().entry(turn_id.clone()).or_default().insert(at);
        }
        Ok(())
    }

    /// Where this turn was cut, in order.
    pub(crate) fn of(&self, turn_id: &str) -> Vec<u32> {
        self.lock()
            .get(turn_id)
            .map(|cuts| cuts.iter().copied().collect())
            .unwrap_or_default()
    }

    /// Forgets the turns that are merged by now.
    fn tidy(&self, conn: &Connection) -> rusqlite::Result<()> {
        // Which they are is asked first, so this reads no older state than they were noted in.
        let noted: Vec<String> = self.lock().keys().cloned().collect();
        for turn_id in noted {
            if is_merged(conn, &turn_id)? {
                self.lock().remove(&turn_id);
            }
        }
        Ok(())
    }
}

/// Whether a turn's rows are what they will stay. So are those of a turn that is gone.
fn is_merged(conn: &Connection, turn_id: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .prepare_cached("SELECT compacted_at IS NOT NULL FROM turns WHERE id=?1")?
        .query_row([turn_id], |row| row.get(0))
        .optional()?
        .unwrap_or(true))
}

/// What became of a step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Went {
    /// It is written.
    On,
    /// The turn does not wait any more: somebody else merged it, or its chat was deleted.
    Over,
    /// A page cut the turn since the merge was worked out, so it has to be worked out again.
    Cut,
}

/// One step of a merge, in a transaction of its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Step {
    /// Merged rows, written where they stand, and rows whose part they took.
    Rows { put: Vec<KeptRow>, gone: Vec<u32> },
    /// Words for the search index, when there are too many for the last step.
    Words(Vec<FtsRow>),
    /// The last words, and the turn counts as merged. `last` is its highest row.
    Done {
        words: Vec<FtsRow>,
        last: Option<u32>,
    },
}

impl Step {
    /// The step's name for the log.
    pub(crate) fn name(&self) -> &'static str {
        match self {
            Step::Rows { .. } => "merge_rows",
            Step::Words(_) => "merge_words",
            Step::Done { .. } => "merge_done",
        }
    }

    /// Roughly how much room the step takes in the line.
    pub(crate) fn bytes(&self) -> usize {
        let words = |words: &[FtsRow]| {
            words
                .iter()
                .map(|row| row.message_id.len() + row.text.len() + 48)
                .sum::<usize>()
        };
        256 + match self {
            Step::Rows { put, gone } => {
                gone.len() * 4 + put.iter().map(|row| row.payload.len() + 96).sum::<usize>()
            }
            Step::Words(rows) => words(rows),
            Step::Done { words: rows, .. } => words(rows),
        }
    }
}

/// How much one step does at most.
#[derive(Debug, Clone, Copy)]
struct Size {
    rows: usize,
    bytes: u64,
    words: u64,
}

impl Size {
    const STANDARD: Size = Size {
        rows: STEP_ROWS,
        bytes: STEP_BYTES,
        words: STEP_TEXT,
    };
}

/// The step being filled, and those that are full.
struct Filling {
    size: Size,
    rows: usize,
    bytes: u64,
    put: Vec<KeptRow>,
    gone: Vec<u32>,
    full: Vec<Step>,
}

impl Filling {
    /// Makes room for this much, in the next step when it is too much for this one. A step takes
    /// whatever comes first, however large.
    fn room(&mut self, rows: usize, bytes: u64) {
        if self.rows + rows > self.size.rows || self.bytes.saturating_add(bytes) > self.size.bytes {
            self.next();
        }
        self.rows += rows;
        self.bytes = self.bytes.saturating_add(bytes);
    }

    fn next(&mut self) {
        self.rows = 0;
        self.bytes = 0;
        if !self.put.is_empty() || !self.gone.is_empty() {
            self.full.push(Step::Rows {
                put: std::mem::take(&mut self.put),
                gone: std::mem::take(&mut self.gone),
            });
        }
    }
}

/// The steps that turn the stored rows into `kept`.
fn steps(kept: Vec<KeptRow>, size: Size) -> Vec<Step> {
    let mut filling = Filling {
        size,
        rows: 0,
        bytes: 0,
        put: Vec::new(),
        gone: Vec::new(),
        full: Vec::new(),
    };
    for mut row in kept {
        let takes = std::mem::take(&mut row.takes);
        let bytes = row.payload.len() as u64;
        if row.sum {
            if !row.changed && takes.is_empty() {
                continue;
            }
            let taken: u64 = takes.iter().map(|(_, bytes)| *bytes).sum();
            filling.room(1 + takes.len(), bytes.saturating_add(taken));
            filling.gone.extend(takes.iter().map(|(seq, _)| *seq));
            filling.put.extend(row.changed.then_some(row));
            continue;
        }
        if row.changed {
            filling.room(1, bytes);
            filling.put.push(row);
        }
        for (seq, bytes) in takes {
            filling.room(1, bytes);
            filling.gone.push(seq);
        }
    }
    filling.next();
    filling.full
}

/// The ended turns that wait to be merged, oldest first. One whose steering message is still on its
/// way gets another row, so it waits for that; and what a deleted chat holds is on its way out.
pub(crate) fn waiting(conn: &Connection) -> rusqlite::Result<Vec<Turn>> {
    conn.prepare_cached(
        "SELECT t.chat_id, t.id FROM turns t JOIN chats c ON c.id=t.chat_id \
         WHERE t.status<>'running' AND t.compacted_at IS NULL AND c.deleted=0 \
         AND NOT EXISTS(SELECT 1 FROM steering_inputs WHERE turn_id=t.id AND state='pending') \
         ORDER BY t.started_at, t.id",
    )?
    .query_map([], |row| {
        Ok(Turn {
            chat_id: row.get(0)?,
            id: row.get(1)?,
        })
    })?
    .collect()
}

/// Whether this turn is one of [`waiting`].
fn waits(conn: &Connection, chat_id: &str, turn_id: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .prepare_cached(
            "SELECT 1 FROM turns t JOIN chats c ON c.id=t.chat_id \
             WHERE t.id=?1 AND t.chat_id=?2 AND t.status<>'running' AND t.compacted_at IS NULL \
             AND c.deleted=0 \
             AND NOT EXISTS(SELECT 1 FROM steering_inputs WHERE turn_id=t.id AND state='pending')",
        )?
        .query_row(params![turn_id, chat_id], |_| Ok(()))
        .optional()?
        .is_some())
}

/// Whether a turn has at most this many rows and this much payload. It stops at the first row too
/// many, and SQLite answers `octet_length` from a row's header, so no payload is read.
fn within(conn: &Connection, turn_id: &str, rows: usize, bytes: u64) -> rusqlite::Result<bool> {
    let mut sizes =
        conn.prepare_cached("SELECT octet_length(payload) FROM events WHERE turn_id=?1")?;
    let mut sizes = sizes.query([turn_id])?;
    let (mut count, mut held) = (0usize, 0u64);
    while let Some(row) = sizes.next()? {
        count += 1;
        held = held.saturating_add(u64::try_from(row.get::<_, i64>(0)?).unwrap_or(0));
        if count > rows || held > bytes {
            return Ok(false);
        }
    }
    Ok(true)
}

/// A turn's rows.
fn read(conn: &Connection, turn_id: &str) -> rusqlite::Result<Vec<InRow>> {
    conn.prepare_cached("SELECT seq, kind, payload FROM events WHERE turn_id=?1")?
        .query_map([turn_id], |row| {
            Ok(InRow {
                seq: row.get(0)?,
                kind: row.get(1)?,
                payload: row.get(2)?,
            })
        })?
        .collect()
}

/// The words of a turn too large to merge, and its highest row. Each slice is a read of its own
/// with a rest after it: one long read would keep the write-ahead file from being folded back.
/// Rows are numbered as they are written, so within a turn that is their order.
fn words(
    conn: &Connection,
    turn_id: &str,
    limits: &CompactLimits,
    slice: usize,
    rest: &dyn Fn(Duration) -> rusqlite::Result<()>,
) -> rusqlite::Result<(Vec<FtsRow>, Option<u32>)> {
    let mut words = FtsCollector::new(limits.fts_bytes);
    let mut last: Option<u32> = None;
    let mut after = 0i64;
    loop {
        let started = Instant::now();
        let mut held = 0usize;
        let mut events = conn.prepare_cached(
            "SELECT rowid, seq, payload FROM events WHERE turn_id=?1 AND rowid>?2 ORDER BY rowid",
        )?;
        let mut rows = events.query(params![turn_id, after])?;
        while let Some(row) = rows.next()? {
            after = row.get(0)?;
            last = last.max(Some(row.get(1)?));
            let payload = row.get_ref(2)?.as_bytes().unwrap_or_default();
            held = held.saturating_add(payload.len());
            if let Ok(event) = serde_json::from_slice::<GhostEvent>(payload) {
                words.push(&event);
            }
            if held >= slice {
                break;
            }
        }
        drop(rows);
        if held < slice {
            return Ok((words.finish(), last));
        }
        rest(rest_after(started.elapsed()))?;
    }
}

/// Works out how a turn is merged. It only reads.
fn plan(
    conn: &Connection,
    turn: &Turn,
    limits: &CompactLimits,
    size: Size,
    cuts: &[u32],
    rest: &dyn Fn(Duration) -> rusqlite::Result<()>,
) -> rusqlite::Result<Vec<Step>> {
    let (kept, mut found, last) = if within(conn, &turn.id, usize::MAX, limits.merge_limit)? {
        let rows = read(conn, &turn.id)?;
        let last = rows.iter().map(|row| row.seq).max();
        let merged = compact(&turn.id, rows, limits, cuts);
        (merged.rows, merged.fts, last)
    } else {
        let (found, last) = words(conn, &turn.id, limits, SLICE_BYTES, rest)?;
        (Vec::new(), found, last)
    };
    found.retain(|row| !row.text.is_empty());
    let length = |row: &FtsRow| row.text.len() as u64;
    if found.iter().map(length).sum::<u64>() > size.words {
        // They take several steps, and an earlier merge may have stopped between two of them. The
        // index has none by message, so this reads its own table of texts (`c0` the chat, `c1` the
        // message).
        let there = conn
            .prepare_cached("SELECT c1 FROM message_fts_content WHERE c0=?1")?
            .query_map([&turn.chat_id], |row| row.get(0))?
            .collect::<rusqlite::Result<HashSet<String>>>()?;
        found.retain(|row| !there.contains(&row.message_id));
    }
    let sized = found.into_iter().map(|row| {
        let bytes = length(&row);
        (row, bytes)
    });
    let mut windows = windows(sized, size.rows, size.words);
    let words = windows.pop().unwrap_or_default();
    let mut steps = steps(kept, size);
    steps.extend(windows.into_iter().map(Step::Words));
    steps.push(Step::Done { words, last });
    Ok(steps)
}

/// Writes one step in the caller's transaction. `false`, and nothing changed: the turn does not
/// wait any more, since somebody else merged it or its chat was deleted.
pub(crate) fn write(
    conn: &Connection,
    turn: &Turn,
    step: &Step,
    now: Millis,
) -> rusqlite::Result<bool> {
    if !waits(conn, &turn.chat_id, &turn.id)? {
        return Ok(false);
    }
    match step {
        Step::Rows { put, gone } => {
            // `+`: found by chat and seq, not by reading through the whole turn.
            let mut change = conn.prepare_cached(
                "UPDATE events SET kind=?4, payload=?5 \
                 WHERE chat_id=?1 AND seq=?2 AND +turn_id=?3",
            )?;
            for row in put {
                let changed = change.execute(params![
                    turn.chat_id,
                    row.seq,
                    turn.id,
                    row.kind,
                    row.payload
                ])?;
                if changed != 1 {
                    // What it takes the place of must not go without it.
                    return Err(rusqlite::Error::QueryReturnedNoRows);
                }
                note_named(conn, &turn.chat_id, &row.payload)?;
            }
            let mut remove = conn
                .prepare_cached("DELETE FROM events WHERE chat_id=?1 AND seq=?2 AND +turn_id=?3")?;
            for seq in gone {
                remove.execute(params![turn.chat_id, seq, turn.id])?;
            }
        }
        Step::Words(words) => index(conn, &turn.chat_id, words)?,
        Step::Done { words, last } => {
            index(conn, &turn.chat_id, words)?;
            conn.prepare_cached(
                "UPDATE turns SET compacted_at=?2, \
                 last_event_seq=MAX(COALESCE(last_event_seq,0),COALESCE(?3,0)) WHERE id=?1",
            )?
            .execute(params![turn.id, now, last])?;
        }
    }
    Ok(true)
}

fn index(conn: &Connection, chat_id: &str, words: &[FtsRow]) -> rusqlite::Result<()> {
    let mut insert = conn.prepare_cached(
        "INSERT INTO message_fts (chat_id, message_id, text) VALUES (?1, ?2, ?3)",
    )?;
    for row in words {
        insert.execute(params![chat_id, row.message_id, row.text])?;
    }
    Ok(())
}

/// Merges a small turn in the caller's transaction. `false`: it does not wait for it, or it is too
/// large to do here, and the pass takes it.
pub(crate) fn inline(
    conn: &Connection,
    chat_id: &str,
    turn_id: &str,
    limits: &CompactLimits,
    cuts: &Cuts,
    now: Millis,
) -> rusqlite::Result<bool> {
    if !waits(conn, chat_id, turn_id)?
        || !within(conn, turn_id, limits.inline_rows, limits.inline_limit)?
    {
        return Ok(false);
    }
    let turn = Turn {
        chat_id: chat_id.to_owned(),
        id: turn_id.to_owned(),
    };
    let cuts = cuts.of(turn_id);
    for step in plan(conn, &turn, limits, Size::STANDARD, &cuts, &|_| Ok(()))? {
        write(conn, &turn, &step, now)?;
    }
    Ok(true)
}

/// Merges what waits, each time some turn may, until the store closes.
pub(super) async fn run(store: Weak<ChatStore>, shared: Arc<Shared>) {
    let pass = Pass {
        store: Background::new(store, &shared),
        shared: Arc::clone(&shared),
    };
    // Each turn is tried once: one that cannot be merged must not be read again and again.
    let mut tried = HashSet::new();
    loop {
        shared.merging.notified().await;
        match pass.all(&mut tried).await {
            Ok(()) => {}
            Err(StoreError::Closed) => return,
            Err(error) => {
                tracing::warn!(%error, "merging finished turns stopped; it goes on the next time");
            }
        }
    }
}

struct Pass {
    store: Background,
    shared: Arc<Shared>,
}

impl Pass {
    async fn all(&self, tried: &mut HashSet<String>) -> Result<(), StoreError> {
        let shared = Arc::clone(&self.shared);
        let turns = self
            .store
            .read("Couldn't look for finished turns", move |conn| {
                shared.cuts.tidy(conn)?;
                waiting(conn)
            })
            .await?;
        for turn in turns {
            if !tried.insert(turn.id.clone()) {
                continue;
            }
            match self.merge(&turn).await {
                Ok(()) => {}
                Err(StoreError::Other(error)) => {
                    tracing::warn!(%error, "could not merge a finished turn; the next start tries again");
                }
                // Saving stopped, which is nothing about this turn.
                Err(error) => {
                    tried.remove(&turn.id);
                    return Err(error);
                }
            }
        }
        Ok(())
    }

    async fn merge(&self, turn: &Turn) -> Result<(), StoreError> {
        while self.go_through(turn).await? == Went::Cut {}
        Ok(())
    }

    /// Works a merge out and writes it, for as long as that holds.
    async fn go_through(&self, turn: &Turn) -> Result<Went, StoreError> {
        let (planned, shared) = (turn.clone(), Arc::clone(&self.shared));
        let (cuts, steps) = self
            .store
            .read("Couldn't read a finished turn", move |conn| {
                let limits = &shared.config.compact;
                let cuts = shared.cuts.of(&planned.id);
                let rest = |length| conn.rest(length);
                let steps = plan(conn, &planned, limits, Size::STANDARD, &cuts, &rest)?;
                Ok((cuts, steps))
            })
            .await?;
        for step in steps {
            let (turn, cuts) = (turn.clone(), cuts.clone());
            let went = self
                .store
                .step(step.bytes(), |reply| Request::Merge {
                    turn,
                    step,
                    cuts,
                    reply,
                })
                .await?;
            if went != Went::On {
                return Ok(went);
            }
        }
        Ok(Went::Over)
    }
}

/// Merges a turn as the pass does, every step in a transaction of its own.
#[cfg(test)]
pub(crate) fn merge(conn: &Connection, chat_id: &str, turn_id: &str, limits: &CompactLimits) {
    let turn = Turn {
        chat_id: chat_id.to_owned(),
        id: turn_id.to_owned(),
    };
    for step in plan(conn, &turn, limits, Size::STANDARD, &[], &|_| Ok(())).expect("plan") {
        assert!(write(conn, &turn, &step, 99).expect("step"));
    }
}

#[cfg(test)]
mod tests;
