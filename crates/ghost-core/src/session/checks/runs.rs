//! How a run of checks goes: in its folder one run at a time, each check in a terminal the person
//! can watch and stop, and at the end what becomes of a failure.

use std::sync::Arc;

use ghost_protocol::PromptOrigin;
use ghost_protocol::agents::AgentHost;
use ghost_protocol::checks::CheckResult;

use super::*;
use crate::agent_terminals::{self, Shell, ShellKind, StartSpec, Terminal, Waited};
use crate::project_env::{ChatEnv, MAX_BYTES};

/// So many runs go at once, in folders of their own; others wait. Checks take a computer's whole
/// strength, and the person works on it.
const AT_ONCE: usize = 3;
/// The end of what a check printed that is kept, in characters.
const KEPT_CHARS: usize = 12_000;
/// A change to the folder that is under way is waited for this long.
const HOLD_WAIT: Duration = Duration::from_secs(120);
/// How long a stopped check has to let go.
const STOP_WAIT: Duration = Duration::from_secs(5);
/// The clock of a time limit counts in steps, so the hours a computer slept count as one.
const TICK: Duration = Duration::from_secs(5);

/// A run that has not ended.
struct Live {
    run: CheckRun,
    /// The folders it runs in, as every spelling of them reads.
    folders: Vec<PathBuf>,
    /// It is its turn: nobody else runs in its folders.
    holds: bool,
    began: Instant,
    stop: watch::Sender<Option<CheckStop>>,
    /// Hides the secrets it runs with, from when it has them. The project's may be others by the
    /// time somebody looks at what it printed.
    own: Option<Masker>,
}

/// The runs that have not ended, the oldest first.
#[derive(Default)]
pub(super) struct Runs {
    live: Vec<Live>,
    /// When a run last had each folder. What changed there meanwhile may be a check's doing.
    held: HashMap<PathBuf, Instant>,
}

impl Runs {
    /// A final result is still pending until its write has completed and the run releases its folders.
    pub(super) fn pending(&self, chat_id: &str) -> bool {
        self.live
            .iter()
            .any(|live| live.run.chat_id.as_deref() == Some(chat_id))
    }

    // A finished row can still be waiting for its storage acknowledgement. It must
    // not swallow the next request while the folder is waiting to be released.
    pub(super) fn of_chat<'a>(&'a self, chat_id: &'a str) -> impl Iterator<Item = &'a CheckRun> {
        self.live
            .iter()
            .map(|live| &live.run)
            .filter(move |run| run.state.open() && run.chat_id.as_deref() == Some(chat_id))
    }

    /// The run from a project's page.
    pub(super) fn of_page(&self, project_id: &str) -> Option<&CheckRun> {
        self.live
            .iter()
            .map(|live| &live.run)
            .find(|run| run.state.open() && run.chat_id.is_none() && run.project_id == project_id)
    }
}

/// Whether two sets of folders have one in common, or one inside another.
fn meet(some: &[PathBuf], others: &[PathBuf]) -> bool {
    some.iter()
        .any(|one| others.iter().any(|other| live::overlap(one, other)))
}

/// One check and where it runs.
#[derive(Debug, Clone)]
pub(super) struct Job {
    pub(super) check: ProjectCheck,
    pub(super) folder: PathBuf,
}

/// A folder checks run in, with the commands of all the project has for it, whichever run now.
#[derive(Debug, Clone)]
pub(super) struct Spot {
    pub(super) folder: PathBuf,
    pub(super) commands: Vec<String>,
}

/// A run to begin.
#[derive(Debug, Clone)]
pub(super) struct Begin {
    pub(super) project_id: String,
    pub(super) chat_id: Option<String>,
    pub(super) turn_id: Option<String>,
    pub(super) host: AgentHost,
    pub(super) cause: CheckCause,
    pub(super) jobs: Vec<Job>,
    /// How often this line of failures went back already, and how often the project lets it.
    pub(super) tries: u32,
    pub(super) most: u32,
    pub(super) alone: bool,
    /// How far the chat was when its turn ended.
    pub(super) step: u64,
    pub(super) spots: Vec<Spot>,
    /// The person was shown that files changed which decide what the commands run, and lets these.
    pub(super) allows: Option<String>,
}

/// The way to stop a run, as the run hears it.
struct Stop(watch::Receiver<Option<CheckStop>>);

impl Stop {
    fn told(&self) -> Result<(), CheckStop> {
        self.0.borrow().map_or(Ok(()), Err)
    }

    /// `work`, unless the run is stopped first.
    async fn or<T>(&mut self, work: impl Future<Output = T>) -> Result<T, CheckStop> {
        tokio::select! {
            biased;
            stopped = self.0.wait_for(Option::is_some) => {
                Err(stopped.ok().and_then(|reason| *reason).unwrap_or(CheckStop::Closed))
            }
            done = work => Ok(done),
        }
    }
}

impl Checks {
    /// Something that is waited for may be so now.
    pub(super) fn moved(&self) {
        self.moved
            .send_modify(|count| *count = count.wrapping_add(1));
    }

