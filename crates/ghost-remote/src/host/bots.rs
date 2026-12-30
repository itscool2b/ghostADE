//! The bot links of a running service: how each stands at every step of a call, its day, its
//! pause, its log, and what of its waits for the person.
//!
//! A change its owner makes in Settings reaches three things. The next step of whatever the link
//! is doing asks the registry anew ([`Linked`]). A call that only waits is let go at once
//! ([`run`]). And what the change leaves to do in chats is done beside it ([`upkeep`]): chats that
//! are the link's doing are held to what it may still do, requests it may not make any more are
//! taken back, and a link that goes on is told what it missed ([`signals::go_on`]).

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use ghost_protocol::{remote::RemoteBotLog, signals::NewSignal};
use tokio::sync::{Notify, watch};

use super::{Service, Shared, command, lock, now, signals};
use crate::{
    backend::{Asked, Backend, BackendError, BoxFuture, LocalDay},
    books::{Act as Noted, Books},
    bot::{
        self, Answer, Most, Needs,
        fence::{Fence, Gate, Stands},
        log,
        once::Numbers,
        preview::{Act, Preview},
        rules,
        within::Caller,
    },
    callback::CallbackEvent,
    registry::{Bot, BotRights, By, Registry, RegistryError, Standing, Task},
    render,
};

/// What a paused link's bot is told, whatever it calls.
const PAUSED: &str = "This bot was paused by the person, so nothing was done. They let it go on in Ghost: Settings, Remote access.";
/// What the bot of a link that is gone is told: the same as one with a wrong token.
pub(super) const REMOVED: &str =
    "This bot link was removed. Its owner can create a new one in Ghost.";
/// How often what is left to do for links is looked at again.
const UPKEEP: Duration = Duration::from_secs(60);
/// How often the books are gone through for what is older than they keep.
const TIDY_MS: i64 = 6 * 60 * 60 * 1000;
/// How long a turn that is being stopped has to end before somebody stops waiting for it.
const STOPPING: Duration = Duration::from_secs(10);
/// How many requests of one link may wait for the person at once.
const MAX_WAITING: usize = 5;
/// How long what came of a request is listed in the link's `inbox`, and how many of them.
const OUTCOME_KEPT_MS: i64 = 24 * 60 * 60 * 1000;
const OUTCOMES: usize = 20;

/// What the service holds for its links while it runs.
pub(super) struct State {
    /// Moves whenever a link's owner changed something: calls that only wait look up.
    moved: watch::Sender<u64>,
    /// Something is left to do for a link: [`upkeep`] looks now, not at its next minute.
    wake: Notify,
    /// The numbers calls carried ([`bot::once`]).
    pub(super) numbers: Arc<Numbers>,
    /// What waits for the person, each under a number of its own.
    waiting: Mutex<Vec<Waiting>>,
    tickets: AtomicU64,
    /// What came of what waited, by link, newest last.
    outcomes: Mutex<HashMap<String, Vec<Outcome>>>,
    /// When the books were last gone through.
    tidied: Mutex<Option<i64>>,
}

impl State {
    /// Moves whenever what a link may do may have changed.
    pub(super) fn follow(&self) -> watch::Receiver<u64> {
        self.moved.subscribe()
    }
}

impl Default for State {
    fn default() -> Self {
        Self {
            moved: watch::Sender::new(0),
            wake: Notify::new(),
            numbers: Arc::default(),
            waiting: Mutex::default(),
            tickets: AtomicU64::new(0),
            outcomes: Mutex::default(),
            tidied: Mutex::default(),
        }
    }
}

/// A request of a link's that the person has not answered.
struct Waiting {
    ticket: u64,
    bot: String,
    chat: String,
    /// None until it shows.
    request: Option<String>,
    needs: Needs,
    preview: Preview,
    /// Ghost took it back itself: what comes back is not the person's no.
    withdrawn: bool,
}

/// What came of something a link asked its person for.
struct Outcome {
    at: i64,
    chat: String,
    line: String,
}

/// The computer's day, or the day in universal time where the app cannot say.
fn today(shared: &Shared) -> LocalDay {
    shared
        .config
        .backend
        .local_day()
        .unwrap_or_else(|| universal(now()))
}

/// The day of `at` in universal time (Howard Hinnant's `civil_from_days`).
fn universal(at: i64) -> LocalDay {
    let minutes = at.max(0) / 60_000;
    let days = minutes / 1440 + 719_468;
    let era = days / 146_097;
    let of_era = days % 146_097;
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let shifted = (5 * of_year + 2) / 153;
    let day = of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 {
        shifted + 3
    } else {
        shifted - 9
    };
    let year = year + era * 400 + i64::from(month <= 2);
    LocalDay {
        date: u32::try_from(year * 10_000 + month * 100 + day).unwrap_or(u32::MAX),
        minute: u16::try_from(minutes % 1440).unwrap_or_default(),
    }
}

