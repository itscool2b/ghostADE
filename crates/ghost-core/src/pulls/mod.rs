//! The pull requests and issues of the person's projects (docs/pull-requests.md).
//!
//! GitHub is asked through GitHub CLI as the person signed it in, Linear with a key they gave.
//! Nothing happens here by itself: a round of questions begins when the page asks for one, goes
//! through a few repositories at a time, can be stopped, and ends. What was learned is kept, so
//! the page never waits for the net to show something.
//!
//! What issues and pull requests say is other people's text. It is cut and cleaned when it
//! arrives ([`words`]), sorted by facts and never by words ([`sort`]), and given to an agent only
//! as a marked quote with its source ([`quote`]). Names and numbers are checked by their shape
//! before they are used for anything ([`shape`]).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use futures::stream::{self, StreamExt as _};
use ghost_process::{EnvResolver, LeftoverRegistry};
use ghost_protocol::Millis;
use ghost_protocol::pulls::{
    AskProblem, Asking, IssuePick, IssueRow, IssueSearch, IssuesPage, LinearState, PullsChanged,
    PullsPage, PullsTab,
};
use tokio::sync::broadcast;
use tokio::task::AbortHandle;

use crate::agent_accounts::TokenVault;

mod facts;
mod github;
mod kept;
mod linear;
pub(crate) mod places;
pub(crate) mod quote;
pub(crate) mod shape;
mod sort;
pub(crate) mod trouble;
pub(crate) mod view;
mod words;

pub(crate) use words::line;

use facts::{Detail, Listed, State};
use github::Gh;
use kept::{Kept, KeptLinear};
use linear::{LinearApi, LinearKey};
use quote::Thread;
use shape::Repository;
use trouble::Trouble;
use view::{Asked, ChatFacts, ProjectPlace};

/// How many repositories are asked at once.
const AT_ONCE: usize = 3;
/// A page asks again by itself only when the last answers are older than this.
const FRESH: Millis = 20 * 1000;
/// What takes GitHub long to say is asked again by itself after this, unless it is still moving.
const SETTLED: Millis = 10 * 60 * 1000;
/// GitHub gives a person so many questions an hour for everything they use it with. Ghost stops
/// asking by itself while this many are left.
const LEAVE: u32 = 500;
/// How long what somebody read of an issue is what an agent is given of it.
const READ: Duration = Duration::from_secs(5 * 60);
/// How long an answer about one branch counts, while New chat is being filled in.
const STANDS: Duration = Duration::from_secs(60);
/// After so many repositories in a row without an answer in time, the round ends.
const SLOW_IN_A_ROW: usize = 3;

struct Round {
    id: u64,
    stop: AbortHandle,
    done: u32,
    of: u32,
}

#[derive(Default)]
struct Half {
    round: Option<Round>,
    problem: Option<AskProblem>,
    /// When a round last came to its end, and which projects it asked about.
    ended: Option<(Millis, Option<String>)>,
}

#[derive(Default)]
struct Known {
    kept: Kept,
    pulls: Half,
    issues: Half,
    linear_problem: Option<AskProblem>,
    /// How many issues of Linear's the person wants listed.
    linear_most: u32,
    threads: HashMap<String, (Instant, Thread)>,
    branches: HashMap<(String, u32), (Instant, PullBranch)>,
    rounds: u64,
}

impl Known {
    fn half(&mut self, tab: PullsTab) -> &mut Half {
        match tab {
            PullsTab::Pulls => &mut self.pulls,
            PullsTab::Issues => &mut self.issues,
        }
    }
}

/// Everything the page of pull requests and issues knows and asks.
pub struct Pulls {
    gh: Arc<dyn Gh>,
    linear: Arc<dyn LinearApi>,
    keys: Arc<LinearKey>,
    file: PathBuf,
    /// The file is read once, when the page is first opened.
    read: tokio::sync::OnceCell<()>,
    writing: tokio::sync::Mutex<()>,
    known: Mutex<Known>,
    changes: broadcast::Sender<PullsChanged>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What a round is asked to do.
#[derive(Debug, Clone, Default)]
pub(crate) struct Want {
    pub(crate) projects: Vec<ProjectPlace>,
    /// Branches a chat here is on: `owner/repository` in lower case, and the branch.
    pub(crate) branches: HashSet<(String, String)>,
    /// Only this project's repositories.
    pub(crate) project: Option<String>,
    /// The person asked for it, just now.
    pub(crate) by_hand: bool,
}

impl Pulls {
    /// The service of the profile in `profile_dir`. `vault` is `Err` with the reason when this
    /// device cannot keep a key.
    pub fn open(
        profile_dir: &Path,
        env: Arc<EnvResolver>,
        registry: Arc<LeftoverRegistry>,
        vault: Result<Arc<dyn TokenVault>, String>,
    ) -> Arc<Self> {
        Self::with(
            profile_dir,
            Arc::new(github::GhProgram::new(env, registry, profile_dir.into())),
            Arc::new(linear::LinearHttp::new()),
            vault,
        )
    }

