//! What one link reaches of the app. Every tool runs against this instead of the app itself, so
//! that whatever a tool does, and whatever a later one will do, passes the same few checks at the
//! moment it happens:
//!
//! - the link still exists, is not paused, and may do this now: a right its owner takes away, and
//!   a pause, hold from the next step of a call that is already running;
//! - the chat, the folder or the project is one the link sees. What it does not see does not
//!   exist: the answer is the one a made-up id gets, and lists come without it;
//! - a chat it makes may do no more by itself than the link may approve;
//! - whatever starts work is counted against the link's day;
//! - a call that an agent makes from its own chat never answers that chat, nor loosens it
//!   ([`super::within`]).
//!
//! A part of the app that is not passed on here does not exist for a link: [`Backend`]'s own
//! defaults refuse it. What a full-control link may ask ([`Action`]) is matched without a
//! catch-all, so a new one does not compile until this file says what it needs.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use ghost_protocol::{
    GhostEvent, PromptSender, UiAnswer,
    composer::{ChatImageContext, ChatImageSource},
    search::ChatSearchHit,
    session::{ChatAttach, ChatSummary, HistoryItem, HistoryPage, PromptAck},
    workspace::WorkspaceChat,
};

use super::{Most, NO_APPROVAL, NO_FULL_ACCESS, Needs, Rights, hold_access, within::Within};
use crate::{
    backend::{
        Action, Backend, BackendError, BoxFuture, BranchChanges, ChatFacts, Diff, Frames,
        ImagePreview, LocalDay, Outcome, Picture, PictureOf, PreparedImage, PullRequest, Statuses,
        TaskChat,
    },
    signals::{self, Postbox},
    wire::{ChatAccounts, Look, MessageAttachments, Overview},
};

/// A chat the link does not have, whether it exists or not.
pub(crate) const NO_CHAT: &str = "There is no chat with that id. List the chats for their ids.";
/// The same of a project, and of a folder.
const NO_PROJECT: &str = "There is no project with that id. List the projects for their ids.";
const NO_FOLDER: &str = "There is no folder with that id. List the projects for their folders.";
/// A link whose owner chose its projects does not add one: any folder of the computer could be
/// it, one of a project it does not see too.
const NO_NEW_PROJECT: &str =
    "This link may not add a project. Its person adds one in Ghost and lets this link see it.";
/// What nobody but the person answers, whatever the link allows.
pub(crate) const THE_PERSONS: &str = "Only the person answers this one, in Ghost or on their phone. It waits there for them; you may decline it (answer with neither option nor text).";
/// What no link reaches at all.
const NEVER: &str = "No bot link may do that. The person does it in Ghost.";

/// How a link stands at one moment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stands {
    pub rights: Rights,
    /// The projects it sees; none: all of them.
    pub projects: Option<Vec<String>>,
    /// The chat whose agent makes the call; none for anybody else.
    pub within: Option<Within>,
}

impl Stands {
    /// Whether the link sees everything there is, so nothing has to be looked up.
    pub(crate) fn everywhere(&self) -> bool {
        self.projects.is_none()
    }

    pub(crate) fn sees(&self, project: &str) -> bool {
        self.projects
            .as_ref()
            .is_none_or(|chosen| chosen.iter().any(|id| id == project))
    }

    fn may(&self, needs: Needs) -> Result<(), BackendError> {
        if needs.met_by(self.rights) {
            Ok(())
        } else {
            Err(refused(needs.refusal(self.rights)))
        }
    }

    /// Whether the link may set `access`. Any level that asks less than `ask` approves on the
    /// person's behalf, and full access is a right of its own.
    fn may_set(&self, access: &str) -> Result<(), BackendError> {
        if access != "ask" && !self.rights.approve {
            Err(refused(NO_APPROVAL))
        } else if access == "full_auto" && !self.rights.full_access {
            Err(refused(NO_FULL_ACCESS))
        } else {
            Ok(())
        }
    }

    /// Whether the link may say yes to what `chat` asks, or answer it in words.
    pub(crate) fn may_answer(&self, chat: &str) -> Result<(), BackendError> {
        Within::may_answer(self.within.as_ref(), chat)?;
        if self.rights.approve {
            Ok(())
        } else {
            Err(refused(NO_APPROVAL))
        }
    }
}

/// The link a fence stands for, read anew at every step.
pub(crate) trait Gate: Send + Sync + 'static {
    /// How the link stands now. It fails when the link may do nothing at all: it was removed or
    /// paused, or another workspace opened.
    fn stands(&self) -> Result<Stands, BackendError>;
    fn project_hooks(
        &self,
        _project: &str,
        pause: Option<&str>,
    ) -> Result<Vec<String>, BackendError> {
        if pause.is_some() {
            Err(refused(NEVER))
        } else {
            Ok(Vec::new())
        }
    }
    /// Counts one start against the link's day; it fails when the day has none left, and says
    /// when it opens again.
    fn start(&self) -> Result<(), BackendError>;
    /// Gives a start back that came to nothing.
    fn unstart(&self);
    /// `chat` is the link's doing: it made the chat, or let it do more without asking. What the
    /// chat may do follows the link's rights from here on.
    fn made(&self, chat: &str);
    /// The chats that are the link's doing.
    fn made_by(&self) -> BoxFuture<'_, Vec<String>>;
    /// Whether the link is told of `chat` already.
    fn follows(&self, chat: &str) -> bool;
    /// The link is about to do something in `chat`, which it is not told of yet. What happens after
    /// the row `seq` of the chat's history is news for it, once it follows the chat.
    fn begin<'a>(&'a self, chat: &'a str, seq: i64) -> BoxFuture<'a, ()>;
}

