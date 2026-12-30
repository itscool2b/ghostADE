//! A project's own checks as the database keeps them (docs/checks.md, migration 0027): the
//! commands, what becomes of a failure, and what every run said.
//!
//! A check is its folder's. Which project it counts for is read from the folder, so a folder that
//! moves to another project takes its checks along.

use std::collections::HashMap;

use ghost_protocol::Millis;
use ghost_protocol::agents::AgentHost;
use ghost_protocol::checks::{
    CheckCause, CheckInput, CheckLast, CheckPicture, CheckResult, CheckRun, CheckState, CheckStop,
    MAX_CHECKS, ProjectCheck,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

/// A chat keeps what its newest runs printed; of older ones it keeps what they said.
const OUTPUTS_PER_CHAT: u32 = 20;
/// Runs from a project's page that are kept.
const RUNS_PER_PROJECT: u32 = 5;
/// Pictures of a project's page a chat keeps, and all chats together: each is about 100 KB.
const PICTURES_PER_CHAT: u32 = 5;
const PICTURES: u32 = 60;
/// Texts of one check the person knows, the ones it ran by last: branches have scripts of their own.
const KNOWN: u32 = 12;

const GONE: &str = "This project is no longer here. Refresh and try again.";
const CHECK_GONE: &str = "This check is no longer here. Refresh and try again.";

/// A run as the database keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RunRow {
    pub(crate) run: CheckRun,
    /// The folder it ran in.
    pub(crate) folder: String,
    /// The person sent this failure back themselves, or the one before it: what follows stays with
    /// them, and nothing goes back by itself.
    pub(crate) alone: bool,
    /// The prompt its failure went back to the agent with.
    pub(crate) sent_prompt: Option<String>,
    /// The end of what each check printed, in the order of the results. Empty in lists, and a row
    /// saved without them leaves what is kept as it is.
    pub(crate) outputs: Vec<String>,
    /// Of what each check's command runs, the sum ([`Recipe::sum`]), as it was looked at last.
    pub(crate) sums: Vec<Option<String>>,
}

impl RunRow {
    /// Whether this check was one of the run's.
    pub(crate) fn had(&self, check_id: &str) -> bool {
        self.run
            .results
            .iter()
            .any(|result| result.check_id == check_id)
    }
}

/// What a check's command runs, as the project's own files say it: each text by what it is.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Recipe {
    /// Of all its texts. Two recipes are one when their sums are.
    pub(crate) sum: String,
    pub(crate) parts: Vec<RecipePart>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct RecipePart {
    /// What it is: `package.json, script test`.
    pub(crate) what: String,
    pub(crate) sum: String,
    /// The text, cut when it is very long.
    pub(crate) text: String,
}

/// A picture of the project's page after a run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PagePicture {
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// What a chat's turns are checked with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Place {
    pub(crate) project_id: String,
    /// Where the chat's folder is on this computer.
    pub(crate) folder: Option<String>,
    pub(crate) host: AgentHost,
    /// The chat has no folder of the person's, or is a side chat: neither has checks.
    pub(crate) none: bool,
    /// The chat's newest turn.
    pub(crate) turn: Option<String>,
    /// The checks of the whole project, in their order.
    pub(crate) checks: Vec<ProjectCheck>,
    pub(crate) send_back: u32,
}

/// A project's checks and what its page shows beside them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProjectRows {
    pub(crate) checks: Vec<ProjectCheck>,
    pub(crate) send_back: u32,
    /// The project's folders on this computer, worktrees among them: their ids and where they are.
    pub(crate) folders: Vec<(String, String)>,
    /// The newest run from the project's page.
    pub(crate) run: Option<CheckRun>,
}

pub(crate) enum Command {
    Project(String),
    /// What a chat's turns are checked with; `None` for a chat that is gone.
    ForChat(String),
    /// Whether any check on this computer runs by itself.
    Automatic,
    /// Adds a check with `id`, or changes the one `input` names. `known`: what its command runs in
    /// this folder now, which the person knows from here on. A check that keeps its command and its
    /// folder keeps what they knew.
    Save {
        project_id: String,
        id: String,
        input: CheckInput,
        known: Option<(String, Recipe)>,
    },
    /// What the person knows these checks to run, the text that ran last first.
    Known(Vec<String>),
    /// The person knows this to be what a check runs: they saw it, or it is what stood there as
    /// they added it. Only while the check is still this command in this folder.
    Allow {
        check_id: String,
        command: String,
        folder_id: String,
        recipe: Recipe,
    },
    Remove {
        project_id: String,
        id: String,
    },
    /// Puts the project's checks in this order; one that is not named keeps its place behind them.
    Order {
        project_id: String,
        ids: Vec<String>,
    },
    Rule {
        project_id: String,
        send_back: u32,
    },
    /// Saves a run as it stands.
    Put(Box<RunRow>),
    /// One run, with what it printed.
    Run(String),
    /// A chat's runs, the oldest first, without what they printed.
    Runs(String),
    /// A chat's newest run, with what it printed.
    Newest(String),
    /// Of each chat a list shows, its newest run, when a list says something about it.
    Standing,
    /// The run whose failure went to the agent as this prompt.
    SentAs {
        chat_id: String,
        prompt_id: String,
    },
    /// Whether a run is about the newest turn of its chat.
    Current(String),
    /// The person saw what a chat's checks said.
    Seen(String),
    /// Runs a closed Ghost left open are stopped.
    Unfinished,
    /// Keeps what the project's page looked like after a run, and answers the run with it.
    Photograph {
        run_id: String,
        picture: PagePicture,
    },
    Picture(String),
}

pub(crate) enum Reply {
    Project(Option<Box<ProjectRows>>),
    Place(Option<Box<Place>>),
    Run(Option<Box<RunRow>>),
    Runs(Vec<RunRow>),
    Flag(bool),
    Known(HashMap<String, Vec<Recipe>>),
    Picture(Option<Vec<u8>>),
    /// The write was refused, and why, said as it can be shown.
    Refused(String),
    Done,
}

impl Command {
    pub(crate) fn read_only(&self) -> bool {
        matches!(
            self,
            Self::Project(_)
                | Self::ForChat(_)
                | Self::Automatic
                | Self::Known(_)
                | Self::Run(_)
                | Self::Runs(_)
                | Self::Newest(_)
                | Self::Standing
                | Self::SentAs { .. }
                | Self::Current(_)
                | Self::Picture(_)
        )
    }

    pub(crate) fn bytes(&self) -> usize {
        512 + match self {
            Self::Save { input, known, .. } => {
                input.name.len()
                    + input.command.len()
                    + known.as_ref().map_or(0, |(_, recipe)| recipe.bytes())
            }
            Self::Allow {
                command, recipe, ..
            } => command.len() + recipe.bytes(),
            Self::Put(row) => row
                .run
                .results
                .iter()
                .map(|result| 256 + result.name.len() + result.command.len())
                .chain(row.outputs.iter().map(String::len))
                .sum(),
            Self::Photograph { picture, .. } => picture.jpeg.len(),
            _ => 0,
        }
    }
}

impl Recipe {
    fn bytes(&self) -> usize {
        self.parts
            .iter()
            .map(|part| 128 + part.what.len() + part.text.len())
            .sum()
    }
}

