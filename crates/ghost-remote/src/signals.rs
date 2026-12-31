//! What a linked bot hears by itself, and how nothing of it is lost (docs/remote-sessions.md, "What
//! a bot hears by itself").
//!
//! What a link should hear becomes a signal in its box, written before anything is sent. It waits
//! there until its bot has it: the address it is woken at took it, or the bot looked itself. The
//! rules are here and know neither the service nor a clock: which row of a chat's history settled
//! it, what of a box is still worth telling, when it is sent again, and what it says. Where the
//! boxes are kept is [`Postbox`]; what happens when is `host/signals.rs`.

use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex, PoisonError},
};

use ghost_protocol::{
    GhostEvent, SessionStatus, UiPrompt,
    session::HistoryItem,
    signals::{Command, Knows, NewSignal, Reply, Signal, SignalChange, SignalTaken},
};

use crate::{
    backend::{BackendError, BoxFuture},
    callback::CallbackEvent,
    render,
};

/// The most signals that wait for one link. What is older is told as one.
pub const MOST: usize = 200;
/// How long a signal is kept once it was taken, for whoever reads what is new from a number on.
pub const KEPT_MS: i64 = 7 * 24 * HOUR;

const SECOND: i64 = 1000;
const MINUTE: i64 = 60 * SECOND;
const HOUR: i64 = 60 * MINUTE;
/// How long after each of its first tries a signal that was not taken is sent again.
const STEPS: [i64; 4] = [5 * SECOND, MINUTE, 10 * MINUTE, HOUR];
/// And after that, for three days.
const SLOW: i64 = 6 * HOUR;
const SLOW_TRIES: u32 = 12;
/// The most a link whose address does not answer is tried because something new happened.
const PATIENCE: i64 = MINUTE;

/// When a signal sent `tries` times is sent again, in milliseconds from the last try; none once
/// three days of it are over, and it only waits for the bot to look. Counted in tries, so a clock
/// that is set does not lose it. `refused`: the address said no, and would say no again at once.
pub fn again(tries: u32, refused: bool) -> Option<i64> {
    let quick = u32::try_from(STEPS.len()).unwrap_or(u32::MAX);
    if tries > quick + SLOW_TRIES {
        return None;
    }
    let wait = usize::try_from(tries.saturating_sub(1))
        .ok()
        .and_then(|step| STEPS.get(step).copied())
        .unwrap_or(SLOW);
    Some(if refused { wait.max(HOUR) } else { wait })
}

/// Whether what is to be sent at `next` is due at `at`. A time further away than any step means
/// the clock was set back: it is due.
pub fn due(next: Option<i64>, at: i64) -> bool {
    next.is_some_and(|next| next <= at || next.saturating_sub(at) > SLOW)
}

/// How long a link's address is left alone after `failures` messages in a row that it did not
/// take, however much happens meanwhile.
pub fn patience(failures: u32) -> i64 {
    match failures {
        0 => 0,
        failures => again(failures, false).map_or(PATIENCE, |wait| wait.min(PATIENCE)),
    }
}

/// What settled a chat: how it stands, and which row of its history made it so. Rows only grow in
/// a chat, so what a link knows of it is one number, whatever the clock does and however often
/// Ghost starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settled {
    pub event: CallbackEvent,
    pub seq: i64,
}

/// The rows of a chat's newest page that say how it stands.
#[derive(Default)]
struct Rows {
    /// Where its last turn began, and where one last ended: the row, and whether Ghost ended it when
    /// it started again.
    began: Option<i64>,
    ended: Option<(i64, bool)>,
    error: Option<i64>,
    /// The newest request of its agent that waits.
    asks: Option<i64>,
    last: Option<i64>,
}

fn rows(items: &[HistoryItem]) -> Rows {
    let mut rows = Rows::default();
    let mut waiting: Vec<(&str, i64)> = Vec::new();
    for item in items {
        let seq = i64::from(item.seq);
        rows.last = Some(seq);
        match &item.event {
            GhostEvent::TurnStarted { .. } => rows.began = Some(seq),
            GhostEvent::TurnEnded { recovered, .. } => rows.ended = Some((seq, *recovered)),
            GhostEvent::Error { .. } => rows.error = Some(seq),
            // One that only the person answers is a bot's doing, not the chat's.
            GhostEvent::PermissionRequested(request)
                if !request.request_id.starts_with(ghost_protocol::BOT_REQUEST) =>
            {
                waiting.push((&request.request_id, seq));
            }
            GhostEvent::UiRequest(request)
                if !matches!(request.prompt, UiPrompt::Notify { .. })
                    && !request.request_id.starts_with(ghost_protocol::BOT_REQUEST) =>
            {
                waiting.push((&request.request_id, seq));
            }
            GhostEvent::PermissionResolved { request_id, .. }
            | GhostEvent::UiResolved { request_id, .. } => {
                waiting.retain(|(id, _)| id != request_id);
            }
            _ => {}
        }
    }
    rows.asks = waiting.iter().map(|(_, seq)| *seq).max();
    rows
}