pub(crate) fn refused(text: &str) -> BackendError {
    BackendError::new("refused", text)
}

/// Where a chat belongs.
#[derive(Debug, Clone)]
struct Home {
    project: String,
    /// The project is this chat's alone: a chat started without a folder.
    loose: bool,
}

/// What a fence learned during its call.
#[derive(Default)]
struct Learned {
    /// Every chat looked up so far, those the link does not see too.
    homes: HashMap<String, Home>,
    /// The chats this call made.
    made: Vec<String>,
    /// Chats made with a start already counted: the first message each gets is that start.
    paid: Vec<String>,
    /// The chats the link made before, read once when a chat without a folder must be told from
    /// the person's own.
    before: Option<Vec<String>>,
    /// The call did something that a second one would do twice: a message is with an agent, a
    /// request is answered, a project is made. A chat it made and sent nothing to is not one: its
    /// bot hears that nothing was sent, and is right to try again.
    acted: bool,
    /// The chats it sent something to, or answered something in.
    touched: Vec<String>,
    /// What its answer shows, by chat: up to which row its bot knows how the chat stands, and the
    /// newest row there was ([`signals::shown`]).
    shown: HashMap<String, (i64, i64)>,
    /// The chats whose checks and pull request it was given.
    facts: Vec<String>,
}

impl Learned {
    /// Whether a link that stands so has `chat`. One that was never looked up it has not.
    fn has(&self, stands: &Stands, chat: &str) -> bool {
        if stands.everywhere() || self.made.iter().any(|made| made == chat) {
            return true;
        }
        self.homes.get(chat).is_some_and(|home| {
            stands.sees(&home.project)
                || (home.loose
                    && self
                        .before
                        .as_ref()
                        .is_some_and(|before| before.iter().any(|made| made == chat)))
        })
    }

    fn look_at(&mut self, chats: &[WorkspaceChat]) {
        for entry in chats {
            self.homes.insert(
                entry.chat.id.clone(),
                Home {
                    project: entry.project_id.clone(),
                    loose: entry.marks.loose,
                },
            );
        }
    }
}

/// A start counted for work that has not begun yet. Dropped before it is `spent`, because the
/// work failed or its call ended, it is given back.
struct Start<'a> {
    gate: &'a dyn Gate,
    spent: bool,
}

impl<'a> Start<'a> {
    fn count(gate: &'a dyn Gate) -> Result<Self, BackendError> {
        gate.start()?;
        Ok(Self { gate, spent: false })
    }

    fn spent(mut self) {
        self.spent = true;
    }
}

impl Drop for Start<'_> {
    fn drop(&mut self) {
        if !self.spent {
            self.gate.unstart();
        }
    }
}

/// The app as one link reaches it, for one call.
pub(crate) struct Fence {
    inner: Arc<dyn Backend>,
    gate: Arc<dyn Gate>,
    sender: PromptSender,
    learned: Arc<Mutex<Learned>>,
}

