//! A chat keeps working on its pull request until it is green (docs/until-green.md).
//!
//! The chat's actor holds the record: which pull request, the one branch Ghost may push to for it,
//! how often the agent was handed what failed (`actor/pull_request.rs`). This is the clock and the
//! hands. Every [`TICK`] it takes the chats whose time has come, a few at once, looks at their pull
//! requests with GitHub CLI and lets [`decide`] say what follows: wait, hand something to the
//! agent, or end. When the agent's turn has ended it pushes what came of it, to that branch and
//! nowhere else (`gitworkspaces/green.rs`). What was decided while the person did something counts
//! no more: the actor refuses it.
//!
//! Nothing here needs the relay, a phone or an open window. Nothing here writes on GitHub but that
//! push.

mod decide;
mod words;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use ghost_protocol::Millis;
use ghost_protocol::until_green::{ChatUntilGreen, UntilGreen, UntilGreenState};
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

use super::closing::{Of, WorkKind};
use super::{Inner, SessionError, SessionManager, Shared, actor::ChatMsg, lock};
use crate::chatstore::goes_on::{Command, Reply};
use crate::chatstore::until_green::{Watch, Watched};
use crate::gitworkspaces::GitWorkspaces;
use crate::gitworkspaces::github::{self, GitHub, Look, Named, NoAnswer, Standing};
use crate::gitworkspaces::green::{NotPushed, Ready, Stand, Target};
use decide::{LOOK, Needs, SOON, Seen, Step, Tip, decide, over, stop};
use words::flat;

/// The agent is handed what a pull request needs this often; then it is the person's.
pub(crate) const MOST_TRIES: u32 = 3;

/// How often Ghost looks for chats whose time has come.
const TICK: Duration = Duration::from_secs(15);

/// Chats worked on at once: a morning with twenty of them does not start twenty `gh` in a second.
const AT_ONCE: usize = 3;

/// Commands the agent left running are waited for this long after its turn. One that never ends (a
/// development server) does not hold the push back for good.
const BACKGROUND: Millis = 30 * 60 * 1000;

/// GitHub did not answer: the next try, each time later.
const AGAIN: [Millis; 5] = [
    60 * 1000,
    2 * 60 * 1000,
    4 * 60 * 1000,
    8 * 60 * 1000,
    15 * 60 * 1000,
];

/// GitHub says that there is no such pull request this often in a row: it is so.
const GONE: u32 = 5;

/// What the engine keeps of the chats while Ghost runs.
#[derive(Default)]
pub(crate) struct Engine {
    started: AtomicBool,
    nudge: Arc<Notify>,
    chats: Mutex<HashMap<String, Memory>>,
}

#[derive(Default)]
struct Memory {
    /// A step for it is under way.
    busy: bool,
    /// It is not looked at before this.
    next: Millis,
    seen: Seen,
    /// Answers in a row that GitHub did not give.
    misses: u32,
    /// Since when it rests but for commands its agent left running.
    background: Option<Millis>,
}

impl Engine {
    /// Something changed for this chat: the next round, which is now, takes it along.
    pub(crate) fn look_soon(&self, chat_id: &str) {
        self.remember(chat_id, |memory| memory.next = 0);
        self.nudge.notify_one();
    }

    /// What was seen of it belongs to a pull request it no longer works on, or to the last time.
    fn forget(&self, chat_id: &str) {
        self.remember(chat_id, |memory| {
            *memory = Memory {
                busy: memory.busy,
                next: memory.next,
                ..Memory::default()
            };
        });
    }

    fn remember(&self, chat_id: &str, change: impl FnOnce(&mut Memory)) {
        if let Some(memory) = lock(&self.chats).get_mut(chat_id) {
            change(memory);
        }
    }
}

/// A step for a chat, until it is dropped.
struct Busy {
    shared: Arc<Shared>,
    chat_id: String,
}

impl Drop for Busy {
    fn drop(&mut self) {
        self.shared
            .until_green
            .remember(&self.chat_id, |memory| memory.busy = false);
    }
}

