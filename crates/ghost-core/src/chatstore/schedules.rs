//! Schedules as the database keeps them (migration 0027, docs/automations.md).
//!
//! What has to hold whoever asks is held here, inside the write itself: how many schedules there
//! may be, that one has a single run at a time and starts only so many in a day, and that three
//! failures in a row switch it off, which is said once.

use ghost_protocol::schedules::{
    ScheduleChat, ScheduleRunState, ScheduleSkip, ScheduleSkipReason, ScheduleStop,
    ScheduleStopReason, ScheduleStopped, ScheduleWhen, SchedulesChanged, limits,
};
use ghost_protocol::{Autonomy, Millis, PromptOrigin};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

/// Runs of a schedule that are kept: enough to count a day's.
const RUNS_KEPT: u32 = 2 * limits::RUNS_A_DAY;

pub(crate) const NOT_HERE: &str = "This schedule is no longer here.";
/// Why a second run does not start beside one that has not ended.
pub(crate) const STILL_OPEN: &str = "Its last run has not ended yet.";

/// A schedule as the person decided it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Draft {
    pub(crate) name: String,
    pub(crate) message: String,
    pub(crate) folder_id: Option<String>,
    pub(crate) agent: String,
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
    pub(crate) access: Autonomy,
    pub(crate) when: ScheduleWhen,
    pub(crate) chat: ScheduleChat,
    pub(crate) worktree: bool,
}

/// What a schedule has behind it: nothing up to `from`, nor on `day` or before, is due again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Counted {
    pub(crate) from: Millis,
    /// Days since 1970 on the computer's calendar.
    pub(crate) day: Option<i64>,
}

/// What was last set on the chat a schedule goes on in. What the person changes there afterwards
/// stays, until they change the schedule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ChatSet {
    pub(crate) access: Autonomy,
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
}

/// What of a schedule's place was removed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Gone {
    Project,
    Folder,
}

/// One schedule, with what the engine and the page need to know of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stored {
    pub(crate) id: String,
    pub(crate) draft: Draft,
    pub(crate) project_id: Option<String>,
    pub(crate) project_name: Option<String>,
    pub(crate) folder_name: Option<String>,
    pub(crate) gone: Option<Gone>,
    pub(crate) enabled: bool,
    pub(crate) counted: Counted,
    /// The chat it goes on in, while that is neither deleted nor archived.
    pub(crate) chat_id: Option<String>,
    pub(crate) chat_set: Option<ChatSet>,
    pub(crate) skipped: Option<ScheduleSkip>,
    pub(crate) stopped: Option<ScheduleStop>,
    pub(crate) created_at: Millis,
    pub(crate) updated_at: Millis,
    /// The newest run.
    pub(crate) run: Option<Run>,
    /// It has started as often as it may in a day: when it may again.
    pub(crate) rests_until: Option<Millis>,
}

/// How far a run came, as stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunState {
    /// Its chat is being made ready.
    Starting,
    /// The chat took the message.
    Open,
    Ended(Ending),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ending {
    Done,
    Failed,
    Stopped,
}

impl Ending {
    const fn word(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }

    pub(crate) const fn shown(self) -> ScheduleRunState {
        match self {
            Self::Done => ScheduleRunState::Done,
            Self::Failed => ScheduleRunState::Failed,
            Self::Stopped => ScheduleRunState::Stopped,
        }
    }
}

/// How a message that waits in its chat's queue waits there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Queued {
    /// It goes as soon as the chat can take it.
    Goes,
    /// Somebody has to send it on.
    Held,
    /// Another message before it is held.
    Behind,
}

/// How the newest turn a run's message began stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Turn {
    Running,
    Ended(Ending),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Run {
    pub(crate) id: String,
    pub(crate) due_at: Millis,
    pub(crate) by_hand: bool,
    pub(crate) started_at: Millis,
    pub(crate) ended_at: Option<Millis>,
    pub(crate) state: RunState,
    pub(crate) error: Option<String>,
    pub(crate) prompt_id: Option<String>,
    /// Its chat, while that is not deleted.
    pub(crate) chat_id: Option<String>,
    /// Its chat was deleted, or put away.
    pub(crate) chat_left: bool,
    /// What became of its message: the newest turn it began, and whether it waits in the queue.
    pub(crate) turn: Option<Turn>,
    pub(crate) queued: Option<Queued>,
}

