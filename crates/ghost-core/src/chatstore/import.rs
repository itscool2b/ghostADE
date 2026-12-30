//! Chats brought in from the agents' own records (docs/chat-import.md). Each is written whole, in a
//! transaction of its own, as if it had been said in Ghost at its own time; the passes that merge
//! turns and fill the search index take it from there. Whatever can be worked out before is
//! ([`Chat::new`]), so the writer is left with rows.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use ghost_protocol::chat_import::ChatImportVisit;
use ghost_protocol::{
    GhostEvent, Millis, NoticeLevel, PromptOrigin, PromptPart, PromptState, StopReason,
};
use rusqlite::{Connection, OptionalExtension, params};
use tokio::sync::oneshot;

use super::retention::{Action, Candidate};
pub(crate) use super::rows::folder_name;
use super::writer::Request;
use super::{
    AgentSessionRow, ChatStore, EventRow, StoreError, TitleSource, TurnEnd, TurnRow, TurnStatus,
    line_edits, organization, rows, stored_path,
};
use crate::conversation::ContextTurn;
use crate::ids::new_id;

/// Whether nobody went on with the chat `c` since it was brought in, as SQL.
macro_rules! untouched {
    () => {
        "EXISTS(SELECT 1 FROM chat_imports b WHERE b.chat_id=c.id \
         AND b.turns>=(SELECT COALESCE(MAX(seq),0) FROM turns WHERE chat_id=c.id))"
    };
}
pub(super) use untouched;

/// The chats of a visit that can be taken back, as SQL over `chat_imports i JOIN chats c`: nobody
/// went on with them, pinned them or removed the project they are in.
macro_rules! removable {
    () => {
        concat!(
            "c.deleted=0 AND c.pinned=0 AND ",
            untouched!(),
            " AND EXISTS(SELECT 1 FROM projects WHERE id=c.project_id AND deleted=0) \
             AND NOT EXISTS(SELECT 1 FROM project_folders WHERE id=c.folder_id AND deleted=1)"
        )
    };
}

/// The most of a text one row holds, as for the merged rows of a live turn.
const PIECE_BYTES: usize = 1024 * 1024;

/// Where a chat stands: the folder its agent worked in, and the one whose project takes it. They
/// differ for a worktree, which belongs to its repository's project.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Place {
    pub folder: PathBuf,
    pub project: PathBuf,
}

/// What the person asked, and what the agent answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Said {
    pub prompt: String,
    pub answer: String,
    pub started_at: Millis,
    pub ended_at: Millis,
    /// The lines each edit changed, and when.
    pub edits: Vec<(Millis, u64)>,
}

/// One session of an agent, read and ready to become a chat.
#[derive(Debug, Clone)]
pub(crate) struct Brought {
    /// By agent id.
    pub agent: String,
    /// The agent's own name for the session.
    pub session: String,
    pub place: Place,
    pub title: Option<(String, TitleSource)>,
    /// Never empty: a session without a word from a person is no chat.
    pub turns: Vec<Said>,
    /// Said under the last turn.
    pub notice: String,
    /// Shared by the chats of one press, with the moment of it.
    pub visit: String,
    pub at: Millis,
}

/// A [`Brought`] as the rows it becomes.
#[derive(Debug)]
pub(crate) struct Chat {
    id: String,
    session: AgentSessionRow,
    place: Place,
    title: Option<(String, TitleSource)>,
    turns: Vec<Turn>,
    notice: EventRow,
    visit: String,
    at: Millis,
}

#[derive(Debug)]
struct Turn {
    row: TurnRow,
    events: Vec<EventRow>,
    end: TurnEnd,
    edits: Vec<(Millis, u64)>,
}

impl Chat {
    pub(crate) fn new(brought: Brought) -> Chat {
        let id = new_id();
        let first_at = brought.turns.first().map_or(brought.at, |t| t.started_at);
        let last_at = brought.turns.last().map_or(brought.at, |t| t.ended_at);
        let session = AgentSessionRow {
            capabilities: None,
            host: Default::default(),
            id: new_id(),
            chat_id: id.clone(),
            agent_id: brought.agent,
            native_session_id: Some(brought.session),
            model: None,
            effort: None,
            autonomy: Default::default(),
            config_json: None,
            controls_json: None,
            cwd: brought.place.folder.clone(),
            created_at: first_at,
            updated_at: last_at,
        };
        let mut seq = 0;
        let turns = (1..)
            .zip(brought.turns)
            .map(|(ordinal, said)| turn(&id, &session.id, ordinal, said, &mut seq))
            .collect();
        let notice = GhostEvent::Notice {
            level: NoticeLevel::Info,
            message: brought.notice,
        };
        Chat {
            notice: row(&mut seq, None, brought.at, &notice),
            id,
            session,
            place: brought.place,
            title: brought.title,
            turns,
            visit: brought.visit,
            at: brought.at,
        }
    }