/// How a chat stands, for its links; none while it works, or when nothing ever happened in it.
/// `items` is its newest page. What a bot asked the person is not the chat's doing: while only
/// that waits, the chat stands as it does without it.
pub fn settled(
    status: SessionStatus,
    needs_attention: bool,
    items: &[HistoryItem],
) -> Option<Settled> {
    let rows = rows(items);
    if let Some(seq) = rows.asks.filter(|_| needs_attention) {
        return Some(Settled {
            event: CallbackEvent::Asking,
            seq,
        });
    }
    match status {
        SessionStatus::Running | SessionStatus::Starting | SessionStatus::Cancelling => None,
        SessionStatus::Failed | SessionStatus::AuthRequired => Some(Settled {
            event: CallbackEvent::Failed,
            seq: rows
                .ended
                .map(|(seq, _)| seq)
                .max(rows.error)
                .or(rows.last)
                .unwrap_or(0),
        }),
        SessionStatus::Ready | SessionStatus::Stopped | SessionStatus::Stopping => {
            rows.ended.map(|(seq, recovered)| Settled {
                event: if recovered {
                    CallbackEvent::Failed
                } else {
                    CallbackEvent::Finished
                },
                seq,
            })
        }
    }
}

/// Whether something waits in the chat that `items` do not show, and it may be its agent's: a
/// request belongs to the turn that made it, and this turn began further up.
pub fn asks_further_up(needs_attention: bool, items: &[HistoryItem]) -> bool {
    let rows = rows(items);
    needs_attention && rows.asks.is_none() && rows.began.is_none()
}

/// What whoever reads `items` of a chat that stands so knows of it: the row that settled it, and
/// the newest there was. While it works that is where its turn began, and what comes after it is
/// still to be looked at.
pub fn shown(status: SessionStatus, needs_attention: bool, items: &[HistoryItem]) -> (i64, i64) {
    match settled(status, needs_attention, items) {
        Some(settled) => (
            settled.seq,
            items.last().map_or(settled.seq, |item| i64::from(item.seq)),
        ),
        None => (rows(items).began.unwrap_or(-1), -1),
    }
}

/// How a chat stands for a link at the moment its box is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stand {
    /// It waits for an answer.
    pub asks: bool,
    /// Its agent works.
    pub works: bool,
}

/// One thing a link is told, and the signals it stands for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub signal: Signal,
    /// How many turns of the chat ended since the link last heard, this one with them.
    pub turns: u32,
    /// The chat works again: this is not how it stands any more.
    pub again: bool,
    pub ids: Vec<i64>,
}

/// What of a box is told now, oldest first, and what is over without being told.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Picked {
    pub tell: Vec<Item>,
    pub over: Vec<i64>,
}

