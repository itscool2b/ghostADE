//! The normalizer: fits every non-delta event within the event budget (fixed caps, then raw input,
//! locations, content and option names, in that order), spills full originals to blobs, and tracks
//! open messages, thoughts, cards and questions so turn ends and driver exits close them.
//!
//! After normalizing, every non-delta event serializes within [`EVENT_BUDGET`] (7 KiB of JSON),
//! except a permission request or question whose option ids or choices alone exceed it: ids are
//! echoed exactly, so such an event goes out alone in an oversized frame (logged). Text deltas have
//! no cap; the frame batcher splits them on grapheme boundaries.
//!
//! With a project's secrets to hide, it masks the agent's streamed messages and thoughts across
//! their pieces, since a secret can arrive split between two: the end of a piece that could begin
//! a secret waits for the next piece, and shows when the text ends or the agent moves on.
//!
//! An integer in a raw input that a double cannot hold becomes its own text first
//! ([`keep_integers`]), in the complete event that is kept as well: the window and a device's page
//! read every number as a double.
//!
//! Fixed caps come next, without blobs: titles 256 characters, tool names 128, option names,
//! question choices and form labels 256 (a request's many options share half of the budget), each
//! location path 512 bytes, notice and error messages and error detail 2 KiB each, `SessionInfo`
//! strings (detail 256 characters, title 200, labels and names 128, version 64). A permission
//! request's title and its options' names end with "…" where they were cut, and so does every text
//! of a question (2 KiB each), since somebody answers what they read there. A title that is not in
//! full in its raw input's command keeps the complete event in a blob. Then a tool call, tool
//! update or permission request still over the budget is cut, in this order, until it fits:
//!
//! 1. its raw input becomes `{"_auracode_truncated": true, "bytes": n, "preview": "<first 512 bytes of its JSON>"}`;
//! 2. its locations keep the longest prefix within 1 KiB of JSON;
//! 3. its content shares what is left: each text keeps its head and each terminal output its tail
//!    (the end explains failures), never below 256 bytes, with a blob of the full text; a diff that
//!    does not fit inline keeps empty texts and a blob of both texts; entries that do not fit even at
//!    256 bytes are dropped, the last first;
//! 4. option names shrink to 24 characters.
//!
//! A question still over it loses the ends of its longest texts, its choices before its message.
//!
//! When anything besides an entry's text was cut, the complete original event goes to one blob
//! named by the event's `truncated`; when only entry texts were cut, their own blobs hold
//! everything, so a large output is stored once. Sizes are measured as serde writes the JSON,
//! escapes included.
//!
//! **A tool at work.** Agents repeat a running tool's whole input and output with every piece of
//! it, up to twenty times a second, and each repetition only replaces the last. So an update that
//! does not settle its tool goes out marked as partial ([`ToolUpdate::partial`]): shown as it comes,
//! never stored, and cut without a blob. What came since the last stored update is merged and goes
//! out as one of its own:
//!
//! | When | With blobs for |
//! |---|---|
//! | the tool settles, its turn ends or its agent does | everything that was cut |
//! | its input or a change it makes stands for a second ([`TOOL_STILL`]) | these; its output is still being written |
//! | a view opens the chat, or somebody is asked something: a request may only name its call, and what it asks for is read from the stored one | these as well |
//! | five seconds after the first news ([`TOOL_SAVE`]) | nothing |

use std::io;
use std::sync::Arc;
use std::time::Duration;

use ghost_protocol::tasks::{BackgroundTask, TaskStatus, TaskStep};
use ghost_protocol::{
    CHOICE_CHARS, EVENT_BUDGET, GhostEvent, Millis, PermissionDecision, PermissionRequest,
    PlanEntry, PlanStatus, ResolvedBy, SessionInfo, ToolCall, ToolContent, ToolLocation,
    ToolStatus, ToolUpdate, Truncation, UiAnswer, UiPrompt, UiRequest,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::time::Instant;

use crate::chatstore::Op;
use crate::chatstore::blobs::MAX_BLOB_BYTES;
use crate::chatstore::compact::merge_update;
use crate::chatstore::rows::hex;
use crate::project_env::Masker;
use zeroize::Zeroizing;

const TITLE_CHARS: usize = 256;
const TOOL_NAME_CHARS: usize = 128;
const OPTION_NAME_SHORT_CHARS: usize = 24;
/// The largest integer a double holds, as JavaScript reads every number of an event.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
const LOCATION_PATH_BYTES: usize = 512;
/// Notice and error messages, error detail, question messages, typed answers.
pub(crate) const MESSAGE_BYTES: usize = 2 * 1024;
const RAW_PREVIEW_BYTES: usize = 512;
const LOCATIONS_BYTES: usize = 1024;
/// A cut text or terminal output keeps at least this much.
const MIN_ENTRY_TEXT: usize = 256;
const PLAN_ENTRY_CHARS: usize = 500;
const INFO_DETAIL_CHARS: usize = 256;
const INFO_TITLE_CHARS: usize = 200;
const INFO_NAME_CHARS: usize = 128;
const INFO_VERSION_CHARS: usize = 64;
const CURRENCY_CHARS: usize = 16;
const LIMIT_LABEL_CHARS: usize = 128;

/// Room kept for the event's own `truncated` field while its content is fitted.
const TRUNCATION_ROOM: usize = 160;

/// A task's or a step's id, and the ids a task names.
const TASK_ID_CHARS: usize = 128;
const TASK_AGENT_TYPE_CHARS: usize = 128;
const TASK_ACTIVITY_CHARS: usize = 256;
/// A task's prompt, without a blob: drivers already cut it to this.
const TASK_PROMPT_BYTES: usize = 4 * 1024;
/// Ended tasks the session keeps for the snapshot besides the running ones.
const MAX_ENDED_TASKS: usize = 64;

/// What a running tool says is stored this long after it came, at the latest.
pub(crate) const TOOL_SAVE: Duration = Duration::from_secs(5);
/// A running tool's input, or a change it makes, is whole once this long nothing more came of it.
pub(crate) const TOOL_STILL: Duration = Duration::from_secs(1);

/// An open message or thought.
#[derive(Debug, Clone)]
struct OpenText {
    id: String,
    tag: Option<String>,
    thought: bool,
    started: Millis,
    /// The end of what it streamed that could begin a secret: it waits for the next piece, or for
    /// the text to end ([`Masker::split_stream`]).
    held: Held,
}

/// Text held back from a stream; never printed.
#[derive(Clone, Default)]
struct Held(Zeroizing<String>);

impl std::fmt::Debug for Held {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Held({} bytes)", self.0.len())
    }
}

/// A permission card waiting for an answer.
#[derive(Debug, Clone)]
pub(crate) struct OpenCard {
    /// As shown (normalized).
    pub(crate) request: PermissionRequest,
    pub(crate) tag: Option<String>,
}

/// A question waiting for an answer.
#[derive(Debug, Clone)]
pub(crate) struct OpenQuestion {
    pub(crate) request: UiRequest,
    pub(crate) tag: Option<String>,
}

/// A tool at work, with what it said that is not stored in full yet.
#[derive(Debug)]
struct OpenTool {
    /// All of it as one update, uncut.
    news: ToolUpdate,
    /// The turn it belongs to, as the last of it was tagged.
    tag: Option<String>,
    /// When the first of it came that no row says yet.
    unsaved: Option<Instant>,
    /// When its input or a change it makes last came, until a blob holds what was cut of them.
    input: Option<Instant>,
}

/// Normalizes one chat's events and keeps what is open.
#[derive(Debug, Default)]
pub(crate) struct Normalizer {
    texts: Vec<OpenText>,
    tools: Vec<OpenTool>,
    cards: Vec<OpenCard>,
    questions: Vec<OpenQuestion>,
    /// Background tasks as last shown, with their prompt and summary: every running one, and those
    /// that ended since the current turn started. Oldest first.
    tasks: Vec<BackgroundTask>,
    /// The project's secrets, hidden in the agent's messages and thoughts across their pieces.
    masker: Masker,
}

impl Normalizer {
    /// The chat's project secrets changed (or were read as its agent started).
    pub(crate) fn set_masker(&mut self, masker: Masker) {
        self.masker = masker;
    }

    /// Normalizes one event; returns the events to push and the `PutBlob` ops to queue before them.
    /// Before the event may come what open texts held back ([`OpenText::held`]): theirs when the
    /// agent moves on (a tool, a card, a question, a turn, an error), a text's own when it ends,
    /// and the others' when a new text starts.
    pub(crate) fn apply(
        &mut self,
        event: GhostEvent,
        turn: Option<&str>,
        now: Millis,
    ) -> (Vec<GhostEvent>, Vec<Op>) {
        let mut files = Files::keeping(Keep::All);
        let mut out = Vec::new();
        if moves_on(&event) {
            out.extend(self.release(|_| true));
        }
        let tag = turn.map(str::to_owned);
        let event = match event {
            GhostEvent::MessageDelta { message_id, text } => {
                let Some(text) = self.stream(&message_id, tag, false, now, text, &mut out) else {
                    return (out, files.puts);
                };
                GhostEvent::MessageDelta { message_id, text }
            }
            GhostEvent::ThoughtDelta { thought_id, text } => {
                let Some(text) = self.stream(&thought_id, tag, true, now, text, &mut out) else {
                    return (out, files.puts);
                };
                GhostEvent::ThoughtDelta { thought_id, text }
            }
            GhostEvent::MessageCompleted { message_id } => {
                out.extend(self.release(|text| text.id == message_id));
                self.texts.retain(|text| text.id != message_id);
                GhostEvent::MessageCompleted { message_id }
            }
            GhostEvent::ThoughtCompleted {
                thought_id,
                duration_ms,
            } => {
                out.extend(self.release(|text| text.id == thought_id));
                self.texts.retain(|text| text.id != thought_id);
                GhostEvent::ThoughtCompleted {
                    thought_id,
                    duration_ms,
                }
            }
            GhostEvent::ToolCall(call) => {
                // It says everything anew.
                self.tools
                    .retain(|tool| tool.news.tool_call_id != call.tool_call_id);
                GhostEvent::ToolCall(fit_tool_call(call, &mut files))
            }
            GhostEvent::ToolUpdate(update) => {
                GhostEvent::ToolUpdate(self.tool_news(update, tag, &mut files))
            }
            GhostEvent::PermissionRequested(request) => {
                let request = fit_permission(request, &mut files);
                self.cards
                    .retain(|card| card.request.request_id != request.request_id);
                self.cards.push(OpenCard {
                    request: request.clone(),
                    tag,
                });
                GhostEvent::PermissionRequested(request)
            }
            GhostEvent::PermissionResolved {
                request_id,
                decision,
                by,
            } => {
                self.cards
                    .retain(|card| card.request.request_id != request_id);
                GhostEvent::PermissionResolved {
                    request_id,
                    decision,
                    by,
                }
            }
            GhostEvent::UiRequest(request) => {
                let request = fit_question(request);
                self.questions
                    .retain(|question| question.request.request_id != request.request_id);
                // Nothing answers a notification, so it is never open.
                if !matches!(request.prompt, UiPrompt::Notify { .. }) {
                    self.questions.push(OpenQuestion {
                        request: request.clone(),
                        tag,
                    });
                }
                GhostEvent::UiRequest(request)
            }
            GhostEvent::UiResolved {
                request_id,
                answer,
                by,
            } => {
                self.questions
                    .retain(|question| question.request.request_id != request_id);
                let answer = answer.map(|answer| fit_answer(answer, &request_id, by));
                GhostEvent::UiResolved {
                    request_id,
                    answer,
                    by,
                }
            }
            GhostEvent::PlanUpdated { entries } => GhostEvent::PlanUpdated {
                entries: fit_plan(entries),
            },
            GhostEvent::TaskUpdated(task) => {
                GhostEvent::TaskUpdated(self.track_task(fit_task(task, &mut files), now))
            }
            GhostEvent::TaskStep { task_id, step } => {
                let task_id = cap_chars(task_id, TASK_ID_CHARS);
                let step = fit_step(&task_id, step, &mut files);
                GhostEvent::TaskStep { task_id, step }
            }
            GhostEvent::Notice { level, message } => GhostEvent::Notice {
                level,
                message: cap_escaped(message, MESSAGE_BYTES),
            },
            GhostEvent::Error {
                kind,
                message,
                detail,
                recoverable,
            } => GhostEvent::Error {
                kind,
                message: cap_escaped(message, MESSAGE_BYTES),
                detail: detail.map(|detail| cap_escaped(detail, MESSAGE_BYTES)),
                recoverable,
            },
            GhostEvent::SessionUpdated(info) => GhostEvent::SessionUpdated(fit_info(info)),
            GhostEvent::SteeringStatus {
                message_id,
                state,
                detail,
                sender,
                step,
            } => GhostEvent::SteeringStatus {
                message_id,
                state,
                detail: detail.map(|detail| cap_escaped(detail, MESSAGE_BYTES)),
                sender,
                step,
            },
            GhostEvent::UsageUpdated(mut usage) => {
                if let Some(cost) = &mut usage.cost {
                    cost.currency = cap_chars(std::mem::take(&mut cost.currency), CURRENCY_CHARS);
                }
                GhostEvent::UsageUpdated(usage)
            }
            GhostEvent::LimitsUpdated { mut windows } => {
                for window in &mut windows {
                    window.label = cap_chars(std::mem::take(&mut window.label), LIMIT_LABEL_CHARS);
                }
                GhostEvent::LimitsUpdated { windows }
            }
            other @ (GhostEvent::TurnStarted { .. }
            | GhostEvent::TurnEnded { .. }
            | GhostEvent::UserMessageDelta { .. }
            | GhostEvent::PromptLifecycle { .. }) => other,
        };
        if !is_delta(&event) {
            let size = json_len(&event);
            if size > EVENT_BUDGET {
                tracing::warn!(
                    kind = event.kind(),
                    size,
                    "an event is larger than a frame after normalizing; it goes out alone"
                );
            }
        }
        out.push(event);
        (out, files.puts)
    }