    fn bytes(&self) -> usize {
        self.turns.iter().fold(4096, |sum, turn| {
            // The prompt stands in the turn's row and in its message.
            let rows: usize = turn.events.iter().map(|row| row.payload.len() + 256).sum();
            sum.saturating_add(rows.saturating_mul(2))
        })
    }
}

/// The same rows a live turn makes: started, the person's message, the agent's answer, ended.
fn turn(chat: &str, session: &str, ordinal: u32, said: Said, seq: &mut u32) -> Turn {
    let id = new_id();
    let prompt_id = new_id();
    let first_event_seq = *seq;
    let mut events = Vec::new();
    let mut push = |at: Millis, event: GhostEvent| {
        events.push(row(seq, Some(&id), at, &event));
    };
    let lifecycle = |state| GhostEvent::PromptLifecycle {
        sender: None,
        place: None,
        prompt_id: prompt_id.clone(),
        state,
        preview: None,
        held: None,
        origin: None,
    };
    push(
        said.started_at,
        GhostEvent::TurnStarted {
            sender: None,
            turn_id: id.clone(),
            prompt_id: Some(prompt_id.clone()),
            origin: Some(PromptOrigin::Person),
        },
    );
    for text in pieces(&said.prompt) {
        push(
            said.started_at,
            GhostEvent::UserMessageDelta {
                message_id: format!("{id}.u"),
                text: text.into(),
            },
        );
    }
    push(said.started_at, lifecycle(PromptState::Started));
    if !said.answer.is_empty() {
        let message_id = format!("{id}.a");
        for text in pieces(&said.answer) {
            push(
                said.ended_at,
                GhostEvent::MessageDelta {
                    message_id: message_id.clone(),
                    text: text.into(),
                },
            );
        }
        push(said.ended_at, GhostEvent::MessageCompleted { message_id });
    }
    push(
        said.ended_at,
        GhostEvent::TurnEnded {
            speed: None,
            turn_id: id.clone(),
            stop_reason: StopReason::EndTurn,
            usage: None,
            duration_ms: u64::try_from(said.ended_at.saturating_sub(said.started_at))
                .ok()
                .filter(|ms| *ms > 0),
            recovered: false,
        },
    );
    push(said.ended_at, lifecycle(PromptState::Completed));
    Turn {
        row: TurnRow {
            continuation_prefix: None,
            checkpoint_ref: None,
            parts: vec![PromptPart::Text { text: said.prompt }],
            id: id.clone(),
            chat_id: chat.to_owned(),
            agent_session_id: Some(session.to_owned()),
            ordinal,
            prompt_id,
            first_event_seq,
            started_at: said.started_at,
        },
        end: TurnEnd {
            turn_id: id,
            status: TurnStatus::Completed,
            stop_reason: StopReason::EndTurn,
            ended_at: said.ended_at,
            last_event_seq: seq.saturating_sub(1),
        },
        events,
        edits: said.edits,
    }
}

fn row(seq: &mut u32, turn_id: Option<&str>, at: Millis, event: &GhostEvent) -> EventRow {
    let row = EventRow {
        seq: *seq,
        turn_id: turn_id.map(str::to_owned),
        kind: event.kind(),
        payload: serde_json::to_string(event).unwrap_or_default(),
        created_at: at,
    };
    *seq = seq.saturating_add(1);
    row
}

fn pieces(mut text: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    while !text.is_empty() {
        let (piece, rest) = text.split_at(text.floor_char_boundary(PIECE_BYTES));
        pieces.push(piece);
        text = rest;
    }
    pieces
}

pub(crate) enum Command {
    Bring(Box<Chat>),
    /// Takes away the projects that only the visit of this moment had a use for.
    Tidy(Millis),
}

impl Command {
    pub(super) fn bytes(&self) -> usize {
        match self {
            Self::Bring(chat) => chat.bytes(),
            Self::Tidy(_) => 256,
        }
    }
}

