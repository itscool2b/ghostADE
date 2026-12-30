//! The boxes of the bot links ([docs/remote-sessions.md], "What a bot hears by itself"): what each
//! should hear, kept until it has, and how far each knows its chats. Like all that is kept of a
//! link, it is in its workspace's own database and never leaves this computer.
//!
//! What is written, sent again, folded or let go is decided in `ghost-remote`. Here each command
//! happens whole or not at all.

use std::collections::BTreeMap;

pub(crate) use ghost_protocol::signals::{Command, Reply};
use ghost_protocol::signals::{Knows, NewSignal, Signal, SignalChange, SignalTaken};
use rusqlite::{Connection, Row, params};

const COLUMNS: &str = "id, bot, mark, event, at, chat_id, seq, title, words, line, counts, tries, next_at, taken_at, taken_by";

fn signal(row: &Row<'_>) -> rusqlite::Result<Signal> {
    let taken: Option<i64> = row.get(13)?;
    let how: Option<String> = row.get(14)?;
    Ok(Signal {
        id: row.get(0)?,
        bot: row.get(1)?,
        mark: row.get(2)?,
        event: row.get(3)?,
        at: row.get(4)?,
        chat: row.get(5)?,
        seq: row.get(6)?,
        title: row.get(7)?,
        words: row.get(8)?,
        line: row.get(9)?,
        counts: row
            .get::<_, Option<String>>(10)?
            .and_then(|counts| serde_json::from_str(&counts).ok())
            .unwrap_or_default(),
        tries: row.get(11)?,
        next_at: row.get(12)?,
        taken: taken.map(|at| SignalTaken {
            at,
            how: how.unwrap_or_default(),
        }),
    })
}

