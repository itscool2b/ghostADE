//! What this computer keeps of its bot links ([docs/remote-sessions.md]): what each did, the
//! numbers its calls carried with their first answers, and the chats it is answerable for. A link
//! belongs to one workspace, so its rows are in that workspace's database, and they never leave
//! this computer.
//!
//! How long and how much is kept is the caller's to say: this module only carries it out.

use ghost_protocol::remote::{RemoteBotAct, RemoteBotLog};
use rusqlite::{Connection, OptionalExtension, params};

/// One thing a link did, or tried to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotAct {
    pub bot: String,
    pub at: i64,
    pub tool: String,
    /// In Ghost's own words: never what a message said.
    pub what: String,
    /// The chat it named; written down only when this workspace has it.
    pub chat: Option<String>,
    pub ok: bool,
    pub detail: Option<String>,
}

/// A call that carries a number of its bot's own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotNumber {
    pub bot: String,
    pub number: String,
    /// What the call asks for, as a hash.
    pub asks: String,
    pub at: i64,
}

/// The first answer to a numbered call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotAnswer {
    pub text: String,
    pub error: bool,
    pub chat: Option<String>,
}

/// What is known of a number.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BotKnown {
    /// Nothing until now; it is written down.
    New,
    Answered(BotAnswer),
    /// The same call began and was never answered.
    Begun,
    /// It belongs to another call.
    Taken,
}