    /// Stops every run that `which` names; it is told with the folders of the run and when it
    /// began. Whoever stopped one first is the reason.
    pub(super) fn stop_where(
        &self,
        reason: CheckStop,
        which: impl Fn(&CheckRun, &(Vec<PathBuf>, Instant)) -> bool,
    ) {
        for live in &lock(&self.runs).live {
            if which(&live.run, &(live.folders.clone(), live.began)) {
                live.stop.send_if_modified(|told| {
                    let first = told.is_none();
                    told.get_or_insert(reason);
                    first
                });
            }
        }
    }

    /// The files of `folder` changed, so what a run there finds is worth nothing. One the person
    /// asked for is stopped only by a turn that began after it (`turn`).
    pub(super) fn files_changed(&self, folder: &Path, turn: Option<Instant>) {
        let here = [folder.to_path_buf()];
        self.stop_where(CheckStop::Changed, |run, (folders, began)| {
            meet(folders, &here)
                && (run.cause == CheckCause::Turn || turn.is_some_and(|turn| *began < turn))
        });
    }

    /// The run has these secrets from here on.
    fn hides(&self, id: &str, masker: Masker) {
        if let Some(live) = lock(&self.runs)
            .live
            .iter_mut()
            .find(|live| live.run.id == id)
        {
            live.own = Some(masker);
        }
    }

    /// What hides the secrets of a run that has not ended; `None` for one that has none yet.
    pub(super) fn own_masker(&self, id: &str) -> Option<Masker> {
        lock(&self.runs)
            .live
            .iter()
            .find(|live| live.run.id == id)
            .and_then(|live| live.own.clone())
    }

    /// Whether a run had `folder` at any time since `since`.
    pub(super) fn ran_since(&self, folder: &Path, since: Instant) -> bool {
        let here = [folder.to_path_buf()];
        let runs = lock(&self.runs);
        runs.live
            .iter()
            .any(|live| live.holds && meet(&live.folders, &here))
            || runs
                .held
                .iter()
                .any(|(held, until)| *until >= since && live::overlap(held, folder))
    }

    /// How many folders runs hold in `folders` or inside one: the live table counts them as it
    /// counts the person's terminals.
    pub(crate) fn holding_in(&self, folders: &[PathBuf]) -> usize {
        lock(&self.runs)
            .live
            .iter()
            .filter(|live| live.holds)
            .flat_map(|live| &live.folders)
            .filter(|held| folders.iter().any(|folder| live::overlap(folder, held)))
            .count()
    }

    /// Takes the run's turn when it has come: no older run is in its folders or waits for them,
    /// and not too many run elsewhere.
    fn take_turn(&self, id: &str) -> bool {
        let mut runs = lock(&self.runs);
        let Some(at) = runs.live.iter().position(|live| live.run.id == id) else {
            return false;
        };
        let (older, mine) = runs.live.split_at_mut(at);
        let free = !older
            .iter()
            .any(|other| meet(&other.folders, &mine[0].folders))
            && older
                .iter()
                .chain(&mine[1..])
                .filter(|run| run.holds)
                .count()
                < AT_ONCE;
        mine[0].holds = free;
        free
    }

    /// The run lets go of its folders.
    fn give_back(&self, id: &str) {
        let mut runs = lock(&self.runs);
        let now = Instant::now();
        let folders = match runs.live.iter_mut().find(|live| live.run.id == id) {
            Some(live) if live.holds => {
                live.holds = false;
                live.folders.clone()
            }
            _ => return,
        };
        for folder in folders {
            runs.held.insert(folder, now);
        }
    }

    /// Ghost closes: every run is stopped, and nothing holds it up.
    pub(crate) fn close(&self) {
        self.stop_where(CheckStop::Closed, |_, _| true);
    }

    /// Waits until no run is left that `which` names, at most `limit`.
    async fn ended(&self, which: impl Fn(&Live) -> bool, limit: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + limit;
        loop {
            let mut moved = self.moved.subscribe();
            if !lock(&self.runs).live.iter().any(&which) {
                return true;
            }
            if !matches!(
                tokio::time::timeout_at(deadline, moved.changed()).await,
                Ok(Ok(()))
            ) {
                return false;
            }
        }
    }

    /// Waits until every run is saved, at most `limit`.
    pub(crate) async fn all_ended(&self, limit: Duration) -> bool {
        self.ended(|_| true, limit).await
    }

    /// The checks that run or wait now, each by the chat it is for or by its folder.
    pub(crate) fn running(&self) -> Vec<(Option<String>, PathBuf)> {
        lock(&self.runs)
            .live
            .iter()
            .map(|live| {
                (
                    live.run.chat_id.clone(),
                    live.folders.first().cloned().unwrap_or_default(),
                )
            })
            .collect()
    }
}

/// How a run ended, from how its checks did.
fn outcome(results: &[CheckResult]) -> CheckState {
    if results.iter().any(|result| result.state.wrong()) {
        CheckState::Failed
    } else if results
        .iter()
        .any(|result| result.state != CheckState::Passed)
    {
        CheckState::Stopped
    } else {
        CheckState::Passed
    }
}

impl SessionManager {
    /// Stops a chat's checks and waits until they let go of its folder (it was archived or
    /// removed).
    pub(in crate::session) async fn stop_chat_checks(&self, chat_id: &str) {
        let checks = self.checks();
        checks.stop_where(CheckStop::Person, |run, _| {
            run.chat_id.as_deref() == Some(chat_id)
        });
        checks
            .ended(
                |live| live.run.chat_id.as_deref() == Some(chat_id),
                STOP_WAIT,
            )
            .await;
    }