/// What a chat's actor is asked about its pull request.
#[derive(Debug, Clone)]
pub(crate) enum Ask {
    /// How it stands.
    Read,
    /// The person's switch, on: work on this one.
    Keep(Box<Watch>),
    /// The switch, off.
    Off,
    /// The chat was put in the archive.
    Archived,
    /// What a look found, for the switch to say. `head`: the branch is at another commit of the
    /// chat's own now.
    Saw { says: String, head: Option<String> },
    /// Hand this to the agent: one try.
    Hand {
        prompt: String,
        /// What failed, as one word (`github::fingerprint`).
        failure: String,
        /// The reviews in it, by their ids.
        reviews: Vec<String>,
        /// No file in the folder is changed.
        clean: bool,
    },
    /// Whether what the agent did may be pushed now: nothing else happened in the chat.
    Still,
    /// The branch on GitHub is at `head` now, and the chat is told how.
    Pushed { head: String, says: String },
    /// It is over.
    End {
        state: UntilGreenState,
        says: String,
    },
}

/// Whether a chat does something.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Rest {
    /// A turn, a message that waits, a question to the person, a terminal.
    Busy,
    /// Nothing but commands its agent left running.
    Background,
    Idle,
}

/// What a chat's actor answers.
#[derive(Debug, Clone)]
pub(crate) struct Reading {
    pub(crate) watch: Option<Box<Watch>>,
    /// Which state of the record this is, for the next ask.
    pub(crate) revision: u64,
    pub(crate) rest: Rest,
    /// It did what it was asked.
    pub(crate) taken: bool,
}

/// The record as the window shows it.
pub(crate) fn shown(watch: &Watch) -> UntilGreen {
    UntilGreen {
        repository: watch.repository.clone(),
        number: watch.number,
        url: named(watch).url(),
        branch: watch.branch.clone(),
        state: watch.state,
        tries: watch.tries,
        most: MOST_TRIES,
        says: watch.says.clone(),
        updated_at: watch.updated_at,
    }
}

fn green_target(watch: &Watch) -> String {
    format!(
        "{:?}",
        (
            &watch.repository,
            watch.number,
            &watch.head_repository,
            &watch.branch,
            &watch.local_branch,
            &watch.base,
            &watch.head
        )
    )
}

fn named(watch: &Watch) -> Named {
    Named {
        repository: watch.repository.clone(),
        number: watch.number,
    }
}

fn refuse(message: impl Into<String>) -> SessionError {
    SessionError::Organization(message.into())
}

/// Why the switch cannot be set when GitHub does not answer.
fn no_answer(why: NoAnswer) -> SessionError {
    refuse(match why {
        NoAnswer::Missing => {
            "Ghost looks at pull requests with GitHub CLI, which is not installed here. Install it from cli.github.com, sign in with gh auth login, then try again."
        }
        NoAnswer::SignedOut => {
            "GitHub CLI is not signed in to GitHub. Run gh auth login in a terminal, then try again."
        }
        NoAnswer::Refused => {
            "This chat's branch has no open pull request on GitHub that your sign-in can see. Open one first."
        }
        NoAnswer::Unreachable => "GitHub did not answer. Check the network, then try again.",
    })
}

/// How the branch on GitHub stands to what Ghost knows of it and to the folder.
async fn tip(
    service: &GitWorkspaces,
    folder: &std::path::Path,
    watch: &Watch,
    stand: &Stand,
    look: &Look,
) -> Tip {
    if look.head == watch.head {
        Tip::Known
    } else if stand.head.as_ref() == Some(&look.head) {
        Tip::Ours
    } else if service.descends(folder, &watch.head, &look.head).await {
        Tip::Behind
    } else if let Some(head) = &stand.head
        && stand.branch.as_deref() == Some(watch.local_branch.as_str())
        && service.descends(folder, head, &look.head).await
    {
        Tip::Ours
    } else {
        Tip::Theirs
    }
}

/// Why nothing can be handed over in the folder as it is. The branch checked out has to be at the
/// very commit the pull request is at: what the person has not pushed is theirs to push.
fn not_ready(watch: &Watch, look: &Look, stand: &Stand) -> Option<Step> {
    let number = watch.number;
    let branch = flat(&watch.local_branch, 120);
    if stand.branch.as_deref() != Some(watch.local_branch.as_str()) {
        return Some(stop(match &stand.branch {
            Some(other) => format!(
                "This chat's folder has {} checked out now, not {branch}, so Ghost stopped working on pull request {number}. Check out {branch}, then switch it on again.",
                flat(other, 120)
            ),
            None => format!(
                "This chat's folder has no branch checked out, so Ghost stopped working on pull request {number}. Check out {branch}, then switch it on again."
            ),
        }));
    }
    if let Some(blocked) = &stand.blocked {
        return Some(stop(format!(
            "Ghost stopped working on pull request {number}: {blocked}"
        )));
    }
    (stand.head.as_ref() != Some(&look.head)).then(|| {
        stop(format!(
            "This chat's folder is not at the commit pull request {number} is at, so Ghost stopped working on it. Push or pull {branch}, then switch it on again."
        ))
    })
}

