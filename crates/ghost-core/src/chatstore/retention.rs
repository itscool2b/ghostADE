//! Only this profile's serial writer changes chat history or releases file references.
use super::{files::Attachments, workspace_removal::available};
use crate::onboarding::{ARCHIVE_DAYS, DELETE_DAYS, GeneralPreferences};
use ghost_protocol::composer::ComposerInput;
use rusqlite::{Connection, OptionalExtension, params};

const DAY: i64 = 86_400_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Policy {
    archive: u16,
    delete: u16,
}
impl From<&GeneralPreferences> for Policy {
    fn from(value: &GeneralPreferences) -> Self {
        Self {
            archive: value.auto_archive_days,
            delete: value.auto_delete_days,
        }
    }
}
impl Policy {
    fn thresholds(self, now: i64) -> (Option<i64>, Option<i64>) {
        let cutoff = |days: u16, allowed: &[u16]| {
            (days != 0 && allowed.contains(&days))
                .then(|| now.saturating_sub(DAY * i64::from(days)))
        };
        (
            cutoff(self.archive, ARCHIVE_DAYS),
            cutoff(self.delete, DELETE_DAYS),
        )
    }
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum Action {
    Archive,
    Delete,
    Manual,
}

#[derive(Debug, Clone)]
pub(crate) struct Candidate {
    pub id: String,
    pub updated_at: i64,
    pub action: Action,
}

/// Scan by age without loading transcripts or starting chat actors. NULL disables a threshold.
pub(crate) fn due(conn: &Connection, now: i64, policy: Policy) -> rusqlite::Result<Vec<Candidate>> {
    let (archive, delete) = policy.thresholds(now);
    if archive.is_none() && delete.is_none() {
        return Ok(vec![]);
    }
    let mut query = conn.prepare(
        "SELECT id, updated_at, archived FROM chats WHERE deleted=0 AND pinned=0
         AND updated_at>0 AND ((archived=0 AND updated_at<=?1)
           OR (archived=1 AND auto_archived_at>0 AND auto_archived_at<=?2 AND updated_at<=?2))
         ORDER BY updated_at,id",
    )?;
    query
        .query_map(params![archive, delete], |row| {
            Ok(Candidate {
                id: row.get(0)?,
                updated_at: row.get(1)?,
                action: if row.get::<_, bool>(2)? {
                    Action::Delete
                } else {
                    Action::Archive
                },
            })
        })?
        .collect()
}

fn protected(conn: &Connection, chat: &str, deleting: bool) -> rusqlite::Result<bool> {
    let busy: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM turns WHERE chat_id=?1 AND status='running')
         OR EXISTS(SELECT 1 FROM queued_prompts WHERE chat_id=?1)
         OR EXISTS(SELECT 1 FROM steering_inputs WHERE chat_id=?1 AND state='pending')
         OR EXISTS(SELECT 1 FROM worktree_setup_attempts WHERE chat_id=?1 AND state IN ('running','awaiting'))
         OR EXISTS(SELECT 1 FROM coordinator_projects WHERE coordinator_chat_id=?1)
         OR EXISTS(SELECT 1 FROM coordinator_workers WHERE chat_id=?1)
         OR EXISTS(SELECT 1 FROM project_memory_proposals WHERE chat_id=?1 AND state='pending')
         OR EXISTS(SELECT 1 FROM chat_continuations WHERE chat_id=?1 AND deleted=0)
         OR EXISTS(SELECT 1 FROM chat_continuations WHERE source_chat_id=?1 AND (deleted=0 OR ?2))
         OR (?2 AND EXISTS(SELECT 1 FROM sync_turns WHERE chat_id=?1))",
        params![chat, deleting], |row| row.get(0),
    )?;
    if busy {
        return Ok(true);
    }
    let draft: Option<String> = conn
        .query_row(
            "SELECT input_json FROM composer_drafts WHERE chat_id=?1",
            [chat],
            |r| r.get(0),
        )
        .optional()?;
    // A malformed draft must be kept. Saving an empty composer is common.
    Ok(draft.is_some_and(|json| {
        !serde_json::from_str::<ComposerInput>(&json).is_ok_and(|input| {
            input.text.is_empty()
                && input.attachments.is_empty()
                && input.mentions.is_empty()
                && input.annotations.is_empty()
        })
    }))
}