pub(crate) fn execute(conn: &Connection, command: Command) -> rusqlite::Result<Reply> {
    match command {
        Command::Put { signals, knows } => {
            let mut new = Vec::new();
            for one in &signals {
                new.extend(put(conn, one)?);
            }
            for known in &knows {
                conn.prepare_cached(
                    "INSERT INTO bot_knows (bot, chat_id, seq, seen) \
                     SELECT ?1, id, ?3, ?4 FROM chats WHERE id=?2 AND deleted=0 \
                     ON CONFLICT (bot, chat_id) DO UPDATE \
                     SET seq=MAX(seq, excluded.seq), seen=MAX(seen, excluded.seen)",
                )?
                .execute(params![known.bot, known.chat, known.seq, known.seen])?;
            }
            Ok(Reply::Signals(new))
        }
        Command::Begin { knows } => {
            conn.prepare_cached(
                "INSERT OR REPLACE INTO bot_knows (bot, chat_id, seq, seen) \
                 SELECT ?1, id, ?3, ?4 FROM chats WHERE id=?2 AND deleted=0",
            )?
            .execute(params![knows.bot, knows.chat, knows.seq, knows.seen])?;
            Ok(Reply::Done)
        }
        Command::Waiting { bot } => {
            let mut waiting = conn.prepare_cached(&format!(
                "SELECT {COLUMNS} FROM bot_signals WHERE bot=?1 AND taken_at IS NULL ORDER BY id"
            ))?;
            waiting
                .query_map([&bot], signal)?
                .collect::<rusqlite::Result<_>>()
                .map(Reply::Signals)
        }
        Command::Cursor { bot } => conn
            .query_row(
                "SELECT COALESCE(MAX(id), 0) FROM bot_signals WHERE bot=?1",
                [&bot],
                |row| row.get(0),
            )
            .map(Reply::Cursor),
        Command::Since { bot, after, most } => {
            let mut since = conn.prepare_cached(&format!(
                "SELECT {COLUMNS} FROM bot_signals WHERE bot=?1 AND id>?2 ORDER BY id LIMIT ?3"
            ))?;
            since
                .query_map(
                    params![bot, after, i64::try_from(most).unwrap_or(i64::MAX)],
                    signal,
                )?
                .collect::<rusqlite::Result<_>>()
                .map(Reply::Signals)
        }
        Command::Change { bot, changes } => {
            for change in changes {
                match change {
                    SignalChange::Taken { id, at, how } => conn
                        .prepare_cached(
                            "UPDATE bot_signals SET taken_at=?3, taken_by=?4, next_at=NULL \
                             WHERE id=?2 AND bot=?1 AND taken_at IS NULL",
                        )?
                        .execute(params![bot, id, at, how])?,
                    SignalChange::Tried { id, tries, next_at } => conn
                        .prepare_cached(
                            "UPDATE bot_signals SET tries=?3, next_at=?4 \
                             WHERE id=?2 AND bot=?1 AND taken_at IS NULL",
                        )?
                        .execute(params![bot, id, tries, next_at])?,
                };
            }
            Ok(Reply::Done)
        }
        Command::Fold { ids, one } => {
            for id in ids {
                conn.prepare_cached(
                    "UPDATE bot_signals SET taken_at=?3, taken_by='folded', next_at=NULL \
                     WHERE id=?2 AND bot=?1 AND taken_at IS NULL",
                )?
                .execute(params![one.bot, id, one.at])?;
            }
            put(conn, &one).map(|new| Reply::Signals(new.into_iter().collect()))
        }
        Command::Known { bot } => {
            let mut known = conn.prepare_cached(
                "SELECT bot, chat_id, seq, seen FROM bot_knows WHERE bot=?1 ORDER BY chat_id",
            )?;
            known
                .query_map([&bot], |row| {
                    Ok(Knows {
                        bot: row.get(0)?,
                        chat: row.get(1)?,
                        seq: row.get(2)?,
                        seen: row.get(3)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()
                .map(Reply::Known)
        }
        Command::Unseen { bot } => {
            // The newest row of a chat is one step through the index its rows are numbered by.
            let mut unseen = conn.prepare_cached(
                "SELECT chat_id FROM bot_knows WHERE bot=?1 AND seen < COALESCE( \
                     (SELECT MAX(seq) FROM events WHERE events.chat_id=bot_knows.chat_id), -1) \
                 ORDER BY chat_id",
            )?;
            unseen
                .query_map([&bot], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()
                .map(Reply::Chats)
        }
        Command::Count { chat, mark } => conn
            .prepare_cached(
                "SELECT COUNT(*) FROM bot_signals \
                 WHERE chat_id=?1 AND substr(mark, 1, length(?2))=?2",
            )?
            .query_row(params![chat, mark], |row| row.get(0))
            .map(Reply::Count),
        Command::Forget { bot } => {
            for table in ["bot_signals", "bot_knows"] {
                conn.execute(&format!("DELETE FROM {table} WHERE bot=?1"), [&bot])?;
            }
            Ok(Reply::Done)
        }
        Command::Tidy { bots, before } => {
            conn.execute("DELETE FROM bot_signals WHERE taken_at<?1", [before])?;
            let bots = serde_json::to_string(&bots)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
            for table in ["bot_signals", "bot_knows"] {
                conn.execute(
                    &format!(
                        "DELETE FROM {table} WHERE bot NOT IN (SELECT value FROM json_each(?1))"
                    ),
                    [&bots],
                )?;
            }
            Ok(Reply::Done)
        }
    }
}

/// One signal, unless its link has its mark already or knows the row it is about.
fn put(conn: &Connection, one: &NewSignal) -> rusqlite::Result<Option<Signal>> {
    let counts = (!one.counts.is_empty())
        .then(|| serde_json::to_string::<BTreeMap<String, u32>>(&one.counts))
        .transpose()
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let written = conn
        .prepare_cached(
            "INSERT INTO bot_signals (bot, mark, event, at, chat_id, seq, title, words, line, counts, next_at) \
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11 \
             WHERE NOT EXISTS (SELECT 1 FROM bot_knows WHERE bot=?1 AND chat_id=?5 AND seq>=?6) \
             ON CONFLICT (bot, mark) DO NOTHING",
        )?
        .execute(params![
            one.bot,
            one.mark,
            one.event,
            one.at,
            one.chat,
            one.seq,
            one.title,
            one.words,
            one.line,
            counts,
            one.next_at,
        ])?;
    if written == 0 {
        return Ok(None);
    }
    conn.prepare_cached(&format!("SELECT {COLUMNS} FROM bot_signals WHERE id=?1"))?
        .query_row([conn.last_insert_rowid()], signal)
        .map(Some)
}

#[cfg(test)]
mod tests;
