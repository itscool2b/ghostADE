//! Looking for older chats and bringing the chosen ones in (docs/chat-import.md). A person asks for
//! each step. One goes on at a time, beside whatever else Ghost does, and it can be watched, left
//! and stopped. What was found is kept only until they are done with it.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use ghost_agents::AgentSpec;
use ghost_process::ResolvedEnv;
use ghost_protocol::chat_import::{
    ChatImportAnswer, ChatImportAsk, ChatImportChat, ChatImportFound, ChatImportLeft,
    ChatImportPage, ChatImportPick, ChatImportReason, ChatImportRemoved, ChatImportResult,
    ChatImportStatus, ChatImportStep,
};
use ghost_protocol::session::{Availability, FolderState};
use tokio::sync::{mpsc, watch};

use super::folders::{self, Chat, Folder, Ground};
use super::homes;
use super::list::{self, Listed, Source};
use super::make::{Made, Making};
use super::tools::{self, Tool};
use crate::chatstore::StoreError;
use crate::chatstore::background::rest_after;
use crate::chatstore::import::Command;
use crate::ids::new_id;
use crate::journal;
use crate::session::actor::storage_error;
use crate::session::terminal_import::Vendor;
use crate::session::{SessionError, SessionManager, lock, stopped};
use crate::time::now_millis;

/// Chats on one page of a folder's.
const PAGE: usize = 100;
/// Folders asked at once whether they are there.
const FOLDERS_AT_ONCE: usize = 200;
/// Agents that keep their sessions where only their own command reads them.
const ASKED: [(&str, Vendor); 2] = [("hermes", Vendor::Hermes), ("opencode", Vendor::OpenCode)];

/// Set to end what goes on.
type Stop = Arc<AtomicBool>;

/// Where it stands, and what the last look found.
#[derive(Debug)]
pub(crate) struct Import {
    /// With the number of the change that led there.
    step: watch::Sender<(u32, ChatImportStep)>,
    hands: Mutex<Hands>,
}

#[derive(Debug, Default)]
struct Hands {
    stop: Stop,
    looked: Option<Arc<Looked>>,
}

/// What a look found.
#[derive(Debug, Default)]
struct Looked {
    folders: Vec<Folder>,
    ground: Ground,
    ask: Vec<ChatImportAsk>,
    closed: Vec<String>,
    known: u32,
    unreadable: u32,
    more: bool,
}

impl Default for Import {
    fn default() -> Import {
        Import {
            step: watch::channel(Default::default()).0,
            hands: Mutex::default(),
        }
    }
}

impl Import {
    /// Goes on to `step` where `may` allows it from where it stands. The answer ends the new step.
    fn begin(
        &self,
        step: ChatImportStep,
        may: impl FnOnce(&ChatImportStep, Option<&Arc<Looked>>) -> bool,
    ) -> Option<Stop> {
        let mut hands = lock(&self.hands);
        if !may(&self.step.borrow().1, hands.looked.as_ref()) {
            return None;
        }
        hands.stop = Stop::default();
        self.show(step);
        Some(Arc::clone(&hands.stop))
    }

    /// Says how far it is, unless it was stopped.
    fn tell(&self, stop: &Stop, step: ChatImportStep) {
        let _hands = lock(&self.hands);
        if !is_set(stop) {
            self.show(step);
        }
    }

    /// Ends a look with what it found. One that was stopped has nothing to say any more.
    fn end_look(&self, stop: &Stop, looked: Option<Arc<Looked>>) {
        let mut hands = lock(&self.hands);
        if !is_set(stop) {
            hands.looked = looked;
            self.show(hands.rests());
        }
    }

    /// Ends whatever goes on, and forgets what was found.
    fn end(&self, step: ChatImportStep) {
        let mut hands = lock(&self.hands);
        hands.looked = None;
        self.show(step);
    }

