//! Group creation and closing are serialized with the rest of chat organization.
use ghost_protocol::Millis;
use rusqlite::{Connection, params};

#[derive(Clone, Debug)]
pub(crate) enum Change {
    Create(Vec<String>),
    Close,
    Forget,
    Restore,
}

pub(crate) fn change(
    conn: &Connection,
    group: &str,
    op: Change,
    now: Millis,
) -> rusqlite::Result<()> {
    let count = match op {
        Change::Create(ids) => {
            if !(2..=3).contains(&ids.len()) {
                return Err(rusqlite::Error::InvalidQuery);
            }
            let mut count = 0;
            for id in ids {
                count += conn.execute(
                    "INSERT INTO chat_groups(chat_id,group_id,created_at)
                     SELECT id,?2,?3 FROM chats c WHERE c.id=?1 AND c.deleted=0 AND c.archived=0
                     AND NOT EXISTS(SELECT 1 FROM side_chats WHERE chat_id=c.id)",
                    params![id, group, now],
                )?;
            }
            count
        }
        Change::Close => conn.execute(
            "UPDATE chat_groups SET closed=1 WHERE group_id=?1 AND closed=0",
            [group],
        )?,
        Change::Restore => conn.execute(
            "UPDATE chat_groups SET closed=0 WHERE group_id=?1 AND closed=1",
            [group],
        )?,
        Change::Forget => conn.execute(
            "DELETE FROM chat_groups WHERE group_id=?1 AND closed=0",
            [group],
        )?,
    };
    if !(2..=3).contains(&count) {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    Ok(())
}

impl super::ChatStore {
    pub(crate) async fn group_members(
        &self,
        group: String,
        closed: bool,
    ) -> Result<Vec<String>, super::StoreError> {
        self.beside("Couldn't read this group",move|conn|{
            conn.prepare_cached("SELECT g.chat_id FROM chat_groups g JOIN chats c ON c.id=g.chat_id JOIN projects p ON p.id=c.project_id
               WHERE g.group_id=?1 AND g.closed=?2 AND c.deleted=0 AND p.deleted=0 AND (?2=1 OR c.archived=0) ORDER BY g.rowid LIMIT 4")?
             .query_map(params![group,closed],|row|row.get(0))?.collect()
        }).await
    }
}