/// What a link is told whose day is used up: how many it has, and when there are more.
fn spent(limit: u32, minute: u16) -> String {
    let left = 1440_u32.saturating_sub(u32::from(minute)).max(1);
    let when = match left {
        1 => "a minute".to_owned(),
        2..=89 => format!("{left} minutes"),
        _ => format!("{} hours", (left + 30) / 60),
    };
    let had = match limit {
        0 => "This link may not start anything today.".to_owned(),
        1 => "This link may start one chat or turn a day, and today's is used up.".to_owned(),
        limit => {
            format!("This link may start {limit} chats and turns a day, and today's are used up.")
        }
    };
    format!(
        "{had} It opens again at midnight on the computer's clock, in about {when}. Its owner can change the number, on its page in Ghost: Settings, Remote access."
    )
}

/// How a call came by its link. By default it is Ghost's own, which does for the link what its
/// owner set up.
#[derive(Clone)]
pub(super) struct Came {
    /// Who makes the call: it may narrow what the link may do ([`command::reach`]).
    pub from: Caller,
    /// The hash of the token a connection that stays open came with. It ends with that token.
    pub token: Option<String>,
}

impl Default for Came {
    fn default() -> Self {
        Self {
            from: Caller::Person,
            token: None,
        }
    }
}

/// One link as a fence asks after it, for one workspace.
struct Linked {
    shared: Arc<Shared>,
    bot: String,
    scope: String,
    came: Came,
    /// It is the `ghost` command's own link, which is told of in its own words.
    command: bool,
    /// Whether the link's day decides. Work Ghost starts for it (a review) is counted only.
    limited: bool,
    /// The day of each start counted and not given back, newest last: one given back after
    /// midnight is still yesterday's.
    counted: Mutex<Vec<u32>>,
}

impl Linked {
    fn books(&self) -> Option<Arc<dyn Books>> {
        self.shared
            .config
            .backend
            .clone()
            .bound(&self.scope)
            .books()
    }

    fn stands_in(&self, registry: &Registry) -> Result<Stands, BackendError> {
        if registry.scope() != self.scope {
            return Err(BackendError::new(
                "unavailable",
                "Another workspace is open on this computer.",
            ));
        }
        if let Caller::Extension(extension) = &self.came.from
            && !self
                .shared
                .config
                .backend
                .clone()
                .bound(&self.scope)
                .extension_live(extension)
        {
            return Err(BackendError::new("removed", REMOVED));
        }
        let stale = self.came.token.as_ref().is_some_and(|hash| {
            // A connection that stays open is not left behind by a Ghost that closes.
            self.shared.closing.load(Ordering::Relaxed) || !registry.holds(&self.bot, hash, now())
        });
        let standing = match registry.standing(&self.bot) {
            _ if stale => Standing::Gone,
            standing => standing,
        };
        match standing {
            Standing::Gone => Err(BackendError::new("removed", removed(self.command))),
            Standing::Paused => Err(BackendError::new("paused", paused(self.command))),
            Standing::Open { rights, projects } => {
                let reach = command::reach(registry, &self.bot, &self.came.from, rights)?;
                Ok(Stands {
                    rights: reach.rights,
                    projects,
                    within: reach.within,
                })
            }
        }
    }
}

fn removed(command: bool) -> &'static str {
    if command { command::OFF } else { REMOVED }
}

fn paused(command: bool) -> &'static str {
    if command { command::PAUSED } else { PAUSED }
}