/// Why what the agent did was not pushed.
fn why_not(watch: &Watch, not: NotPushed) -> String {
    let number = watch.number;
    let branch = flat(&watch.branch, 120);
    let local = flat(&watch.local_branch, 120);
    match not {
        NotPushed::Elsewhere(Some(other)) => format!(
            "Not pushed: this chat's folder has {} checked out now, and Ghost pushes only {local}. Look the agent's work over and push it yourself.",
            flat(&other, 120)
        ),
        NotPushed::Elsewhere(None) => format!(
            "Not pushed: this chat's folder has no branch checked out now, and Ghost pushes only {local}. Look the agent's work over and push it yourself."
        ),
        NotPushed::Moved => format!(
            "Not pushed: somebody else pushed to {branch} meanwhile. The agent's work is in this chat's folder. Bring the two together, then switch it on again."
        ),
        NotPushed::Gone => format!(
            "Not pushed: {branch} is not on GitHub any more. The agent's work is in this chat's folder."
        ),
        NotPushed::Rewritten => format!(
            "Not pushed: {local} no longer holds the commits pull request {number} has, and Ghost never forces a push. The agent's work is in this chat's folder."
        ),
        NotPushed::NoRemote => format!(
            "Not pushed: no remote of this folder leads to {} alone. The agent's work is in this chat's folder.",
            flat(&watch.head_repository, 120)
        ),
        NotPushed::Private(file) => format!(
            "Not pushed: {} looks like it holds a secret. Look at it, then push {local} yourself or take the file out.",
            flat(&file, 200)
        ),
        NotPushed::Runs(file) => format!(
            "Not pushed: the agent changed {}, which decides what runs on GitHub. Look at it, then push {local} yourself.",
            flat(&file, 200)
        ),
        NotPushed::Refused(why) => {
            format!("Not pushed: {why} The agent's work is in this chat's folder.")
        }
    }
}

impl SessionManager {
    /// Ghost works on the pull requests whose switch is on, from now on and as long as it runs.
    /// The app says so once; without it (tests, the CLI) nothing happens by itself.
    pub fn work_on_pull_requests(&self) {
        if !self
            .shared()
            .until_green
            .started
            .swap(true, Ordering::AcqRel)
        {
            self.deps().rt.spawn(engine(
                Arc::downgrade(&self.inner),
                Arc::clone(&self.shared().until_green.nudge),
            ));
        }
    }

    /// The specific pull request and tip a person is asked to let a link work on.
    pub async fn review_until_green(
        &self,
        chat_id: &str,
    ) -> Result<(UntilGreen, String), SessionError> {
        let watch = self.pull_request_to_keep(chat_id).await?;
        Ok((shown(&watch), green_target(&watch)))
    }

    pub async fn keep_reviewed_until_green(
        &self,
        chat_id: &str,
        target: &str,
    ) -> Result<UntilGreen, SessionError> {
        let watch = self.pull_request_to_keep(chat_id).await?;
        if green_target(&watch) != target {
            return Err(refuse(
                "The branch or pull request has changed. Review it again.",
            ));
        }
        self.begin_watching(chat_id, watch)
            .await?
            .ok_or_else(|| refuse("Ghost could not start watching the pull request."))
    }

    /// "Keep working until it is green", for the pull request open from this chat's branch: on, or
    /// off again. Answers how it stands.
    pub async fn keep_until_green(
        &self,
        chat_id: &str,
        on: bool,
    ) -> Result<Option<UntilGreen>, SessionError> {
        if !on {
            let reading = self.ask_until_green(chat_id, Ask::Off, None).await?;
            return Ok(reading.watch.as_deref().map(shown));
        }
        let reading = self.ask_until_green(chat_id, Ask::Read, None).await?;
        if let Some(watch) = reading.watch.filter(|watch| watch.runs()) {
            return Ok(Some(shown(&watch)));
        }
        let watch = self.pull_request_to_keep(chat_id).await?;
        self.begin_watching(chat_id, watch).await
    }

