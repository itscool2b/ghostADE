//! What the open workspace's bots hear by themselves while the service runs. The rules are in
//! [`crate::signals`]; this is who looks, and when.
//!
//! Three things happen here. Somebody looks at how a chat came to stand ([`look`]): a moment after
//! it settled, again every minute for what no change was heard of, and when Ghost starts, for what
//! happened while it was closed. What a link does not know of it goes into the link's box. The
//! postman ([`postman`]) takes what is in a box to the address its bot is woken at, until the bot
//! has it. And whatever a bot reads by a call of its own is taken out of its box once the answer
//! was handed over ([`Attending`]), and is not sent to it while the call runs.

use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use ghost_protocol::{
    session::{ChatSummary, HistoryItem},
    signals::{Knows, NewSignal, Signal, SignalChange},
};
use tokio::{
    sync::{Notify, broadcast},
    time::Instant,
};

use super::{News, Service, Shared, Stage, TELL_AFTER, bots, lock, notify, now, start_review};
use crate::{
    backend::{Backend, BackendError, BoxFuture},
    bot::{Needs, Rights, fence::Fence},
    callback::{self, CallbackEvent, Delivery, Part, Sent},
    crypto,
    registry::{By, Listener, Standing, Task, Way},
    render,
    signals::{self, Boxes, InMemory, Item, Settled, Stand},
    wire::Overview,
};

/// How often the boxes are looked at when nothing in them is due.
const LOOK: Duration = Duration::from_secs(60);
/// How soon after something could not be read or written.
const SOON: Duration = Duration::from_secs(5);
/// The longest one message may take to be delivered.
const DELIVERY: Duration = Duration::from_secs(60);
/// A task that was done longer ago than this, with nobody there to start its review, is not
/// reviewed any more.
const REVIEW_MS: i64 = 24 * 60 * 60 * 1000;
/// How many pages before the newest are read for a request that began further up.
const FURTHER: usize = 4;
/// What a link's address is sent of what happened before it had one.
const NEW_WAY_MS: i64 = 3 * 24 * 60 * 60 * 1000;

/// What the service holds of its links' boxes while it runs.
pub(super) struct State {
    /// The boxes of workspaces whose backend keeps none, by workspace.
    spare: Mutex<HashMap<String, Arc<InMemory>>>,
    /// Something came, or may be sent now: [`postman`] looks.
    wake: Notify,
    mail: Mutex<HashMap<String, Mail>>,
    /// The calls that run, each under a number of its own.
    calls: Mutex<HashMap<u64, Call>>,
    tickets: AtomicU64,
    /// What could not be written down, by workspace. It is tried again.
    unsaved: Mutex<Vec<(String, Unsaved)>>,
    /// Chats somebody is about to look at.
    settling: Mutex<HashSet<String>>,
    /// Reviews that are being started, or could not be, by the chat whose work it is.
    reviews: Mutex<HashMap<String, Review>>,
    /// What went into a box, for whoever takes it on by a way of its own.
    pub(super) news: broadcast::Sender<Signal>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            spare: Mutex::default(),
            wake: Notify::new(),
            mail: Mutex::default(),
            calls: Mutex::default(),
            tickets: AtomicU64::new(0),
            unsaved: Mutex::default(),
            settling: Mutex::default(),
            reviews: Mutex::default(),
            news: broadcast::Sender::new(256),
        }
    }
}

/// How one link's letters go.
#[derive(Default)]
struct Mail {
    brief_date: Option<u32>,
    /// The signals of the letter that is on its way.
    flying: Vec<i64>,
    /// How many letters in a row its address did not take, and until when it is left alone.
    failures: u32,
    until: Option<Instant>,
    /// It has a new address: what waits is sent there from the start.
    fresh: bool,
    /// Signals its bot has and whose box could not be told so yet.
    done: HashMap<i64, &'static str>,
    waiting: u32,
}

/// A call of a link's that runs.
struct Call {
    bot: String,
    /// The chats it is about, as its arguments name them or once it is over.
    chats: Vec<String>,
    /// It reads everything there is (`inbox`).
    all: bool,
    /// Which chats it makes or does something in shows as it goes.
    link: Weak<Fence>,
}

#[derive(Clone)]
enum Unsaved {
    Signal(NewSignal),
    Begin(Knows),
}

enum Review {
    Starting,
    /// It could not start, for the work that ended with row `seq`, and what is said of that.
    Failed {
        seq: i64,
        note: String,
    },
}

/// What a review came to.
enum Reviewing {
    Began,
    /// Its link is paused. The review begins when the link goes on.
    Waits,
    /// Somebody else is starting it, who also tells of it.
    Underway,
    Failed(String),
}

/// The boxes of the workspace `scope`, which `backend` is bound to.
pub(super) fn boxes(
    shared: &Shared,
    backend: &Arc<dyn Backend>,
    scope: &str,
) -> Result<Boxes, BackendError> {
    Ok(Boxes::new(match backend.postbox()? {
        Some(postbox) => postbox,
        None => lock(&shared.signals.spare)
            .entry(scope.to_owned())
            .or_default()
            .clone(),
    }))
}

/// Why a chat is looked at.
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Cause {
    /// A change that phones hear of, and how the chat stood with it: they do if it still does.
    pub phones: Option<(Stage, CallbackEvent)>,
    /// The review of its work begins, however long ago that was done.
    pub review: bool,
}

/// Looks at `chat` in a moment, when it has settled. A bot that waited for it in a call of its own
/// has its answer by then.
pub(super) fn settle(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    chat: &str,
    cause: Cause,
) {
    let alone = cause.phones.is_none();
    if alone && !lock(&shared.signals.settling).insert(chat.to_owned()) {
        return;
    }
    let (shared, backend) = (shared.clone(), backend.clone());
    let (scope, chat) = (scope.to_owned(), chat.to_owned());
    tokio::spawn(async move {
        let ask = cause.phones.and_then(|_| {
            let task = lock(&shared.registry).task_of(&chat);
            let mut about = vec![chat.as_str()];
            about.extend(
                task.as_ref()
                    .map(|task| task.builder.as_str())
                    .filter(|id| *id != chat),
            );
            notify::ask_looking(&shared, &about)
        });
        tokio::time::sleep(TELL_AFTER).await;
        let looking = notify::looked(&shared, ask);
        // Let go before the chat is read: what changes from here on is looked at again.
        if alone {
            lock(&shared.signals.settling).remove(&chat);
        }
        // What cannot be read now is looked at again within the minute (`catch_up`).
        if let Ok(overview) = backend.overview().await {
            let _ = look(&shared, &backend, &scope, &overview, &chat, cause, looking).await;
        }
    });
}