fn lock(learned: &Mutex<Learned>) -> MutexGuard<'_, Learned> {
    learned.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Fence {
    /// `inner` is bound to the link's workspace already.
    pub(crate) fn new(
        inner: Arc<dyn Backend>,
        gate: Arc<dyn Gate>,
        sender: PromptSender,
    ) -> Arc<Self> {
        Arc::new(Self {
            inner,
            gate,
            sender,
            learned: Arc::default(),
        })
    }

    /// How the link stands now, whatever it is asked for.
    pub(crate) fn stands(&self) -> Result<Stands, BackendError> {
        self.gate.stands()
    }

    /// Puts away a chat this call made in which nobody ever said anything: what was begun for
    /// nothing leaves nothing behind. That is Ghost's own tidying and no doing of the link's, so
    /// it also happens when the link was paused or removed meanwhile. Any other chat is left
    /// alone.
    pub(crate) async fn put_back(&self, chat: &str) {
        if !lock(&self.learned).made.iter().any(|made| made == chat) {
            return;
        }
        let Ok(page) = self.inner.history(chat, u32::MAX).await else {
            return;
        };
        let said = page.items.iter().any(|item| {
            matches!(
                item.event,
                GhostEvent::TurnStarted { .. } | GhostEvent::UserMessageDelta { .. }
            )
        });
        if !said {
            let away = Action::Archive {
                chat_id: chat.to_owned(),
                archived: true,
            };
            let _ = self.inner.act(away).await;
        }
    }

    /// Whether the call did something a second one would do twice.
    pub(crate) fn acted(&self) -> bool {
        lock(&self.learned).acted
    }

    /// Whether the link has `chat`, as far as this call looked.
    pub(crate) fn has(&self, chat: &str) -> bool {
        self.gate
            .stands()
            .is_ok_and(|stands| lock(&self.learned).has(&stands, chat))
    }

    fn did(&self) {
        lock(&self.learned).acted = true;
    }

    /// The chats this call made or did something in.
    pub(crate) fn touched(&self) -> Vec<String> {
        let learned = lock(&self.learned);
        learned
            .made
            .iter()
            .chain(&learned.touched)
            .cloned()
            .collect()
    }

    /// What the call's answer shows of chats.
    pub(crate) fn shows(&self) -> HashMap<String, (i64, i64)> {
        lock(&self.learned).shown.clone()
    }

    /// The chats whose checks and pull request it says.
    pub(crate) fn facts_shown(&self) -> Vec<String> {
        lock(&self.learned).facts.clone()
    }

    /// The call is about to do something in `chat`. Where the link was not told of it before, what
    /// is there already is none of its news.
    async fn begin(&self, chat: &str) {
        {
            let mut learned = lock(&self.learned);
            if learned
                .made
                .iter()
                .chain(&learned.touched)
                .any(|kept| kept == chat)
            {
                return;
            }
            learned.touched.push(chat.to_owned());
        }
        if self.gate.follows(chat) {
            return;
        }
        let page = self.inner.history(chat, u32::MAX).await;
        let last = page
            .ok()
            .and_then(|page| page.items.last().map(|item| i64::from(item.seq)));
        self.gate.begin(chat, last.unwrap_or(-1)).await;
    }

    /// Finds out where `chat` belongs, for a link that does not see everything.
    async fn look_up(&self, chat: &str) -> Result<(), BackendError> {
        let known = lock(&self.learned).homes.contains_key(chat);
        if !known {
            let overview = self.inner.overview().await?;
            lock(&self.learned).look_at(&overview.chats);
        }
        if !lock(&self.learned).homes.contains_key(chat)
            && let Ok(archived) = self.inner.archived().await
        {
            lock(&self.learned).look_at(&archived);
        }
        self.look_back().await;
        Ok(())
    }

    /// Reads which chats the link made before, once, when a chat without a folder is among those
    /// looked up.
    async fn look_back(&self) {
        let needed = {
            let learned = lock(&self.learned);
            learned.before.is_none() && learned.homes.values().any(|home| home.loose)
        };
        if needed {
            let before = self.gate.made_by().await;
            lock(&self.learned).before = Some(before);
        }
    }

    /// How the link stands, once `chat` is known to be one it has.
    async fn enter(&self, chat: &str) -> Result<Stands, BackendError> {
        if !self.gate.stands()?.everywhere() {
            self.look_up(chat).await?;
        }
        // Read after the looking up, which takes a while: what holds is how the link stands now.
        let stands = self.gate.stands()?;
        if !lock(&self.learned).has(&stands, chat) {
            return Err(BackendError::new("not_found", NO_CHAT));
        }
        Ok(stands)
    }

    /// The same for a chat the call is to do something in.
    pub(crate) async fn enter_to(&self, chat: &str, needs: Needs) -> Result<Stands, BackendError> {
        let stands = self.enter(chat).await?;
        stands.may(needs)?;
        Ok(stands)
    }

    /// How the link stands, once `folder` is known to be one of a project it sees.
    async fn enter_folder(&self, folder: &str) -> Result<Stands, BackendError> {
        if !self.gate.stands()?.everywhere() {
            let overview = self.inner.overview().await?;
            let stands = self.gate.stands()?;
            if !overview.projects.iter().any(|project| {
                stands.sees(&project.id) && project.folders.iter().any(|known| known.id == folder)
            }) {
                return Err(BackendError::new("not_found", NO_FOLDER));
            }
        }
        self.gate.stands()
    }

    /// Keeps a chat this call made: it is the link's from here on, all that happens in it is news,
    /// and its first message is the start already counted.
    async fn keep(&self, made: &WorkspaceChat, start: Start<'_>) {
        start.spent();
        {
            let mut learned = lock(&self.learned);
            learned.look_at(std::slice::from_ref(made));
            learned.made.push(made.chat.id.clone());
            learned.paid.push(made.chat.id.clone());
        }
        self.gate.made(&made.chat.id);
        self.gate.begin(&made.chat.id, -1).await;
    }

    /// Sends `text` for the link: counted, unless the chat was made for this very message.
    async fn deliver(
        &self,
        chat: &str,
        text: String,
        attachments: Vec<String>,
        files: Vec<(String, Vec<u8>)>,
    ) -> Result<PromptAck, BackendError> {
        let stands = self.enter_to(chat, Needs::Chats).await?;
        if let Some(within) = &stands.within {
            within.may_send(&self.inner, chat).await?;
        }
        let paid = {
            let mut learned = lock(&self.learned);
            let paid = learned.paid.iter().position(|made| made == chat);
            paid.map(|index| learned.paid.remove(index)).is_some()
        };
        let start = if paid {
            Start {
                gate: &*self.gate,
                spent: false,
            }
        } else {
            Start::count(&*self.gate)?
        };
        let attachments = if files.is_empty() {
            attachments
        } else {
            let ids = self.inner.bot_uploads(chat, files).await?;
            let stands = self.enter_to(chat, Needs::Chats).await?;
            if let Some(within) = &stands.within {
                within.may_send(&self.inner, chat).await?;
            }
            ids
        };
        self.begin(chat).await;
        let ack = self
            .inner
            .send_from(chat, text, attachments, &self.sender)
            .await?;
        start.spent();
        self.did();
        Ok(ack)
    }

    /// What an action needs of the link, and whether it has that. `made`: the action is about a
    /// chat this call made, which is held to what the link may approve whatever its level.
    fn may_act(stands: &Stands, action: &Action, made: bool) -> Result<(), BackendError> {
        match action {
            Action::WriteMemory { markdown, .. } if markdown.trim().is_empty() => {
                Err(refused("Only the person can clear project memory."))
            }
            Action::Options { .. } if made => stands.may(Needs::Chats),
            Action::SetAccess { access, .. } => {
                stands.may(if made { Needs::Chats } else { Needs::Full })?;
                stands.may_set(access)
            }
            Action::CreateProject { .. } => {
                stands.may(Needs::Full)?;
                if stands.everywhere() {
                    Ok(())
                } else {
                    Err(refused(NO_NEW_PROJECT))
                }
            }
            Action::Options { .. }
            | Action::SetModel { .. }
            | Action::SetThinking { .. }
            | Action::SwitchAgent { .. }
            | Action::Rename { .. }
            | Action::Archive { .. }
            | Action::StartAgent { .. }
            | Action::Changes { .. }
            | Action::Diff { .. }
            | Action::ReadMemory { .. }
            | Action::WriteMemory { .. } => stands.may(Needs::Full),
            // The person's own edit, from a device they paired.
            Action::SaveMemory { .. } => Err(refused(NEVER)),
        }
    }
}

