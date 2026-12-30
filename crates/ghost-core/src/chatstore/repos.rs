//! A chat that has never chosen its folders uses the legacy project-wide scope.
use rusqlite::{Connection, params};

pub(super) fn save(
    conn: &Connection,
    device: &str,
    id: &str,
    folders: &[String],
) -> rusqlite::Result<()> {
    if !(1..=33).contains(&folders.len()) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    conn.execute("DELETE FROM chat_repos WHERE chat_id=?1", [id])?;
    for (position, folder) in folders.iter().enumerate() {
        let count = conn.execute(
            "INSERT INTO chat_repos(chat_id,folder_id,position)
             SELECT c.id,f.id,?3 FROM chats c JOIN projects p ON p.id=c.project_id
             JOIN project_folders f ON f.project_id=p.id JOIN folder_locations l ON l.folder_id=f.id
             WHERE c.id=?1 AND f.id=?2 AND l.device_id=?4 AND (?3<>0 OR c.folder_id=f.id)
             AND c.deleted=0 AND c.archived=0 AND f.deleted=0 AND p.deleted=0",
            params![id, folder, position as i64, device],
        )?;
        if count != 1 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
    }
    Ok(())
}
impl super::ChatStore {
    pub(crate) async fn repos_of(&self, id: String) -> Result<Vec<String>, super::StoreError> {
        self.beside("Couldn't read this chat's folders", move |conn| {
            conn.prepare_cached(
                "SELECT folder_id FROM chat_repos WHERE chat_id=?1 ORDER BY position LIMIT 33",
            )?
            .query_map([id], |row| row.get(0))?
            .collect()
        })
        .await
    }
}
