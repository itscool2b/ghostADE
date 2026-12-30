//! Chats set aside until later, as they are saved. When one comes back is decided in one place
//! only, `session::snooze`.

use ghost_protocol::Millis;
use ghost_protocol::workspace::Snooze;
use rusqlite::{Connection, params};
use serde::Serialize;

/// A chat that is set aside, as its row has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Aside {
    pub snooze: Snooze,
    /// Its agent took up a turn since, or was in the middle of one then. Where no agent of the
    /// chat runs, that turn is over: this is all a restarted Ghost knows of it.
    pub worked: bool,
}

/// The columns of an [`Aside`], in the order [`aside`] reads them, for a chat `c` with its row
/// joined as `z`. The turns are only looked at for a chat that is set aside.
pub(super) const COLUMNS: &str = "z.set_at, z.until, CASE WHEN z.chat_id IS NULL THEN 0 ELSE \
     EXISTS(SELECT 1 FROM turns t WHERE t.chat_id = c.id AND t.seq > z.after_turn) END";

/// Reads [`COLUMNS`], from the column `first` on.
pub(super) fn aside(row: &rusqlite::Row<'_>, first: usize) -> rusqlite::Result<Option<Aside>> {
    let set_at: Option<Millis> = row.get(first)?;
    let until = row.get(first + 1)?;
    let worked = row.get(first + 2)?;
    Ok(set_at.map(|set_at| Aside {
        snooze: Snooze { set_at, until },
        worked,
    }))
}

/// Sets a chat aside, or sets it another time. That is nothing new in the chat, so its own time
/// stays as it is.
pub(super) fn set(
    conn: &Connection,
    chat_id: &str,
    now: Millis,
    until: Option<Millis>,
) -> rusqlite::Result<()> {
    let archived: bool = conn.query_row(
        "SELECT archived FROM chats WHERE id = ?1 AND deleted = 0",
        [chat_id],
        |row| row.get(0),
    )?;
    if archived {
        return Err(rusqlite::Error::InvalidParameterName(
            "This chat is archived. Restore it before you set it aside.".into(),
        ));
    }
    conn.execute(
        "INSERT INTO chat_snoozes (chat_id, set_at, until, after_turn) VALUES (?1, ?2, ?3, \
           (SELECT COALESCE(MAX(seq), 0) FROM turns WHERE chat_id = ?1 AND status <> 'running')) \
         ON CONFLICT(chat_id) DO UPDATE SET \
           set_at = excluded.set_at, until = excluded.until, after_turn = excluded.after_turn",
        params![chat_id, now, until],
    )?;
    Ok(())
}

/// The chat is no longer set aside, and says nothing about it.
pub(super) fn forget(conn: &Connection, chat_id: &str) -> rusqlite::Result<bool> {
    let ended = conn.execute("DELETE FROM chat_snoozes WHERE chat_id = ?1", [chat_id])?;
    Ok(ended > 0)
}

/// The chat comes back, on top of the lists like one that just got something. One that is not set
/// aside keeps its place.
pub(super) fn end(
    conn: &Connection,
    device: &str,
    chat_id: &str,
    at: Millis,
) -> rusqlite::Result<()> {
    if forget(conn, chat_id)? {
        conn.execute(
            "UPDATE chats SET updated_at = MAX(updated_at, ?2), device_id = ?3 \
             WHERE id = ?1 AND deleted = 0",
            params![chat_id, at, device],
        )?;
    }
    Ok(())
}