impl Drop for Fence {
    /// The call is over. A chat it made and never sent to took a start that was not used.
    fn drop(&mut self) {
        for _ in lock(&self.learned).paid.drain(..) {
            self.gate.unstart();
        }
    }
}

/// The chat an action is about, or the project.
enum About<'a> {
    Chat(&'a str),
    Project(&'a str),
    Neither,
}

fn about(action: &Action) -> About<'_> {
    match action {
        Action::Options { chat_id }
        | Action::SetModel { chat_id, .. }
        | Action::SetThinking { chat_id, .. }
        | Action::SetAccess { chat_id, .. }
        | Action::SwitchAgent { chat_id, .. }
        | Action::Rename { chat_id, .. }
        | Action::Archive { chat_id, .. }
        | Action::StartAgent { chat_id }
        | Action::Changes { chat_id }
        | Action::Diff { chat_id, .. } => About::Chat(chat_id),
        Action::ReadMemory { project_id }
        | Action::WriteMemory { project_id, .. }
        | Action::SaveMemory { project_id, .. } => About::Project(project_id),
        Action::CreateProject { .. } => About::Neither,
    }
}

/// Whether doing an action twice comes to more than doing it once. Giving a chat the same title
/// or the same model again does not.
fn adds_up(action: &Action) -> bool {
    matches!(
        action,
        Action::SwitchAgent { .. } | Action::CreateProject { .. }
    )
}