/// Goes through what waits for a link. `stands`: how a chat stands, none for one the link does not
/// see (any more); `open`: whether a question an agent asked the bot still waits.
///
/// A chat is told once, as it last settled: three turns that ended meanwhile are one line that says
/// so. A request is told while it waits, and one that was answered is over. So is yesterday's
/// brief once there is a newer one.
pub fn pick(
    waiting: Vec<Signal>,
    stands: impl Fn(&str) -> Option<Stand>,
    open: impl Fn(&Signal) -> bool,
) -> Picked {
    let mut picked = Picked::default();
    let mut of_chat: HashMap<String, usize> = HashMap::new();
    let newest_brief = waiting
        .iter()
        .rev()
        .find(|signal| kind(signal) == Some(CallbackEvent::Brief))
        .map(|signal| signal.id);
    for signal in waiting {
        let event = kind(&signal);
        let stand = match &signal.chat {
            None => None,
            Some(chat) => match stands(chat) {
                Some(stand) => Some(stand),
                None => {
                    picked.over.push(signal.id);
                    continue;
                }
            },
        };
        let over = match event {
            Some(CallbackEvent::Asking) => stand.is_some_and(|stand| !stand.asks),
            Some(CallbackEvent::Brief) => newest_brief != Some(signal.id),
            Some(CallbackEvent::Question) => !open(&signal),
            _ => false,
        };
        if over {
            picked.over.push(signal.id);
            continue;
        }
        let ended = u32::from(matches!(
            event,
            Some(CallbackEvent::Finished | CallbackEvent::Failed)
        ));
        let id = signal.id;
        let state = signal.seq.is_some() && event.is_some_and(CallbackEvent::is_state);
        let (Some(chat), true) = (signal.chat.clone(), state) else {
            picked.tell.push(Item {
                signal,
                turns: 0,
                again: false,
                ids: vec![id],
            });
            continue;
        };
        let again = stand.is_some_and(|stand| stand.works);
        match of_chat.get(&chat).copied() {
            Some(index) => {
                // The newest way it settled takes the place of the ones before, where it belongs.
                let mut item = picked.tell.remove(index);
                for at in of_chat.values_mut() {
                    if *at > index {
                        *at -= 1;
                    }
                }
                item.turns += ended;
                item.ids.push(id);
                if signal.seq >= item.signal.seq {
                    item.signal = signal;
                }
                of_chat.insert(chat, picked.tell.len());
                picked.tell.push(item);
            }
            None => {
                of_chat.insert(chat, picked.tell.len());
                picked.tell.push(Item {
                    signal,
                    turns: ended,
                    again,
                    ids: vec![id],
                });
            }
        }
    }
    picked
}

/// The mark of what a link hears when a task queued for the night could not start.
pub fn queued(id: &str) -> String {
    format!("queued:{id}")
}

/// What a signal says happened; none for a word a newer Ghost wrote.
pub fn kind(signal: &Signal) -> Option<CallbackEvent> {
    CallbackEvent::of(&signal.event)
}

/// A message for a link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Letter {
    pub event: CallbackEvent,
    /// The chat it is about, when it is about one thing in one.
    pub chat: String,
    pub title: String,
    pub text: String,
}

/// How many things are told in full in one message, and in how many characters together. More are
/// told in a line each, and no more lines than this.
const IN_FULL: usize = 5;
const IN_FULL_CHARS: usize = 4_000;
const LINES: usize = 40;

/// `items` as one message. `address`: where the person opens a chat.
pub fn letter(items: &[Item], address: impl Fn(&str) -> Option<String>) -> Letter {
    if let [item] = items {
        return Letter {
            event: kind(&item.signal).unwrap_or(CallbackEvent::Several),
            chat: item.signal.chat.clone().unwrap_or_default(),
            title: item.signal.title.clone(),
            text: in_full(item, &address),
        };
    }
    let mut text = format!(
        "Ghost: {} things since you last heard, the newest last.\n",
        items.len()
    );
    let whole: Vec<String> = items
        .iter()
        .map(|item| in_full(item, &address))
        .map(|words| words.strip_prefix("Ghost: ").map_or(words.clone(), capital))
        .collect();
    if items.len() <= IN_FULL
        && whole
            .iter()
            .map(|words| words.chars().count())
            .sum::<usize>()
            <= IN_FULL_CHARS
    {
        for words in whole {
            text.push('\n');
            text.push_str(&words);
            text.push('\n');
        }
    } else {
        text.push_str(&lines(items));
        text.push_str("Call read with a chat for the rest of it.");
    }
    Letter {
        event: CallbackEvent::Several,
        chat: String::new(),
        title: String::new(),
        text: text.trim_end().to_owned(),
    }
}

/// `items` in a line each, for `inbox` and for a message with many. What is asked of the bot
/// itself, and its brief, are whole: nothing else says them.
pub fn lines(items: &[Item]) -> String {
    let mut out = String::new();
    let left_out = items.len().saturating_sub(LINES);
    if left_out > 0 {
        let mut counts = BTreeMap::new();
        for item in &items[..left_out] {
            count(&mut counts, &item.signal, item.turns.max(1));
        }
        out.push_str(&format!("- Before that: {}.\n", counted(&counts)));
    }
    for item in &items[left_out..] {
        match kind(&item.signal) {
            Some(CallbackEvent::Brief | CallbackEvent::Question) => {
                out.push_str(&item.signal.words);
                out.push('\n');
            }
            _ => {
                out.push_str("- ");
                out.push_str(&item.signal.line);
                match (item.turns > 1, item.again) {
                    (true, true) => out.push_str(&format!(
                        " ({} turns of it ended, and it works again.)",
                        item.turns
                    )),
                    (true, false) => {
                        out.push_str(&format!(" ({} turns of it ended.)", item.turns));
                    }
                    (false, true) => out.push_str(" (It works again.)"),
                    (false, false) => {}
                }
                out.push('\n');
            }
        }
    }
    out
}

