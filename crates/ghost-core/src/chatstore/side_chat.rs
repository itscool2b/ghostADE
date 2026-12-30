//! Side chats in the store (docs/side-chat.md): which chat each is about, who answers in it, and the
//! reading of the chat it is about.
//!
//! A side chat is a chat like any other, so its questions and answers, its agent's sessions, its
//! search for damage and its deletion are those of every chat. Its row in `side_chats` says what
//! else it is, and keeps it out of every list: whatever lists, finds or counts chats leaves out what
//! [`ASIDE`] matches. What its agents used still counts where usage is counted.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};

use ghost_protocol::composer::SteeringState;
use ghost_protocol::side_chat::{SideChat, SideChoice};
use ghost_protocol::tasks::{BackgroundTask, TaskKind, TaskStatus};
use ghost_protocol::{
    GhostEvent, PromptOrigin, ToolCall, UiAnswer, UiPrompt, UiRequest, UsageInfo,
};
use rusqlite::{Connection, OptionalExtension, params};

use super::compact::{apply_update, default_tool};
use super::{AgentSessionRow, ChatRecord, rows};
use crate::side_chat::{Act, Told, ToldItem, ToldTurn, clip};

/// A condition true of a side chat's row, for a query that names its `chats` row `c`.
pub(crate) const ASIDE: &str = "EXISTS(SELECT 1 FROM side_chats aside WHERE aside.chat_id=c.id)";

/// The side chats of one chat its menu lists.
const LISTED: i64 = 100;

pub(crate) enum Command {
    /// Another side chat about `about`, in the same project and folder and on the same host.
    Create {
        id: String,
        about: String,
        choice: SideChoice,
    },
    /// Who answers in a side chat from now on.
    Choose {
        id: String,
        choice: SideChoice,
    },
    /// What the person chose last, on this device: another one has other agents and models.
    Remember(SideChoice),
    /// A chat's side chats, the one asked last first, and what the person chose last.
    List {
        about: String,
    },
    /// The side chats of a chat, for what ends with it.
    Of {
        about: String,
    },
}

pub(crate) enum Reply {
    Created(ChatRecord),
    Done,
    List {
        chats: Vec<SideChat>,
        remembered: Option<SideChoice>,
    },
    Of(Vec<String>),
}

impl Command {
    pub(crate) fn writes(&self) -> bool {
        matches!(
            self,
            Self::Create { .. } | Self::Choose { .. } | Self::Remember(_)
        )
    }

    pub(crate) fn bytes(&self) -> usize {
        512
    }
}

fn invalid(message: &str) -> rusqlite::Error {
    rusqlite::Error::InvalidParameterName(message.into())
}

fn remembered_key(device: &str) -> String {
    format!("device/{device}/side-chat-choice")
}

fn json(choice: &SideChoice) -> rusqlite::Result<String> {
    serde_json::to_string(choice)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
}

/// Who answers in the side chat `chat_id`, as saved; `None` for a chat that is none, or one whose
/// row does not say (then its agent answers as it starts by itself).
pub(crate) fn choice(conn: &Connection, chat_id: &str) -> rusqlite::Result<Option<SideChoice>> {
    let saved: Option<String> = conn
        .prepare_cached("SELECT choice FROM side_chats WHERE chat_id=?1")?
        .query_row([chat_id], |row| row.get(0))
        .optional()?;
    Ok(saved.and_then(|json| serde_json::from_str(&json).ok()))
}

