//! Chats that were started without a folder. Each one has a folder of its own, which Ghost made for
//! it, and a project of its own that is marked `loose` and listed nowhere. The mark goes when the
//! person makes it a project, and the project goes when its last chat has left it: moved into a
//! project, or deleted. Files on disk are never touched here.

use std::path::PathBuf;

use ghost_protocol::Millis;
use rusqlite::{Connection, OptionalExtension, params};

use super::conversation::PendingContinuation;
use super::memory::invalid;
use super::organization::{add_folder, update_identity};
use crate::gitworkspaces::FolderIdentity;

const IN_A_PROJECT: &str = "This chat is in a project already.";
pub(crate) const PROJECT_GONE: &str = "That project is no longer here. Choose another one.";
const FOLDER_GONE: &str = "Choose a folder of the project that is on this computer.";
const ITS_OWN: &str =
    "This folder belongs to one chat. Make that chat a project, then others can start in it.";
const WENT_ON: &str = "The chat went on while it was being moved. Try again.";

/// Stands where the name of a project would. The hidden project is called this too, so a list that
/// ever forgot to leave it out would still say something true.
pub(crate) const NAME: &str = "No folder";

#[derive(Debug, Clone)]
pub(crate) enum Command {
    /// A chat, the folder made for it, and the hidden project that holds the two.
    Create {
        id: String,
        project_id: String,
        folder: PathBuf,
        agent_id: String,
    },
    /// The chat's hidden project becomes one like any other, with everything in it.
    MakeProject {
        chat_id: String,
        name: String,
        identity: Option<FolderIdentity>,
    },
    /// The chat goes on in a folder of a project.
    Move {
        chat_id: String,
        project_id: String,
        folder_id: String,
        /// The chat as it was read: one that changed since is not moved.
        as_read: AsRead,
        /// What its agent is told, and how it goes on there. `None`: nothing was said in it yet.
        carried: Option<PendingContinuation>,
    },
}

/// What the move was worked out from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AsRead {
    pub(crate) updated_at: Millis,
    pub(crate) last_turn: u32,
}

impl Command {
    pub(crate) fn bytes(&self) -> usize {
        match self {
            Self::Create {
                id,
                project_id,
                folder,
                agent_id,
            } => id.len() + project_id.len() + folder.as_os_str().len() + agent_id.len(),
            Self::MakeProject {
                chat_id,
                name,
                identity,
            } => chat_id.len() + name.len() + identity.as_ref().map_or(0, FolderIdentity::bytes),
            Self::Move {
                chat_id,
                project_id,
                folder_id,
                carried,
                ..
            } => {
                chat_id.len()
                    + project_id.len()
                    + folder_id.len()
                    + carried.as_ref().map_or(0, |carried| carried.handoff.len())
            }
        }
    }

    /// The chat goes to another folder, so its agent must not run meanwhile.
    pub(crate) fn moves(&self) -> bool {
        matches!(self, Self::Move { .. })
    }
}