/// Repeat all checks inside the immediate transaction. Discovery is never permission to delete.
pub(crate) fn apply(
    conn: &Connection,
    device: &str,
    now: i64,
    candidate: &Candidate,
    policy: Option<Policy>,
) -> rusqlite::Result<bool> {
    let chat = &candidate.id;
    let Some((archived, auto)) = conn
        .query_row(
            "SELECT archived, auto_archived_at FROM chats
         WHERE id=?1 AND updated_at=?2 AND pinned=0 AND deleted=0",
            params![chat, candidate.updated_at],
            |r| Ok((r.get::<_, bool>(0)?, r.get::<_, Option<i64>>(1)?)),
        )
        .optional()?
    else {
        return Ok(false);
    };
    let eligible = match (candidate.action, policy) {
        (Action::Manual, None) => archived,
        (Action::Archive, Some(policy)) => {
            !archived
                && candidate.updated_at > 0
                && policy
                    .thresholds(now)
                    .0
                    .is_some_and(|cutoff| candidate.updated_at <= cutoff)
        }
        (Action::Delete, Some(policy)) => {
            archived
                && candidate.updated_at > 0
                && policy.thresholds(now).1.is_some_and(|cutoff| {
                    candidate.updated_at <= cutoff && auto.is_some_and(|at| at > 0 && at <= cutoff)
                })
        }
        _ => false,
    };
    if !eligible || !available(conn, chat)? || protected(conn, chat, archived)? {
        return Ok(false);
    }
    if !archived {
        conn.execute("UPDATE chats SET archived=1, auto_archived_at=?2, updated_at=?2, device_id=?3 WHERE id=?1", params![chat,now,device])?;
        return Ok(true);
    }
    conn.execute(
        "INSERT OR IGNORE INTO pending_attachment_cleanup(sha256)
                  SELECT sha256 FROM composer_attachments WHERE chat_id=?1",
        [chat],
    )?;
    for table in [
        "message_fts",
        "composer_attachments",
        "composer_drafts",
        "project_memory_snapshots",
        "chat_roles",
        "steering_inputs",
        "worktree_setup_attempts",
        "chat_continuations",
        "events",
        "turns",
        "agent_sessions",
    ] {
        conn.execute(&format!("DELETE FROM {table} WHERE chat_id=?1"), [chat])?;
    }
    conn.execute(
        "DELETE FROM settings WHERE key IN (?1,?2)",
        params![
            super::chat_account_key(device, chat),
            super::terminal_session_key(device, chat)
        ],
    )?;
    // Preserve the identity tombstone. Project memory, agent-owned history and working folders
    // have their own lifetimes and are deliberately outside this operation.
    conn.execute(
        "UPDATE chats SET deleted=1,title=NULL,title_source=NULL,active_agent=NULL,
        worktree_branch=NULL,auto_archived_at=NULL,updated_at=?2,device_id=?3 WHERE id=?1",
        params![chat, now, device],
    )?;
    Ok(true)
}

/// Run only after commit, on the writer that also imports files. An interrupted unlink can be
/// retried later. Other chats, synchronized files and tool output may share a content address.
pub(crate) fn collect(conn: &Connection, files: &Attachments) -> rusqlite::Result<()> {
    let hashes = conn
        .prepare("SELECT sha256 FROM pending_attachment_cleanup ORDER BY rowid LIMIT 32")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    for hash in hashes {
        let shared: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM composer_attachments WHERE sha256=?1)
             OR EXISTS(SELECT 1 FROM sync_turn_files WHERE hash=?1)
             OR CASE (SELECT tool_blob FROM attachments WHERE sha256=?1)
                WHEN 1 THEN 1 WHEN 0 THEN 0
                ELSE EXISTS(SELECT 1 FROM events WHERE instr(payload, ?1)>0) END",
            [&hash],
            |row| row.get(0),
        )?;
        if !shared {
            if !files.remove(&hash) {
                conn.execute("UPDATE pending_attachment_cleanup SET rowid=(SELECT MAX(rowid)+1 FROM pending_attachment_cleanup) WHERE sha256=?1", [&hash])?;
                continue;
            }
            conn.execute("DELETE FROM attachments WHERE sha256=?1", [&hash])?;
        }
        conn.execute(
            "DELETE FROM pending_attachment_cleanup WHERE sha256=?1",
            [&hash],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