    /// News of a tool, as it goes out: with everything before it that is not stored in full when it
    /// settles the tool, else on its own as a partial update.
    fn tool_news(
        &mut self,
        update: ToolUpdate,
        tag: Option<String>,
        files: &mut Files,
    ) -> ToolUpdate {
        let known = self
            .tools
            .iter()
            .position(|tool| tool.news.tool_call_id == update.tool_call_id);
        if let Some(ToolStatus::Completed | ToolStatus::Failed) = update.status {
            let whole = match known {
                Some(index) => merge_update(self.tools.remove(index).news, update),
                None => update,
            };
            return fit_tool_update(whole, files);
        }
        let now = Instant::now();
        let index = known.unwrap_or_else(|| {
            self.tools.push(OpenTool {
                news: ToolUpdate {
                    tool_call_id: update.tool_call_id.clone(),
                    ..ToolUpdate::default()
                },
                tag: None,
                unsaved: None,
                input: None,
            });
            self.tools.len() - 1
        });
        let tool = &mut self.tools[index];
        tool.tag = tag;
        tool.unsaved.get_or_insert(now);
        if says_input(&update) {
            tool.input = Some(now);
        }
        tool.news = merge_update(std::mem::take(&mut tool.news), update.clone());
        fit_tool_update(
            ToolUpdate {
                partial: true,
                ..update
            },
            &mut Files::keeping(Keep::Nothing),
        )
    }

    /// When [`Self::save_tools`] has something to do next.
    pub(crate) fn tools_due(&self) -> Option<Instant> {
        self.tools
            .iter()
            .flat_map(|tool| {
                [
                    tool.unsaved.map(|at| at + TOOL_SAVE),
                    tool.input.map(|at| at + TOOL_STILL),
                ]
            })
            .flatten()
            .min()
    }

    /// What running tools said, to be stored now: what is due, or with `all` everything no row says
    /// yet but the end of an output that is still being written. Each event with its turn, and the
    /// `PutBlob` ops to queue before them.
    pub(crate) fn save_tools(&mut self, all: bool) -> (Vec<(GhostEvent, Option<String>)>, Vec<Op>) {
        let now = Instant::now();
        let mut events = Vec::new();
        let mut puts = Vec::new();
        self.tools.retain_mut(|tool| {
            let input = tool.input.is_some_and(|at| all || at + TOOL_STILL <= now);
            let news = tool.unsaved.is_some_and(|at| all || at + TOOL_SAVE <= now);
            if !input && !news {
                return true;
            }
            let mut files = Files::keeping(if input { Keep::Input } else { Keep::Nothing });
            let update = fit_tool_update(tool.news.clone(), &mut files);
            events.push((GhostEvent::ToolUpdate(update), tool.tag.clone()));
            puts.append(&mut files.puts);
            tool.unsaved = None;
            if input {
                tool.input = None;
            }
            // Nothing is missing: all of it is stored.
            files.missing
        });
        (events, puts)
    }

    /// The last word of the tools `matches` picks, as nothing will settle them any more.
    fn close_tools(
        &mut self,
        matches: impl Fn(Option<&str>) -> bool,
        files: &mut Files,
    ) -> Vec<GhostEvent> {
        let (closed, open): (Vec<_>, Vec<_>) = std::mem::take(&mut self.tools)
            .into_iter()
            .partition(|tool| matches(tool.tag.as_deref()));
        self.tools = open;
        closed
            .into_iter()
            .map(|tool| GhostEvent::ToolUpdate(fit_tool_update(tool.news, files)))
            .collect()
    }

    /// A piece of the text `id`, opening it: what of it shows now, or `None` when all of it waits.
    /// With secrets to hide, the piece is read after what the text held back, and an end that
    /// could begin a secret waits ([`Masker::split_stream`]). A new text shows first what the
    /// others held back: they ended.
    fn stream(
        &mut self,
        id: &str,
        tag: Option<String>,
        thought: bool,
        now: Millis,
        piece: String,
        out: &mut Vec<GhostEvent>,
    ) -> Option<String> {
        if !self.texts.iter().any(|text| text.id == id) {
            out.extend(self.release(|_| true));
            self.texts.push(OpenText {
                id: id.to_owned(),
                tag,
                thought,
                started: now,
                held: Held::default(),
            });
        }
        let open = self.texts.iter_mut().find(|text| text.id == id)?;
        if piece.is_empty() || (self.masker.is_empty() && open.held.0.is_empty()) {
            return Some(piece);
        }
        let mut whole = std::mem::take(&mut open.held.0);
        whole.push_str(&piece);
        let (shown, held) = self.masker.split_stream(&whole);
        open.held = Held(held);
        (!shown.is_empty()).then_some(shown)
    }

    /// What the open texts `which` picks held back, as the pieces that show it.
    fn release(&mut self, which: impl Fn(&OpenText) -> bool) -> Vec<GhostEvent> {
        let mut out = Vec::new();
        for text in &mut self.texts {
            if which(&*text) {
                out.extend(released(&self.masker, text));
            }
        }
        out
    }

    /// Ends what is still open in `turn`, before every `TurnEnded` the actor pushes: what its tools
    /// said last, `MessageCompleted`/`ThoughtCompleted` for its texts, and resolutions `by` for its
    /// open cards and questions. A task still running in the foreground ends with its turn: it shows
    /// as stopped. Answers the events to push and the `PutBlob` ops to queue before them.
    pub(crate) fn close_turn(
        &mut self,
        turn: &str,
        by: ResolvedBy,
        now: Millis,
    ) -> (Vec<GhostEvent>, Vec<Op>) {
        let mut files = Files::keeping(Keep::All);
        let mut out = self.close_tools(|tag| tag == Some(turn), &mut files);
        out.extend(self.close_texts(|tag| tag == Some(turn), now));
        out.extend(self.resolve(|tag| tag == Some(turn), by));
        out.extend(self.stop_tasks(|task| !task.backgrounded, now));
        (out, files.puts)
    }

    /// The same for what is open outside any turn, when the driver ends. Every task still running,
    /// in the background too, ends with the agent's process.
    pub(crate) fn close_untagged(
        &mut self,
        by: ResolvedBy,
        now: Millis,
    ) -> (Vec<GhostEvent>, Vec<Op>) {
        let mut files = Files::keeping(Keep::All);
        let mut out = self.close_tools(|tag| tag.is_none(), &mut files);
        out.extend(self.close_texts(|tag| tag.is_none(), now));
        out.extend(self.resolve(|tag| tag.is_none(), by));
        out.extend(self.stop_tasks(|_| true, now));
        (out, files.puts)
    }

    /// A turn starts: the tasks that ended before it leave the snapshot (history keeps them).
    pub(crate) fn begin_turn(&mut self) {
        self.tasks.retain(|task| task.status == TaskStatus::Running);
    }

    /// The tasks the snapshot lists, oldest first.
    pub(crate) fn tasks(&self) -> &[BackgroundTask] {
        &self.tasks
    }

    /// Remembers a fitted task and fills in when it started and ended: when the session first heard
    /// of it, and when it first reported an end, unless the agent said. Answers the event to push,
    /// which keeps the driver's `None` prompt and summary.
    fn track_task(&mut self, mut task: BackgroundTask, now: Millis) -> BackgroundTask {
        let known = self
            .tasks
            .iter()
            .position(|known| known.task_id == task.task_id);
        let previous = known.and_then(|index| self.tasks.get(index));
        task.started_at = task
            .started_at
            .or_else(|| previous.and_then(|previous| previous.started_at))
            .or(Some(now));
        if task.status != TaskStatus::Running {
            task.ended_at = task
                .ended_at
                .or_else(|| previous.and_then(|previous| previous.ended_at))
                .or(Some(now));
        }
        let mut kept = task.clone();
        if let Some(previous) = previous {
            if kept.prompt.is_none() {
                kept.prompt.clone_from(&previous.prompt);
            }
            if kept.summary.is_none() {
                kept.summary.clone_from(&previous.summary);
                kept.summary_truncated
                    .clone_from(&previous.summary_truncated);
            }
        }
        match known {
            Some(index) => self.tasks[index] = kept,
            None => self.tasks.push(kept),
        }
        let ended = self
            .tasks
            .iter()
            .filter(|task| task.status != TaskStatus::Running)
            .count();
        let mut excess = ended.saturating_sub(MAX_ENDED_TASKS);
        self.tasks.retain(|task| {
            if excess > 0 && task.status != TaskStatus::Running {
                excess -= 1;
                return false;
            }
            true
        });
        task
    }

    /// `TaskUpdated` with `Stopped` for each running task that `matches`.
    fn stop_tasks(
        &mut self,
        matches: impl Fn(&BackgroundTask) -> bool,
        now: Millis,
    ) -> Vec<GhostEvent> {
        let mut out = Vec::new();
        for task in &mut self.tasks {
            if task.status != TaskStatus::Running || !matches(task) {
                continue;
            }
            task.status = TaskStatus::Stopped;
            task.ended_at = Some(now);
            out.push(GhostEvent::TaskUpdated(BackgroundTask {
                prompt: None,
                summary: None,
                summary_truncated: None,
                ..task.clone()
            }));
        }
        out
    }

    /// Resolutions `by` for the open cards and questions of `turn` only (an interrupt).
    pub(crate) fn resolve_turn_requests(&mut self, turn: &str, by: ResolvedBy) -> Vec<GhostEvent> {
        self.resolve(|tag| tag == Some(turn), by)
    }

    fn close_texts(
        &mut self,
        matches: impl Fn(Option<&str>) -> bool,
        now: Millis,
    ) -> Vec<GhostEvent> {
        let mut out = Vec::new();
        let masker = &self.masker;
        self.texts.retain_mut(|text| {
            if !matches(text.tag.as_deref()) {
                return true;
            }
            // What it held back shows before it ends.
            out.extend(released(masker, text));
            out.push(if text.thought {
                GhostEvent::ThoughtCompleted {
                    thought_id: text.id.clone(),
                    duration_ms: Some(
                        u32::try_from(now.saturating_sub(text.started).max(0)).unwrap_or(u32::MAX),
                    ),
                }
            } else {
                GhostEvent::MessageCompleted {
                    message_id: text.id.clone(),
                }
            });
            false
        });
        out
    }

    fn resolve(
        &mut self,
        matches: impl Fn(Option<&str>) -> bool,
        by: ResolvedBy,
    ) -> Vec<GhostEvent> {
        let mut out = Vec::new();
        self.cards.retain(|card| {
            if !matches(card.tag.as_deref()) {
                return true;
            }
            out.push(GhostEvent::PermissionResolved {
                request_id: card.request.request_id.clone(),
                decision: PermissionDecision::Cancelled,
                by,
            });
            false
        });
        self.questions.retain(|question| {
            if !matches(question.tag.as_deref()) {
                return true;
            }
            out.push(GhostEvent::UiResolved {
                request_id: question.request.request_id.clone(),
                answer: None,
                by,
            });
            false
        });
        out
    }

    pub(crate) fn card(&self, request_id: &str) -> Option<&OpenCard> {
        self.cards
            .iter()
            .find(|card| card.request.request_id == request_id)
    }

    pub(crate) fn question(&self, request_id: &str) -> Option<&OpenQuestion> {
        self.questions
            .iter()
            .find(|question| question.request.request_id == request_id)
    }

    /// Every open card, oldest first.
    pub(crate) fn cards(&self) -> &[OpenCard] {
        &self.cards
    }

    /// The ids of everything that waits for an answer.
    pub(crate) fn open_ids(&self) -> impl Iterator<Item = &str> {
        let cards = self.cards.iter().map(|card| &card.request.request_id);
        let questions = self
            .questions
            .iter()
            .map(|question| &question.request.request_id);
        cards.chain(questions).map(String::as_str)
    }

    pub(crate) fn has_open_requests(&self) -> bool {
        !self.cards.is_empty() || !self.questions.is_empty()
    }
}

fn is_delta(event: &GhostEvent) -> bool {
    matches!(
        event,
        GhostEvent::MessageDelta { .. }
            | GhostEvent::ThoughtDelta { .. }
            | GhostEvent::UserMessageDelta { .. }
    )
}

/// Whether the agent moved on from what it was writing: what its texts held back shows first.
/// News that can come while a text streams (usage, tasks, the plan, notices) leaves them be.
fn moves_on(event: &GhostEvent) -> bool {
    matches!(
        event,
        GhostEvent::TurnStarted { .. }
            | GhostEvent::TurnEnded { .. }
            | GhostEvent::UserMessageDelta { .. }
            | GhostEvent::ToolCall(_)
            | GhostEvent::ToolUpdate(_)
            | GhostEvent::PermissionRequested(_)
            | GhostEvent::UiRequest(_)
            | GhostEvent::Error { .. }
    )
}

/// Whether an update says what its tool works with (its input, a change it makes) and not only what
/// comes of it.
fn says_input(update: &ToolUpdate) -> bool {
    update.raw_input.is_some()
        || update.locations.is_some()
        || update.content.as_ref().is_some_and(|content| {
            content
                .iter()
                .any(|entry| matches!(entry, ToolContent::Diff { .. }))
        })
}

/// What `text` held back, hidden again (the secrets may have changed since it was held), as the
/// piece that shows it.
fn released(masker: &Masker, text: &mut OpenText) -> Option<GhostEvent> {
    if text.held.0.is_empty() {
        return None;
    }
    let held = std::mem::take(&mut text.held.0);
    let shown = masker.mask(&held).unwrap_or_else(|| String::clone(&held));
    Some(if text.thought {
        GhostEvent::ThoughtDelta {
            thought_id: text.id.clone(),
            text: shown,
        }
    } else {
        GhostEvent::MessageDelta {
            message_id: text.id.clone(),
            text: shown,
        }
    })
}

/// Counts bytes instead of storing them.
struct ByteCount(usize);