/// Runs the command in the caller's transaction and answers the chat it is about.
pub(crate) fn execute(
    conn: &Connection,
    device: &str,
    now: Millis,
    command: Command,
) -> rusqlite::Result<String> {
    match command {
        Command::Create {
            id,
            project_id,
            folder,
            agent_id,
        } => {
            conn.execute(
                "INSERT INTO projects (id,name,created_at,updated_at,device_id,loose) VALUES (?1,?2,?3,?3,?4,1)",
                params![project_id, NAME, now, device],
            )?;
            let folder_id = add_folder(conn, device, now, &project_id, &folder)?;
            conn.execute(
                "INSERT INTO chats (id,project_id,folder_id,active_agent,created_at,updated_at,device_id,agent_host) VALUES (?1,?2,?3,?4,?5,?5,?6,'{\"type\":\"native\"}')",
                params![id, project_id, folder_id, agent_id, now, device],
            )?;
            Ok(id)
        }
        Command::MakeProject {
            chat_id,
            name,
            identity,
        } => {
            let project_id = loose_project(conn, &chat_id)?.ok_or_else(|| invalid(IN_A_PROJECT))?;
            // Its next chats start with the agent this one has, as a project made from a folder in
            // New chat does. It is made now: the newest project stands first.
            conn.execute(
                "UPDATE projects SET loose=0,name=?2,default_agent=(SELECT active_agent FROM chats WHERE id=?3),created_at=?4,updated_at=?4,device_id=?5 WHERE id=?1",
                params![project_id, name, chat_id, now, device],
            )?;
            if let Some(folder_id) = conn.query_row(
                "SELECT folder_id FROM chats WHERE id=?1",
                [&chat_id],
                |row| row.get::<_, Option<String>>(0),
            )? {
                update_identity(conn, device, now, &folder_id, identity.as_ref())?;
            }
            Ok(chat_id)
        }
        Command::Move {
            chat_id,
            project_id,
            folder_id,
            as_read,
            carried,
        } => {
            let left = loose_project(conn, &chat_id)?.ok_or_else(|| invalid(IN_A_PROJECT))?;
            if !listed(conn, &project_id)? {
                return Err(invalid(PROJECT_GONE));
            }
            let path: String = conn
                .query_row(
                    "SELECT fl.path FROM project_folders pf JOIN folder_locations fl ON fl.folder_id=pf.id AND fl.device_id=?3 WHERE pf.id=?1 AND pf.project_id=?2 AND pf.deleted=0",
                    params![folder_id, project_id, device],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or_else(|| invalid(FOLDER_GONE))?;
            let found = AsRead {
                updated_at: conn.query_row(
                    "SELECT updated_at FROM chats WHERE id=?1",
                    [&chat_id],
                    |row| row.get(0),
                )?,
                last_turn: conn.query_row(
                    "SELECT COALESCE(MAX(seq),0) FROM turns WHERE chat_id=?1",
                    [&chat_id],
                    |row| row.get(0),
                )?,
            };
            if found != as_read {
                return Err(invalid(WENT_ON));
            }
            conn.execute(
                "UPDATE chats SET project_id=?2,folder_id=?3,updated_at=?4,device_id=?5 WHERE id=?1",
                params![chat_id, project_id, folder_id, now, device],
            )?;
            if let Some(carried) = carried {
                if carried.force_fresh {
                    // A terminal's own session belongs to the folder it was begun in.
                    conn.execute(
                        "DELETE FROM settings WHERE key=?1",
                        [super::terminal_session_key(device, &chat_id)],
                    )?;
                } else if let Some(session) = super::rows::latest_agent_session(conn, &chat_id)? {
                    // The same session goes on from the new folder.
                    conn.execute(
                        "UPDATE agent_sessions SET cwd=?2,updated_at=?3 WHERE id=?1",
                        params![session.id, path, now],
                    )?;
                }
                super::conversation::put_pending(conn, device, now, &chat_id, &carried)?;
            }
            close_when_empty(conn, device, now, &left)?;
            Ok(chat_id)
        }
    }
}

/// A project a person sees: here, not removed, and not the hidden one of a chat without a folder.
pub(crate) fn listed(conn: &Connection, project_id: &str) -> rusqlite::Result<bool> {
    conn.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND deleted=0 AND loose=0)",
    )?
    .query_row([project_id], |row| row.get(0))
}

/// The hidden project the chat is in; `None` for a chat in a project like any other.
pub(crate) fn loose_project(conn: &Connection, chat_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT p.id FROM chats c JOIN projects p ON p.id=c.project_id WHERE c.id=?1 AND c.deleted=0 AND p.deleted=0 AND p.loose=1",
        [chat_id],
        |row| row.get(0),
    )
    .optional()
}

/// The folder of a chat without one is that chat's own: no other chat starts in it.
pub(crate) fn refuse_its_folder(conn: &Connection, folder_id: &str) -> rusqlite::Result<()> {
    let its_own: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM project_folders f JOIN projects p ON p.id=f.project_id WHERE f.id=?1 AND p.loose=1)",
        [folder_id],
        |row| row.get(0),
    )?;
    if its_own {
        return Err(invalid(ITS_OWN));
    }
    Ok(())
}

/// Lets a hidden project go when no chat is left in it. An ordinary project stays when it is empty.
pub(crate) fn close_when_empty(
    conn: &Connection,
    device: &str,
    now: Millis,
    project_id: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE projects SET deleted=1,updated_at=?2,device_id=?3 WHERE id=?1 AND loose=1 AND deleted=0 AND NOT EXISTS(SELECT 1 FROM chats WHERE project_id=?1 AND deleted=0)",
        params![project_id, now, device],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;