    async fn begin_watching(
        &self,
        chat_id: &str,
        watch: Watch,
    ) -> Result<Option<UntilGreen>, SessionError> {
        let reading = self
            .ask_until_green(chat_id, Ask::Keep(Box::new(watch)), None)
            .await?;
        self.shared().until_green.forget(chat_id);
        self.shared().until_green.look_soon(chat_id);
        Ok(reading.watch.as_deref().map(shown))
    }

    /// The chats with a pull request they keep working on, or worked on last, the latest first.
    pub async fn chats_until_green(&self) -> Result<Vec<ChatUntilGreen>, SessionError> {
        Ok(self
            .watched_chats()
            .await?
            .into_iter()
            .map(|found| ChatUntilGreen {
                until_green: shown(&found.watch),
                chat_id: found.chat_id,
            })
            .collect())
    }

    /// Ghost does not work on for a chat in the archive, nor once it is taken out again.
    pub(super) async fn archived_chat_keeps_nothing(&self, chat_id: &str) {
        let _ = self.ask_until_green(chat_id, Ask::Archived, None).await;
    }

    pub(super) async fn ask_until_green(
        &self,
        chat_id: &str,
        ask: Ask,
        revision: Option<u64>,
    ) -> Result<Reading, SessionError> {
        self.ask(chat_id, |reply| ChatMsg::UntilGreen {
            ask: ask.clone(),
            revision,
            reply,
        })
        .await
    }

    async fn watched_chats(&self) -> Result<Vec<Watched>, SessionError> {
        match self.deps().store.goes_on(Command::PullRequests).await {
            Ok(Reply::PullRequests(watched)) => Ok(watched),
            Ok(_) => Ok(Vec::new()),
            Err(error) => Err(super::actor::storage_error(&error)),
        }
    }

    /// The pull request the switch is set on, with everything the push is held to later. What
    /// would make Ghost push something the person has not seen, or somewhere they did not mean, is
    /// refused here already.
    async fn pull_request_to_keep(&self, chat_id: &str) -> Result<Watch, SessionError> {
        let chat = self.chat_record(chat_id).await?;
        if chat.agent_host != ghost_protocol::agents::AgentHost::Native {
            return Err(refuse(
                "Ghost can keep working on the pull request of a chat that runs on this computer itself.",
            ));
        }
        if matches!(
            self.deps()
                .store
                .goes_on(Command::Archived(chat_id.to_owned()))
                .await,
            Ok(Reply::Archived(true))
        ) {
            return Err(refuse("Take this chat out of the archive first."));
        }
        let service = self.worktrees()?;
        let github = service
            .github()
            .await
            .ok_or_else(|| no_answer(NoAnswer::Missing))?;
        let named = github::of_folder(&*github, &chat.folder)
            .await
            .map_err(no_answer)?;
        let look = github::look(&*github, &chat.folder, &named)
            .await
            .map_err(no_answer)?;
        let number = named.number;
        if look.standing != Standing::Open {
            return Err(refuse(format!(
                "Pull request {number} is not open any more."
            )));
        }
        let Some(head_repository) = look.head_repository.clone() else {
            return Err(refuse(format!(
                "The repository pull request {number} comes from is gone."
            )));
        };
        if look.from_main {
            return Err(refuse(format!(
                "Pull request {number} comes from {}, the repository's main branch. Ghost does not push there by itself.",
                flat(&look.branch, 120)
            )));
        }
        let stand = service
            .stand(&chat.folder)
            .await
            .map_err(|error| refuse(error.to_string()))?;
        let Some(local_branch) = stand.branch.clone() else {
            return Err(refuse(
                "This chat's folder has no branch checked out. Check out the pull request's branch first.",
            ));
        };
        if let Some(blocked) = stand.blocked {
            return Err(refuse(blocked));
        }
        if stand.head.as_ref() != Some(&look.head) {
            return Err(refuse(format!(
                "This chat's folder is not at the commit pull request {number} is at. Push or pull {} first.",
                flat(&local_branch, 120)
            )));
        }
        let now = self.shared().now();
        let watch = Watch {
            repository: named.repository,
            number,
            head_repository,
            branch: look.branch,
            local_branch,
            base: look.base,
            head: look.head,
            state: UntilGreenState::Watching,
            tries: 0,
            failure: None,
            answered: Vec::new(),
            handed: Vec::new(),
            handed_at: 0,
            clean: false,
            finished: false,
            says: None,
            set_at: now,
            updated_at: now,
        };
        let other = self.watched_chats().await?.into_iter().find(|found| {
            found.chat_id != chat_id
                && !found.archived
                && found.watch.runs()
                && found.watch.number == watch.number
                && found
                    .watch
                    .repository
                    .eq_ignore_ascii_case(&watch.repository)
        });
        if let Some(other) = other {
            let name = self.chat_names(vec![other.chat_id]).await.join(", ");
            return Err(refuse(format!(
                "{name} already works on pull request {number}. Switch it off there first."
            )));
        }
        Ok(watch)
    }