impl Gate for Linked {
    fn project_hooks(
        &self,
        project: &str,
        pause: Option<&str>,
    ) -> Result<Vec<String>, BackendError> {
        let mut registry = lock(&self.shared.registry);
        let current = self.stands_in(&registry)?;
        if !Needs::Full.met_by(current.rights)
            || !current.sees(project)
            || (pause.is_some() && current.within.is_some())
        {
            return Err(BackendError::new(
                "refused",
                "This link may not change or read these webhooks.",
            ));
        }
        // Never pass the address, instruction, error, callback, or arbitrary name to an agent.
        let mut hooks = registry.bots().into_iter().filter(|link| {
            link.hook
                .as_ref()
                .is_some_and(|hook| hook.project == project)
        });
        if let Some(id) = pause {
            if !hooks.any(|link| link.id == id) {
                return Err(BackendError::new(
                    "not_found",
                    "Use a webhook id from this project's list.",
                ));
            }
            let changed = registry
                .set_paused(Some(id), true)
                .map_err(|_| BackendError::new("unavailable", "Could not pause this webhook."))?;
            drop(registry);
            if !changed.is_empty() {
                self.shared
                    .bots
                    .moved
                    .send_modify(|times| *times = times.wrapping_add(1));
                self.shared.bots.wake.notify_one();
                (self.shared.config.changed)();
            }
            Ok(Vec::new())
        } else {
            Ok(hooks
                .map(|link| {
                    format!(
                        "Webhook hook-{} ({})",
                        link.id,
                        if link.paused { "paused" } else { "active" }
                    )
                })
                .collect())
        }
    }

    fn stands(&self) -> Result<Stands, BackendError> {
        self.stands_in(&lock(&self.shared.registry))
    }

    fn start(&self) -> Result<(), BackendError> {
        let day = today(&self.shared);
        {
            let mut registry = lock(&self.shared.registry);
            // Asked again with the count, in one step: a link paused a moment ago starts nothing.
            self.stands_in(&registry)?;
            registry
                .take_start(&self.bot, day.date, self.limited)
                .map_err(|limit| BackendError::new("day_limit", spent(limit, day.minute)))?;
        }
        lock(&self.counted).push(day.date);
        Ok(())
    }

    fn unstart(&self) {
        let day = lock(&self.counted).pop();
        if let Some(day) = day {
            lock(&self.shared.registry).give_start(&self.bot, day);
        }
    }

    fn made(&self, chat: &str) {
        if let Some(books) = self.books() {
            kept(&self.shared, &self.bot, || {
                books.made(&self.bot, chat, now());
            });
        }
    }

    fn made_by(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async {
            let mut chats = lock(&self.shared.registry).task_chats(&self.bot);
            if let Some(books) = self.books()
                && let Ok(kept) = books.made_by(&self.bot).await
            {
                chats.extend(kept);
            }
            chats.sort();
            chats.dedup();
            chats
        })
    }

    fn follows(&self, chat: &str) -> bool {
        lock(&self.shared.registry).follows(&self.bot, chat)
    }

    fn begin<'a>(&'a self, chat: &'a str, seq: i64) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            // An automation only starts tasks. Nobody hears of them through it.
            if lock(&self.shared.registry).is_automation(&self.bot) {
                return;
            }
            let backend = self.shared.config.backend.clone().bound(&self.scope);
            signals::begin(&self.shared, &backend, &self.scope, &self.bot, chat, seq).await;
        })
    }
}

fn linked(shared: &Arc<Shared>, scope: &str, bot: &str, limited: bool, came: Came) -> Arc<Linked> {
    let command = lock(&shared.registry).program_link(bot);
    Arc::new(Linked {
        shared: shared.clone(),
        bot: bot.to_owned(),
        scope: scope.to_owned(),
        came,
        command,
        limited,
        counted: Mutex::default(),
    })
}

/// The app as link `bot` of the workspace `scope` reaches it, for what Ghost does for the link by
/// itself. `backend` is bound to that workspace. `limited`: what it starts may be refused because
/// its day is used up; what is not is counted all the same. Never let one go while the registry is
/// held: it gives back what it counted and did not use.
pub(super) fn fence(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    bot: &str,
    limited: bool,
) -> Arc<Fence> {
    fence_for(shared, backend, scope, bot, limited, Came::default())
}

/// The same for a call somebody makes through the link.
pub(super) fn fence_for(
    shared: &Arc<Shared>,
    backend: &Arc<dyn Backend>,
    scope: &str,
    bot: &str,
    limited: bool,
    came: Came,
) -> Arc<Fence> {
    let sender = lock(&shared.registry).sender_of(bot);
    let gate = linked(shared, scope, bot, limited, came);
    Fence::new(crate::bot::for_links(backend), gate, sender)
}

/// Why a link that proved itself may not go on, by how it stands; none when it may. `command`: it
/// is the `ghost` command's own.
pub(super) fn held(standing: &Standing, command: bool) -> Option<Answer> {
    match standing {
        Standing::Gone => Some(Answer::failed_for("removed", removed(command))),
        Standing::Paused => Some(Answer::failed_for("paused", paused(command))),
        Standing::Open { .. } => None,
    }
}