    /// Whether checks run, or wait to, for `chat_id`.
    pub(in crate::session) fn chat_checks_run(&self, chat_id: &str) -> bool {
        lock(&self.checks().runs).of_chat(chat_id).next().is_some()
    }

    /// A change the person asked for goes before what Ghost does by itself: the checks in
    /// `folders` are stopped, and waited for until they let go.
    pub(in crate::session) async fn checks_make_way(&self, folders: &[PathBuf]) {
        let checks = self.checks();
        checks.stop_where(CheckStop::Folder, |_, (held, _)| meet(held, folders));
        checks
            .ended(|live| meet(&live.folders, folders), STOP_WAIT)
            .await;
    }

    /// Runs a project's checks from its page, in the project's own folders and for no chat; one of
    /// them alone when `check` names it, or the ones an earlier run (`again`) had.
    pub async fn run_project_checks(
        &self,
        project_id: &str,
        check: Option<&str>,
        again: Option<&str>,
        asker: Asker,
    ) -> Result<CheckRun, SessionError> {
        let before = match again {
            Some(again) => Some(self.checks_row(again).await?),
            None => None,
        };
        if before
            .as_ref()
            .is_some_and(|before| before.run.project_id != project_id)
        {
            return Err(refused("These checks are another project's."));
        }
        let Reply::Project(Some(rows)) = self
            .checks_store(Command::Project(project_id.to_owned()))
            .await?
        else {
            return Err(SessionError::Organization(
                "This project is no longer here.".into(),
            ));
        };
        let mut spots: Vec<Spot> = Vec::new();
        for check in &rows.checks {
            let (folder, command) = (PathBuf::from(&check.folder), check.command.clone());
            match spots.iter_mut().find(|spot| spot.folder == folder) {
                Some(spot) => spot.commands.push(command),
                None => spots.push(Spot {
                    folder,
                    commands: vec![command],
                }),
            }
        }
        let jobs: Vec<Job> = rows
            .checks
            .into_iter()
            .filter(|known| check.is_none_or(|check| known.id == check))
            .filter(|known| before.as_ref().is_none_or(|before| before.had(&known.id)))
            .map(|check| Job {
                folder: PathBuf::from(&check.folder),
                check,
            })
            .collect();
        if jobs.is_empty() {
            return Err(refused(if check.is_some() || before.is_some() {
                "This check is no longer here. Refresh and try again."
            } else {
                "This project has no checks yet. Add one first."
            }));
        }
        spots.retain(|spot| jobs.iter().any(|job| job.folder == spot.folder));
        self.begin_checks(Begin {
            project_id: project_id.to_owned(),
            chat_id: None,
            turn_id: None,
            host: AgentHost::Native,
            cause: asker.cause(),
            jobs,
            tries: 0,
            most: rows.send_back,
            alone: false,
            step: 0,
            spots,
            allows: before.and_then(|before| asker.allows(&before)),
        })
        .await
    }

    /// Runs the project's checks on a chat's work, as it is now: all of them, or the ones an
    /// earlier run (`again`) had. While the chat's checks run already, that run is the answer.
    pub async fn run_chat_checks(
        &self,
        chat_id: &str,
        again: Option<&str>,
        asker: Asker,
    ) -> Result<CheckRun, SessionError> {
        if let Some(run) = lock(&self.checks().runs).of_chat(chat_id).last() {
            return Ok(run.clone());
        }
        let Some(here) = self.checks_here(chat_id).await? else {
            return Err(refused(
                "This chat works in no folder of a project, so there is nothing to check.",
            ));
        };
        let spots = vec![here.spot()];
        let mut checks = here.checks;
        if checks.is_empty() {
            return Err(refused(
                "The project has no checks for this chat's folder. Add them on the project's page, under Checks.",
            ));
        }
        let mut allows = None;
        if let Some(again) = again {
            let before = self.checks_row(again).await?;
            if before.run.chat_id.as_deref() != Some(chat_id) {
                return Err(refused("These checks ran for another chat."));
            }
            allows = asker.allows(&before);
            let same: Vec<ProjectCheck> = checks
                .iter()
                .filter(|check| before.had(&check.id))
                .cloned()
                .collect();
            // Those of the earlier run that are still there; when none is, what there is now.
            if !same.is_empty() {
                checks = same;
            }
        }
        self.begin_checks(Begin {
            project_id: here.place.project_id,
            chat_id: Some(chat_id.to_owned()),
            turn_id: here.place.turn,
            host: here.place.host,
            cause: asker.cause(),
            jobs: checks
                .into_iter()
                .map(|check| Job {
                    check,
                    folder: here.folder.clone(),
                })
                .collect(),
            tries: 0,
            most: here.place.send_back,
            alone: false,
            step: 0,
            spots,
            allows,
        })
        .await
    }