    fn with(
        profile_dir: &Path,
        gh: Arc<dyn Gh>,
        linear: Arc<dyn LinearApi>,
        vault: Result<Arc<dyn TokenVault>, String>,
    ) -> Arc<Self> {
        Arc::new(Self {
            gh,
            linear,
            keys: Arc::new(LinearKey::open(profile_dir, vault)),
            file: Kept::path(profile_dir),
            read: tokio::sync::OnceCell::new(),
            writing: tokio::sync::Mutex::new(()),
            known: Mutex::new(Known {
                linear_most: linear::AT_ONCE,
                ..Known::default()
            }),
            changes: broadcast::channel(64).0,
        })
    }

    /// Says when more is known than before.
    pub fn changes(&self) -> broadcast::Receiver<PullsChanged> {
        self.changes.subscribe()
    }

    /// The entry of this profile's Linear key in secure storage, for removing it with the folder.
    pub(crate) fn stored_id(profile_dir: &Path) -> Option<String> {
        LinearKey::stored_id(profile_dir)
    }

    fn say(&self, tab: PullsTab) {
        let _ = self.changes.send(PullsChanged { tab });
    }

    /// Reads what was kept, the first time anybody wants to know.
    async fn ready(&self) {
        self.read
            .get_or_init(|| async {
                let file = self.file.clone();
                let kept = tokio::task::spawn_blocking(move || Kept::read(&file))
                    .await
                    .unwrap_or_default();
                lock(&self.known).kept = kept;
            })
            .await;
    }

    async fn keep(&self) {
        // One at a time, and each writes what is known when its turn comes: an older state never
        // lands on a newer one.
        let _turn = self.writing.lock().await;
        let (kept, file) = (lock(&self.known).kept.clone(), self.file.clone());
        let written = tokio::task::spawn_blocking(move || kept.write(&file)).await;
        if let Ok(Err(error)) = written {
            tracing::warn!(%error, "the page of pull requests could not be kept");
        }
    }

    fn asked(&self, known: &mut Known, tab: PullsTab) -> Asked {
        let half = known.half(tab);
        Asked {
            problem: half.problem.clone(),
            asking: half.round.as_ref().map(|round| Asking {
                done: round.done,
                of: round.of,
            }),
        }
    }

    pub(crate) async fn pulls_page(
        &self,
        projects: &[ProjectPlace],
        chats: &[ChatFacts],
    ) -> PullsPage {
        self.ready().await;
        let mut known = lock(&self.known);
        let asked = self.asked(&mut known, PullsTab::Pulls);
        view::pulls_page(
            &known.kept,
            projects,
            chats,
            asked,
            crate::time::now_millis(),
        )
    }

    pub(crate) async fn issues_page(
        &self,
        projects: &[ProjectPlace],
        chats: &[ChatFacts],
    ) -> IssuesPage {
        self.ready().await;
        let record = self.record().await;
        let mut known = lock(&self.known);
        let asked = self.asked(&mut known, PullsTab::Issues);
        let state = LinearState {
            workspace: record.as_ref().map(|record| record.workspace.clone()),
            person: record.as_ref().map(|record| record.person.clone()),
            team: record.as_ref().and_then(|record| record.team.clone()),
            problem: known.linear_problem.clone().filter(|_| record.is_some()),
            unavailable: self.keys.unavailable(),
            ..LinearState::default()
        };
        view::issues_page(
            &known.kept,
            projects,
            chats,
            asked,
            state,
            record.as_ref().map(|record| record.address.as_str()),
        )
    }

    async fn record(&self) -> Option<linear::KeyRecord> {
        let keys = Arc::clone(&self.keys);
        tokio::task::spawn_blocking(move || keys.record())
            .await
            .ok()
            .flatten()
    }

    /// Begins a round of questions, unless one is under way or the last answers are fresh.
    pub(crate) async fn refresh(self: &Arc<Self>, tab: PullsTab, want: Want) {
        self.ready().await;
        let mut repositories: Vec<Repository> = view::repositories(&want.projects)
            .into_iter()
            .filter(|(_, ids)| {
                want.project
                    .as_ref()
                    .is_none_or(|project| ids.contains(project))
            })
            .map(|(repository, _)| repository)
            .collect();
        let now = crate::time::now_millis();
        let mut known = lock(&self.known);
        let known = &mut *known;
        // Those that never answered come first, then those that answered longest ago: a round
        // that was stopped goes on where it was.
        repositories.sort_by_key(|repository| {
            let key = repository.key();
            match tab {
                PullsTab::Pulls => known.kept.pulls.get(key).and_then(|listed| listed.asked_at),
                PullsTab::Issues => known
                    .kept
                    .issues
                    .get(key)
                    .and_then(|listed| listed.asked_at),
            }
        });
        let half = known.half(tab);
        if half.round.is_some() {
            return;
        }
        if !want.by_hand {
            let fresh = half.ended.as_ref().is_some_and(|(at, project)| {
                now - at < FRESH && (project.is_none() || *project == want.project)
            });
            let paused = half
                .problem
                .as_ref()
                .and_then(|problem| problem.until)
                .is_some_and(|until| until > now);
            if fresh || paused {
                return;
            }
        }
        known.rounds += 1;
        let id = known.rounds;
        let of = repositories.len() as u32 + 1;
        let this = Arc::clone(self);
        // The task waits for the lock held here, so it cannot end before it is written down.
        let task = tokio::spawn(async move {
            match tab {
                PullsTab::Pulls => this.ask_pulls(id, repositories, want).await,
                PullsTab::Issues => this.ask_issues(id, repositories, want).await,
            }
        });
        known.half(tab).round = Some(Round {
            id,
            stop: task.abort_handle(),
            done: 0,
            of,
        });
        self.say(tab);
    }