impl Run {
    pub(crate) fn over(&self) -> bool {
        matches!(self.state, RunState::Ended(_))
    }
}

pub(crate) enum Command {
    /// Every schedule, oldest first.
    List {
        now: Millis,
    },
    /// Whether a run that is being made ready is still wanted: its schedule was neither deleted
    /// nor, for one that was due, switched off since.
    Wanted {
        run_id: String,
    },
    /// Where a project's folder is on this computer.
    Folder {
        folder_id: String,
        device: String,
    },
    /// Makes one (no `id`) or changes one.
    Save {
        /// A link may only create an initially paused schedule in this project.
        paused_in: Option<String>,
        id: Option<String>,
        draft: Box<Draft>,
        now: Millis,
    },
    Enable {
        project: Option<String>,
        id: String,
        enabled: bool,
        now: Millis,
    },
    Delete {
        id: String,
    },
    /// The person has seen that Ghost switched one off, or every one it did (no `id`).
    Seen {
        id: Option<String>,
    },
    /// A run begins. `as_read` is the schedule's `updated_at` when it was found due: one changed or
    /// switched off since does not start. None when the person asked for it.
    Begin {
        id: String,
        as_read: Option<Millis>,
        due_at: Millis,
        now: Millis,
    },
    /// The chat a run works in, unless the run is not wanted any more. `keep`: and the one the
    /// schedule goes on in.
    Chat {
        run_id: String,
        chat_id: String,
        keep: bool,
    },
    /// The chat took the message: the time it was due at is behind the schedule. Refused, though
    /// recorded, when the run was not wanted any more by then.
    Taken {
        run_id: String,
        prompt_id: String,
        set: Option<ChatSet>,
        counted: Option<Counted>,
    },
    /// A run ended. `counted` for one that failed before its message was taken.
    End {
        run_id: String,
        ending: Ending,
        error: Option<String>,
        counted: Option<Counted>,
        now: Millis,
    },
    /// A run that had ended goes on: its message was sent again.
    Reopen {
        run_id: String,
    },
    /// A run that came to nothing through no fault of its own. `due_again`: its time counts again.
    Undo {
        run_id: String,
        due_again: bool,
    },
    /// A time that went by without a run.
    Skip {
        id: String,
        skip: ScheduleSkip,
        counted: Counted,
    },
    /// Switched off by Ghost.
    Stop {
        id: String,
        why: ScheduleStopReason,
        text: String,
        now: Millis,
    },
}

#[derive(Debug)]
pub(crate) enum Reply {
    List(Vec<Stored>),
    Saved(String),
    /// The run's id, and the schedule as it stands now.
    Begun(String, Box<Stored>),
    Folder(Option<String>),
    /// Why not, in a sentence.
    Refused(String),
    Done,
}

impl Command {
    pub(crate) fn read_only(&self) -> bool {
        matches!(
            self,
            Self::List { .. } | Self::Wanted { .. } | Self::Folder { .. }
        )
    }

    pub(crate) fn bytes(&self) -> usize {
        512 + match self {
            Self::Save { draft, .. } => draft.message.len() + draft.name.len(),
            Self::End {
                error: Some(error), ..
            } => error.len(),
            _ => 0,
        }
    }
}

/// Whether it did something, and what became of it to say.
type Tracked = (Reply, Option<SchedulesChanged>);

fn changed(reply: Reply) -> Tracked {
    (reply, Some(SchedulesChanged::default()))
}

fn refused(why: impl Into<String>) -> Tracked {
    (Reply::Refused(why.into()), None)
}

pub(crate) fn read(conn: &Connection, command: Command) -> rusqlite::Result<Reply> {
    match command {
        Command::List { now } => Ok(Reply::List(list(conn, now)?)),
        Command::Wanted { run_id } => Ok(match unwanted(conn, &run_id)? {
            Some(why) => Reply::Refused(why.into()),
            None => Reply::Done,
        }),
        Command::Folder { folder_id, device } => Ok(Reply::Folder(
            conn.prepare_cached(
                "SELECT path FROM folder_locations WHERE folder_id=?1 AND device_id=?2",
            )?
            .query_row([folder_id, device], |row| row.get(0))
            .optional()?,
        )),
        // `read_only` sends nothing else here.
        _ => Ok(Reply::Refused("This is a write.".into())),
    }
}