/// The newest rows of a chat, with those before them where something waits that they do not show.
async fn read(
    backend: &Arc<dyn Backend>,
    chat: &ChatSummary,
) -> Result<Vec<HistoryItem>, BackendError> {
    let page = backend.history(&chat.id, u32::MAX).await?;
    let (mut items, mut before) = (page.items, page.before_seq.filter(|_| page.has_more));
    for _ in 0..FURTHER {
        let Some(seq) = before.filter(|_| signals::asks_further_up(chat.needs_attention, &items))
        else {
            break;
        };
        let mut older = backend.history(&chat.id, seq).await?;
        before = older.before_seq.filter(|_| older.has_more);
        older.items.append(&mut items);
        items = older.items;
    }
    Ok(items)
}

/// Looks at how `chat` stands. Its review begins if it is the work of a task that is done; the
/// phones that chose to hear of its change do; and every link that follows it gets what it does not
/// know of it yet into its box.
async fn look(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    overview: &Overview,
    chat: &str,
    cause: Cause,
    looking: std::collections::HashSet<String>,
) -> Result<(), BackendError> {
    let Some(entry) = overview.chats.iter().find(|entry| entry.chat.id == chat) else {
        return Ok(());
    };
    let stage = Stage::of(entry.chat.status, entry.chat.needs_attention);
    let (links, task, review, any_push) = {
        let registry = lock(&shared.registry);
        let links: Vec<Listener> = registry
            .listeners(now())
            .into_iter()
            .filter(|link| link.follows(chat))
            .collect();
        (
            links,
            registry.task_of(chat),
            registry.review_due(chat),
            registry.any_push(),
        )
    };
    // The chat moved on since: a later change tells of that.
    if entry.chat.snoozed.is_some() && stage != Stage::Asking {
        notify::no_longer(shared, &notify::About::of(overview, entry));
    }
    let phones = cause
        .phones
        .filter(|(at, _)| any_push && entry.chat.snoozed.is_none() && *at == stage)
        .map(|(_, event)| event);
    if stage == Stage::Busy || (links.is_empty() && review.is_none() && phones.is_none()) {
        return Ok(());
    }
    let items = read(backend, &entry.chat).await?;
    // A still-open review that only the person can decide is independent of this turn.
    // The session knows what waits now, even when an old request is still in its history.
    let agent_asks = entry.chat.needs_attention && !backend.only_bots_ask(chat);
    let settled = signals::settled(entry.chat.status, agent_asks, &items);

    // A task's work is done: its review begins, and its bot (or its phone) is told once, when that
    // is done too.
    let mut note = None;
    let mut began = None;
    let mut waits = None;
    if let Some(task) = review
        && let Some(settled) = settled.filter(|settled| settled.event == CallbackEvent::Finished)
        && (cause.review || ended_lately(&items, settled.seq))
    {
        match begin_review(shared, backend, &task, settled.seq).await {
            Reviewing::Began => began = Some(task),
            // Told when the link goes on, and the review with it.
            Reviewing::Waits => {
                lock(&shared.registry).miss(&task.bot, chat);
                waits = Some(task.bot);
            }
            Reviewing::Underway => return Ok(()),
            // The work is told of as it is, with why no review follows.
            Reviewing::Failed(why) => note = Some(why),
        }
    }
    if let Some(event) = phones.filter(|_| began.is_none()) {
        News {
            overview,
            entry,
            items: &items,
            event,
            task: task.as_ref(),
            note: note.as_deref(),
            looking,
        }
        .tell(shared);
    }

    let (Some(settled), false) = (settled, links.is_empty()) else {
        return Ok(());
    };
    let boxes = boxes(shared, backend, scope)?;
    try_again(shared, &boxes, scope).await?;
    let says = Says {
        overview,
        entry,
        items: &items,
        settled,
        reviewed: match task.filter(|task| {
            settled.event == CallbackEvent::Finished && task.reviewer.as_deref() == Some(chat)
        }) {
            Some(task) => done_by(backend, overview, &task).await,
            None => None,
        },
        note,
    };
    let last = items.last().map_or(settled.seq, |item| i64::from(item.seq));
    for link in links.iter().filter(|link| waits.as_ref() != Some(&link.id)) {
        let known = boxes.known(&link.id).await?.remove(chat);
        // A link that followed the chat before there were boxes begins with how it stands now.
        let fresh = known.is_some_and(|known| known.seq < settled.seq);
        // The one whose task is reviewed hears of the work together with the review.
        let its = began
            .as_ref()
            .is_some_and(|task| task.by == By::Bot && task.bot == link.id);
        let mut new = Vec::new();
        if fresh && !its && sees(shared, backend, scope, &link.id, chat).await? {
            new.push(says.signal(link));
        }
        let knows = Knows {
            bot: link.id.clone(),
            chat: chat.to_owned(),
            seq: settled.seq,
            seen: last,
        };
        arrived(shared, boxes.put(new, vec![knows]).await?);
    }
    Ok(())
}

/// Whether the turn that ended with row `seq` did not long ago.
fn ended_lately(items: &[HistoryItem], seq: i64) -> bool {
    items
        .iter()
        .rev()
        .find(|item| i64::from(item.seq) == seq)
        .is_some_and(|item| now().saturating_sub(item.at) <= REVIEW_MS)
}

/// The work a task's review is of: its chat, and its newest rows.
async fn done_by(
    backend: &Arc<dyn Backend>,
    overview: &Overview,
    task: &Task,
) -> Option<(ChatSummary, Vec<HistoryItem>)> {
    let work = backend.history(&task.builder, u32::MAX).await.ok()?;
    overview
        .chats
        .iter()
        .find(|entry| entry.chat.id == task.builder)
        .map(|entry| (entry.chat.clone(), work.items))
}

/// Whether link `bot` sees `chat`. Of a link that is paused it is found out when it goes on.
async fn sees(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    bot: &str,
    chat: &str,
) -> Result<bool, BackendError> {
    let link = bots::fence(shared, backend, scope, bot, false);
    match link.enter_to(chat, Needs::Reading).await {
        Ok(_) => Ok(true),
        Err(error) if error.code == "paused" => Ok(true),
        Err(error) if matches!(error.code, "not_found" | "removed" | "refused") => Ok(false),
        Err(error) => Err(error),
    }
}

/// How a chat stands, as links are told of it.
struct Says<'a> {
    overview: &'a Overview,
    entry: &'a ghost_protocol::workspace::WorkspaceChat,
    items: &'a [HistoryItem],
    settled: Settled,
    /// The work this chat reviewed.
    reviewed: Option<(ChatSummary, Vec<HistoryItem>)>,
    note: Option<String>,
}