fn in_full(item: &Item, address: impl Fn(&str) -> Option<String>) -> String {
    let mut text = item.signal.words.clone();
    if item.turns > 1 {
        text.push_str(&format!(
            "\n{} turns of it ended since you last heard; this is the last of them.",
            item.turns
        ));
    }
    if item.again {
        text.push_str("\nIts agent works again since then.");
    }
    if let Some(address) = item.signal.chat.as_deref().and_then(address) {
        text.push_str(&format!("\nYour person opens it at {address}"));
    }
    text
}

fn capital(words: &str) -> String {
    let mut letters = words.chars();
    letters.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(letters).collect()
    })
}

fn count(counts: &mut BTreeMap<String, u32>, signal: &Signal, times: u32) {
    if signal.counts.is_empty() {
        *counts.entry(signal.event.clone()).or_default() += times;
    }
    for (event, times) in &signal.counts {
        *counts.entry(event.clone()).or_default() += times;
    }
}

/// What many signals say together, in one sentence without its end: "chats finished 12 times,
/// failed twice and asked once".
pub fn counted(counts: &BTreeMap<String, u32>) -> String {
    let times = |n: u32| match n {
        1 => "once".to_owned(),
        2 => "twice".to_owned(),
        n => format!("{} times", crate::command::grouped(n as usize)),
    };
    let mut chats = Vec::new();
    let mut rest = Vec::new();
    let mut others = 0;
    // In the order a person would say it, not the alphabet's.
    for event in CallbackEvent::ALL {
        let Some(n) = counts.get(event.word()).copied().filter(|n| *n > 0) else {
            continue;
        };
        match event {
            CallbackEvent::Finished => chats.push(format!("finished {}", times(n))),
            CallbackEvent::Failed => chats.push(format!("failed {}", times(n))),
            CallbackEvent::Asking => chats.push(format!("asked {}", times(n))),
            CallbackEvent::Checks => rest.push(format!("checks failed {}", times(n))),
            CallbackEvent::PullRequest => {
                rest.push(format!("pull requests changed {}", times(n)));
            }
            _ => others += n,
        }
    }
    others += counts
        .iter()
        .filter(|(event, _)| CallbackEvent::of(event).is_none())
        .map(|(_, n)| *n)
        .sum::<u32>();
    let mut parts = Vec::new();
    if !chats.is_empty() {
        parts.push(format!("chats {}", listed(&chats)));
    }
    parts.extend(rest);
    if others > 0 {
        parts.push(match others {
            1 => "one other thing".into(),
            n => format!("{n} other things"),
        });
    }
    listed(&parts)
}

fn listed(parts: &[String]) -> String {
    match parts {
        [] => "nothing".into(),
        [one] => one.clone(),
        [first @ .., last] => format!("{} and {last}", first.join(", ")),
    }
}

/// Whether only its own words say it: the answer to a question carries its code, and a brief is
/// one thing already. Neither goes into another signal.
fn by_itself(signal: &Signal) -> bool {
    matches!(
        kind(signal),
        Some(CallbackEvent::Question | CallbackEvent::Brief)
    )
}

/// The oldest of what waits for a link, when there is more than it keeps: they become one
/// ([`fold`]), and [`MOST`] are left with it.
pub fn too_many(waiting: &[Signal]) -> Vec<Signal> {
    match waiting.len().checked_sub(MOST) {
        None | Some(0) => Vec::new(),
        Some(extra) => waiting
            .iter()
            .filter(|signal| !by_itself(signal))
            // The one that stands for them takes a place too.
            .take(extra + 1)
            .cloned()
            .collect(),
    }
}