/// Executes a write, with what to announce once it is committed.
pub(crate) fn execute_tracked(conn: &Connection, command: Command) -> rusqlite::Result<Tracked> {
    match command {
        Command::List { .. } | Command::Wanted { .. } | Command::Folder { .. } => {
            Ok((read(conn, command)?, None))
        }
        Command::Save {
            id,
            draft,
            now,
            paused_in,
        } => save(conn, id, &draft, now, paused_in.as_deref()),
        Command::Enable {
            id,
            enabled,
            now,
            project,
        } => enable(conn, &id, enabled, now, project.as_deref()),
        Command::Delete { id } => {
            // Its runs go with it. Their chats stay: they are ordinary chats.
            conn.execute("DELETE FROM schedules WHERE id=?1", [&id])?;
            Ok(changed(Reply::Done))
        }
        Command::Seen { id } => {
            let seen = conn.execute(
                "UPDATE schedules SET stopped_seen=1 \
                 WHERE stopped_seen=0 AND (?1 IS NULL OR id=?1)",
                [&id],
            )?;
            Ok((Reply::Done, (seen > 0).then(SchedulesChanged::default)))
        }
        Command::Begin {
            id,
            as_read,
            due_at,
            now,
        } => begin(conn, &id, as_read, due_at, now),
        Command::Chat {
            run_id,
            chat_id,
            keep,
        } => {
            if let Some(why) = unwanted(conn, &run_id)? {
                return Ok(refused(why));
            }
            conn.execute(
                "UPDATE schedule_runs SET chat_id=?2 WHERE id=?1",
                params![run_id, chat_id],
            )?;
            if keep {
                conn.execute(
                    "UPDATE schedules SET chat_id=?2, chat_set=NULL \
                     WHERE id=(SELECT schedule_id FROM schedule_runs WHERE id=?1)",
                    params![run_id, chat_id],
                )?;
            }
            Ok(changed(Reply::Done))
        }
        Command::Taken {
            run_id,
            prompt_id,
            set,
            counted,
        } => {
            let unwanted = unwanted(conn, &run_id)?;
            conn.execute(
                "UPDATE schedule_runs SET state='open', prompt_id=?2 WHERE id=?1 AND state='starting'",
                params![run_id, prompt_id],
            )?;
            if let Some(schedule) = schedule_of(conn, &run_id)? {
                if let Some(set) = &set {
                    conn.execute(
                        "UPDATE schedules SET chat_set=?2 WHERE id=?1",
                        params![schedule, json(set)?],
                    )?;
                }
                if let Some(counted) = counted {
                    count(conn, &schedule, counted)?;
                    conn.execute(
                        "UPDATE schedules SET skipped_at=NULL, skipped_why=NULL WHERE id=?1",
                        [&schedule],
                    )?;
                }
            }
            Ok(changed(match unwanted {
                Some(why) => Reply::Refused(why.into()),
                None => Reply::Done,
            }))
        }
        Command::End {
            run_id,
            ending,
            error,
            counted,
            now,
        } => end(conn, &run_id, ending, error.as_deref(), counted, now),
        Command::Reopen { run_id } => {
            let failed: Option<bool> = conn
                .query_row(
                    "SELECT state='failed' FROM schedule_runs WHERE id=?1 AND ended_at IS NOT NULL \
                     AND NOT EXISTS(SELECT 1 FROM schedule_runs other WHERE \
                     other.schedule_id=schedule_runs.schedule_id AND other.ended_at IS NULL)",
                    [&run_id],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(failed) = failed else {
                return Ok((Reply::Done, None));
            };
            conn.execute(
                "UPDATE schedule_runs SET state='open', ended_at=NULL, error=NULL WHERE id=?1",
                [&run_id],
            )?;
            if failed {
                conn.execute(
                    "UPDATE schedules SET failures=max(failures-1,0) \
                     WHERE id=(SELECT schedule_id FROM schedule_runs WHERE id=?1)",
                    [&run_id],
                )?;
            }
            Ok(changed(Reply::Done))
        }
        Command::Undo { run_id, due_again } => {
            if due_again {
                conn.execute(
                    "UPDATE schedules SET counted_from=min(counted_from, coalesce(-every_minutes*60000,-1)+\
                     (SELECT due_at FROM schedule_runs WHERE id=?1)), done_day=NULL \
                     WHERE id=(SELECT schedule_id FROM schedule_runs WHERE id=?1 AND by_hand=0)",
                    [&run_id],
                )?;
            }
            conn.execute("DELETE FROM schedule_runs WHERE id=?1", [&run_id])?;
            Ok(changed(Reply::Done))
        }
        Command::Skip { id, skip, counted } => {
            count(conn, &id, counted)?;
            conn.execute(
                "UPDATE schedules SET skipped_at=?2, skipped_why=?3 WHERE id=?1",
                params![id, skip.at, skip_word(skip.why)],
            )?;
            Ok(changed(Reply::Done))
        }
        Command::Stop { id, why, text, now } => {
            let stopped = stop(conn, &id, why, &text, now)?;
            Ok(match stopped {
                Some(stopped) => (
                    Reply::Done,
                    Some(SchedulesChanged {
                        stopped: Some(stopped),
                    }),
                ),
                None => (Reply::Done, None),
            })
        }
    }
}

/// Why a run that is being made ready is not wanted any more.
fn unwanted(conn: &Connection, run_id: &str) -> rusqlite::Result<Option<&'static str>> {
    let wanted: Option<bool> = conn
        .query_row(
            "SELECT r.by_hand OR s.enabled FROM schedule_runs r \
             JOIN schedules s ON s.id=r.schedule_id WHERE r.id=?1 AND r.state='starting'",
            [run_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(match wanted {
        Some(true) => None,
        Some(false) => Some("This schedule was switched off meanwhile."),
        None => Some(NOT_HERE),
    })
}

fn save(
    conn: &Connection,
    id: Option<String>,
    draft: &Draft,
    now: Millis,
    paused_in: Option<&str>,
) -> rusqlite::Result<Tracked> {
    let project = match &draft.folder_id {
        None => None,
        Some(folder) => {
            let project: Option<String> = conn
                .prepare_cached(
                    "SELECT f.project_id FROM project_folders f JOIN projects p ON p.id=f.project_id \
                     WHERE f.id=?1 AND f.deleted=0 AND p.deleted=0",
                )?
                .query_row([folder], |row| row.get(0))
                .optional()?;
            let Some(project) = project else {
                return Ok(refused(
                    "This project folder is no longer in Ghost. Choose another.",
                ));
            };
            Some(project)
        }
    };
    if let Some(allowed) = paused_in
        && (id.is_some()
            || project.as_deref() != Some(allowed)
            || draft.access != ghost_protocol::Autonomy::Ask)
    {
        return Ok(refused(NOT_HERE));
    }
    let (every, at, days) = match &draft.when {
        ScheduleWhen::Every { minutes } => (Some(*minutes), None, None),
        ScheduleWhen::At { hour, minute, days } => (
            None,
            Some(u32::from(*hour) * 60 + u32::from(*minute)),
            Some(
                days.iter()
                    .filter(|day| **day < 7)
                    .fold(0u8, |bits, day| bits | (1 << day)),
            ),
        ),
    };
    let same = draft.chat == ScheduleChat::Same;
    let Some(id) = id else {
        let count: u32 = conn.query_row("SELECT COUNT(*) FROM schedules", [], |row| row.get(0))?;
        if count >= limits::SCHEDULES {
            return Ok(refused(format!(
                "You have {} schedules, which is the most. Delete one to add another.",
                limits::SCHEDULES
            )));
        }
        let id = crate::ids::new_id();
        conn.execute(
            "INSERT INTO schedules(id,name,message,project_id,folder_id,agent,model,effort,access,\
             every_minutes,at_minute,at_days,same_chat,worktree,counted_from,created_at,updated_at,enabled) \
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?15,?15,?16)",
            params![
                id,
                draft.name,
                draft.message,
                project,
                draft.folder_id,
                draft.agent,
                draft.model,
                draft.effort,
                access_word(draft.access),
                every,
                at,
                days,
                same,
                draft.worktree,
                now,
                paused_in.is_none(),
            ],
        )?;
        return Ok(changed(Reply::Saved(id)));
    };
    let Some(before) = one(conn, &id, now)? else {
        return Ok(refused(NOT_HERE));
    };
    conn.execute(
        "UPDATE schedules SET name=?2,message=?3,project_id=?4,folder_id=?5,agent=?6,model=?7,\
         effort=?8,access=?9,every_minutes=?10,at_minute=?11,at_days=?12,same_chat=?13,worktree=?14,\
         failures=0,updated_at=?15 WHERE id=?1",
        params![
            id,
            draft.name,
            draft.message,
            project,
            draft.folder_id,
            draft.agent,
            draft.model,
            draft.effort,
            access_word(draft.access),
            every,
            at,
            days,
            same,
            draft.worktree,
            now,
        ],
    )?;
    // Ghost had switched it off, and the person has changed it since: it is on again.
    let again = before.stopped.is_some();
    if again {
        conn.execute(
            "UPDATE schedules SET enabled=1,stopped_at=NULL,stopped_why=NULL,stopped_text=NULL,stopped_seen=1 \
             WHERE id=?1",
            [&id],
        )?;
    }
    // Another time counts from now: what the old one left open is not made up for.
    if again || before.draft.when != draft.when {
        start_afresh(conn, &id, now)?;
    }
    let elsewhere = before.draft.folder_id != draft.folder_id
        || before.draft.agent != draft.agent
        || before.draft.worktree != draft.worktree
        || before.draft.chat != draft.chat;
    if elsewhere {
        conn.execute(
            "UPDATE schedules SET chat_id=NULL,chat_set=NULL WHERE id=?1",
            [&id],
        )?;
    }
    Ok(changed(Reply::Saved(id)))
}

fn enable(
    conn: &Connection,
    id: &str,
    enabled: bool,
    now: Millis,
    project: Option<&str>,
) -> rusqlite::Result<Tracked> {
    let Some(before) = one(conn, id, now)? else {
        return Ok(refused(NOT_HERE));
    };
    if project.is_some() && (enabled || project != before.project_id.as_deref()) {
        return Ok(refused(NOT_HERE));
    }
    if before.enabled == enabled {
        return Ok((Reply::Done, None));
    }
    conn.execute(
        "UPDATE schedules SET enabled=?2,failures=0,stopped_at=NULL,stopped_why=NULL,stopped_text=NULL,\
         stopped_seen=1,updated_at=?3 WHERE id=?1",
        params![id, enabled, now],
    )?;
    if enabled {
        start_afresh(conn, id, now)?;
    }
    Ok(changed(Reply::Done))
}

/// Times before `now` are behind it, whatever it did or did not do.
fn start_afresh(conn: &Connection, id: &str, now: Millis) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE schedules SET counted_from=?2,done_day=NULL,skipped_at=NULL,skipped_why=NULL WHERE id=?1",
        params![id, now],
    )?;
    Ok(())
}