/// Runs a call to its end. When the link's owner pauses or removes it meanwhile, whatever the
/// call waits for is let go, so it ends now, with what it did until then in its answer; its next
/// step is refused by the fence. A step that is under way is finished, never cut in half: a
/// message is sent or it is not.
pub(super) async fn run<T>(
    shared: &Shared,
    app: &Fence,
    owner: &str,
    call: impl Future<Output = T>,
) -> T {
    let mut moved = shared.bots.moved.subscribe();
    tokio::pin!(call);
    loop {
        tokio::select! {
            biased;
            done = &mut call => return done,
            changed = moved.changed() => {
                if changed.is_ok() && app.stands().is_err() {
                    app.release(owner);
                }
            }
        }
    }
}

/// Writes in the books of link `bot`, unless the link is gone: in one step with the registry, so
/// that nothing is written behind a link's removal, which lets its books go ([`Service::forget_bot`]).
/// The books never wait, and know nothing of the registry.
fn kept(shared: &Shared, bot: &str, write: impl FnOnce()) {
    let registry = lock(&shared.registry);
    if registry.has_link(bot) {
        write();
    }
}

/// Writes down what a link's call did, beside the call.
pub(super) fn note(
    shared: &Shared,
    backend: &Arc<dyn Backend>,
    bot: &str,
    tool: &str,
    args: &serde_json::Value,
    answer: &Answer,
) {
    let Some(books) = backend.books() else {
        return;
    };
    let act = Noted {
        bot: bot.to_owned(),
        at: now(),
        // A name no tool has is the bot's own words.
        tool: rules::of(tool).map_or("unknown", |rule| rule.tool).into(),
        what: match answer.says {
            Some(says) => says.to_owned(),
            None => log::sentence(tool, args),
        },
        chat: log::chat(args, answer),
        ok: !answer.error,
        detail: (answer.error || answer.why.is_some()).then(|| log::reason(answer.why).into()),
    };
    kept(shared, bot, || books.note(act));
}

/// Whether the review of `task` waits because its link is paused. It is remembered for when the
/// link goes on.
pub(super) fn review_waits(shared: &Shared, task: &Task) -> bool {
    let mut registry = lock(&shared.registry);
    let paused = task.by == By::Bot && registry.standing(&task.bot) == Standing::Paused;
    if paused {
        registry.miss(&task.bot, &task.builder);
    }
    paused
}

/// Whether a link may be told about its `task`: it still sees the project.
pub(super) fn sees_task(shared: &Shared, task: &Task, overview: Option<&crate::Overview>) -> bool {
    if task.by != By::Bot {
        return true;
    }
    let projects = match lock(&shared.registry).standing(&task.bot) {
        Standing::Open { projects, .. } => projects,
        Standing::Gone | Standing::Paused => return false,
    };
    let Some(projects) = projects else {
        return true;
    };
    overview.is_some_and(|overview| {
        overview.projects.iter().any(|project| {
            projects.contains(&project.id)
                && project
                    .folders
                    .iter()
                    .any(|folder| folder.id == task.folder_id)
        })
    })
}

/// Does what a change left to do for links, until the service closes: at once when something
/// changed, and every minute for what could not be done then.
pub(super) async fn upkeep(shared: Arc<Shared>) {
    while !shared.closing.load(Ordering::Relaxed) {
        look_after(&shared).await;
        tokio::select! {
            () = tokio::time::sleep(UPKEEP) => {}
            () = shared.bots.wake.notified() => {}
        }
    }
}

async fn look_after(shared: &Arc<Shared>) {
    let scope = lock(&shared.registry).scope().to_owned();
    if scope.is_empty() {
        return;
    }
    let backend = shared.config.backend.clone().bound(&scope);
    take_back(shared, &backend, &scope).await;
    lower(shared, &backend, &scope).await;
    signals::go_on(shared, &backend, &scope).await;
    let at = now();
    let due = lock(&shared.bots.tidied).is_none_or(|last| at.saturating_sub(last) >= TIDY_MS);
    if due {
        let known: Vec<String> = {
            let registry = lock(&shared.registry);
            // Another workspace opened meanwhile: its links are not the ones these books are of.
            if registry.scope() != scope {
                return;
            }
            registry.bots().iter().map(|bot| bot.id.clone()).collect()
        };
        *lock(&shared.bots.tidied) = Some(at);
        if let Some(books) = backend.books() {
            books.tidy(known.clone(), at);
        }
        signals::tidy(shared, &backend, &scope, known, at).await;
    }
}