pub(crate) fn execute(
    conn: &Connection,
    device: &str,
    now: Millis,
    command: Command,
) -> rusqlite::Result<Reply> {
    match command {
        Command::Project(project_id) => {
            if !project_here(conn, &project_id)? {
                return Ok(Reply::Project(None));
            }
            Ok(Reply::Project(Some(Box::new(ProjectRows {
                checks: checks(conn, device, &project_id)?,
                send_back: send_back(conn, &project_id)?,
                folders: folders(conn, device, &project_id)?,
                run: runs(
                    conn,
                    "chat_id IS NULL AND project_id = ?1 ORDER BY started_at DESC, id DESC LIMIT 1",
                    &project_id,
                    false,
                )?
                .pop()
                .map(|row| row.run),
            }))))
        }
        Command::ForChat(chat_id) => Ok(Reply::Place(place(conn, device, &chat_id)?.map(Box::new))),
        Command::Automatic => Ok(Reply::Flag(
            conn.prepare_cached(
                "SELECT 1 FROM project_checks c JOIN project_folders f ON f.id = c.folder_id \
                 WHERE c.automatic = 1 AND c.device_id = ?1 AND f.deleted = 0 LIMIT 1",
            )?
            .query_row([device], |_| Ok(()))
            .optional()?
            .is_some(),
        )),
        Command::Save {
            project_id,
            id,
            input,
            known,
        } => save(conn, device, now, &project_id, id, input, known),
        Command::Known(ids) => {
            let mut known = HashMap::with_capacity(ids.len());
            let mut rows = conn.prepare_cached(
                "SELECT sum, parts FROM check_known WHERE check_id = ?1 \
                 ORDER BY known_at DESC, rowid DESC",
            )?;
            for id in ids {
                let recipes = rows
                    .query_map([&id], |row| {
                        Ok(Recipe {
                            sum: row.get(0)?,
                            parts: serde_json::from_str(&row.get::<_, String>(1)?)
                                .unwrap_or_default(),
                        })
                    })?
                    .collect::<rusqlite::Result<_>>()?;
                known.insert(id, recipes);
            }
            Ok(Reply::Known(known))
        }
        Command::Allow {
            check_id,
            command,
            folder_id,
            recipe,
        } => {
            let same = conn
                .prepare_cached(
                    "SELECT 1 FROM project_checks WHERE id = ?1 AND command = ?2 AND folder_id = ?3",
                )?
                .query_row([&check_id, &command, &folder_id], |_| Ok(()))
                .optional()?;
            if same.is_some() {
                allow(conn, now, &check_id, &recipe)?;
            }
            Ok(Reply::Done)
        }
        Command::Remove { project_id, id } => {
            if !belongs(conn, device, &project_id, &id)? {
                return Ok(Reply::Refused(CHECK_GONE.into()));
            }
            conn.prepare_cached("DELETE FROM project_checks WHERE id = ?1")?
                .execute([&id])?;
            Ok(Reply::Done)
        }
        Command::Order { project_id, ids } => {
            let known: Vec<String> = checks(conn, device, &project_id)?
                .into_iter()
                .map(|check| check.id)
                .collect();
            if let Some(unknown) = ids.iter().find(|id| !known.contains(id)) {
                tracing::debug!(check = %unknown, "an order names a check that is not here");
                return Ok(Reply::Refused(CHECK_GONE.into()));
            }
            let mut order = ids;
            for id in known {
                if !order.contains(&id) {
                    order.push(id);
                }
            }
            let mut put = conn.prepare_cached(
                "UPDATE project_checks SET position = ?2, updated_at = ?3 WHERE id = ?1",
            )?;
            for (position, id) in order.iter().enumerate() {
                put.execute(params![id, position as i64, now])?;
            }
            Ok(Reply::Done)
        }
        Command::Rule {
            project_id,
            send_back,
        } => {
            if !project_here(conn, &project_id)? {
                return Ok(Reply::Refused(GONE.into()));
            }
            conn.prepare_cached(
                "INSERT INTO project_check_rules (project_id, send_back, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT (project_id) DO UPDATE SET send_back = excluded.send_back, updated_at = excluded.updated_at",
            )?
            .execute(params![project_id, send_back, now])?;
            Ok(Reply::Done)
        }
        Command::Put(row) => {
            put(conn, &row)?;
            Ok(Reply::Done)
        }
        Command::Run(id) => Ok(Reply::Run(
            runs(conn, "id = ?1", &id, true)?.pop().map(Box::new),
        )),
        Command::Runs(chat_id) => Ok(Reply::Runs(runs(
            conn,
            "chat_id = ?1 ORDER BY started_at, id",
            &chat_id,
            false,
        )?)),
        Command::Newest(chat_id) => Ok(Reply::Run(
            runs(
                conn,
                "chat_id = ?1 ORDER BY started_at DESC, id DESC LIMIT 1",
                &chat_id,
                true,
            )?
            .pop()
            .map(Box::new),
        )),
        Command::Standing => {
            let ids: Vec<String> = conn
                .prepare_cached(
                    "SELECT (SELECT r.id FROM check_runs r WHERE r.chat_id = c.id \
                             ORDER BY r.started_at DESC, r.id DESC LIMIT 1) \
                     FROM chats c WHERE c.deleted = 0 AND c.archived = 0 \
                     AND EXISTS (SELECT 1 FROM check_runs r WHERE r.chat_id = c.id)",
                )?
                .query_map([], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let mut standing = Vec::new();
            for id in ids {
                standing.extend(
                    runs(conn, "id = ?1", &id, false)?
                        .into_iter()
                        .filter(|row| row.run.stands()),
                );
            }
            Ok(Reply::Runs(standing))
        }
        Command::SentAs { chat_id, prompt_id } => {
            let id: Option<String> = conn
                .prepare_cached(
                    "SELECT id FROM check_runs WHERE chat_id = ?1 AND sent_prompt = ?2 LIMIT 1",
                )?
                .query_row(params![chat_id, prompt_id], |row| row.get(0))
                .optional()?;
            Ok(Reply::Run(match id {
                Some(id) => runs(conn, "id = ?1", &id, false)?.pop().map(Box::new),
                None => None,
            }))
        }
        Command::Photograph { run_id, picture } => {
            photograph(conn, &run_id, &picture)?;
            Ok(Reply::Run(
                runs(conn, "id = ?1", &run_id, false)?.pop().map(Box::new),
            ))
        }
        Command::Picture(run_id) => Ok(Reply::Picture(
            conn.prepare_cached("SELECT jpeg FROM check_pictures WHERE run_id = ?1")?
                .query_row([&run_id], |row| row.get(0))
                .optional()?,
        )),
        Command::Current(run_id) => Ok(Reply::Flag(
            conn.prepare_cached(
                "SELECT 1 FROM check_runs r WHERE r.id = ?1 AND r.turn_id = \
                 (SELECT t.id FROM turns t WHERE t.chat_id = r.chat_id ORDER BY t.seq DESC LIMIT 1)",
            )?
            .query_row([&run_id], |_| Ok(()))
            .optional()?
            .is_some(),
        )),
        Command::Seen(chat_id) => Ok(Reply::Flag(
            conn.prepare_cached(
                "UPDATE check_runs SET needs = 0 WHERE chat_id = ?1 AND needs = 1",
            )?
            .execute([&chat_id])?
                > 0,
        )),
        Command::Unfinished => {
            conn.execute(
                "UPDATE check_results SET state = 'stopped', ended_at = ?1 \
                 WHERE state IN ('waiting', 'running') AND run_id IN \
                 (SELECT id FROM check_runs WHERE state IN ('waiting', 'running'))",
                [now],
            )?;
            conn.execute(
                "UPDATE check_runs SET state = 'stopped', reason = ?2, ended_at = ?1 \
                 WHERE state IN ('waiting', 'running')",
                params![now, CheckStop::Closed.word()],
            )?;
            Ok(Reply::Done)
        }
    }
}

/// A project that is here and has folders of the person's.
fn project_here(conn: &Connection, project_id: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .prepare_cached("SELECT 1 FROM projects WHERE id = ?1 AND deleted = 0 AND loose = 0")?
        .query_row([project_id], |_| Ok(()))
        .optional()?
        .is_some())
}