impl Says<'_> {
    /// What a link that may do `rights` is told: alone, and in a line among others.
    fn words(&self, rights: Rights) -> (String, String) {
        let chat = &self.entry.chat;
        let project = project_of(self.overview, &self.entry.project_id);
        let event = self.settled.event;
        let (mut words, mut line) = match &self.reviewed {
            Some((work, rows)) => (
                callback::reviewed_text(work, rows, chat, self.items, project),
                callback::reviewed_line(work, chat, self.items, project),
            ),
            None => (
                callback::text(event, chat, project, self.items, rights.approve),
                callback::line(event, chat, project, self.items),
            ),
        };
        if let Some(note) = &self.note {
            words.push_str(&format!("\n{note}"));
            line.push_str(&format!(" {note}"));
        }
        (words, line)
    }

    fn signal(&self, link: &Listener) -> NewSignal {
        let (chat, seq) = (&self.entry.chat, self.settled.seq);
        let (words, line) = self.words(link.rights);
        // Sibling chats settle concurrently. Keep the order of the events that settled them.
        let at = self
            .items
            .iter()
            .rev()
            .find(|row| i64::from(row.seq) == seq)
            .map_or_else(now, |row| row.at);
        NewSignal {
            bot: link.id.clone(),
            mark: format!("chat:{}:{seq}", chat.id),
            event: self.settled.event.word().into(),
            at,
            chat: Some(chat.id.clone()),
            seq: Some(seq),
            title: render::title(chat),
            words,
            line,
            next_at: Some(at),
            ..NewSignal::default()
        }
    }
}

pub(super) fn project_of<'a>(overview: &'a Overview, id: &str) -> &'a str {
    overview
        .projects
        .iter()
        .find(|project| project.id == id)
        .map_or("no project", |project| project.name.as_str())
}

/// Begins the review of `task`, whose work ended with row `seq`, once: whoever else sees that it is
/// due meanwhile leaves it alone, and one that could not begin is not tried again for the same work.
async fn begin_review(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    task: &Task,
    seq: i64,
) -> Reviewing {
    if bots::review_waits(shared, task) {
        return Reviewing::Waits;
    }
    {
        let mut reviews = lock(&shared.signals.reviews);
        match reviews.get(&task.builder) {
            Some(Review::Starting) => return Reviewing::Underway,
            Some(Review::Failed { seq: at, note }) if *at == seq => {
                return Reviewing::Failed(note.clone());
            }
            _ => {}
        }
        // Another look began and finished it in this moment.
        if lock(&shared.registry).review_due(&task.builder).is_none() {
            return Reviewing::Underway;
        }
        reviews.insert(task.builder.clone(), Review::Starting);
    }
    let started = start_review(shared, backend, task).await;
    let mut reviews = lock(&shared.signals.reviews);
    match started {
        Ok(()) => {
            reviews.remove(&task.builder);
            Reviewing::Began
        }
        Err(error) => {
            let note = format!("The review could not start: {}", error.message);
            reviews.insert(
                task.builder.clone(),
                Review::Failed {
                    seq,
                    note: note.clone(),
                },
            );
            Reviewing::Failed(note)
        }
    }
}

/// Looks at every chat that somebody is told of and that moved since it was last looked at: when
/// the watching begins, for what happened while Ghost was closed, and once a minute after that, for
/// what no change is heard of (a chat that asks a second thing says nothing new of itself).
pub(super) async fn catch_up(
    shared: Arc<Shared>,
    backend: Arc<dyn Backend>,
    scope: String,
    beginning: bool,
) {
    let Ok(boxes) = boxes(&shared, &backend, &scope) else {
        return;
    };
    if try_again(&shared, &boxes, &scope).await.is_err() {
        return;
    }
    let (links, reviews) = {
        let registry = lock(&shared.registry);
        let reviews = if beginning {
            registry.reviews_due()
        } else {
            Vec::new()
        };
        (registry.listeners(now()), reviews)
    };
    let mut moved: Vec<String> = Vec::new();
    let mut unknown: Vec<(String, String)> = Vec::new();
    for link in links.iter().filter(|link| !link.following.is_empty()) {
        let (Ok(known), Ok(unseen)) = (boxes.known(&link.id).await, boxes.unseen(&link.id).await)
        else {
            continue;
        };
        for chat in &link.following {
            if !known.contains_key(chat) {
                unknown.push((link.id.clone(), chat.clone()));
            } else if unseen.contains(chat) {
                moved.push(chat.clone());
            }
        }
    }
    if moved.is_empty() && unknown.is_empty() && reviews.is_empty() {
        return;
    }
    let Ok(overview) = backend.overview().await else {
        return;
    };
    let entry = |chat: &str| overview.chats.iter().find(|entry| entry.chat.id == chat);
    let busy = |entry: &ghost_protocol::workspace::WorkspaceChat| {
        Stage::of(entry.chat.status, entry.chat.needs_attention) == Stage::Busy
    };
    for (bot, chat) in unknown {
        // A link that followed it before there were boxes. While it works, its end is news.
        if entry(&chat).is_some_and(busy) {
            let last = backend.history(&chat, u32::MAX).await.ok();
            if let Some(last) = last.and_then(|page| page.items.last().map(|item| item.seq)) {
                let seq = i64::from(last);
                let seen = seq;
                let _ = boxes
                    .begin(Knows {
                        bot,
                        chat,
                        seq,
                        seen,
                    })
                    .await;
            }
        } else {
            moved.push(chat);
        }
    }
    moved.extend(
        reviews
            .into_iter()
            .filter(|task| {
                entry(&task.builder)
                    .is_some_and(|entry| now().saturating_sub(entry.chat.updated_at) <= REVIEW_MS)
            })
            .map(|task| task.builder),
    );
    moved.sort();
    moved.dedup();
    for chat in moved {
        if entry(&chat).is_some_and(|entry| !busy(entry)) {
            let _ = look(
                &shared,
                &backend,
                &scope,
                &overview,
                &chat,
                Cause::default(),
                Default::default(),
            )
            .await;
        }
    }
}

/// Puts one signal that is not about how a chat stands into its link's box, for whoever can find
/// the same news again when it could not be written down.
pub(super) async fn put(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    signal: NewSignal,
) -> Result<(), BackendError> {
    let boxes = boxes(shared, backend, scope)?;
    arrived(shared, boxes.put(vec![signal], Vec::new()).await?);
    Ok(())
}

/// The same for whoever cannot: it is kept then, and tried again.
pub(super) async fn post(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    signal: NewSignal,
) {
    if put(shared, backend, scope, signal.clone()).await.is_err() {
        lock(&shared.signals.unsaved).push((scope.to_owned(), Unsaved::Signal(signal)));
        shared.signals.wake.notify_one();
    }
}

