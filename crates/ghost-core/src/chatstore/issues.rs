//! The issue or the pull request a chat was started from (`chat_issues`): the first it was given,
//! for as long as the chat is there. [`super::marks`] reads it.

use ghost_protocol::Millis;
use ghost_protocol::workspace::IssueRef;
use rusqlite::{Connection, params};

pub(crate) struct Command {
    pub(crate) chat_id: String,
    pub(crate) issue: IssueRef,
}

impl Command {
    pub(crate) fn bytes(&self) -> usize {
        let IssueRef {
            source,
            key,
            title,
            url,
            pull: _,
        } = &self.issue;
        512 + self.chat_id.len() + source.len() + key.len() + title.len() + url.len()
    }
}

/// Whether the chat had none and has this one now. A later one changes nothing: a chat stays about
/// what it began with.
pub(crate) fn execute(conn: &Connection, command: Command, now: Millis) -> rusqlite::Result<bool> {
    let Command { chat_id, issue } = command;
    let added = conn
        .prepare_cached(
            "INSERT INTO chat_issues (chat_id, source, key, title, url, pull, created_at) \
             SELECT id, ?2, ?3, ?4, ?5, ?6, ?7 FROM chats WHERE id = ?1 AND deleted = 0 \
             ON CONFLICT (chat_id) DO NOTHING",
        )?
        .execute(params![
            chat_id,
            issue.source,
            issue.key,
            issue.title,
            issue.url,
            issue.pull,
            now
        ])?;
    Ok(added > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::marks;
    use crate::chatstore::test_support::TestDb;

    fn issue(key: &str, pull: bool) -> IssueRef {
        IssueRef {
            source: "github".into(),
            key: key.into(),
            title: "'); DROP TABLE chats; --".into(),
            url: "https://github.com/acme/app/issues/12".into(),
            pull,
        }
    }

    fn mark(conn: &Connection, chat: &str, issue: IssueRef) -> bool {
        execute(
            conn,
            Command {
                chat_id: chat.into(),
                issue,
            },
            5,
        )
        .expect("mark")
    }

    #[test]
    fn a_chat_keeps_the_first_issue_it_was_given() {
        let db = TestDb::new();
        let (one, two) = (db.chat("one"), db.chat("two"));
        assert!(mark(db.conn(), &one, issue("acme/app#12", false)));
        assert!(!mark(db.conn(), &one, issue("acme/app#13", true)));
        // Several chats may be about one issue.
        assert!(mark(db.conn(), &two, issue("acme/app#12", false)));
        for chat in [&one, &two] {
            assert_eq!(
                marks::read(db.conn(), chat).expect("marks").issue,
                Some(issue("acme/app#12", false)),
                "its words are kept as they are and do nothing"
            );
        }
    }

    #[test]
    fn a_chat_that_is_gone_is_about_nothing() {
        let db = TestDb::new();
        let chat = db.chat("one");
        db.conn()
            .execute("UPDATE chats SET deleted = 1 WHERE id = ?1", [&chat])
            .expect("delete");
        assert!(!mark(db.conn(), &chat, issue("acme/app#12", false)));
        assert!(!mark(
            db.conn(),
            "no such chat",
            issue("acme/app#12", false)
        ));
        let left: u32 = db
            .conn()
            .query_row("SELECT count(*) FROM chat_issues", [], |row| row.get(0))
            .expect("count");
        assert_eq!(left, 0);
    }
}