    /// Ends the round under way; what it learned so far stays.
    pub(crate) async fn stop(&self, tab: PullsTab) {
        let stopped = lock(&self.known).half(tab).round.take();
        if let Some(round) = stopped {
            round.stop.abort();
            self.say(tab);
            self.keep().await;
        }
    }

    /// Writes something down for a round that is still wanted, and says so to the page.
    fn note(&self, tab: PullsTab, id: u64, what: impl FnOnce(&mut Known)) -> bool {
        let mut known = lock(&self.known);
        if known.half(tab).round.as_ref().map(|round| round.id) != Some(id) {
            return false;
        }
        what(&mut known);
        drop(known);
        self.say(tab);
        true
    }

    fn step(known: &mut Known, tab: PullsTab) {
        if let Some(round) = &mut known.half(tab).round {
            round.done = (round.done + 1).min(round.of);
        }
    }

    async fn finish(
        &self,
        tab: PullsTab,
        id: u64,
        project: Option<String>,
        problem: Option<AskProblem>,
    ) {
        let ended = self.note(tab, id, |known| {
            let half = known.half(tab);
            half.round = None;
            half.problem = problem;
            half.ended = Some((crate::time::now_millis(), project));
        });
        if ended {
            self.keep().await;
        }
    }

    async fn ask(
        &self,
        question: serde_json::Value,
        by_hand: bool,
    ) -> Result<github::Reply, Trouble> {
        let reply = github::ask(self.gh.as_ref(), &question).await?;
        if !by_hand && reply.left.is_some_and(|left| left < LEAVE) {
            return Err(Trouble::RateLimited(reply.resets));
        }
        Ok(reply)
    }

    async fn ask_pulls(self: Arc<Self>, id: u64, repositories: Vec<Repository>, want: Want) {
        const TAB: PullsTab = PullsTab::Pulls;
        let project = want.project.clone();
        if repositories.is_empty() {
            return self.finish(TAB, id, project, None).await;
        }
        let wanted: HashSet<String> = view::repositories(&want.projects)
            .iter()
            .map(|(repository, _)| repository.key().to_owned())
            .collect();
        // One question about everything of the person's comes first. It says who is to review
        // what, and when GitHub cannot be asked at all, only one ask has found that out.
        match self.ask(github::mine(), want.by_hand).await {
            Err(trouble) if trouble.everywhere() => {
                return self
                    .finish(TAB, id, project, Some(trouble.github(None)))
                    .await;
            }
            // The repositories may still answer; what was known of one's own stays.
            Err(_) => {}
            Ok(reply) => {
                let found = facts::mine(&reply.data);
                self.note(TAB, id, |known| {
                    known.kept.only(|key| wanted.contains(key));
                    let before = std::mem::take(&mut known.kept.mine);
                    known.kept.mine = found
                        .into_iter()
                        .map(|mut mine| {
                            if let Some(old) = before.iter().find(|old| old.pull.id == mine.pull.id)
                            {
                                mine.pull.detail = old.pull.detail.clone();
                            }
                            mine
                        })
                        .collect();
                    Self::step(known, TAB);
                });
            }
        }
        let want = &want;
        let this = &self;
        let mut slow = 0;
        let mut rounds = stream::iter(repositories)
            .map(|repository| async move { this.ask_repository(id, &repository, want).await })
            .buffer_unordered(AT_ONCE);
        let mut problem = None;
        while let Some(result) = rounds.next().await {
            self.note(TAB, id, |known| Self::step(known, TAB));
            match result {
                Ok(()) => slow = 0,
                Err(trouble) => {
                    slow += usize::from(trouble == Trouble::TooSlow);
                    if trouble.everywhere() {
                        problem = Some(trouble.github(None));
                        break;
                    }
                    if slow >= SLOW_IN_A_ROW {
                        problem = Some(Trouble::Offline.github(None));
                        break;
                    }
                }
            }
        }
        // Ends the asks still under way, and their programs with them.
        drop(rounds);
        if problem.is_none() {
            problem = self
                .ask_elsewhere(id, want)
                .await
                .err()
                .map(|trouble| trouble.github(None));
        }
        self.finish(TAB, id, project, problem).await;
    }