/// Link `bot` begins to follow `chat`: what comes after the row `seq` is news for it.
pub(super) async fn begin(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    bot: &str,
    chat: &str,
    seq: i64,
) {
    let knows = Knows {
        bot: bot.to_owned(),
        chat: chat.to_owned(),
        seq,
        seen: seq,
    };
    let begun = match boxes(shared, backend, scope) {
        Ok(boxes) => boxes.begin(knows.clone()).await,
        Err(error) => Err(error),
    };
    if begun.is_err() {
        lock(&shared.signals.unsaved).push((scope.to_owned(), Unsaved::Begin(knows)));
    }
}

/// Writes down what could not be. It fails while something still cannot: whoever is about to say
/// what a link knows must not say it over that.
async fn try_again(shared: &Arc<Shared>, boxes: &Boxes, scope: &str) -> Result<(), BackendError> {
    loop {
        let next = lock(&shared.signals.unsaved)
            .iter()
            .find(|(of, _)| of == scope)
            .map(|(_, unsaved)| unsaved.clone());
        let Some(unsaved) = next else {
            return Ok(());
        };
        match unsaved {
            Unsaved::Signal(signal) => {
                let new = boxes.put(vec![signal], Vec::new()).await?;
                arrived(shared, new);
            }
            Unsaved::Begin(knows) => boxes.begin(knows).await?,
        }
        let mut unsaved = lock(&shared.signals.unsaved);
        if let Some(index) = unsaved.iter().position(|(of, _)| of == scope) {
            unsaved.remove(index);
        }
    }
}

/// `new` are in their links' boxes. For a link that is paused it is noted that it missed them.
fn arrived(shared: &Shared, new: Vec<Signal>) {
    if new.is_empty() {
        return;
    }
    {
        let mut registry = lock(&shared.registry);
        for signal in &new {
            if registry.standing(&signal.bot) == Standing::Paused {
                registry.miss(&signal.bot, signal.chat.as_deref().unwrap_or_default());
            }
        }
    }
    for signal in new {
        // Nobody listens: nobody carries it on.
        let _ = shared.signals.news.send(signal);
    }
    shared.signals.wake.notify_one();
}

/// The time a look at the boxes is taken at: the calendar's, which what waits is written with, and
/// the computer's own, which nobody sets.
#[derive(Clone, Copy)]
struct Clock {
    at: i64,
    instant: Instant,
}

impl Clock {
    /// `later` than now.
    fn in_a_while(later: Duration) -> Self {
        Self {
            at: now().saturating_add(i64::try_from(later.as_millis()).unwrap_or(i64::MAX)),
            instant: Instant::now() + later,
        }
    }

    /// The same clock now.
    fn on(self, since: Instant) -> Self {
        let elapsed = since.elapsed();
        Self {
            at: self
                .at
                .saturating_add(i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)),
            instant: self.instant + elapsed,
        }
    }
}

/// Takes what waits in the open workspace's boxes to where each link's bot is woken, until the
/// service closes: at once when something came, and at the time something is to be tried again.
pub(super) async fn postman(shared: Arc<Shared>) {
    while !shared.closing.load(Ordering::Relaxed) {
        let (letters, wait) = round(&shared, Clock::in_a_while(Duration::ZERO)).await;
        for letter in letters {
            tokio::spawn(letter);
        }
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = shared.signals.wake.notified() => {}
        }
    }
}

/// One look at every box of the open workspace: the letters to send now, each on its own so that a
/// slow address holds up nobody else's, and how long until the next look.
async fn round(shared: &Arc<Shared>, clock: Clock) -> (Vec<BoxFuture<'static, ()>>, Duration) {
    let (scope, enabled, links) = {
        let registry = lock(&shared.registry);
        (
            registry.scope().to_owned(),
            registry.enabled(),
            registry.listeners(clock.at),
        )
    };
    if scope.is_empty() || links.is_empty() {
        return (Vec::new(), LOOK);
    }
    let backend = shared.config.backend.clone().bound(&scope);
    let Ok(boxes) = boxes(shared, &backend, &scope) else {
        return (Vec::new(), SOON);
    };
    let (mut letters, mut wait) = (Vec::new(), LOOK);
    if try_again(shared, &boxes, &scope).await.is_err() {
        wait = SOON;
    }
    let mut counted = false;
    for link in links {
        let of = Round {
            shared,
            backend: &backend,
            boxes: &boxes,
            scope: &scope,
            clock,
        };
        match of.letter(&link, enabled, &mut counted).await {
            Ok(Next::Letter(letter)) => letters.push(letter),
            Ok(Next::In(next)) => wait = wait.min(next),
            Err(_) => wait = wait.min(SOON),
        }
    }
    if counted {
        (shared.config.changed)();
    }
    (letters, wait.max(Duration::from_millis(50)))
}

enum Next {
    Letter(BoxFuture<'static, ()>),
    /// Nothing now; look again then.
    In(Duration),
}

/// One look at the boxes of a workspace.
struct Round<'a> {
    shared: &'a Arc<Shared>,
    backend: &'a Arc<dyn Backend>,
    boxes: &'a Boxes,
    scope: &'a str,
    clock: Clock,
}