    fn stop(&self) {
        let mut hands = lock(&self.hands);
        let step = self.step.borrow().1.clone();
        let next = match step {
            ChatImportStep::Idle | ChatImportStep::Removing { .. } => return,
            // Only the question is taken back, not what was found before it.
            ChatImportStep::Looking {
                asking: Some(_), ..
            } => hands.rests(),
            ChatImportStep::Looking { .. }
            | ChatImportStep::Ready { .. }
            | ChatImportStep::Done { .. } => {
                hands.looked = None;
                ChatImportStep::Idle
            }
            ChatImportStep::Bringing { done, total, .. } => ChatImportStep::Bringing {
                done,
                total,
                stopping: true,
            },
        };
        hands.stop.store(true, Ordering::Release);
        self.show(next);
    }

    fn show(&self, step: ChatImportStep) {
        self.step.send_modify(|(revision, now)| {
            *revision = revision.wrapping_add(1);
            *now = step;
        });
    }

    /// What was found, while the person chooses among it.
    fn looked(&self) -> Result<Arc<Looked>, SessionError> {
        lock(&self.hands)
            .looked
            .clone()
            .ok_or_else(|| said("Look for your older chats first."))
    }
}

impl Hands {
    /// The step that waits for the person.
    fn rests(&self) -> ChatImportStep {
        match &self.looked {
            Some(looked) => ChatImportStep::Ready {
                chats: looked.chats(),
            },
            None => ChatImportStep::Idle,
        }
    }
}

impl Looked {
    /// Sorts what was found into its folders.
    fn sorted(listed: Listed, ground: Ground) -> Looked {
        let (folders, own) = folders::sort(listed.found, &ground);
        Looked {
            folders,
            ground,
            known: listed.known.saturating_add(own),
            unreadable: listed.unreadable,
            more: listed.more,
            ..Looked::default()
        }
    }

    fn chats(&self) -> u32 {
        let each = self.folders.iter().map(|folder| folder.row.chats);
        each.fold(0, u32::saturating_add)
    }

    /// The chats these picks name, the newest first. `None` when they name a folder that is not here.
    fn chosen(&self, picks: &[ChatImportPick]) -> Option<Vec<Chat>> {
        let picks: HashMap<&str, &ChatImportPick> = picks
            .iter()
            .map(|pick| (pick.folder.as_str(), pick))
            .collect();
        let mut met = 0;
        let mut chosen = Vec::new();
        for folder in &self.folders {
            let Some(pick) = picks.get(folder.row.key.as_str()) else {
                continue;
            };
            met += 1;
            let named: HashSet<&str> = pick.chats.iter().map(String::as_str).collect();
            let picked = folder.chats.iter();
            chosen.extend(
                picked
                    .filter(|chat| named.contains(key(chat).as_str()) != pick.all)
                    .cloned(),
            );
        }
        chosen.sort_by_key(|chat| std::cmp::Reverse(chat.found.last_at));
        (met == picks.len()).then_some(chosen)
    }

    /// This, with what an agent said when it was asked.
    fn with_answer(&self, agent: &str, listed: Option<Listed>, states: States) -> Looked {
        let found = self.folders.iter().flat_map(|folder| &folder.chats);
        let answer = if listed.is_some() {
            ChatImportAnswer::Asked
        } else {
            ChatImportAnswer::Failed
        };
        let mut all = listed.unwrap_or_default();
        all.found.extend(found.map(|chat| chat.found.clone()));
        let mut ground = self.ground.clone();
        ground.states.extend(states);
        let mut looked = Looked::sorted(all, ground);
        looked.known = looked.known.saturating_add(self.known);
        looked.unreadable = looked.unreadable.saturating_add(self.unreadable);
        looked.more |= self.more;
        looked.closed.clone_from(&self.closed);
        looked.ask.clone_from(&self.ask);
        for ask in &mut looked.ask {
            if ask.agent == agent {
                ask.answer = answer;
            }
        }
        looked
    }
}

type States = HashMap<PathBuf, FolderState>;

/// What names a chat in a pick.
fn key(chat: &Chat) -> String {
    format!("{}:{}", chat.found.agent, chat.found.session)
}

fn count(length: usize) -> u32 {
    u32::try_from(length).unwrap_or(u32::MAX)
}

fn is_set(stop: &Stop) -> bool {
    stop.load(Ordering::Acquire)
}

fn said(words: &str) -> SessionError {
    SessionError::Organization(words.into())
}

