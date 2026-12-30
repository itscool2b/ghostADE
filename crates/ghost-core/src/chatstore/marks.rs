//! What a chat is beyond its row ([`ChatMarks`]). Each part of Ghost writes its own table; this is
//! the one place that reads them together, for every list and for the chat's own actor.

use ghost_protocol::workspace::{ChatMarks, IssueRef, Snooze};
use rusqlite::{Connection, OptionalExtension};

use super::import::untouched;

/// One row through primary keys, so a list may ask for each of its chats.
pub(crate) fn read(conn: &Connection, chat_id: &str) -> rusqlite::Result<ChatMarks> {
    let mut statement = conn.prepare_cached(concat!(
        "SELECT p.loose, s.about_chat_id, z.set_at, z.until, g.group_id, i.source, i.key, i.title, i.url, i.pull, ",
        untouched!(),
        " FROM chats c JOIN projects p ON p.id = c.project_id \
         LEFT JOIN side_chats s ON s.chat_id = c.id \
         LEFT JOIN chat_snoozes z ON z.chat_id = c.id \
         LEFT JOIN chat_groups g ON g.chat_id = c.id AND g.closed = 0 \
         LEFT JOIN chat_issues i ON i.chat_id = c.id \
         WHERE c.id = ?1",
    ))?;
    let marks = statement
        .query_row([chat_id], |row| {
            let set_at: Option<i64> = row.get(2)?;
            let until: Option<i64> = row.get(3)?;
            let source: Option<String> = row.get(5)?;
            Ok(ChatMarks {
                loose: row.get(0)?,
                about: row.get(1)?,
                snoozed: set_at.map(|set_at| Snooze { set_at, until }),
                group: row.get(4)?,
                issue: match source {
                    Some(source) => Some(IssueRef {
                        source,
                        key: row.get(6)?,
                        title: row.get(7)?,
                        url: row.get(8)?,
                        pull: row.get(9)?,
                    }),
                    None => None,
                },
                brought_in: row.get(10)?,
            })
        })
        .optional()?;
    Ok(marks.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::test_support::TestDb;

    #[test]
    fn an_ordinary_chat_has_no_marks_and_each_part_s_table_sets_its_own() {
        let db = TestDb::new();
        let chat = db.chat("a chat");
        let other = db.chat("the chat it is about");
        let conn = db.conn();
        assert!(read(conn, &chat).unwrap().none());
        assert!(read(conn, "no such chat").unwrap().none());

        conn.execute(
            "UPDATE projects SET loose = 1 WHERE id = (SELECT project_id FROM chats WHERE id = ?1)",
            [&chat],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO side_chats (chat_id, about_chat_id, created_at) VALUES (?1, ?2, 1)",
            [&chat, &other],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chat_snoozes (chat_id, set_at, until) VALUES (?1, 5, NULL)",
            [&chat],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chat_groups (chat_id, group_id, created_at) VALUES (?1, 'g', 1)",
            [&chat],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chat_issues (chat_id, source, key, title, url, created_at) \
             VALUES (?1, 'github', 'o/r#1', 'A title', 'https://example.com', 1)",
            [&chat],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chat_imports (agent, session, chat_id, visit, brought_at, turns, agent_session_id) \
             VALUES ('mock', 's', ?1, 'v', 5, 0, 'a')",
            [&chat],
        )
        .unwrap();
        assert_eq!(
            read(conn, &chat).unwrap(),
            ChatMarks {
                loose: true,
                about: Some(other),
                snoozed: Some(Snooze {
                    set_at: 5,
                    until: None
                }),
                group: Some("g".into()),
                issue: Some(IssueRef {
                    source: "github".into(),
                    key: "o/r#1".into(),
                    title: "A title".into(),
                    url: "https://example.com".into(),
                    pull: false,
                }),
                brought_in: true,
            }
        );
        // Until somebody goes on with it.
        db.turn(&chat, "said in Ghost", 1, 0);
        assert!(!read(conn, &chat).unwrap().brought_in);
    }
}