    /// Begins a run: it stands in the list from here, and goes when its turn comes.
    pub(super) async fn begin_checks(&self, begin: Begin) -> Result<CheckRun, SessionError> {
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        let mut ready = self.checks().ready.subscribe();
        if lock(&self.checks().events).is_none() || ready.wait_for(|ready| *ready).await.is_err() {
            return Err(refused("Checks cannot run in this copy of Ghost."));
        }
        let mut folders: Vec<PathBuf> = begin.jobs.iter().map(|job| job.folder.clone()).collect();
        folders.dedup();
        let Some(keys) = self
            .on_disk(move || {
                let mut keys: Vec<PathBuf> =
                    folders.into_iter().map(live::normalize_path).collect();
                keys.sort();
                keys.dedup();
                keys
            })
            .await
        else {
            return Err(refused(
                "This folder does not answer. Check that its drive is connected, then try again.",
            ));
        };
        let row = RunRow {
            folder: begin.jobs[0].folder.to_string_lossy().into_owned(),
            alone: begin.alone,
            sent_prompt: None,
            outputs: vec![String::new(); begin.jobs.len()],
            sum: None,
            run: CheckRun {
                id: crate::ids::new_id(),
                project_id: begin.project_id.clone(),
                chat_id: begin.chat_id.clone(),
                turn_id: begin.turn_id.clone(),
                cause: begin.cause,
                state: CheckState::Waiting,
                reason: None,
                note: None,
                changed: None,
                results: begin
                    .jobs
                    .iter()
                    .map(|job| CheckResult {
                        check_id: job.check.id.clone(),
                        name: job.check.name.clone(),
                        command: job.check.command.clone(),
                        limit_minutes: job.check.limit_minutes,
                        state: CheckState::Waiting,
                        exit_code: None,
                        terminal_id: None,
                        started_at: None,
                        ended_at: None,
                    })
                    .collect(),
                tries: begin.tries,
                most: begin.most,
                sent: false,
                needs: false,
                picture: None,
                started_at: now_millis(),
                ended_at: None,
            },
        };
        let (stop, heard) = watch::channel(None);
        {
            let mut runs = lock(&self.checks().runs);
            // Two presses are one run, and a project's page shows one at a time.
            let twin = match &begin.chat_id {
                Some(chat_id) if begin.cause != CheckCause::Turn => {
                    runs.of_chat(chat_id).last().cloned()
                }
                None => runs.of_page(&begin.project_id).cloned(),
                _ => None,
            };
            if let Some(twin) = twin {
                return Ok(twin);
            }
            runs.live.push(Live {
                run: row.run.clone(),
                folders: keys.clone(),
                holds: false,
                began: Instant::now(),
                stop,
                own: None,
            });
        }
        if begin.cause == CheckCause::Turn {
            // The files are others than the runs before it looked at.
            let id = &row.run.id;
            self.checks()
                .stop_where(CheckStop::Changed, |run, (folders, _)| {
                    run.id != *id && meet(folders, &keys)
                });
        }
        if self.shared().is_shutting_down() {
            self.checks().close();
        }
        let run = row.run.clone();
        self.checks_put(&row).await;
        let manager = self.clone();
        self.deps()
            .rt
            .spawn(async move { manager.drive_checks(row, begin, Stop(heard)).await });
        Ok(run)
    }

    /// Saves a run as it stands and tells whoever shows it.
    pub(super) async fn checks_put(&self, row: &RunRow) {
        if let Some(live) = lock(&self.checks().runs)
            .live
            .iter_mut()
            .find(|live| live.run.id == row.run.id)
        {
            live.run.clone_from(&row.run);
        }
        if let Err(error) = self.checks_store(Command::Put(Box::new(row.clone()))).await {
            tracing::warn!(%error, "what the checks said was not saved");
        }
        self.checks().tell(&row.run.project_id, Some(&row.run));
    }

    async fn drive_checks(self, mut row: RunRow, begin: Begin, mut stop: Stop) {
        let went = self.go_checks(&mut row, &begin, &mut stop).await;
        let now = now_millis();
        for result in &mut row.run.results {
            if result.state.open() {
                result.state = CheckState::Stopped;
                result.ended_at = result.started_at.map(|_| now);
            }
        }
        match went {
            Ok(()) => {
                row.run.state = outcome(&row.run.results);
                if row.run.state == CheckState::Stopped && row.run.reason.is_none() {
                    row.run.reason = Some(CheckStop::Person);
                }
            }
            // What one of them found is about files that are others by now, or nobody asks for it.
            Err(reason) => {
                row.run.state = CheckState::Stopped;
                row.run.reason = Some(reason);
            }
        }
        row.run.ended_at = Some(now);
        if row.run.state != CheckState::Stopped {
            row.run.reason = None;
        }
        self.checks().give_back(&row.run.id);
        self.checks().moved();
        if row.run.state.wrong() && row.run.cause == CheckCause::Turn {
            // The turn that answers it cannot be asked about before this is written down.
            let _one = self.checks().sending.lock().await;
            self.checks_failed(&mut row, &begin).await;
            self.checks_put(&row).await;
        } else if row.run.asks() {
            self.checks_ask(&mut row, &begin).await;
            self.checks_put(&row).await;
        } else {
            self.checks_put(&row).await;
        }
        lock(&self.checks().runs)
            .live
            .retain(|live| live.run.id != row.run.id);
        self.checks().moved();
        self.checks_photograph(row.run).await;
    }