impl Round<'_> {
    /// What waits for link `id` and its bot does not have, oldest first.
    async fn waiting(&self, id: &str) -> Result<Vec<Signal>, BackendError> {
        let done: Vec<(i64, &'static str)> = lock(&self.shared.signals.mail)
            .get(id)
            .map(|mail| mail.done.iter().map(|(id, how)| (*id, *how)).collect())
            .unwrap_or_default();
        for (signal, how) in &done {
            self.boxes.take(id, [*signal], self.clock.at, how).await?;
            if let Some(mail) = lock(&self.shared.signals.mail).get_mut(id) {
                mail.done.remove(signal);
            }
        }
        let mut waiting = self.boxes.waiting(id).await?;
        let old = signals::too_many(&waiting);
        if let Some(one) = signals::fold(&old) {
            let ids = old.iter().map(|signal| signal.id).collect();
            self.boxes.fold(ids, one).await?;
            waiting = self.boxes.waiting(id).await?;
        }
        Ok(waiting)
    }

    /// Store the fact of the brief only. Rebuild its words with the current project
    /// permissions at delivery so a removed project cannot leak through retries.
    async fn daily(&self, link: &Listener) -> Result<(), BackendError> {
        let Some(day) = self.shared.config.backend.local_day() else {
            return Ok(());
        };
        if !crate::brief::scheduled(day, link.brief_hour)
            || link.paused
            || link.expired
            || link.following.is_empty()
            || lock(&self.shared.signals.mail)
                .get(&link.id)
                .is_some_and(|mail| mail.brief_date == Some(day.date))
        {
            return Ok(());
        }
        let at = self.clock.at;
        let fence = bots::fence(self.shared, self.backend, self.scope, &link.id, false);
        if let Some(daily) = crate::brief::build(fence.as_ref(), link, at).await? {
            let signal = NewSignal {
                bot: link.id.clone(),
                event: CallbackEvent::Brief.word().into(),
                mark: format!("brief:{}", day.date),
                at,
                next_at: Some(at),
                title: "Daily brief".into(),
                line: "The daily brief is ready. Call inbox with brief set to true.".into(),
                words: "Call inbox with brief set to true to read the daily brief.".into(),
                ..NewSignal::default()
            };
            let added = self.boxes.put(vec![signal], Vec::new()).await?;
            if !added.is_empty() {
                notify::brief(self.shared, self.scope, day.date, &daily.notification);
            }
            arrived(self.shared, added);
        }
        lock(&self.shared.signals.mail)
            .entry(link.id.clone())
            .or_default()
            .brief_date = Some(day.date);
        Ok(())
    }
    async fn letter(
        &self,
        link: &Listener,
        enabled: bool,
        counted: &mut bool,
    ) -> Result<Next, BackendError> {
        self.daily(link).await?;
        let mut waiting = self.waiting(&link.id).await?;
        // What it missed while it was paused becomes one line first (`go_on`).
        let misses = lock(&self.shared.registry).has_missed(&link.id);
        let fresh = {
            let mut mail = lock(&self.shared.signals.mail);
            let mail = mail.entry(link.id.clone()).or_default();
            let count = u32::try_from(waiting.len()).unwrap_or(u32::MAX);
            *counted |= mail.waiting != count;
            mail.waiting = count;
            let local = link
                .way
                .as_ref()
                .is_some_and(|way| crate::callback::on_this_computer(&way.callback.url));
            if !(enabled || local) || !link.reached() || misses || !mail.flying.is_empty() {
                return Ok(Next::In(LOOK));
            }
            if let Some(left) = mail
                .until
                .and_then(|until| until.checked_duration_since(self.clock.instant))
                .filter(|left| !left.is_zero())
            {
                return Ok(Next::In(left));
            }
            mail.fresh
        };
        let Some(way) = link.way.clone() else {
            return Ok(Next::In(LOOK));
        };
        let at = self.clock.at;
        if fresh {
            let again: Vec<SignalChange> = waiting
                .iter_mut()
                .filter(|signal| at.saturating_sub(signal.at) <= NEW_WAY_MS)
                .map(|signal| {
                    signal.tries = 0;
                    signal.next_at = Some(at);
                    SignalChange::Tried {
                        id: signal.id,
                        tries: 0,
                        next_at: Some(at),
                    }
                })
                .collect();
            self.boxes.change(&link.id, again).await?;
            if let Some(mail) = lock(&self.shared.signals.mail).get_mut(&link.id) {
                mail.fresh = false;
            }
        }
        // What a call of its own is about to say is not sent beside it.
        waiting.retain(|signal| !attended(self.shared, &link.id, signal, None));
        // What it is sent for, and how often each was sent already. The rest goes along, and that is
        // not a try of its own.
        let mut tried: Vec<(i64, u32)> = waiting
            .iter()
            .filter(|signal| signals::due(signal.next_at, at))
            .map(|signal| (signal.id, signal.tries))
            .collect();
        if tried.is_empty() {
            let next = waiting.iter().filter_map(|signal| signal.next_at).min();
            return Ok(Next::In(next.map_or(LOOK, |next| {
                let left = u64::try_from(next.saturating_sub(at)).unwrap_or(0);
                Duration::from_millis(left).min(LOOK)
            })));
        }
        let fence = bots::fence(self.shared, self.backend, self.scope, &link.id, false);
        let items = pick(
            self.shared,
            self.scope,
            self.boxes,
            &fence,
            link,
            waiting,
            at,
        )
        .await?;
        let ids: Vec<i64> = items.iter().flat_map(|item| &item.ids).copied().collect();
        tried.retain(|(id, _)| ids.contains(id));
        if tried.is_empty() {
            return Ok(Next::In(LOOK));
        }
        {
            // Paused, changed or removed while its chats were read: the next look sees how it is.
            let registry = lock(&self.shared.registry);
            if registry.scope() != self.scope
                || !(registry.enabled() || crate::callback::on_this_computer(&way.callback.url))
                || registry.listener(&link.id, at).is_none_or(|now| {
                    !now.reached()
                        || now.way.as_ref() != Some(&way)
                        || now.ask_assistant != link.ask_assistant
                        || now.brief_hour != link.brief_hour
                })
            {
                return Ok(Next::In(SOON));
            }
            lock(&self.shared.signals.mail)
                .entry(link.id.clone())
                .or_default()
                .flying
                .clone_from(&ids);
        }
        let letter = Letter {
            shared: self.shared.clone(),
            boxes: self.boxes.clone(),
            bot: link.id.clone(),
            clock: self.clock,
            tried,
            delivery: delivery(self.shared, link, way, &items, at),
            ids,
        };
        Ok(Next::Letter(Box::pin(letter.send())))
    }
}

/// What is still worth telling a link of what waits for it, as it stands now; the rest is over.
async fn pick(
    shared: &Shared,
    scope: &str,
    boxes: &Boxes,
    fence: &Arc<Fence>,
    link: &Listener,
    mut waiting: Vec<Signal>,
    at: i64,
) -> Result<Vec<Item>, BackendError> {
    let stands = stands(fence, link, &mut waiting).await?;
    let mut picked = signals::pick(
        waiting,
        |chat| stands.get(chat).copied(),
        |q| shared.questions.open(scope, link, q),
    );
    if let Some(index) = picked
        .tell
        .iter()
        .position(|item| signals::kind(&item.signal) == Some(CallbackEvent::Brief))
    {
        let brief = if link.brief_hour.is_some() {
            crate::brief::build(fence.as_ref(), link, at).await?
        } else {
            None
        };
        if let Some(daily) = brief {
            let words = daily.text;
            let item = &mut picked.tell[index];
            item.signal.words.clone_from(&words);
            item.signal.line = words;
        } else {
            picked.over.extend(picked.tell.remove(index).ids);
        }
    }
    boxes.take(&link.id, picked.over, at, "over").await?;
    Ok(picked.tell)
}