    /// One round: a step for each chat whose time has come, a few at a time, those that waited
    /// longest first.
    pub(crate) async fn work_on_pull_requests_now(&self) -> Vec<JoinHandle<()>> {
        let mut watched = match self.watched_chats().await {
            Ok(watched) => watched,
            Err(error) => {
                tracing::warn!(%error, "could not read which chats keep working on a pull request");
                return Vec::new();
            }
        };
        watched.retain(|found| found.watch.runs());
        let shared = self.shared();
        let now = shared.now();
        let mut due = Vec::new();
        {
            let mut chats = lock(&shared.until_green.chats);
            chats.retain(|id, memory| {
                memory.busy || watched.iter().any(|found| &found.chat_id == id)
            });
            let mut room = AT_ONCE.saturating_sub(chats.values().filter(|chat| chat.busy).count());
            watched.sort_by_key(|found| chats.get(&found.chat_id).map_or(0, |chat| chat.next));
            for found in watched {
                let memory = chats.entry(found.chat_id.clone()).or_default();
                if room == 0 || memory.busy || memory.next > now {
                    continue;
                }
                memory.busy = true;
                room -= 1;
                due.push((
                    found.archived,
                    Busy {
                        shared: Arc::clone(shared),
                        chat_id: found.chat_id,
                    },
                ));
            }
        }
        due.into_iter()
            .map(|(archived, busy)| {
                let manager = self.clone();
                self.deps().rt.spawn(async move {
                    if archived {
                        manager.archived_chat_keeps_nothing(&busy.chat_id).await;
                    } else if let Err(error) = manager.step(&busy.chat_id).await {
                        tracing::warn!(chat_id = %busy.chat_id, %error, "could not work on a chat's pull request");
                        manager.later(&busy.chat_id, SOON);
                    }
                    drop(busy);
                })
            })
            .collect()
    }

    fn later(&self, chat_id: &str, by: Millis) {
        let next = self.shared().now().saturating_add(by);
        self.shared()
            .until_green
            .remember(chat_id, |memory| memory.next = next);
    }

    /// Whether what the agent did can be looked at, or something handed to it: the chat rests, and
    /// commands its agent left running had their time.
    fn rests(&self, chat_id: &str, rest: Rest) -> bool {
        let now = self.shared().now();
        let mut rests = rest == Rest::Idle;
        self.shared().until_green.remember(chat_id, |memory| {
            if rest == Rest::Background {
                let since = *memory.background.get_or_insert(now);
                rests = now.saturating_sub(since) >= BACKGROUND;
            } else {
                memory.background = None;
            }
        });
        rests
    }

    /// What there is to do for one chat now.
    async fn step(&self, chat_id: &str) -> Result<(), SessionError> {
        // Said before it is read: a turn that ends from here on calls for a step of its own.
        self.later(chat_id, LOOK);
        let reading = self.ask_until_green(chat_id, Ask::Read, None).await?;
        let Some(watch) = reading.watch.as_deref().filter(|watch| watch.runs()) else {
            return Ok(());
        };
        match watch.state {
            UntilGreenState::Working if watch.finished => {
                self.finish_fix(chat_id, watch, &reading).await
            }
            // The agent works, or its message waits.
            UntilGreenState::Working => Ok(()),
            _ => self.look_at(chat_id, watch, &reading).await,
        }
    }

    async fn end(&self, chat_id: &str, revision: u64, step: Step) -> Result<(), SessionError> {
        if let Step::End { state, says } = step {
            self.ask_until_green(chat_id, Ask::End { state, says }, Some(revision))
                .await?;
        }
        Ok(())
    }