/// One signal in the place of many.
pub fn fold(old: &[Signal]) -> Option<NewSignal> {
    let last = old.last()?;
    let mut counts = BTreeMap::new();
    for signal in old {
        count(&mut counts, signal, 1);
    }
    let line = format!(
        "Longer ago, told as one because it was so much: {}. chats lists how each stands.",
        counted(&counts)
    );
    Some(NewSignal {
        bot: last.bot.clone(),
        mark: format!("fold:{}", last.id),
        event: CallbackEvent::Several.word().into(),
        at: last.at,
        words: format!("Ghost: {line}"),
        line,
        counts,
        next_at: last.next_at,
        ..NewSignal::default()
    })
}

/// How many chats the line of a link that goes on names.
const NAMED: usize = 10;

/// What a link is told when it goes on after a pause: everything it would have heard meanwhile,
/// in one line, and the signals that line stands for. None for less than two things, which are
/// told as they are.
pub fn gone_on(items: &[Item], at: i64) -> Option<(Vec<i64>, NewSignal)> {
    let items: Vec<&Item> = items
        .iter()
        .filter(|item| !by_itself(&item.signal))
        .collect();
    let ids: Vec<i64> = items.iter().flat_map(|item| &item.ids).copied().collect();
    let newest = ids.iter().max()?;
    if items.len() < 2 {
        return None;
    }
    let (mut finished, mut failed, mut asking) = (0_u32, 0_u32, 0_u32);
    let mut named = Vec::new();
    let mut counts = BTreeMap::new();
    for item in items.iter().rev() {
        let signal = &item.signal;
        count(&mut counts, signal, 1);
        let chat = signal.chat.as_deref().unwrap_or_default();
        let how = match kind(signal) {
            Some(CallbackEvent::Finished) => {
                finished += 1;
                Some("finished")
            }
            Some(CallbackEvent::Failed) => {
                failed += 1;
                Some("failed")
            }
            Some(CallbackEvent::Asking) => {
                asking += 1;
                Some("waits for an answer")
            }
            _ => None,
        };
        named.push(match how.filter(|_| !chat.is_empty()) {
            Some(how) => format!("{chat} \"{}\" {how}", render::cut(&signal.title, 60)),
            None => signal.line.trim_end_matches('.').to_owned(),
        });
    }
    let chats = |n: u32| match n {
        1 => "1 chat".to_owned(),
        n => format!("{n} chats"),
    };
    let mut sums = Vec::new();
    if finished > 0 {
        sums.push(format!("{} finished", chats(finished)));
    }
    if failed > 0 {
        sums.push(format!("{} failed", chats(failed)));
    }
    if asking > 0 {
        sums.push(format!(
            "{} {} for an answer",
            chats(asking),
            if asking == 1 { "waits" } else { "wait" }
        ));
    }
    let more = named.len().saturating_sub(NAMED);
    named.truncate(NAMED);
    let line = format!(
        "You were paused, and go on. Meanwhile{}: {}{}. Call read with a chat for the rest of it.",
        if sums.is_empty() {
            String::new()
        } else {
            format!(" {}", listed(&sums))
        },
        named.join("; "),
        if more > 0 {
            format!("; and {more} more, which chats lists")
        } else {
            String::new()
        }
    );
    let one = NewSignal {
        bot: items[0].signal.bot.clone(),
        mark: format!("resumed:{newest}"),
        event: CallbackEvent::Several.word().into(),
        at,
        words: format!("Ghost: {line}"),
        line,
        counts,
        next_at: Some(at),
        ..NewSignal::default()
    };
    Some((ids, one))
}

/// Where a workspace keeps the boxes of its links. It carries commands out and decides nothing.
pub trait Postbox: Send + Sync + 'static {
    fn run(&self, command: Command) -> BoxFuture<'_, Result<Reply, BackendError>>;
}

/// The boxes, asked for what they answer.
#[derive(Clone)]
pub struct Boxes(Arc<dyn Postbox>);

impl Boxes {
    pub fn new(postbox: Arc<dyn Postbox>) -> Self {
        Self(postbox)
    }

    /// Puts signals in and says which were new.
    pub async fn put(
        &self,
        signals: Vec<NewSignal>,
        knows: Vec<Knows>,
    ) -> Result<Vec<Signal>, BackendError> {
        self.signals(Command::Put { signals, knows }).await
    }

    pub async fn begin(&self, knows: Knows) -> Result<(), BackendError> {
        self.0.run(Command::Begin { knows }).await.map(|_| ())
    }