    /// The checks of a run, one after another. `Err` when the whole run was stopped.
    async fn go_checks(
        &self,
        row: &mut RunRow,
        begin: &Begin,
        stop: &mut Stop,
    ) -> Result<(), CheckStop> {
        stop.or(self.checks_turn(&row.run.id)).await?;
        let mut folders: Vec<PathBuf> = begin.jobs.iter().map(|job| job.folder.clone()).collect();
        folders.sort();
        folders.dedup();
        let held = match stop.or(self.hold_for_checks(&folders)).await? {
            Ok(held) => Arc::new(held),
            Err(note) => {
                row.run.note = Some(note);
                return Err(CheckStop::Start);
            }
        };
        let env = self.deps().env.get().await;
        let Some(shell) = shell_for(agent_terminals::shells(&env), &begin.host) else {
            row.run.note = Some("There is no shell on this computer that can run them.".into());
            return Err(CheckStop::Start);
        };
        let Some(terminals) = self.agent_terminals() else {
            row.run.note = Some("This copy of Ghost has no terminal to run them in.".into());
            return Err(CheckStop::Start);
        };
        // Without the variables nothing runs: they may be what a check needs, and nobody could say
        // which of what it prints is a secret.
        let project = match self.checks_env(&row.run).await {
            Ok(project) => project,
            Err(error) => {
                row.run.note = Some(format!("The project's variables cannot be read. {error}"));
                return Err(CheckStop::Start);
            }
        };
        let own = Masker::new(&project);
        if own.is_blind() {
            row.run.note =
                Some("The project's secrets cannot be hidden in what they print.".into());
            return Err(CheckStop::Start);
        }
        self.checks().hides(&row.run.id, own.clone());
        let mut set_env = agent_terminals::quiet_env();
        if let Some(chat_id) = &begin.chat_id {
            set_env.extend(
                self.worktree_port_env(chat_id, &begin.jobs[0].folder, false)
                    .await,
            );
        }
        if shell.kind == ShellKind::Wsl {
            let names: Vec<String> = project.names().into_keys().collect();
            set_env.extend(agent_terminals::wsl_env(&env, &names));
        }
        set_env.extend(project.command_vars());
        for (at, job) in begin.jobs.iter().enumerate() {
            // Each time: a turn that goes on may change it while the one before runs.
            stop.or(self.checks_may_run(row, begin, &own)).await??;
            row.run.state = CheckState::Running;
            row.run.results[at].state = CheckState::Running;
            row.run.results[at].started_at = Some(now_millis());
            // Its own start is told once, with the terminal it runs in.
            let started = terminals
                .start(StartSpec {
                    masker: own.clone(),
                    chat_id: begin
                        .chat_id
                        .clone()
                        .unwrap_or_else(|| format!("project:{}", begin.project_id)),
                    command: job.check.command.clone(),
                    check: Some(job.check.name.clone()),
                    shell: shell.clone(),
                    folder: job.folder.clone(),
                    env: Arc::clone(&env),
                    set_env: set_env.clone(),
                    guard: Box::new(Arc::clone(&held)),
                })
                .await;
            let terminal = match started {
                Ok(terminal) => terminal,
                Err(error) => {
                    // The quit that closed the terminals stopped the run as well.
                    stop.told()?;
                    row.run.note = Some(self.checks_hidden(&own, &error.to_string()));
                    return Err(CheckStop::Start);
                }
            };
            row.run.results[at].terminal_id = Some(terminal.info().id);
            self.checks_put(row).await;
            let limit = self.shared().knobs.check_minute * job.check.limit_minutes;
            let waited = stop.or(within(&terminal, limit)).await;
            if !matches!(waited, Ok(Waited::Ended)) {
                terminals.stop(&terminal);
                terminal
                    .wait(None, tokio::time::Instant::now() + STOP_WAIT)
                    .await;
            }
            let info = terminal.info();
            let result = &mut row.run.results[at];
            result.ended_at = Some(now_millis());
            result.exit_code = info
                .exit_code
                .filter(|_| matches!(waited, Ok(Waited::Ended)));
            result.state = match waited {
                Ok(Waited::Ended) if info.stopped => CheckState::Stopped,
                Ok(Waited::Ended) if info.exit_code == Some(0) => CheckState::Passed,
                Ok(Waited::Ended) => CheckState::Failed,
                Ok(Waited::TimedOut | Waited::Found) => CheckState::TimedOut,
                Err(_) => CheckState::Stopped,
            };
            // What was ended while it printed may have been ended in the middle of a word.
            let whole = matches!(waited, Ok(Waited::Ended)) && !info.stopped;
            let masker = self.checks_masker(&row.run).await.unwrap_or(own.clone());
            row.outputs[at] = self.checks_printed(&terminal, &masker, whole);
            waited?;
            if at + 1 < begin.jobs.len() {
                self.checks_put(row).await;
            }
        }
        Ok(())
    }