/// Every chat that is set aside and still in its place, the soonest first, those without a time
/// last. A chat that went with its project is left out: nothing can bring it back.
pub(super) fn all(conn: &Connection) -> rusqlite::Result<Vec<(String, Aside)>> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT c.id, {COLUMNS} FROM chat_snoozes z JOIN chats c ON c.id = z.chat_id \
         JOIN projects p ON p.id = c.project_id \
         WHERE c.deleted = 0 AND c.archived = 0 AND p.deleted = 0 \
         ORDER BY z.until IS NULL, z.until, c.id"
    ))?;
    statement
        .query_map([], |row| Ok((row.get(0)?, aside(row, 1)?)))?
        .filter_map(|row| match row {
            Ok((chat_id, Some(aside))) => Some(Ok((chat_id, aside))),
            Ok((_, None)) => None,
            Err(error) => Some(Err(error)),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::organization::{OrganizationCommand, execute};
    use crate::chatstore::test_support::TestDb;
    use crate::chatstore::{marks, rows};
    use crate::ids::new_id;

    const NOON: Millis = 1_000_000;

    fn organize(db: &TestDb, now: Millis, command: OrganizationCommand) -> rusqlite::Result<()> {
        execute(db.conn(), "dev", now, command).map(|_| ())
    }

    fn snooze(db: &TestDb, chat: &str, until: Option<Millis>) -> rusqlite::Result<()> {
        organize(
            db,
            NOON,
            OrganizationCommand::SnoozeChat {
                id: chat.into(),
                until,
            },
        )
    }

    fn turn(db: &TestDb, chat: &str, ordinal: u32, status: &str) {
        db.conn()
            .execute(
                "INSERT INTO turns (id, chat_id, seq, status, started_at, device_id) \
                 VALUES (?1, ?2, ?3, ?4, ?5, 'dev')",
                params![new_id(), chat, ordinal, status, NOON],
            )
            .unwrap();
    }

    fn aside(db: &TestDb, chat: &str) -> Option<Aside> {
        rows::chat(db.conn(), "dev", chat).unwrap().unwrap().aside
    }

    fn updated_at(db: &TestDb, chat: &str) -> Millis {
        rows::chat(db.conn(), "dev", chat)
            .unwrap()
            .unwrap()
            .updated_at
    }

    #[test]
    fn a_chat_is_set_aside_and_every_reader_sees_the_same() {
        let db = TestDb::new();
        let (chat, other) = (db.chat("a"), db.chat("b"));
        let before = updated_at(&db, &chat);
        snooze(&db, &chat, Some(NOON + 5)).unwrap();
        let expected = Aside {
            snooze: Snooze {
                set_at: NOON,
                until: Some(NOON + 5),
            },
            worked: false,
        };
        assert_eq!(aside(&db, &chat), Some(expected));
        assert_eq!(aside(&db, &other), None);
        let listed = rows::chats(db.conn(), "dev").unwrap();
        assert_eq!(listed.len(), 2, "a chat that is set aside is still read");
        assert_eq!(
            listed
                .iter()
                .filter_map(|chat| chat.aside)
                .collect::<Vec<_>>(),
            [expected]
        );
        assert_eq!(
            marks::read(db.conn(), &chat).unwrap().snoozed,
            Some(expected.snooze)
        );
        assert_eq!(all(db.conn()).unwrap(), [(chat.clone(), expected)]);
        assert_eq!(updated_at(&db, &chat), before, "nothing new is in the chat");

        // Another time takes the place of the first.
        snooze(&db, &chat, None).unwrap();
        assert_eq!(aside(&db, &chat).unwrap().snooze.until, None);
        assert_eq!(all(db.conn()).unwrap().len(), 1);
    }

    #[test]
    fn the_soonest_comes_first_and_one_without_a_time_last() {
        let db = TestDb::new();
        let chats: Vec<String> = ["a", "b", "c"].iter().map(|name| db.chat(name)).collect();
        snooze(&db, &chats[0], None).unwrap();
        snooze(&db, &chats[1], Some(NOON + 9)).unwrap();
        snooze(&db, &chats[2], Some(NOON + 2)).unwrap();
        let order: Vec<String> = all(db.conn())
            .unwrap()
            .into_iter()
            .map(|row| row.0)
            .collect();
        assert_eq!(order, [&*chats[2], &*chats[1], &*chats[0]]);
    }

    #[test]
    fn it_comes_back_on_top_and_one_in_its_place_stays_there() {
        let db = TestDb::new();
        let (chat, other) = (db.chat("a"), db.chat("b"));
        snooze(&db, &chat, None).unwrap();
        let wake = |chat: &str, at| {
            organize(&db, at, OrganizationCommand::WakeChat { id: chat.into() }).unwrap();
        };
        wake(&chat, NOON + 7);
        assert_eq!(aside(&db, &chat), None);
        assert_eq!(updated_at(&db, &chat), NOON + 7);
        let was = updated_at(&db, &other);
        wake(&other, NOON + 8);
        wake(&chat, NOON + 9);
        assert_eq!(updated_at(&db, &other), was);
        assert_eq!(updated_at(&db, &chat), NOON + 7, "only the first time");
        // A clock that was set back never moves a chat down.
        snooze(&db, &chat, None).unwrap();
        wake(&chat, 1);
        assert_eq!(updated_at(&db, &chat), NOON + 7);
    }

    /// A turn that was open then, or one begun since, is what tells a restarted Ghost that the
    /// agent worked. One that was over does not.
    #[test]
    fn only_a_turn_that_was_not_over_yet_counts() {
        let db = TestDb::new();
        let (idle, busy, later) = (db.chat("a"), db.chat("b"), db.chat("c"));
        for chat in [&idle, &busy, &later] {
            turn(&db, chat, 1, "completed");
            turn(&db, chat, 2, "interrupted");
        }
        turn(&db, &busy, 3, "running");
        for chat in [&idle, &busy, &later] {
            snooze(&db, chat, None).unwrap();
        }
        turn(&db, &later, 3, "completed");
        assert!(!aside(&db, &idle).unwrap().worked);
        assert!(aside(&db, &busy).unwrap().worked);
        assert!(aside(&db, &later).unwrap().worked);
        // Set aside once more, what was over by then is not news either.
        snooze(&db, &later, None).unwrap();
        assert!(!aside(&db, &later).unwrap().worked);
    }

    #[test]
    fn pinning_and_archiving_end_it_and_an_archived_chat_is_not_set_aside() {
        let db = TestDb::new();
        let chat = db.chat("a");
        let pin = |pinned| {
            organize(
                &db,
                NOON,
                OrganizationCommand::PinChat {
                    id: chat.clone(),
                    pinned,
                },
            )
            .unwrap();
        };
        let archive = |archived| {
            organize(
                &db,
                NOON,
                OrganizationCommand::ArchiveChat {
                    id: chat.clone(),
                    archived,
                },
            )
            .unwrap();
        };
        snooze(&db, &chat, None).unwrap();
        pin(true);
        assert_eq!(aside(&db, &chat), None, "pinned");
        // A pinned chat may be set aside and keeps its pin; taking that away is no reason to come
        // back.
        snooze(&db, &chat, None).unwrap();
        pin(false);
        assert!(aside(&db, &chat).is_some());
        archive(true);
        assert_eq!(aside(&db, &chat), None, "archived");
        let refusal = snooze(&db, &chat, None).unwrap_err().to_string();
        assert!(refusal.contains("Restore it"), "{refusal}");
        assert!(all(db.conn()).unwrap().is_empty());
        archive(false);
        snooze(&db, &chat, None).unwrap();
        assert!(snooze(&db, "no such chat", None).is_err());
    }

    /// Nothing asks for a chat over and over that nobody can see.
    #[test]
    fn a_chat_that_went_with_its_project_is_not_waited_for() {
        let db = TestDb::new();
        let (chat, deleted) = (db.chat("a"), db.chat("b"));
        snooze(&db, &chat, None).unwrap();
        snooze(&db, &deleted, None).unwrap();
        db.conn()
            .execute("UPDATE chats SET deleted = 1 WHERE id = ?1", [&deleted])
            .unwrap();
        assert_eq!(all(db.conn()).unwrap().len(), 1);
        db.conn()
            .execute(
                "UPDATE projects SET deleted = 1 WHERE id = (SELECT project_id FROM chats WHERE id = ?1)",
                [&chat],
            )
            .unwrap();
        assert!(all(db.conn()).unwrap().is_empty());
    }
}