fn begin(
    conn: &Connection,
    id: &str,
    as_read: Option<Millis>,
    due_at: Millis,
    now: Millis,
) -> rusqlite::Result<Tracked> {
    let Some(schedule) = one(conn, id, now)? else {
        return Ok(refused(NOT_HERE));
    };
    if let Some(as_read) = as_read
        && (!schedule.enabled || schedule.updated_at != as_read)
    {
        return Ok(refused("This schedule was changed just now."));
    }
    if schedule.run.as_ref().is_some_and(|run| !run.over()) {
        return Ok(refused(STILL_OPEN));
    }
    if schedule.rests_until.is_some() {
        return Ok(refused(format!(
            "It has started {} times in the last 24 hours, which is the most.",
            limits::RUNS_A_DAY
        )));
    }
    let run_id = crate::ids::new_id();
    conn.execute(
        "INSERT INTO schedule_runs(id,schedule_id,due_at,by_hand,started_at,state) \
         VALUES(?1,?2,?3,?4,?5,'starting')",
        params![run_id, id, due_at, as_read.is_none(), now],
    )?;
    Ok(changed(Reply::Begun(run_id, Box::new(schedule))))
}

fn end(
    conn: &Connection,
    run_id: &str,
    ending: Ending,
    error: Option<&str>,
    counted: Option<Counted>,
    now: Millis,
) -> rusqlite::Result<Tracked> {
    let Some(schedule) = schedule_of(conn, run_id)? else {
        // Deleted while it ran.
        return Ok((Reply::Done, None));
    };
    conn.execute(
        "UPDATE schedule_runs SET state=?2,ended_at=?3,error=?4 WHERE id=?1",
        params![run_id, ending.word(), now, error],
    )?;
    if let Some(counted) = counted {
        count(conn, &schedule, counted)?;
    }
    conn.execute(
        "DELETE FROM schedule_runs WHERE schedule_id=?1 AND ended_at IS NOT NULL AND rowid NOT IN \
         (SELECT rowid FROM schedule_runs WHERE schedule_id=?1 ORDER BY rowid DESC LIMIT ?2)",
        params![schedule, RUNS_KEPT],
    )?;
    if ending != Ending::Failed {
        conn.execute("UPDATE schedules SET failures=0 WHERE id=?1", [&schedule])?;
        return Ok(changed(Reply::Done));
    }
    let failures: u32 = conn.query_row(
        "UPDATE schedules SET failures=failures+1 WHERE id=?1 RETURNING failures",
        [&schedule],
        |row| row.get(0),
    )?;
    let stopped = if failures >= limits::FAILURES {
        let last = error.unwrap_or("It ended with an error.");
        stop(
            conn,
            &schedule,
            ScheduleStopReason::Failed,
            &format!(
                "Its last {} runs failed. The last one: {last}",
                limits::FAILURES
            ),
            now,
        )?
    } else {
        None
    };
    Ok((Reply::Done, Some(SchedulesChanged { stopped })))
}

