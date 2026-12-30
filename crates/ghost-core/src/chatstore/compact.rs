//! What an ended turn's rows are merged into, worked out without the database: deltas joined, each
//! tool one call (or one update for another turn's tool), the last plan and usage, every other row as
//! it is; and the words for the search index. [`super::merge`] writes it.
//!
//! | Rows of one turn | Kept as |
//! |---|---|
//! | user, agent and thought deltas, per id | joined in seq order into pieces of at most 1 MiB and 256 rows, each piece at the seq of its first delta |
//! | a tool call and its updates, for an id minted in this turn (`<turn_id>.` prefix) or called in it | one call with the final state at the call's seq (no call stored: a synthesized one at the first update's seq) |
//! | updates for an id minted elsewhere | one merged update (the fields last set) at the first such update's seq |
//! | plans, usage | the last of each |
//! | a background task's updates, per task | its first row as it is (with the prompt), and its latest state at its latest row, with whatever only an earlier row said |
//! | a background task's steps, per task and step | the latest state at the step's first seq |
//! | everything else, and rows that do not parse | unchanged, the payload copied verbatim |
//!
//! Kept rows keep their original seqs, a subset of the inputs', so `UNIQUE (chat_id, seq)` holds and
//! order is preserved; `TurnEnded`, the turn's highest tagged seq, is always kept, so `MAX(seq)` never
//! drops. Every kept row names the rows it takes the place of, so the merge can be written step by
//! step.
//!
//! A page of history may have cut the turn before it was merged ([`super::merge::Cuts`]). Whoever
//! holds its later part gets the rows before the cut once they are merged, and both together must
//! read as the whole turn. For a tool, a step, the plan and the usage they do by themselves, since
//! the last row that says something counts. Text is a sum, and of a task only the latest row says
//! where it came from: these are never joined across a cut.

use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use ghost_protocol::tasks::{BackgroundTask, TaskStep};
use ghost_protocol::{GhostEvent, ToolCall, ToolKind, ToolStatus, ToolUpdate};

/// What a tool block reads as before its call arrived: a synthesized call, and the live reducers'
/// view of an update to an unknown tool.
pub(crate) const DEFAULT_TOOL_TITLE: &str = "Tool";

/// The sizes merging works with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CompactLimits {
    /// The most text one merged delta carries...
    pub(crate) piece_bytes: usize,
    /// ...and the most rows it is joined from, so that one small step can write it.
    pub(crate) piece_rows: usize,
    /// A turn with more payload than this is not merged.
    pub(crate) merge_limit: u64,
    /// A turn with at most this much payload...
    pub(crate) inline_limit: u64,
    /// ...and this many rows is merged where it stands in the writer's line. Any other waits for
    /// the pass beside the writer ([`super::merge`]), so nothing else ever waits for it.
    pub(crate) inline_rows: usize,
    /// The most text one full-text row carries.
    pub(crate) fts_bytes: usize,
}

impl CompactLimits {
    /// 1 MiB pieces of 256 rows, no merge above 32 MiB, 1 MiB per full-text row; up to 256 KiB and
    /// 512 rows are merged in the writer's line.
    pub(crate) const STANDARD: CompactLimits = CompactLimits {
        piece_bytes: 1024 * 1024,
        piece_rows: 256,
        merge_limit: 32 * 1024 * 1024,
        inline_limit: 256 * 1024,
        inline_rows: 512,
        fts_bytes: 1024 * 1024,
    };
}

/// One stored row of the turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InRow {
    pub(crate) seq: u32,
    pub(crate) kind: String,
    pub(crate) payload: String,
}

/// A row that stays.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct KeptRow {
    pub(crate) seq: u32,
    pub(crate) kind: String,
    pub(crate) payload: String,
    /// Whether it says anything else than the stored row of that number.
    pub(crate) changed: bool,
    /// The rows it takes the place of, in order, each with the size of its payload.
    pub(crate) takes: Vec<(u32, u64)>,
    /// A text is the sum of its rows, so it and the rows it takes can only change together. For
    /// everything else the last row that says something counts.
    pub(crate) sum: bool,
}

/// One `message_fts` row: a user or agent message's text, cut to the limit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FtsRow {
    pub(crate) message_id: String,
    pub(crate) text: String,
}

/// What merging one turn gives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Compacted {
    /// In seq order.
    pub(crate) rows: Vec<KeptRow>,
    pub(crate) fts: Vec<FtsRow>,
}

/// Which stream a delta belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum DeltaKind {
    User,
    Message,
    Thought,
}

impl DeltaKind {
    fn of(event: &GhostEvent) -> Option<(DeltaKind, &str, &str)> {
        match event {
            GhostEvent::UserMessageDelta { message_id, text } => {
                Some((DeltaKind::User, message_id, text))
            }
            GhostEvent::MessageDelta { message_id, text } => {
                Some((DeltaKind::Message, message_id, text))
            }
            GhostEvent::ThoughtDelta { thought_id, text } => {
                Some((DeltaKind::Thought, thought_id, text))
            }
            _ => None,
        }
    }

    fn event(self, id: String, text: String) -> GhostEvent {
        match self {
            DeltaKind::User => GhostEvent::UserMessageDelta {
                message_id: id,
                text,
            },
            DeltaKind::Message => GhostEvent::MessageDelta {
                message_id: id,
                text,
            },
            DeltaKind::Thought => GhostEvent::ThoughtDelta {
                thought_id: id,
                text,
            },
        }
    }
}

/// Values by key, in the order their keys came.
struct InOrder<K, V> {
    at: HashMap<K, usize>,
    all: Vec<(K, V)>,
}

impl<K: Clone + Eq + Hash, V> InOrder<K, V> {
    fn new() -> InOrder<K, V> {
        InOrder {
            at: HashMap::new(),
            all: Vec::new(),
        }
    }

    fn entry(&mut self, key: K, new: impl FnOnce() -> V) -> &mut V {
        let at = *self.at.entry(key.clone()).or_insert_with(|| {
            self.all.push((key, new()));
            self.all.len() - 1
        });
        &mut self.all[at].1
    }
}

/// What several rows come to, and which they are (their places in the turn, in order).
struct Joined<T> {
    /// The row it is kept at.
    at: usize,
    state: Option<T>,
    rows: Vec<usize>,
}

impl<T> Joined<T> {
    fn at(row: usize) -> Joined<T> {
        Joined {
            at: row,
            state: None,
            rows: Vec::new(),
        }
    }

