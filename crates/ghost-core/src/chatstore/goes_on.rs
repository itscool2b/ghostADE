//! What goes on without the person, as the database keeps it (migration 0027): the chats a usage limit
//! stopped that go on by themselves (`session/after_limit.rs`), and those that keep working on their
//! pull request (`until_green.rs` beside this). The actor writes a chat's own row, in line with its
//! queue; the engines read all of them.

use ghost_protocol::Millis;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

/// When a chat goes on by itself after a usage limit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct GoOn {
    pub at: Millis,
    pub set_at: Millis,
    pub set_by: SetBy,
    /// How often in a row Ghost went on for this and got nowhere.
    pub tries: u32,
}

/// Who said that the chat goes on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SetBy {
    /// The person, for this chat alone.
    Person,
    /// The setting for every chat. It counts only while the setting says so.
    Setting,
}

impl SetBy {
    const fn as_str(self) -> &'static str {
        match self {
            SetBy::Person => "person",
            SetBy::Setting => "setting",
        }
    }

    /// Anything this copy does not know counts only while the setting says so.
    fn parse(text: &str) -> SetBy {
        match text {
            "person" => SetBy::Person,
            _ => SetBy::Setting,
        }
    }
}

/// A chat that waits to go on, and what else is true of it now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Waiting {
    pub(crate) chat_id: String,
    pub(crate) at: Millis,
    /// It was put in the archive since.
    pub(crate) archived: bool,
    /// The person set the chat aside until then. One set aside until its agent is done has no time:
    /// its agent has to go on for that.
    pub(crate) snoozed_until: Option<Millis>,
}

pub(crate) enum Command {
    /// Every chat that waits to go on, the soonest first.
    Waiting,
    /// Every chat with a pull request it keeps working on, or worked on last.
    PullRequests,
    /// Whether this chat is in the archive.
    Archived(String),
}

pub(crate) enum Reply {
    Waiting(Vec<Waiting>),
    PullRequests(Vec<super::until_green::Watched>),
    Archived(bool),
}

impl Command {
    pub(crate) fn read_only(&self) -> bool {
        match self {
            Command::Waiting | Command::PullRequests | Command::Archived(_) => true,
        }
    }

    pub(crate) fn bytes(&self) -> usize {
        256
    }
}

pub(crate) fn execute(conn: &Connection, command: Command) -> rusqlite::Result<Reply> {
    match command {
        Command::Waiting => Ok(Reply::Waiting(waiting(conn)?)),
        Command::PullRequests => Ok(Reply::PullRequests(super::until_green::all(conn)?)),
        Command::Archived(chat_id) => Ok(Reply::Archived(
            conn.prepare_cached("SELECT archived FROM chats WHERE id = ?1")?
                .query_row([chat_id], |row| row.get(0))
                .optional()?
                .unwrap_or(false),
        )),
    }
}

/// The chat's own row.
pub(crate) fn read(conn: &Connection, chat_id: &str) -> rusqlite::Result<Option<GoOn>> {
    conn.prepare_cached("SELECT at, set_at, set_by, tries FROM chat_goes_on WHERE chat_id = ?1")?
        .query_row([chat_id], |row| {
            Ok(GoOn {
                at: row.get(0)?,
                set_at: row.get(1)?,
                set_by: SetBy::parse(&row.get::<_, String>(2)?),
                tries: row.get(3)?,
            })
        })
        .optional()
}

/// Keeps when the chat goes on, or with `None`, that it does not.
pub(crate) fn save(conn: &Connection, chat_id: &str, plan: Option<&GoOn>) -> rusqlite::Result<()> {
    match plan {
        Some(plan) => conn
            .prepare_cached(
                "INSERT INTO chat_goes_on (chat_id, at, set_at, set_by, tries) VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT (chat_id) DO UPDATE SET at = excluded.at, set_at = excluded.set_at, \
                 set_by = excluded.set_by, tries = excluded.tries",
            )?
            .execute(params![
                chat_id,
                plan.at,
                plan.set_at,
                plan.set_by.as_str(),
                plan.tries
            ])?,
        None => conn
            .prepare_cached("DELETE FROM chat_goes_on WHERE chat_id = ?1")?
            .execute([chat_id])?,
    };
    Ok(())
}