pub(crate) fn execute(
    conn: &Connection,
    device: &str,
    now: i64,
    command: Command,
) -> rusqlite::Result<Reply> {
    match command {
        Command::Create { id, about, choice } => {
            let marks = super::marks::read(conn, &about)?;
            if marks.about.is_some() {
                return Err(invalid("A side chat has no side chats of its own."));
            }
            let made = conn.execute(
                "INSERT INTO chats (id,project_id,folder_id,active_agent,created_at,updated_at,device_id,agent_host) \
                 SELECT ?2,project_id,folder_id,?3,?4,?4,?5,agent_host FROM chats WHERE id=?1 AND deleted=0",
                params![about, id, choice.agent_id, now, device],
            )?;
            if made != 1 {
                return Err(rusqlite::Error::QueryReturnedNoRows);
            }
            conn.execute(
                "INSERT INTO side_chats (chat_id,about_chat_id,created_at,choice) VALUES (?1,?2,?3,?4)",
                params![id, about, now, json(&choice)?],
            )?;
            rows::chat(conn, device, &id)?
                .map(Reply::Created)
                .ok_or(rusqlite::Error::QueryReturnedNoRows)
        }
        Command::Choose { id, choice } => {
            let known = conn.execute(
                "UPDATE side_chats SET choice=?2 WHERE chat_id=?1",
                params![id, json(&choice)?],
            )?;
            if known != 1 {
                return Err(rusqlite::Error::QueryReturnedNoRows);
            }
            conn.execute(
                "UPDATE chats SET active_agent=?2 WHERE id=?1 AND deleted=0",
                params![id, choice.agent_id],
            )?;
            Ok(Reply::Done)
        }
        Command::Remember(choice) => {
            conn.execute(
                "INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3) \
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                params![remembered_key(device), json(&choice)?, now],
            )?;
            Ok(Reply::Done)
        }
        Command::List { about } => {
            let _: i64 = conn.query_row(
                "SELECT 1 FROM chats WHERE id=?1 AND deleted=0",
                [&about],
                |row| row.get(0),
            )?;
            let chats = conn
                .prepare_cached(
                    "SELECT c.id,c.title,s.created_at,c.updated_at,c.active_agent,s.choice \
                     FROM side_chats s JOIN chats c ON c.id=s.chat_id \
                     WHERE s.about_chat_id=?1 AND c.deleted=0 \
                     ORDER BY c.updated_at DESC, c.id DESC LIMIT ?2",
                )?
                .query_map(params![about, LISTED], |row| {
                    let agent: Option<String> = row.get(4)?;
                    let saved: String = row.get(5)?;
                    Ok(SideChat {
                        chat_id: row.get(0)?,
                        about: about.clone(),
                        title: row.get(1)?,
                        created_at: row.get(2)?,
                        updated_at: row.get(3)?,
                        choice: serde_json::from_str(&saved).unwrap_or_else(|_| SideChoice {
                            agent_id: ghost_agents::agent_of(&agent.unwrap_or_default()).to_owned(),
                            ..SideChoice::default()
                        }),
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            let remembered: Option<String> = conn
                .query_row(
                    "SELECT value FROM settings WHERE key=?1",
                    [remembered_key(device)],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(Reply::List {
                chats,
                remembered: remembered.and_then(|json| serde_json::from_str(&json).ok()),
            })
        }
        Command::Of { about } => of(conn, &about).map(Reply::Of),
    }
}

/// The side chats about `about` that are not deleted.
pub(crate) fn of(conn: &Connection, about: &str) -> rusqlite::Result<Vec<String>> {
    conn.prepare_cached(
        "SELECT s.chat_id FROM side_chats s JOIN chats c ON c.id=s.chat_id \
         WHERE s.about_chat_id=?1 AND c.deleted=0",
    )?
    .query_map([about], |row| row.get(0))?
    .collect()
}

/// What to read of a chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Read {
    pub chat_id: String,
    /// From this turn on.
    pub from: u32,
    /// Older turns stay out once this many bytes are read.
    pub budget: usize,
    /// Questions and answers only.
    pub words_only: bool,
}

/// What was read, the oldest turn first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Telling {
    pub turns: Vec<ToldTurn>,
    /// Older turns are there and stayed out.
    pub left_out: bool,
}

/// The rows of one turn that are read at most, the newest first: a turn under way keeps a row for
/// every few words until it ends.
const TURN_ROWS: i64 = 40_000;
/// ...and their bytes.
const TURN_BYTES: usize = 8 * 1024 * 1024;
/// The turns looked at.
const TURNS: i64 = 2_000;
/// A row larger than this is a text of more than anybody is told.
const ROW_BYTES: i64 = 1024 * 1024;
/// Thoughts are told of the newest turns only: they say why, and they are long.
const TURNS_WITH_THOUGHTS: usize = 2;

/// The rows of a turn's stretch of the chat, the newest first. Through the chat's own index, which is
/// the order they are wanted in.
const STRETCH_SQL: &str = "SELECT kind, CASE WHEN octet_length(payload)<=?5 THEN payload END \
     FROM events WHERE chat_id=?1 AND seq>=?2 AND seq<?3 AND kind IN (\
     'turn_started','user_message_delta','steering_status','message_delta','thought_delta',\
     'tool_call','tool_update','permission_requested','permission_resolved','ui_request',\
     'ui_resolved','plan_updated','task_updated','error') ORDER BY seq DESC LIMIT ?4";
/// The words alone.
const WORDS_SQL: &str = "SELECT kind, CASE WHEN octet_length(payload)<=?5 THEN payload END \
     FROM events WHERE chat_id=?1 AND seq>=?2 AND seq<?3 AND kind IN (\
     'turn_started','user_message_delta','steering_status','message_delta') \
     ORDER BY seq DESC LIMIT ?4";

struct TurnRow {
    id: String,
    ordinal: u32,
    agent: String,
    status: String,
    prefix: Option<String>,
    start: u32,
}

/// The newest turns of a chat within the budget, as an asker is told them. Beside the writer: a turn
/// may hold tens of thousands of rows.
pub(crate) fn read(conn: &Connection, what: &Read) -> rusqlite::Result<Telling> {
    let turns: Vec<TurnRow> = conn
        .prepare_cached(
            "SELECT t.id,t.seq,COALESCE(t.source_agent,s.agent_id,c.active_agent,''),t.status,\
             t.continuation_prefix,t.first_event_seq FROM turns t JOIN chats c ON c.id=t.chat_id \
             LEFT JOIN agent_sessions s ON s.id=t.agent_session_id \
             WHERE t.chat_id=?1 AND t.seq>=?2 AND t.first_event_seq IS NOT NULL \
             ORDER BY t.seq DESC LIMIT ?3",
        )?
        .query_map(params![what.chat_id, what.from, TURNS], |row| {
            Ok(TurnRow {
                id: row.get(0)?,
                ordinal: row.get(1)?,
                agent: row.get(2)?,
                status: row.get(3)?,
                prefix: row.get(4)?,
                start: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut told = Telling::default();
    let mut upper = u32::MAX;
    let mut used = 0;
    for (index, turn) in turns.iter().enumerate() {
        if used > what.budget {
            told.left_out = true;
            break;
        }
        let thoughts = !what.words_only && index < TURNS_WITH_THOUGHTS;
        let one = read_turn(conn, what, turn, upper, thoughts)?;
        used += weight(&one);
        told.turns.push(one);
        upper = turn.start;
    }
    told.turns.reverse();
    Ok(told)
}

/// About how many bytes a turn takes once it is written out.
fn weight(turn: &ToldTurn) -> usize {
    64 + turn
        .items
        .iter()
        .map(|item| {
            32 + match &item.what {
                Told::Asked { text, .. } | Told::Said(text) => text.len().min(12 * 1024),
                Told::Thought(text) | Told::Waits(text) | Told::Wrong(text) => {
                    text.len().min(1200)
                }
                Told::Did { line, detail, .. } => {
                    line.len() + detail.as_ref().map_or(0, String::len)
                }
                Told::Steps(steps) => steps.iter().map(|(_, step)| 12 + step.len()).sum(),
            }
        })
        .sum::<usize>()
}

fn read_turn(
    conn: &Connection,
    what: &Read,
    turn: &TurnRow,
    upper: u32,
    thoughts: bool,
) -> rusqlite::Result<ToldTurn> {
    let sql = if what.words_only {
        WORDS_SQL
    } else {
        STRETCH_SQL
    };
    let mut events = Vec::new();
    let mut bytes = 0;
    let mut cut = false;
    let mut statement = conn.prepare_cached(sql)?;
    let mut rows = statement.query(params![
        what.chat_id,
        turn.start,
        upper,
        TURN_ROWS + 1,
        ROW_BYTES
    ])?;
    while let Some(row) = rows.next()? {
        if events.len() as i64 >= TURN_ROWS || bytes > TURN_BYTES {
            cut = true;
            break;
        }
        let kind: String = row.get(0)?;
        if kind == "thought_delta" && !thoughts {
            continue;
        }
        let Some(payload) = row.get::<_, Option<String>>(1)? else {
            continue;
        };
        bytes += payload.len();
        if let Ok(event) = serde_json::from_str::<GhostEvent>(&payload) {
            events.push(event);
        }
    }
    drop(rows);
    let mut fold = Fold::new(turn.prefix.as_deref());
    if cut {
        // The question stands at the beginning, which was not reached.
        for event in beginning(conn, &what.chat_id, turn)? {
            fold.take(event);
        }
    }
    for event in events.into_iter().rev() {
        fold.take(event);
    }
    Ok(ToldTurn {
        turn_id: turn.id.clone(),
        ordinal: turn.ordinal,
        agent_id: ghost_agents::agent_of(&turn.agent).to_owned(),
        status: turn.status.clone(),
        items: fold.items(),
        cut,
    })
}

/// The first rows of a turn: who asked, and what.
fn beginning(
    conn: &Connection,
    chat_id: &str,
    turn: &TurnRow,
) -> rusqlite::Result<Vec<GhostEvent>> {
    let payloads = conn
        .prepare_cached(
            "SELECT payload FROM events WHERE chat_id=?1 AND seq>=?2 AND seq<?2+64 \
             AND kind IN ('turn_started','user_message_delta') ORDER BY seq",
        )?
        .query_map(params![chat_id, turn.start], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut first = None;
    Ok(payloads
        .iter()
        .filter_map(|payload| serde_json::from_str::<GhostEvent>(payload).ok())
        .filter(|event| match event {
            GhostEvent::UserMessageDelta { message_id, .. } => {
                first.get_or_insert_with(|| message_id.clone()) == message_id
            }
            _ => true,
        })
        .collect())
}

/// A turn's events, folded into the things that happened in it, each at the place it began.
struct Fold<'a> {
    /// What Ghost put before the person's words in this prompt.
    prefix: Option<&'a str>,
    origin: PromptOrigin,
    /// The turn's own prompt: every other message of the person's came while it ran.
    own: Option<String>,
    order: Vec<(String, Folding)>,
    at: HashMap<String, usize>,
    /// What became of a message that was sent into the turn.
    sent: BTreeMap<String, SteeringState>,
}

enum Folding {
    Asked(PromptOrigin, String),
    Said(String),
    Thought(String),
    Tool(Box<ToolCall>),
    Task(Box<BackgroundTask>),
    /// A question to the person, and once it is over what they said (`None`: nothing).
    Question(Box<UiRequest>, Option<Option<UiAnswer>>),
    Told(Told),
    Gone,
}

impl<'a> Fold<'a> {
    fn new(prefix: Option<&'a str>) -> Fold<'a> {
        Fold {
            prefix,
            origin: PromptOrigin::Person,
            own: None,
            order: Vec::new(),
            at: HashMap::new(),
            sent: BTreeMap::new(),
        }
    }

    fn slot(&mut self, key: &str, new: impl FnOnce() -> Folding) -> &mut Folding {
        let at = *self.at.entry(key.to_owned()).or_insert_with(|| {
            self.order.push((key.to_owned(), new()));
            self.order.len() - 1
        });
        &mut self.order[at].1
    }

    fn put(&mut self, key: &str, what: Folding) {
        let what = std::cell::Cell::new(Some(what));
        let slot = self.slot(key, || what.take().unwrap_or(Folding::Gone));
        if let Some(what) = what.take() {
            *slot = what;
        }
    }

    fn take(&mut self, event: GhostEvent) {
        match event {
            GhostEvent::TurnStarted { origin, .. } => self.origin = origin.unwrap_or_default(),
            GhostEvent::UserMessageDelta { message_id, text } => {
                let own = self.own.get_or_insert_with(|| message_id.clone()) == &message_id;
                let by = if own {
                    self.origin
                } else {
                    PromptOrigin::of_message(&message_id)
                };
                if let Folding::Asked(_, words) =
                    self.slot(&message_id, || Folding::Asked(by, String::new()))
                {
                    words.push_str(&text);
                }
            }
            GhostEvent::SteeringStatus {
                message_id, state, ..
            } => {
                self.sent.insert(message_id, state);
            }
            GhostEvent::MessageDelta { message_id, text } => {
                if let Folding::Said(words) =
                    self.slot(&message_id, || Folding::Said(String::new()))
                {
                    words.push_str(&text);
                }
            }
            GhostEvent::ThoughtDelta { thought_id, text } => {
                if let Folding::Thought(words) =
                    self.slot(&thought_id, || Folding::Thought(String::new()))
                {
                    words.push_str(&text);
                }
            }
            GhostEvent::ToolCall(call) => {
                let key = call.tool_call_id.clone();
                self.put(&key, Folding::Tool(Box::new(call)));
            }
            GhostEvent::ToolUpdate(update) => {
                let key = update.tool_call_id.clone();
                let slot = self.slot(&key, || Folding::Tool(Box::new(default_tool(&key))));
                if let Folding::Tool(call) = slot {
                    let known = std::mem::replace(call, Box::new(default_tool(&key)));
                    **call = apply_update(*known, update);
                }
            }
            GhostEvent::PermissionRequested(request) => {
                let mut asked = format!("may it go on with \"{}\"?", request.title.trim());
                if let Some(input) = request
                    .raw_input
                    .as_ref()
                    .and_then(|input| input.get("command"))
                    .and_then(serde_json::Value::as_str)
                {
                    asked = format!(
                        "may it run `{}`?",
                        ghost_protocol::commands::hide_secret_flags(input.trim())
                    );
                }
                self.put(&request.request_id, Folding::Told(Told::Waits(asked)));
            }
            GhostEvent::PermissionResolved { request_id, .. } => {
                // What became of it shows in the step it was for.
                self.put(&request_id, Folding::Gone);
            }
            GhostEvent::UiRequest(request) => {
                let key = request.request_id.clone();
                self.put(&key, Folding::Question(Box::new(request), None));
            }
            GhostEvent::UiResolved {
                request_id, answer, ..
            } => {
                if let Folding::Question(_, said) = self.slot(&request_id, || Folding::Gone) {
                    *said = Some(answer);
                }
            }
            GhostEvent::PlanUpdated { entries } => {
                let steps = entries
                    .into_iter()
                    .map(|entry| (entry.status, entry.content))
                    .collect();
                // Where it stands now, at the place of the last word on it.
                self.put("steps", Folding::Gone);
                self.at.remove("steps");
                self.put("steps", Folding::Told(Told::Steps(steps)));
            }
            GhostEvent::TaskUpdated(task) => {
                let key = format!("task {}", task.task_id);
                let next = match self.slot(&key, || Folding::Gone) {
                    Folding::Task(known) => Box::new(BackgroundTask {
                        summary: task.summary.clone().or_else(|| known.summary.take()),
                        ..task
                    }),
                    _ => Box::new(task),
                };
                self.put(&key, Folding::Task(next));
            }
            GhostEvent::Error { message, .. } => {
                let mut hasher = DefaultHasher::new();
                message.hash(&mut hasher);
                self.put(
                    &format!("error {:x}", hasher.finish()),
                    Folding::Told(Told::Wrong(message)),
                );
            }
            _ => {}
        }
    }

    fn items(self) -> Vec<ToldItem> {
        let Fold {
            prefix, own, sent, ..
        } = self;
        self.order
            .into_iter()
            .filter_map(|(key, folding)| {
                let what = match folding {
                    Folding::Asked(by, text) => {
                        let own = own.as_deref() == Some(key.as_str());
                        // Words that never reached the agent are not part of its conversation.
                        if !own
                            && sent
                                .get(&key)
                                .is_some_and(|state| *state != SteeringState::Accepted)
                        {
                            return None;
                        }
                        let text = match prefix.filter(|_| own) {
                            Some(prefix) => text.strip_prefix(prefix).unwrap_or(&text),
                            None => &text,
                        };
                        Told::Asked {
                            by,
                            text: super::memory::without_context(text).trim().to_owned(),
                        }
                    }
                    Folding::Said(text) if text.trim().is_empty() => return None,
                    Folding::Said(text) => Told::Said(text),
                    Folding::Thought(text) if text.trim().is_empty() => return None,
                    Folding::Thought(text) => Told::Thought(text),
                    Folding::Tool(call) => Told::did(&call),
                    Folding::Task(task) => working(&task),
                    Folding::Question(request, None) => Told::Waits(question(&request)),
                    Folding::Question(request, Some(answer)) => Told::Did {
                        act: Act::Other,
                        line: format!("asked the person: {}", first_line(&question(&request))),
                        detail: Some(answered(&request.prompt, answer.as_ref())),
                    },
                    Folding::Told(what) => what,
                    Folding::Gone => return None,
                };
                Some(ToldItem { key, what })
            })
            .collect()
    }
}

fn first_line(text: &str) -> String {
    let mut lines = text.lines();
    let first = lines.next().unwrap_or_default();
    if lines.next().is_some() {
        format!("{first} …")
    } else {
        first.to_owned()
    }
}

/// A background task as one line, with its report once it ended.
fn working(task: &BackgroundTask) -> Told {
    let kind = match task.kind {
        TaskKind::Agent => "a helper agent",
        TaskKind::Command => "a command in the background",
        TaskKind::Other => "a task in the background",
    };
    let mut line = format!("{kind}, \"{}\": ", first_line(task.title.trim()));
    line.push_str(match task.status {
        TaskStatus::Running => "still running",
        TaskStatus::Completed => "finished",
        TaskStatus::Failed => "failed",
        TaskStatus::Stopped => "stopped",
    });
    let detail = if task.status == TaskStatus::Running {
        task.activity.clone()
    } else {
        task.summary.as_deref().map(|summary| clip(summary, 1200))
    };
    Told::Did {
        act: Act::Other,
        line,
        detail: detail.filter(|detail| !detail.trim().is_empty()),
    }
}

fn question(request: &UiRequest) -> String {
    match &request.prompt {
        UiPrompt::Confirm { message }
        | UiPrompt::Input { message, .. }
        | UiPrompt::Notify { message }
        | UiPrompt::Form { message, .. }
        | UiPrompt::Link { message, .. } => message.clone(),
        UiPrompt::Select { message, options } => {
            format!("{message}\n({})", options.join(" / "))
        }
        UiPrompt::Questions { message, questions } => {
            let mut text = message.clone();
            for question in questions {
                let options: Vec<&str> = question
                    .options
                    .iter()
                    .map(|option| option.label.as_str())
                    .collect();
                text.push_str(&format!(
                    "\n{} ({})",
                    question.question,
                    options.join(" / ")
                ));
            }
            text.trim().to_owned()
        }
    }
}

/// What the person said to a question. Of a form only that it was sent: what is typed into one is
/// between the person and who asked for it.
fn answered(prompt: &UiPrompt, answer: Option<&UiAnswer>) -> String {
    let words = match (prompt, answer) {
        (_, None) => "it was not answered".into(),
        (_, Some(UiAnswer::Confirm { yes })) => if *yes { "yes" } else { "no" }.into(),
        (_, Some(UiAnswer::Input { text })) => text.clone(),
        (UiPrompt::Select { options, .. }, Some(UiAnswer::Select { index })) => options
            .get(*index as usize)
            .cloned()
            .unwrap_or_else(|| "it was answered".into()),
        (UiPrompt::Questions { questions, .. }, Some(UiAnswer::Questions { answers })) => answers
            .iter()
            .filter_map(|answer| {
                let question = questions.iter().find(|asked| asked.id == answer.question_id)?;
                let chosen = answer
                    .selected
                    .iter()
                    .filter_map(|index| question.options.get(*index as usize))
                    .map(|option| option.label.as_str())
                    .chain(answer.text.as_deref())
                    .collect::<Vec<_>>()
                    .join(", ");
                Some(format!("{}: {chosen}", first_line(&question.question)))
            })
            .collect::<Vec<_>>()
            .join("\n"),
        (_, Some(UiAnswer::Form { accept: true, .. })) => "it was filled in and sent".into(),
        (_, Some(UiAnswer::Form { accept: false, .. })) => "it was declined".into(),
        _ => "it was answered".into(),
    };
    clip(&words, 1200)
}

/// The session a copy of a chat could begin from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Origin {
    pub session: AgentSessionRow,
    /// Everything said in the chat was said in it: a copy of it leaves nothing out.
    pub whole: bool,
    /// How full it was when its agent last said so.
    pub usage: Option<UsageInfo>,
}

/// The newest session of the chat's agent, and whether all of the chat is in it.
pub(crate) fn origin(conn: &Connection, chat_id: &str) -> rusqlite::Result<Option<Origin>> {
    let Some(session) = rows::latest_agent_session(conn, chat_id)? else {
        return Ok(None);
    };
    let elsewhere: bool = conn
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM turns t LEFT JOIN agent_sessions s ON s.id=t.agent_session_id \
             WHERE t.chat_id=?1 AND (t.source_agent IS NOT NULL OR s.native_session_id IS NOT ?2))",
        )?
        .query_row(params![chat_id, session.native_session_id], |row| {
            row.get(0)
        })?;
    let usage: Option<String> = conn
        .prepare_cached(
            "SELECT payload FROM events WHERE chat_id=?1 AND kind='usage_updated' \
             AND seq>(SELECT MAX(seq) FROM events WHERE chat_id=?1)-20000 \
             ORDER BY seq DESC LIMIT 1",
        )?
        .query_row([chat_id], |row| row.get(0))
        .optional()?;
    Ok(Some(Origin {
        whole: !elsewhere,
        usage: usage.and_then(|payload| match serde_json::from_str(&payload) {
            Ok(GhostEvent::UsageUpdated(usage)) => Some(usage),
            _ => None,
        }),
        session,
    }))
}

/// The newest turn of a chat that ended, by its number.
pub(crate) fn last_ended(conn: &Connection, chat_id: &str) -> rusqlite::Result<Option<u32>> {
    conn.prepare_cached(
        "SELECT seq FROM turns WHERE chat_id=?1 AND status<>'running' ORDER BY seq DESC LIMIT 1",
    )?
    .query_row([chat_id], |row| row.get(0))
    .optional()
}

/// The number of a chat's turn.
pub(crate) fn ordinal_of(
    conn: &Connection,
    chat_id: &str,
    turn_id: &str,
) -> rusqlite::Result<Option<u32>> {
    conn.prepare_cached("SELECT seq FROM turns WHERE id=?2 AND chat_id=?1")?
        .query_row(params![chat_id, turn_id], |row| row.get(0))
        .optional()
}

#[cfg(test)]
mod tests;