/// How the chats stand that `waiting` is about; one that is missing the link does not see. What a
/// chat asks is said as it asks now.
async fn stands(
    fence: &Arc<Fence>,
    link: &Listener,
    waiting: &mut [Signal],
) -> Result<HashMap<String, Stand>, BackendError> {
    let mut stands = HashMap::new();
    let chats: HashSet<String> = waiting
        .iter()
        .filter_map(|signal| signal.chat.clone())
        .collect();
    if chats.is_empty() {
        return Ok(stands);
    }
    let app: Arc<dyn Backend> = fence.clone();
    let overview = app.overview().await?;
    let mut entries = overview.chats.clone();
    if chats
        .iter()
        .any(|chat| !entries.iter().any(|entry| entry.chat.id == *chat))
    {
        match app.archived().await {
            Ok(archived) => entries.extend(archived),
            // It has no archived chats to list.
            Err(error) if error.code == "unavailable" => {}
            Err(error) => return Err(error),
        }
    }
    for entry in entries
        .iter()
        .filter(|entry| chats.contains(&entry.chat.id))
    {
        let chat = &entry.chat;
        let asked = CallbackEvent::Asking.word();
        let of_it =
            |signal: &Signal| signal.chat.as_ref() == Some(&chat.id) && signal.event == asked;
        let mut asks = false;
        if chat.needs_attention && waiting.iter().any(of_it) {
            let items = read(&app, chat).await?;
            let settled = signals::settled(chat.status, true, &items);
            if let Some(settled) = settled.filter(|settled| settled.event == CallbackEvent::Asking)
            {
                asks = true;
                let (words, line) = Says {
                    overview: &overview,
                    entry,
                    items: &items,
                    settled,
                    reviewed: None,
                    note: None,
                }
                .words(link.rights);
                for signal in waiting.iter_mut().filter(|signal| of_it(signal)) {
                    signal.words.clone_from(&words);
                    signal.line.clone_from(&line);
                }
            }
        }
        stands.insert(
            chat.id.clone(),
            Stand {
                asks,
                works: Stage::of(chat.status, false) == Stage::Busy,
            },
        );
    }
    Ok(stands)
}

fn delivery(shared: &Shared, link: &Listener, way: Way, items: &[Item], at: i64) -> Delivery {
    let address = |chat: &str| super::chat_address(shared, chat);
    let letter = signals::letter(items, address);
    let ids: Vec<String> = items
        .iter()
        .flat_map(|item| &item.ids)
        .map(ToString::to_string)
        .collect();
    // The same news has the same number, however often it is sent.
    let id = crypto::hash(&format!("{} {}", link.id, ids.join(",")))
        .chars()
        .take(16)
        .collect();
    Delivery {
        bot_id: link.id.clone(),
        bot_name: link.name.clone(),
        callback: way.callback,
        given: way.given,
        event: letter.event,
        id,
        url: Some(letter.chat.as_str())
            .filter(|chat| !chat.is_empty())
            .and_then(address),
        chat_id: letter.chat,
        title: letter.title,
        text: letter.text,
        parts: if items.len() > 1 {
            items
                .iter()
                .map(|item| Part {
                    event: signals::kind(&item.signal).map_or("other", CallbackEvent::word),
                    chat: item.signal.chat.clone().unwrap_or_default(),
                    title: item.signal.title.clone(),
                    at: item.signal.at,
                })
                .collect()
        } else {
            Vec::new()
        },
        at,
    }
}

/// A letter on its way.
struct Letter {
    shared: Arc<Shared>,
    boxes: Boxes,
    bot: String,
    clock: Clock,
    ids: Vec<i64>,
    tried: Vec<(i64, u32)>,
    delivery: Delivery,
}

impl Letter {
    async fn send(self) {
        let since = Instant::now();
        let sending = (self.shared.config.deliver)(self.delivery);
        let sent = tokio::time::timeout(DELIVERY, sending)
            .await
            .unwrap_or_else(|_| Sent::failed("It did not answer in time."));
        let clock = self.clock.on(since);
        let shared = &self.shared;
        let changes: Vec<SignalChange> = {
            let mut mail = lock(&shared.signals.mail);
            let mail = mail.entry(self.bot.clone()).or_default();
            if sent.ok {
                mail.failures = 0;
                mail.until = None;
                mail.done.extend(self.ids.iter().map(|id| (*id, "told")));
                self.ids
                    .iter()
                    .map(|id| SignalChange::Taken {
                        id: *id,
                        at: clock.at,
                        how: "told",
                    })
                    .collect()
            } else {
                mail.failures = mail.failures.saturating_add(1);
                let wait = u64::try_from(signals::patience(mail.failures)).unwrap_or_default();
                mail.until = Some(clock.instant + Duration::from_millis(wait));
                self.tried
                    .iter()
                    .map(|(id, tries)| {
                        let tries = tries.saturating_add(1);
                        SignalChange::Tried {
                            id: *id,
                            tries,
                            next_at: signals::again(tries, sent.refused)
                                .map(|wait| clock.at.saturating_add(wait)),
                        }
                    })
                    .collect()
            }
        };
        let written = self.boxes.change(&self.bot, changes).await.is_ok();
        {
            let mut mail = lock(&shared.signals.mail);
            let mail = mail.entry(self.bot.clone()).or_default();
            // Written with the next look, when it could not be now; never sent again meanwhile.
            if written {
                mail.done.retain(|id, _| !self.ids.contains(id));
            }
            mail.flying.clear();
        }
        super::note_told(shared, &self.bot, sent.ok, sent.detail);
        shared.signals.wake.notify_one();
    }
}

/// Whether a call of link `bot` that runs is about to say what `signal` does. `but`: a call that is
/// not asked.
fn attended(shared: &Shared, bot: &str, signal: &Signal, but: Option<u64>) -> bool {
    // What becomes of a request to the person, a question and a brief no reading of a chat shows.
    let of_chat = signal.seq.is_some()
        || matches!(
            signals::kind(signal),
            Some(CallbackEvent::PullRequest | CallbackEvent::Checks)
        );
    let calls = lock(&shared.signals.calls);
    let mut touched = Vec::new();
    let attended = calls
        .iter()
        .filter(|(ticket, call)| call.bot == bot && Some(**ticket) != but)
        .any(|(_, call)| {
            call.all
                || signal
                    .chat
                    .as_ref()
                    .filter(|_| of_chat)
                    .is_some_and(|chat| {
                        call.chats.contains(chat)
                            || call.link.upgrade().is_some_and(|link| {
                                let its = link.touched().contains(chat);
                                // Let go outside: a link that is over looks at the registry.
                                touched.push(link);
                                its
                            })
                    })
        });
    drop(calls);
    drop(touched);
    attended
}

/// A call of a link's, from its first step until its answer was handed over. What it is about to
/// say is not sent to its bot beside it.
pub(super) struct Attending {
    shared: Arc<Shared>,
    backend: Arc<dyn Backend>,
    scope: String,
    bot: String,
    pub(super) ticket: u64,
    /// What the answer shows, once there is one.
    shows: HashMap<String, (i64, i64)>,
    facts: Vec<String>,
    heard: Vec<i64>,
    /// A chat the link follows since this call.
    pub(super) begun: Option<String>,
}