    /// GitHub did not say. It is asked again, each time later, and the switch says why it waits.
    async fn missed(
        &self,
        chat_id: &str,
        watch: &Watch,
        revision: u64,
        why: NoAnswer,
    ) -> Result<(), SessionError> {
        let mut misses = 0;
        self.shared().until_green.remember(chat_id, |memory| {
            memory.misses = memory.misses.saturating_add(1);
            misses = memory.misses;
        });
        let at = usize::try_from(misses.saturating_sub(1)).unwrap_or(usize::MAX);
        self.later(chat_id, AGAIN[at.min(AGAIN.len() - 1)]);
        let number = watch.number;
        let says = match why {
            NoAnswer::Refused if misses >= GONE => {
                return self
                    .end(
                        chat_id,
                        revision,
                        stop(format!(
                            "GitHub no longer shows pull request {number} to your sign-in, so Ghost stopped working on it."
                        )),
                    )
                    .await;
            }
            // Once is nothing to speak of.
            NoAnswer::Refused | NoAnswer::Unreachable if misses < 2 => return Ok(()),
            NoAnswer::Refused | NoAnswer::Unreachable => {
                "GitHub does not answer. Ghost tries again."
            }
            NoAnswer::Missing => {
                "GitHub CLI is not installed any more. Ghost looks again once it is."
            }
            NoAnswer::SignedOut => {
                "GitHub CLI is signed out. Run gh auth login in a terminal, and Ghost looks again."
            }
        };
        // While the agent's work waits to be pushed the switch says that it works.
        if watch.state == UntilGreenState::Watching && watch.says.as_deref() != Some(says) {
            self.ask_until_green(
                chat_id,
                Ask::Saw {
                    says: says.into(),
                    head: None,
                },
                Some(revision),
            )
            .await?;
        }
        Ok(())
    }

    /// Looks at the pull request, and does what follows from it.
    async fn look_at(
        &self,
        chat_id: &str,
        watch: &Watch,
        reading: &Reading,
    ) -> Result<(), SessionError> {
        let service = self.worktrees()?;
        let folder = self.chat_record(chat_id).await?.folder;
        let Some(github) = service.github().await else {
            return self
                .missed(chat_id, watch, reading.revision, NoAnswer::Missing)
                .await;
        };
        let look = match github::look(&*github, &folder, &named(watch)).await {
            Ok(look) => look,
            Err(why) => return self.missed(chat_id, watch, reading.revision, why).await,
        };
        // The folder may be gone, on a drive that is away, or Git may be slow: asked again later.
        let stand = service
            .stand(&folder)
            .await
            .map_err(|error| refuse(error.to_string()))?;
        let tip = tip(&service, &folder, watch, &stand, &look).await;
        let now = self.shared().now();
        let mut step = Step::Wait {
            says: watch.says.clone().unwrap_or_default(),
            again: LOOK,
        };
        self.shared().until_green.remember(chat_id, |memory| {
            memory.misses = 0;
            step = decide(&look, watch, tip, &mut memory.seen, now);
        });
        let head = (tip == Tip::Ours).then(|| look.head.clone());
        match step {
            Step::Wait { says, again } => {
                self.later(chat_id, again);
                self.saw(chat_id, watch, reading.revision, says, head)
                    .await
                    .map(|_| ())
            }
            Step::Hand(needs) => {
                if let Some(step) = not_ready(watch, &look, &stand) {
                    return self.end(chat_id, reading.revision, step).await;
                }
                let free = self.rests(chat_id, reading.rest);
                let mut says = words::sentence(&needs.said(look.checks.len(), &look.base));
                says.push_str(if free {
                    "."
                } else {
                    ". The agent gets it once this chat is free."
                });
                let revision = self
                    .saw(chat_id, watch, reading.revision, says, head)
                    .await?;
                self.later(chat_id, SOON);
                match revision {
                    Some(revision) if free => {
                        self.hand_over(
                            chat_id,
                            watch,
                            revision,
                            (&service, &*github, &folder),
                            &look,
                            &stand,
                            &needs,
                        )
                        .await
                    }
                    _ => Ok(()),
                }
            }
            step @ Step::End { .. } => self.end(chat_id, reading.revision, step).await,
        }
    }

    /// The switch says what was seen. Answers the record's state after it; `None`: the chat went
    /// on meanwhile, and what was seen counts no more.
    async fn saw(
        &self,
        chat_id: &str,
        watch: &Watch,
        revision: u64,
        says: String,
        head: Option<String>,
    ) -> Result<Option<u64>, SessionError> {
        if watch.says.as_deref() == Some(says.as_str()) && head.is_none() {
            return Ok(Some(revision));
        }
        let reading = self
            .ask_until_green(chat_id, Ask::Saw { says, head }, Some(revision))
            .await?;
        Ok(reading.taken.then_some(reading.revision))
    }