/// Carries out a command; whether there was anything to do.
pub(crate) fn execute(
    conn: &Connection,
    device: &str,
    now: Millis,
    command: &Command,
) -> rusqlite::Result<bool> {
    match command {
        Command::Bring(chat) => bring(conn, device, chat),
        Command::Tidy(at) => tidy(conn, device, now, *at),
    }
}

/// False when the session is a chat already.
fn bring(conn: &Connection, device: &str, chat: &Chat) -> rusqlite::Result<bool> {
    let (agent, session) = (&chat.session.agent_id, &chat.session.native_session_id);
    let here: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_imports WHERE agent=?1 AND session=?2)",
        params![agent, session],
        |row| row.get(0),
    )?;
    if here {
        return Ok(false);
    }
    let (project, folder) = place(conn, device, chat.at, &chat.place)?;
    conn.prepare_cached(
        "INSERT INTO chats (id,project_id,folder_id,active_agent,created_at,updated_at,device_id,agent_host) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,'{\"type\":\"native\"}')",
    )?
    .execute(params![
        chat.id,
        project,
        folder,
        agent,
        chat.session.created_at,
        chat.session.updated_at,
        device
    ])?;
    if let Some((title, source)) = &chat.title {
        rows::set_title(conn, &chat.id, title, *source)?;
    }
    rows::insert_agent_session(conn, device, &chat.session)?;
    for turn in &chat.turns {
        rows::begin_turn(conn, device, &turn.row, &turn.events)?;
        rows::end_turn(conn, &turn.end)?;
        line_edits::record(conn, &turn.row.id, &turn.edits, chat.at)?;
    }
    rows::append_events(conn, device, &chat.id, std::slice::from_ref(&chat.notice))?;
    conn.prepare_cached(
        "INSERT INTO chat_imports (agent,session,chat_id,visit,brought_at,turns,agent_session_id) \
         VALUES (?1,?2,?3,?4,?5,?6,?7)",
    )?
    .execute(params![
        agent,
        session,
        chat.id,
        chat.visit,
        chat.at,
        i64::try_from(chat.turns.len()).unwrap_or(i64::MAX),
        chat.session.id
    ])?;
    Ok(true)
}

/// The project and the folder a chat goes to: a project that has the folder, else the one that has
/// the repository, else a new one named after it.
fn place(
    conn: &Connection,
    device: &str,
    at: Millis,
    place: &Place,
) -> rusqlite::Result<(String, String)> {
    if let Some(found) = standing(conn, device, &place.folder)? {
        return Ok(found);
    }
    let project = match standing(conn, device, &place.project)? {
        Some((project, _)) => project,
        None => {
            let project = new_id();
            conn.execute(
                "INSERT INTO projects (id,name,created_at,updated_at,device_id) VALUES (?1,?2,?3,?3,?4)",
                params![project, rows::folder_name(&place.project), at, device],
            )?;
            organization::add_folder(conn, device, at, &project, &place.project)?;
            project
        }
    };
    let folder = organization::add_folder(conn, device, at, &project, &place.folder)?;
    Ok((project, folder))
}

/// The oldest project here that has this folder, with the folder's id there. Never one Ghost made
/// for a single chat without a folder.
fn standing(
    conn: &Connection,
    device: &str,
    folder: &Path,
) -> rusqlite::Result<Option<(String, String)>> {
    // On Windows a path names the same folder whatever the case of its letters.
    let case = if cfg!(windows) { "COLLATE NOCASE" } else { "" };
    conn.prepare_cached(&format!(
        "SELECT p.id, pf.id FROM folder_locations fl JOIN project_folders pf ON pf.id=fl.folder_id \
         JOIN projects p ON p.id=pf.project_id \
         WHERE fl.device_id=?1 AND fl.path=?2 {case} AND pf.deleted=0 AND p.deleted=0 AND p.loose=0 \
         ORDER BY pf.created_at, p.created_at, pf.id LIMIT 1"
    ))?
    .query_row(params![device, stored_path(folder)], |row| {
        Ok((row.get(0)?, row.get(1)?))
    })
    .optional()
}