impl Attending {
    pub(super) fn begin(
        shared: &Arc<Shared>,
        backend: &Arc<dyn Backend>,
        scope: &str,
        call: &crate::wire::BotCall,
        link: &Arc<Fence>,
    ) -> Self {
        let ticket = shared.signals.tickets.fetch_add(1, Ordering::Relaxed);
        let chat = ["chat", "chat_id"]
            .into_iter()
            .find_map(|name| call.args.get(name)?.as_str());
        lock(&shared.signals.calls).insert(
            ticket,
            Call {
                bot: call.bot.clone(),
                chats: chat.map(str::to_owned).into_iter().collect(),
                all: call.tool == "inbox",
                link: Arc::downgrade(link),
            },
        );
        Self {
            shared: shared.clone(),
            backend: backend.clone(),
            scope: scope.to_owned(),
            bot: call.bot.clone(),
            ticket,
            shows: HashMap::new(),
            facts: Vec::new(),
            heard: Vec::new(),
            begun: None,
        }
    }

    /// The call has its answer, which says the signals `heard`.
    pub(super) fn answered(&mut self, link: &Fence, heard: Vec<i64>) {
        self.shows = link.shows();
        self.facts = link.facts_shown();
        self.heard = heard;
        if let Some(call) = lock(&self.shared.signals.calls).get_mut(&self.ticket) {
            call.chats.extend(link.touched());
            call.chats.extend(self.shows.keys().cloned());
        }
    }

    /// The answer is with whoever carries it to the bot, or was not taken any more. What it said
    /// the bot knows.
    pub(super) async fn handed_over(self, taken: bool) {
        if taken {
            // What cannot be written is told once more, which is better than never.
            let _ = self.know().await;
        }
        if let Some(chat) = &self.begun {
            // Its first turn may be over already, with nobody there who was told.
            settle(
                &self.shared,
                &self.backend,
                &self.scope,
                chat,
                Cause::default(),
            );
        }
    }

    async fn know(&self) -> Result<(), BackendError> {
        let follows: HashMap<&String, &(i64, i64)> = {
            let registry = lock(&self.shared.registry);
            self.shows
                .iter()
                .filter(|(chat, _)| registry.follows(&self.bot, chat))
                .collect()
        };
        if follows.is_empty() && self.heard.is_empty() && self.facts.is_empty() {
            return Ok(());
        }
        let boxes = boxes(&self.shared, &self.backend, &self.scope)?;
        let knows: Vec<Knows> = follows
            .iter()
            .map(|(chat, (seq, seen))| Knows {
                bot: self.bot.clone(),
                chat: (*chat).clone(),
                seq: *seq,
                seen: *seen,
            })
            .collect();
        if !knows.is_empty() {
            boxes.put(Vec::new(), knows).await?;
        }
        let read = |signal: &Signal| {
            let Some(chat) = &signal.chat else {
                return false;
            };
            match (signals::kind(signal), signal.seq) {
                (Some(CallbackEvent::PullRequest | CallbackEvent::Checks), None) => {
                    self.facts.contains(chat)
                }
                (_, Some(seq)) => self.shows.get(chat).is_some_and(|(shown, _)| *shown >= seq),
                _ => false,
            }
        };
        let ids: Vec<i64> = boxes
            .waiting(&self.bot)
            .await?
            .iter()
            .filter(|signal| self.heard.contains(&signal.id) || read(signal))
            .map(|signal| signal.id)
            .collect();
        boxes.take(&self.bot, ids, now(), "looked").await
    }
}

impl Drop for Attending {
    fn drop(&mut self) {
        let call = lock(&self.shared.signals.calls).remove(&self.ticket);
        drop(call);
        self.shared.signals.wake.notify_one();
    }
}

/// What link `bot` has not heard of yet, for its `inbox`: what is on its way to it, and what
/// another call of it is about to say, is left out. `link` is the call's own way to the app.
pub(super) async fn missed(
    shared: &Arc<Shared>,
    scope: &str,
    bot: &str,
    link: &Arc<Fence>,
    ticket: u64,
) -> Vec<Item> {
    let backend = shared.config.backend.clone().bound(scope);
    let Some(listener) = lock(&shared.registry).listener(bot, now()) else {
        return Vec::new();
    };
    let Ok(boxes) = boxes(shared, &backend, scope) else {
        return Vec::new();
    };
    let round = Round {
        shared,
        backend: &backend,
        boxes: &boxes,
        scope,
        clock: Clock::in_a_while(Duration::ZERO),
    };
    let Ok(mut waiting) = round.waiting(bot).await else {
        return Vec::new();
    };
    let flying = lock(&shared.signals.mail)
        .get(bot)
        .map(|mail| mail.flying.clone())
        .unwrap_or_default();
    waiting.retain(|signal| {
        !flying.contains(&signal.id) && !attended(shared, bot, signal, Some(ticket))
    });
    pick(shared, scope, &boxes, link, &listener, waiting, now())
        .await
        .unwrap_or_default()
}

/// Whether link `bot` is told by itself when something happens.
pub(super) fn woken(shared: &Shared, bot: &str) -> bool {
    shared.events.active(bot)
        || lock(&shared.registry)
            .listener(bot, now())
            .is_some_and(|link| link.reached())
}

/// Links that go on after a pause hear in one line what they missed: how each chat stands now, and
/// the reviews that waited for them begin.
pub(super) async fn go_on(shared: &Arc<Shared>, backend: &Arc<dyn Backend>, scope: &str) {
    let missed = lock(&shared.registry).missed();
    if missed.is_empty() {
        return;
    }
    let (Ok(overview), Ok(boxes)) = (backend.overview().await, boxes(shared, backend, scope))
    else {
        // Not told, so still missed.
        return;
    };
    for (bot, chats) in missed {
        let cause = Cause {
            review: true,
            ..Cause::default()
        };
        for chat in &chats {
            let _ = look(
                shared,
                backend,
                scope,
                &overview,
                chat,
                cause,
                Default::default(),
            )
            .await;
        }
        if in_one_line(shared, backend, &boxes, scope, &bot)
            .await
            .is_ok()
        {
            lock(&shared.registry).told_missed(&bot, &chats);
        }
    }
    shared.signals.wake.notify_one();
}

async fn in_one_line(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    boxes: &Boxes,
    scope: &str,
    bot: &str,
) -> Result<(), BackendError> {
    let clock = Clock::in_a_while(Duration::ZERO);
    let Some(link) = lock(&shared.registry).listener(bot, clock.at) else {
        return Ok(());
    };
    let round = Round {
        shared,
        backend,
        boxes,
        scope,
        clock,
    };
    let waiting = round.waiting(bot).await?;
    let fence = bots::fence(shared, backend, scope, bot, false);
    let items = pick(shared, scope, boxes, &fence, &link, waiting, clock.at).await?;
    if let Some((ids, one)) = signals::gone_on(&items, clock.at) {
        boxes.fold(ids, one).await?;
    }
    Ok(())
}