    /// One repository: its list, then what takes GitHub longer to say, a few at a time.
    async fn ask_repository(
        &self,
        id: u64,
        repository: &Repository,
        want: &Want,
    ) -> Result<(), Trouble> {
        const TAB: PullsTab = PullsTab::Pulls;
        let said = match self.ask(github::pulls(repository), want.by_hand).await {
            Ok(reply) => facts::listed_pulls(&reply.data, crate::time::now_millis())
                .ok_or_else(|| reply.trouble()),
            Err(trouble) => Err(trouble),
        };
        let mut listed = match said {
            Ok(listed) => listed,
            Err(trouble) => {
                if !trouble.everywhere() {
                    let problem = trouble.github(Some(repository));
                    self.note(TAB, id, |known| {
                        known
                            .kept
                            .pulls
                            .entry(repository.key().into())
                            .or_insert_with(|| Listed::nothing(repository))
                            .problem = Some(problem);
                    });
                }
                return Err(trouble);
            }
        };
        let now = crate::time::now_millis();
        let asked: HashSet<String> = {
            let known = lock(&self.known);
            if let Some(before) = known.kept.pulls.get(repository.key()) {
                for pull in &mut listed.rows {
                    pull.detail = before
                        .rows
                        .iter()
                        .find(|old| old.id == pull.id)
                        .and_then(|old| old.detail.clone());
                }
            }
            known
                .kept
                .mine
                .iter()
                .filter(|mine| mine.asked)
                .map(|mine| mine.pull.id.clone())
                .collect()
        };
        // What decides whether it waits for the person is asked first.
        let theirs = |pull: &facts::Pull| {
            !(pull.authored
                || listed.owned
                || asked.contains(&pull.id)
                || pull
                    .home
                    .as_deref()
                    .and_then(Repository::parse)
                    .is_some_and(|home| {
                        want.branches
                            .contains(&(home.key().to_owned(), pull.branch.clone()))
                    }))
        };
        let mut wanted: Vec<(bool, String)> = listed
            .rows
            .iter()
            .filter(|pull| pull.state == State::Open)
            .filter(|pull| match &pull.detail {
                Some(detail) if detail.head == pull.head => {
                    let moving = detail.checks.running > 0 || detail.merge == facts::Merge::Unknown;
                    want.by_hand || now - detail.asked_at > SETTLED || (moving && !theirs(pull))
                        // Something was said or done since.
                        || pull.updated_at > detail.asked_at
                }
                _ => true,
            })
            .map(|pull| (theirs(pull), pull.id.clone()))
            .collect();
        wanted.sort_by_key(|(theirs, _)| *theirs);
        let weighty = wanted.iter().filter(|(theirs, _)| !theirs).count();
        let ids: Vec<String> = wanted.into_iter().map(|(_, id)| id).collect();
        let key = repository.key().to_owned();
        let store = |listed: &Listed<facts::Pull>| {
            let listed = listed.clone();
            self.note(TAB, id, |known| {
                known.kept.pulls.insert(key.clone(), listed);
            });
        };
        if weighty == 0 {
            store(&listed);
        }
        let mut known = 0;
        for some in ids.chunks(github::DETAILS_AT_ONCE) {
            let found = match self.ask(github::details(some), want.by_hand).await {
                Ok(reply) => facts::details(&reply.data, crate::time::now_millis()),
                Err(trouble) if trouble.everywhere() => {
                    store(&listed);
                    return Err(trouble);
                }
                // The list is known; how its checks stand is said next time.
                Err(_) => break,
            };
            put(&mut listed.rows, found);
            known += some.len();
            if known >= weighty {
                store(&listed);
            }
        }
        // GitHub begins to work out whether something can be merged when it is first asked.
        let unsettled: Vec<String> = listed
            .rows
            .iter()
            .filter(|pull| {
                ids.iter().take(weighty).any(|id| *id == pull.id)
                    && pull
                        .detail
                        .as_ref()
                        .is_some_and(|detail| detail.merge == facts::Merge::Unknown)
            })
            .map(|pull| pull.id.clone())
            .take(github::DETAILS_AT_ONCE)
            .collect();
        if !unsettled.is_empty() {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if let Ok(reply) = self.ask(github::details(&unsettled), want.by_hand).await {
                put(
                    &mut listed.rows,
                    facts::details(&reply.data, crate::time::now_millis()),
                );
            }
        }
        store(&listed);
        Ok(())
    }

    /// The person's own pull requests that no project's list holds, asked how they stand.
    async fn ask_elsewhere(&self, id: u64, want: &Want) -> Result<(), Trouble> {
        const TAB: PullsTab = PullsTab::Pulls;
        let ids: Vec<String> = {
            let known = lock(&self.known);
            let listed: HashSet<&str> = known
                .kept
                .pulls
                .values()
                .flat_map(|listed| &listed.rows)
                .map(|pull| pull.id.as_str())
                .collect();
            known
                .kept
                .mine
                .iter()
                .filter(|mine| {
                    !listed.contains(mine.pull.id.as_str())
                        && mine
                            .pull
                            .home
                            .as_deref()
                            .and_then(Repository::parse)
                            .is_some_and(|home| {
                                want.projects
                                    .iter()
                                    .any(|project| project.repositories.contains(&home))
                            })
                })
                .map(|mine| mine.pull.id.clone())
                .take(3 * github::DETAILS_AT_ONCE)
                .collect()
        };
        for some in ids.chunks(github::DETAILS_AT_ONCE) {
            match self.ask(github::details(some), want.by_hand).await {
                Ok(reply) => {
                    let found = facts::details(&reply.data, crate::time::now_millis());
                    self.note(TAB, id, |known| {
                        for (id, detail) in found {
                            for mine in known.kept.mine.iter_mut().filter(|mine| mine.pull.id == id)
                            {
                                mine.pull.detail = Some(detail.clone());
                            }
                        }
                    });
                }
                Err(trouble) if trouble.everywhere() => return Err(trouble),
                Err(_) => break,
            }
        }
        Ok(())
    }

