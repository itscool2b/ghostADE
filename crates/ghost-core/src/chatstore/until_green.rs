//! The chats that keep working on their pull request until it is green, as the database keeps them
//! (migration 0027; `session/until_green.rs`). A chat's actor writes its own row, in line with its
//! queue: a try is counted here before its message goes to the agent. The engine reads all of them.

use ghost_protocol::Millis;
use ghost_protocol::until_green::UntilGreenState;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

/// A chat's pull request, the branch it may push to, and how far it got.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Watch {
    /// The repository the pull request is in, `owner/name`, and its number there.
    pub repository: String,
    pub number: u64,
    /// The repository its branch is in, and the branch's name there: the only place Ghost pushes to.
    pub head_repository: String,
    pub branch: String,
    /// The branch checked out in the chat's folder when the switch was set: the only one Ghost
    /// pushes from.
    pub local_branch: String,
    pub base: String,
    /// The commit the branch on GitHub is at, as far as Ghost knows.
    pub head: String,
    pub state: UntilGreenState,
    /// How often the agent was handed what failed.
    pub tries: u32,
    /// What it was handed last, as one word: the same again is not worth another try.
    pub failure: Option<String>,
    /// The reviews it has worked on, by their ids: each goes once.
    pub answered: Vec<String>,
    /// The reviews it was handed last. They count as worked on once its turn has ended well.
    pub handed: Vec<String>,
    /// When it was handed something last.
    pub handed_at: Millis,
    /// No file in the folder was changed when it was handed over, so that what is changed after its
    /// turn is its own.
    pub clean: bool,
    /// Its turn has ended well: what it did is ready to be looked at and pushed.
    pub finished: bool,
    /// What Ghost saw last, or why it ended.
    pub says: Option<String>,
    pub set_at: Millis,
    pub updated_at: Millis,
}

impl Watch {
    /// Ghost still has something to do for it.
    pub fn runs(&self) -> bool {
        matches!(
            self.state,
            UntilGreenState::Watching | UntilGreenState::Working
        )
    }
}

/// A chat with its pull request, and whether it was put in the archive since.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Watched {
    pub(crate) chat_id: String,
    pub(crate) archived: bool,
    pub(crate) watch: Watch,
}

const COLUMNS: &str = "repository, number, head_repository, branch, local_branch, base, head, state, \
    tries, failure, answered, handed, handed_at, clean, finished, says, set_at, updated_at";

fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Watch> {
    let ids = |column: usize| {
        row.get::<_, String>(column)
            .map(|text| serde_json::from_str(&text).unwrap_or_default())
    };
    Ok(Watch {
        repository: row.get(0)?,
        number: row.get::<_, i64>(1)?.unsigned_abs(),
        head_repository: row.get(2)?,
        branch: row.get(3)?,
        local_branch: row.get(4)?,
        base: row.get(5)?,
        head: row.get(6)?,
        // A word of a newer copy: it ended, as far as this one can say. Nothing goes on by itself
        // that this copy does not understand.
        state: UntilGreenState::from_wire(&row.get::<_, String>(7)?),
        tries: row.get(8)?,
        failure: row.get(9)?,
        answered: ids(10)?,
        handed: ids(11)?,
        handed_at: row.get(12)?,
        clean: row.get(13)?,
        finished: row.get(14)?,
        says: row.get(15)?,
        set_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

/// The chat's own row.
pub(crate) fn read(conn: &Connection, chat_id: &str) -> rusqlite::Result<Option<Watch>> {
    conn.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM chat_until_green WHERE chat_id = ?1"
    ))?
    .query_row([chat_id], row)
    .optional()
}

/// Keeps the chat's pull request, or with `None`, that it has none to work on.
pub(crate) fn save(
    conn: &Connection,
    chat_id: &str,
    watch: Option<&Watch>,
) -> rusqlite::Result<()> {
    let Some(watch) = watch else {
        conn.prepare_cached("DELETE FROM chat_until_green WHERE chat_id = ?1")?
            .execute([chat_id])?;
        return Ok(());
    };
    let ids = |ids: &[String]| serde_json::to_string(ids).unwrap_or_else(|_| "[]".into());
    conn.prepare_cached(&format!(
        "INSERT OR REPLACE INTO chat_until_green (chat_id, {COLUMNS}) VALUES \
         (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)"
    ))?
    .execute(params![
        chat_id,
        watch.repository,
        i64::try_from(watch.number).unwrap_or(i64::MAX),
        watch.head_repository,
        watch.branch,
        watch.local_branch,
        watch.base,
        watch.head,
        watch.state.as_str(),
        watch.tries,
        watch.failure,
        ids(&watch.answered),
        ids(&watch.handed),
        watch.handed_at,
        watch.clean,
        watch.finished,
        watch.says,
        watch.set_at,
        watch.updated_at,
    ])?;
    Ok(())
}

/// Every chat with a pull request of its own here, the ones that ended included, the latest first.
pub(crate) fn all(conn: &Connection) -> rusqlite::Result<Vec<Watched>> {
    conn.prepare_cached(&format!(
        "SELECT {}, w.chat_id, c.archived FROM chat_until_green w \
         JOIN chats c ON c.id = w.chat_id \
         WHERE c.deleted = 0 ORDER BY w.set_at DESC, w.chat_id",
        COLUMNS
            .split(',')
            .map(|column| format!("w.{}", column.trim()))
            .collect::<Vec<_>>()
            .join(", ")
    ))?
    .query_map([], |found| {
        Ok(Watched {
            chat_id: found.get(18)?,
            archived: found.get(19)?,
            watch: row(found)?,
        })
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::test_support::TestDb;

    fn watch() -> Watch {
        Watch {
            repository: "o/r".into(),
            number: 214,
            head_repository: "me/r".into(),
            branch: "feature".into(),
            local_branch: "mine".into(),
            base: "main".into(),
            head: "1111".into(),
            state: UntilGreenState::Working,
            tries: 2,
            failure: Some("a failure".into()),
            answered: vec!["a review".into()],
            handed: vec!["another".into(), "a third".into()],
            handed_at: 4,
            clean: true,
            finished: true,
            says: Some("It works on what failed.".into()),
            set_at: 5,
            updated_at: 6,
        }
    }

    #[test]
    fn a_chat_s_pull_request_is_kept_changed_and_forgotten() {
        let db = TestDb::new();
        let chat = db.chat("a chat");
        let conn = db.conn();
        assert_eq!(read(conn, &chat).unwrap(), None);
        save(conn, &chat, Some(&watch())).unwrap();
        assert_eq!(read(conn, &chat).unwrap(), Some(watch()));
        let done = Watch {
            state: UntilGreenState::Done,
            failure: None,
            says: None,
            finished: false,
            ..watch()
        };
        assert!(watch().runs() && !done.runs());
        save(conn, &chat, Some(&done)).unwrap();
        assert_eq!(read(conn, &chat).unwrap(), Some(done));
        save(conn, &chat, None).unwrap();
        assert_eq!(read(conn, &chat).unwrap(), None);
    }

    /// Nothing pushes by a word that only a newer copy of Ghost knows.
    #[test]
    fn a_state_this_copy_does_not_know_has_ended() {
        let db = TestDb::new();
        let chat = db.chat("a chat");
        save(db.conn(), &chat, Some(&watch())).unwrap();
        db.conn()
            .execute("UPDATE chat_until_green SET state = 'merging'", [])
            .unwrap();
        let read = read(db.conn(), &chat).unwrap().expect("the row");
        assert_eq!(read.state, UntilGreenState::Stopped);
        assert!(!read.runs());
    }

    #[test]
    fn all_of_them_come_with_what_became_of_their_chats() {
        let db = TestDb::new();
        let (kept, archived, gone) = (db.chat("kept"), db.chat("archived"), db.chat("gone"));
        let conn = db.conn();
        for (chat, set_at) in [(&kept, 1), (&archived, 3), (&gone, 2)] {
            let watch = Watch { set_at, ..watch() };
            save(conn, chat, Some(&watch)).unwrap();
        }
        conn.execute("UPDATE chats SET archived = 1 WHERE id = ?1", [&archived])
            .unwrap();
        conn.execute("UPDATE chats SET deleted = 1 WHERE id = ?1", [&gone])
            .unwrap();
        let found: Vec<(String, bool)> = all(conn)
            .unwrap()
            .into_iter()
            .map(|found| (found.chat_id, found.archived))
            .collect();
        assert_eq!(found, [(archived, true), (kept, false)]);
    }
}