fn waiting(conn: &Connection) -> rusqlite::Result<Vec<Waiting>> {
    conn.prepare_cached(
        "SELECT g.chat_id, g.at, c.archived, z.until FROM chat_goes_on g \
         JOIN chats c ON c.id = g.chat_id \
         LEFT JOIN chat_snoozes z ON z.chat_id = g.chat_id \
         WHERE c.deleted = 0 ORDER BY g.at, g.chat_id",
    )?
    .query_map([], |row| {
        Ok(Waiting {
            chat_id: row.get(0)?,
            at: row.get(1)?,
            archived: row.get(2)?,
            snoozed_until: row.get(3)?,
        })
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::test_support::TestDb;

    fn plan(at: Millis) -> GoOn {
        GoOn {
            at,
            set_at: 5,
            set_by: SetBy::Person,
            tries: 2,
        }
    }

    #[test]
    fn a_chat_s_plan_is_kept_changed_and_forgotten() {
        let db = TestDb::new();
        let chat = db.chat("a chat");
        let conn = db.conn();
        assert_eq!(read(conn, &chat).unwrap(), None);
        save(conn, &chat, Some(&plan(100))).unwrap();
        assert_eq!(read(conn, &chat).unwrap(), Some(plan(100)));
        let later = GoOn {
            set_by: SetBy::Setting,
            tries: 0,
            ..plan(900)
        };
        save(conn, &chat, Some(&later)).unwrap();
        assert_eq!(read(conn, &chat).unwrap(), Some(later));
        save(conn, &chat, None).unwrap();
        assert_eq!(read(conn, &chat).unwrap(), None);
    }

    /// Who a newer copy of Ghost named is not known here: it counts as the setting's, which the
    /// person can turn off.
    #[test]
    fn a_word_this_copy_does_not_know_is_read_as_the_setting_s() {
        let db = TestDb::new();
        let chat = db.chat("a chat");
        save(db.conn(), &chat, Some(&plan(100))).unwrap();
        db.conn()
            .execute("UPDATE chat_goes_on SET set_by = 'a_bot'", [])
            .unwrap();
        assert_eq!(
            read(db.conn(), &chat).unwrap().map(|plan| plan.set_by),
            Some(SetBy::Setting)
        );
    }

    #[test]
    fn those_that_wait_come_soonest_first_with_what_became_of_them() {
        let db = TestDb::new();
        let (late, soon, gone, aside, done) = (
            db.chat("late"),
            db.chat("soon"),
            db.chat("gone"),
            db.chat("aside"),
            db.chat("until it is done"),
        );
        let conn = db.conn();
        for (chat, at) in [
            (&late, 900),
            (&soon, 100),
            (&gone, 50),
            (&aside, 300),
            (&done, 400),
        ] {
            save(conn, chat, Some(&plan(at))).unwrap();
        }
        conn.execute("UPDATE chats SET archived = 1 WHERE id = ?1", [&late])
            .unwrap();
        conn.execute("UPDATE chats SET deleted = 1 WHERE id = ?1", [&gone])
            .unwrap();
        conn.execute(
            "INSERT INTO chat_snoozes (chat_id, set_at, until) VALUES (?1, 1, 5000), (?2, 1, NULL)",
            [&aside, &done],
        )
        .unwrap();
        let row = |chat: &String, at, archived, snoozed_until| Waiting {
            chat_id: chat.clone(),
            at,
            archived,
            snoozed_until,
        };
        assert_eq!(
            waiting(conn).unwrap(),
            [
                row(&soon, 100, false, None),
                row(&aside, 300, false, Some(5000)),
                row(&done, 400, false, None),
                row(&late, 900, true, None),
            ]
        );
    }
}