    /// Folds one more row in.
    fn fold(&mut self, row: usize, next: impl FnOnce(Option<T>) -> T) {
        self.state = Some(next(self.state.take()));
        self.rows.push(row);
    }
}

/// Merges one turn's rows (all tagged `turn_id`). `cuts`: where pages cut it, in order; each is the
/// first seq of the later part.
pub(crate) fn compact(
    turn_id: &str,
    mut rows: Vec<InRow>,
    limits: &CompactLimits,
    cuts: &[u32],
) -> Compacted {
    rows.sort_by_key(|row| row.seq);
    let parsed: Vec<Option<GhostEvent>> = rows
        .iter()
        .map(|row| serde_json::from_str::<GhostEvent>(&row.payload).ok())
        .collect();
    let prefix = format!("{turn_id}.");
    let called: HashSet<String> = parsed
        .iter()
        .filter_map(|event| match event {
            Some(GhostEvent::ToolCall(call)) => Some(call.tool_call_id.clone()),
            _ => None,
        })
        .collect();

    // Which part between two cuts a row is in.
    let part = |row: usize| cuts.partition_point(|cut| *cut <= rows[row].seq);

    let mut kept = Vec::new();
    let mut fts = FtsCollector::new(limits.fts_bytes);
    let mut texts: InOrder<(DeltaKind, String), Vec<(usize, String)>> = InOrder::new();
    let mut announced: HashSet<String> = HashSet::new();
    let mut own_tools: InOrder<String, Joined<ToolCall>> = InOrder::new();
    let mut other_tools: InOrder<String, Joined<ToolUpdate>> = InOrder::new();
    let mut plans: Vec<usize> = Vec::new();
    let mut usages: Vec<usize> = Vec::new();
    // Each its first row on its own, then what followed, one for each part between two cuts.
    let mut tasks: InOrder<String, Vec<Joined<BackgroundTask>>> = InOrder::new();
    // Per task and step, so steps keep their order.
    let mut steps: InOrder<(String, String), Joined<TaskStep>> = InOrder::new();

    for (at, event) in parsed.into_iter().enumerate() {
        let Some(event) = event else {
            kept.push(as_it_is(&rows, at, &[at]));
            continue;
        };
        fts.push(&event);
        if let Some((kind, id, text)) = DeltaKind::of(&event) {
            texts
                .entry((kind, id.to_owned()), Vec::new)
                .push((at, text.to_owned()));
            continue;
        }
        match event {
            GhostEvent::ToolCall(call) => {
                let id = call.tool_call_id.clone();
                let tool = own_tools.entry(id.clone(), || Joined::at(at));
                // The call anchors the block, even after an update that came first.
                if announced.insert(id) {
                    tool.at = at;
                }
                tool.fold(at, |_| call);
            }
            GhostEvent::ToolUpdate(update) => {
                let id = update.tool_call_id.clone();
                if called.contains(&id) || id.starts_with(&prefix) {
                    own_tools
                        .entry(id.clone(), || Joined::at(at))
                        .fold(at, |call| {
                            apply_update(call.unwrap_or_else(|| default_tool(&id)), update)
                        });
                } else {
                    other_tools
                        .entry(id.clone(), || Joined::at(at))
                        .fold(at, |known| {
                            merge_update(known.unwrap_or_else(|| empty_update(&id)), update)
                        });
                }
            }
            GhostEvent::PlanUpdated { .. } => plans.push(at),
            GhostEvent::UsageUpdated(_) => usages.push(at),
            GhostEvent::TaskUpdated(task) => {
                let states = tasks.entry(task.task_id.clone(), Vec::new);
                let goes_on = states.len() > 1
                    && states
                        .last()
                        .is_some_and(|state| part(state.at) == part(at));
                if !goes_on {
                    let known = states.last().and_then(|state| state.state.clone());
                    states.push(Joined {
                        state: known,
                        ..Joined::at(at)
                    });
                }
                if let Some(state) = states.last_mut() {
                    // Its latest state stands at its latest row.
                    state.at = at;
                    state.fold(at, |known| match known {
                        Some(known) => merge_task(known, task),
                        None => task,
                    });
                }
            }
            GhostEvent::TaskStep { task_id, step } => {
                steps
                    .entry((task_id, step.step_id.clone()), || Joined::at(at))
                    .fold(at, |_| step);
            }
            _ => kept.push(as_it_is(&rows, at, &[at])),
        }
    }

    for ((kind, id), parts) in texts.all {
        for (from, text) in pieces(parts, limits, part) {
            let mut piece = merged(&rows, from[0], &from, &kind.event(id.clone(), text));
            piece.sum = true;
            kept.push(piece);
        }
    }
    for (_, tool) in own_tools.all {
        if let Some(call) = tool.state {
            let event = GhostEvent::ToolCall(call);
            kept.push(merged(&rows, tool.at, &tool.rows, &event));
        }
    }
    for (_, tool) in other_tools.all {
        if let Some(update) = tool.state {
            let event = GhostEvent::ToolUpdate(update);
            kept.push(merged(&rows, tool.at, &tool.rows, &event));
        }
    }
    for (_, states) in tasks.all {
        // The first row stays as it is, and carries the prompt.
        let mut prompt = None;
        for (place, task) in states.into_iter().enumerate() {
            let Some(mut latest) = task.state else {
                continue;
            };
            if place == 0 {
                prompt = latest.prompt;
                kept.push(as_it_is(&rows, task.at, &[task.at]));
                continue;
            }
            if latest.prompt == prompt {
                latest.prompt = None;
            }
            let event = GhostEvent::TaskUpdated(latest);
            kept.push(merged(&rows, task.at, &task.rows, &event));
        }
    }
    for ((task_id, _), step) in steps.all {
        if let Some(state) = step.state {
            let event = GhostEvent::TaskStep {
                task_id,
                step: state,
            };
            kept.push(merged(&rows, step.at, &step.rows, &event));
        }
    }
    for all in [plans, usages] {
        if let Some(&last) = all.last() {
            kept.push(as_it_is(&rows, last, &all));
        }
    }
    kept.sort_by_key(|row| row.seq);
    Compacted {
        rows: kept,
        fts: fts.finish(),
    }
}

/// Row `at` as it is, in the place of all of `from`.
fn as_it_is(rows: &[InRow], at: usize, from: &[usize]) -> KeptRow {
    let row = &rows[at];
    KeptRow {
        seq: row.seq,
        kind: row.kind.clone(),
        payload: row.payload.clone(),
        changed: false,
        takes: from
            .iter()
            .filter(|other| **other != at)
            .map(|other| (rows[*other].seq, rows[*other].payload.len() as u64))
            .collect(),
        sum: false,
    }
}