    async fn ask_issues(self: Arc<Self>, id: u64, repositories: Vec<Repository>, want: Want) {
        let project = want.project.clone();
        let (problem, ()) = futures::join!(
            self.ask_github_issues(id, repositories, &want),
            self.ask_linear(Some(id)),
        );
        self.finish(PullsTab::Issues, id, project, problem).await;
    }

    async fn ask_github_issues(
        &self,
        id: u64,
        repositories: Vec<Repository>,
        want: &Want,
    ) -> Option<AskProblem> {
        const TAB: PullsTab = PullsTab::Issues;
        if repositories.is_empty() {
            return None;
        }
        match self.ask(github::assigned(), want.by_hand).await {
            Err(trouble) if trouble.everywhere() => return Some(trouble.github(None)),
            Err(_) => {}
            Ok(reply) => {
                let found = facts::found_issues(&reply.data);
                self.note(TAB, id, |known| {
                    known.kept.assigned = found;
                    Self::step(known, TAB);
                });
            }
        }
        let mut slow = 0;
        let mut rounds = stream::iter(repositories)
            .map(|repository| async move {
                let said = match self.ask(github::issues(&repository), want.by_hand).await {
                    Ok(reply) => facts::listed_issues(&reply.data, crate::time::now_millis())
                        .ok_or_else(|| reply.trouble()),
                    Err(trouble) => Err(trouble),
                };
                (repository, said)
            })
            .buffer_unordered(AT_ONCE);
        while let Some((repository, said)) = rounds.next().await {
            let trouble = said.as_ref().err().cloned();
            self.note(TAB, id, |known| {
                Self::step(known, TAB);
                match said {
                    Ok(listed) => {
                        known.kept.issues.insert(repository.key().into(), listed);
                    }
                    Err(trouble) if !trouble.everywhere() => {
                        known
                            .kept
                            .issues
                            .entry(repository.key().into())
                            .or_insert_with(|| Listed::nothing(&repository))
                            .problem = Some(trouble.github(Some(&repository)));
                    }
                    Err(_) => {}
                }
            });
            match trouble {
                None => slow = 0,
                Some(trouble) if trouble.everywhere() => return Some(trouble.github(None)),
                Some(Trouble::TooSlow) => {
                    slow += 1;
                    if slow >= SLOW_IN_A_ROW {
                        return Some(Trouble::Offline.github(None));
                    }
                }
                Some(_) => {}
            }
        }
        None
    }

    /// The key and whose it is, when there is one.
    async fn linear_key(
        &self,
    ) -> Result<Option<(linear::KeyRecord, zeroize::Zeroizing<String>)>, AskProblem> {
        let keys = Arc::clone(&self.keys);
        tokio::task::spawn_blocking(move || keys.load())
            .await
            .unwrap_or(Err(linear::Lost::Shut))
            .map_err(linear::Lost::problem)
    }

    /// Linear's issues, when there is a key. `round` is the round that asks; without one it is
    /// asked for the person's own sake (a key was given, a team chosen).
    async fn ask_linear(&self, round: Option<u64>) {
        let (record, key) = match self.linear_key().await {
            Ok(Some(found)) => found,
            Ok(None) => {
                let mut known = lock(&self.known);
                known.kept.linear = None;
                known.linear_problem = None;
                return;
            }
            Err(problem) => {
                lock(&self.known).linear_problem = Some(problem);
                self.say(PullsTab::Issues);
                return;
            }
        };
        let most = lock(&self.known)
            .linear_most
            .clamp(linear::AT_ONCE, linear::MOST);
        let team = record.team.clone();
        let answer = futures::try_join!(
            self.linear.ask(&key, linear::issues(team.as_deref(), most)),
            self.linear.ask(&key, linear::who()),
        );
        // The key or the team may have changed while Linear was thinking.
        let now = self.record().await;
        if now.as_ref() != Some(&record) {
            return;
        }
        let mut known = lock(&self.known);
        if round.is_some_and(|id| known.issues.round.as_ref().map(|round| round.id) != Some(id)) {
            return;
        }
        match answer {
            Ok((issues, who)) => {
                let (issues, more) = linear::read_issues(&issues);
                known.kept.linear = Some(KeptLinear {
                    asked_at: Some(crate::time::now_millis()),
                    issues,
                    teams: linear::read_who(&who)
                        .map(|who| who.teams)
                        .unwrap_or_default(),
                    more: more && most < linear::MOST,
                });
                known.linear_problem = None;
            }
            Err(trouble) => known.linear_problem = Some(trouble.linear()),
        }
        drop(known);
        self.say(PullsTab::Issues);
    }