/// Switches a schedule off, unless it is off: what to tell the person, once.
fn stop(
    conn: &Connection,
    id: &str,
    why: ScheduleStopReason,
    text: &str,
    now: Millis,
) -> rusqlite::Result<Option<ScheduleStopped>> {
    conn.query_row(
        "UPDATE schedules SET enabled=0,stopped_at=?2,stopped_why=?3,stopped_text=?4,stopped_seen=0,updated_at=?2 \
         WHERE id=?1 AND enabled=1 RETURNING id,name,\
         (SELECT chat_id FROM schedule_runs WHERE schedule_id=?1 ORDER BY rowid DESC LIMIT 1)",
        params![id, now, stop_word(why), text],
        |row| {
            Ok(ScheduleStopped {
                id: row.get(0)?,
                name: row.get(1)?,
                text: text.to_owned(),
                chat_id: row.get(2)?,
            })
        },
    )
    .optional()
}

fn count(conn: &Connection, id: &str, counted: Counted) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE schedules SET counted_from=?2,done_day=?3 WHERE id=?1",
        params![id, counted.from, counted.day],
    )?;
    Ok(())
}

fn schedule_of(conn: &Connection, run_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT schedule_id FROM schedule_runs WHERE id=?1",
        [run_id],
        |row| row.get(0),
    )
    .optional()
}