fn busy() -> SessionError {
    said("Ghost is still busy with your older chats. Wait until it is done, or stop it.")
}

impl SessionManager {
    fn import(&self) -> &Import {
        &self.shared().chat_import
    }

    /// Where bringing older chats in stands.
    pub async fn chat_import_status(&self) -> ChatImportStatus {
        let (revision, step) = self.import().step.borrow().clone();
        let last = match step {
            // They are coming or going right now.
            ChatImportStep::Bringing { .. } | ChatImportStep::Removing { .. } => None,
            _ => {
                let last = self.deps().store.last_visit().await;
                last.unwrap_or_else(|error| {
                    tracing::warn!(%error, "couldn't read which chats came in last");
                    None
                })
            }
        };
        ChatImportStatus {
            revision,
            step,
            last,
        }
    }

    /// Moves whenever [`chat_import_status`](Self::chat_import_status) says something new.
    pub fn chat_import_changes(&self) -> watch::Receiver<(u32, ChatImportStep)> {
        self.import().step.subscribe()
    }

    /// Looks for older chats in the agents' own folders. Nothing is read before this is asked for,
    /// and nothing happens when it is looking or bringing chats in already.
    pub async fn chat_import_look(&self) -> Result<(), SessionError> {
        let step = ChatImportStep::Looking {
            files: 0,
            chats: 0,
            asking: None,
        };
        let Some(stop) = self.import().begin(step, |now, _| {
            !matches!(
                now,
                ChatImportStep::Looking { .. }
                    | ChatImportStep::Bringing { .. }
                    | ChatImportStep::Removing { .. }
            )
        }) else {
            return Ok(());
        };
        let store = &self.deps().store;
        let ghosts = tokio::try_join!(store.known_sessions(), store.project_places());
        let (known, projects) = ghosts.map_err(|error| {
            self.import().end_look(&stop, None);
            storage_error(&error)
        })?;
        let manager = self.clone();
        self.deps().rt.spawn(async move {
            let looked = manager.look(known, projects, &stop).await;
            manager.import().end_look(&stop, looked.map(Arc::new));
        });
        Ok(())
    }

    /// `None` when it was stopped before the end.
    async fn look(
        &self,
        known: HashSet<String>,
        projects: Vec<(String, String)>,
        stop: &Stop,
    ) -> Option<Looked> {
        let started = Instant::now();
        let env = self.resolved_env().await;
        let homes = homes::own(&env);
        let listed = self
            .beside(stop, None, move |stop, tell| {
                list::list(&homes, &|_, id| known.contains(id), stop, tell)
            })
            .await??;
        let ground = Ground {
            states: self.states(folders::named(&listed.found), stop).await?,
            projects,
            worktrees: self.deps().worktrees.as_ref().map(|git| git.root().into()),
            temporary: folders::temporary(&env),
        };
        let mut looked = tokio::task::spawn_blocking(move || Looked::sorted(listed, ground))
            .await
            .ok()?;
        (looked.ask, looked.closed) = self.others(&env).await;
        journal::entry("older_chats_found")
            .count("chats", looked.chats() as usize)
            .count("folders", looked.folders.len())
            .count("own", looked.known as usize)
            .count("unreadable", looked.unreadable as usize)
            .took("ms", started.elapsed())
            .write();
        Some(looked)
    }