    /// Whether the commands still run what the person knows them to, or they let what is new. `Err`
    /// when the run waits for them.
    async fn checks_may_run(
        &self,
        row: &mut RunRow,
        begin: &Begin,
        own: &Masker,
    ) -> Result<(), CheckStop> {
        let looked = match self.checks_look(&begin.spots).await {
            Ok(looked) => looked,
            Err(error) => {
                row.run.note = Some(error.to_string());
                return Err(CheckStop::Start);
            }
        };
        if let Some(unlike) = &looked.unlike
            && begin.allows.as_ref() != Some(&unlike.sum)
        {
            let by_turn = begin.cause == CheckCause::Turn
                && unlike.since.is_some()
                && unlike.since == begin.turn_id;
            row.sum = Some(unlike.sum.clone());
            let changed = unlike.shown(by_turn, |text| self.checks_hidden(own, text));
            let exact = changed.more == 0
                && !changed.parts.is_empty()
                && changed
                    .parts
                    .iter()
                    .all(|part| part.was.is_some() && part.now.is_some());
            row.run.note = Some(words::asks(&row.run.results, by_turn, unlike.sure, exact));
            row.run.changed = Some(changed);
            return Err(CheckStop::Command);
        }
        self.checks_know(looked).await;
        Ok(())
    }

    /// Waits until the run may go: nobody else runs in its folders, not too many run elsewhere,
    /// and Ghost is not about to close.
    async fn checks_turn(&self, id: &str) {
        loop {
            let mut moved = self.checks().moved.subscribe();
            let mut stirred = self.shared().live.stirred();
            if !self.shared().live.closing_now() && self.checks().take_turn(id) {
                return;
            }
            tokio::select! {
                _ = moved.changed() => {}
                _ = stirred.changed() => {}
            }
        }
    }

    /// Holds the folders of a run while it goes, as a terminal of the person's holds its own. A
    /// change to one of them that is under way is waited for. `Err` says why they cannot be held.
    async fn hold_for_checks(
        &self,
        folders: &[PathBuf],
    ) -> Result<Vec<Box<dyn Send + Sync>>, String> {
        let deadline = Instant::now() + HOLD_WAIT;
        let mut held: Vec<Box<dyn Send + Sync>> = Vec::with_capacity(folders.len());
        for folder in folders {
            loop {
                match self.hold_folder(folder) {
                    Ok(guard) => {
                        held.push(guard);
                        break;
                    }
                    Err(_) if !folder.is_dir() => {
                        return Err("Their folder is not there.".into());
                    }
                    Err(_) if Instant::now() > deadline => {
                        return Err("Their folder is still being changed.".into());
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(250)).await,
                }
            }
        }
        Ok(held)
    }

    /// The project's variables as they are now, for the chat or the page a run belongs to.
    async fn checks_env(&self, run: &CheckRun) -> Result<ChatEnv, SessionError> {
        match &run.chat_id {
            Some(chat_id) => self.chat_command_env(chat_id).await,
            None => self.project_command_env(&run.project_id).await,
        }
    }

    /// What hides a run's secrets: those it runs with, which stay with it, and those the project has
    /// by now. `None` when the project's cannot be read: then nobody can say what is safe to show,
    /// and nothing is.
    pub(super) async fn checks_masker(&self, run: &CheckRun) -> Option<Masker> {
        let now = Masker::new(&self.checks_env(run).await.ok()?);
        let masker = match self.checks().own_masker(&run.id) {
            Some(own) => now.keeping(&own),
            None => now,
        };
        (!masker.is_blind()).then_some(masker)
    }

    /// The end of what a check printed as it is kept and shown: plain, and with its secrets masked.
    ///
    /// Half a secret is none the masker knows. So where the beginning of the output is gone, so is
    /// what a secret may have left of itself behind it; and unless the output is `whole`, an end
    /// that could begin a secret is kept back.
    pub(super) fn checks_printed(
        &self,
        terminal: &Terminal,
        masker: &Masker,
        whole: bool,
    ) -> String {
        let printed = terminal.printed();
        let mut bytes = printed.as_slice();
        if terminal.lost_output() {
            bytes = &bytes[MAX_BYTES.min(bytes.len())..];
            let line = bytes.iter().position(|byte| matches!(byte, b'\n' | b'\r'));
            bytes = &bytes[line.map_or(bytes.len(), |line| line + 1)..];
        }
        // Once as it was printed, once as it reads: codes and line ends may stand within a secret.
        let raw = String::from_utf8_lossy(bytes).into_owned();
        let raw = masker.mask(&raw).unwrap_or(raw);
        let text = agent_terminals::plain_text(raw.as_bytes());
        let text = if whole {
            masker.mask(&text).unwrap_or(text)
        } else {
            masker.split_stream(&text).0
        };
        words::end_of(&self.deps().redactor.redact_text(&text), KEPT_CHARS)
    }

    /// `text` with the secrets `masker` knows, and anything that looks like one, masked.
    pub(super) fn checks_hidden(&self, masker: &Masker, text: &str) -> String {
        let masked = masker.mask(text);
        let text = masked.as_deref().unwrap_or(text);
        self.deps().redactor.redact_text(text).into_owned()
    }

    /// What checks printed as it may be shown now. It was masked as it was kept, with the secrets
    /// of its run. Those the project has by now are masked here; when they cannot be read, nothing
    /// of it is shown.
    pub(super) fn checks_shown(
        &self,
        masker: Option<&Masker>,
        printed: Vec<String>,
    ) -> Vec<String> {
        printed
            .into_iter()
            .map(|text| match masker {
                _ if text.is_empty() => text,
                Some(masker) => masker.mask(&text).unwrap_or(text),
                None => words::UNSAFE.to_owned(),
            })
            .collect()
    }