fn json<T: Serialize>(value: &T) -> rusqlite::Result<String> {
    serde_json::to_string(value)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
}

const SELECT: &str = "SELECT s.id,s.name,s.message,s.project_id,s.folder_id,s.agent,s.model,s.effort,\
 s.access,s.every_minutes,s.at_minute,s.at_days,s.same_chat,s.worktree,s.enabled,s.counted_from,\
 s.done_day,s.chat_set,s.skipped_at,s.skipped_why,s.stopped_at,s.stopped_why,s.stopped_text,\
 s.stopped_seen,s.created_at,s.updated_at,p.name,p.deleted,f.display_name,f.deleted,c.id,c.active_agent \
 FROM schedules s LEFT JOIN projects p ON p.id=s.project_id \
 LEFT JOIN project_folders f ON f.id=s.folder_id \
 LEFT JOIN chats c ON c.id=s.chat_id AND c.deleted=0 AND c.archived=0 \
 AND (s.project_id IS NULL OR c.project_id=s.project_id)";

fn list(conn: &Connection, now: Millis) -> rusqlite::Result<Vec<Stored>> {
    conn.prepare_cached(&format!("{SELECT} ORDER BY s.created_at, s.id"))?
        .query_map([], stored)?
        .map(|row| with_runs(conn, row?, now))
        .collect()
}

fn one(conn: &Connection, id: &str, now: Millis) -> rusqlite::Result<Option<Stored>> {
    conn.prepare_cached(&format!("{SELECT} WHERE s.id=?1"))?
        .query_row([id], stored)
        .optional()?
        .map(|row| with_runs(conn, row, now))
        .transpose()
}