    /// Runs a reading of the agents' records on a thread of its own, and shows how far it is.
    async fn beside<T: Send + 'static>(
        &self,
        stop: &Stop,
        asking: Option<String>,
        work: impl FnOnce(&dyn Fn() -> bool, &mut dyn FnMut(u32, u32)) -> T + Send + 'static,
    ) -> Option<T> {
        let shared = Arc::clone(self.shared());
        let stop = Arc::clone(stop);
        tokio::task::spawn_blocking(move || {
            work(
                &|| is_set(&stop) || shared.is_shutting_down(),
                &mut |files, chats| {
                    let asking = asking.clone();
                    shared.chat_import.tell(
                        &stop,
                        ChatImportStep::Looking {
                            files,
                            chats,
                            asking,
                        },
                    );
                },
            )
        })
        .await
        .ok()
    }

    /// Whether each folder is there. One on a drive that does not answer is not waited for.
    async fn states(&self, folders: Vec<PathBuf>, stop: &Stop) -> Option<States> {
        let mut states = States::new();
        for some in folders.chunks(FOLDERS_AT_ONCE) {
            if is_set(stop) {
                return None;
            }
            states.extend(self.check_folders(some.to_vec()).await);
        }
        Some(states)
    }

    /// The agents here whose chats are not files anybody can read: the ones that can be asked, and
    /// the ones that cannot.
    async fn others(&self, env: &ResolvedEnv) -> (Vec<ChatImportAsk>, Vec<String>) {
        let mut ask = Vec::new();
        for (agent, _) in ASKED {
            if self.installed(agent).await.is_some() {
                ask.push(ChatImportAsk {
                    agent: agent.into(),
                    answer: ChatImportAnswer::NotAsked,
                });
            }
        }
        let mut closed = Vec::new();
        let home = homes::antigravity(env);
        if tools::antigravity_has_some(&home) && self.installed("antigravity").await.is_some() {
            closed.push("antigravity".into());
        }
        (ask, closed)
    }

    /// The connection a new chat of this agent would use, if the agent can start here.
    async fn installed(&self, agent: &str) -> Option<AgentSpec> {
        let detector = &self.deps().detector;
        let spec = detector.connection_for(agent)?;
        matches!(detector.detect(&spec).await, Availability::Ready { .. }).then_some(spec)
    }

    /// An agent's own command, as its chats would run it.
    async fn tool(&self, (agent, vendor): (&'static str, Vendor)) -> Option<Tool> {
        let spec = self.installed(agent).await?;
        let (progress, _) = mpsc::unbounded_channel();
        let launch = self.deps().detector.prepare_launch(&spec, progress).await;
        let env = self.resolved_env().await;
        Some(Tool {
            agent,
            vendor,
            cli: homes::own_command(&spec, &launch.ok()?, &env),
        })
    }

    /// What was found, folder by folder.
    pub fn chat_import_found(&self) -> Result<ChatImportFound, SessionError> {
        let looked = self.import().looked()?;
        Ok(ChatImportFound {
            folders: looked
                .folders
                .iter()
                .map(|folder| folder.row.clone())
                .collect(),
            ask: looked.ask.clone(),
            closed: looked.closed.clone(),
            known: looked.known,
            unreadable: looked.unreadable,
            more: looked.more,
        })
    }

    /// Some chats of one folder, from the `offset`th on.
    pub fn chat_import_chats(
        &self,
        folder: &str,
        offset: u32,
    ) -> Result<ChatImportPage, SessionError> {
        let looked = self.import().looked()?;
        let folder = looked
            .folders
            .iter()
            .find(|one| one.row.key == folder)
            .ok_or_else(|| said("This folder is no longer among what was found. Look again."))?;
        let redactor = &self.deps().redactor;
        let chats = folder.chats.iter().skip(offset as usize).take(PAGE);
        Ok(ChatImportPage {
            chats: chats
                .map(|chat| {
                    let found = &chat.found;
                    let title = found.title.as_ref().unwrap_or(&found.first);
                    ChatImportChat {
                        key: key(chat),
                        agent: found.agent.to_owned(),
                        title: redactor.redact_text(title).into_owned(),
                        last_at: found.last_at,
                        worktree: chat.worktree.clone(),
                    }
                })
                .collect(),
            total: folder.row.chats,
        })
    }

    /// Asks an agent for its chats with its own command, because the person said so.
    pub async fn chat_import_ask(&self, agent: String) -> Result<(), SessionError> {
        let asked = ASKED.into_iter().find(|(id, _)| *id == agent);
        let (Some(asked), looked) = (asked, self.import().looked()?) else {
            return Err(said("Ghost can't ask this agent for its chats."));
        };
        let step = ChatImportStep::Looking {
            files: 0,
            chats: 0,
            asking: Some(agent.clone()),
        };
        let stop = self
            .import()
            .begin(step, |now, latest| waits_with(&looked, now, latest))
            .ok_or_else(busy)?;
        let known = self.deps().store.known_sessions().await.map_err(|error| {
            self.import().end_look(&stop, Some(Arc::clone(&looked)));
            storage_error(&error)
        })?;
        let manager = self.clone();
        self.deps().rt.spawn(async move {
            let answered = manager.ask_agent(asked, &looked, known, &stop).await;
            let looked = answered.map_or(looked, Arc::new);
            manager.import().end_look(&stop, Some(looked));
        });
        Ok(())
    }

    /// `None` when it was stopped before the end.
    async fn ask_agent(
        &self,
        asked: (&'static str, Vendor),
        looked: &Arc<Looked>,
        known: HashSet<String>,
        stop: &Stop,
    ) -> Option<Looked> {
        let listed = match self.tool(asked).await {
            Some(tool) => {
                let folders = looked.folders.iter().map(|one| one.row.path.clone().into());
                let folders: Vec<PathBuf> = folders.collect();
                self.beside(stop, Some(asked.0.into()), move |stop, tell| {
                    tool.list(&folders, &|_, id| known.contains(id), stop, tell)
                })
                .await??
                .ok()
            }
            None => None,
        };
        let named = listed.as_ref().map(|listed| folders::named(&listed.found));
        let states = self.states(named.unwrap_or_default(), stop).await?;
        let looked = Arc::clone(looked);
        tokio::task::spawn_blocking(move || looked.with_answer(asked.0, listed, states))
            .await
            .ok()
    }

    /// Brings the chosen chats in. What was found is forgotten: the next look finds the rest.
    pub async fn chat_import_bring(&self, picks: Vec<ChatImportPick>) -> Result<(), SessionError> {
        self.shared().may_begin()?;
        let looked = self.import().looked()?;
        let chosen = looked
            .chosen(&picks)
            .ok_or_else(|| said("What was found has changed. Look again."))?;
        if chosen.is_empty() {
            return Err(said("Choose at least one chat."));
        }
        let step = ChatImportStep::Bringing {
            done: 0,
            total: count(chosen.len()),
            stopping: false,
        };
        let stop = self
            .import()
            .begin(step, |now, latest| waits_with(&looked, now, latest))
            .ok_or_else(busy)?;
        let manager = self.clone();
        self.deps().rt.spawn(async move {
            let result = manager.bring(chosen, &stop).await;
            manager.import().end(ChatImportStep::Done { result });
        });
        Ok(())
    }

    async fn bring(&self, mut chosen: Vec<Chat>, stop: &Stop) -> ChatImportResult {
        let started = Instant::now();
        let mut result = ChatImportResult::default();
        let mut left = BTreeMap::<ChatImportReason, u32>::new();
        // Somebody may have gone on with one in Ghost since the look.
        let mut failed = false;
        match self.deps().store.known_sessions().await {
            Ok(known) => chosen.retain(|chat| !known.contains(&chat.found.session)),
            Err(_) => failed = true,
        }
        let total = count(chosen.len());
        let mut done = 0;
        let mut tools = Vec::new();
        for asked in ASKED {
            let wanted =
                |chat: &Chat| chat.found.source == Source::Command && chat.found.agent == asked.0;
            if chosen.iter().any(wanted) {
                tools.extend(self.tool(asked).await);
            }
        }
        let making = Making {
            redactor: Arc::clone(&self.deps().redactor),
            names: chosen
                .iter()
                .map(|chat| (chat.found.agent, self.agent_name(chat.found.agent)))
                .collect(),
            visit: new_id(),
            at: now_millis(),
        };
        // One chat is read ahead of the one being written, and no more: some are large.
        let (sender, mut made) = mpsc::channel::<Made>(1);
        let ends = Arc::clone(stop);
        if !failed {
            tokio::task::spawn_blocking(move || {
                making.all(&chosen, &tools, &|| is_set(&ends), &mut |made| {
                    sender.blocking_send(made).is_ok()
                });
            });
        }
        let mut in_a_row = 0;
        while !failed && let Some(one) = made.recv().await {
            match one {
                Ok(ready) => {
                    if self.shared().may_begin().is_err() {
                        break;
                    }
                    let saving = Instant::now();
                    let saved = self.deps().store.chat_import(Command::Bring(ready.chat));
                    match saved.await {
                        Ok(came) => {
                            in_a_row = 0;
                            result.brought += u32::from(came);
                            result.partly += u32::from(came && ready.partly);
                        }
                        Err(error) => {
                            tracing::warn!(%error, "an older chat was not saved");
                            in_a_row += 1;
                            *left.entry(ChatImportReason::NotSaved).or_default() += 1;
                            failed = in_a_row > 1
                                || matches!(
                                    error,
                                    StoreError::DiskFull
                                        | StoreError::Closed
                                        | StoreError::Damaged(_)
                                );
                        }
                    }
                    // Whatever else is being saved goes between two chats.
                    tokio::time::sleep(rest_after(saving.elapsed())).await;
                }
                Err(reason) => *left.entry(reason).or_default() += 1,
            }
            done += 1;
            let step = ChatImportStep::Bringing {
                done,
                total,
                stopping: false,
            };
            self.import().tell(stop, step);
        }
        let rest = total - done;
        if failed && rest > 0 {
            *left.entry(ChatImportReason::NotSaved).or_default() += rest;
        } else {
            result.stopped = rest;
        }
        result.left = left
            .into_iter()
            .map(|(reason, chats)| ChatImportLeft { reason, chats })
            .collect();
        journal::entry("older_chats_brought_in")
            .count("chats", result.brought as usize)
            .count("partly", result.partly as usize)
            .count("left", (total - result.brought) as usize)
            .yes("stopped", result.stopped > 0)
            .took("ms", started.elapsed())
            .write();
        result
    }

    /// Ends what goes on. The chat in hand is finished first; what was found is forgotten.
    pub fn chat_import_stop(&self) {
        self.import().stop();
    }

    /// Takes the last visit's chats away again, but for those somebody went on with or has open.
    pub async fn chat_import_remove(
        &self,
        visit: String,
    ) -> Result<ChatImportRemoved, SessionError> {
        self.shared().may_begin()?;
        let store = &self.deps().store;
        let last = store.last_visit().await.map_err(|e| storage_error(&e))?;
        let Some(last) = last.filter(|last| last.id == visit) else {
            return Err(said("Those chats can no longer be removed together."));
        };
        let chats = store.visit_chats(visit).await;
        let (chats, all) = chats.map_err(|error| storage_error(&error))?;
        let total = count(chats.len());
        let step = ChatImportStep::Removing { done: 0, total };
        let stop = self
            .import()
            .begin(step, |now, _| {
                !matches!(
                    now,
                    ChatImportStep::Looking { .. }
                        | ChatImportStep::Bringing { .. }
                        | ChatImportStep::Removing { .. }
                )
            })
            .ok_or_else(busy)?;
        let manager = self.clone();
        // It goes on when nobody waits for the answer any more.
        let going = self.deps().rt.spawn(async move {
            let mut removed = 0;
            let mut outcome = Ok(());
            for (done, chat) in (1..).zip(chats) {
                let took = Instant::now();
                match manager.retain_chat(chat, None).await {
                    Ok(gone) => removed += u32::from(gone),
                    Err(error) => {
                        outcome = Err(error);
                        break;
                    }
                }
                manager
                    .import()
                    .tell(&stop, ChatImportStep::Removing { done, total });
                tokio::time::sleep(rest_after(took.elapsed())).await;
            }
            let store = &manager.deps().store;
            if let Err(error) = store.chat_import(Command::Tidy(last.at)).await {
                tracing::warn!(%error, "projects only older chats were in stayed");
            }
            manager.import().end(ChatImportStep::Idle);
            outcome.map(|()| ChatImportRemoved {
                removed,
                kept: all.saturating_sub(removed),
            })
        });
        going.await.map_err(|_| stopped())?
    }
}

/// Whether it waits for the person, with the same finds before them as here.
fn waits_with(looked: &Arc<Looked>, now: &ChatImportStep, latest: Option<&Arc<Looked>>) -> bool {
    matches!(now, ChatImportStep::Ready { .. })
        && latest.is_some_and(|latest| Arc::ptr_eq(latest, looked))
}