    /// A run for whoever is not the person at this computer: an agent, a bot, a phone. What in it
    /// are not Ghost's own words has the project's secrets masked, and is left out when they
    /// cannot be read. What changed of what the commands run is for the person alone.
    pub(super) fn checks_for_others(&self, run: &CheckRun, masker: Option<&Masker>) -> CheckRun {
        let mut run = run.clone();
        let hidden = |text: &str| masker.map(|masker| self.checks_hidden(masker, text));
        run.note = run.note.as_deref().and_then(hidden);
        run.changed = None;
        for result in &mut run.results {
            result.command = hidden(&result.command).unwrap_or_default();
        }
        run
    }

    /// The prompt a failure goes back to the agent with.
    async fn checks_prompt(&self, row: &RunRow, person: bool) -> String {
        let masker = self.checks_masker(&row.run).await;
        words::prompt(
            &self.checks_for_others(&row.run, masker.as_ref()),
            &self.checks_shown(masker.as_ref(), row.outputs.clone()),
            person,
        )
    }

    /// A run in words, for whoever does not see the chat.
    async fn checks_said(&self, run: &CheckRun) -> String {
        let masker = self.checks_masker(run).await;
        words::said(&self.checks_for_others(run, masker.as_ref()))
    }

    /// Who acts on what an automatic run found: the agent, while the project lets it try and
    /// nobody went on with the chat; else a worker's coordinator; else the person.
    async fn checks_failed(&self, row: &mut RunRow, begin: &Begin) {
        let Some(chat_id) = row.run.chat_id.clone() else {
            return;
        };
        if self.shared().is_shutting_down() || self.checks().steps(&chat_id) != begin.step {
            return;
        }
        if let Some(extensions) = self.extensions() {
            extensions.checks_failed(&chat_id);
        }
        if !row.alone && row.run.tries < row.run.most {
            row.run.tries += 1;
            let text = self.checks_prompt(row, false).await;
            match self.send_from(&chat_id, text, PromptOrigin::Check).await {
                Ok(ack) => {
                    row.sent_prompt = Some(ack.prompt_id);
                    row.run.sent = true;
                    return;
                }
                Err(error) => {
                    tracing::info!(%error, "a failed check could not go back to the agent");
                    row.run.tries -= 1;
                }
            }
        }
        self.checks_need_somebody(row).await;
    }

    /// Nobody acts on a failure by itself: a worker's coordinator is told, else the person is
    /// needed.
    pub(super) async fn checks_need_somebody(&self, row: &mut RunRow) {
        let Some(chat_id) = &row.run.chat_id else {
            return;
        };
        let said = self.checks_said(&row.run).await;
        row.run.needs = !self.coordinator_told_of_checks(chat_id, &said, false).await;
    }

    /// The commands may run something the person does not know. Only they can let it, so they are
    /// needed whoever else hears of it. The agent is told nothing: it is no failure to put right.
    async fn checks_ask(&self, row: &mut RunRow, begin: &Begin) {
        let Some(chat_id) = row.run.chat_id.clone() else {
            return;
        };
        let went_on = match row.run.cause {
            // They pressed it, and look at what it says.
            CheckCause::Person => true,
            CheckCause::Turn => self.checks().steps(&chat_id) != begin.step,
            CheckCause::Asked => false,
        };
        if went_on || self.shared().is_shutting_down() {
            return;
        }
        row.run.needs = true;
        let said = self.checks_said(&row.run).await;
        self.coordinator_told_of_checks(&chat_id, &said, true).await;
    }

    /// "Fix it": a failure goes back to the agent once, now, because the person asked. What the
    /// checks say after it stays with the person.
    pub async fn fix_checks(&self, chat_id: &str, run_id: &str) -> Result<CheckRun, SessionError> {
        self.fix_checks_by(chat_id, run_id, None).await
    }

    /// Fix from a bot link keeps the sender on the turn and every ordinary check of the run.
    pub async fn fix_checks_by(
        &self,
        chat_id: &str,
        run_id: &str,
        sender: Option<ghost_protocol::PromptSender>,
    ) -> Result<CheckRun, SessionError> {
        let _one = self.checks().sending.lock().await;
        let Reply::Run(newest) = self
            .checks_store(Command::Newest(chat_id.to_owned()))
            .await?
        else {
            return Err(unexpected());
        };
        let Some(mut row) = newest.map(|row| *row).filter(|row| row.run.id == run_id) else {
            return Err(refused(
                "The checks ran again since. Look at what they say now.",
            ));
        };
        if self.chat_checks_run(chat_id) {
            return Err(refused("The checks still run. Wait for what they say."));
        }
        if !row.run.state.wrong() {
            return Err(refused("These checks found nothing to fix."));
        }
        if row.run.sent {
            return Err(refused("The agent has this already."));
        }
        let text = self.checks_prompt(&row, true).await;
        let ack = match sender {
            Some(sender) => self.send_by(chat_id, text, sender).await?,
            None => self.send_from(chat_id, text, PromptOrigin::Check).await?,
        };
        row.sent_prompt = Some(ack.prompt_id);
        row.run.sent = true;
        row.run.needs = false;
        row.alone = true;
        self.checks_put(&row).await;
        Ok(row.run)
    }
}