/// Holds every chat that is a link's doing to what the link may do now, after a right was taken
/// away. A chat whose agent is working on something the link sent is stopped first: an agent's
/// access cannot be changed in the middle of a turn, and one that was given more than the link
/// may give now must not go on with it. A turn of the person's own is left to end, and the chat
/// is looked at again.
async fn lower(shared: &Arc<Shared>, backend: &Arc<dyn Backend>, scope: &str) {
    let links = lock(&shared.registry).lowering();
    if links.is_empty() {
        return;
    }
    let Ok(overview) = backend.overview().await else {
        return;
    };
    let mut chats = overview.chats;
    if let Ok(archived) = backend.archived().await {
        chats.extend(archived);
    }
    for bot in links {
        let made = linked(shared, scope, &bot, false, Came::default())
            .made_by()
            .await;
        let mut left = false;
        for entry in chats.iter().filter(|entry| made.contains(&entry.chat.id)) {
            let most = {
                let registry = lock(&shared.registry);
                let sees = entry.marks.loose
                    || registry
                        .bots()
                        .iter()
                        .any(|kept| kept.id == bot && kept.sees(&entry.project_id));
                if sees {
                    Most::of(registry.bot_rights(&bot))
                } else {
                    Most::Ask
                }
            };
            left |= !hold(backend, &bot, &entry.chat.id, most).await;
        }
        if !left {
            lock(&shared.registry).lowered(&bot);
        }
    }
}

/// Holds one chat to `most`; false when it could not be yet.
async fn hold(backend: &Arc<dyn Backend>, bot: &str, chat: &str, most: Most) -> bool {
    if bot::hold_access(backend, chat, most).await.is_ok() {
        return true;
    }
    let stopped = backend
        .stop_sent_by(vec![bot.to_owned()], Some(vec![chat.to_owned()]), false)
        .await
        .is_ok_and(|chats| !chats.is_empty());
    if !stopped {
        return false;
    }
    let until = tokio::time::Instant::now() + STOPPING;
    while tokio::time::Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if bot::hold_access(backend, chat, most).await.is_ok() {
            return true;
        }
    }
    false
}

/// Takes back requests that wait for the person and whose link may not make them any more: it
/// was paused or removed, or lost the right or the project.
async fn take_back(shared: &Arc<Shared>, backend: &Arc<dyn Backend>, scope: &str) {
    let waiting: Vec<(u64, String, String, String, Needs)> = lock(&shared.bots.waiting)
        .iter()
        .filter_map(|waiting| {
            let request = waiting.request.clone()?;
            Some((
                waiting.ticket,
                waiting.bot.clone(),
                waiting.chat.clone(),
                request,
                waiting.needs,
            ))
        })
        .collect();
    for (ticket, bot, chat, request, needs) in waiting {
        let still = fence(shared, backend, scope, &bot, false)
            .enter_to(&chat, needs)
            .await;
        if still.is_err() {
            withdraw(shared, backend, ticket, &chat, &request).await;
        }
    }
}

async fn withdraw(
    shared: &Shared,
    backend: &Arc<dyn Backend>,
    ticket: u64,
    chat: &str,
    request: &str,
) {
    if let Some(waiting) = lock(&shared.bots.waiting)
        .iter_mut()
        .find(|waiting| waiting.ticket == ticket)
    {
        waiting.withdrawn = true;
    }
    let _ = backend.take_back(chat, request).await;
}