fn send_back(conn: &Connection, project_id: &str) -> rusqlite::Result<u32> {
    Ok(conn
        .prepare_cached("SELECT send_back FROM project_check_rules WHERE project_id = ?1")?
        .query_row([project_id], |row| row.get(0))
        .optional()?
        .unwrap_or(0))
}

fn folders(
    conn: &Connection,
    device: &str,
    project_id: &str,
) -> rusqlite::Result<Vec<(String, String)>> {
    conn.prepare_cached(
        "SELECT f.id, l.path FROM project_folders f \
         JOIN folder_locations l ON l.folder_id = f.id AND l.device_id = ?2 \
         WHERE f.project_id = ?1 AND f.deleted = 0 ORDER BY f.sort_key, f.created_at, f.id",
    )?
    .query_map([project_id, device], |row| Ok((row.get(0)?, row.get(1)?)))?
    .collect()
}

/// The checks of a project's folders on this computer, in their order, with what each said last.
fn checks(
    conn: &Connection,
    device: &str,
    project_id: &str,
) -> rusqlite::Result<Vec<ProjectCheck>> {
    let mut found: Vec<ProjectCheck> = conn
        .prepare_cached(
            "SELECT c.id, c.name, c.command, c.limit_minutes, c.automatic, c.folder_id, l.path \
             FROM project_checks c \
             JOIN project_folders f ON f.id = c.folder_id AND f.project_id = ?1 AND f.deleted = 0 \
             JOIN folder_locations l ON l.folder_id = c.folder_id AND l.device_id = c.device_id \
             WHERE c.device_id = ?2 ORDER BY c.position, c.created_at, c.id",
        )?
        .query_map([project_id, device], |row| {
            Ok(ProjectCheck {
                id: row.get(0)?,
                name: row.get(1)?,
                command: row.get(2)?,
                limit_minutes: row.get(3)?,
                automatic: row.get(4)?,
                folder_id: row.get(5)?,
                folder: row.get(6)?,
                last: None,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    // What it said last is about the command as it is: one that was changed since has said nothing.
    let mut last = conn.prepare_cached(
        "SELECT r.state, r.exit_code, r.started_at, r.ended_at, run.chat_id FROM check_results r \
         JOIN check_runs run ON run.id = r.run_id \
         WHERE r.check_id = ?1 AND r.command = ?2 AND r.state IN ('passed', 'failed', 'timed_out') \
         ORDER BY r.started_at DESC LIMIT 1",
    )?;
    for check in &mut found {
        check.last = last
            .query_row(params![check.id, check.command], |row| {
                let started_at: Option<Millis> = row.get(2)?;
                let ended_at: Option<Millis> = row.get(3)?;
                Ok(CheckLast {
                    state: CheckState::of(&row.get::<_, String>(0)?),
                    exit_code: row.get(1)?,
                    started_at: started_at.unwrap_or_default(),
                    ended_at: ended_at.or(started_at).unwrap_or_default(),
                    chat_id: row.get(4)?,
                })
            })
            .optional()?;
    }
    Ok(found)
}

fn place(conn: &Connection, device: &str, chat_id: &str) -> rusqlite::Result<Option<Place>> {
    let row = conn
        .prepare_cached(
            "SELECT c.project_id, c.agent_host, \
             (SELECT l.path FROM folder_locations l WHERE l.folder_id = c.folder_id AND l.device_id = ?2), \
             (SELECT t.id FROM turns t WHERE t.chat_id = c.id ORDER BY t.seq DESC LIMIT 1) \
             FROM chats c WHERE c.id = ?1 AND c.deleted = 0",
        )?
        .query_row([chat_id, device], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .optional()?;
    let Some((project_id, host, folder, turn)) = row else {
        return Ok(None);
    };
    let marks = super::marks::read(conn, chat_id)?;
    Ok(Some(Place {
        host: serde_json::from_str(&host).unwrap_or(AgentHost::Unsupported),
        folder,
        none: marks.loose || marks.about.is_some(),
        turn,
        checks: checks(conn, device, &project_id)?,
        send_back: send_back(conn, &project_id)?,
        project_id,
    }))
}

/// Whether `id` is a check of one of the project's folders on this computer.
fn belongs(conn: &Connection, device: &str, project_id: &str, id: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .prepare_cached(
            "SELECT 1 FROM project_checks c JOIN project_folders f ON f.id = c.folder_id \
             WHERE c.id = ?1 AND c.device_id = ?2 AND f.project_id = ?3 AND f.deleted = 0",
        )?
        .query_row([id, device, project_id], |_| Ok(()))
        .optional()?
        .is_some())
}

/// Keeps what a check's command runs as something the person knows, and of the older ones the newest
/// few.
fn allow(conn: &Connection, now: Millis, check_id: &str, recipe: &Recipe) -> rusqlite::Result<()> {
    let parts = serde_json::to_string(&recipe.parts)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    conn.prepare_cached(
        "INSERT INTO check_known (check_id, sum, parts, known_at) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT (check_id, sum) DO UPDATE SET parts = excluded.parts, known_at = excluded.known_at",
    )?
    .execute(params![check_id, recipe.sum, parts, now])?;
    conn.prepare_cached(
        "DELETE FROM check_known WHERE check_id = ?1 AND sum IN \
         (SELECT sum FROM check_known WHERE check_id = ?1 \
          ORDER BY known_at DESC, rowid DESC LIMIT -1 OFFSET ?2)",
    )?
    .execute(params![check_id, KNOWN])?;
    Ok(())
}

fn save(
    conn: &Connection,
    device: &str,
    now: Millis,
    project_id: &str,
    id: String,
    input: CheckInput,
    known: Option<(String, Recipe)>,
) -> rusqlite::Result<Reply> {
    if !project_here(conn, project_id)? {
        return Ok(Reply::Refused(GONE.into()));
    }
    let here = checks(conn, device, project_id)?;
    let changed = match &input.id {
        Some(id) => match here.iter().find(|check| &check.id == id) {
            Some(check) => Some(check),
            None => return Ok(Reply::Refused(CHECK_GONE.into())),
        },
        None => None,
    };
    if changed.is_none() && here.len() >= MAX_CHECKS {
        return Ok(Reply::Refused(format!(
            "A project has at most {MAX_CHECKS} checks. Remove one, or let one command do two things."
        )));
    }
    if here.iter().any(|check| {
        Some(&check.id) != input.id.as_ref()
            && check.name.to_lowercase() == input.name.to_lowercase()
    }) {
        return Ok(Reply::Refused(format!(
            "There is a check named {} already. Give this one another name.",
            input.name
        )));
    }
    let places = folders(conn, device, project_id)?;
    let folder = match input
        .folder_id
        .as_ref()
        .or(changed.map(|check| &check.folder_id))
    {
        Some(wanted) => places.iter().find(|(id, _)| id == wanted),
        None => places.first(),
    };
    let Some((folder_id, _)) = folder else {
        return Ok(Reply::Refused(
            "This project has no such folder on this computer. Refresh and try again.".into(),
        ));
    };
    // Another command, or another folder's files: what the person knew says nothing about it.
    let same = changed
        .is_some_and(|check| check.command == input.command && check.folder_id == *folder_id);
    let saved = changed.map_or(id.as_str(), |check| check.id.as_str());
    match changed {
        Some(check) => conn
            .prepare_cached(
                "UPDATE project_checks SET folder_id = ?2, name = ?3, command = ?4, \
                 limit_minutes = ?5, automatic = ?6, updated_at = ?7 WHERE id = ?1",
            )?
            .execute(params![
                check.id,
                folder_id,
                input.name,
                input.command,
                input.limit_minutes,
                input.automatic,
                now
            ])?,
        None => conn
            .prepare_cached(
                "INSERT INTO project_checks (id, folder_id, device_id, name, command, \
                 limit_minutes, automatic, position, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
            )?
            .execute(params![
                id,
                folder_id,
                device,
                input.name,
                input.command,
                input.limit_minutes,
                input.automatic,
                here.len() as i64,
                now
            ])?,
    };
    if !same {
        conn.prepare_cached("DELETE FROM check_known WHERE check_id = ?1")?
            .execute([saved])?;
        if let Some((_, recipe)) = known.filter(|(read_in, _)| read_in == folder_id) {
            allow(conn, now, saved, &recipe)?;
        }
    }
    Ok(Reply::Done)
}

/// Keeps a run's picture, and of the older ones the newest few. A run that is gone has none.
fn photograph(conn: &Connection, run_id: &str, picture: &PagePicture) -> rusqlite::Result<()> {
    let kept = conn
        .prepare_cached(
            "INSERT INTO check_pictures (run_id, width, height, jpeg) \
             SELECT id, ?2, ?3, ?4 FROM check_runs WHERE id = ?1 \
             ON CONFLICT (run_id) DO UPDATE SET width = excluded.width, \
             height = excluded.height, jpeg = excluded.jpeg",
        )?
        .execute(params![run_id, picture.width, picture.height, picture.jpeg])?;
    if kept == 0 {
        return Ok(());
    }
    conn.prepare_cached(
        "DELETE FROM check_pictures WHERE run_id IN (SELECT p.run_id FROM check_pictures p \
         JOIN check_runs r ON r.id = p.run_id \
         WHERE r.chat_id = (SELECT chat_id FROM check_runs WHERE id = ?1) \
         ORDER BY r.started_at DESC, r.id DESC LIMIT -1 OFFSET ?2)",
    )?
    .execute(params![run_id, PICTURES_PER_CHAT])?;
    conn.prepare_cached(
        "DELETE FROM check_pictures WHERE run_id IN (SELECT p.run_id FROM check_pictures p \
         JOIN check_runs r ON r.id = p.run_id \
         ORDER BY r.started_at DESC, r.id DESC LIMIT -1 OFFSET ?1)",
    )?
    .execute([PICTURES])?;
    Ok(())
}

fn put(conn: &Connection, row: &RunRow) -> rusqlite::Result<()> {
    let run = &row.run;
    conn.prepare_cached(
        "INSERT INTO check_runs (id, project_id, chat_id, turn_id, folder, cause, state, reason, \
         note, tries, most, alone, sent_prompt, needs, started_at, ended_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16) \
         ON CONFLICT (id) DO UPDATE SET state = excluded.state, reason = excluded.reason, \
         note = excluded.note, tries = excluded.tries, alone = excluded.alone, \
         sent_prompt = excluded.sent_prompt, needs = excluded.needs, ended_at = excluded.ended_at",
    )?
    .execute(params![
        run.id,
        run.project_id,
        run.chat_id,
        run.turn_id,
        row.folder,
        run.cause.word(),
        run.state.word(),
        run.reason.map(CheckStop::word),
        run.note,
        run.tries,
        run.most,
        row.alone,
        row.sent_prompt,
        run.needs,
        run.started_at,
        run.ended_at,
    ])?;
    let mut result = conn.prepare_cached(
        "INSERT INTO check_results (run_id, position, check_id, name, command, limit_minutes, \
         state, exit_code, terminal_id, output, started_at, ended_at, sum, changed) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, COALESCE(?10, ''), ?11, ?12, ?13, ?14) \
         ON CONFLICT (run_id, position) DO UPDATE SET state = excluded.state, \
         exit_code = excluded.exit_code, terminal_id = excluded.terminal_id, \
         output = COALESCE(?10, output), started_at = excluded.started_at, \
         ended_at = excluded.ended_at, sum = COALESCE(?13, sum), changed = excluded.changed",
    )?;
    for (position, check) in run.results.iter().enumerate() {
        let changed = check
            .changed
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        result.execute(params![
            run.id,
            position as i64,
            check.check_id,
            check.name,
            check.command,
            check.limit_minutes,
            check.state.word(),
            check.exit_code,
            check.terminal_id,
            row.outputs.get(position),
            check.started_at,
            check.ended_at,
            row.sums.get(position).and_then(Option::as_ref),
            changed,
        ])?;
    }
    if run.state.open() {
        return Ok(());
    }
    // What ran is what the person knows best: it is the last to be forgotten.
    let mut went = conn.prepare_cached(
        "UPDATE check_known SET known_at = max(known_at, ?3) WHERE check_id = ?1 AND sum = ?2",
    )?;
    for (check, sum) in run.results.iter().zip(&row.sums) {
        if let (Some(at), Some(sum)) = (check.started_at, sum) {
            went.execute(params![check.check_id, sum, at])?;
        }
    }
    match &run.chat_id {
        Some(chat_id) => {
            conn.prepare_cached(
                "UPDATE check_results SET output = '' WHERE output <> '' AND run_id IN \
                 (SELECT id FROM check_runs WHERE chat_id = ?1 \
                  ORDER BY started_at DESC, id DESC LIMIT -1 OFFSET ?2)",
            )?
            .execute(params![chat_id, OUTPUTS_PER_CHAT])?;
        }
        None => {
            conn.prepare_cached(
                "DELETE FROM check_runs WHERE id IN (SELECT id FROM check_runs \
                 WHERE chat_id IS NULL AND project_id = ?1 \
                 ORDER BY started_at DESC, id DESC LIMIT -1 OFFSET ?2)",
            )?
            .execute(params![run.project_id, RUNS_PER_PROJECT])?;
        }
    }
    Ok(())
}

/// The runs `filter` finds (one parameter), each with its results; with what they printed too
/// when `printed` says so.
fn runs(
    conn: &Connection,
    filter: &str,
    value: &str,
    printed: bool,
) -> rusqlite::Result<Vec<RunRow>> {
    let mut found: Vec<RunRow> = conn
        .prepare_cached(&format!(
            "SELECT id, project_id, chat_id, turn_id, folder, cause, state, reason, note, tries, \
             most, alone, sent_prompt, needs, started_at, ended_at, width, height \
             FROM check_runs LEFT JOIN check_pictures ON run_id = id WHERE {filter}"
        ))?
        .query_map([value], run_row)?
        .collect::<rusqlite::Result<_>>()?;
    let mut results = conn.prepare_cached(
        "SELECT check_id, name, command, limit_minutes, state, exit_code, terminal_id, \
         started_at, ended_at, CASE WHEN ?2 THEN output ELSE '' END, sum, changed \
         FROM check_results WHERE run_id = ?1 ORDER BY position",
    )?;
    for row in &mut found {
        let rows = results.query_map(params![row.run.id, printed], |row| {
            Ok((
                CheckResult {
                    check_id: row.get(0)?,
                    name: row.get(1)?,
                    command: row.get(2)?,
                    limit_minutes: row.get(3)?,
                    state: CheckState::of(&row.get::<_, String>(4)?),
                    exit_code: row.get(5)?,
                    terminal_id: row.get(6)?,
                    started_at: row.get(7)?,
                    ended_at: row.get(8)?,
                    changed: row
                        .get::<_, Option<String>>(11)?
                        .and_then(|changed| serde_json::from_str(&changed).ok()),
                },
                row.get::<_, String>(9)?,
                row.get::<_, Option<String>>(10)?,
            ))
        })?;
        for result in rows {
            let (result, output, sum) = result?;
            row.run.results.push(result);
            row.sums.push(sum);
            if printed {
                row.outputs.push(output);
            }
        }
    }
    Ok(found)
}

fn run_row(row: &Row<'_>) -> rusqlite::Result<RunRow> {
    let sent_prompt: Option<String> = row.get(12)?;
    Ok(RunRow {
        run: CheckRun {
            id: row.get(0)?,
            project_id: row.get(1)?,
            chat_id: row.get(2)?,
            turn_id: row.get(3)?,
            cause: CheckCause::of(&row.get::<_, String>(5)?),
            state: CheckState::of(&row.get::<_, String>(6)?),
            reason: row
                .get::<_, Option<String>>(7)?
                .map(|word| CheckStop::of(&word)),
            note: row.get(8)?,
            results: Vec::new(),
            tries: row.get(9)?,
            most: row.get(10)?,
            sent: sent_prompt.is_some(),
            needs: row.get(13)?,
            started_at: row.get(14)?,
            ended_at: row.get(15)?,
            picture: match (row.get(16)?, row.get(17)?) {
                (Some(width), Some(height)) => Some(CheckPicture { width, height }),
                _ => None,
            },
        },
        folder: row.get(4)?,
        alone: row.get(11)?,
        sent_prompt,
        outputs: Vec::new(),
        sums: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::test_support::TestDb;
    use ghost_protocol::checks::{CheckChanged, CheckPart, LIMIT_MINUTES};

    fn place_of(db: &TestDb, chat: &str) -> (String, String) {
        db.conn()
            .query_row(
                "SELECT project_id, folder_id FROM chats WHERE id = ?1",
                [chat],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
    }

    fn run(db: &TestDb, command: Command) -> Reply {
        execute(db.conn(), "dev", 10, command).unwrap()
    }

    fn input(name: &str, command: &str) -> CheckInput {
        CheckInput {
            id: None,
            name: name.into(),
            command: command.into(),
            limit_minutes: LIMIT_MINUTES,
            automatic: true,
            folder_id: None,
        }
    }

    fn save(db: &TestDb, project_id: &str, id: &str, input: CheckInput) -> Result<(), String> {
        match run(
            db,
            Command::Save {
                project_id: project_id.into(),
                id: id.into(),
                input,
                known: None,
            },
        ) {
            Reply::Done => Ok(()),
            Reply::Refused(why) => Err(why),
            _ => panic!("a save answers done or refused"),
        }
    }

    fn project(db: &TestDb, project_id: &str) -> ProjectRows {
        match run(db, Command::Project(project_id.into())) {
            Reply::Project(Some(rows)) => *rows,
            _ => panic!("the project is here"),
        }
    }

    fn result(id: &str, command: &str, state: CheckState, at: Millis) -> CheckResult {
        CheckResult {
            check_id: id.into(),
            name: "Tests".into(),
            command: command.into(),
            limit_minutes: 10,
            state,
            exit_code: Some(i32::from(state != CheckState::Passed)),
            terminal_id: None,
            started_at: Some(at),
            ended_at: Some(at + 5),
            changed: None,
        }
    }

    fn row(
        id: &str,
        project_id: &str,
        chat: Option<&str>,
        state: CheckState,
        at: Millis,
    ) -> RunRow {
        RunRow {
            run: CheckRun {
                id: id.into(),
                project_id: project_id.into(),
                chat_id: chat.map(str::to_owned),
                turn_id: Some("turn".into()),
                cause: CheckCause::Turn,
                state,
                reason: None,
                note: None,
                results: vec![result("c1", "npm test", state, at)],
                tries: 0,
                most: 2,
                sent: false,
                needs: false,
                picture: None,
                started_at: at,
                ended_at: Some(at + 5),
            },
            folder: "/work".into(),
            alone: false,
            sent_prompt: None,
            outputs: vec![format!("printed by {id}")],
            sums: vec![None],
        }
    }

    #[test]
    fn a_project_has_up_to_six_checks_with_names_of_their_own() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, folder_id) = place_of(&db, &chat);
        for at in 0..MAX_CHECKS {
            save(
                &db,
                &project_id,
                &format!("c{at}"),
                input(&format!("Check {at}"), "true"),
            )
            .unwrap();
        }
        let refused = save(&db, &project_id, "c9", input("One more", "true")).unwrap_err();
        assert_eq!(
            refused,
            "A project has at most 6 checks. Remove one, or let one command do two things."
        );
        // One that is there may still be changed, but not to another's name.
        let mut change = input("Tests", "npm test");
        change.id = Some("c2".into());
        change.automatic = false;
        change.limit_minutes = 3;
        save(&db, &project_id, "unused", change.clone()).unwrap();
        change.name = "check 1".into();
        assert!(
            save(&db, &project_id, "unused", change)
                .unwrap_err()
                .contains("named check 1 already")
        );
        let rows = project(&db, &project_id);
        assert_eq!(rows.checks.len(), 6);
        assert_eq!(
            rows.checks[2],
            ProjectCheck {
                id: "c2".into(),
                name: "Tests".into(),
                command: "npm test".into(),
                limit_minutes: 3,
                automatic: false,
                folder_id: folder_id.clone(),
                folder: "/work".into(),
                last: None,
            }
        );
        assert_eq!(rows.folders, vec![(folder_id, "/work".into())]);
        assert_eq!(
            rows.send_back, 0,
            "the person is told unless they say otherwise"
        );
    }

    fn recipe(text: &str) -> Recipe {
        Recipe {
            sum: format!("sum of {text}"),
            parts: vec![RecipePart {
                what: "package.json, script test".into(),
                sum: format!("sum of {text}"),
                text: text.into(),
            }],
        }
    }

    /// The texts a check is known to run, the newest first.
    fn known(db: &TestDb, id: &str) -> Vec<String> {
        match run(db, Command::Known(vec![id.into()])) {
            Reply::Known(mut known) => known
                .remove(id)
                .expect("every check that is asked about")
                .into_iter()
                .map(|recipe| recipe.parts[0].text.clone())
                .collect(),
            _ => panic!("what it runs"),
        }
    }

    /// What the person knows a command to run is written down when they add it and when they allow
    /// a text, and belongs to that command in that folder.
    #[test]
    fn what_a_command_is_known_to_run_belongs_to_the_command() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, folder_id) = place_of(&db, &chat);
        let saves = |input: CheckInput, read_in: &str, text: &str| {
            let saved = run(
                &db,
                Command::Save {
                    project_id: project_id.clone(),
                    id: "c1".into(),
                    input,
                    known: Some((read_in.into(), recipe(text))),
                },
            );
            assert!(matches!(saved, Reply::Done));
        };
        assert!(known(&db, "c1").is_empty());
        saves(input("Tests", "npm test"), &folder_id, "vitest run");
        assert_eq!(known(&db, "c1"), ["vitest run"]);
        let allow = |id: &str, command: &str, at: Millis, text: &str| {
            let allowed = Command::Allow {
                check_id: id.into(),
                command: command.into(),
                folder_id: folder_id.clone(),
                recipe: recipe(text),
            };
            execute(db.conn(), "dev", at, allowed).unwrap();
        };
        allow("c1", "npm test", 20, "jest");
        assert_eq!(known(&db, "c1"), ["jest", "vitest run"]);

        // Another name, limit or switch says nothing about what it runs.
        let mut renamed = input("All tests", "npm test");
        renamed.id = Some("c1".into());
        renamed.automatic = false;
        saves(renamed.clone(), &folder_id, "never seen");
        assert_eq!(known(&db, "c1"), ["jest", "vitest run"]);
        // Another command is known by what it runs, and nothing of the old one is.
        renamed.command = "npm run test".into();
        saves(renamed.clone(), &folder_id, "mocha");
        assert_eq!(known(&db, "c1"), ["mocha"]);
        // Read in another folder than it was saved for, it is not known at all.
        renamed.command = "npm t".into();
        saves(renamed, "elsewhere", "ava");
        assert!(known(&db, "c1").is_empty());

        // What was read for the command before it comes too late, and so does what was read for a
        // check that is not there. One that is gone takes along what was known.
        allow("c1", "npm run test", 30, "late");
        allow("c1", "npm t", 30, "tap");
        allow("c2", "npm t", 30, "tap");
        assert_eq!(known(&db, "c1"), ["tap"]);
        run(
            &db,
            Command::Remove {
                project_id,
                id: "c1".into(),
            },
        );
        let left: i64 = db
            .conn()
            .query_row("SELECT count(*) FROM check_known", [], |row| row.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    /// Branches have scripts of their own, so more than one text is known. Of many the ones that
    /// ran last stay.
    #[test]
    fn the_texts_that_ran_last_are_the_ones_that_stay_known() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, folder_id) = place_of(&db, &chat);
        save(&db, &project_id, "c1", input("Tests", "npm test")).unwrap();
        let allow = |at: u32| {
            let allowed = Command::Allow {
                check_id: "c1".into(),
                command: "npm test".into(),
                folder_id: folder_id.clone(),
                recipe: recipe(&format!("text {at}")),
            };
            execute(db.conn(), "dev", Millis::from(at), allowed).unwrap();
        };
        (0..KNOWN).for_each(allow);
        // The oldest runs once more, so the one after it goes.
        let mut went = row("r1", &project_id, Some(&chat), CheckState::Passed, 500);
        went.sums = vec![Some("sum of text 0".into())];
        run(&db, Command::Put(Box::new(went)));
        allow(100);
        let known = known(&db, "c1");
        assert_eq!(known.len() as u32, KNOWN);
        assert_eq!(known[0], "text 0");
        assert!(!known.contains(&"text 1".to_owned()));
        assert!(known.contains(&"text 100".to_owned()));
    }

    /// The question a run ended with is kept with it, and stands in a list until it is answered.
    #[test]
    fn what_a_run_asks_is_kept_and_stands() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        let mut asks = row("r1", &project_id, Some(&chat), CheckState::Stopped, 100);
        asks.run.reason = Some(CheckStop::Command);
        asks.run.results[0].started_at = None;
        asks.run.results[0].changed = Some(CheckChanged {
            by_turn: true,
            parts: vec![CheckPart {
                what: "package.json, script test".into(),
                was: Some("vitest run".into()),
                now: None,
            }],
            more: 2,
        });
        asks.sums = vec![Some("sum".into())];
        run(&db, Command::Put(Box::new(asks.clone())));
        let Reply::Run(Some(read)) = run(&db, Command::Run("r1".into())) else {
            panic!("the run is there");
        };
        assert_eq!(*read, asks);
        let standing = || match run(&db, Command::Standing) {
            Reply::Runs(rows) => rows.len(),
            _ => panic!("runs"),
        };
        assert_eq!(standing(), 1);
        asks.run.id = "r2".into();
        asks.run.started_at = 200;
        asks.run.reason = Some(CheckStop::Person);
        run(&db, Command::Put(Box::new(asks)));
        assert_eq!(standing(), 0, "one the person stopped says nothing");
    }

    #[test]
    fn a_run_keeps_what_it_printed_when_it_is_saved_again_from_a_list() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        let kept = row("r1", &project_id, Some(&chat), CheckState::Failed, 100);
        run(&db, Command::Put(Box::new(kept)));
        let Reply::Runs(mut listed) = run(&db, Command::Runs(chat.clone())) else {
            panic!("runs");
        };
        let mut again = listed.remove(0);
        assert!(again.outputs.is_empty(), "a list is small");
        again.run.needs = true;
        run(&db, Command::Put(Box::new(again)));
        let Reply::Run(Some(whole)) = run(&db, Command::Newest(chat)) else {
            panic!("the run");
        };
        assert!(whole.run.needs);
        assert_eq!(whole.outputs, ["printed by r1"]);
    }

    #[test]
    fn a_chat_keeps_its_newest_pictures_and_a_list_only_their_size() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        let picture = |at: u8| PagePicture {
            jpeg: vec![at; 3],
            width: 1280,
            height: 800,
        };
        for at in 0..7_u8 {
            let id = format!("r{at}");
            let saved = row(
                &id,
                &project_id,
                Some(&chat),
                CheckState::Passed,
                100 + Millis::from(at),
            );
            run(&db, Command::Put(Box::new(saved)));
            let Reply::Run(Some(taken)) = run(
                &db,
                Command::Photograph {
                    run_id: id,
                    picture: picture(at),
                },
            ) else {
                panic!("the run");
            };
            assert_eq!(
                taken.run.picture,
                Some(CheckPicture {
                    width: 1280,
                    height: 800
                })
            );
        }
        let Reply::Runs(all) = run(&db, Command::Runs(chat.clone())) else {
            panic!("runs");
        };
        assert_eq!(
            all.iter()
                .map(|row| row.run.picture.is_some())
                .collect::<Vec<_>>(),
            [false, false, true, true, true, true, true]
        );
        let jpeg = |id: &str| match run(&db, Command::Picture(id.into())) {
            Reply::Picture(jpeg) => jpeg,
            _ => panic!("a picture or none"),
        };
        assert_eq!(jpeg("r1"), None);
        assert_eq!(jpeg("r6"), Some(vec![6; 3]));
        // A run that is saved again keeps its picture, and one that is gone gets none.
        let again = row("r6", &project_id, Some(&chat), CheckState::Passed, 106);
        run(&db, Command::Put(Box::new(again)));
        assert_eq!(jpeg("r6"), Some(vec![6; 3]));
        let gone = run(
            &db,
            Command::Photograph {
                run_id: "gone".into(),
                picture: picture(9),
            },
        );
        assert!(matches!(gone, Reply::Run(None)));
        db.conn()
            .execute("DELETE FROM check_runs WHERE id = 'r6'", [])
            .unwrap();
        assert_eq!(jpeg("r6"), None, "it goes with its run");
    }

    #[test]
    fn a_run_is_current_until_its_chat_has_a_newer_turn() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        let turn = |id: &str, seq: i64| {
            db.conn()
                .execute(
                    "INSERT INTO turns (id, chat_id, seq, status, started_at, device_id) \
                     VALUES (?1, ?2, ?3, 'completed', 1, 'dev')",
                    params![id, chat, seq],
                )
                .unwrap();
        };
        turn("turn", 1);
        let saved = row("r1", &project_id, Some(&chat), CheckState::Passed, 100);
        run(&db, Command::Put(Box::new(saved)));
        let current = || matches!(run(&db, Command::Current("r1".into())), Reply::Flag(true));
        assert!(current());
        turn("next", 2);
        assert!(!current());
    }

    #[test]
    fn checks_keep_an_order_and_go_one_at_a_time() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        for name in ["a", "b", "c"] {
            save(&db, &project_id, name, input(name, "true")).unwrap();
        }
        let ids = |db: &TestDb| {
            project(db, &project_id)
                .checks
                .into_iter()
                .map(|check| check.id)
                .collect::<Vec<_>>()
        };
        let order = |ids: &[&str]| Command::Order {
            project_id: project_id.clone(),
            ids: ids.iter().map(|id| (*id).to_owned()).collect(),
        };
        assert!(matches!(run(&db, order(&["c", "a"])), Reply::Done));
        assert_eq!(
            ids(&db),
            ["c", "a", "b"],
            "one that is not named keeps its place behind"
        );
        assert!(matches!(run(&db, order(&["c", "x"])), Reply::Refused(_)));
        assert!(matches!(
            run(
                &db,
                Command::Remove {
                    project_id: project_id.clone(),
                    id: "c".into()
                }
            ),
            Reply::Done
        ));
        assert!(matches!(
            run(
                &db,
                Command::Remove {
                    project_id: project_id.clone(),
                    id: "c".into()
                }
            ),
            Reply::Refused(_)
        ));
        assert_eq!(ids(&db), ["a", "b"]);
    }

    #[test]
    fn a_check_is_its_folder_s_on_its_computer() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let other = db.chat("/other");
        let (project_id, folder_id) = place_of(&db, &chat);
        let (other_project, other_folder) = place_of(&db, &other);
        assert_ne!(project_id, other_project);
        save(&db, &project_id, "c1", input("Tests", "npm test")).unwrap();
        // Another project's folder is not this project's.
        let mut elsewhere = input("Lint", "npm run lint");
        elsewhere.folder_id = Some(other_folder);
        assert!(
            save(&db, &project_id, "c2", elsewhere)
                .unwrap_err()
                .contains("no such folder")
        );
        // Nor can another project change or remove it.
        let mut stolen = input("Tests", "rm -rf /");
        stolen.id = Some("c1".into());
        assert!(save(&db, &other_project, "x", stolen).is_err());
        assert!(matches!(
            run(
                &db,
                Command::Remove {
                    project_id: other_project.clone(),
                    id: "c1".into()
                }
            ),
            Reply::Refused(_)
        ));
        // On another computer it does not exist.
        let Reply::Place(Some(place)) =
            execute(db.conn(), "other", 1, Command::ForChat(chat.clone())).unwrap()
        else {
            panic!("the chat is here");
        };
        assert!(place.checks.is_empty());
        assert!(matches!(
            execute(db.conn(), "other", 1, Command::Automatic).unwrap(),
            Reply::Flag(false)
        ));
        assert!(matches!(run(&db, Command::Automatic), Reply::Flag(true)));

        // The folder moves to the other project: its checks go along.
        db.conn()
            .execute(
                "UPDATE project_folders SET project_id = ?2 WHERE id = ?1",
                [&folder_id, &other_project],
            )
            .unwrap();
        assert!(project(&db, &project_id).checks.is_empty());
        assert_eq!(project(&db, &other_project).checks.len(), 1);
        // A folder that was taken out of its project runs nothing.
        db.conn()
            .execute(
                "UPDATE project_folders SET deleted = 1 WHERE id = ?1",
                [&folder_id],
            )
            .unwrap();
        assert!(project(&db, &other_project).checks.is_empty());
        assert!(matches!(run(&db, Command::Automatic), Reply::Flag(false)));
    }

    #[test]
    fn a_chat_without_a_folder_and_a_side_chat_have_none() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let side = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        save(&db, &project_id, "c1", input("Tests", "npm test")).unwrap();
        let place = |id: &str| match run(&db, Command::ForChat(id.into())) {
            Reply::Place(place) => place,
            _ => panic!("a place"),
        };
        let here = place(&chat).expect("the chat is here");
        assert!(!here.none);
        assert_eq!(here.folder.as_deref(), Some("/work"));
        assert_eq!(here.checks.len(), 1);
        db.conn()
            .execute(
                "INSERT INTO side_chats (chat_id, about_chat_id, created_at) VALUES (?1, ?2, 1)",
                [&side, &chat],
            )
            .unwrap();
        assert!(place(&side).unwrap().none);
        db.conn()
            .execute("UPDATE projects SET loose = 1 WHERE id = ?1", [&project_id])
            .unwrap();
        assert!(place(&chat).unwrap().none);
        assert!(matches!(
            run(&db, Command::Project(project_id.clone())),
            Reply::Project(None)
        ));
        assert!(save(&db, &project_id, "c2", input("Lint", "x")).is_err());
        assert!(place("nobody").is_none());
    }

    #[test]
    fn what_happens_to_a_failure_is_the_project_s() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        for send_back in [3, 0, 5] {
            assert!(matches!(
                run(
                    &db,
                    Command::Rule {
                        project_id: project_id.clone(),
                        send_back
                    }
                ),
                Reply::Done
            ));
            assert_eq!(project(&db, &project_id).send_back, send_back);
        }
        assert!(matches!(
            run(
                &db,
                Command::Rule {
                    project_id: "gone".into(),
                    send_back: 1
                }
            ),
            Reply::Refused(_)
        ));
    }

    #[test]
    fn a_run_is_saved_as_it_goes_and_read_back_whole() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        save(&db, &project_id, "c1", input("Tests", "npm test")).unwrap();
        let mut row = row("r1", &project_id, Some(&chat), CheckState::Running, 100);
        row.run.ended_at = None;
        run(&db, Command::Put(Box::new(row.clone())));
        row.run.state = CheckState::Failed;
        row.run.results[0].state = CheckState::Failed;
        row.run.ended_at = Some(105);
        row.run.needs = true;
        row.run.note = Some("A note.".into());
        row.sent_prompt = Some("p1".into());
        row.run.sent = true;
        run(&db, Command::Put(Box::new(row.clone())));
        let Reply::Run(Some(read)) = run(&db, Command::Run("r1".into())) else {
            panic!("the run is there");
        };
        assert_eq!(*read, row);
        // A list leaves out what was printed.
        let Reply::Runs(listed) = run(&db, Command::Runs(chat.clone())) else {
            panic!("runs");
        };
        assert!(listed[0].outputs.is_empty());
        assert_eq!(listed[0].run, row.run);
        let Reply::Run(Some(sent)) = run(
            &db,
            Command::SentAs {
                chat_id: chat.clone(),
                prompt_id: "p1".into(),
            },
        ) else {
            panic!("the run that was sent");
        };
        assert_eq!(sent.run.id, "r1");
        // The person sees it once.
        assert!(matches!(
            run(&db, Command::Seen(chat.clone())),
            Reply::Flag(true)
        ));
        assert!(matches!(
            run(&db, Command::Seen(chat.clone())),
            Reply::Flag(false)
        ));
        // The check's row says what it said last, until its command is another one.
        let last = project(&db, &project_id).checks[0].last.clone().unwrap();
        assert_eq!((last.state, last.ended_at), (CheckState::Failed, 105));
        assert_eq!(last.chat_id.as_deref(), Some(chat.as_str()));
        let mut change = input("Tests", "npm test -- --bail");
        change.id = Some("c1".into());
        save(&db, &project_id, "unused", change).unwrap();
        assert_eq!(project(&db, &project_id).checks[0].last, None);
    }

    #[test]
    fn what_a_closed_ghost_left_open_is_stopped() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        let mut open = row("r1", &project_id, Some(&chat), CheckState::Running, 100);
        open.run
            .results
            .push(result("c2", "lint", CheckState::Waiting, 100));
        open.run
            .results
            .push(result("c3", "types", CheckState::Passed, 100));
        open.outputs = vec![String::new(); 3];
        run(&db, Command::Put(Box::new(open)));
        run(
            &db,
            Command::Put(Box::new(row(
                "r0",
                &project_id,
                Some(&chat),
                CheckState::Passed,
                50,
            ))),
        );
        run(&db, Command::Unfinished);
        let Reply::Run(Some(read)) = run(&db, Command::Newest(chat)) else {
            panic!("the run is there");
        };
        assert_eq!(read.run.id, "r1");
        assert_eq!(read.run.state, CheckState::Stopped);
        assert_eq!(read.run.reason, Some(CheckStop::Closed));
        assert_eq!(read.run.ended_at, Some(10));
        let states: Vec<_> = read.run.results.iter().map(|result| result.state).collect();
        assert_eq!(
            states,
            [CheckState::Stopped, CheckState::Stopped, CheckState::Passed]
        );
        let Reply::Run(Some(earlier)) = run(&db, Command::Run("r0".into())) else {
            panic!("the run is there");
        };
        assert_eq!(
            earlier.run.state,
            CheckState::Passed,
            "what ended stays as it was"
        );
    }

    #[test]
    fn only_the_newest_runs_keep_what_they_printed() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let (project_id, _) = place_of(&db, &chat);
        for at in 0..OUTPUTS_PER_CHAT + 2 {
            run(
                &db,
                Command::Put(Box::new(row(
                    &format!("r{at:02}"),
                    &project_id,
                    Some(&chat),
                    CheckState::Passed,
                    i64::from(at) * 10,
                ))),
            );
        }
        let printed = |id: &str| match run(&db, Command::Run(id.into())) {
            Reply::Run(Some(row)) => row.outputs[0].clone(),
            _ => panic!("the run is there"),
        };
        assert_eq!(printed("r00"), "");
        assert_eq!(printed("r01"), "");
        assert_eq!(printed("r02"), "printed by r02");
        let Reply::Runs(all) = run(&db, Command::Runs(chat)) else {
            panic!("runs");
        };
        assert_eq!(
            all.len() as u32,
            OUTPUTS_PER_CHAT + 2,
            "what they said is kept"
        );
        // Of the project's page, only the newest few are kept at all.
        for at in 0..RUNS_PER_PROJECT + 2 {
            run(
                &db,
                Command::Put(Box::new(row(
                    &format!("p{at}"),
                    &project_id,
                    None,
                    CheckState::Passed,
                    i64::from(at),
                ))),
            );
        }
        assert!(matches!(
            run(&db, Command::Run("p0".into())),
            Reply::Run(None)
        ));
        assert!(matches!(
            run(&db, Command::Run("p2".into())),
            Reply::Run(Some(_))
        ));
        assert_eq!(project(&db, &project_id).run.unwrap().id, "p6");
        let left: i64 = db
            .conn()
            .query_row(
                "SELECT count(*) FROM check_results WHERE run_id = 'p0'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(left, 0, "its results go with it");
    }

    #[test]
    fn lists_hear_of_what_goes_on_or_went_wrong_last() {
        let db = TestDb::new();
        let chats: Vec<String> = (0..4).map(|at| db.chat(&format!("/{at}"))).collect();
        for (at, (chat, states)) in chats
            .iter()
            .zip([
                vec![CheckState::Passed, CheckState::Failed],
                vec![CheckState::Failed, CheckState::Passed],
                vec![CheckState::Running],
                vec![CheckState::TimedOut],
            ])
            .enumerate()
        {
            let (project_id, _) = place_of(&db, chat);
            for (run_at, state) in states.into_iter().enumerate() {
                run(
                    &db,
                    Command::Put(Box::new(row(
                        &format!("r{at}{run_at}"),
                        &project_id,
                        Some(chat),
                        state,
                        run_at as i64,
                    ))),
                );
            }
        }
        db.conn()
            .execute("UPDATE chats SET archived = 1 WHERE id = ?1", [&chats[3]])
            .unwrap();
        let Reply::Runs(mut standing) = run(&db, Command::Standing) else {
            panic!("runs");
        };
        standing.sort_by(|a, b| a.run.id.cmp(&b.run.id));
        let ids: Vec<_> = standing.iter().map(|row| row.run.id.as_str()).collect();
        assert_eq!(ids, ["r01", "r20"]);
    }
}