pub(crate) enum Command {
    /// Adds a line, or one more time to the last one when it says the same within `fold_ms`. The
    /// link keeps its newest `keep` lines.
    Note {
        act: BotAct,
        fold_ms: i64,
        keep: usize,
    },
    /// The newest `limit` lines before `before`.
    Acts {
        bot: String,
        before: Option<i64>,
        limit: usize,
    },
    /// Looks a number up; a new one, and one older than `kept_ms`, is written down.
    Number {
        call: BotNumber,
        kept_ms: i64,
    },
    /// The answer to a numbered call; without one the number may be used again.
    Answered {
        bot: String,
        number: String,
        answer: Option<BotAnswer>,
    },
    Made {
        bot: String,
        chat: String,
        at: i64,
    },
    MadeBy {
        bot: String,
    },
    Forget {
        bot: String,
    },
    /// Everything of links other than `bots` goes, and what is older than it is kept.
    Tidy {
        bots: Vec<String>,
        acts_before: i64,
        numbers_before: i64,
    },
    /// The chats in whose queue a message one of these links sent waits.
    Waiting {
        senders: Vec<String>,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Reply {
    Done,
    Acts(RemoteBotLog),
    Known(BotKnown),
    Chats(Vec<String>),
}

impl Command {
    pub(crate) fn read_only(&self) -> bool {
        matches!(
            self,
            Self::Acts { .. } | Self::MadeBy { .. } | Self::Waiting { .. }
        )
    }

    pub(crate) fn bytes(&self) -> usize {
        1024 + match self {
            Self::Note { act, .. } => act.what.len() + act.detail.as_ref().map_or(0, String::len),
            Self::Answered {
                answer: Some(answer),
                ..
            } => answer.text.len(),
            Self::Tidy { bots, .. } => bots.iter().map(String::len).sum(),
            _ => 0,
        }
    }
}

pub(crate) fn execute(conn: &Connection, command: Command) -> rusqlite::Result<Reply> {
    match command {
        Command::Note { act, fold_ms, keep } => note(conn, &act, fold_ms, keep)?,
        Command::Acts { bot, before, limit } => {
            return acts(conn, &bot, before, limit).map(Reply::Acts);
        }
        Command::Number { call, kept_ms } => {
            return number(conn, &call, kept_ms).map(Reply::Known);
        }
        Command::Answered {
            bot,
            number,
            answer: Some(answer),
        } => {
            conn.prepare_cached(
                "UPDATE bot_once SET answer=?3, error=?4, chat_id=?5 WHERE bot=?1 AND number=?2",
            )?
            .execute(params![bot, number, answer.text, answer.error, answer.chat])?;
        }
        Command::Answered {
            bot,
            number,
            answer: None,
        } => {
            conn.prepare_cached("DELETE FROM bot_once WHERE bot=?1 AND number=?2")?
                .execute(params![bot, number])?;
        }
        Command::Made { bot, chat, at } => {
            conn.prepare_cached(
                "INSERT OR IGNORE INTO bot_chats (bot, chat_id, at) \
                 SELECT ?1, id, ?3 FROM chats WHERE id=?2 AND deleted=0",
            )?
            .execute(params![bot, chat, at])?;
        }
        Command::MadeBy { bot } => {
            let mut chats = conn.prepare_cached(
                "SELECT b.chat_id FROM bot_chats b JOIN chats c ON c.id=b.chat_id AND c.deleted=0 \
                 WHERE b.bot=?1 ORDER BY b.at, b.chat_id",
            )?;
            return chats
                .query_map([&bot], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()
                .map(Reply::Chats);
        }
        Command::Forget { bot } => {
            for table in ["bot_acts", "bot_once", "bot_chats"] {
                conn.execute(&format!("DELETE FROM {table} WHERE bot=?1"), [&bot])?;
            }
        }
        Command::Tidy {
            bots,
            acts_before,
            numbers_before,
        } => {
            conn.execute("DELETE FROM bot_acts WHERE at<?1", [acts_before])?;
            conn.execute("DELETE FROM bot_once WHERE at<?1", [numbers_before])?;
            let bots = list(&bots)?;
            for table in ["bot_acts", "bot_once", "bot_chats"] {
                conn.execute(
                    &format!(
                        "DELETE FROM {table} WHERE bot NOT IN (SELECT value FROM json_each(?1))"
                    ),
                    [&bots],
                )?;
            }
        }
        Command::Waiting { senders } => {
            let mut chats = conn.prepare_cached(
                "SELECT DISTINCT q.chat_id FROM queued_prompts q \
                 JOIN chats c ON c.id=q.chat_id AND c.deleted=0 \
                 WHERE q.sender IS NOT NULL AND json_valid(q.sender) \
                 AND json_extract(q.sender,'$.id') IN (SELECT value FROM json_each(?1)) \
                 ORDER BY q.chat_id",
            )?;
            return chats
                .query_map([list(&senders)?], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()
                .map(Reply::Chats);
        }
    }
    Ok(Reply::Done)
}

fn list(ids: &[String]) -> rusqlite::Result<String> {
    serde_json::to_string(ids)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
}

fn note(conn: &Connection, act: &BotAct, fold_ms: i64, keep: usize) -> rusqlite::Result<()> {
    // Whatever else a bot gives as a chat is not written down.
    let chat: Option<String> = match &act.chat {
        Some(chat) => conn
            .prepare_cached("SELECT id FROM chats WHERE id=?1 AND deleted=0")?
            .query_row([chat], |row| row.get(0))
            .optional()?,
        None => None,
    };
    let folded = conn
        .prepare_cached(
            "UPDATE bot_acts SET times=times+1, at=MAX(at,?2) \
             WHERE id=(SELECT MAX(id) FROM bot_acts WHERE bot=?1) \
             AND abs(?2-at)<=?8 AND tool=?3 AND what=?4 AND chat_id IS ?5 AND ok=?6 AND detail IS ?7",
        )?
        .execute(params![
            act.bot, act.at, act.tool, act.what, chat, act.ok, act.detail, fold_ms
        ])?;
    if folded > 0 {
        return Ok(());
    }
    conn.prepare_cached(
        "INSERT INTO bot_acts (bot, at, tool, what, chat_id, ok, detail) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )?
    .execute(params![
        act.bot, act.at, act.tool, act.what, chat, act.ok, act.detail
    ])?;
    conn.prepare_cached(
        "DELETE FROM bot_acts WHERE bot=?1 AND id<=(SELECT id FROM bot_acts WHERE bot=?1 \
         ORDER BY id DESC LIMIT 1 OFFSET ?2)",
    )?
    .execute(params![act.bot, i64::try_from(keep).unwrap_or(i64::MAX)])?;
    Ok(())
}

fn acts(
    conn: &Connection,
    bot: &str,
    before: Option<i64>,
    limit: usize,
) -> rusqlite::Result<RemoteBotLog> {
    // A chat that is gone, or whose project was removed, opens nothing: its line names none.
    let mut statement = conn.prepare_cached(
        "SELECT a.id, a.at, a.tool, a.what, p.chat, a.ok, a.detail, a.times FROM bot_acts a \
         LEFT JOIN (SELECT c.id AS chat FROM chats c JOIN projects p ON p.id=c.project_id \
                    WHERE c.deleted=0 AND p.deleted=0) p ON p.chat=a.chat_id \
         WHERE a.bot=?1 AND a.id<?2 ORDER BY a.id DESC LIMIT ?3",
    )?;
    let more = limit.saturating_add(1);
    let mut acts = statement
        .query_map(
            params![
                bot,
                before.unwrap_or(i64::MAX),
                i64::try_from(more).unwrap_or(i64::MAX)
            ],
            |row| {
                Ok(RemoteBotAct {
                    id: row.get::<_, i64>(0)?.to_string(),
                    at: row.get(1)?,
                    tool: row.get(2)?,
                    what: row.get(3)?,
                    chat: row.get(4)?,
                    ok: row.get(5)?,
                    detail: row.get(6)?,
                    times: row.get(7)?,
                })
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = acts.len() > limit;
    acts.truncate(limit);
    Ok(RemoteBotLog { acts, more })
}

fn number(conn: &Connection, call: &BotNumber, kept_ms: i64) -> rusqlite::Result<BotKnown> {
    let known = conn
        .prepare_cached(
            "SELECT asks, answer, error, chat_id FROM bot_once \
             WHERE bot=?1 AND number=?2 AND at>=?3",
        )?
        .query_row(
            params![call.bot, call.number, call.at.saturating_sub(kept_ms)],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()?;
    Ok(match known {
        Some((asks, ..)) if asks != call.asks => BotKnown::Taken,
        Some((_, Some(text), error, chat)) => BotKnown::Answered(BotAnswer { text, error, chat }),
        Some((_, None, ..)) => BotKnown::Begun,
        None => {
            conn.prepare_cached(
                "INSERT OR REPLACE INTO bot_once (bot, number, asks, at) VALUES (?1, ?2, ?3, ?4)",
            )?
            .execute(params![call.bot, call.number, call.asks, call.at])?;
            BotKnown::New
        }
    })
}

#[cfg(test)]
mod tests;