/// What a link asked for and its person has to see first: shown now, run once they allow it. The
/// answer says that it waits, or what came of it for a link that may do it unasked.
pub(super) async fn ask_first(
    shared: Arc<Shared>,
    scope: String,
    bot: String,
    chat: String,
    act: Arc<dyn Act>,
) -> Answer {
    let backend = shared.config.backend.clone().bound(&scope);
    let link = fence(&shared, &backend, &scope, &bot, false);
    let app: Arc<dyn Backend> = link.clone();
    let Some(rule) = rules::of(act.tool()) else {
        return Answer::failed_for("refused", bot::NOT_ALLOWED);
    };
    let rights = match link.enter_to(&chat, rule.needs).await {
        Ok(stands) => stands.rights,
        Err(error) => return error.into(),
    };
    let preview = match act.preview(&app).await {
        Ok(preview) => preview,
        Err(error) => return error.into(),
    };
    if act.unasked(rights) {
        return match act.run(&app, &preview).await {
            Ok(done) => Answer {
                says: Some(act.did()),
                ..Answer::ok(done).about(&chat, true)
            },
            Err(error) => error.into(),
        };
    }
    let waits = Answer {
        why: Some("waits"),
        says: Some(act.asked()),
        ..Answer::ok(format!(
            "Waiting for the person. They see in chat {chat}, in Ghost and on their phone, exactly what this would do ({}), and nothing happens before they allow it. {} Do not ask for the same again.",
            render::cut(&preview.wants, 200),
            if signals::woken(&shared, &bot) {
                "Ghost tells you what comes of it."
            } else {
                "inbox says what came of it."
            }
        ))
        .about(&chat, true)
    };
    let ticket = shared.bots.tickets.fetch_add(1, Ordering::Relaxed);
    {
        let mut waiting = lock(&shared.bots.waiting);
        let mine = waiting.iter().filter(|waiting| waiting.bot == bot);
        if mine
            .clone()
            .any(|waiting| waiting.chat == chat && waiting.preview == preview)
        {
            return waits;
        }
        if mine.count() >= MAX_WAITING {
            return Answer::failed_for(
                "busy",
                "Five things this link asked for already wait for the person. Let them answer those first.",
            );
        }
        waiting.push(Waiting {
            ticket,
            bot: bot.clone(),
            chat: chat.clone(),
            request: None,
            needs: rule.needs,
            preview: preview.clone(),
            withdrawn: false,
        });
    }
    let name = lock(&shared.registry).sender_of(&bot).name;
    let asked = match backend.ask_person(&chat, preview.card(&name)).await {
        Ok(asked) => asked,
        Err(error) => {
            lock(&shared.bots.waiting).retain(|waiting| waiting.ticket != ticket);
            return error.into();
        }
    };
    let request = asked.request_id.clone();
    if let Some(waiting) = lock(&shared.bots.waiting)
        .iter_mut()
        .find(|waiting| waiting.ticket == ticket)
    {
        waiting.request = Some(request.clone());
    }
    tokio::spawn(answered(
        shared.clone(),
        scope,
        bot,
        chat.clone(),
        act,
        ticket,
        asked,
    ));
    // Paused or changed while the request was on its way: nobody took it back then.
    if let Err(error) = link.enter_to(&chat, rule.needs).await {
        withdraw(&shared, &backend, ticket, &chat, &request).await;
        return error.into();
    }
    waits
}

/// Waits for the person's answer to what a link asked for, does it when they allowed it, and
/// tells the link what came of it.
async fn answered(
    shared: Arc<Shared>,
    scope: String,
    bot: String,
    chat: String,
    act: Arc<dyn Act>,
    ticket: u64,
    asked: Asked,
) {
    let request = asked.request_id;
    let said = asked.answer.await;
    let waited = {
        let mut waiting = lock(&shared.bots.waiting);
        let index = waiting.iter().position(|waiting| waiting.ticket == ticket);
        index.map(|index| waiting.remove(index))
    };
    let Some(waited) = waited else { return };
    let backend = shared.config.backend.clone().bound(&scope);
    let link = fence(&shared, &backend, &scope, &bot, false);
    let app: Arc<dyn Backend> = link.clone();
    let allowed = matches!(said, Ok(true));
    let done = match said {
        // Asked again at the moment it runs: a right taken away while the request waited holds.
        Ok(true) => match link.enter_to(&chat, waited.needs).await {
            Ok(_) => run_as_seen(&*act, &app, &waited.preview).await,
            Err(error) => Err(error),
        },
        _ if waited.withdrawn => Err(BackendError::new(
            "withdrawn",
            "It was taken back before anybody answered: this link was paused, or may not do it any more. Nothing was done.",
        )),
        Ok(false) => Err(BackendError::new(
            "declined",
            "The person declined, so nothing was done.",
        )),
        Err(_) => Err(BackendError::new(
            "withdrawn",
            "Ghost closed, or the chat was removed, before anybody answered. Nothing was done.",
        )),
    };
    let (ok, why, text) = match done {
        Ok(text) => (true, "allowed", text),
        Err(error) => (false, error.code, error.message),
    };
    if let Some(books) = backend.books() {
        let act = Noted {
            bot: bot.clone(),
            at: now(),
            tool: act.tool().into(),
            what: if allowed { act.did() } else { act.asked() }.into(),
            chat: Some(chat.clone()),
            ok,
            detail: Some(log::reason(Some(why)).into()),
        };
        kept(&shared, &bot, || books.note(act));
    }
    if !lock(&shared.registry).has_link(&bot) {
        return;
    }
    if allowed {
        let name = lock(&shared.registry).sender_of(&bot).name;
        backend.note_in_chat(&chat, format!("{}: {text}", render::cut(&name, 60)));
    }
    let wants = render::cut(&waited.preview.wants, 200);
    let line = format!("You asked to {wants} in chat {chat}. {text}");
    {
        let mut outcomes = lock(&shared.bots.outcomes);
        let mine = outcomes.entry(bot.clone()).or_default();
        mine.push(Outcome {
            at: now(),
            chat: chat.clone(),
            line: line.clone(),
        });
        let extra = mine.len().saturating_sub(OUTCOMES);
        mine.drain(..extra);
    }
    let at = now();
    let came = NewSignal {
        bot,
        mark: format!("asked:{request}"),
        event: if ok {
            CallbackEvent::Finished
        } else {
            CallbackEvent::Failed
        }
        .word()
        .into(),
        at,
        chat: Some(chat),
        title: render::cut(&wants, 60),
        words: format!("Ghost: {line}"),
        line,
        next_at: Some(at),
        ..NewSignal::default()
    };
    signals::post(&shared, &backend, &scope, came).await;
}