/// Takes away the projects a visit made and nothing stands in any more. Without a name, so they are
/// not among the removed projects a person can bring back.
fn tidy(conn: &Connection, device: &str, now: Millis, at: Millis) -> rusqlite::Result<bool> {
    let made: Vec<String> = conn
        .prepare(
            "SELECT id FROM projects WHERE deleted=0 AND created_at=?1 AND updated_at=?1 \
             AND NOT EXISTS(SELECT 1 FROM chats WHERE project_id=projects.id AND deleted=0)",
        )?
        .query_map([at], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut changed = false;
    for project in made {
        if !furnished(conn, &project)? {
            conn.execute(
                "UPDATE projects SET deleted=1,name='',updated_at=?2,device_id=?3 WHERE id=?1",
                params![project, now, device],
            )?;
            changed = true;
        }
    }
    Ok(changed)
}

/// Whether a project holds anything but chats: what it remembers, its variables, how its worktrees
/// are set up. Every table that names a project or a folder is asked, so one added later is too.
fn furnished(conn: &Connection, project: &str) -> rusqlite::Result<bool> {
    let tables: Vec<(String, String)> = conn
        .prepare(
            "SELECT m.name, c.name FROM sqlite_schema m, pragma_table_info(m.name) c \
             WHERE m.type='table' AND c.name IN ('project_id','folder_id') \
             AND m.name NOT IN ('chats','project_folders','folder_locations')",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (table, column) in tables {
        let of_project = if column == "project_id" {
            "=?1"
        } else {
            " IN (SELECT id FROM project_folders WHERE project_id=?1)"
        };
        let sql = format!("SELECT EXISTS(SELECT 1 FROM \"{table}\" WHERE {column}{of_project})");
        if conn.query_row(&sql, [project], |row| row.get(0))? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// When a chat was brought in.
pub(super) fn brought_at(conn: &Connection, chat: &str) -> rusqlite::Result<Option<Millis>> {
    conn.prepare_cached("SELECT brought_at FROM chat_imports WHERE chat_id=?1")?
        .query_row([chat], |row| row.get(0))
        .optional()
}

pub(super) fn is_untouched(conn: &Connection, chat: &str) -> rusqlite::Result<bool> {
    conn.prepare_cached(concat!(
        "SELECT ",
        untouched!(),
        " FROM chats c WHERE c.id=?1"
    ))?
    .query_row([chat], |row| row.get(0))
}

/// The agent's session a chat was brought in from, while its agent still has to go on with it: since
/// then nothing was said, or only in the terminal of an agent that keeps that apart from Chat.
/// `latest` is the chat's newest session.
pub(super) fn to_go_on(
    conn: &Connection,
    chat: &str,
    latest: Option<&AgentSessionRow>,
) -> rusqlite::Result<Option<String>> {
    let brought: Option<(String, String)> = conn
        .prepare_cached("SELECT session, agent_session_id FROM chat_imports WHERE chat_id=?1")?
        .query_row([chat], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    Ok(match brought {
        Some((session, row))
            if latest.is_some_and(|latest| latest.id == row) || is_untouched(conn, chat)? =>
        {
            Some(session)
        }
        _ => None,
    })
}

/// The chat goes. What the person deletes is not offered again, though its agent still has it; what
/// is taken back is.
pub(super) fn forget(
    conn: &Connection,
    device: &str,
    chat: &str,
    action: Action,
) -> rusqlite::Result<()> {
    if action == Action::TakeBack {
        conn.execute(
            "UPDATE agent_sessions SET native_session_id=NULL WHERE chat_id=?1",
            [chat],
        )?;
    } else {
        conn.execute(
            "INSERT OR IGNORE INTO deleted_sessions (session) \
             SELECT native_session_id FROM agent_sessions WHERE chat_id=?1 AND native_session_id IS NOT NULL \
             UNION SELECT session FROM chat_imports WHERE chat_id=?1 \
             UNION SELECT json_extract(value,'$.session') FROM settings WHERE key=?2 \
             AND json_valid(value) AND json_extract(value,'$.session') IS NOT NULL",
            params![chat, super::terminal_session_key(device, chat)],
        )?;
    }
    conn.execute("DELETE FROM chat_imports WHERE chat_id=?1", [chat])?;
    Ok(())
}

/// The agents' sessions that are chats of Ghost's, or were until the person deleted them.
fn known(conn: &Connection, device: &str) -> rusqlite::Result<HashSet<String>> {
    // Every key that begins so.
    let keys = super::terminal_session_key(device, "");
    conn.prepare(
        "SELECT native_session_id FROM agent_sessions WHERE native_session_id IS NOT NULL \
         UNION SELECT session FROM chat_imports UNION SELECT session FROM deleted_sessions \
         UNION SELECT json_extract(value,'$.session') FROM settings WHERE key>=?1 AND key<?1||char(1114111) \
         AND json_valid(value) AND json_extract(value,'$.session') IS NOT NULL",
    )?
    .query_map([keys], |row| row.get(0))?
    .collect()
}

/// The folders projects have here, each with the project's name, the oldest first.
fn places(conn: &Connection, device: &str) -> rusqlite::Result<Vec<(String, String)>> {
    conn.prepare(
        "SELECT fl.path, p.name FROM folder_locations fl JOIN project_folders pf ON pf.id=fl.folder_id \
         JOIN projects p ON p.id=pf.project_id \
         WHERE fl.device_id=?1 AND pf.deleted=0 AND p.deleted=0 AND p.loose=0 \
         ORDER BY pf.created_at, p.created_at, pf.id",
    )?
    .query_map([device], |row| Ok((row.get(0)?, row.get(1)?)))?
    .collect()
}

/// The newest visit that still has chats to take back.
fn last_visit(conn: &Connection) -> rusqlite::Result<Option<ChatImportVisit>> {
    conn.query_row(
        concat!(
            "SELECT i.visit, i.brought_at, COUNT(*) FROM chat_imports i JOIN chats c ON c.id=i.chat_id WHERE ",
            removable!(),
            " GROUP BY i.visit ORDER BY i.brought_at DESC, i.visit DESC LIMIT 1"
        ),
        [],
        |row| {
            Ok(ChatImportVisit {
                id: row.get(0)?,
                at: row.get(1)?,
                chats: row.get(2)?,
            })
        },
    )
    .optional()
}

/// A visit's chats that can be taken back, and how many it has.
fn visit(conn: &Connection, visit: &str) -> rusqlite::Result<(Vec<Candidate>, u32)> {
    let chats = conn
        .prepare(concat!(
            "SELECT c.id, c.updated_at FROM chat_imports i JOIN chats c ON c.id=i.chat_id \
             WHERE i.visit=?1 AND ",
            removable!(),
            " ORDER BY c.updated_at, c.id"
        ))?
        .query_map([visit], |row| {
            Ok(Candidate {
                id: row.get(0)?,
                updated_at: row.get(1)?,
                action: Action::TakeBack,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let all = conn.query_row(
        "SELECT COUNT(*) FROM chat_imports WHERE visit=?1",
        [visit],
        |row| row.get(0),
    )?;
    Ok((chats, all))
}

/// The newest `limit` turns of a chat in order, for an agent that has to be told what was said. One
/// that cannot be read is left out.
fn said(conn: &Connection, chat: &str, limit: u32) -> rusqlite::Result<Vec<ContextTurn>> {
    let mut turns: Vec<String> = conn
        .prepare("SELECT id FROM turns WHERE chat_id=?1 ORDER BY seq DESC LIMIT ?2")?
        .query_map(params![chat, limit], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    turns.reverse();
    Ok(turns
        .iter()
        .filter_map(|turn| super::conversation::read_turn(conn, chat, turn).ok())
        .collect())
}

impl ChatStore {
    pub(crate) async fn chat_import(&self, command: Command) -> Result<bool, StoreError> {
        let bytes = command.bytes();
        let (reply, answer) = oneshot::channel();
        self.call(true, bytes, Request::ChatImport { command, reply }, answer)
            .await
    }

    pub(crate) async fn known_sessions(&self) -> Result<HashSet<String>, StoreError> {
        let device = self.device_id.clone();
        self.beside("Couldn't read which chats Ghost has", move |conn| {
            known(conn, &device)
        })
        .await
    }

    pub(crate) async fn project_places(&self) -> Result<Vec<(String, String)>, StoreError> {
        let device = self.device_id.clone();
        self.beside("Couldn't read the projects", move |conn| {
            places(conn, &device)
        })
        .await
    }

    pub(crate) async fn last_visit(&self) -> Result<Option<ChatImportVisit>, StoreError> {
        self.beside("Couldn't read which chats came in", |conn| last_visit(conn))
            .await
    }

    pub(crate) async fn visit_chats(
        &self,
        id: String,
    ) -> Result<(Vec<Candidate>, u32), StoreError> {
        self.beside("Couldn't read which chats came in", move |conn| {
            visit(conn, &id)
        })
        .await
    }

    pub(crate) async fn said(
        &self,
        chat: String,
        limit: u32,
    ) -> Result<Vec<ContextTurn>, StoreError> {
        self.beside("Couldn't read what was said", move |conn| {
            said(conn, &chat, limit)
        })
        .await
    }
}

#[cfg(test)]
mod tests;