/// The shell a run's commands go through: the one the chat's agent lives with.
fn shell_for(shells: Vec<Shell>, host: &AgentHost) -> Option<Shell> {
    match host {
        AgentHost::Native => shells.into_iter().next(),
        AgentHost::Wsl { distro } => shells
            .into_iter()
            .find(|shell| shell.kind == ShellKind::Wsl)
            .map(|shell| Shell {
                distro: Some(distro.clone()),
                ..shell
            }),
        AgentHost::Unsupported => None,
    }
}

/// Waits until `terminal`'s command ends or ran for `limit`, by a clock that a sleeping computer
/// does not move on.
async fn within(terminal: &Terminal, limit: Duration) -> Waited {
    let mut left = limit;
    loop {
        let step = left.min(TICK);
        let waited = terminal
            .wait(None, tokio::time::Instant::now() + step)
            .await;
        if waited != Waited::TimedOut {
            return waited;
        }
        left = left.saturating_sub(step);
        if left.is_zero() {
            return Waited::TimedOut;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result(state: CheckState) -> CheckResult {
        CheckResult {
            check_id: "check".into(),
            name: "Tests".into(),
            command: "true".into(),
            limit_minutes: 10,
            state,
            exit_code: None,
            terminal_id: None,
            started_at: None,
            ended_at: None,
        }
    }

    #[test]
    fn a_run_is_as_good_as_its_worst_check() {
        use CheckState::{Failed, Passed, Stopped, TimedOut};
        for (states, wanted) in [
            (&[Passed, Passed][..], Passed),
            (&[Passed, Failed, Stopped], Failed),
            (&[Stopped, TimedOut], Failed),
            (&[Passed, Stopped], Stopped),
        ] {
            let results: Vec<CheckResult> = states.iter().map(|state| result(*state)).collect();
            assert_eq!(outcome(&results), wanted, "{states:?}");
        }
    }

    #[test]
    fn a_chat_in_wsl_is_checked_in_its_own_distribution() {
        let shell = |kind| Shell {
            kind,
            label: String::new(),
            program: PathBuf::new(),
            distro: None,
        };
        let shells = || vec![shell(ShellKind::Bash), shell(ShellKind::Wsl)];
        assert_eq!(
            shell_for(shells(), &AgentHost::Native).map(|shell| shell.kind),
            Some(ShellKind::Bash)
        );
        let there = shell_for(
            shells(),
            &AgentHost::Wsl {
                distro: "Debian".into(),
            },
        )
        .unwrap();
        assert_eq!(
            (there.kind, there.distro.as_deref()),
            (ShellKind::Wsl, Some("Debian"))
        );
        assert_eq!(shell_for(shells(), &AgentHost::Unsupported), None);
        assert_eq!(
            shell_for(
                vec![shell(ShellKind::Bash)],
                &AgentHost::Wsl {
                    distro: "Debian".into()
                }
            ),
            None
        );
    }

    #[test]
    fn runs_in_one_folder_go_one_after_another_and_three_at_once_elsewhere() {
        let checks = Checks::default();
        let begin = |id: &str, folder: &str| {
            let (stop, _) = watch::channel(None);
            lock(&checks.runs).live.push(Live {
                run: CheckRun {
                    id: id.into(),
                    project_id: "project".into(),
                    chat_id: None,
                    turn_id: None,
                    cause: CheckCause::Person,
                    state: CheckState::Waiting,
                    reason: None,
                    note: None,
                    changed: None,
                    results: Vec::new(),
                    tries: 0,
                    most: 0,
                    sent: false,
                    needs: false,
                    picture: None,
                    started_at: 0,
                    ended_at: None,
                },
                folders: vec![PathBuf::from(folder)],
                holds: false,
                began: Instant::now(),
                stop,
                own: None,
            });
        };
        for (id, folder) in [
            ("a", "/one"),
            ("inside", "/one/packages/app"),
            ("b", "/two"),
            ("c", "/three"),
            ("d", "/four"),
        ] {
            begin(id, folder);
        }
        {
            let mut runs = lock(&checks.runs);
            assert_eq!(runs.of_page("project").unwrap().id, "a");
            runs.live[0].run.state = CheckState::Passed;
            assert_eq!(runs.of_page("project").unwrap().id, "inside");
            runs.live[0].run.chat_id = Some("chat".into());
            assert!(runs.of_chat("chat").next().is_none());
            assert!(
                runs.pending("chat"),
                "a reader must wait for the final write"
            );
            assert!(!runs.pending("another"));
            runs.live[0].run.state = CheckState::Waiting;
            assert_eq!(runs.of_chat("chat").next().unwrap().id, "a");
        }
        assert!(checks.take_turn("a"));
        assert!(!checks.take_turn("inside"), "the folder around it is taken");
        assert!(checks.take_turn("b") && checks.take_turn("c"));
        assert!(!checks.take_turn("d"), "three run");
        assert_eq!(checks.holding_in(&[PathBuf::from("/one")]), 1);
        checks.give_back("a");
        assert!(lock(&checks.runs).pending("chat"));
        assert!(
            !checks.take_turn("inside"),
            "it has ended only once it is saved"
        );
        assert!(checks.take_turn("d"));
        lock(&checks.runs).live.retain(|live| live.run.id != "a");
        assert!(!lock(&checks.runs).pending("chat"));
        checks.give_back("d");
        assert!(checks.take_turn("inside"));
    }
}