    /// Takes a key for Linear: checked by its shape, tried once, then kept in secure storage.
    pub(crate) async fn linear_connect(&self, key: String) -> Result<(), String> {
        let key = zeroize::Zeroizing::new(key.trim().to_owned());
        if let Some(reason) = self.keys.unavailable() {
            return Err(reason);
        }
        if !linear::key_shape(&key) {
            return Err("This is not a personal key of Linear's: those begin with lin_api_. Make one in Linear under Settings, Security and access. Nothing was sent.".into());
        }
        let who = match self.linear.ask(&key, linear::who()).await {
            Ok(answer) => linear::read_who(&answer).ok_or_else(|| Trouble::Failed.linear().text)?,
            Err(Trouble::SignedOut) => {
                return Err(
                    "Linear does not accept this key. Copy it again, or make a new one there."
                        .into(),
                );
            }
            Err(trouble) => return Err(trouble.linear().text),
        };
        let keys = Arc::clone(&self.keys);
        let teams = who.teams.clone();
        tokio::task::spawn_blocking(move || keys.keep(&key, &who))
            .await
            .map_err(|_| "The key could not be kept.".to_owned())??;
        self.ready().await;
        {
            let mut known = lock(&self.known);
            known.linear_problem = None;
            known.linear_most = linear::AT_ONCE;
            known.kept.linear = Some(KeptLinear {
                teams,
                ..KeptLinear::default()
            });
        }
        self.ask_linear(None).await;
        self.keep().await;
        self.say(PullsTab::Issues);
        Ok(())
    }

    /// Removes the key and everything that came with it.
    pub(crate) async fn linear_disconnect(&self) -> Result<(), String> {
        self.ready().await;
        let keys = Arc::clone(&self.keys);
        tokio::task::spawn_blocking(move || keys.forget())
            .await
            .map_err(|_| "The key could not be removed.".to_owned())??;
        {
            let mut known = lock(&self.known);
            known.kept.linear = None;
            known.linear_problem = None;
            known
                .threads
                .retain(|_, (_, thread)| thread.issue.source != "linear");
        }
        self.keep().await;
        self.say(PullsTab::Issues);
        Ok(())
    }

    /// Lists a team's issues, or those assigned to the person.
    pub(crate) async fn linear_team(&self, team: Option<String>) -> Result<(), String> {
        self.ready().await;
        let keys = Arc::clone(&self.keys);
        tokio::task::spawn_blocking(move || keys.choose(team))
            .await
            .map_err(|_| "The choice could not be saved.".to_owned())??;
        {
            let mut known = lock(&self.known);
            known.linear_most = linear::AT_ONCE;
            if let Some(linear) = &mut known.kept.linear {
                linear.issues.clear();
                linear.more = false;
            }
        }
        self.say(PullsTab::Issues);
        self.ask_linear(None).await;
        self.keep().await;
        Ok(())
    }

    /// Lists fifty more.
    pub(crate) async fn linear_more(&self) {
        self.ready().await;
        {
            let mut known = lock(&self.known);
            known.linear_most = (known.linear_most + linear::AT_ONCE).min(linear::MOST);
        }
        self.ask_linear(None).await;
        self.keep().await;
    }

    /// Reads one issue or pull request, as it was read a moment ago when that is so.
    pub(crate) async fn thread(&self, pick: &IssuePick, again: bool) -> Result<Thread, AskProblem> {
        let name = format!("{} {}", pick.source, pick.key.to_ascii_lowercase());
        if !again {
            let known = lock(&self.known);
            if let Some((at, thread)) = known.threads.get(&name)
                && at.elapsed() < READ
            {
                return Ok(thread.clone());
            }
        }
        let nonsense = || AskProblem {
            kind: ghost_protocol::pulls::AskTrouble::NoAccess,
            text: "This is not an issue Ghost knows how to read.".into(),
            until: None,
        };
        let thread = match pick.source.as_str() {
            "github" => {
                let (repository, number) = shape::github_key(&pick.key).ok_or_else(nonsense)?;
                let about = |trouble: Trouble| match trouble {
                    Trouble::NoAccess => AskProblem {
                        text: format!(
                            "GitHub does not show {} to this sign-in, or it is not there.",
                            pick.key
                        ),
                        ..Trouble::NoAccess.github(None)
                    },
                    trouble => trouble.github(Some(&repository)),
                };
                let reply = github::ask(self.gh.as_ref(), &github::thread(&repository, number))
                    .await
                    .map_err(about)?;
                quote::from_github(&reply.data).ok_or_else(|| {
                    about(match reply.trouble() {
                        Trouble::Failed => Trouble::NoAccess,
                        trouble => trouble,
                    })
                })?
            }
            "linear" => {
                if !shape::linear_key(&pick.key) {
                    return Err(nonsense());
                }
                let Some((_, key)) = self.linear_key().await? else {
                    return Err(AskProblem {
                        kind: ghost_protocol::pulls::AskTrouble::SignedOut,
                        text: "Ghost has no key for Linear. Add one on the page of pull requests, under Issues.".into(),
                        until: None,
                    });
                };
                let data = self
                    .linear
                    .ask(&key, linear::thread(&pick.key))
                    .await
                    .map_err(|trouble| match trouble {
                        Trouble::NoAccess => AskProblem {
                            text: format!(
                                "Linear does not show {} to your key, or it is not there.",
                                pick.key
                            ),
                            ..Trouble::NoAccess.linear()
                        },
                        trouble => trouble.linear(),
                    })?;
                linear::read_thread(&data).ok_or_else(|| Trouble::Failed.linear())?
            }
            _ => return Err(nonsense()),
        };
        let mut known = lock(&self.known);
        known.threads.retain(|_, (at, _)| at.elapsed() < READ);
        if known.threads.len() >= 20 {
            known.threads.clear();
        }
        known.threads.insert(name, (Instant::now(), thread.clone()));
        Ok(thread)
    }