/// Does `act` when it would still do what the person saw.
async fn run_as_seen(
    act: &dyn Act,
    app: &Arc<dyn Backend>,
    seen: &Preview,
) -> Result<String, BackendError> {
    let now = act.preview(app).await?;
    if now != *seen {
        return Err(BackendError::new(
            "changed",
            format!(
                "The person allowed it, and what it would do had changed since they saw it (now: {}), so nothing was done. Ask again.",
                render::cut(&now.wants, 200)
            ),
        ));
    }
    act.run(app, seen).await
}

/// What came of what link `bot` asked its person for in the last day, oldest first, each with its
/// chat.
pub(super) fn outcomes(shared: &Shared, bot: &str) -> Vec<(String, String)> {
    let at = now();
    let mut outcomes = lock(&shared.bots.outcomes);
    let Some(mine) = outcomes.get_mut(bot) else {
        return Vec::new();
    };
    mine.retain(|outcome| at.saturating_sub(outcome.at) <= OUTCOME_KEPT_MS);
    mine.iter()
        .map(|outcome| (outcome.chat.clone(), outcome.line.clone()))
        .collect()
}

/// The date on the computer's calendar, which every link's day is counted by.
pub(super) fn date(shared: &Shared) -> u32 {
    today(shared).date
}

/// What the person does with their bots, on their own screen only.
impl Service {
    /// Something changed for a link: calls of it that wait look up, and what the change leaves to
    /// do begins now.
    pub(super) fn moved(&self) {
        self.shared
            .bots
            .moved
            .send_modify(|times| *times = times.wrapping_add(1));
        self.shared.bots.wake.notify_one();
    }

    /// Sets what bot link `id` may do, which projects it sees and how much it may start in a day.
    /// It holds from the link's next step, in a call that is running too, and for the chats that
    /// are its doing. `false`: the open workspace has no such bot.
    pub fn set_bot_rights(&self, id: &str, set: BotRights) -> Result<bool, RegistryError> {
        let found = lock(&self.shared.registry)
            .set_bot_rights(id, set)?
            .is_some();
        if found {
            self.shared.events.stop(Some(id));
            self.moved();
            // The relay lists the tools the link has now.
            self.refresh();
        }
        Ok(found)
    }

    /// Pauses bot link `id`, or every bot of the open workspace, or lets them go on. A paused
    /// link's calls are refused in words, and what would have been told to it or started for it
    /// waits. What it started goes on to its end ([`Service::stop_bots`] ends it). `false`:
    /// nothing changed.
    pub fn pause_bots(&self, id: Option<&str>, paused: bool) -> Result<bool, RegistryError> {
        let changed = !lock(&self.shared.registry)
            .set_paused(id, paused)?
            .is_empty();
        if paused {
            self.shared.events.stop(id);
        }
        if changed {
            self.moved();
            (self.shared.config.changed)();
        }
        Ok(changed)
    }

    /// Whether link `id` is paused, or the bot behind it: what is to be sent to it waits.
    pub fn bot_paused(&self, id: &str) -> bool {
        lock(&self.shared.registry).standing(id) == Standing::Paused
    }