fn stored(row: &Row<'_>) -> rusqlite::Result<Stored> {
    let every: Option<u32> = row.get(9)?;
    let when = match every {
        Some(minutes) => ScheduleWhen::Every { minutes },
        None => {
            let minute: u32 = row.get(10)?;
            let days: u8 = row.get(11)?;
            ScheduleWhen::At {
                hour: (minute / 60 % 24) as u8,
                minute: (minute % 60) as u8,
                days: (0..7).filter(|day| days & (1 << day) != 0).collect(),
            }
        }
    };
    let set: Option<String> = row.get(17)?;
    let skipped_at: Option<Millis> = row.get(18)?;
    let skipped_why: Option<String> = row.get(19)?;
    let stopped_at: Option<Millis> = row.get(20)?;
    let stopped_why: Option<String> = row.get(21)?;
    let project_id: Option<String> = row.get(3)?;
    let folder_id: Option<String> = row.get(4)?;
    let project_deleted: Option<bool> = row.get(27)?;
    let folder_deleted: Option<bool> = row.get(29)?;
    let agent: String = row.get(5)?;
    // One the person has given to another agent since is that chat's own matter: the schedule
    // starts a new one with its own.
    let chat_id: Option<String> = row.get(30)?;
    let chat_agent: Option<String> = row.get(31)?;
    let chat_id = chat_id.filter(|_| {
        chat_agent.as_deref().map(ghost_agents::agent_of) == Some(ghost_agents::agent_of(&agent))
    });
    let gone = if project_id.is_some() && project_deleted != Some(false) {
        Some(Gone::Project)
    } else if folder_id.is_some() && folder_deleted != Some(false) {
        Some(Gone::Folder)
    } else {
        None
    };
    Ok(Stored {
        id: row.get(0)?,
        draft: Draft {
            name: row.get(1)?,
            message: row.get(2)?,
            folder_id,
            agent,
            model: row.get(6)?,
            effort: row.get(7)?,
            access: access_of(&row.get::<_, String>(8)?),
            when,
            chat: if row.get(12)? {
                ScheduleChat::Same
            } else {
                ScheduleChat::New
            },
            worktree: row.get(13)?,
        },
        project_id,
        project_name: row.get(26)?,
        folder_name: row.get(28)?,
        gone,
        enabled: row.get(14)?,
        counted: Counted {
            from: row.get(15)?,
            day: row.get(16)?,
        },
        chat_id,
        // Unreadable, it is as if nothing had been set: everything is set again.
        chat_set: set.and_then(|set| serde_json::from_str(&set).ok()),
        skipped: skipped_at.map(|at| ScheduleSkip {
            at,
            why: match skipped_why.as_deref() {
                Some("busy") => ScheduleSkipReason::Busy,
                _ => ScheduleSkipReason::Missed,
            },
        }),
        stopped: match stopped_at {
            Some(at) => Some(ScheduleStop {
                why: match stopped_why.as_deref() {
                    Some("project") => ScheduleStopReason::Project,
                    Some("agent") => ScheduleStopReason::Agent,
                    _ => ScheduleStopReason::Failed,
                },
                at,
                text: row.get::<_, Option<String>>(22)?.unwrap_or_default(),
                unseen: !row.get::<_, bool>(23)?,
            }),
            None => None,
        },
        created_at: row.get(24)?,
        updated_at: row.get(25)?,
        run: None,
        rests_until: None,
    })
}

/// Adds what a schedule's runs say.
fn with_runs(conn: &Connection, schedule: Stored, now: Millis) -> rusqlite::Result<Stored> {
    let run = conn
        .prepare_cached(
            "SELECT r.id,r.due_at,r.by_hand,r.started_at,r.ended_at,r.state,r.error,r.prompt_id,\
             CASE c.deleted WHEN 0 THEN c.id END,\
             c.deleted OR c.archived FROM schedule_runs r LEFT JOIN chats c ON c.id=r.chat_id \
             WHERE r.schedule_id=?1 ORDER BY r.rowid DESC LIMIT 1",
        )?
        .query_row([&schedule.id], |row| {
            Ok(Run {
                id: row.get(0)?,
                due_at: row.get(1)?,
                by_hand: row.get(2)?,
                started_at: row.get(3)?,
                ended_at: row.get(4)?,
                state: match row.get::<_, String>(5)?.as_str() {
                    "starting" => RunState::Starting,
                    "open" => RunState::Open,
                    "done" => RunState::Ended(Ending::Done),
                    "stopped" => RunState::Ended(Ending::Stopped),
                    _ => RunState::Ended(Ending::Failed),
                },
                error: row.get(6)?,
                prompt_id: row.get(7)?,
                chat_id: row.get(8)?,
                chat_left: row.get::<_, Option<bool>>(9)?.unwrap_or(false),
                turn: None,
                queued: None,
            })
        })
        .optional()?;
    let run = match run {
        Some(run) => Some(with_message(conn, run)?),
        None => None,
    };
    // A day's worth of starts, whatever the clock did meanwhile.
    let rests_until = conn
        .prepare_cached(
            "SELECT started_at+?3 FROM schedule_runs WHERE schedule_id=?1 AND started_at>?2-?3 \
             AND started_at<?2+?3 ORDER BY started_at DESC LIMIT 1 OFFSET ?4",
        )?
        .query_row(
            params![schedule.id, now, limits::DAY, limits::RUNS_A_DAY - 1],
            |row| row.get(0),
        )
        .optional()?;
    Ok(Stored {
        run,
        rests_until,
        ..schedule
    })
}