impl Backend for Fence {
    fn bot_form_allowed<'a>(&'a self, chat: &'a str) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            let Ok(stands) = self.enter(chat).await else {
                return false;
            };
            if stands.within.is_some()
                || !stands.rights.forms
                || stands.rights.full_access
                || stands.rights.read_only
                || stands.may_answer(chat).is_err()
            {
                return false;
            }
            // Inspect just the access level here. A chat-only link still cannot query options.
            matches!(self.inner.act(Action::Options{chat_id:chat.to_owned()}).await,Ok(Outcome::Options(options)) if matches!(options.access_mode.as_deref(),Some("ask" | "auto_edit")))
        })
    }

    fn act(&self, action: Action) -> BoxFuture<'_, Result<Outcome, BackendError>> {
        Box::pin(async move {
            let stands = match about(&action) {
                About::Chat(chat) => {
                    let stands = self.enter(chat).await?;
                    if let Some(within) = &stands.within {
                        within.may_act(&action)?;
                    }
                    stands
                }
                About::Project(project) => {
                    let stands = self.gate.stands()?;
                    if !stands.sees(project) {
                        return Err(BackendError::new("not_found", NO_PROJECT));
                    }
                    stands
                }
                About::Neither => self.gate.stands()?,
            };
            let chat = match about(&action) {
                About::Chat(chat) => Some(chat.to_owned()),
                _ => None,
            };
            let made = chat
                .as_ref()
                .is_some_and(|chat| lock(&self.learned).made.contains(chat));
            Self::may_act(&stands, &action, made)?;
            let adds_up = adds_up(&action);
            let raises = matches!(&action, Action::SetAccess { access, .. } if access != "ask");
            let hands_over = matches!(action, Action::SwitchAgent { .. });
            let outcome = self.inner.act(action).await?;
            if adds_up {
                self.did();
            }
            if raises && let Some(chat) = &chat {
                self.gate.made(chat);
            }
            // A chat handed to another agent goes on in a new one, which begins with its
            // project's own access: held as any chat the link makes.
            if hands_over
                && let (Outcome::Chat { id }, Some(from)) = (&outcome, &chat)
                && id != from
            {
                {
                    let mut learned = lock(&self.learned);
                    if let Some(home) = learned.homes.get(from).cloned() {
                        learned.homes.insert(id.clone(), home);
                    }
                    learned.made.push(id.clone());
                }
                self.gate.made(id);
                self.gate.begin(id, -1).await;
                let inner = &self.inner;
                hold_access(inner, id, Most::of(stands.rights))
                    .await
                    .map_err(|answer| BackendError::new("failed", answer.text))?;
            }
            Ok(outcome)
        })
    }

    fn bound(self: Arc<Self>, profile: &str) -> Arc<dyn Backend> {
        Fence::new(
            self.inner.clone().bound(profile),
            self.gate.clone(),
            self.sender.clone(),
        )
    }

    fn look(&self) -> Option<Look> {
        self.inner.look()
    }

    fn overview(&self) -> BoxFuture<'_, Result<Overview, BackendError>> {
        Box::pin(async move {
            self.gate.stands()?;
            let mut overview = self.inner.overview().await?;
            if !self.gate.stands()?.everywhere() {
                lock(&self.learned).look_at(&overview.chats);
                self.look_back().await;
            }
            let stands = self.gate.stands()?;
            if stands.everywhere() {
                return Ok(overview);
            }
            let learned = lock(&self.learned);
            overview
                .chats
                .retain(|entry| learned.has(&stands, &entry.chat.id));
            let chats = &overview.chats;
            overview.projects.retain(|project| {
                stands.sees(&project.id)
                    || (project.loose && chats.iter().any(|entry| entry.project_id == project.id))
            });
            Ok(overview)
        })
    }

    fn archived(&self) -> BoxFuture<'_, Result<Vec<WorkspaceChat>, BackendError>> {
        Box::pin(async move {
            self.gate.stands()?;
            let mut archived = self.inner.archived().await?;
            if !self.gate.stands()?.everywhere() {
                lock(&self.learned).look_at(&archived);
                self.look_back().await;
            }
            let stands = self.gate.stands()?;
            let learned = lock(&self.learned);
            archived.retain(|entry| learned.has(&stands, &entry.chat.id));
            Ok(archived)
        })
    }

    fn search<'a>(
        &'a self,
        query: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ChatSearchHit>, BackendError>> {
        Box::pin(async move {
            self.gate.stands()?;
            let mut hits = self.inner.search(query).await?;
            if !self.gate.stands()?.everywhere() {
                for hit in &hits {
                    self.look_up(&hit.id).await?;
                }
            }
            let stands = self.gate.stands()?;
            let learned = lock(&self.learned);
            hits.retain(|hit| learned.has(&stands, &hit.id));
            Ok(hits)
        })
    }

    fn watch(&self, owner: &str, statuses: Statuses) -> Result<(), BackendError> {
        self.gate.stands()?;
        let (gate, learned) = (self.gate.clone(), self.learned.clone());
        self.inner.watch(
            owner,
            Arc::new(move |update| match gate.stands() {
                // Of a chat the link does not have, not even that something moved.
                Ok(stands) if !lock(&learned).has(&stands, &update.chat_id) => true,
                Ok(_) => statuses(update),
                // Paused or removed: whoever waits on this looks once more, and is told why.
                Err(_) => false,
            }),
        )
    }

    fn attach<'a>(
        &'a self,
        chat_id: &'a str,
        owner: &'a str,
        frames: Frames,
    ) -> BoxFuture<'a, Result<ChatAttach, BackendError>> {
        Box::pin(async move {
            self.enter(chat_id).await?;
            self.inner.attach(chat_id, owner, frames).await
        })
    }

    fn release(&self, owner: &str) {
        self.inner.release(owner);
    }

    fn history<'a>(
        &'a self,
        chat_id: &'a str,
        before_seq: u32,
    ) -> BoxFuture<'a, Result<HistoryPage, BackendError>> {
        Box::pin(async move {
            self.enter(chat_id).await?;
            self.inner.history(chat_id, before_seq).await
        })
    }

    fn postbox(&self) -> Result<Option<Arc<dyn Postbox>>, BackendError> {
        // What waits for a link is read for it, not by it.
        Err(refused(NEVER))
    }

    fn shown(&self, chat: &ChatSummary, items: &[HistoryItem]) {
        let (seq, seen) = signals::shown(chat.status, chat.needs_attention, items);
        let mut learned = lock(&self.learned);
        let kept = learned.shown.entry(chat.id.clone()).or_insert((-1, -1));
        *kept = (kept.0.max(seq), kept.1.max(seen));
    }

    fn send<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(self.deliver(chat_id, text, Vec::new(), Vec::new()))
    }

    fn send_input<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
        attachments: Vec<String>,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(self.deliver(chat_id, text, attachments, Vec::new()))
    }

    fn bot_control<'a>(
        &'a self,
        chat: &'a str,
        op: super::control::Operation,
        _sender: Option<&'a ghost_protocol::PromptSender>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        use super::control::{Change, Operation as Op};
        Box::pin(async move {
            let needs = match &op {
                Op::Usage { switch: None } | Op::CheckResults => Needs::Reading,
                Op::Usage { switch: Some(_) } | Op::RunChecks { .. } | Op::FixChecks { .. } => {
                    Needs::Full
                }
                Op::Pin(_) | Op::Snooze(_) => Needs::Full,
                Op::PlanNote { .. }
                | Op::Queue(_)
                | Op::Steer { .. }
                | Op::Ask { .. }
                | Op::ForceStop => Needs::Chats,
            };
            let stands = self.enter_to(chat, needs).await?;
            if let Some(within) = &stands.within
                && !matches!(
                    op,
                    Op::Queue(Change::List)
                        | Op::Ask { .. }
                        | Op::CheckResults
                        | Op::Usage { switch: None }
                )
            {
                within.may_send(&self.inner, chat).await?;
            }
            if let Op::Ask {
                agent: Some(agent), ..
            } = &op
                && !self
                    .overview()
                    .await?
                    .agents
                    .iter()
                    .any(|a| a.id == *agent && a.available)
            {
                return Err(refused("This agent is not available to the link."));
            }
            let acts = !matches!(
                op,
                Op::Queue(Change::List) | Op::CheckResults | Op::Usage { switch: None }
            );
            let start = if matches!(op, Op::Steer { .. } | Op::Ask { .. } | Op::FixChecks { .. }) {
                Some(Start::count(&*self.gate)?)
            } else {
                None
            };
            if matches!(op, Op::Steer { .. } | Op::FixChecks { .. }) {
                self.begin(chat).await;
            }
            let current = self.enter_to(chat, needs).await?;
            if let Op::PlanNote { request, .. } = &op {
                if request.starts_with(ghost_protocol::BOT_REQUEST) {
                    return Err(refused(THE_PERSONS));
                }
                // A revision note can only accompany a reject-once decision. The
                // manager validates both the request and option when applying it.
                Within::may_answer(current.within.as_ref(), chat)?;
            }
            let result = self.inner.bot_control(chat, op, Some(&self.sender)).await?;
            if let Some(start) = start {
                start.spent();
            }
            if acts {
                self.did();
            }
            self.enter_to(chat, needs).await?;
            Ok(result)
        })
    }

    fn stop_own(&self) -> BoxFuture<'_, Result<Vec<String>, BackendError>> {
        Box::pin(async move {
            self.gate.stands()?.may(Needs::Chats)?;
            let chats = self
                .overview()
                .await?
                .chats
                .into_iter()
                .map(|c| c.chat.id)
                .collect();
            self.gate.stands()?.may(Needs::Chats)?;
            let result = self
                .inner
                .stop_sent_by(vec![self.sender.id.clone()], Some(chats), false)
                .await?;
            if !result.is_empty() {
                self.did();
            }
            Ok(result)
        })
    }

    fn send_files<'a>(
        &'a self,
        chat: &'a str,
        text: String,
        files: Vec<(String, Vec<u8>)>,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(self.deliver(chat, text, Vec::new(), files))
    }

    fn bot_project<'a>(
        &'a self,
        project: &'a str,
        operation: super::project::Operation,
        _permit: Option<&'a super::project::Permit>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        use super::project::{Operation, Permit};
        Box::pin(async move {
            let writes = operation.writes();
            let permit = Permit::new(Arc::clone(&self.gate), project, self.sender.clone(), writes);
            permit.check(project)?;
            let start = operation
                .starts()
                .then(|| Start::count(&*self.gate))
                .transpose()?;
            permit.check(project)?;
            let out = match operation {
                Operation::PauseHook(id) => {
                    self.gate.project_hooks(project, Some(&id))?;
                    "Paused the webhook.".to_owned()
                }
                Operation::List => {
                    let mut rows = self.gate.project_hooks(project, None)?;
                    let schedules = self
                        .inner
                        .bot_project(project, operation, Some(&permit))
                        .await?;
                    if !schedules.is_empty() {
                        rows.insert(0, schedules);
                    }
                    if rows.is_empty() {
                        "No schedules or webhooks here.".to_owned()
                    } else {
                        rows.join("\n")
                    }
                }
                _ => {
                    self.inner
                        .bot_project(project, operation, Some(&permit))
                        .await?
                }
            };
            if let Some(start) = start {
                start.spent();
            }
            if writes {
                self.did();
            }
            permit.check(project)?;
            Ok(out)
        })
    }

    fn saved_prompt<'a>(
        &'a self,
        project: Option<&'a str>,
        name: &'a str,
        values: &'a std::collections::BTreeMap<String, String>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let admits = || {
                let stands = self.gate.stands()?;
                stands.may(Needs::Chats)?;
                if !project.map_or_else(|| stands.everywhere(), |id| stands.sees(id)) {
                    return Err(BackendError::new("not_found", NO_PROJECT));
                }
                Ok(())
            };
            admits()?;
            let text = self.inner.saved_prompt(project, name, values).await?;
            admits()?;
            Ok(text)
        })
    }

    fn find_code<'a>(
        &'a self,
        project: &'a str,
        query: &'a str,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let admits = || {
                let stands = self.gate.stands()?;
                if !stands.sees(project) {
                    return Err(BackendError::new("not_found", NO_PROJECT));
                }
                Ok(())
            };
            admits()?;
            let answer = self.inner.find_code(project, query).await?;
            admits()?;
            Ok(answer)
        })
    }

    fn bot_resource<'a>(
        &'a self,
        target: &'a str,
        op: super::resources::Resource,
        _sender: Option<&'a ghost_protocol::PromptSender>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        use super::resources::{Resource, Run};
        Box::pin(async move {
            let acts = op.acts();
            // Look destinations up in the bound workspace before checking the link again.
            let destination = if matches!(op, Resource::Move { .. }) {
                Some(self.inner.overview().await?)
            } else {
                None
            };
            let stands = match &op {
                Resource::Notes(_) => {
                    let stands = self.gate.stands()?;
                    stands.may(Needs::Full)?;
                    if !stands.sees(target) {
                        return Err(BackendError::new("not_found", NO_PROJECT));
                    }
                    stands
                }
                Resource::Move { project, folder } => {
                    let stands = self.enter_to(target, Needs::Full).await?;
                    if !stands.sees(project)
                        || !destination.is_some_and(|o| {
                            o.projects.iter().any(|p| {
                                p.id == *project && p.folders.iter().any(|f| f.id == *folder)
                            })
                        })
                    {
                        return Err(BackendError::new("not_found", NO_FOLDER));
                    }
                    stands
                }
                Resource::Run(_) | Resource::Page(_) | Resource::Device(_) => {
                    self.enter_to(target, Needs::Full).await?
                }
            };
            // Never let a chat expand its workspace or start a saved command through this route.
            if acts && stands.within.is_some() {
                return Err(refused(
                    "A chat's agent cannot change these resources through a link.",
                ));
            }
            let start = if matches!(op, Resource::Run(Run::Start)) {
                Some(Start::count(&*self.gate)?)
            } else {
                None
            };
            let result = self
                .inner
                .bot_resource(target, op, Some(&self.sender))
                .await?;
            if let Some(start) = start {
                start.spent();
            }
            if acts {
                self.did();
            }
            Ok(result)
        })
    }

    fn set_speed<'a>(
        &'a self,
        chat_id: &'a str,
        speed: &'a str,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            self.enter_to(chat_id, Needs::Full).await?;
            self.inner.set_speed(chat_id, speed).await?;
            self.did();
            Ok(())
        })
    }

    fn interrupt<'a>(&'a self, chat_id: &'a str) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            self.enter_to(chat_id, Needs::Chats).await?;
            self.inner.interrupt(chat_id).await
        })
    }

    fn withdraw<'a>(
        &'a self,
        chat_id: &'a str,
        prompt_id: &'a str,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            self.enter_to(chat_id, Needs::Chats).await?;
            self.inner.withdraw(chat_id, prompt_id).await
        })
    }

    fn permission<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
        option_id: Option<String>,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let stands = self.enter_to(chat_id, Needs::Chats).await?;
            if option_id.is_some() {
                // What a bot asked its person first is never a bot's to allow: not its own, and
                // not another's.
                if request_id.starts_with(ghost_protocol::BOT_REQUEST) {
                    return Err(refused(THE_PERSONS));
                }
                stands.may_answer(chat_id)?;
            }
            self.begin(chat_id).await;
            self.inner
                .permission(chat_id, request_id, option_id)
                .await?;
            self.did();
            Ok(())
        })
    }

    fn answer<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
        answer: Option<UiAnswer>,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let stands = self.enter_to(chat_id, Needs::Chats).await?;
            if answer.is_some() {
                stands.may_answer(chat_id)?;
            }
            self.begin(chat_id).await;
            self.inner.answer(chat_id, request_id, answer).await?;
            self.did();
            Ok(())
        })
    }

    fn create<'a>(
        &'a self,
        folder_id: &'a str,
        agent_id: Option<&'a str>,
    ) -> BoxFuture<'a, Result<WorkspaceChat, BackendError>> {
        Box::pin(async move {
            self.enter_folder(folder_id).await?.may(Needs::Chats)?;
            let start = Start::count(&*self.gate)?;
            let made = self.inner.create(folder_id, agent_id).await?;
            self.keep(&made, start).await;
            Ok(made)
        })
    }

    fn create_loose<'a>(
        &'a self,
        agent_id: Option<&'a str>,
    ) -> BoxFuture<'a, Result<WorkspaceChat, BackendError>> {
        Box::pin(async move {
            let stands = self.gate.stands()?;
            stands.may(Needs::Chats)?;
            if !stands.everywhere() {
                return Err(refused(NO_NEW_PROJECT));
            }
            let start = Start::count(&*self.gate)?;
            let made = self.inner.create_loose(agent_id).await?;
            self.keep(&made, start).await;
            Ok(made)
        })
    }

    fn create_task_chat<'a>(
        &'a self,
        folder_id: &'a str,
        agent_id: Option<&'a str>,
        title: &'a str,
    ) -> BoxFuture<'a, Result<TaskChat, BackendError>> {
        Box::pin(async move {
            self.enter_folder(folder_id).await?.may(Needs::Chats)?;
            let start = Start::count(&*self.gate)?;
            let made = self
                .inner
                .create_task_chat(folder_id, agent_id, title)
                .await?;
            self.keep(&made.chat, start).await;
            Ok(made)
        })
    }

    fn pull_request<'a>(
        &'a self,
        chat_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<PullRequest>, BackendError>> {
        Box::pin(async move {
            self.enter(chat_id).await?;
            self.inner.pull_request(chat_id).await
        })
    }

    fn only_bots_ask(&self, chat_id: &str) -> bool {
        self.has(chat_id) && self.inner.only_bots_ask(chat_id)
    }

    fn known_pull_request(&self, chat_id: &str) -> Option<PullRequest> {
        self.has(chat_id)
            .then(|| self.inner.known_pull_request(chat_id))
            .flatten()
    }

    fn brief_usage(&self, chat_id: &str, agent_id: &str) -> Vec<Vec<(String, f64)>> {
        if !self.has(chat_id) {
            return Vec::new();
        }
        self.inner.brief_usage(chat_id, agent_id)
    }
    fn local_hour(&self) -> Option<u8> {
        self.inner.local_hour()
    }

    fn local_day(&self) -> Option<LocalDay> {
        self.inner.local_day()
    }

    fn picture<'a>(
        &'a self,
        chat_id: &'a str,
        of: PictureOf,
    ) -> BoxFuture<'a, Result<Picture, BackendError>> {
        Box::pin(async move {
            self.enter_to(chat_id, Needs::Full).await?;
            self.inner.picture(chat_id, of).await
        })
    }

    fn picture_within<'a>(
        &'a self,
        chat_id: &'a str,
        of: PictureOf,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<Picture, BackendError>> {
        Box::pin(async move {
            self.enter_to(chat_id, Needs::Full).await?;
            self.inner.picture_within(chat_id, of, max_bytes).await
        })
    }

    fn facts<'a>(
        &'a self,
        chat_id: &'a str,
        agent_id: &'a str,
    ) -> BoxFuture<'a, Result<ChatFacts, BackendError>> {
        Box::pin(async move {
            self.enter(chat_id).await?;
            let facts = self.inner.facts(chat_id, agent_id).await?;
            lock(&self.learned).facts.push(chat_id.to_owned());
            Ok(facts)
        })
    }

    fn prepare_image<'a>(
        &'a self,
        bytes: Vec<u8>,
        name: &'a str,
        mime: &'a str,
    ) -> BoxFuture<'a, Result<PreparedImage, BackendError>> {
        Box::pin(async move {
            self.gate.stands()?.may(Needs::Chats)?;
            self.inner.prepare_image(bytes, name, mime).await
        })
    }

    fn attach_image<'a>(
        &'a self,
        chat_id: &'a str,
        bytes: Vec<u8>,
        name: &'a str,
        mime: &'a str,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            self.enter_to(chat_id, Needs::Chats).await?;
            self.inner.attach_image(chat_id, bytes, name, mime).await
        })
    }

    fn message_images<'a>(
        &'a self,
        chat_id: &'a str,
        context: ChatImageContext,
    ) -> BoxFuture<'a, Result<MessageAttachments, BackendError>> {
        Box::pin(async move {
            self.enter(chat_id).await?;
            self.inner.message_images(chat_id, context).await
        })
    }

    fn image<'a>(
        &'a self,
        chat_id: &'a str,
        source: ChatImageSource,
        full: bool,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<ImagePreview, BackendError>> {
        Box::pin(async move {
            self.enter(chat_id).await?;
            self.inner.image(chat_id, source, full, max_bytes).await
        })
    }

    fn branch_changes<'a>(
        &'a self,
        chat_id: &'a str,
        base: Option<&'a str>,
        max_files: usize,
    ) -> BoxFuture<'a, Result<BranchChanges, BackendError>> {
        Box::pin(async move {
            self.enter_to(chat_id, Needs::Full).await?;
            self.inner.branch_changes(chat_id, base, max_files).await
        })
    }

    fn turn_history<'a>(
        &'a self,
        chat: &'a str,
        turn: &'a str,
        action: crate::backend::HistoryAction,
        confirm: bool,
    ) -> BoxFuture<'a, Result<crate::backend::HistoryResult, BackendError>> {
        Box::pin(async move {
            let stands = self.enter_to(chat, Needs::Full).await?;
            let start = if confirm && action == crate::backend::HistoryAction::Fork {
                Some(Start::count(&*self.gate)?)
            } else {
                None
            };
            let result = self.inner.turn_history(chat, turn, action, confirm).await?;
            if let Some(id) = result.fork.as_ref() {
                if let Some(start) = start {
                    start.spent();
                }
                {
                    let mut learned = lock(&self.learned);
                    if let Some(home) = learned.homes.get(chat).cloned() {
                        learned.homes.insert(id.clone(), home);
                    }
                    learned.made.push(id.clone());
                }
                self.gate.made(id);
                self.gate.begin(id, -1).await;
                hold_access(&self.inner, id, Most::of(stands.rights))
                    .await
                    .map_err(|reason| BackendError::new("failed", reason.text))?;
            }
            if confirm {
                self.did();
            }
            Ok(result)
        })
    }

    fn review_publication<'a>(
        &'a self,
        chat: &'a str,
        what: &'a crate::backend::Publication,
    ) -> BoxFuture<'a, Result<(crate::bot::preview::Preview, String), BackendError>> {
        Box::pin(async move {
            self.enter_to(chat, Needs::Ship).await?;
            self.inner.review_publication(chat, what).await
        })
    }

    fn apply_publication<'a>(
        &'a self,
        chat: &'a str,
        what: &'a crate::backend::Publication,
        token: &'a str,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            self.enter_to(chat, Needs::Ship).await?;
            let result = self.inner.apply_publication(chat, what, token).await?;
            self.did();
            Ok(result)
        })
    }

    fn branch_diff<'a>(
        &'a self,
        chat_id: &'a str,
        base: Option<&'a str>,
        path: &'a str,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<Diff, BackendError>> {
        Box::pin(async move {
            self.enter_to(chat_id, Needs::Full).await?;
            self.inner.branch_diff(chat_id, base, path, max_bytes).await
        })
    }

    // Signing in and choosing accounts are the person's, whatever a link may do.
    fn chat_accounts<'a>(
        &'a self,
        _chat_id: &'a str,
    ) -> BoxFuture<'a, Result<ChatAccounts, BackendError>> {
        Box::pin(async { Err(refused(NEVER)) })
    }

    fn switch_account<'a>(
        &'a self,
        _chat_id: &'a str,
        _account_id: &'a str,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async { Err(refused(NEVER)) })
    }
}