    /// Where a pull request's branch is now, as GitHub said within the last minute.
    pub(crate) async fn branch(
        &self,
        repository: &Repository,
        number: u32,
    ) -> Result<PullBranch, AskProblem> {
        let name = (repository.key().to_owned(), number);
        if let Some((at, pull)) = lock(&self.known).branches.get(&name)
            && at.elapsed() < STANDS
        {
            return Ok(pull.clone());
        }
        let reply = github::ask(self.gh.as_ref(), &github::branch(repository, number))
            .await
            .map_err(|trouble| trouble.github(Some(repository)))?;
        let pull = PullBranch::read(&reply.data)
            .ok_or_else(|| reply.trouble().github(Some(repository)))?;
        let mut known = lock(&self.known);
        known.branches.retain(|_, (at, _)| at.elapsed() < STANDS);
        known.branches.insert(name, (Instant::now(), pull.clone()));
        Ok(pull)
    }

    /// The same as the last round heard it, without asking.
    pub(crate) async fn known_branch(
        &self,
        repository: &Repository,
        number: u32,
    ) -> Option<PullBranch> {
        self.ready().await;
        let known = lock(&self.known);
        let listed = known
            .kept
            .pulls
            .values()
            .find(|listed| Repository::parse(&listed.name).as_ref() == Some(repository))
            .and_then(|listed| listed.rows.iter().find(|pull| pull.number == number));
        let pull = listed.or_else(|| {
            known
                .kept
                .mine
                .iter()
                .find(|mine| {
                    mine.pull.number == number
                        && Repository::parse(&mine.repository).as_ref() == Some(repository)
                })
                .map(|mine| &mine.pull)
        })?;
        Some(PullBranch {
            repository: repository.clone(),
            number,
            open: pull.state == State::Open,
            branch: pull.branch.clone(),
            base: pull.base.clone(),
            home: pull.home.as_deref().and_then(Repository::parse),
        })
    }

    /// Every name a repository answers to here: one that was renamed says its new name, while a
    /// folder's settings still hold the old one.
    pub(crate) fn names(&self, repository: &Repository) -> Vec<Repository> {
        let known = lock(&self.known);
        let mut names = vec![repository.clone()];
        let lists = known
            .kept
            .pulls
            .iter()
            .map(|(key, listed)| (key, &listed.name))
            .chain(
                known
                    .kept
                    .issues
                    .iter()
                    .map(|(key, listed)| (key, &listed.name)),
            );
        for (key, name) in lists {
            if let (Some(before), Some(now)) = (Repository::parse(key), Repository::parse(name))
                && before != now
                && (before == *repository || now == *repository)
            {
                for name in [before, now] {
                    if !names.contains(&name) {
                        names.push(name);
                    }
                }
            }
        }
        names
    }

    /// Ends what is under way when the app or the profile closes.
    pub(crate) fn close(&self) {
        let mut known = lock(&self.known);
        for tab in [PullsTab::Pulls, PullsTab::Issues] {
            if let Some(round) = known.half(tab).round.take() {
                round.stop.abort();
            }
        }
    }