/// Row `at` saying `event`, in the place of all of `from`. A row on its own that already says it
/// stays as it was written.
fn merged(rows: &[InRow], at: usize, from: &[usize], event: &GhostEvent) -> KeptRow {
    let mut row = as_it_is(rows, at, from);
    if row.kind == event.kind() && from == [at] && row.takes.is_empty() {
        return row;
    }
    // These types always serialize; an empty object would only ever be skipped on reading.
    let payload = serde_json::to_string(event).unwrap_or_else(|_| "{}".to_owned());
    row.changed = payload != row.payload || row.kind != event.kind();
    row.kind = event.kind().to_owned();
    row.payload = payload;
    row
}

/// Joins one stream's deltas into pieces within the limits, each starting at a delta and of one
/// `part` only. A single delta longer than the limit stays one piece.
fn pieces(
    deltas: Vec<(usize, String)>,
    limits: &CompactLimits,
    part: impl Fn(usize) -> usize,
) -> Vec<(Vec<usize>, String)> {
    let mut out: Vec<(Vec<usize>, String)> = Vec::new();
    for (row, delta) in deltas {
        match out.last_mut() {
            Some((from, text))
                if from.len() < limits.piece_rows
                    && text.len().saturating_add(delta.len()) <= limits.piece_bytes
                    && part(from[0]) == part(row) =>
            {
                from.push(row);
                text.push_str(&delta);
            }
            _ => out.push((vec![row], delta)),
        }
    }
    out
}

/// What an update to a tool nobody announced starts from.
pub(crate) fn default_tool(id: &str) -> ToolCall {
    ToolCall {
        tool_call_id: id.to_owned(),
        kind: ToolKind::Other,
        title: DEFAULT_TOOL_TITLE.to_owned(),
        status: ToolStatus::Pending,
        locations: Vec::new(),
        raw_input: None,
        tool_name: None,
        content: Vec::new(),
        truncated: None,
    }
}

/// `update` applied to `call`: every `Some` field replaces; `content: Some([])` clears.
pub(crate) fn apply_update(mut call: ToolCall, update: ToolUpdate) -> ToolCall {
    if let Some(status) = update.status {
        call.status = status;
    }
    if let Some(title) = update.title {
        call.title = title;
    }
    if let Some(kind) = update.kind {
        call.kind = kind;
    }
    if let Some(locations) = update.locations {
        call.locations = locations;
    }
    if let Some(raw_input) = update.raw_input {
        call.raw_input = Some(raw_input);
    }
    if let Some(tool_name) = update.tool_name {
        call.tool_name = Some(tool_name);
    }
    if let Some(content) = update.content {
        call.content = content;
    }
    if let Some(truncated) = update.truncated {
        call.truncated = Some(truncated);
    }
    call
}

fn empty_update(id: &str) -> ToolUpdate {
    ToolUpdate {
        tool_call_id: id.to_owned(),
        ..ToolUpdate::default()
    }
}

/// The fields last set across two updates.
pub(crate) fn merge_update(into: ToolUpdate, next: ToolUpdate) -> ToolUpdate {
    ToolUpdate {
        tool_call_id: into.tool_call_id,
        status: next.status.or(into.status),
        title: next.title.or(into.title),
        kind: next.kind.or(into.kind),
        locations: next.locations.or(into.locations),
        raw_input: next.raw_input.or(into.raw_input),
        tool_name: next.tool_name.or(into.tool_name),
        content: next.content.or(into.content),
        truncated: next.truncated.or(into.truncated),
        partial: false,
    }
}

/// A task's next record over what is known of it, as every reader folds them: where it came from never
/// changes, so a record that leaves it out keeps it, like the prompt and the summary.
fn merge_task(known: BackgroundTask, next: BackgroundTask) -> BackgroundTask {
    let (summary, summary_truncated) = match next.summary {
        Some(summary) => (Some(summary), next.summary_truncated),
        None => (known.summary, known.summary_truncated),
    };
    BackgroundTask {
        agent_type: next.agent_type.or(known.agent_type),
        tool_call_id: next.tool_call_id.or(known.tool_call_id),
        parent_task_id: next.parent_task_id.or(known.parent_task_id),
        started_at: next.started_at.or(known.started_at),
        prompt: next.prompt.or(known.prompt),
        summary,
        summary_truncated,
        task_id: next.task_id,
        kind: next.kind,
        title: next.title,
        backgrounded: next.backgrounded,
        status: next.status,
        activity: next.activity,
        tool_uses: next.tool_uses,
        tokens: next.tokens,
        duration_ms: next.duration_ms,
        ended_at: next.ended_at,
    }
}

/// Collects one full-text row per user and agent message, each cut to the limit, in the order the
/// messages started: the same from a turn's pieces as from what they are merged into, also where a
/// message went on after its end.
pub(crate) struct FtsCollector {
    limit: usize,
    /// By message, and whether its text was cut: then nothing after the cut belongs to it.
    texts: InOrder<String, (String, bool)>,
}

impl FtsCollector {
    pub(crate) fn new(limit: usize) -> FtsCollector {
        FtsCollector {
            limit,
            texts: InOrder::new(),
        }
    }

    pub(crate) fn push(&mut self, event: &GhostEvent) {
        if let GhostEvent::UserMessageDelta { message_id, text }
        | GhostEvent::MessageDelta { message_id, text } = event
        {
            let (whole, cut) = self.texts.entry(message_id.clone(), Default::default);
            if !*cut {
                let room = self.limit.saturating_sub(whole.len());
                *cut = text.len() > room;
                whole.push_str(prefix_within(text, room));
            }
        }
    }

    pub(crate) fn finish(self) -> Vec<FtsRow> {
        self.texts
            .all
            .into_iter()
            .map(|(message_id, (text, _))| FtsRow { message_id, text })
            .collect()
    }
}