    /// Stops what the open workspace's bots have running: every turn one of their messages
    /// began, and their messages that wait. A turn the person began goes on, and so do the
    /// person's own automations. Called once they are paused, so that nothing new starts. Answers
    /// how many chats that was.
    pub async fn stop_bots(&self) -> Result<usize, BackendError> {
        let mut stopped = self.bots_in_chats(false).await?;
        // A call that was in the middle of sending when its link was paused finishes that step.
        // Such calls end within moments, and what they still started is stopped after them.
        let calls = &self.shared.bot_calls;
        if calls.load(Ordering::Acquire) > 0 {
            let until = tokio::time::Instant::now() + STOPPING;
            while calls.load(Ordering::Acquire) > 0 && tokio::time::Instant::now() < until {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            stopped.extend(self.bots_in_chats(false).await?);
        }
        stopped.sort();
        stopped.dedup();
        Ok(stopped.len())
    }

    /// How many chats [`Service::stop_bots`] would stop now.
    pub async fn bots_working(&self) -> Result<usize, BackendError> {
        self.bots_in_chats(true).await.map(|chats| chats.len())
    }

    async fn bots_in_chats(&self, count_only: bool) -> Result<Vec<String>, BackendError> {
        let (scope, senders) = {
            let registry = lock(&self.shared.registry);
            let its = |bot: &&&Bot| bot.hook.as_ref().is_none_or(|hook| hook.made_by.is_some());
            let senders: Vec<String> = registry
                .bots()
                .iter()
                .filter(its)
                .map(|bot| bot.id.clone())
                .collect();
            (registry.scope().to_owned(), senders)
        };
        if scope.is_empty() || senders.is_empty() {
            return Ok(Vec::new());
        }
        let backend = self.shared.config.backend.clone().bound(&scope);
        backend.stop_sent_by(senders, None, count_only).await
    }

    /// What bot link `id` did, newest first: the page before the line `before`, or the newest.
    pub async fn bot_log(
        &self,
        id: &str,
        before: Option<&str>,
    ) -> Result<RemoteBotLog, BackendError> {
        let before = before
            .map(str::parse::<i64>)
            .transpose()
            .map_err(|_| BackendError::new("invalid", "There is no such line."))?;
        let (scope, known) = {
            let registry = lock(&self.shared.registry);
            (
                registry.scope().to_owned(),
                registry.bots().iter().any(|bot| bot.id == id),
            )
        };
        if !known {
            return Err(BackendError::new("not_found", "There is no such bot here."));
        }
        match self.shared.config.backend.clone().bound(&scope).books() {
            Some(books) => books.acts(id, before).await,
            None => Ok(RemoteBotLog::default()),
        }
    }

    /// What a removed link leaves behind on this computer goes with it.
    pub(super) fn forget_bot(&self, id: &str, scope: &str) {
        self.shared.wake_tests.cancel(id);
        self.shared.events.stop(Some(id));
        lock(&self.shared.bots.outcomes).remove(id);
        if let Some(books) = self.shared.config.backend.clone().bound(scope).books() {
            books.forget(id);
        }
        // What the automations it made leave behind goes with the next look.
        *lock(&self.shared.bots.tidied) = None;
        self.moved();
    }

    /// Shows the person what `act` of link `id` would do in `chat`, as a tool of the link's does;
    /// for tests.
    #[doc(hidden)]
    pub async fn ask_first(&self, id: &str, chat: &str, act: Arc<dyn Act>) -> Answer {
        let scope = lock(&self.shared.registry).scope().to_owned();
        ask_first(
            self.shared.clone(),
            scope,
            id.to_owned(),
            chat.to_owned(),
            act,
        )
        .await
    }

    /// The app as link `id` reaches it, whatever tool it comes with; for tests.
    #[doc(hidden)]
    pub fn reach(&self, id: &str) -> Arc<dyn Backend> {
        let scope = lock(&self.shared.registry).scope().to_owned();
        let backend = self.shared.config.backend.clone().bound(&scope);
        fence(&self.shared, &backend, &scope, id, true)
    }

    /// One look at what is left to do for links, as the service takes when one changes; for
    /// tests.
    #[doc(hidden)]
    pub async fn look_after_bots(&self) {
        look_after(&self.shared).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_day_without_a_calendar_is_the_universal_one() {
        for (at, date, minute) in [
            (0, 19_700_101, 0),
            (1_798_588_799_000, 20_261_229, 1439),
            (1_798_588_800_000, 20_261_230, 0),
            (1_709_164_800_000, 20_240_229, 0),
            (1_709_251_200_000, 20_240_301, 0),
            (4_102_444_800_000, 21_000_101, 0),
        ] {
            assert_eq!(universal(at), LocalDay { date, minute }, "{at}");
        }
    }

    #[test]
    fn a_used_up_day_says_when_it_opens_again() {
        let said = spent(20, 17 * 60 + 10);
        assert!(said.contains("20 chats and turns a day"), "{said}");
        assert!(
            said.contains("at midnight") && said.contains("7 hours"),
            "{said}"
        );
        assert!(spent(1, 1430).contains("one chat or turn a day"));
        assert!(spent(1, 1430).contains("10 minutes"));
        assert!(spent(5, 1439).contains("a minute"));
    }
}