    pub async fn waiting(&self, bot: &str) -> Result<Vec<Signal>, BackendError> {
        let mut waiting = self.signals(Command::Waiting { bot: bot.into() }).await?;
        // A summary row is written last, but replaces the oldest unread rows.
        // Keep it first when folding or counting again. Since still uses the real cursor.
        waiting.sort_by(|a, b| {
            let key = |s: &Signal| (!s.mark.starts_with("fold:"), s.at);
            key(a)
                .cmp(&key(b))
                .then_with(|| a.chat.cmp(&b.chat))
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(waiting)
    }

    pub async fn cursor(&self, bot: &str) -> Result<i64, BackendError> {
        match self.0.run(Command::Cursor { bot: bot.into() }).await? {
            Reply::Cursor(id) => Ok(id),
            _ => Err(odd()),
        }
    }

    pub async fn since(
        &self,
        bot: &str,
        after: i64,
        most: usize,
    ) -> Result<Vec<Signal>, BackendError> {
        let bot = bot.into();
        self.signals(Command::Since { bot, after, most }).await
    }

    pub async fn change(&self, bot: &str, changes: Vec<SignalChange>) -> Result<(), BackendError> {
        if changes.is_empty() {
            return Ok(());
        }
        let bot = bot.into();
        self.0
            .run(Command::Change { bot, changes })
            .await
            .map(|_| ())
    }

    /// `ids` are over, `how`.
    pub async fn take(
        &self,
        bot: &str,
        ids: impl IntoIterator<Item = i64>,
        at: i64,
        how: &'static str,
    ) -> Result<(), BackendError> {
        let changes = ids
            .into_iter()
            .map(|id| SignalChange::Taken { id, at, how })
            .collect();
        self.change(bot, changes).await
    }

    pub async fn fold(&self, ids: Vec<i64>, one: NewSignal) -> Result<Vec<Signal>, BackendError> {
        self.signals(Command::Fold { ids, one }).await
    }

    pub async fn known(&self, bot: &str) -> Result<HashMap<String, Knows>, BackendError> {
        match self.0.run(Command::Known { bot: bot.into() }).await? {
            Reply::Known(known) => Ok(known
                .into_iter()
                .map(|knows| (knows.chat.clone(), knows))
                .collect()),
            _ => Err(odd()),
        }
    }

    pub async fn unseen(&self, bot: &str) -> Result<Vec<String>, BackendError> {
        match self.0.run(Command::Unseen { bot: bot.into() }).await? {
            Reply::Chats(chats) => Ok(chats),
            _ => Err(odd()),
        }
    }

    pub async fn count(&self, chat: &str, mark: &str) -> Result<u32, BackendError> {
        let command = Command::Count {
            chat: chat.into(),
            mark: mark.into(),
        };
        match self.0.run(command).await? {
            Reply::Count(count) => Ok(count),
            _ => Err(odd()),
        }
    }

    pub async fn forget(&self, bot: &str) -> Result<(), BackendError> {
        self.0
            .run(Command::Forget { bot: bot.into() })
            .await
            .map(|_| ())
    }

    pub async fn tidy(&self, bots: Vec<String>, at: i64) -> Result<(), BackendError> {
        let before = at.saturating_sub(KEPT_MS);
        self.0.run(Command::Tidy { bots, before }).await.map(|_| ())
    }

    async fn signals(&self, command: Command) -> Result<Vec<Signal>, BackendError> {
        match self.0.run(command).await? {
            Reply::Signals(signals) => Ok(signals),
            _ => Err(odd()),
        }
    }
}

fn odd() -> BackendError {
    BackendError::new("failed", "The computer's database answered something else.")
}

/// Boxes without a database, for a backend that has none: they last as long as Ghost runs.
#[derive(Default)]
pub struct InMemory(Mutex<Kept>);

#[derive(Default)]
struct Kept {
    last: i64,
    signals: Vec<Signal>,
    known: BTreeMap<(String, String), Knows>,
}

impl Kept {
    fn put(&mut self, one: NewSignal) -> Option<Signal> {
        let has = self
            .signals
            .iter()
            .any(|kept| kept.bot == one.bot && kept.mark == one.mark);
        let knows = one.chat.as_ref().zip(one.seq).is_some_and(|(chat, seq)| {
            self.known
                .get(&(one.bot.clone(), chat.clone()))
                .is_some_and(|knows| knows.seq >= seq)
        });
        if has || knows {
            return None;
        }
        self.last += 1;
        let signal = Signal {
            id: self.last,
            bot: one.bot,
            mark: one.mark,
            event: one.event,
            at: one.at,
            chat: one.chat,
            seq: one.seq,
            title: one.title,
            words: one.words,
            line: one.line,
            counts: one.counts,
            tries: 0,
            next_at: one.next_at,
            taken: None,
        };
        self.signals.push(signal.clone());
        Some(signal)
    }

    fn open(&mut self, bot: &str, id: i64) -> Option<&mut Signal> {
        self.signals
            .iter_mut()
            .find(|kept| kept.id == id && kept.bot == bot && kept.taken.is_none())
    }

    fn take(&mut self, bot: &str, id: i64, at: i64, how: &str) {
        if let Some(signal) = self.open(bot, id) {
            signal.next_at = None;
            signal.taken = Some(SignalTaken {
                at,
                how: how.to_owned(),
            });
        }
    }

    fn run(&mut self, command: Command) -> Reply {
        match command {
            Command::Put { signals, knows } => {
                let new = signals
                    .into_iter()
                    .filter_map(|one| self.put(one))
                    .collect();
                for knows in knows {
                    let key = (knows.bot.clone(), knows.chat.clone());
                    let kept = self.known.entry(key).or_insert_with(|| knows.clone());
                    kept.seq = kept.seq.max(knows.seq);
                    kept.seen = kept.seen.max(knows.seen);
                }
                Reply::Signals(new)
            }
            Command::Begin { knows } => {
                self.known
                    .insert((knows.bot.clone(), knows.chat.clone()), knows);
                Reply::Done
            }
            Command::Waiting { bot } => Reply::Signals(
                self.signals
                    .iter()
                    .filter(|kept| kept.bot == bot && kept.taken.is_none())
                    .cloned()
                    .collect(),
            ),
            Command::Cursor { bot } => Reply::Cursor(
                self.signals
                    .iter()
                    .rev()
                    .find(|s| s.bot == bot)
                    .map_or(0, |s| s.id),
            ),
            Command::Since { bot, after, most } => Reply::Signals(
                self.signals
                    .iter()
                    .filter(|kept| kept.bot == bot && kept.id > after)
                    .take(most)
                    .cloned()
                    .collect(),
            ),
            Command::Change { bot, changes } => {
                for change in changes {
                    match change {
                        SignalChange::Taken { id, at, how } => self.take(&bot, id, at, how),
                        SignalChange::Tried { id, tries, next_at } => {
                            if let Some(signal) = self.open(&bot, id) {
                                signal.tries = tries;
                                signal.next_at = next_at;
                            }
                        }
                    }
                }
                Reply::Done
            }
            Command::Fold { ids, one } => {
                for id in ids {
                    self.take(&one.bot.clone(), id, one.at, "folded");
                }
                Reply::Signals(self.put(one).into_iter().collect())
            }
            Command::Known { bot } => Reply::Known(
                self.known
                    .values()
                    .filter(|knows| knows.bot == bot)
                    .cloned()
                    .collect(),
            ),
            // It holds no chats, so it cannot tell: every one may have moved on.
            Command::Unseen { bot } => Reply::Chats(
                self.known
                    .values()
                    .filter(|knows| knows.bot == bot)
                    .map(|knows| knows.chat.clone())
                    .collect(),
            ),
            Command::Count { chat, mark } => Reply::Count(
                self.signals
                    .iter()
                    .filter(|kept| {
                        kept.chat.as_deref() == Some(&*chat) && kept.mark.starts_with(&mark)
                    })
                    .count()
                    .try_into()
                    .unwrap_or(u32::MAX),
            ),
            Command::Forget { bot } => {
                self.signals.retain(|kept| kept.bot != bot);
                self.known.retain(|(kept, _), _| *kept != bot);
                Reply::Done
            }
            Command::Tidy { bots, before } => {
                self.signals.retain(|kept| {
                    bots.contains(&kept.bot)
                        && kept.taken.as_ref().is_none_or(|taken| taken.at >= before)
                });
                self.known.retain(|(kept, _), _| bots.contains(kept));
                Reply::Done
            }
        }
    }
}

impl Postbox for InMemory {
    fn run(&self, command: Command) -> BoxFuture<'_, Result<Reply, BackendError>> {
        let reply = self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .run(command);
        Box::pin(async { Ok(reply) })
    }
}

#[cfg(test)]
mod tests;