    /// Collects what failed and hands it to the agent, unless it is what the agent had last time.
    #[allow(
        clippy::too_many_arguments,
        reason = "one step, cut in two for reading"
    )]
    async fn hand_over(
        &self,
        chat_id: &str,
        watch: &Watch,
        revision: u64,
        (service, github, folder): (&GitWorkspaces, &dyn GitHub, &std::path::Path),
        look: &Look,
        stand: &Stand,
        needs: &Needs,
    ) -> Result<(), SessionError> {
        let named = named(watch);
        let bytes = words::log_bytes(needs.failed.len());
        let mut logs = Vec::new();
        for check in needs.failed.iter().take(words::MOST_LOGS) {
            logs.push(match check.job {
                Some(job) => github::log(github, folder, &named, job, bytes).await,
                None => None,
            });
        }
        let reviews: Vec<String> = needs
            .asks
            .iter()
            .take(words::MOST_REVIEWS)
            .map(|review| review.id.clone())
            .collect();
        let mut parts: Vec<String> = needs
            .failed
            .iter()
            .enumerate()
            .map(|(index, check)| {
                let said = logs
                    .get(index)
                    .and_then(Option::as_ref)
                    .unwrap_or(&check.says);
                format!("{}\n{said}", check.name)
            })
            .collect();
        parts.sort();
        parts.extend(reviews.iter().map(|review| format!("review {review}")));
        if needs.conflict {
            parts.push(format!("conflict {}", look.base_head));
        }
        let failure = github::fingerprint(&parts);
        if watch.failure.as_ref() == Some(&failure) {
            return self
                .end(
                    chat_id,
                    revision,
                    stop(format!(
                        "Pull request {} fails as it did before the agent's last try, so Ghost stopped working on it. It is yours again.",
                        watch.number
                    )),
                )
                .await;
        }
        let base = if needs.conflict {
            service
                .fetch_base(github, folder, &watch.repository, &look.base)
                .await
        } else {
            None
        };
        let prompt = words::prompt(&words::Hand {
            watch,
            look,
            needs,
            logs: &logs,
            base: base.as_deref(),
            clean: stand.clean,
            attempt: watch.tries.saturating_add(1),
        });
        let reading = self
            .ask_until_green(
                chat_id,
                Ask::Hand {
                    prompt,
                    failure,
                    reviews,
                    clean: stand.clean,
                },
                Some(revision),
            )
            .await?;
        if reading.taken {
            self.shared().until_green.forget(chat_id);
        }
        Ok(())
    }

    /// The agent's turn on it has ended: what it did goes to the pull request's branch.
    async fn finish_fix(
        &self,
        chat_id: &str,
        watch: &Watch,
        reading: &Reading,
    ) -> Result<(), SessionError> {
        let revision = reading.revision;
        // Whatever keeps it back here is over soon: the next round asks again.
        self.later(chat_id, 0);
        if !self.rests(chat_id, reading.rest) {
            return Ok(());
        }
        // From here on Ghost does not close before this is through.
        let work = self.begin(WorkKind::Push, Of::Chat(chat_id.to_owned()))?;
        let (_organization, chat) = self.hold_git_chat(chat_id).await?;
        let folder = chat.folder;
        // Nobody works in the folder while it is looked at. Another agent there comes first.
        let _reservations = match self.hold_quiet(&work, vec![folder.clone()]).await {
            Ok(held) => held,
            Err(SessionError::FolderBusy { .. }) => return Ok(()),
            Err(error) => return Err(error),
        };
        let service = self.worktrees()?;
        let Some(github) = service.github().await else {
            return self
                .missed(chat_id, watch, revision, NoAnswer::Missing)
                .await;
        };
        let look = match github::look(&*github, &folder, &named(watch)).await {
            Ok(look) => look,
            Err(why) => return self.missed(chat_id, watch, revision, why).await,
        };
        self.shared()
            .until_green
            .remember(chat_id, |memory| memory.misses = 0);
        if let Some(step) = over(&look, watch) {
            return self.end(chat_id, revision, step).await;
        }
        if self
            .another_worked_there(chat_id, &folder, watch.handed_at)
            .await?
        {
            return self
                .end(
                    chat_id,
                    revision,
                    stop(format!(
                        "Not pushed: another chat worked in this folder meanwhile, and Ghost cannot tell whose changes are whose. Look them over, push {}, then switch it on again.",
                        flat(&watch.local_branch, 120)
                    )),
                )
                .await;
        }
        match self
            .push_what_came_of_it(
                chat_id,
                watch,
                revision,
                (&service, &*github, &folder),
                &look,
            )
            .await?
        {
            Ok(Some((head, says))) => {
                self.ask_until_green(chat_id, Ask::Pushed { head, says }, None)
                    .await?;
                self.shared().until_green.forget(chat_id);
                self.later(chat_id, SOON);
                Ok(())
            }
            Ok(None) => Ok(()),
            Err(says) => self.end(chat_id, revision, stop(says)).await,
        }
    }

    /// Whether another chat of the same folder had a turn after `since`.
    async fn another_worked_there(
        &self,
        chat_id: &str,
        folder: &std::path::Path,
        since: Millis,
    ) -> Result<bool, SessionError> {
        let (_, chats) = self.chats_in(vec![folder.to_owned()]).await?;
        for other in chats.iter().filter(|other| *other != chat_id) {
            if self.chat_record(other).await?.updated_at > since {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Commits what the agent left, if it may, and pushes. The commit GitHub has afterwards with
    /// what the chat is told; nothing, when the chat went on meanwhile; or why not, in a sentence.
    async fn push_what_came_of_it(
        &self,
        chat_id: &str,
        watch: &Watch,
        revision: u64,
        (service, github, folder): (&GitWorkspaces, &dyn GitHub, &std::path::Path),
        look: &Look,
    ) -> Result<Result<Option<(String, String)>, String>, SessionError> {
        let number = watch.number;
        let branch = flat(&watch.branch, 120);
        let target = Target {
            repository: watch.head_repository.clone(),
            branch: watch.branch.clone(),
            local: watch.local_branch.clone(),
            head: watch.head.clone(),
        };
        let stand = service
            .stand(folder)
            .await
            .map_err(|error| refuse(error.to_string()))?;
        let still = stand.head.as_ref() == Some(&watch.head);
        if still && !stand.clean {
            if !watch.clean {
                return Ok(Err(format!(
                    "The agent committed nothing, and this folder had changed files before its turn, so Ghost cannot tell which are its own. Commit what belongs to pull request {number}, push it, then switch it on again."
                )));
            }
            if !self.still(chat_id, revision).await? {
                return Ok(Ok(None));
            }
            if let Err(not) = service
                .commit_left(
                    folder,
                    &watch.local_branch,
                    words::commit_message(look),
                    &look.files,
                )
                .await
            {
                return Ok(Err(why_not(watch, not)));
            }
        }
        let fix = match service
            .ready_to_push(github, folder, &target, &look.files)
            .await
        {
            Ok(Ready::Push(fix)) => fix,
            Ok(Ready::There(head)) => {
                return Ok(Ok(Some((
                    head,
                    format!(
                        "The agent pushed its work to {branch} itself. Ghost looks at pull request {number} again in a moment."
                    ),
                ))));
            }
            Ok(Ready::Nothing) => {
                return Ok(Err(format!(
                    "The agent changed nothing for pull request {number}, so Ghost stopped working on it. Its answer says why. It is yours again."
                )));
            }
            Err(not) => return Ok(Err(why_not(watch, not))),
        };
        // The last look before something leaves this computer: the person may have written, stopped
        // the agent or switched it off since.
        if !self.still(chat_id, revision).await? {
            return Ok(Ok(None));
        }
        let head = fix.head.clone();
        Ok(match service.push_fix(fix).await {
            Ok(()) => Ok(Some((
                head,
                format!(
                    "Pushed to {branch}. Ghost looks at pull request {number} again in a moment."
                ),
            ))),
            Err(not) => Err(why_not(watch, not)),
        })
    }

    async fn still(&self, chat_id: &str, revision: u64) -> Result<bool, SessionError> {
        self.ask_until_green(chat_id, Ask::Still, Some(revision))
            .await
            .map(|reading| reading.taken)
    }
}

async fn engine(manager: Weak<Inner>, nudge: Arc<Notify>) {
    let mut tick = tokio::time::interval(TICK);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            () = nudge.notified() => {}
        }
        let Some(inner) = manager.upgrade() else {
            return;
        };
        let manager = SessionManager { inner };
        if manager.shared().is_shutting_down() {
            return;
        }
        // While Ghost closes nothing new begins.
        if !manager.shared().live.closing_now() {
            drop(manager.work_on_pull_requests_now().await);
        }
    }
}