/// The message of a run whose chat may have taken it without that being recorded: Ghost ended in
/// between.
fn unrecorded(conn: &Connection, run: &Run) -> rusqlite::Result<Option<String>> {
    let Some(chat) = &run.chat_id else {
        return Ok(None);
    };
    let queued: Option<String> = conn
        .prepare_cached(
            "SELECT id FROM queued_prompts WHERE chat_id=?1 AND origin=?2 ORDER BY created_at DESC LIMIT 1",
        )?
        .query_row(params![chat, PromptOrigin::Schedule.as_str()], |row| {
            row.get(0)
        })
        .optional()?;
    if queued.is_some() {
        return Ok(queued);
    }
    // A turn's first row says who sent its prompt: the person may have written in this chat too.
    let begun = conn
        .prepare_cached(
            "SELECT t.prompt_id FROM turns t JOIN events e ON e.chat_id=t.chat_id AND e.seq=t.first_event_seq \
             WHERE t.chat_id=?1 AND t.started_at>=?2 AND json_valid(e.payload) \
             AND json_extract(e.payload,'$.origin')=?3 ORDER BY t.seq LIMIT 1",
        )?
        .query_row(
            params![chat, run.started_at, PromptOrigin::Schedule.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    Ok(begun.flatten())
}

/// Adds what became of a run's message.
fn with_message(conn: &Connection, mut run: Run) -> rusqlite::Result<Run> {
    if run.state == RunState::Starting {
        run.prompt_id = unrecorded(conn, &run)?;
    }
    let (Some(chat), Some(prompt)) = (&run.chat_id, &run.prompt_id) else {
        return Ok(run);
    };
    let turn = conn
        .prepare_cached(
            // One the person stopped counts as completed there, and says so in its reason.
            "SELECT CASE stop_reason WHEN 'cancelled' THEN 'interrupted' ELSE status END \
             FROM turns WHERE chat_id=?1 AND prompt_id=?2 ORDER BY seq DESC LIMIT 1",
        )?
        .query_row(params![chat, prompt], |row| row.get::<_, String>(0))
        .optional()?
        .map(|status| match status.as_str() {
            "running" => Turn::Running,
            "completed" => Turn::Ended(Ending::Done),
            "failed" => Turn::Ended(Ending::Failed),
            _ => Turn::Ended(Ending::Stopped),
        });
    let queued = conn
        .prepare_cached(
            "SELECT q.held, EXISTS(SELECT 1 FROM queued_prompts other WHERE other.chat_id=q.chat_id \
             AND other.held=1 AND other.created_at<q.created_at) FROM queued_prompts q WHERE q.id=?1",
        )?
        .query_row([prompt], |row| {
            Ok(match (row.get(0)?, row.get(1)?) {
                (true, _) => Queued::Held,
                (false, true) => Queued::Behind,
                (false, false) => Queued::Goes,
            })
        })
        .optional()?;
    Ok(Run {
        turn,
        queued,
        ..run
    })
}

fn access_word(access: Autonomy) -> &'static str {
    match access {
        Autonomy::Ask => "ask",
        Autonomy::AutoEdit => "auto_edit",
        Autonomy::FullAuto => "full_auto",
    }
}

/// A word nobody wrote is the least a schedule can have.
fn access_of(word: &str) -> Autonomy {
    match word {
        "full_auto" => Autonomy::FullAuto,
        "auto_edit" => Autonomy::AutoEdit,
        _ => Autonomy::Ask,
    }
}

const fn skip_word(why: ScheduleSkipReason) -> &'static str {
    match why {
        ScheduleSkipReason::Missed => "missed",
        ScheduleSkipReason::Busy => "busy",
    }
}

const fn stop_word(why: ScheduleStopReason) -> &'static str {
    match why {
        ScheduleStopReason::Failed => "failed",
        ScheduleStopReason::Project => "project",
        ScheduleStopReason::Agent => "agent",
    }
}

#[cfg(test)]
mod tests;