/// Lets go of what the boxes hold for links that are gone, and of what was taken long ago.
pub(super) async fn tidy(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    known: Vec<String>,
    at: i64,
) {
    lock(&shared.signals.mail).retain(|bot, _| known.contains(bot));
    if let Ok(boxes) = boxes(shared, backend, scope) {
        let _ = boxes.tidy(known, at).await;
    }
}

/// How much waits for each link to hear of it.
pub(super) fn counts(shared: &Shared) -> HashMap<String, u32> {
    lock(&shared.signals.mail)
        .iter()
        .map(|(bot, mail)| (bot.clone(), mail.waiting))
        .collect()
}

/// Link `bot` has another address, or none: what waits is sent there from the start.
pub(super) fn new_way(shared: &Shared, bot: &str) {
    {
        let mut mail = lock(&shared.signals.mail);
        let mail = mail.entry(bot.to_owned()).or_default();
        mail.failures = 0;
        mail.until = None;
        mail.fresh = true;
    }
    shared.signals.wake.notify_one();
}

impl Service {
    /// One look at the boxes, as if `later` from now, with every letter it sends delivered or
    /// failed when this returns; for tests of what is sent again.
    #[doc(hidden)]
    pub async fn post_later(&self, later: Duration) {
        let (letters, _) = round(&self.shared, Clock::in_a_while(later)).await;
        futures::future::join_all(letters).await;
    }

    /// One look at chats that moved without a word, as the service takes every minute; for tests.
    #[doc(hidden)]
    pub async fn catch_up(&self) {
        let scope = lock(&self.shared.registry).scope().to_owned();
        let backend = self.shared.config.backend.clone().bound(&scope);
        catch_up(self.shared.clone(), backend, scope, false).await;
    }

    /// What link `id` was to hear after the signal number `after`, oldest first and at most `most`:
    /// for whoever takes it to the bot by a way of its own, beside the call-back. What was over
    /// before anybody could hear it, or became part of another, is not in it.
    pub async fn signals_since(
        &self,
        id: &str,
        after: i64,
        most: usize,
    ) -> Result<Vec<Signal>, BackendError> {
        let (boxes, _) = self.boxes_of(id)?;
        let mut since = boxes.since(id, after, most).await?;
        since.retain(|signal| {
            signal
                .taken
                .as_ref()
                .is_none_or(|taken| !matches!(taken.how.as_str(), "over" | "folded"))
        });
        Ok(since)
    }

    /// Hears of every signal as it goes into a box of the open workspace. One that falls behind
    /// reads what it missed with [`Service::signals_since`].
    pub fn on_signal(&self) -> broadcast::Receiver<Signal> {
        self.shared.signals.news.subscribe()
    }

    /// Link `id`'s bot has the signals `ids`.
    pub async fn signals_taken(&self, id: &str, ids: Vec<i64>) -> Result<(), BackendError> {
        let (boxes, _) = self.boxes_of(id)?;
        boxes.take(id, ids, now(), "told").await?;
        self.shared.signals.wake.notify_one();
        Ok(())
    }

    fn boxes_of(&self, id: &str) -> Result<(Boxes, String), BackendError> {
        let (scope, known) = {
            let registry = lock(&self.shared.registry);
            (
                registry.scope().to_owned(),
                registry.listener(id, now()).is_some(),
            )
        };
        if !known {
            return Err(BackendError::new("not_found", "There is no such bot here."));
        }
        let backend = self.shared.config.backend.clone().bound(&scope);
        Ok((boxes(&self.shared, &backend, &scope)?, scope))
    }
}

/// A poll reads the requesting link's box after the supplied cursor. The cursor is never
/// authority: use the current permission filter again on every page, including retries.
pub(super) async fn poll(
    shared: &Arc<Shared>,
    scope: &str,
    bot: &str,
    fence: &Arc<Fence>,
    page: crate::bot::Poll,
) -> Result<crate::bot::Answer, BackendError> {
    use serde_json::json;
    use time::{OffsetDateTime, format_description::well_known::Rfc3339};
    let backend = shared.config.backend.clone().bound(scope);
    let listener = lock(&shared.registry)
        .listener(bot, now())
        .filter(|listener| !listener.paused && !listener.expired)
        .ok_or_else(|| BackendError::new("unavailable", "This link is no longer active."))?;
    let store = boxes(shared, &backend, scope)?;
    // A new subscriber starts at the current position without taking any older messages.
    let Some(cursor) = page.cursor else {
        let id = store.cursor(bot).await?;
        return Ok(crate::bot::Answer::ok(
            json!({"events":[],"cursor":id.to_string(),"hasMore":false}).to_string(),
        ));
    };
    let after = cursor
        .parse::<i64>()
        .ok()
        .filter(|id| *id >= 0)
        .ok_or_else(|| BackendError::new("invalid", "Use the cursor from the last poll."))?;
    let most = page.max_events.unwrap_or(20).clamp(1, 20) as usize;
    let mut pending = store.since(bot, after, most + 1).await?;
    let more = pending.len() > most;
    pending.truncate(most);
    let cursor = pending.last().map_or(after, |signal| signal.id).to_string();
    let at = now();
    pending.retain(|signal| {
        signal
            .taken
            .as_ref()
            .is_none_or(|taken| !matches!(taken.how.as_str(), "over" | "folded"))
            && page
                .max_age_ms
                .is_none_or(|age| at.saturating_sub(signal.at) <= age.max(0))
    });
    let current = stands(fence, &listener, &mut pending).await?;
    let mut heard = Vec::new();
    let mut events = Vec::new();
    for signal in pending {
        if signals::kind(&signal) == Some(CallbackEvent::Question)
            && !shared.questions.open(scope, &listener, &signal)
        {
            continue;
        }
        let chat = signal.chat.as_deref();
        if let Some(chat) = chat {
            let Some(state) = current.get(chat) else {
                continue;
            };
            if !state.asks && signals::kind(&signal) == Some(CallbackEvent::Asking) {
                continue;
            }
        }
        let Ok(when) = OffsetDateTime::from_unix_timestamp_nanos(i128::from(signal.at) * 1_000_000)
        else {
            continue;
        };
        let Ok(timestamp) = when.format(&Rfc3339) else {
            continue;
        };
        heard.push(signal.id);
        let id = signal.id.to_string();
        events.push(json!({
            "eventId":id,"name":"activity","timestamp":timestamp,
            "data":{"kind":signal.event,"chat":chat,"summary":signal.line,
                "url":chat.and_then(|id|super::chat_address(shared,id))}
        }));
    }
    let mut answer =
        crate::bot::Answer::ok(json!({"events":events,"cursor":cursor,"hasMore":more}).to_string());
    answer.heard = heard.into_boxed_slice();
    Ok(answer)
}
