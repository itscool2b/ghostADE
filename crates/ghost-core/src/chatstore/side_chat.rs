//! Side questions stay in a separate namespace. No ordinary chat exists at the side id, so
//! providing it to a regular chat command cannot start a writable process.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};

use ghost_protocol::composer::SteeringState;
use ghost_protocol::side_chat::{SideAnswer, SideChat, SideChoice, SideExchange};
use ghost_protocol::tasks::{BackgroundTask, TaskKind, TaskStatus};
use ghost_protocol::{GhostEvent, PromptOrigin, ToolCall, UiAnswer, UiPrompt, UiRequest};
use rusqlite::{Connection, OptionalExtension, params};

use super::compact::{apply_update, default_tool};
use super::{ChatRecord, ChatStore, Request, StoreError, rows};
use crate::side_chat::{Act, RECORD_BYTES, Told, ToldItem, ToldTurn, clip};

pub(crate) struct Context {
    pub source: ChatRecord,
    pub chats: Vec<SideChat>,
    pub remembered: Option<SideChoice>,
}

pub(crate) struct Save {
    pub about: String,
    pub new_thread: bool,
    pub choice: SideChoice,
    pub exchange: SideExchange,
}

fn remembered_key(device: &str) -> String {
    format!("device/{device}/side-chat-choice")
}

fn active(conn: &Connection, about: &str) -> rusqlite::Result<()> {
    conn.query_row(
        "SELECT 1 FROM chats c JOIN projects p ON p.id=c.project_id \
         WHERE c.id=?1 AND c.deleted=0 AND c.archived=0 AND p.deleted=0 \
         AND NOT EXISTS (SELECT 1 FROM side_chats WHERE chat_id=?1) \
         AND (c.folder_id IS NULL OR EXISTS (SELECT 1 FROM project_folders f WHERE f.id=c.folder_id AND f.deleted=0))",
        [about], |_| Ok(()))
}

fn context(conn: &Connection, device: &str, about: &str) -> rusqlite::Result<Context> {
    active(conn, about)?;
    let source = rows::chat(conn, device, about)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let chats = conn.prepare_cached(
        "SELECT chat_id,title,created_at,updated_at,choice FROM side_chats WHERE about_chat_id=?1 \
         ORDER BY updated_at DESC, chat_id DESC LIMIT 100",
    )?.query_map([about], |row| {
        let saved:String=row.get(4)?;
        Ok(SideChat {
            chat_id: row.get(0)?,
            about: about.into(),
            title: row.get(1)?,
            created_at: row.get(2)?,
            updated_at: row.get(3)?,
            choice: serde_json::from_str(&saved).unwrap_or_default(),
        })
    })?.collect::<rusqlite::Result<_>>()?;
    let remembered: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key=?1",
            [remembered_key(device)],
            |row| row.get(0),
        )
        .optional()?;
    Ok(Context {
        source,
        chats,
        remembered: remembered.and_then(|json| serde_json::from_str(&json).ok()),
    })
}

fn history(conn: &Connection, about: &str, id: &str) -> rusqlite::Result<Vec<SideExchange>> {
    active(conn, about)?;
    conn.query_row(
        "SELECT 1 FROM side_chats WHERE chat_id=?1 AND about_chat_id=?2",
        [id, about],
        |_| Ok(()),
    )?;
    let mut entries:Vec<_>=conn.prepare_cached(
        "SELECT prompt_id, agent_id, question, answer FROM side_answers WHERE side_chat_id=?1 ORDER BY rowid DESC LIMIT 100"
    )?.query_map([id], |row| Ok(SideExchange {
        question: row.get(2)?,
        answer: SideAnswer { side_chat_id:id.into(), prompt_id:row.get(0)?,agent_id:row.get(1)?,text:row.get(3)? },
    }))?.collect::<rusqlite::Result<_>>()?;
    entries.reverse();
    Ok(entries)
}

/// Only a completed exchange is saved. Repeat the ownership and deletion checks in the transaction.
pub(crate) fn save(conn: &Connection, device: &str, now: i64, save: Save) -> rusqlite::Result<()> {
    let Save {
        about,
        new_thread,
        choice,
        exchange: SideExchange { question, answer },
    } = save;
    active(conn, &about)?;
    let choice = serde_json::to_string(&choice)
        .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
    let id = &answer.side_chat_id;
    if new_thread {
        let title = question
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(90)
            .collect::<String>();
        conn.execute("INSERT INTO side_chats(chat_id,about_chat_id,title,choice,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?5)",
             params![id,about,title,choice,now])?;
    } else if conn.execute(
        "UPDATE side_chats SET choice=?3, updated_at=?4 WHERE chat_id=?1 AND about_chat_id=?2",
        params![id, about, choice, now],
    )? != 1
    {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    conn.execute("INSERT INTO side_answers(side_chat_id,prompt_id,agent_id,question,answer) VALUES(?1,?2,?3,?4,?5)",
        params![id,answer.prompt_id,answer.agent_id,question,answer.text])?;
    conn.execute(
        "INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3) \
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
        params![remembered_key(device), choice, now],
    )?;
    Ok(())
}

impl ChatStore {
    pub(crate) async fn side_context(&self, about: String) -> Result<Context, StoreError> {
        let device = self.device_id.clone();
        self.beside("Couldn't open the side chat", move |conn| {
            context(conn, &device, &about)
        })
        .await
    }

    pub(crate) async fn side_history(
        &self,
        about: String,
        id: String,
    ) -> Result<Vec<SideExchange>, StoreError> {
        self.beside("Couldn't read the side chat", move |conn| {
            history(conn, &about, &id)
        })
        .await
    }

    pub(crate) async fn side_record(&self, chat_id: String) -> Result<Telling, StoreError> {
        self.beside("Couldn't read this chat", move |conn| {
            active(conn, &chat_id)?;
            read(
                conn,
                &Read {
                    chat_id,
                    from: 0,
                    budget: RECORD_BYTES,
                    words_only: false,
                },
            )
        })
        .await
    }

    pub(crate) async fn side_save(&self, save: Save) -> Result<(), StoreError> {
        let bytes = save.exchange.question.len() + save.exchange.answer.text.len() + 512;
        let (reply, answer) = tokio::sync::oneshot::channel();
        self.write(
            bytes,
            Request::SideSave {
                save: Box::new(save),
                reply,
            },
            answer,
        )
        .await
    }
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
                Told::Thought(text) | Told::Waits(text) | Told::Wrong(text) => text.len().min(1200),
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
                let question = questions
                    .iter()
                    .find(|asked| asked.id == answer.question_id)?;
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

#[cfg(test)]
mod tests;