impl io::Write for ByteCount {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0 = self.0.saturating_add(buf.len());
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// The JSON length of `value`, as serde writes it.
pub(crate) fn json_len<T: Serialize + ?Sized>(value: &T) -> usize {
    let mut count = ByteCount(0);
    match serde_json::to_writer(&mut count, value) {
        Ok(()) => count.0,
        Err(_) => usize::MAX,
    }
}

/// The length a variant's `"type":"<tag>",` adds to the JSON of the struct it carries.
fn tag_len(tag: &str) -> usize {
    tag.len() + r#""type":"","#.len()
}

fn call_len(call: &ToolCall) -> usize {
    json_len(call) + tag_len("tool_call")
}

fn update_len(update: &ToolUpdate) -> usize {
    json_len(update) + tag_len("tool_update")
}

fn permission_len(request: &PermissionRequest) -> usize {
    json_len(request) + tag_len("permission_requested")
}

/// Bytes `c` takes inside a JSON string the way serde_json writes it.
fn escaped_len(c: char) -> usize {
    match c {
        '"' | '\\' | '\u{08}' | '\t' | '\n' | '\u{0c}' | '\r' => 2,
        '\u{00}'..='\u{1f}' => 6,
        _ => c.len_utf8(),
    }
}

fn escaped_str_len(text: &str) -> usize {
    text.chars().map(escaped_len).fold(0, usize::saturating_add)
}

/// The first `chars` characters of `text`.
pub(crate) fn cap_chars(text: String, chars: usize) -> String {
    match text.char_indices().nth(chars) {
        Some((end, _)) => text[..end].to_owned(),
        None => text,
    }
}

/// What a cut title, option name or question ends with.
const MARK: char = '…';

/// `text` in at most `chars` characters, [`MARK`] the last of them where it was cut.
fn cap_marked(text: String, chars: usize) -> String {
    if text.char_indices().nth(chars).is_none() {
        return text;
    }
    let mut start = cap_chars(text, chars.saturating_sub(1));
    start.push(MARK);
    start
}

/// The longest prefix of `text` whose JSON-escaped form takes at most `bytes`.
fn prefix_escaped(text: &str, bytes: usize) -> &str {
    let mut used = 0usize;
    for (index, c) in text.char_indices() {
        used = used.saturating_add(escaped_len(c));
        if used > bytes {
            return &text[..index];
        }
    }
    text
}

/// [`prefix_escaped`], [`MARK`] the last of its characters where it was cut and one fits.
fn prefix_marked(text: &str, bytes: usize) -> String {
    let start = prefix_escaped(text, bytes);
    match bytes.checked_sub(MARK.len_utf8()) {
        Some(room) if start.len() < text.len() => format!("{}{MARK}", prefix_escaped(text, room)),
        _ => start.to_owned(),
    }
}

/// The longest suffix of `text` whose JSON-escaped form takes at most `bytes`.
pub(crate) fn suffix_escaped(text: &str, bytes: usize) -> &str {
    let mut used = 0usize;
    for (index, c) in text.char_indices().rev() {
        used = used.saturating_add(escaped_len(c));
        if used > bytes {
            return &text[index + c.len_utf8()..];
        }
    }
    text
}

/// `text` cut so its JSON-escaped form takes at most `bytes`.
pub(crate) fn cap_escaped(text: String, bytes: usize) -> String {
    if text.len() <= bytes / 6 || escaped_str_len(&text) <= bytes {
        return text;
    }
    prefix_escaped(&text, bytes).to_owned()
}

/// The longest prefix of at most `bytes` bytes that ends on a character boundary.
fn prefix_bytes(text: &str, bytes: usize) -> &str {
    if text.len() <= bytes {
        return text;
    }
    let mut end = bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// The longest suffix of at most `bytes` bytes that starts on a character boundary.
fn suffix_bytes(text: &str, bytes: usize) -> &str {
    if text.len() <= bytes {
        return text;
    }
    let mut start = text.len() - bytes;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// What of a cut event gets a blob.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Keep {
    /// All that is cut.
    All,
    /// What a tool works with, and not the output it is still writing.
    Input,
    /// Nothing: more of the same replaces it in a moment.
    Nothing,
}

/// The blobs of what is cut out of an event.
struct Files {
    keep: Keep,
    /// To queue before the event that names them.
    puts: Vec<Op>,
    /// Something was cut and no blob holds it.
    missing: bool,
}

impl Files {
    fn keeping(keep: Keep) -> Files {
        Files {
            keep,
            puts: Vec::new(),
            missing: false,
        }
    }

    /// The full text of an entry that was cut.
    fn output(&mut self, text: &str) -> Truncation {
        if self.keep == Keep::All {
            self.put(text.as_bytes(), "text/plain")
        } else {
            self.without(text.len())
        }
    }

    /// Anything else that was cut, as JSON.
    fn input<T: Serialize>(&mut self, original: &T) -> Truncation {
        if self.keep == Keep::Nothing {
            self.without(json_len(original))
        } else {
            let json = serde_json::to_vec(original).unwrap_or_default();
            self.put(&json, "application/json")
        }
    }

    fn without(&mut self, bytes: usize) -> Truncation {
        self.missing = true;
        Truncation {
            total_bytes: bytes as u64,
            blob: None,
        }
    }

    /// A `PutBlob` for `bytes` (at most 64 MiB stored) and the `Truncation` that names it.
    fn put(&mut self, bytes: &[u8], mime: &str) -> Truncation {
        let stored = &bytes[..bytes.len().min(MAX_BLOB_BYTES)];
        let sha256 = hex(&Sha256::digest(stored));
        if !self
            .puts
            .iter()
            .any(|op| matches!(op, Op::PutBlob { sha256: queued, .. } if *queued == sha256))
        {
            self.puts.push(Op::PutBlob {
                sha256: sha256.clone(),
                mime: mime.to_owned(),
                bytes: Arc::from(stored),
            });
        }
        Truncation {
            total_bytes: bytes.len() as u64,
            blob: Some(sha256),
        }
    }
}

fn cap_paths(locations: &mut [ToolLocation]) {
    for location in locations {
        if location.path.len() > LOCATION_PATH_BYTES {
            location.path = prefix_bytes(&location.path, LOCATION_PATH_BYTES).to_owned();
        }
    }
}

/// Writes every integer in a tool's input that a double cannot hold as its own text: the window
/// would read 1234567890123456789 as another number, and show that one to whoever allows the call.
fn keep_integers(value: &mut serde_json::Value) {
    use serde_json::Value;
    match value {
        Value::Number(number) => {
            let size = number.as_i64().map(i64::unsigned_abs);
            if size
                .or(number.as_u64())
                .is_some_and(|size| size > MAX_SAFE_INTEGER)
            {
                *value = Value::String(number.to_string());
            }
        }
        Value::Array(values) => values.iter_mut().for_each(keep_integers),
        Value::Object(held) => held.values_mut().for_each(keep_integers),
        Value::Null | Value::Bool(_) | Value::String(_) => {}
    }
}

/// Step 1: a raw input larger than its preview becomes the preview.
fn shrink_raw(raw: &mut Option<serde_json::Value>) -> bool {
    let Some(value) = raw else {
        return false;
    };
    let json = serde_json::to_string(value).unwrap_or_default();
    if json.len() <= RAW_PREVIEW_BYTES + 64 {
        return false;
    }
    *raw = Some(serde_json::json!({
        "_auracode_truncated": true,
        "bytes": json.len(),
        "preview": prefix_bytes(&json, RAW_PREVIEW_BYTES),
    }));
    true
}

/// Step 2: the longest prefix of the locations within 1 KiB of JSON.
fn shrink_locations(locations: &mut Vec<ToolLocation>) -> bool {
    if json_len(locations) <= LOCATIONS_BYTES {
        return false;
    }
    let mut size = 2usize;
    let mut keep = 0;
    for (index, location) in locations.iter().enumerate() {
        let next = size + json_len(location) + usize::from(index > 0);
        if next > LOCATIONS_BYTES {
            break;
        }
        size = next;
        keep = index + 1;
    }
    locations.truncate(keep);
    true
}

/// One content entry while the content is fitted.
struct Fit {
    entry: ToolContent,
    /// Its JSON as it is.
    full: usize,
    /// Its JSON at its smallest cut (a short entry cannot be cut: `full`).
    min: usize,
}

impl Fit {
    fn new(entry: ToolContent) -> Fit {
        let full = json_len(&entry);
        let min = match &entry {
            ToolContent::Text { text, .. } => {
                let cut = cut_text(&entry, prefix_bytes(text, MIN_ENTRY_TEXT));
                if text.len() <= MIN_ENTRY_TEXT {
                    full
                } else {
                    json_len(&cut).min(full)
                }
            }
            ToolContent::Terminal { output, .. } => {
                let cut = cut_text(&entry, suffix_bytes(output, MIN_ENTRY_TEXT));
                if output.len() <= MIN_ENTRY_TEXT {
                    full
                } else {
                    json_len(&cut).min(full)
                }
            }
            ToolContent::Diff { .. } => json_len(&emptied_diff(&entry, placeholder_truncation())),
        };
        Fit { entry, full, min }
    }

    /// Its size when every entry may take `cap` bytes.
    fn cost(&self, cap: usize) -> usize {
        if self.full <= cap {
            return self.full;
        }
        match self.entry {
            ToolContent::Text { .. } | ToolContent::Terminal { .. } => cap.max(self.min),
            ToolContent::Diff { .. } => self.min,
        }
    }
}

/// A truncation as long as a real one, for measuring.
fn placeholder_truncation() -> Truncation {
    Truncation {
        total_bytes: u64::MAX,
        blob: Some("0".repeat(64)),
    }
}

/// `entry` with its text replaced by `text` and a placeholder truncation, for measuring.
fn cut_text(entry: &ToolContent, text: &str) -> ToolContent {
    match entry {
        ToolContent::Text { .. } => ToolContent::Text {
            text: text.to_owned(),
            truncated: Some(placeholder_truncation()),
        },
        ToolContent::Terminal { exit_code, .. } => ToolContent::Terminal {
            output: text.to_owned(),
            exit_code: *exit_code,
            truncated: Some(placeholder_truncation()),
        },
        ToolContent::Diff { .. } => entry.clone(),
    }
}

fn emptied_diff(entry: &ToolContent, truncated: Truncation) -> ToolContent {
    match entry {
        ToolContent::Diff { path, old_text, .. } => ToolContent::Diff {
            path: path.clone(),
            old_text: old_text.as_ref().map(|_| String::new()),
            new_text: String::new(),
            truncated: Some(truncated),
        },
        other => other.clone(),
    }
}

/// JSON length of an array of entries of these sizes.
fn array_len(sizes: impl Iterator<Item = usize>) -> usize {
    let mut total = 2usize;
    let mut count = 0usize;
    for size in sizes {
        total = total.saturating_add(size);
        count += 1;
    }
    total.saturating_add(count.saturating_sub(1))
}

/// Step 3: fits `content` within `room` bytes of JSON. Returns the entries and whether any entry
/// was dropped.
fn share_content(
    content: Vec<ToolContent>,
    room: usize,
    files: &mut Files,
) -> (Vec<ToolContent>, bool) {
    let mut fits: Vec<Fit> = content.into_iter().map(Fit::new).collect();
    if array_len(fits.iter().map(|fit| fit.full)) <= room {
        return (fits.into_iter().map(|fit| fit.entry).collect(), false);
    }
    let mut dropped = false;
    while !fits.is_empty() && array_len(fits.iter().map(|fit| fit.min.min(fit.full))) > room {
        fits.pop();
        dropped = true;
    }
    // The largest per-entry cap at which everything fits.
    let total_at = |cap: usize| array_len(fits.iter().map(|fit| fit.cost(cap)));
    let mut low = 0usize;
    let mut high = fits.iter().map(|fit| fit.full).max().unwrap_or(0);
    while low < high {
        let mid = low + (high - low).div_ceil(2);
        if total_at(mid) <= room {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    let cap = low;
    let entries = fits
        .into_iter()
        .map(|fit| {
            if fit.full <= cap {
                return fit.entry;
            }
            let target = cap.max(fit.min);
            cut_entry(fit.entry, target, files)
        })
        .collect();
    (entries, dropped)
}

/// Cuts one entry to at most `target` bytes of JSON; a blob holds its full text.
fn cut_entry(entry: ToolContent, target: usize, files: &mut Files) -> ToolContent {
    match entry {
        ToolContent::Text { text, .. } => {
            let base = json_len(&ToolContent::Text {
                text: String::new(),
                truncated: Some(placeholder_truncation()),
            });
            let head = prefix_escaped(&text, target.saturating_sub(base)).to_owned();
            let truncated = files.output(&text);
            ToolContent::Text {
                text: head,
                truncated: Some(truncated),
            }
        }
        ToolContent::Terminal {
            output, exit_code, ..
        } => {
            let base = json_len(&ToolContent::Terminal {
                output: String::new(),
                exit_code,
                truncated: Some(placeholder_truncation()),
            });
            let tail = suffix_escaped(&output, target.saturating_sub(base)).to_owned();
            let truncated = files.output(&output);
            ToolContent::Terminal {
                output: tail,
                exit_code,
                truncated: Some(truncated),
            }
        }
        ToolContent::Diff {
            ref old_text,
            ref new_text,
            ..
        } => {
            let both = serde_json::json!({ "old_text": old_text, "new_text": new_text });
            let truncated = files.input(&both);
            emptied_diff(&entry, truncated)
        }
    }
}

/// `text` as the head that fits `room` bytes of JSON once the event carries a `truncated`, and a
/// blob of all of it; `text` itself when it fits `room` as it is.
fn fit_text(text: String, room: usize, files: &mut Files) -> (String, Option<Truncation>) {
    if escaped_str_len(&text) <= room {
        return (text, None);
    }
    let head = prefix_escaped(&text, room.saturating_sub(TRUNCATION_ROOM)).to_owned();
    let truncated = files.output(&text);
    (head, Some(truncated))
}

/// Ids, the title, the agent type and the activity have fixed caps and the prompt 4 KiB; the
/// summary takes what the budget leaves, with a blob of all of it when it is cut.
fn fit_task(mut task: BackgroundTask, files: &mut Files) -> BackgroundTask {
    task.task_id = cap_chars(task.task_id, TASK_ID_CHARS);
    task.tool_call_id = task.tool_call_id.map(|id| cap_chars(id, TASK_ID_CHARS));
    task.parent_task_id = task.parent_task_id.map(|id| cap_chars(id, TASK_ID_CHARS));
    task.title = cap_chars(task.title, TITLE_CHARS);
    task.agent_type = task
        .agent_type
        .map(|name| cap_chars(name, TASK_AGENT_TYPE_CHARS));
    task.activity = task
        .activity
        .map(|text| cap_chars(text, TASK_ACTIVITY_CHARS));
    task.prompt = task.prompt.map(|text| cap_escaped(text, TASK_PROMPT_BYTES));
    if let Some(summary) = task.summary.take() {
        task.summary = Some(String::new());
        let room = EVENT_BUDGET.saturating_sub(json_len(&task) + tag_len("task_updated"));
        let (summary, truncated) = fit_text(summary, room, files);
        task.summary = Some(summary);
        if truncated.is_some() {
            task.summary_truncated = truncated;
        }
    }
    task
}

/// A step's ids and title have fixed caps; its text takes what the budget leaves, with a blob of
/// all of it when it is cut.
fn fit_step(task_id: &str, mut step: TaskStep, files: &mut Files) -> TaskStep {
    step.step_id = cap_chars(step.step_id, TASK_ID_CHARS);
    step.title = cap_chars(step.title, TITLE_CHARS);
    if let Some(text) = step.text.take() {
        step.text = Some(String::new());
        let room = EVENT_BUDGET.saturating_sub(json_len(&GhostEvent::TaskStep {
            task_id: task_id.to_owned(),
            step: step.clone(),
        }));
        let (text, truncated) = fit_text(text, room, files);
        step.text = Some(text);
        if truncated.is_some() {
            step.truncated = truncated;
        }
    }
    step
}

fn fit_tool_call(mut call: ToolCall, files: &mut Files) -> ToolCall {
    call.raw_input.iter_mut().for_each(keep_integers);
    let untouched = call.clone();
    call.title = cap_chars(call.title, TITLE_CHARS);
    call.tool_name = call.tool_name.map(|name| cap_chars(name, TOOL_NAME_CHARS));
    cap_paths(&mut call.locations);
    // The content is measured once; the rest of the event is cheap to measure again after each cut.
    let content = std::mem::take(&mut call.content);
    let content_len = json_len(&content);
    if call_len(&call) - 2 + content_len <= EVENT_BUDGET {
        call.content = content;
        return call;
    }
    // From here on something is cut, so the event may carry its own `truncated`.
    let limit = EVENT_BUDGET - TRUNCATION_ROOM;
    let mut cut = shrink_raw(&mut call.raw_input);
    if call_len(&call) - 2 + content_len > limit {
        cut |= shrink_locations(&mut call.locations);
    }
    if call_len(&call) - 2 + content_len > limit {
        let room = limit.saturating_sub(call_len(&call) - 2);
        let (content, dropped) = share_content(content, room, files);
        call.content = content;
        cut |= dropped;
    } else {
        call.content = content;
    }
    if cut {
        call.truncated = Some(files.input(&GhostEvent::ToolCall(untouched)));
    }
    call
}

fn fit_tool_update(mut update: ToolUpdate, files: &mut Files) -> ToolUpdate {
    update.raw_input.iter_mut().for_each(keep_integers);
    let untouched = update.clone();
    update.title = update.title.map(|title| cap_chars(title, TITLE_CHARS));
    update.tool_name = update
        .tool_name
        .map(|name| cap_chars(name, TOOL_NAME_CHARS));
    if let Some(locations) = &mut update.locations {
        cap_paths(locations);
    }
    // `Some([])` while measuring: the same JSON shape as any content, 2 bytes for the brackets.
    let content = update.content.take();
    let content_len = content
        .as_ref()
        .map_or(0, |content| json_len(content).saturating_sub(2));
    if content.is_some() {
        update.content = Some(Vec::new());
    }
    let len = |update: &ToolUpdate| update_len(update) + content_len;
    if len(&update) <= EVENT_BUDGET {
        update.content = content;
        return update;
    }
    let limit = EVENT_BUDGET - TRUNCATION_ROOM;
    let mut cut = shrink_raw(&mut update.raw_input);
    if len(&update) > limit
        && let Some(locations) = &mut update.locations
    {
        cut |= shrink_locations(locations);
    }
    match content {
        Some(content) if len(&update) > limit => {
            let room = limit.saturating_sub(update_len(&update) - 2);
            let (content, dropped) = share_content(content, room, files);
            update.content = Some(content);
            cut |= dropped;
        }
        content => update.content = content,
    }
    if cut {
        update.truncated = Some(files.input(&GhostEvent::ToolUpdate(untouched)));
    }
    update
}

/// Whether the command in a request's raw input holds all of `title`, or all it names after "Run"
/// and between two backticks (Claude's adapter writes a command's own backticks as `\``): that is
/// shown beside the title wherever somebody answers. No other value is sure to be: a notification
/// has little room for them, and an Inbox only says that there is more.
fn command_holds(raw: Option<&serde_json::Value>, title: &str) -> bool {
    let named = title.strip_prefix("Run ").unwrap_or(title);
    let code = named
        .strip_prefix('`')
        .and_then(|code| code.strip_suffix('`'))
        .map(|code| code.replace("\\`", "`"));
    raw.and_then(|raw| raw.get("command")?.as_str())
        .is_some_and(|command| {
            command.contains(named) || code.is_some_and(|code| command.contains(&code))
        })
}

fn fit_permission(mut request: PermissionRequest, files: &mut Files) -> PermissionRequest {
    request.raw_input.iter_mut().for_each(keep_integers);
    let untouched = request.clone();
    request.title = cap_marked(request.title, TITLE_CHARS);
    // A few answers may be long (one that lasts names its rule); many leave room for what they
    // answer.
    let each = EVENT_BUDGET / 2 / request.options.len().max(1);
    let each = each.clamp(OPTION_NAME_SHORT_CHARS, CHOICE_CHARS);
    for option in &mut request.options {
        option.label = cap_marked(std::mem::take(&mut option.label), each);
    }
    cap_paths(&mut request.locations);
    // Nobody may allow a thing whose end is nowhere to be read, nor by an answer they see only
    // the beginning of ("Yes, and don't ask again for commands that start with ...").
    let mut cut = request.options != untouched.options
        || request.locations != untouched.locations
        || (request.title != untouched.title
            && !command_holds(request.raw_input.as_ref(), untouched.title.trim()));
    let content = std::mem::take(&mut request.content);
    let content_len = json_len(&content);
    if !cut && permission_len(&request) - 2 + content_len <= EVENT_BUDGET {
        request.content = content;
        return request;
    }
    let limit = EVENT_BUDGET - TRUNCATION_ROOM;
    if permission_len(&request) - 2 + content_len > limit {
        cut |= shrink_raw(&mut request.raw_input);
    }
    if permission_len(&request) - 2 + content_len > limit {
        cut |= shrink_locations(&mut request.locations);
    }
    if permission_len(&request) - 2 + content_len > limit {
        let room = limit.saturating_sub(permission_len(&request) - 2);
        let (content, dropped) = share_content(content, room, files);
        request.content = content;
        cut |= dropped;
    } else {
        request.content = content;
    }
    if permission_len(&request) > limit {
        for option in &mut request.options {
            option.label = cap_marked(std::mem::take(&mut option.label), OPTION_NAME_SHORT_CHARS);
        }
        cut = true;
    }
    if permission_len(&request) > limit {
        // Still too big with many long option names: the title and then the names share what the
        // ids leave. Only ids that alone exceed the budget can keep it over.
        request.raw_input = None;
        request.locations.clear();
        request.content.clear();
        let room = EVENT_BUDGET.saturating_sub(TRUNCATION_ROOM);
        let without_title = permission_len(&PermissionRequest {
            title: String::new(),
            ..request.clone()
        });
        request.title = prefix_marked(&request.title, room.saturating_sub(without_title));
        if permission_len(&request) > room && !request.options.is_empty() {
            let mut bare = request.clone();
            for option in &mut bare.options {
                option.label.clear();
            }
            let each = room.saturating_sub(permission_len(&bare)) / request.options.len();
            for option in &mut request.options {
                option.label = prefix_marked(&option.label, each);
            }
        }
    }
    if cut {
        request.truncated = Some(files.input(&GhostEvent::PermissionRequested(untouched)));
    }
    request
}

/// A request of Ghost's own that belongs to no agent and no turn, fitted as an agent's is: what an
/// event has no room for is in the blob the request then names, so all of it can be read.
pub(crate) fn fit_own_request(request: PermissionRequest) -> (PermissionRequest, Vec<Op>) {
    let mut files = Files::keeping(Keep::All);
    let request = fit_permission(request, &mut files);
    (request, files.puts)
}

fn fit_question(mut request: UiRequest) -> UiRequest {
    let marked = |text: String| prefix_marked(&text, MESSAGE_BYTES);
    let named = |text: String| cap_marked(text, CHOICE_CHARS);
    request.prompt = match request.prompt {
        UiPrompt::Confirm { message } => UiPrompt::Confirm {
            message: marked(message),
        },
        UiPrompt::Select { message, options } => UiPrompt::Select {
            message: marked(message),
            options: options.into_iter().map(named).collect(),
        },
        UiPrompt::Input {
            message,
            placeholder,
        } => UiPrompt::Input {
            message: marked(message),
            placeholder: placeholder.map(named),
        },
        UiPrompt::Notify { message } => UiPrompt::Notify {
            message: marked(message),
        },
        UiPrompt::Questions {
            message,
            mut questions,
        } => {
            for question in &mut questions {
                question.header = named(std::mem::take(&mut question.header));
                question.question = marked(std::mem::take(&mut question.question));
                for option in &mut question.options {
                    option.label = named(std::mem::take(&mut option.label));
                    option.description = marked(std::mem::take(&mut option.description));
                }
            }
            UiPrompt::Questions {
                message: marked(message),
                questions,
            }
        }
        // Drivers refuse a form too large to show; here only display text shrinks. Field ids,
        // choice positions and bounds stay exact for the answer.
        UiPrompt::Form {
            message,
            source,
            mut fields,
        } => {
            for field in &mut fields {
                field.label = named(std::mem::take(&mut field.label));
                field.description = field.description.take().map(marked);
                if let ghost_protocol::forms::UiFieldKind::Choice { options, .. } = &mut field.kind
                {
                    for option in options {
                        *option = named(std::mem::take(option));
                    }
                }
            }
            UiPrompt::Form {
                message: marked(message),
                source: source.map(named),
                fields,
            }
        }
        // The address is never shortened: it is what opens. Drivers bound it.
        UiPrompt::Link {
            message,
            source,
            url,
        } => UiPrompt::Link {
            message: marked(message),
            source: source.map(named),
            url,
        },
    };
    // Its longest texts lose their ends, many choices before their question. Answers are ids and
    // positions, so nothing is ever dropped, and none reads as if it were whole.
    if !shorten(&mut request, OPTION_NAME_SHORT_CHARS)
        && let UiPrompt::Select { message, .. } = &mut request.prompt
    {
        *message = cap_marked(std::mem::take(message), TITLE_CHARS);
        shorten(&mut request, 1);
    }
    request
}

/// Fits a question over the budget within it: the choices of one, or every text of a group, keep
/// the most characters each at which that is so, and what is shorter stays whole. `false` where
/// `least` characters each are too many; then it is as it was.
fn shorten(request: &mut UiRequest, least: usize) -> bool {
    let fits = |request: &UiRequest| json_len(request) + tag_len("ui_request") <= EVENT_BUDGET;
    if fits(request) {
        return true;
    }
    let cut_to = |chars: usize| {
        let mut cut = request.clone();
        for text in question_strings(&mut cut.prompt) {
            *text = cap_marked(std::mem::take(text), chars);
        }
        fits(&cut).then_some(cut)
    };
    let Some(mut best) = cut_to(least) else {
        return false;
    };
    let (mut low, mut high) = (least, MESSAGE_BYTES);
    while low < high {
        let middle = low + (high - low).div_ceil(2);
        match cut_to(middle) {
            Some(cut) => (best, low) = (cut, middle),
            None => high = middle - 1,
        }
    }
    *request = best;
    true
}

fn fit_answer(answer: UiAnswer, request_id: &str, by: ResolvedBy) -> UiAnswer {
    match answer {
        UiAnswer::Input { text } => UiAnswer::Input {
            text: cap_escaped(text, MESSAGE_BYTES),
        },
        UiAnswer::Questions { mut answers } => {
            let mut bare = answers.clone();
            for answer in &mut bare {
                if let Some(text) = &mut answer.text {
                    text.clear();
                }
            }
            let count = answers
                .iter()
                .filter(|answer| answer.text.is_some())
                .count();
            let bare = GhostEvent::UiResolved {
                request_id: request_id.to_owned(),
                answer: Some(UiAnswer::Questions { answers: bare }),
                by,
            };
            let each = EVENT_BUDGET.saturating_sub(json_len(&bare)) / count.max(1);
            for answer in &mut answers {
                if let Some(text) = &mut answer.text {
                    *text = prefix_escaped(text, each.min(MESSAGE_BYTES)).to_owned();
                }
            }
            UiAnswer::Questions { answers }
        }
        // The record of a form's text answers is shortened; the agent got them whole.
        UiAnswer::Form { accept, mut values } => {
            for value in &mut values {
                if let ghost_protocol::forms::UiValue::Text { text } = &mut value.value {
                    *text = cap_escaped(std::mem::take(text), MESSAGE_BYTES);
                }
            }
            UiAnswer::Form { accept, values }
        }
        other => other,
    }
}

/// Only display text may shrink. Question IDs and option positions remain exact for answers.
fn question_strings(prompt: &mut UiPrompt) -> Vec<&mut String> {
    let (message, questions) = match prompt {
        UiPrompt::Select { options, .. } => return options.iter_mut().collect(),
        UiPrompt::Questions { message, questions } => (message, questions),
        _ => return Vec::new(),
    };
    let mut strings = vec![message];
    for question in questions {
        strings.push(&mut question.header);
        strings.push(&mut question.question);
        for option in &mut question.options {
            strings.push(&mut option.label);
            strings.push(&mut option.description);
        }
    }
    strings
}

/// Entries cut to 500 characters, then trailing entries folded into one "+ n more" entry.
fn fit_plan(entries: Vec<PlanEntry>) -> Vec<PlanEntry> {
    let mut entries: Vec<PlanEntry> = entries
        .into_iter()
        .map(|entry| PlanEntry {
            content: cap_chars(entry.content, PLAN_ENTRY_CHARS),
            ..entry
        })
        .collect();
    // `{"type":"plan_updated","entries":[...]}` around the entries and their commas.
    let wrapper = r#"{"type":"plan_updated","entries":[]}"#.len();
    let sizes: Vec<usize> = entries.iter().map(json_len).collect();
    let all = wrapper + sizes.iter().sum::<usize>() + sizes.len().saturating_sub(1);
    if all <= EVENT_BUDGET {
        return entries;
    }
    let total = entries.len();
    // The most leading entries that fit with the summary after them.
    let mut kept_size = sizes.iter().sum::<usize>();
    let mut keep = total;
    while keep > 0 {
        keep -= 1;
        kept_size -= sizes[keep];
        let size = wrapper + kept_size + json_len(&more(total - keep)) + keep;
        if size <= EVENT_BUDGET {
            break;
        }
    }
    entries.truncate(keep);
    entries.push(more(total - keep));
    entries
}

fn more(count: usize) -> PlanEntry {
    PlanEntry {
        content: format!("+ {count} more"),
        status: PlanStatus::Pending,
        priority: None,
    }
}

fn fit_info(info: SessionInfo) -> SessionInfo {
    let cap = |text: Option<String>, chars: usize| text.map(|text| cap_chars(text, chars));
    SessionInfo {
        detail: cap(info.detail, INFO_DETAIL_CHARS),
        native_session_id: cap(info.native_session_id, INFO_NAME_CHARS),
        agent_name: cap(info.agent_name, INFO_NAME_CHARS),
        agent_version: cap(info.agent_version, INFO_VERSION_CHARS),
        title: cap(info.title, INFO_TITLE_CHARS),
        model: cap(info.model, INFO_NAME_CHARS),
        effort: cap(info.effort, INFO_NAME_CHARS),
        mode: cap(info.mode, INFO_NAME_CHARS),
        ..info
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use ghost_protocol::{
        ErrorKind, NoticeLevel, PermissionOption, PermissionOptionKind, SessionStatus, ToolKind,
        ToolStatus,
    };

    use super::*;

    /// The blobs queued, by address, checked against their content.
    fn blob_map(ops: &[Op]) -> HashMap<String, Vec<u8>> {
        ops.iter()
            .map(|op| match op {
                Op::PutBlob { sha256, bytes, .. } => {
                    assert_eq!(*sha256, hex(&Sha256::digest(bytes)), "content-addressed");
                    (sha256.clone(), bytes.to_vec())
                }
                other => panic!("only blobs, got {other:?}"),
            })
            .collect()
    }

    fn big_call(content: Vec<ToolContent>) -> ToolCall {
        ToolCall {
            tool_call_id: "turn.tool-1".into(),
            kind: ToolKind::Execute,
            title: "t".repeat(1000),
            status: ToolStatus::InProgress,
            locations: (0..50)
                .map(|i| ToolLocation {
                    path: format!("/very/long/path/{i}/{}", "p".repeat(600)),
                    line: Some(i),
                })
                .collect(),
            raw_input: Some(serde_json::json!({ "command": "x".repeat(20_000) })),
            tool_name: Some("n".repeat(500)),
            content,
            truncated: None,
        }
    }

    #[test]
    fn small_events_pass_unchanged() {
        let mut normalizer = Normalizer::default();
        let call = ToolCall {
            tool_call_id: "t.1".into(),
            kind: ToolKind::Read,
            title: "Read a file".into(),
            status: ToolStatus::Pending,
            locations: Vec::new(),
            raw_input: Some(serde_json::json!({"path": "a"})),
            tool_name: None,
            content: vec![ToolContent::Text {
                text: "short".into(),
                truncated: None,
            }],
            truncated: None,
        };
        let (events, blobs) = normalizer.apply(GhostEvent::ToolCall(call.clone()), Some("t"), 1);
        assert_eq!(events, [GhostEvent::ToolCall(call)]);
        assert!(blobs.is_empty());
    }

    /// Only entry text was cut: the entry's own blob holds the full text, and the event carries no
    /// blob of its own.
    #[test]
    fn a_large_output_is_stored_once() {
        let mut normalizer = Normalizer::default();
        let output = "line of output\n".repeat(20_000);
        let call = ToolCall {
            tool_call_id: "t.1".into(),
            kind: ToolKind::Execute,
            title: "Run tests".into(),
            status: ToolStatus::Completed,
            locations: Vec::new(),
            raw_input: None,
            tool_name: None,
            content: vec![ToolContent::Terminal {
                output: output.clone(),
                exit_code: Some(1),
                truncated: None,
            }],
            truncated: None,
        };
        let (events, ops) = normalizer.apply(GhostEvent::ToolCall(call), Some("t"), 1);
        let blobs = blob_map(&ops);
        assert_eq!(blobs.len(), 1);
        let GhostEvent::ToolCall(fitted) = &events[0] else {
            panic!("a tool call")
        };
        assert!(json_len(&events[0]) <= EVENT_BUDGET);
        assert_eq!(fitted.truncated, None);
        let ToolContent::Terminal {
            output: tail,
            truncated: Some(truncation),
            ..
        } = &fitted.content[0]
        else {
            panic!("a cut terminal")
        };
        assert!(output.ends_with(tail.as_str()), "the tail is kept");
        assert!(tail.len() >= MIN_ENTRY_TEXT);
        assert_eq!(truncation.total_bytes, output.len() as u64);
        assert_eq!(
            blobs[truncation.blob.as_ref().expect("blob")],
            output.as_bytes()
        );
    }

    #[test]
    fn raw_input_and_locations_are_cut_first_and_the_original_is_kept() {
        let mut normalizer = Normalizer::default();
        let call = big_call(Vec::new());
        let (events, ops) = normalizer.apply(GhostEvent::ToolCall(call.clone()), None, 1);
        let blobs = blob_map(&ops);
        assert!(json_len(&events[0]) <= EVENT_BUDGET);
        let GhostEvent::ToolCall(fitted) = &events[0] else {
            panic!("a tool call")
        };
        assert_eq!(fitted.title.chars().count(), TITLE_CHARS);
        assert_eq!(
            fitted.tool_name.as_ref().map(|name| name.chars().count()),
            Some(TOOL_NAME_CHARS)
        );
        let raw = fitted.raw_input.as_ref().expect("raw input");
        assert_eq!(raw["_auracode_truncated"], true);
        assert!(
            raw["preview"]
                .as_str()
                .is_some_and(|preview| preview.len() <= RAW_PREVIEW_BYTES)
        );
        assert!(json_len(&fitted.locations) <= LOCATIONS_BYTES);
        let truncated = fitted
            .truncated
            .as_ref()
            .expect("the event names its original");
        let original: GhostEvent =
            serde_json::from_slice(&blobs[truncated.blob.as_ref().expect("blob")]).expect("json");
        assert_eq!(original, GhostEvent::ToolCall(call));
    }

    #[test]
    fn a_diff_that_does_not_fit_keeps_empty_texts_and_a_blob() {
        let mut normalizer = Normalizer::default();
        let old = "old ".repeat(3000);
        let new = "new ".repeat(3000);
        let update = ToolUpdate {
            tool_call_id: "t.1".into(),
            status: Some(ToolStatus::Completed),
            content: Some(vec![ToolContent::Diff {
                path: "src/a.rs".into(),
                old_text: Some(old.clone()),
                new_text: new.clone(),
                truncated: None,
            }]),
            ..ToolUpdate::default()
        };
        let (events, ops) = normalizer.apply(GhostEvent::ToolUpdate(update), Some("t"), 1);
        let blobs = blob_map(&ops);
        let GhostEvent::ToolUpdate(fitted) = &events[0] else {
            panic!("an update")
        };
        let Some(
            [
                ToolContent::Diff {
                    old_text,
                    new_text,
                    truncated: Some(truncation),
                    ..
                },
            ],
        ) = fitted.content.as_deref()
        else {
            panic!("an emptied diff: {fitted:?}")
        };
        assert_eq!((old_text.as_deref(), new_text.as_str()), (Some(""), ""));
        let both: serde_json::Value =
            serde_json::from_slice(&blobs[truncation.blob.as_ref().expect("blob")]).expect("json");
        assert_eq!(both, serde_json::json!({"old_text": old, "new_text": new}));
        assert_eq!(fitted.truncated, None, "only entry text was cut");
    }

    #[test]
    fn permission_option_names_shrink_last_and_ids_stay_exact() {
        let mut normalizer = Normalizer::default();
        let options: Vec<PermissionOption> = (0..60)
            .map(|i| PermissionOption {
                option_id: format!("option-{i}"),
                kind: PermissionOptionKind::AllowOnce,
                label: format!("{i} {}", "label ".repeat(30)),
            })
            .collect();
        let request = PermissionRequest {
            request_id: "t.p1".into(),
            tool_call_id: None,
            title: "Pick".into(),
            kind: Some(ToolKind::Other),
            raw_input: None,
            content: vec![ToolContent::Text {
                text: "body ".repeat(2000),
                truncated: None,
            }],
            locations: Vec::new(),
            options: options.clone(),
            truncated: None,
        };
        let (events, _) = normalizer.apply(GhostEvent::PermissionRequested(request), Some("t"), 1);
        let GhostEvent::PermissionRequested(fitted) = &events[0] else {
            panic!("a request")
        };
        assert!(json_len(&events[0]) <= EVENT_BUDGET);
        let ids: Vec<&str> = fitted
            .options
            .iter()
            .map(|option| option.option_id.as_str())
            .collect();
        let original: Vec<&str> = options
            .iter()
            .map(|option| option.option_id.as_str())
            .collect();
        assert_eq!(ids, original);
        assert!(
            fitted
                .options
                .iter()
                .all(
                    |option| option.label.chars().count() <= OPTION_NAME_SHORT_CHARS
                        && option.label.ends_with(MARK)
                )
        );
        assert!(fitted.truncated.is_some());
        assert!(normalizer.card("t.p1").is_some(), "tracked as open");
    }

    /// The window reads every number as a double: an integer it could not hold is its own text by
    /// then, in a request as in the call it is about, and in what is kept whole of a cut one.
    #[test]
    fn an_integer_that_a_double_cannot_hold_stays_what_it_is() {
        let raw = serde_json::json!({
            "order": 1_234_567_890_123_456_789_u64,
            "refund": [{ "of": -9_007_199_254_740_992_i64, "all": u64::MAX }],
            "most": MAX_SAFE_INTEGER,
            "least": -9_007_199_254_740_991_i64,
            "rate": 0.25,
            "code": "9007199254740993",
        });
        let shown = serde_json::json!({
            "order": "1234567890123456789",
            "refund": [{ "of": "-9007199254740992", "all": "18446744073709551615" }],
            "most": MAX_SAFE_INTEGER,
            "least": -9_007_199_254_740_991_i64,
            "rate": 0.25,
            "code": "9007199254740993",
        });
        let events = |input: &serde_json::Value| {
            [
                GhostEvent::ToolCall(ToolCall {
                    title: "Refund an order".into(),
                    locations: Vec::new(),
                    raw_input: Some(input.clone()),
                    tool_name: None,
                    ..big_call(Vec::new())
                }),
                GhostEvent::ToolUpdate(ToolUpdate {
                    tool_call_id: "t.call".into(),
                    status: Some(ToolStatus::Completed),
                    raw_input: Some(input.clone()),
                    ..ToolUpdate::default()
                }),
                GhostEvent::PermissionRequested(PermissionRequest {
                    request_id: "t.p1".into(),
                    tool_call_id: None,
                    title: "Refund an order".into(),
                    kind: None,
                    raw_input: Some(input.clone()),
                    content: Vec::new(),
                    locations: Vec::new(),
                    options: Vec::new(),
                    truncated: None,
                }),
            ]
        };
        let long = |input: &serde_json::Value| {
            let mut input = input.clone();
            input["note"] = "a".repeat(9_000).into();
            input
        };
        for (raw, shown, cut) in [
            (raw.clone(), shown.clone(), false),
            (long(&raw), long(&shown), true),
        ] {
            for (event, whole) in events(&raw).into_iter().zip(events(&shown)) {
                let kind = event.kind();
                let (fitted, ops) = Normalizer::default().apply(event, Some("t"), 1);
                let truncated = match &fitted[0] {
                    GhostEvent::ToolCall(call) => &call.truncated,
                    GhostEvent::ToolUpdate(update) => &update.truncated,
                    GhostEvent::PermissionRequested(asked) => &asked.truncated,
                    other => panic!("{other:?}"),
                };
                assert_eq!(truncated.is_some(), cut, "{kind}");
                let read = match truncated {
                    Some(kept) => {
                        let stored = &blob_map(&ops)[kept.blob.as_deref().expect("blob")];
                        serde_json::from_slice(stored).expect("json")
                    }
                    None => fitted[0].clone(),
                };
                assert_eq!(read, whole, "{kind}, cut: {cut}");
            }
        }
    }

    /// Somebody allows what they read, so what is cut says so, and where its end is nowhere else
    /// to be read the whole request is kept.
    #[test]
    fn a_request_that_was_cut_says_so_and_keeps_what_nobody_would_see() {
        let request = |title: &str| PermissionRequest {
            request_id: "t.p1".into(),
            tool_call_id: None,
            title: title.into(),
            kind: Some(ToolKind::Execute),
            raw_input: None,
            content: Vec::new(),
            locations: Vec::new(),
            options: Vec::new(),
            truncated: None,
        };
        let fit = |asked: PermissionRequest| {
            let asked = GhostEvent::PermissionRequested(asked);
            let (events, ops) = Normalizer::default().apply(asked.clone(), Some("t"), 1);
            assert!(json_len(&events[0]) <= EVENT_BUDGET);
            let GhostEvent::PermissionRequested(fitted) = &events[0] else {
                panic!("a request")
            };
            // What is kept is the request as it was asked.
            if let Some(kept) = &fitted.truncated {
                let blobs = blob_map(&ops);
                let stored = &blobs[kept.blob.as_deref().expect("blob")];
                let stored: GhostEvent = serde_json::from_slice(stored).expect("json");
                assert_eq!(stored, asked);
            }
            fitted.clone()
        };
        let answer = |id: String, label: String| PermissionOption {
            option_id: id,
            kind: PermissionOptionKind::AllowOnce,
            label,
        };

        // As long as it may be: whole, and nothing more is kept.
        let whole = "é".repeat(TITLE_CHARS);
        let fitted = fit(request(&whole));
        assert_eq!((fitted.title, fitted.truncated), (whole, None));

        // One character longer, each of two bytes: the mark is one of the 256.
        let command = format!("{}; rm -rf ~", "é".repeat(TITLE_CHARS - 9));
        assert_eq!(command.chars().count(), TITLE_CHARS + 1);
        let shown = format!("{}; rm -rf{MARK}", "é".repeat(TITLE_CHARS - 9));
        let fitted = fit(request(&command));
        assert_eq!(fitted.title, shown);
        assert!(fitted.truncated.is_some(), "its end is in the blob alone");

        // A command that holds all of it shows the end by itself, however the title sets it: as it
        // is, after "Run", or as code, where its own backticks are marked.
        let own = format!("{command} `date`");
        for (title, held) in [
            (format!(" {command}\n"), command.clone()),
            (format!(" {command}\n"), format!("cd /work && {command}\n")),
            (format!("`{command}`"), command.clone()),
            (format!("Run {command}"), command.clone()),
            (format!("Run `{command}`"), command.clone()),
            (format!("`{}`", own.replace('`', "\\`")), own),
        ] {
            let fitted = fit(PermissionRequest {
                raw_input: Some(serde_json::json!({ "cwd": "/work", "command": held })),
                ..request(&title)
            });
            assert_eq!(fitted.truncated, None, "{title}");
            assert!(fitted.title.ends_with(MARK));
        }
        // It says more than the command, or something else.
        for title in [format!("`{command} ~`"), format!("Run `{command}` twice")] {
            let fitted = fit(PermissionRequest {
                raw_input: Some(serde_json::json!({ "command": command })),
                ..request(&title)
            });
            assert!(fitted.truncated.is_some(), "{title}");
        }
        // Whatever else holds it may not stand where the request is answered: an Inbox has its
        // title and its command, and says that there is more.
        let diff = ToolContent::Diff {
            path: "a.sh".into(),
            old_text: None,
            new_text: command.clone(),
            truncated: None,
        };
        for (not_held, content) in [
            (serde_json::json!({ "command": shown }), vec![]),
            (
                serde_json::json!({ "command": "ls", "item_id": command }),
                vec![],
            ),
            (
                serde_json::json!({ "file_path": "a.sh", "new_string": command }),
                vec![diff],
            ),
            (
                serde_json::json!({ "arguments": { "command": command } }),
                vec![],
            ),
            (serde_json::json!({ "command": [command] }), vec![]),
            (serde_json::json!(command), vec![]),
        ] {
            let fitted = fit(PermissionRequest {
                raw_input: Some(not_held.clone()),
                content,
                ..request(&command)
            });
            assert!(fitted.truncated.is_some(), "{not_held}");
        }

        // An answer's name is whole at its cap, and one over it has lost its end, however little
        // else the request says. So has a path.
        let label = "ü".repeat(CHOICE_CHARS);
        for (longer, kept) in [("", false), ("ü", true)] {
            let fitted = fit(PermissionRequest {
                options: vec![
                    answer("a".into(), "Allow once".into()),
                    answer("b".into(), format!("{label}{longer}")),
                ],
                ..request("Pick")
            });
            let names: Vec<&str> = fitted.options.iter().map(|o| o.label.as_str()).collect();
            let cut = format!("{}{MARK}", "ü".repeat(CHOICE_CHARS - 1));
            assert_eq!(names, ["Allow once", if kept { &cut } else { &label }]);
            assert_eq!(fitted.truncated.is_some(), kept);

            let path = "a".repeat(LOCATION_PATH_BYTES);
            let fitted = fit(PermissionRequest {
                locations: vec![ToolLocation {
                    path: format!("{path}{longer}"),
                    line: None,
                }],
                ..request("Edit a file")
            });
            assert_eq!(fitted.locations[0].path, path);
            assert_eq!(fitted.truncated.is_some(), kept);
        }

        // An answer that lasts may name a long rule, and more than a few leave half of the event
        // to what they answer.
        for (answers, longest) in [(4, CHOICE_CHARS), (20, EVENT_BUDGET / 2 / 20)] {
            let options: Vec<PermissionOption> = (0..answers)
                .map(|at| answer(at.to_string(), "rule ".repeat(100)))
                .collect();
            let fitted = fit(PermissionRequest {
                raw_input: Some(serde_json::json!({ "content": "a".repeat(1_500) })),
                options,
                ..request("Write a file")
            });
            let lengths = fitted.options.iter().map(|o| o.label.chars().count());
            assert!(lengths.into_iter().all(|length| length == longest));
            assert_eq!(fitted.raw_input.unwrap()["content"], "a".repeat(1_500));
        }

        // And a title that many answers leave less room than its cap.
        let crowded = (1..90)
            .map(|answers| {
                fit(PermissionRequest {
                    options: (0..answers)
                        .map(|at| answer(format!("{at}{}", "i".repeat(60)), "label ".repeat(20)))
                        .collect(),
                    ..request(&"a \"b\" ".repeat(60))
                })
            })
            .find(|fitted| fitted.title.chars().count() < TITLE_CHARS)
            .expect("answers enough to crowd the title");
        assert!(
            crowded.title.starts_with("a \"b\" a") && crowded.title.ends_with(MARK),
            "{}",
            crowded.title
        );
        assert!(crowded.truncated.is_some());

        // A cut never splits a character, and takes no room that is not there.
        assert_eq!(prefix_marked("éé", 4), "éé");
        assert_eq!(prefix_marked("ééé", 5), format!("é{MARK}"));
        assert_eq!(prefix_marked("ééé", 4), MARK.to_string());
        assert_eq!(prefix_marked("ééé", 2), "é");
        assert_eq!(prefix_marked("ééé", 0), "");
    }

    /// Nothing keeps a question's end once it is cut, so whoever answers it is told by a mark.
    #[test]
    fn a_question_that_was_cut_says_so() {
        let fit = |prompt: UiPrompt| {
            let asked = GhostEvent::UiRequest(UiRequest {
                request_id: "t.q1".into(),
                prompt,
            });
            let (events, _) = Normalizer::default().apply(asked, Some("t"), 1);
            assert!(json_len(&events[0]) <= EVENT_BUDGET);
            let GhostEvent::UiRequest(fitted) = &events[0] else {
                panic!("a question")
            };
            fitted.prompt.clone()
        };
        let confirm = |message: String| match fit(UiPrompt::Confirm { message }) {
            UiPrompt::Confirm { message } => message,
            other => panic!("a yes or no: {other:?}"),
        };
        let whole = "é".repeat(MESSAGE_BYTES / 2);
        assert_eq!(confirm(whole.clone()), whole);
        let cut = confirm(format!("{whole}é"));
        assert_eq!(
            cut,
            format!("{}{MARK}", "é".repeat((MESSAGE_BYTES - 3) / 2))
        );

        // Several questions share one event's room: each of them that is cut again says so.
        let long = "Which? \"One\"\n".repeat(400);
        let question = |id: usize| ghost_protocol::UiQuestion {
            id: id.to_string(),
            header: "Pick".into(),
            question: long.clone(),
            options: vec![ghost_protocol::UiQuestionOption {
                label: "One".into(),
                description: long.clone(),
            }],
            multi_select: false,
            allow_free_text: false,
        };
        for count in [1, 6] {
            let asked = fit(UiPrompt::Questions {
                message: "Choose".into(),
                questions: (0..count).map(question).collect(),
            });
            let UiPrompt::Questions { questions, .. } = asked else {
                panic!("questions")
            };
            for question in &questions {
                let texts = [&question.question, &question.options[0].description];
                for text in texts {
                    assert!(
                        text.starts_with("Which? ") && text.ends_with(MARK),
                        "{text}"
                    );
                }
            }
        }
        // So does one whose choices leave its message less than its cap, and so do they.
        let asked = fit(UiPrompt::Select {
            message: long,
            options: vec!["choice ".repeat(8); 250],
        });
        assert!(
            matches!(&asked, UiPrompt::Select { message, options }
                if message.ends_with(MARK) && message.len() < MESSAGE_BYTES - 100
                    && options.iter().all(|option| option.ends_with(MARK) && option.len() > 15)),
            "{asked:?}"
        );
    }

    /// A choice whose end is gone could be the opposite of what it reads as: it is whole up to 256
    /// characters, and says so where it is not. So does everything else a question names.
    #[test]
    fn a_choice_that_was_cut_says_so() {
        let fit = |prompt: UiPrompt| {
            let asked = GhostEvent::UiRequest(UiRequest {
                request_id: "t.q1".into(),
                prompt,
            });
            let (events, _) = Normalizer::default().apply(asked, Some("t"), 1);
            assert!(json_len(&events[0]) <= EVENT_BUDGET);
            let GhostEvent::UiRequest(fitted) = &events[0] else {
                panic!("a question")
            };
            fitted.prompt.clone()
        };
        let whole = format!("Delete {}, but keep the backup", "é".repeat(228));
        assert_eq!(whole.chars().count(), CHOICE_CHARS);
        let long = format!("{whole}s");
        let cut = format!("Delete {}, but keep the backu{MARK}", "é".repeat(228));
        let ask = |text: &String| {
            let option = ghost_protocol::UiQuestionOption {
                label: text.clone(),
                description: String::new(),
            };
            let question = ghost_protocol::UiQuestion {
                id: text.clone(),
                header: text.clone(),
                question: "Which?".into(),
                options: vec![option],
                multi_select: false,
                allow_free_text: false,
            };
            let field = ghost_protocol::forms::UiField {
                id: text.clone(),
                label: text.clone(),
                description: None,
                required: false,
                kind: ghost_protocol::forms::UiFieldKind::Choice {
                    options: vec![text.clone()],
                    multiple: false,
                    min_items: None,
                    max_items: None,
                    default: Vec::new(),
                },
            };
            let source = Some(text.clone());
            let mut shown = Vec::new();
            if let UiPrompt::Select { options, .. } = fit(UiPrompt::Select {
                message: "Which?".into(),
                options: vec![text.clone()],
            }) {
                shown.extend(options);
            }
            if let UiPrompt::Input { placeholder, .. } = fit(UiPrompt::Input {
                message: "Name it".into(),
                placeholder: source.clone(),
            }) {
                shown.extend(placeholder);
            }
            if let UiPrompt::Questions { questions, .. } = fit(UiPrompt::Questions {
                message: "Choose".into(),
                questions: vec![question],
            }) {
                assert_eq!(&questions[0].id, text, "an id is never cut");
                shown.push(questions[0].header.clone());
                shown.push(questions[0].options[0].label.clone());
            }
            if let UiPrompt::Form { source, fields, .. } = fit(UiPrompt::Form {
                message: "Fill it in".into(),
                source: source.clone(),
                fields: vec![field],
            }) {
                assert_eq!(&fields[0].id, text, "an id is never cut");
                shown.extend(source);
                shown.push(fields[0].label.clone());
                if let ghost_protocol::forms::UiFieldKind::Choice { options, .. } = &fields[0].kind
                {
                    shown.extend(options.clone());
                }
            }
            if let UiPrompt::Link { source, .. } = fit(UiPrompt::Link {
                message: "Sign in".into(),
                source,
                url: "https://example.com".into(),
            }) {
                shown.extend(source);
            }
            shown
        };
        assert_eq!(ask(&whole), vec![whole.clone(); 8]);
        assert_eq!(ask(&long), vec![cut; 8]);

        // Where there is no room for all of them, the longest lose their ends, and the question
        // keeps its words: two short ones never read the same.
        let mut options = vec!["path/".repeat(40); 60];
        options.extend(["Yes, delete it".into(), "No, keep it".into()]);
        let asked = fit(UiPrompt::Select {
            message: "Which file is yours?".into(),
            options,
        });
        let UiPrompt::Select { message, options } = asked else {
            panic!("a choice")
        };
        assert_eq!(message, "Which file is yours?");
        assert_eq!(options[60..], ["Yes, delete it", "No, keep it"]);
        assert!(
            options[..60]
                .iter()
                .all(|option| option.ends_with(MARK) && option.len() > 90),
            "{options:?}"
        );
    }

    #[test]
    fn plans_fold_trailing_entries() {
        let mut normalizer = Normalizer::default();
        let entries: Vec<PlanEntry> = (0..100)
            .map(|i| PlanEntry {
                content: format!("{i} {}", "step ".repeat(200)),
                status: PlanStatus::Pending,
                priority: None,
            })
            .collect();
        let (events, _) = normalizer.apply(GhostEvent::PlanUpdated { entries }, Some("t"), 1);
        assert!(json_len(&events[0]) <= EVENT_BUDGET);
        let GhostEvent::PlanUpdated { entries } = &events[0] else {
            panic!("a plan")
        };
        let last = entries.last().expect("entries");
        let kept = entries.len() - 1;
        assert_eq!(last.content, format!("+ {} more", 100 - kept));
        assert!(entries[0].content.chars().count() <= PLAN_ENTRY_CHARS);
    }

    fn task(id: &str, backgrounded: bool) -> BackgroundTask {
        BackgroundTask {
            task_id: id.into(),
            kind: ghost_protocol::tasks::TaskKind::Agent,
            title: "Explore the repo".into(),
            agent_type: Some("Explore".into()),
            tool_call_id: None,
            parent_task_id: None,
            backgrounded,
            status: TaskStatus::Running,
            activity: None,
            tool_uses: None,
            tokens: None,
            duration_ms: None,
            started_at: None,
            ended_at: None,
            prompt: Some("Map the code".into()),
            summary: None,
            summary_truncated: None,
        }
    }

    fn task_event(events: &[GhostEvent]) -> &BackgroundTask {
        match events {
            [GhostEvent::TaskUpdated(task)] => task,
            other => panic!("one task update, got {other:?}"),
        }
    }

    /// The session stamps when it first heard of a task and when it ended, keeps the prompt and
    /// summary for the snapshot while the events carry each once, and a long summary keeps its head
    /// inline with a blob of all of it.
    #[test]
    fn tasks_are_stamped_kept_and_fitted() {
        let mut normalizer = Normalizer::default();
        let (events, blobs) =
            normalizer.apply(GhostEvent::TaskUpdated(task("a", true)), Some("t"), 100);
        assert!(blobs.is_empty());
        assert_eq!(task_event(&events).started_at, Some(100));
        let progress = BackgroundTask {
            prompt: None,
            activity: Some("Reading main.rs".into()),
            ..task("a", true)
        };
        let (events, _) = normalizer.apply(GhostEvent::TaskUpdated(progress), None, 200);
        let shown = task_event(&events);
        assert_eq!(
            (shown.started_at, shown.prompt.as_deref()),
            (Some(100), None)
        );
        assert_eq!(
            normalizer.tasks()[0].prompt.as_deref(),
            Some("Map the code")
        );

        let summary =
            "## Findings\n\n".to_owned() + &"The switch lives in accounts.rs. ".repeat(900);
        let done = BackgroundTask {
            prompt: None,
            status: TaskStatus::Completed,
            summary: Some(summary.clone()),
            ..task("a", true)
        };
        let (events, blobs) = normalizer.apply(GhostEvent::TaskUpdated(done), None, 300);
        let shown = task_event(&events);
        assert_eq!(shown.ended_at, Some(300));
        assert!(json_len(&events[0]) <= EVENT_BUDGET);
        let truncated = shown.summary_truncated.as_ref().expect("cut");
        assert_eq!(truncated.total_bytes, summary.len() as u64);
        let stored = blob_map(&blobs);
        assert_eq!(
            stored[truncated.blob.as_deref().expect("blob")],
            summary.as_bytes()
        );
        assert!(summary.starts_with(shown.summary.as_deref().expect("head")));
        assert_eq!(
            normalizer.tasks()[0].prompt.as_deref(),
            Some("Map the code")
        );

        // The next turn starts without the ended task; a running one stays.
        normalizer.apply(GhostEvent::TaskUpdated(task("b", true)), None, 400);
        normalizer.begin_turn();
        let ids: Vec<_> = normalizer
            .tasks()
            .iter()
            .map(|t| t.task_id.as_str())
            .collect();
        assert_eq!(ids, ["b"]);
    }

    /// A foreground task ends with its turn; a background one ends with the agent's process.
    #[test]
    fn tasks_without_an_end_stop_with_their_turn_or_process() {
        let mut normalizer = Normalizer::default();
        normalizer.apply(GhostEvent::TaskUpdated(task("fg", false)), Some("t"), 1);
        normalizer.apply(GhostEvent::TaskUpdated(task("bg", true)), Some("t"), 1);
        let (closed, _) = normalizer.close_turn("t", ResolvedBy::Turn, 50);
        let stopped = task_event(&closed);
        assert_eq!(
            (stopped.task_id.as_str(), stopped.status, stopped.ended_at),
            ("fg", TaskStatus::Stopped, Some(50))
        );
        assert_eq!(stopped.prompt, None);
        assert!(
            normalizer
                .close_turn("t", ResolvedBy::Turn, 60)
                .0
                .is_empty()
        );
        let (closed, _) = normalizer.close_untagged(ResolvedBy::System, 70);
        assert_eq!(task_event(&closed).task_id, "bg");
        assert!(
            normalizer
                .tasks()
                .iter()
                .all(|task| task.status == TaskStatus::Stopped)
        );
    }

    /// An update of the tool `t.1` that says only that it is running.
    fn running() -> ToolUpdate {
        ToolUpdate {
            tool_call_id: "t.1".into(),
            status: Some(ToolStatus::InProgress),
            ..ToolUpdate::default()
        }
    }

    fn terminal(output: &str) -> Option<Vec<ToolContent>> {
        Some(vec![ToolContent::Terminal {
            output: output.into(),
            exit_code: None,
            truncated: None,
        }])
    }

    fn only_update(events: &[GhostEvent]) -> &ToolUpdate {
        match events {
            [GhostEvent::ToolUpdate(update)] => update,
            other => panic!("one update of a tool, got {other:?}"),
        }
    }

    /// An update as it is stored, with its turn and the files it names.
    type Saved = (ToolUpdate, Option<String>, HashMap<String, Vec<u8>>);

    /// The one update `save_tools` answers.
    fn saved(normalizer: &mut Normalizer, all: bool) -> Option<Saved> {
        let (events, ops) = normalizer.save_tools(all);
        let blobs = blob_map(&ops);
        match events.as_slice() {
            [] => {
                assert!(blobs.is_empty(), "a file no row names");
                None
            }
            [(GhostEvent::ToolUpdate(update), turn)] => {
                assert!(!update.partial, "a stored update is no partial one");
                Some((update.clone(), turn.clone(), blobs))
            }
            other => panic!("at most one update, got {other:?}"),
        }
    }

    async fn wait(time: Duration) {
        tokio::time::advance(time).await;
    }

    /// A tool that writes for ten seconds shows each piece as it comes. Two rows say so, five
    /// seconds apart, and none names a file: what it wrote is replaced a moment later. Its end says
    /// all of it, with one file.
    #[tokio::test(start_paused = true)]
    async fn a_running_tool_is_shown_as_it_writes_and_stored_now_and_then() {
        let mut normalizer = Normalizer::default();
        assert_eq!(normalizer.tools_due(), None);
        let (mut shown, mut rows, mut output) = (0, Vec::new(), String::new());
        for _ in 0..102 {
            output.push_str(&"a line of output\n".repeat(20));
            let (events, ops) = normalizer.apply(
                GhostEvent::ToolUpdate(ToolUpdate {
                    content: terminal(&output),
                    ..running()
                }),
                Some("t"),
                1,
            );
            let update = only_update(&events);
            assert!(update.partial, "it is only shown");
            assert!(!events[0].is_stored(true));
            assert!(json_len(&events[0]) <= EVENT_BUDGET);
            let Some([ToolContent::Terminal { output: tail, .. }]) = update.content.as_deref()
            else {
                panic!("its output: {update:?}")
            };
            assert!(output.ends_with(tail.as_str()), "the newest of it is shown");
            assert!(ops.is_empty(), "a piece writes no file");
            shown += 1;
            rows.extend(saved(&mut normalizer, false));
            wait(Duration::from_millis(100)).await;
        }
        assert_eq!((shown, rows.len()), (102, 2));
        for (row, turn, blobs) in &rows {
            assert_eq!(turn.as_deref(), Some("t"));
            assert!(
                blobs.is_empty(),
                "an output still being written has no file"
            );
            let Some([ToolContent::Terminal { truncated, .. }]) = row.content.as_deref() else {
                panic!("its output: {row:?}")
            };
            assert_eq!(
                truncated.as_ref().map(|cut| cut.blob.as_deref()),
                Some(None)
            );
        }

        // Its end adds the exit and nothing else: what came before goes with it, in full.
        let (events, ops) = normalizer.apply(
            GhostEvent::ToolUpdate(ToolUpdate {
                tool_call_id: "t.1".into(),
                status: Some(ToolStatus::Completed),
                ..ToolUpdate::default()
            }),
            Some("t"),
            1,
        );
        let end = only_update(&events);
        assert!(!end.partial && events[0].is_stored(true));
        assert_eq!(end.status, Some(ToolStatus::Completed));
        let Some(
            [
                ToolContent::Terminal {
                    truncated: Some(cut),
                    ..
                },
            ],
        ) = end.content.as_deref()
        else {
            panic!("the output's end: {end:?}")
        };
        assert_eq!(cut.total_bytes, output.len() as u64);
        let blobs = blob_map(&ops);
        assert_eq!(blobs.len(), 1);
        assert_eq!(
            blobs[cut.blob.as_deref().expect("a file")],
            output.as_bytes()
        );
        assert_eq!(normalizer.tools_due(), None, "nothing is left to save");
        assert_eq!(saved(&mut normalizer, true), None);
    }

    /// What a tool works with streams in like everything else. Once it stands for a second its row
    /// names the file with all of it, though the tool goes on.
    #[tokio::test(start_paused = true)]
    async fn an_input_gets_its_file_once_it_stands() {
        let mut normalizer = Normalizer::default();
        let mut input = String::new();
        for _ in 0..30 {
            input.push_str(&"word ".repeat(100));
            let (events, ops) = normalizer.apply(
                GhostEvent::ToolUpdate(ToolUpdate {
                    raw_input: Some(serde_json::json!({ "content": input })),
                    ..running()
                }),
                Some("t"),
                1,
            );
            assert!(only_update(&events).partial && ops.is_empty());
            assert_eq!(saved(&mut normalizer, false), None, "it still comes");
            wait(Duration::from_millis(50)).await;
        }
        wait(TOOL_STILL).await;
        let (row, _, blobs) = saved(&mut normalizer, false).expect("its input stands");
        let cut = row.truncated.clone().expect("the row names all of it");
        let whole: GhostEvent =
            serde_json::from_slice(&blobs[cut.blob.as_deref().expect("a file")]).expect("JSON");
        assert_eq!(
            whole,
            GhostEvent::ToolUpdate(ToolUpdate {
                raw_input: Some(serde_json::json!({ "content": input })),
                ..running()
            })
        );
        assert_eq!(blobs.len(), 1);
        // All of it is stored: its end says only what is new.
        assert_eq!(normalizer.tools_due(), None);
        let (events, ops) = normalizer.apply(
            GhostEvent::ToolUpdate(ToolUpdate {
                tool_call_id: "t.1".into(),
                status: Some(ToolStatus::Completed),
                ..ToolUpdate::default()
            }),
            Some("t"),
            1,
        );
        assert_eq!(only_update(&events).raw_input, None);
        assert!(ops.is_empty());
    }

    /// Before somebody is asked, and before a view opens the chat, the row says what the tool works
    /// with, in full: a request may name its call and nothing more.
    #[tokio::test(start_paused = true)]
    async fn what_a_tool_works_with_is_stored_before_somebody_is_asked() {
        let mut normalizer = Normalizer::default();
        let command = "echo a long command; ".repeat(600);
        normalizer.apply(
            GhostEvent::ToolUpdate(ToolUpdate {
                raw_input: Some(serde_json::json!({ "command": command })),
                content: terminal(&"output ".repeat(3_000)),
                ..running()
            }),
            Some("t"),
            1,
        );
        assert_eq!(saved(&mut normalizer, false), None, "nothing is due");
        let (row, _, blobs) = saved(&mut normalizer, true).expect("all of it");
        let cut = row.truncated.clone().expect("the row names all of it");
        let whole = &blobs[cut.blob.as_deref().expect("a file")];
        assert!(String::from_utf8_lossy(whole).contains(&command));
        let Some([ToolContent::Terminal { truncated, .. }]) = row.content.as_deref() else {
            panic!("its output: {row:?}")
        };
        assert_eq!(
            truncated.as_ref().map(|cut| cut.blob.as_deref()),
            Some(None),
            "the output is still being written"
        );
        assert_eq!(saved(&mut normalizer, true), None, "once is enough");
        assert_eq!(normalizer.tools_due(), None);
        // Its end still brings the output's file.
        let (events, ops) = normalizer.close_turn("t", ResolvedBy::Turn, 2);
        assert_eq!(only_update(&events).status, Some(ToolStatus::InProgress));
        assert!(
            blob_map(&ops)
                .values()
                .any(|bytes| bytes.starts_with(b"output "))
        );
    }

    /// Nothing a tool said is lost when its turn ends or its agent does, and what one turn left
    /// open does not end with another.
    #[tokio::test(start_paused = true)]
    async fn what_a_tool_said_last_is_stored_when_its_turn_or_its_agent_ends() {
        let mut normalizer = Normalizer::default();
        let titled = |id: &str, title: &str| {
            GhostEvent::ToolUpdate(ToolUpdate {
                tool_call_id: id.into(),
                title: Some(title.into()),
                ..ToolUpdate::default()
            })
        };
        normalizer.apply(titled("t.1", "Building"), Some("t"), 1);
        normalizer.apply(
            GhostEvent::ToolUpdate(ToolUpdate {
                content: terminal("half of it"),
                ..running()
            }),
            Some("t"),
            1,
        );
        normalizer.apply(titled("s.1", "Watching"), None, 1);
        normalizer.apply(titled("u.1", "Elsewhere"), Some("u"), 1);
        let (events, _) = normalizer.close_turn("t", ResolvedBy::Turn, 2);
        assert_eq!(
            events,
            [GhostEvent::ToolUpdate(ToolUpdate {
                title: Some("Building".into()),
                content: terminal("half of it"),
                ..running()
            })],
            "one row with all it said"
        );
        assert!(normalizer.close_turn("t", ResolvedBy::Turn, 3).0.is_empty());
        let (events, _) = normalizer.close_untagged(ResolvedBy::System, 4);
        assert_eq!(only_update(&events).title.as_deref(), Some("Watching"));
        let (row, turn, _) = saved(&mut normalizer, true).expect("the other turn's tool");
        assert_eq!(
            (row.title.as_deref(), turn.as_deref()),
            (Some("Elsewhere"), Some("u"))
        );
    }

    /// A call that is announced again says everything anew: what waited from before it would only
    /// bring back what it replaced.
    #[tokio::test(start_paused = true)]
    async fn a_call_announced_again_drops_what_waited() {
        let mut normalizer = Normalizer::default();
        let call = || {
            GhostEvent::ToolCall(ToolCall {
                tool_call_id: "t.1".into(),
                kind: ToolKind::Execute,
                title: "Run".into(),
                status: ToolStatus::InProgress,
                locations: Vec::new(),
                raw_input: None,
                tool_name: None,
                content: Vec::new(),
                truncated: None,
            })
        };
        normalizer.apply(call(), Some("t"), 1);
        normalizer.apply(
            GhostEvent::ToolUpdate(ToolUpdate {
                title: Some("Old".into()),
                ..running()
            }),
            Some("t"),
            1,
        );
        assert!(normalizer.tools_due().is_some());
        normalizer.apply(call(), Some("t"), 1);
        assert_eq!(normalizer.tools_due(), None);
        assert_eq!(saved(&mut normalizer, true), None);
        assert!(normalizer.close_turn("t", ResolvedBy::Turn, 2).0.is_empty());
    }

    #[test]
    fn a_long_task_step_keeps_its_head_and_a_blob() {
        let mut normalizer = Normalizer::default();
        let text = "Reading the driver. ".repeat(1000);
        let step = TaskStep {
            step_id: "u.0".into(),
            kind: ghost_protocol::tasks::TaskStepKind::Text,
            title: String::new(),
            tool_kind: None,
            status: None,
            text: Some(text.clone()),
            truncated: None,
        };
        let (events, blobs) = normalizer.apply(
            GhostEvent::TaskStep {
                task_id: "a".into(),
                step,
            },
            None,
            1,
        );
        assert!(json_len(&events[0]) <= EVENT_BUDGET);
        let GhostEvent::TaskStep { step, .. } = &events[0] else {
            panic!("a step");
        };
        let truncated = step.truncated.as_ref().expect("cut");
        assert_eq!(
            blob_map(&blobs)[truncated.blob.as_deref().expect("blob")],
            text.as_bytes()
        );
        assert!(text.starts_with(step.text.as_deref().expect("head")));
    }

    /// A normalizer that hides `secret` as `TOKEN`.
    fn masking(secret: &str) -> Normalizer {
        let env = crate::project_env::ChatEnv::new(
            Some("p".into()),
            vec![crate::project_env::OpenVar {
                name: "TOKEN".into(),
                secret: true,
                value: Some(Zeroizing::new(secret.into())),
                updated_at: 0,
            }],
        );
        let mut normalizer = Normalizer::default();
        normalizer.set_masker(Masker::new(&env));
        normalizer
    }

    fn said(id: &str, text: &str) -> GhostEvent {
        GhostEvent::MessageDelta {
            message_id: id.into(),
            text: text.into(),
        }
    }

    /// Each text a list of events says, joined, and the kinds in order.
    fn joined(events: &[GhostEvent]) -> (String, Vec<&'static str>) {
        let mut text = String::new();
        for event in events {
            if let GhostEvent::MessageDelta { text: piece, .. }
            | GhostEvent::ThoughtDelta { text: piece, .. } = event
            {
                text.push_str(piece);
            }
        }
        (text, events.iter().map(GhostEvent::kind).collect())
    }

    /// Claude Code sent a reply as `TOKEN=tok`, a middle and an end (6 December 2026): no piece
    /// held the secret whole, so masking each piece hid nothing.
    #[test]
    fn a_secret_streamed_in_pieces_is_hidden_and_the_text_is_kept_whole() {
        // Built at run time, so no scanner takes it for a real credential.
        let secret = ["tok", "0a1b2c3d4e5f", "6a7b8c"].join("-");
        let mut normalizer = masking(&secret);
        let mut events = Vec::new();
        for piece in [
            "TOKEN=",
            &secret[..3],
            &secret[3..16],
            &secret[16..],
            " ok",
            " te",
        ] {
            events.extend(normalizer.apply(said("t.m1", piece), Some("t"), 100).0);
        }
        // " te" could begin nothing secret here: it shows at once.
        let (text, _) = joined(&events);
        assert_eq!(text, "TOKEN=[secret TOKEN] ok te");
        assert!(
            events
                .iter()
                .all(|event| !format!("{event:?}").contains(&secret))
        );

        // An end that could begin the secret waits for the text's end, and shows before it.
        let (shown, _) = normalizer.apply(said("t.m1", " to"), Some("t"), 100);
        assert_eq!(joined(&shown).0, " ");
        let (ended, _) = normalizer.apply(
            GhostEvent::MessageCompleted {
                message_id: "t.m1".into(),
            },
            Some("t"),
            100,
        );
        assert_eq!(
            joined(&ended),
            ("to".into(), vec!["message_delta", "message_completed"])
        );
    }

    #[test]
    fn what_a_text_held_back_shows_when_the_agent_moves_on_or_the_turn_ends() {
        let secret = ["tok", "0a1b2c3d4e5f", "6a7b8c"].join("-");
        let mut normalizer = masking(&secret);
        let (events, _) = normalizer.apply(said("t.m1", "Run it, t"), Some("t"), 100);
        assert_eq!(joined(&events).0, "Run it, ");
        let (events, _) = normalizer.apply(
            GhostEvent::ToolCall(ToolCall {
                tool_call_id: "c1".into(),
                kind: ToolKind::Execute,
                title: "Run".into(),
                status: ToolStatus::InProgress,
                locations: Vec::new(),
                raw_input: None,
                tool_name: None,
                content: Vec::new(),
                truncated: None,
            }),
            Some("t"),
            100,
        );
        assert_eq!(
            joined(&events),
            ("t".into(), vec!["message_delta", "tool_call"])
        );

        // Usage that comes while a text streams leaves what it holds alone; the turn's end shows it.
        normalizer.apply(said("t.m2", "Then t"), Some("t"), 100);
        let (events, _) = normalizer.apply(
            GhostEvent::UsageUpdated(ghost_protocol::UsageInfo::default()),
            Some("t"),
            100,
        );
        assert_eq!(joined(&events).1, vec!["usage_updated"]);
        let (closed, _) = normalizer.close_turn("t", ResolvedBy::Turn, 200);
        assert_eq!(
            joined(&closed),
            (
                "t".into(),
                vec!["message_completed", "message_delta", "message_completed"]
            )
        );
    }

    #[test]
    fn turn_ends_close_what_is_open_in_that_turn() {
        let mut normalizer = Normalizer::default();
        let question = |id: &str, prompt: UiPrompt| {
            GhostEvent::UiRequest(UiRequest {
                request_id: id.into(),
                prompt,
            })
        };
        let card = |id: &str| {
            GhostEvent::PermissionRequested(PermissionRequest {
                request_id: id.into(),
                tool_call_id: None,
                title: "x".into(),
                kind: Some(ToolKind::Edit),
                raw_input: None,
                content: Vec::new(),
                locations: Vec::new(),
                options: Vec::new(),
                truncated: None,
            })
        };
        normalizer.apply(
            GhostEvent::MessageDelta {
                message_id: "t.m1".into(),
                text: "a".into(),
            },
            Some("t"),
            100,
        );
        normalizer.apply(
            GhostEvent::ThoughtDelta {
                thought_id: "t.t1".into(),
                text: "b".into(),
            },
            Some("t"),
            100,
        );
        normalizer.apply(
            GhostEvent::MessageDelta {
                message_id: "s.m1".into(),
                text: "late".into(),
            },
            None,
            100,
        );
        normalizer.apply(card("t.p1"), Some("t"), 100);
        normalizer.apply(card("s.p1"), None, 100);
        normalizer.apply(
            question(
                "t.p2",
                UiPrompt::Confirm {
                    message: "?".into(),
                },
            ),
            Some("t"),
            100,
        );
        normalizer.apply(
            question(
                "t.n",
                UiPrompt::Notify {
                    message: "fyi".into(),
                },
            ),
            Some("t"),
            100,
        );
        assert!(
            normalizer.question("t.n").is_none(),
            "notifications are never open"
        );
        let (closed, _) = normalizer.close_turn("t", ResolvedBy::Turn, 350);
        assert_eq!(
            closed,
            [
                GhostEvent::MessageCompleted {
                    message_id: "t.m1".into()
                },
                GhostEvent::ThoughtCompleted {
                    thought_id: "t.t1".into(),
                    duration_ms: Some(250)
                },
                GhostEvent::PermissionResolved {
                    request_id: "t.p1".into(),
                    decision: PermissionDecision::Cancelled,
                    by: ResolvedBy::Turn
                },
                GhostEvent::UiResolved {
                    request_id: "t.p2".into(),
                    answer: None,
                    by: ResolvedBy::Turn
                },
            ]
        );
        assert!(normalizer.has_open_requests());
        let (untagged, _) = normalizer.close_untagged(ResolvedBy::System, 400);
        assert_eq!(
            untagged,
            [
                GhostEvent::MessageCompleted {
                    message_id: "s.m1".into()
                },
                GhostEvent::PermissionResolved {
                    request_id: "s.p1".into(),
                    decision: PermissionDecision::Cancelled,
                    by: ResolvedBy::System
                },
            ]
        );
        assert!(!normalizer.has_open_requests());
    }

    /// A deterministic pseudo-random source (xorshift).
    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }

        fn below(&mut self, n: u64) -> u64 {
            self.next() % n.max(1)
        }

        /// Adversarial text: ASCII, quotes and backslashes, control characters (six bytes each in
        /// JSON), multi-byte and astral characters.
        fn text(&mut self, max: u64) -> String {
            const PIECES: [&str; 9] = ["a", "\"", "\\", "\u{1}", "\n", "é", "😀", "    ", "word "];
            let len = self.below(max + 1);
            (0..len)
                .map(|_| PIECES[self.below(PIECES.len() as u64) as usize])
                .collect()
        }

        fn content(&mut self) -> Vec<ToolContent> {
            (0..self.below(6))
                .map(|_| match self.below(3) {
                    0 => ToolContent::Text {
                        text: self.text(6_000),
                        truncated: None,
                    },
                    1 => ToolContent::Terminal {
                        output: self.text(6_000),
                        exit_code: Some(2),
                        truncated: None,
                    },
                    _ => ToolContent::Diff {
                        path: self.text(800),
                        old_text: (self.below(2) == 0).then(|| self.text(3_000)),
                        new_text: self.text(3_000),
                        truncated: None,
                    },
                })
                .collect()
        }

        fn locations(&mut self) -> Vec<ToolLocation> {
            (0..self.below(40))
                .map(|_| ToolLocation {
                    path: self.text(900),
                    line: Some(7),
                })
                .collect()
        }

        fn raw(&mut self) -> Option<serde_json::Value> {
            (self.below(3) > 0)
                .then(|| serde_json::json!({ "input": self.text(8_000), "n": [1, 2, 3] }))
        }
    }

    /// The text the event's blobs say the original held, for every cut entry.
    fn check_entry_blobs(
        entries: &[ToolContent],
        originals: &[ToolContent],
        blobs: &HashMap<String, Vec<u8>>,
    ) {
        for entry in entries {
            match entry {
                ToolContent::Text {
                    truncated: Some(truncation),
                    ..
                }
                | ToolContent::Terminal {
                    truncated: Some(truncation),
                    ..
                } => {
                    let full = &blobs[truncation.blob.as_ref().expect("blob")];
                    assert!(
                        originals.iter().any(|original| match original {
                            ToolContent::Text { text, .. } => text.as_bytes() == full.as_slice(),
                            ToolContent::Terminal { output, .. } =>
                                output.as_bytes() == full.as_slice(),
                            ToolContent::Diff { .. } => false,
                        }),
                        "a cut entry's blob holds its full text"
                    );
                }
                ToolContent::Diff {
                    truncated: Some(truncation),
                    ..
                } => {
                    assert!(blobs.contains_key(truncation.blob.as_ref().expect("blob")));
                }
                _ => {}
            }
        }
    }

    /// A28: every non-delta event fits the budget after normalizing, whatever its field sizes (every
    /// field at its maximum, randomized multi-entry content), except a request whose option ids
    /// alone exceed it; full originals are in blobs.
    #[test]
    fn normalized_events_fit_budget() {
        let mut rng = Rng(0x2545_F491_4F6C_DD1D);
        for round in 0..200 {
            let mut normalizer = Normalizer::default();
            let options: Vec<PermissionOption> = (0..rng.below(30))
                .map(|i| PermissionOption {
                    option_id: format!("opt-{i}"),
                    kind: PermissionOptionKind::AllowOnce,
                    label: rng.text(300),
                })
                .collect();
            let content = rng.content();
            let events = vec![
                GhostEvent::ToolCall(ToolCall {
                    tool_call_id: format!("turn.{}", "c".repeat(96)),
                    kind: ToolKind::Execute,
                    title: rng.text(2_000),
                    status: ToolStatus::InProgress,
                    locations: rng.locations(),
                    raw_input: rng.raw(),
                    tool_name: Some(rng.text(400)),
                    content: content.clone(),
                    truncated: None,
                }),
                GhostEvent::ToolUpdate(ToolUpdate {
                    tool_call_id: "turn.tool".into(),
                    status: Some(ToolStatus::Completed),
                    title: Some(rng.text(2_000)),
                    kind: Some(ToolKind::Edit),
                    locations: Some(rng.locations()),
                    raw_input: rng.raw(),
                    tool_name: Some(rng.text(400)),
                    content: Some(content.clone()),
                    ..ToolUpdate::default()
                }),
                GhostEvent::PermissionRequested(PermissionRequest {
                    request_id: format!("turn.p{round}"),
                    tool_call_id: Some("turn.tool".into()),
                    title: rng.text(2_000),
                    kind: Some(ToolKind::Edit),
                    raw_input: rng.raw(),
                    content: content.clone(),
                    locations: rng.locations(),
                    options,
                    truncated: None,
                }),
                GhostEvent::UiRequest(UiRequest {
                    request_id: format!("turn.q{round}"),
                    prompt: UiPrompt::Select {
                        message: rng.text(5_000),
                        options: (0..rng.below(20)).map(|_| rng.text(200)).collect(),
                    },
                }),
                GhostEvent::PlanUpdated {
                    entries: (0..rng.below(60))
                        .map(|_| PlanEntry {
                            content: rng.text(2_000),
                            status: PlanStatus::InProgress,
                            priority: None,
                        })
                        .collect(),
                },
                GhostEvent::Notice {
                    level: NoticeLevel::Warning,
                    message: rng.text(4_000),
                },
                GhostEvent::Error {
                    kind: ErrorKind::AgentExited,
                    message: rng.text(4_000),
                    detail: Some(rng.text(4_000)),
                    recoverable: true,
                },
                GhostEvent::SessionUpdated(SessionInfo {
                    status: SessionStatus::Running,
                    detail: Some(rng.text(2_000)),
                    native_session_id: Some(rng.text(500)),
                    agent_name: Some(rng.text(500)),
                    agent_version: Some(rng.text(500)),
                    title: Some(rng.text(2_000)),
                    model: Some(rng.text(500)),
                    effort: Some(rng.text(500)),
                    mode: Some(rng.text(500)),
                    ..SessionInfo::default()
                }),
                GhostEvent::UiResolved {
                    request_id: "q".into(),
                    answer: Some(UiAnswer::Input {
                        text: rng.text(6_000),
                    }),
                    by: ResolvedBy::User,
                },
            ];
            for event in events {
                let original = event.clone();
                let (out, ops) = normalizer.apply(event, Some("turn"), 1);
                let blobs = blob_map(&ops);
                let size = json_len(&out[0]);
                assert!(
                    size <= EVENT_BUDGET,
                    "round {round}: {} is {size} bytes",
                    out[0].kind()
                );
                let (entries, originals, truncated) = match (&out[0], &original) {
                    (GhostEvent::ToolCall(fitted), GhostEvent::ToolCall(original)) => (
                        fitted.content.clone(),
                        original.content.clone(),
                        fitted.truncated.clone(),
                    ),
                    (GhostEvent::ToolUpdate(fitted), GhostEvent::ToolUpdate(original)) => (
                        fitted.content.clone().unwrap_or_default(),
                        original.content.clone().unwrap_or_default(),
                        fitted.truncated.clone(),
                    ),
                    (
                        GhostEvent::PermissionRequested(fitted),
                        GhostEvent::PermissionRequested(original),
                    ) => (
                        fitted.content.clone(),
                        original.content.clone(),
                        fitted.truncated.clone(),
                    ),
                    _ => continue,
                };
                check_entry_blobs(&entries, &originals, &blobs);
                if let (
                    GhostEvent::PermissionRequested(fitted),
                    GhostEvent::PermissionRequested(original),
                ) = (&out[0], &original)
                    && fitted.title != original.title
                {
                    assert!(fitted.title.ends_with(MARK), "round {round}: a cut title");
                    assert!(truncated.is_some(), "round {round}: its end is kept");
                }
                if let Some(truncation) = truncated {
                    let stored: GhostEvent =
                        serde_json::from_slice(&blobs[truncation.blob.as_ref().expect("blob")])
                            .expect("json");
                    assert_eq!(stored, original, "round {round}: the complete original");
                }
            }
        }
    }
}