    /// Looks for open issues that hold some words, or for the one a number or an address names.
    pub(crate) async fn search(
        &self,
        words: &str,
        projects: &[ProjectPlace],
        chats: &[ChatFacts],
    ) -> IssueSearch {
        self.ready().await;
        let repositories: Vec<Repository> = view::repositories(projects)
            .into_iter()
            .map(|(repository, _)| repository)
            .collect();
        let mut found: Vec<IssueRow> = Vec::new();
        let mut problems = Vec::new();
        if let Some((pick, surely)) = named(words, &repositories) {
            match self.thread(&pick, false).await {
                Ok(thread) => {
                    let place = pick.key.split('#').next().unwrap_or_default();
                    let ids = view::projects_of(projects, &lock(&self.known).kept, place);
                    found.push(row_of(&thread, ids, chats));
                }
                Err(problem) if surely => problems.push(problem),
                // "utf-8" is written like an issue of Linear's too.
                Err(_) => {}
            }
            if surely || !found.is_empty() {
                return IssueSearch {
                    issues: found,
                    problems,
                };
            }
        }
        let github = async {
            if repositories.is_empty() {
                return Ok(Vec::new());
            }
            github::ask(self.gh.as_ref(), &github::search(words, &repositories))
                .await
                .map(|reply| facts::found_issues(&reply.data))
                .map_err(|trouble| trouble.github(None))
        };
        let linear = async {
            let Some((record, key)) = self.linear_key().await? else {
                return Ok(None);
            };
            self.linear
                .ask(&key, linear::search(words))
                .await
                .map(|data| Some((record.address, linear::read_issues(&data).0)))
                .map_err(|trouble| trouble.linear())
        };
        let (github, linear) = futures::join!(github, linear);
        match github {
            Ok(issues) => {
                let known = lock(&self.known);
                found.extend(issues.iter().filter_map(|issue| {
                    let ids = view::projects_of(projects, &known.kept, &issue.repository);
                    view::github_issue_row(issue, ids, chats)
                }));
            }
            Err(problem) => problems.push(problem),
        }
        match linear {
            Ok(Some((workspace, issues))) => found.extend(
                issues
                    .iter()
                    .map(|issue| view::linear_issue_row(issue, &workspace, chats)),
            ),
            Ok(None) => {}
            Err(problem) => problems.push(problem),
        }
        if repositories.is_empty() && found.is_empty() && problems.is_empty() {
            problems.push(view::no_repository());
        }
        IssueSearch {
            issues: found,
            problems,
        }
    }
}

/// Where a pull request's branch is. Its names are as GitHub gives them: they are checked where
/// they are given to Git.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PullBranch {
    pub(crate) repository: Repository,
    pub(crate) number: u32,
    pub(crate) open: bool,
    pub(crate) branch: String,
    pub(crate) base: String,
    /// The repository its branch is in, unless that is gone.
    pub(crate) home: Option<Repository>,
}

impl PullBranch {
    fn read(data: &serde_json::Value) -> Option<Self> {
        let place = data.get("repository").filter(|value| value.is_object())?;
        let value = place.get("pullRequest").filter(|value| value.is_object())?;
        Some(Self {
            repository: facts::repository_name(place)?,
            number: facts::number(value, "number").filter(|number| *number > 0)?,
            open: facts::text(value, "state") == "OPEN",
            branch: facts::text(value, "headRefName").into(),
            base: facts::text(value, "baseRefName").into(),
            home: value.get("headRepository").and_then(facts::repository_name),
        })
    }
}

fn put(rows: &mut [facts::Pull], found: Vec<(String, Detail)>) {
    for (id, detail) in found {
        if let Some(pull) = rows.iter_mut().find(|pull| pull.id == id) {
            pull.detail = Some(detail);
        }
    }
}

fn row_of(thread: &Thread, project_ids: Vec<String>, chats: &[ChatFacts]) -> IssueRow {
    IssueRow {
        chat: chats
            .iter()
            .filter(|chat| {
                chat.issue.as_ref().is_some_and(|issue| {
                    issue.source == thread.issue.source
                        && issue.key.eq_ignore_ascii_case(&thread.issue.key)
                })
            })
            .max_by_key(|chat| chat.updated_at)
            .map(|chat| ghost_protocol::pulls::WorkChat {
                id: chat.id.clone(),
                title: chat.title.clone(),
                working: chat.working,
                asks: chat.asks,
            }),
        issue: thread.issue.clone(),
        place: thread
            .issue
            .key
            .split('#')
            .next()
            .filter(|_| thread.issue.source == "github")
            .unwrap_or("Linear")
            .into(),
        author: thread.author.clone(),
        labels: thread.labels.clone(),
        assigned: false,
        opened_at: thread.opened_at,
        updated_at: thread.opened_at,
        project_ids,
    }
}

/// The issue some words name by themselves: `#12` where there is one repository, `owner/repo#12`,
/// `ENG-12`, or the address of one on GitHub or Linear. And whether they can mean nothing else.
fn named(words: &str, repositories: &[Repository]) -> Option<(IssuePick, bool)> {
    let words = words.trim();
    let pick = |source: &str, key: String| {
        let pick = IssuePick {
            source: source.into(),
            key,
            title: String::new(),
            pull: false,
        };
        (pick, true)
    };
    if let Some(rest) = words.strip_prefix("https://") {
        let mut parts = rest.split(['/', '?', '#']);
        let host = parts.next()?;
        let parts: Vec<&str> = parts.take(5).collect();
        return match (host, parts.as_slice()) {
            (
                "github.com" | "www.github.com",
                [owner, repository, "issues" | "pull", number, ..],
            ) => {
                let key = format!("{owner}/{repository}#{number}");
                shape::github_key(&key).map(|_| pick("github", key))
            }
            ("linear.app", [_, "issue", key, ..]) => {
                let key = key.to_ascii_uppercase();
                shape::linear_key(&key).then(|| pick("linear", key))
            }
            _ => None,
        };
    }
    if shape::github_key(words).is_some() {
        return Some(pick("github", words.into()));
    }
    if let (Some(number), [repository]) = (words.strip_prefix('#'), repositories) {
        let key = format!("{}#{number}", repository.name());
        return shape::github_key(&key).map(|_| pick("github", key));
    }
    let upper = words.to_ascii_uppercase();
    shape::linear_key(&upper).then(|| (pick("linear", upper).0, false))
}

#[cfg(test)]
pub(crate) mod tests;