/// The longest prefix of `text` of at most `bytes` bytes that ends on a character boundary.
pub(crate) fn prefix_within(text: &str, bytes: usize) -> &str {
    if text.len() <= bytes {
        return text;
    }
    let mut end = bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// A test-only reducer over seq-ordered events: what the transcript shows. Messages and thoughts by
/// id, each tool's final state, the last plan and usage, permissions and questions with their
/// resolutions, the other events in order, and the order items first appeared in.
#[cfg(test)]
pub(crate) mod reducer {
    use std::collections::BTreeMap;

    use ghost_protocol::{
        GhostEvent, PermissionDecision, PermissionRequest, PlanEntry, ResolvedBy, ToolCall,
        UiAnswer, UiRequest, UsageInfo,
    };

    use ghost_protocol::tasks::{BackgroundTask, TaskStep};

    use super::{DeltaKind, apply_update, default_tool, merge_task};

    #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
    pub(crate) enum Item {
        Text(DeltaKind, String),
        Tool(String),
        Request(String),
        Task(String),
        Step(String, String),
        Other(usize),
    }

    /// A permission card and its resolution, if any.
    pub(crate) type Card = (PermissionRequest, Option<(PermissionDecision, ResolvedBy)>);

    /// A question card and its resolution, if any.
    pub(crate) type Question = (UiRequest, Option<(Option<UiAnswer>, ResolvedBy)>);

    #[derive(Debug, Default, PartialEq)]
    pub(crate) struct Transcript {
        pub(crate) texts: BTreeMap<(DeltaKind, String), String>,
        pub(crate) completed: BTreeMap<String, Option<u32>>,
        pub(crate) tools: BTreeMap<String, ToolCall>,
        pub(crate) plan: Option<Vec<PlanEntry>>,
        pub(crate) usage: Option<UsageInfo>,
        pub(crate) permissions: BTreeMap<String, Card>,
        pub(crate) questions: BTreeMap<String, Question>,
        pub(crate) tasks: BTreeMap<String, BackgroundTask>,
        pub(crate) steps: BTreeMap<(String, String), TaskStep>,
        pub(crate) others: Vec<GhostEvent>,
        pub(crate) order: Vec<Item>,
    }

    impl Transcript {
        fn first_seen(&mut self, item: Item) {
            if !self.order.contains(&item) {
                self.order.push(item);
            }
        }

        pub(crate) fn apply(&mut self, event: &GhostEvent) {
            if let Some((kind, id, text)) = DeltaKind::of(event) {
                self.first_seen(Item::Text(kind, id.to_owned()));
                self.texts
                    .entry((kind, id.to_owned()))
                    .or_default()
                    .push_str(text);
                return;
            }
            match event {
                GhostEvent::MessageCompleted { message_id } => {
                    self.completed.insert(message_id.clone(), None);
                }
                GhostEvent::ThoughtCompleted {
                    thought_id,
                    duration_ms,
                } => {
                    self.completed.insert(thought_id.clone(), *duration_ms);
                }
                GhostEvent::ToolCall(call) => {
                    self.first_seen(Item::Tool(call.tool_call_id.clone()));
                    self.tools.insert(call.tool_call_id.clone(), call.clone());
                }
                GhostEvent::ToolUpdate(update) => {
                    self.first_seen(Item::Tool(update.tool_call_id.clone()));
                    let current = self
                        .tools
                        .remove(&update.tool_call_id)
                        .unwrap_or_else(|| default_tool(&update.tool_call_id));
                    self.tools.insert(
                        update.tool_call_id.clone(),
                        apply_update(current, update.clone()),
                    );
                }
                GhostEvent::PlanUpdated { entries } => self.plan = Some(entries.clone()),
                GhostEvent::UsageUpdated(usage) => self.usage = Some(usage.clone()),
                GhostEvent::PermissionRequested(request) => {
                    self.first_seen(Item::Request(request.request_id.clone()));
                    self.permissions
                        .insert(request.request_id.clone(), (request.clone(), None));
                }
                GhostEvent::PermissionResolved {
                    request_id,
                    decision,
                    by,
                } => {
                    if let Some(entry) = self.permissions.get_mut(request_id) {
                        entry.1 = Some((decision.clone(), *by));
                    }
                }
                GhostEvent::UiRequest(request) => {
                    self.first_seen(Item::Request(request.request_id.clone()));
                    self.questions
                        .insert(request.request_id.clone(), (request.clone(), None));
                }
                GhostEvent::UiResolved {
                    request_id,
                    answer,
                    by,
                } => {
                    if let Some(entry) = self.questions.get_mut(request_id) {
                        entry.1 = Some((answer.clone(), *by));
                    }
                }
                GhostEvent::TaskUpdated(task) => {
                    self.first_seen(Item::Task(task.task_id.clone()));
                    let state = match self.tasks.remove(&task.task_id) {
                        Some(known) => merge_task(known, task.clone()),
                        None => task.clone(),
                    };
                    self.tasks.insert(task.task_id.clone(), state);
                }
                GhostEvent::TaskStep { task_id, step } => {
                    let key = (task_id.clone(), step.step_id.clone());
                    self.first_seen(Item::Step(key.0.clone(), key.1.clone()));
                    self.steps.insert(key, step.clone());
                }
                other => {
                    let index = self.others.len();
                    self.first_seen(Item::Other(index));
                    self.others.push(other.clone());
                }
            }
        }
    }

    pub(crate) fn reduce<'a>(events: impl IntoIterator<Item = &'a GhostEvent>) -> Transcript {
        let mut transcript = Transcript::default();
        for event in events {
            transcript.apply(event);
        }
        transcript
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use ghost_protocol::tasks::{TaskKind, TaskStatus, TaskStepKind};
    use ghost_protocol::{
        NoticeLevel, PermissionDecision, PermissionOption, PermissionOptionKind, PermissionRequest,
        PlanEntry, PlanStatus, ResolvedBy, StopReason, ToolContent, ToolLocation, UiPrompt,
        UiRequest, UsageInfo,
    };

    use super::reducer::reduce;
    use super::*;

    pub(crate) fn row(seq: u32, event: &GhostEvent) -> InRow {
        InRow {
            seq,
            kind: event.kind().to_owned(),
            payload: serde_json::to_string(event).expect("serialize"),
        }
    }

    fn events_of(rows: &[KeptRow]) -> Vec<GhostEvent> {
        rows.iter()
            .filter_map(|row| serde_json::from_str(&row.payload).ok())
            .collect()
    }

    pub(crate) fn delta(id: &str, text: &str) -> GhostEvent {
        GhostEvent::MessageDelta {
            message_id: id.into(),
            text: text.into(),
        }
    }

    pub(crate) fn update(id: &str) -> ToolUpdate {
        empty_update(id)
    }

    pub(crate) fn call(id: &str, title: &str) -> ToolCall {
        ToolCall {
            title: title.into(),
            ..default_tool(id)
        }
    }

    #[test]
    fn compaction_concatenates_deltas_per_id_at_the_first_seq() {
        let rows = vec![
            row(
                0,
                &GhostEvent::TurnStarted {
                    turn_id: "t".into(),
                    prompt_id: None,
                    origin: None,
                    sender: None,
                },
            ),
            row(
                1,
                &GhostEvent::UserMessageDelta {
                    message_id: "t.u".into(),
                    text: "hi ".into(),
                },
            ),
            row(
                2,
                &GhostEvent::UserMessageDelta {
                    message_id: "t.u".into(),
                    text: "there".into(),
                },
            ),
            row(3, &delta("t.m1", "Hel")),
            row(
                4,
                &GhostEvent::ThoughtDelta {
                    thought_id: "t.t1".into(),
                    text: "hmm".into(),
                },
            ),
            row(5, &delta("t.m1", "lo")),
            row(
                6,
                &GhostEvent::MessageCompleted {
                    message_id: "t.m1".into(),
                },
            ),
        ];
        let compacted = compact("t", rows, &CompactLimits::STANDARD, &[]);
        let seqs: Vec<u32> = compacted.rows.iter().map(|row| row.seq).collect();
        assert_eq!(seqs, [0, 1, 3, 4, 6]);
        assert_eq!(
            events_of(&compacted.rows)[2],
            delta("t.m1", "Hello"),
            "the message's text at its first delta"
        );
        assert_eq!(
            compacted.fts,
            [
                FtsRow {
                    message_id: "t.u".into(),
                    text: "hi there".into()
                },
                FtsRow {
                    message_id: "t.m1".into(),
                    text: "Hello".into()
                },
            ],
            "user and agent messages, no thoughts"
        );
    }

    #[test]
    fn compaction_splits_long_streams_into_pieces() {
        let limits = CompactLimits {
            piece_bytes: 10,
            ..CompactLimits::STANDARD
        };
        let rows: Vec<InRow> = (0..7).map(|i| row(i, &delta("t.m1", "abcd"))).collect();
        let compacted = compact("t", rows, &limits, &[]);
        let pieces: Vec<(u32, GhostEvent)> = compacted
            .rows
            .iter()
            .map(|row| (row.seq, serde_json::from_str(&row.payload).expect("parse")))
            .collect();
        assert_eq!(
            pieces,
            [
                (0, delta("t.m1", "abcdabcd")),
                (2, delta("t.m1", "abcdabcd")),
                (4, delta("t.m1", "abcdabcd")),
                (6, delta("t.m1", "abcd")),
            ]
        );
    }

    /// What a piece says, the rows it was joined from (seq and size), and whether it is new.
    type Piece = (GhostEvent, Vec<(u32, u64)>, bool);

    /// A piece is one step's work to write, so it is joined from no more rows than that either, and
    /// says which they were.
    #[test]
    fn a_piece_is_joined_from_few_rows() {
        let limits = CompactLimits {
            piece_rows: 3,
            ..CompactLimits::STANDARD
        };
        let rows: Vec<InRow> = (0..7).map(|i| row(i, &delta("t.m1", "ab"))).collect();
        let size = rows[0].payload.len() as u64;
        let compacted = compact("t", rows, &limits, &[]);
        let pieces: Vec<Piece> = compacted
            .rows
            .iter()
            .map(|row| {
                let event = serde_json::from_str(&row.payload).expect("parse");
                (event, row.takes.clone(), row.changed)
            })
            .collect();
        let of = |rows: std::ops::Range<u32>| rows.map(|seq| (seq, size)).collect::<Vec<_>>();
        assert_eq!(
            pieces,
            [
                (delta("t.m1", "ababab"), of(1..3), true),
                (delta("t.m1", "ababab"), of(4..6), true),
                (delta("t.m1", "ab"), Vec::new(), false),
            ]
        );
        assert_eq!(compacted.fts[0].text, "ab".repeat(7), "found as one text");
    }

    /// Whoever was handed the later part of a turn while it ran, piece by piece, gets the rest of
    /// it once it is merged: together they read as the chat did, nothing twice and nothing missing.
    #[test]
    fn what_a_page_cut_reads_as_before_with_what_was_merged_since() {
        let limits = CompactLimits {
            piece_bytes: 60,
            ..CompactLimits::STANDARD
        };
        let mut rng = Rng(7);
        let (mut cuts_tried, mut doubled) = (0, 0);
        for seed in 1..=400u64 {
            let timeline = generate(seed);
            let live = reduce(timeline.events.iter().map(|(_, _, event)| event));
            for turn in &timeline.turns {
                let rows: Vec<InRow> = timeline
                    .events
                    .iter()
                    .filter(|(_, tag, _)| tag.as_deref() == Some(turn.as_str()))
                    .map(|(seq, _, event)| row(*seq, event))
                    .collect();
                let mut cuts: Vec<u32> = (0..2)
                    .map(|_| rows[rng.below(rows.len() as u64) as usize].seq)
                    .collect();
                cuts.sort_unstable();
                cuts.dedup();
                let read = |merged: &Compacted, cut: u32| {
                    // Everything before the cut as it is saved now, then what is held.
                    let mut before: Vec<(u32, GhostEvent)> = timeline
                        .events
                        .iter()
                        .filter(|(seq, tag, _)| *seq < cut && tag.as_deref() != Some(turn.as_str()))
                        .map(|(seq, _, event)| (*seq, event.clone()))
                        .chain(merged.rows.iter().filter(|row| row.seq < cut).map(|row| {
                            let event = serde_json::from_str(&row.payload).expect("parses");
                            (row.seq, event)
                        }))
                        .collect();
                    before.sort_by_key(|(seq, _)| *seq);
                    let held = timeline.events.iter().filter(|(seq, _, _)| *seq >= cut);
                    reduce(
                        before
                            .iter()
                            .map(|(_, event)| event)
                            .chain(held.map(|(_, _, event)| event)),
                    )
                };
                let known = compact(turn, rows.clone(), &limits, &cuts);
                let unknown = compact(turn, rows, &limits, &[]);
                assert_eq!(known.fts, unknown.fts, "seed {seed}: found as before");
                for &cut in &cuts {
                    assert_eq!(read(&known, cut), live, "seed {seed}, {turn} at {cut}");
                    cuts_tried += 1;
                    doubled += u32::from(read(&unknown, cut) != live);
                }
            }
        }
        assert!(cuts_tried > 1_000, "only {cuts_tried} cuts");
        assert!(doubled > 100, "a cut nobody knows of shows: {doubled}");
    }

    /// Merging what is merged changes nothing: a pass that was stopped starts over with the turn
    /// and writes only what is missing.
    #[test]
    fn merging_again_changes_nothing() {
        // Rows are counted before merging, so a second time finds fewer: only the text's size
        // decides where a piece ends.
        let limits = CompactLimits {
            piece_bytes: 24,
            piece_rows: usize::MAX,
            ..CompactLimits::STANDARD
        };
        for seed in 1..=400u64 {
            let timeline = generate(seed);
            for turn in &timeline.turns {
                let rows: Vec<InRow> = timeline
                    .events
                    .iter()
                    .filter(|(_, tag, _)| tag.as_deref() == Some(turn.as_str()))
                    .map(|(seq, _, event)| row(*seq, event))
                    .collect();
                let once = compact(turn, rows, &limits, &[]);
                let again = compact(
                    turn,
                    once.rows
                        .iter()
                        .map(|row| InRow {
                            seq: row.seq,
                            kind: row.kind.clone(),
                            payload: row.payload.clone(),
                        })
                        .collect(),
                    &limits,
                    &[],
                );
                for (row, before) in again.rows.iter().zip(&once.rows) {
                    assert_eq!(
                        (row.seq, &row.payload),
                        (before.seq, &before.payload),
                        "seed {seed}"
                    );
                    assert!(row.takes.is_empty() && !row.changed, "seed {seed}: {row:?}");
                }
                assert_eq!(again.rows.len(), once.rows.len(), "seed {seed}");
                assert_eq!(again.fts, once.fts, "seed {seed}");
            }
        }
    }

    #[test]
    fn compaction_keeps_a_tasks_start_and_latest_state_and_each_steps_latest() {
        let task = |status: TaskStatus, activity: &str| BackgroundTask {
            task_id: "a".into(),
            kind: TaskKind::Agent,
            title: "Explore".into(),
            agent_type: None,
            tool_call_id: None,
            parent_task_id: None,
            backgrounded: false,
            status,
            activity: Some(activity.into()),
            tool_uses: None,
            tokens: None,
            duration_ms: None,
            started_at: Some(1),
            ended_at: None,
            prompt: None,
            summary: None,
            summary_truncated: None,
        };
        let start = BackgroundTask {
            prompt: Some("Map it".into()),
            ..task(TaskStatus::Running, "Starting")
        };
        let done = BackgroundTask {
            summary: Some("Found it".into()),
            ..task(TaskStatus::Completed, "Reading b.rs")
        };
        let step = |status: ToolStatus| TaskStep {
            step_id: "s1".into(),
            kind: TaskStepKind::Tool,
            title: "Read a.rs".into(),
            tool_kind: Some(ToolKind::Read),
            status: Some(status),
            text: None,
            truncated: None,
        };
        let rows = vec![
            row(1, &GhostEvent::TaskUpdated(start.clone())),
            row(
                2,
                &GhostEvent::TaskStep {
                    task_id: "a".into(),
                    step: step(ToolStatus::InProgress),
                },
            ),
            row(
                3,
                &GhostEvent::TaskUpdated(task(TaskStatus::Running, "Reading a.rs")),
            ),
            row(
                4,
                &GhostEvent::TaskStep {
                    task_id: "a".into(),
                    step: step(ToolStatus::Completed),
                },
            ),
            row(5, &GhostEvent::TaskUpdated(done.clone())),
            row(
                6,
                &GhostEvent::TaskUpdated(task(TaskStatus::Completed, "Reading b.rs")),
            ),
        ];
        let compacted = compact("t", rows, &CompactLimits::STANDARD, &[]);
        let kept: Vec<(u32, GhostEvent)> = compacted
            .rows
            .iter()
            .map(|row| (row.seq, serde_json::from_str(&row.payload).expect("parse")))
            .collect();
        assert_eq!(
            kept,
            [
                (1, GhostEvent::TaskUpdated(start)),
                (
                    2,
                    GhostEvent::TaskStep {
                        task_id: "a".into(),
                        step: step(ToolStatus::Completed)
                    }
                ),
                (6, GhostEvent::TaskUpdated(done)),
            ]
        );
    }

    #[test]
    fn compaction_merges_own_tools_into_one_call_and_others_into_one_update() {
        let mut first = update("t.a");
        first.status = Some(ToolStatus::InProgress);
        first.content = Some(vec![ToolContent::Text {
            text: "partial".into(),
            truncated: None,
        }]);
        let mut second = update("t.a");
        second.status = Some(ToolStatus::Completed);
        second.title = Some("Ran it".into());
        let mut orphan = update("t.b");
        orphan.kind = Some(ToolKind::Read);
        let mut earlier_a = update("prev.x");
        earlier_a.status = Some(ToolStatus::InProgress);
        earlier_a.title = Some("still going".into());
        let mut earlier_b = update("prev.x");
        earlier_b.status = Some(ToolStatus::Completed);
        let rows = vec![
            row(1, &GhostEvent::ToolCall(call("t.a", "Run"))),
            row(2, &GhostEvent::ToolUpdate(earlier_a)),
            row(3, &GhostEvent::ToolUpdate(first)),
            row(4, &GhostEvent::ToolUpdate(orphan)),
            row(5, &GhostEvent::ToolUpdate(second)),
            row(6, &GhostEvent::ToolUpdate(earlier_b)),
        ];
        let compacted = compact("t", rows, &CompactLimits::STANDARD, &[]);
        let kept: Vec<(u32, GhostEvent)> = compacted
            .rows
            .iter()
            .map(|row| (row.seq, serde_json::from_str(&row.payload).expect("parse")))
            .collect();
        let mut final_a = call("t.a", "Ran it");
        final_a.status = ToolStatus::Completed;
        final_a.content = vec![ToolContent::Text {
            text: "partial".into(),
            truncated: None,
        }];
        let mut synthesized_b = default_tool("t.b");
        synthesized_b.kind = ToolKind::Read;
        let mut merged = update("prev.x");
        merged.status = Some(ToolStatus::Completed);
        merged.title = Some("still going".into());
        assert_eq!(
            kept,
            [
                (1, GhostEvent::ToolCall(final_a)),
                (2, GhostEvent::ToolUpdate(merged)),
                (4, GhostEvent::ToolCall(synthesized_b)),
            ]
        );
    }

    #[test]
    fn compaction_keeps_the_last_plan_and_usage_and_everything_else_verbatim() {
        let plan = |text: &str| GhostEvent::PlanUpdated {
            entries: vec![PlanEntry {
                content: text.into(),
                status: PlanStatus::Pending,
                priority: None,
            }],
        };
        let usage = |used| {
            GhostEvent::UsageUpdated(UsageInfo {
                context_used: Some(used),
                context_size: None,
                cost: None,
            })
        };
        let notice = GhostEvent::Notice {
            level: NoticeLevel::Warning,
            message: "careful".into(),
        };
        let mut unparsable = row(5, &notice);
        unparsable.kind = "hologram".into();
        unparsable.payload = r#"{"type":"hologram","x":1}"#.into();
        let ended = GhostEvent::TurnEnded {
            turn_id: "t".into(),
            stop_reason: StopReason::EndTurn,
            usage: None,
            duration_ms: Some(5),
            recovered: false,
            speed: None,
        };
        let rows = vec![
            row(1, &plan("a")),
            row(2, &usage(1)),
            row(3, &notice),
            row(4, &plan("b")),
            unparsable.clone(),
            row(6, &usage(2)),
            row(7, &ended),
        ];
        let compacted = compact("t", rows.clone(), &CompactLimits::STANDARD, &[]);
        let seqs: Vec<u32> = compacted.rows.iter().map(|row| row.seq).collect();
        assert_eq!(seqs, [3, 4, 5, 6, 7]);
        assert_eq!(
            compacted.rows[2].payload, unparsable.payload,
            "copied verbatim"
        );
        assert_eq!(compacted.rows[2].kind, "hologram");
        assert_eq!(
            compacted.rows[4].payload, rows[6].payload,
            "TurnEnded verbatim"
        );
    }

    #[test]
    fn fts_text_is_capped_on_a_character_boundary() {
        let mut collector = FtsCollector::new(5);
        collector.push(&delta("m", "ab"));
        collector.push(&delta("m", "c😀d"));
        // It would fit, and is not what follows.
        collector.push(&delta("m", "e"));
        assert_eq!(
            collector.finish(),
            [FtsRow {
                message_id: "m".into(),
                text: "abc".into()
            }]
        );
    }

    /// A deterministic pseudo-random source (xorshift), so failures reproduce from the seed.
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

        fn chance(&mut self, percent: u64) -> bool {
            self.below(100) < percent
        }

        fn text(&mut self) -> String {
            const WORDS: [&str; 8] = ["alpha ", "beta", " gamma", "δέλτα ", "😀", "\n", "e", "  "];
            (0..1 + self.below(4))
                .map(|_| WORDS[self.below(WORDS.len() as u64) as usize])
                .collect()
        }

        fn maybe(&mut self, percent: u64) -> Option<String> {
            self.chance(percent).then(|| self.text())
        }
    }

    /// One generated chat: every event in seq order with its turn tag.
    pub(crate) struct Timeline {
        pub(crate) events: Vec<(u32, Option<String>, GhostEvent)>,
        pub(crate) turns: Vec<String>,
    }

    fn random_update(rng: &mut Rng, id: &str) -> ToolUpdate {
        let mut update = update(id);
        if rng.chance(50) {
            update.status = Some(
                [
                    ToolStatus::InProgress,
                    ToolStatus::Completed,
                    ToolStatus::Failed,
                ][rng.below(3) as usize],
            );
        }
        if rng.chance(30) {
            update.title = Some(rng.text());
        }
        if rng.chance(20) {
            update.kind = Some(ToolKind::Execute);
        }
        if rng.chance(20) {
            update.locations = Some(vec![ToolLocation {
                path: rng.text(),
                line: Some(rng.below(9) as u32),
            }]);
        }
        if rng.chance(20) {
            update.raw_input = Some(serde_json::json!({ "n": rng.below(100) }));
        }
        if rng.chance(15) {
            update.tool_name = Some(rng.text());
        }
        if rng.chance(40) {
            update.content = Some(if rng.chance(20) {
                Vec::new()
            } else {
                vec![ToolContent::Terminal {
                    output: rng.text(),
                    exit_code: Some(0),
                    truncated: None,
                }]
            });
        }
        update
    }

    /// A task that goes on over turns, as agents report it: now with where it came from, now without.
    fn random_task(rng: &mut Rng) -> GhostEvent {
        let task_id = format!("task{}", rng.below(3));
        if rng.chance(60) {
            return GhostEvent::TaskStep {
                task_id,
                step: TaskStep {
                    step_id: format!("step{}", rng.below(4)),
                    kind: TaskStepKind::Tool,
                    title: rng.text(),
                    tool_kind: None,
                    status: Some(ToolStatus::InProgress),
                    text: rng.maybe(50),
                    truncated: None,
                },
            };
        }
        GhostEvent::TaskUpdated(BackgroundTask {
            task_id,
            kind: TaskKind::Agent,
            title: rng.text(),
            agent_type: rng.maybe(30),
            tool_call_id: rng.maybe(30),
            parent_task_id: rng.maybe(10),
            backgrounded: rng.chance(50),
            status: [TaskStatus::Running, TaskStatus::Completed][rng.below(2) as usize],
            activity: rng.maybe(50),
            tool_uses: Some(rng.below(9) as u32),
            tokens: None,
            duration_ms: None,
            started_at: Some(rng.below(99) as i64).filter(|at| at % 2 == 0),
            ended_at: None,
            prompt: rng.maybe(30),
            summary: rng.maybe(30),
            summary_truncated: None,
        })
    }

    pub(crate) fn generate(seed: u64) -> Timeline {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut events = Vec::new();
        let mut turns = Vec::new();
        let mut seq = 0u32;
        let mut push = |events: &mut Vec<(u32, Option<String>, GhostEvent)>,
                        tag: Option<&str>,
                        event: GhostEvent| {
            events.push((seq, tag.map(str::to_owned), event));
            seq += 1;
        };
        let mut known_tools: Vec<String> = Vec::new();
        let mut request_counter = 0;
        let spawn = "spawn1";
        for t in 0..1 + rng.below(5) {
            let turn = format!("turn{t}");
            turns.push(turn.clone());
            push(
                &mut events,
                Some(&turn),
                GhostEvent::TurnStarted {
                    turn_id: turn.clone(),
                    prompt_id: None,
                    origin: None,
                    sender: None,
                },
            );
            // Untagged events only directly after TurnStarted (rule 8: before the driver saw the prompt).
            for _ in 0..rng.below(2) {
                if let Some(id) = known_tools
                    .get(rng.below(known_tools.len() as u64 + 1) as usize)
                    .cloned()
                {
                    push(
                        &mut events,
                        None,
                        GhostEvent::ToolUpdate(random_update(&mut rng, &id)),
                    );
                }
            }
            push(
                &mut events,
                Some(&turn),
                GhostEvent::UserMessageDelta {
                    message_id: format!("{turn}.u"),
                    text: rng.text(),
                },
            );
            let mut messages = 0;
            let mut thoughts = 0;
            let mut tools = 0;
            for _ in 0..rng.below(30) {
                let event = match rng.below(15) {
                    0..=2 => {
                        if messages == 0 || rng.chance(20) {
                            messages += 1;
                        }
                        delta(&format!("{turn}.m{messages}"), &rng.text())
                    }
                    3 => {
                        if thoughts == 0 || rng.chance(30) {
                            thoughts += 1;
                        }
                        GhostEvent::ThoughtDelta {
                            thought_id: format!("{turn}.t{thoughts}"),
                            text: rng.text(),
                        }
                    }
                    4 => {
                        tools += 1;
                        let id = format!("{turn}.tool{tools}");
                        known_tools.push(id.clone());
                        GhostEvent::ToolCall(ToolCall {
                            status: ToolStatus::Pending,
                            ..call(&id, &rng.text())
                        })
                    }
                    5 | 6 => {
                        // An update to this turn's tool, an earlier turn's, a background one, or an
                        // orphan minted in this turn.
                        let id = if rng.chance(15) {
                            tools += 1;
                            format!("{turn}.tool{tools}")
                        } else {
                            match known_tools.get(rng.below(known_tools.len() as u64 + 1) as usize)
                            {
                                Some(id) => id.clone(),
                                None => continue,
                            }
                        };
                        if !known_tools.contains(&id) {
                            known_tools.push(id.clone());
                        }
                        GhostEvent::ToolUpdate(random_update(&mut rng, &id))
                    }
                    7 => GhostEvent::PlanUpdated {
                        entries: vec![PlanEntry {
                            content: rng.text(),
                            status: PlanStatus::InProgress,
                            priority: None,
                        }],
                    },
                    8 => GhostEvent::UsageUpdated(UsageInfo {
                        context_used: Some(rng.below(1000)),
                        context_size: Some(1000),
                        cost: None,
                    }),
                    9 => {
                        request_counter += 1;
                        let id = format!("{turn}.p{request_counter}");
                        push(
                            &mut events,
                            Some(&turn),
                            GhostEvent::PermissionRequested(PermissionRequest {
                                request_id: id.clone(),
                                tool_call_id: None,
                                title: rng.text(),
                                kind: Some(ToolKind::Edit),
                                raw_input: None,
                                content: Vec::new(),
                                locations: Vec::new(),
                                options: vec![PermissionOption {
                                    option_id: "allow".into(),
                                    kind: PermissionOptionKind::AllowOnce,
                                    label: "Allow".into(),
                                }],
                                truncated: None,
                            }),
                        );
                        GhostEvent::PermissionResolved {
                            request_id: id,
                            decision: PermissionDecision::Selected {
                                option_id: "allow".into(),
                                plan: None,
                                note: None,
                            },
                            by: ResolvedBy::User,
                        }
                    }
                    10 => {
                        request_counter += 1;
                        GhostEvent::UiRequest(UiRequest {
                            request_id: format!("{turn}.p{request_counter}"),
                            prompt: UiPrompt::Confirm {
                                message: rng.text(),
                            },
                        })
                    }
                    11..=13 => random_task(&mut rng),
                    _ => {
                        if messages > 0 && rng.chance(50) {
                            GhostEvent::MessageCompleted {
                                message_id: format!("{turn}.m{messages}"),
                            }
                        } else {
                            GhostEvent::Notice {
                                level: NoticeLevel::Info,
                                message: rng.text(),
                            }
                        }
                    }
                };
                push(&mut events, Some(&turn), event);
            }
            push(
                &mut events,
                Some(&turn),
                GhostEvent::TurnEnded {
                    turn_id: turn.clone(),
                    stop_reason: StopReason::EndTurn,
                    usage: None,
                    duration_ms: None,
                    recovered: false,
                    speed: None,
                },
            );
            // Late output after the reply, stored outside any turn.
            for _ in 0..rng.below(4) {
                let event = match rng.below(3) {
                    0 => match known_tools.get(rng.below(known_tools.len() as u64 + 1) as usize) {
                        Some(id) => GhostEvent::ToolUpdate(random_update(&mut rng, id)),
                        None => continue,
                    },
                    1 => delta(&format!("{spawn}.m{t}"), &rng.text()),
                    _ => {
                        let id = format!("{spawn}.bg{t}");
                        known_tools.push(id.clone());
                        GhostEvent::ToolCall(call(&id, "background"))
                    }
                };
                push(&mut events, None, event);
            }
        }
        Timeline { events, turns }
    }

    /// The compaction property test: the reducer gives the same transcript for generated live
    /// sequences and for their compacted rows, across turns, updates to earlier turns' tools, and
    /// updates stored outside turns; seqs stay unique and `MAX(seq)` never drops.
    #[test]
    fn compaction_preserves_the_reduced_transcript() {
        for seed in 1..=400u64 {
            let timeline = generate(seed);
            let live = reduce(timeline.events.iter().map(|(_, _, event)| event));
            let mut stored: Vec<(u32, GhostEvent)> = timeline
                .events
                .iter()
                .filter(|(_, tag, _)| tag.is_none())
                .map(|(seq, _, event)| (*seq, event.clone()))
                .collect();
            for turn in &timeline.turns {
                let rows: Vec<InRow> = timeline
                    .events
                    .iter()
                    .filter(|(_, tag, _)| tag.as_deref() == Some(turn.as_str()))
                    .map(|(seq, _, event)| row(*seq, event))
                    .collect();
                let ended = rows.iter().map(|row| row.seq).max();
                let compacted = compact(
                    turn,
                    rows,
                    &CompactLimits {
                        piece_bytes: 24,
                        ..CompactLimits::STANDARD
                    },
                    &[],
                );
                assert_eq!(
                    compacted.rows.iter().map(|row| row.seq).max(),
                    ended,
                    "seed {seed}: TurnEnded kept"
                );
                for row in compacted.rows {
                    stored.push((
                        row.seq,
                        serde_json::from_str(&row.payload).expect("compacted rows parse"),
                    ));
                }
            }
            stored.sort_by_key(|(seq, _)| *seq);
            let seqs: Vec<u32> = stored.iter().map(|(seq, _)| *seq).collect();
            let mut unique = seqs.clone();
            unique.dedup();
            assert_eq!(seqs, unique, "seed {seed}: unique seqs");
            assert_eq!(
                seqs.last(),
                timeline.events.last().map(|(seq, _, _)| seq),
                "seed {seed}: MAX(seq) kept"
            );
            let compacted = reduce(stored.iter().map(|(_, event)| event));
            assert_eq!(compacted, live, "seed {seed}");
        }
    }
}
