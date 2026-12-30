//! Ghost proves the work (docs/checks.md): the commands a person added to a project as its checks,
//! run by Ghost itself after a turn that changed files, and what came out of them.
//!
//! * What a project's own files name is in [`suggest`]: rows to add, nothing more.
//! * Which turn changed files is found out in [`turns`], from what every chat's actor tells
//!   ([`Checks::saw`], [`Checks::rests`]).
//! * How a run goes, one after another in a folder, and what becomes of a failure is in [`runs`].
//! * What a command itself runs is read in [`recipe`], and [`known`] sees to it that this is what the
//!   person knows.
//! * What it is called for whoever does not see the chat is in [`words`].
//! * What the project's page looks like afterwards is in [`picture`].
//!
//! Only the person's own window adds or changes a check ([`Asker`]): a check runs commands on this
//! computer by itself. A bot, an agent and a phone may ask for a run of what is there.
//!
//! Nothing here holds the person up. Ghost quits without waiting for a check, a change to a folder
//! stops the checks in it, and so does the next turn that changes files.

mod known;
mod picture;
mod recipe;
mod runs;
mod suggest;
mod turns;
pub(crate) mod words;

use std::collections::HashMap;

use ghost_protocol::checks::{
    CheckCause, CheckInput, CheckRun, CheckState, CheckStop, CheckSuggestion, ChecksChange,
    LIMIT_MINUTES, MAX_CHECKS, MAX_COMMAND_BYTES, MAX_LIMIT_MINUTES, MAX_NAME_CHARS, MAX_SEND_BACK,
    ProjectCheck, ProjectChecks,
};
use tokio::sync::{broadcast, watch};

use super::*;
use crate::chatstore::checks::{Command, Place, Reply, RunRow};
use crate::project_env::Masker;
use known::Sums;
pub use picture::PageCamera;
use runs::Runs;

/// A folder that does not answer (a dead network share) holds nothing up for longer than this.
const FOLDER_WAIT: Duration = Duration::from_secs(5);

/// Who asks for something about a project's checks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asker {
    /// The person, in Ghost's own window on this computer.
    Person,
    /// An agent, through one of Ghost's tools.
    Agent,
    /// A bot, through its link.
    Bot,
    /// The person's phone, or the page that stands for it.
    Phone,
}

impl Asker {
    /// A check runs by itself on the person's computer, with their rights. So only they, here,
    /// add or change one, or say what becomes of a failure.
    fn may_change(self) -> Result<(), SessionError> {
        let who = match self {
            Asker::Person => return Ok(()),
            Asker::Agent => "An agent",
            Asker::Bot => "A bot",
            Asker::Phone => "A phone",
        };
        Err(SessionError::OptionInvalid(format!(
            "{who} cannot add or change a project's checks. Only the person can, on the project's page in Ghost on this computer. The checks that are there can be run."
        )))
    }

    fn cause(self) -> CheckCause {
        match self {
            Asker::Person => CheckCause::Person,
            Asker::Agent | Asker::Bot | Asker::Phone => CheckCause::Asked,
        }
    }

    /// What whoever runs an earlier run's checks again lets their commands do: the very texts that
    /// run shows as changed. Only the person sees them, so only they let anything.
    fn allows(self, before: &RunRow) -> Sums {
        if self != Asker::Person {
            return Sums::new();
        }
        before
            .run
            .results
            .iter()
            .zip(&before.sums)
            .filter(|(result, _)| result.changed.is_some())
            .filter_map(|(result, sum)| Some((result.check_id.clone(), sum.clone()?)))
            .collect()
    }
}

/// A chat's newest run, for whoever holds what the agent said against it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LastChecks {
    pub run: CheckRun,
    /// The end of what each check printed, in the order of the run's results, with the project's
    /// secrets masked.
    pub outputs: Vec<String>,
    /// The run in a sentence: "Tests failed (exit code 1)."
    pub said: String,
    /// It is about the chat's newest turn. After one that changed nothing the run before it stands,
    /// and is about an earlier turn.
    pub current: bool,
}

/// What the checks keep between turns.
pub(crate) struct Checks {
    manager: std::sync::OnceLock<Weak<Inner>>,
    /// What the chats' actors tell the engine. None while it is not started (tests, the CLI).
    events: Mutex<Option<mpsc::UnboundedSender<turns::Event>>>,
    /// Whether a check on this computer runs by itself. While none does, no turn is looked at.
    automatic: AtomicBool,
    /// What a Ghost that closed left open is put right, so a run may begin.
    ready: watch::Sender<bool>,
    runs: Mutex<Runs>,
    /// Moves when a run may have made room for another.
    moved: watch::Sender<u64>,
    /// How often each chat went on since Ghost started: a turn began, the person wrote or stopped
    /// it. A failure goes back by itself only while its chat stands where the turn left it.
    steps: Mutex<HashMap<String, u64>>,
    /// Of each chat its newest run, while a list says something about it.
    standing: Mutex<HashMap<String, CheckRun>>,
    /// Chats whose turn (this one) came to its end, until it is known whether it is checked.
    settling: Mutex<HashMap<String, String>>,
    changes: broadcast::Sender<ChecksChange>,
    camera: Mutex<Option<Arc<dyn PageCamera>>>,
    /// Sending a failure back and writing down as which prompt are one step for whoever asks what
    /// a turn answers.
    sending: tokio::sync::Mutex<()>,
    /// Tests: how many repositories were read as a turn began, and how many turns were looked at.
    #[cfg(test)]
    pub(super) read: AtomicU64,
    #[cfg(test)]
    pub(super) looked: AtomicU64,
}

impl Default for Checks {
    fn default() -> Self {
        Checks {
            manager: std::sync::OnceLock::new(),
            events: Mutex::new(None),
            automatic: AtomicBool::new(false),
            ready: watch::channel(false).0,
            runs: Mutex::new(Runs::default()),
            moved: watch::channel(0).0,
            steps: Mutex::new(HashMap::new()),
            standing: Mutex::new(HashMap::new()),
            settling: Mutex::new(HashMap::new()),
            changes: broadcast::channel(256).0,
            camera: Mutex::new(None),
            sending: tokio::sync::Mutex::new(()),
            #[cfg(test)]
            read: AtomicU64::new(0),
            #[cfg(test)]
            looked: AtomicU64::new(0),
        }
    }
}

impl Checks {
    /// The chat went on: what its last turn left is no longer how it stands.
    fn step(&self, chat_id: &str) {
        *lock(&self.steps).entry(chat_id.to_owned()).or_default() += 1;
    }

    fn steps(&self, chat_id: &str) -> u64 {
        lock(&self.steps).get(chat_id).copied().unwrap_or_default()
    }

    /// It is known whether a chat's turn is checked: if it is, its run stands in the list.
    fn settled(&self, chat_id: &str, turn_id: &str) {
        let mut settling = lock(&self.settling);
        if settling.get(chat_id).is_some_and(|turn| turn == turn_id) {
            settling.remove(chat_id);
            drop(settling);
            self.moved();
        }
    }

    /// Tells whoever shows checks that a run stands otherwise, or (without one) that a project's
    /// checks do.
    fn tell(&self, project_id: &str, run: Option<&CheckRun>) {
        if let Some(run) = run
            && let Some(chat_id) = &run.chat_id
        {
            let mut standing = lock(&self.standing);
            // An older run of the chat may still end after a newer one began.
            let newest = standing
                .get(chat_id)
                .is_none_or(|known| known.id == run.id || known.started_at <= run.started_at);
            if newest && run.stands() {
                standing.insert(chat_id.clone(), run.clone());
            } else if newest {
                standing.remove(chat_id);
            }
        }
        let _ = self.changes.send(ChecksChange {
            project_id: project_id.to_owned(),
            run: run.cloned(),
        });
    }
}

fn refused(message: impl Into<String>) -> SessionError {
    SessionError::OptionInvalid(message.into())
}

fn unexpected() -> SessionError {
    SessionError::Internal("the checks answered out of turn".into())
}

/// A check as the person wrote it, tidied, or what is wrong with it.
fn tidy(mut input: CheckInput) -> Result<CheckInput, SessionError> {
    input.name = input.name.split_whitespace().collect::<Vec<_>>().join(" ");
    input.command = input.command.replace("\r\n", "\n").trim().to_owned();
    if input.name.is_empty() {
        return Err(refused("Give the check a name, like Tests."));
    }
    if input.name.chars().count() > MAX_NAME_CHARS {
        return Err(refused(format!(
            "A check's name has at most {MAX_NAME_CHARS} characters."
        )));
    }
    if input.command.is_empty() {
        return Err(refused("Give the command that runs the check."));
    }
    if input.command.len() > MAX_COMMAND_BYTES {
        return Err(refused(
            "This command is too long. Put it into a script of the project and run that.",
        ));
    }
    if input
        .name
        .chars()
        .chain(input.command.chars().filter(|c| !matches!(c, '\n' | '\t')))
        .any(char::is_control)
    {
        return Err(refused(
            "There is a character in it that cannot be typed. Write it again.",
        ));
    }
    if !(1..=MAX_LIMIT_MINUTES).contains(&input.limit_minutes) {
        return Err(refused(format!(
            "A check may run for 1 to {MAX_LIMIT_MINUTES} minutes."
        )));
    }
    Ok(input)
}

/// What a chat's work is checked with: its project's checks for the folder it works in.
#[derive(Debug, Clone)]
struct Here {
    place: Place,
    /// The chat's folder as it is saved, and as every spelling of it reads.
    folder: PathBuf,
    key: PathBuf,
    /// The project's checks for this folder, or for the one its worktree was made from.
    checks: Vec<ProjectCheck>,
}

impl Here {
    fn automatic(&self) -> bool {
        self.checks.iter().any(|check| check.automatic)
    }
}

impl SessionManager {
    fn checks(&self) -> &Checks {
        &self.shared().checks
    }

    pub(super) async fn checks_store(&self, command: Command) -> Result<Reply, SessionError> {
        self.deps()
            .store
            .checks(command)
            .await
            .map_err(|error| storage_error(&error))
    }

    /// Starts the engine: from now on a turn that changes files is checked, where the person added
    /// checks. Runs a closed Ghost left open are marked stopped first.
    pub fn start_checks(&self) {
        let checks = self.checks();
        if checks.manager.set(Arc::downgrade(&self.inner)).is_err() {
            return;
        }
        let (sender, receiver) = mpsc::unbounded_channel();
        *lock(&checks.events) = Some(sender);
        let manager = self.clone();
        self.deps().rt.spawn(async move {
            manager.checks_catch_up().await;
            let weak = Arc::downgrade(&manager.inner);
            drop(manager);
            turns::engine(weak, receiver).await;
        });
    }

    async fn checks_catch_up(&self) {
        if let Err(error) = self.checks_store(Command::Unfinished).await {
            tracing::warn!(%error, "the checks a closed Ghost left running stay marked as running");
        }
        match self.checks_store(Command::Standing).await {
            Ok(Reply::Runs(rows)) => {
                let mut standing = lock(&self.checks().standing);
                for row in rows {
                    if let Some(chat_id) = row.run.chat_id.clone() {
                        standing.insert(chat_id, row.run);
                    }
                }
            }
            Ok(_) => {}
            Err(error) => tracing::warn!(%error, "what the checks said last could not be read"),
        }
        self.checks_automatic().await;
        self.checks().ready.send_replace(true);
    }

    /// Reads again whether any check on this computer runs by itself.
    async fn checks_automatic(&self) {
        if let Ok(Reply::Flag(automatic)) = self.checks_store(Command::Automatic).await {
            self.checks().automatic.store(automatic, Ordering::Release);
            if !automatic {
                // No chat is looked at any more, so none has anything to wait for.
                lock(&self.checks().settling).clear();
                self.checks().moved();
            }
        }
    }

    /// Runs as they begin, go on and end, and projects whose checks changed.
    pub fn checks_changes(&self) -> broadcast::Receiver<ChecksChange> {
        self.checks().changes.subscribe()
    }

    /// Whether `folders` of a project are worktrees Ghost made, by their resolved paths.
    async fn worktree_folders(&self) -> Vec<(PathBuf, PathBuf)> {
        let Ok(service) = self.worktrees() else {
            return Vec::new();
        };
        service
            .profile_records()
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|record| (PathBuf::from(record.path), PathBuf::from(record.source)))
            .collect()
    }

    /// Runs `work`, which reads folders, on a blocking thread; none when they do not answer.
    async fn on_disk<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let task = self.deps().rt.spawn_blocking(work);
        tokio::time::timeout(FOLDER_WAIT, task).await.ok()?.ok()
    }

    /// What `chat_id`'s work is checked with. `None` for a chat that is gone, has no folder of the
    /// person's, or is a side chat.
    async fn checks_here(&self, chat_id: &str) -> Result<Option<Here>, SessionError> {
        let Reply::Place(place) = self
            .checks_store(Command::ForChat(chat_id.to_owned()))
            .await?
        else {
            return Err(unexpected());
        };
        let Some(mut place) = place.filter(|place| !place.none) else {
            return Ok(None);
        };
        let Some(folder) = place.folder.clone().map(PathBuf::from) else {
            return Ok(None);
        };
        let all = std::mem::take(&mut place.checks);
        let worktrees = if all.is_empty() {
            Vec::new()
        } else {
            self.worktree_folders().await
        };
        let saved = folder.clone();
        let read = self
            .on_disk(move || {
                let key = live::normalize_path(folder);
                let mut sources = vec![key.clone()];
                // A worktree is checked as the folder it was made from is.
                sources.extend(
                    worktrees
                        .into_iter()
                        .filter(|(path, _)| live::normalize_path(path.clone()) == key)
                        .map(|(_, source)| live::normalize_path(source)),
                );
                let checks: Vec<ProjectCheck> = all
                    .into_iter()
                    .filter(|check| {
                        sources.contains(&live::normalize_path(PathBuf::from(&check.folder)))
                    })
                    .collect();
                (key, checks)
            })
            .await;
        Ok(read.map(|(key, checks)| Here {
            place: *place,
            folder: saved,
            key,
            checks,
        }))
    }

    /// A project's checks, what its files name beside them, and the last run from its page.
    pub async fn project_checks(&self, project_id: &str) -> Result<ProjectChecks, SessionError> {
        let Reply::Project(rows) = self
            .checks_store(Command::Project(project_id.to_owned()))
            .await?
        else {
            return Err(unexpected());
        };
        let Some(rows) = rows else {
            return Err(SessionError::Organization(
                "This project is no longer here.".into(),
            ));
        };
        let suggestions = self
            .check_suggestions(rows.folders.clone(), &rows.checks)
            .await;
        let run = lock(&self.checks().runs)
            .of_page(project_id)
            .cloned()
            .or(rows.run);
        Ok(ProjectChecks {
            project_id: project_id.to_owned(),
            checks: rows.checks,
            suggestions,
            send_back: rows.send_back,
            run,
            max_checks: MAX_CHECKS as u32,
            max_send_back: MAX_SEND_BACK,
            limit_minutes: LIMIT_MINUTES,
            max_limit_minutes: MAX_LIMIT_MINUTES,
        })
    }

    /// What the project's folders name that is not a check yet, each with a name of its own.
    async fn check_suggestions(
        &self,
        folders: Vec<(String, String)>,
        checks: &[ProjectCheck],
    ) -> Vec<CheckSuggestion> {
        let worktrees = self.worktree_folders().await;
        let found = self
            .on_disk(move || {
                let worktrees: Vec<PathBuf> = worktrees
                    .into_iter()
                    .map(|(path, _)| live::normalize_path(path))
                    .collect();
                folders
                    .into_iter()
                    .filter(|(_, path)| {
                        !worktrees.contains(&live::normalize_path(PathBuf::from(path)))
                    })
                    .map(|(id, path)| {
                        let found = suggest::found_in(Path::new(&path));
                        (id, path, found)
                    })
                    .collect::<Vec<_>>()
            })
            .await
            .unwrap_or_default();
        let mut taken: Vec<String> = checks
            .iter()
            .map(|check| check.name.to_lowercase())
            .collect();
        let mut suggestions = Vec::new();
        for (folder_id, folder, found) in found {
            for found in found {
                if checks
                    .iter()
                    .any(|check| check.folder_id == folder_id && check.command == found.command)
                {
                    continue;
                }
                let mut name = found.name;
                if taken.contains(&name.to_lowercase()) {
                    let place = Path::new(&folder)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    name = format!("{name} in {place}")
                        .chars()
                        .take(MAX_NAME_CHARS)
                        .collect::<String>()
                        .trim_end()
                        .to_owned();
                }
                taken.push(name.to_lowercase());
                suggestions.push(CheckSuggestion {
                    name,
                    command: found.command,
                    folder_id: folder_id.clone(),
                    folder: folder.clone(),
                    from: found.from,
                    runs: found.runs,
                });
            }
        }
        suggestions
    }

    /// Writes one change of the person's to a project's checks, then reads them again.
    async fn checks_write(
        &self,
        project_id: &str,
        command: Command,
    ) -> Result<ProjectChecks, SessionError> {
        match self.checks_store(command).await? {
            Reply::Done => {}
            Reply::Refused(why) => return Err(refused(why)),
            _ => return Err(unexpected()),
        }
        self.checks_automatic().await;
        self.checks().tell(project_id, None);
        self.project_checks(project_id).await
    }

    /// Adds a check, or changes the one `input` names.
    pub async fn save_check(
        &self,
        asker: Asker,
        project_id: &str,
        input: CheckInput,
    ) -> Result<ProjectChecks, SessionError> {
        asker.may_change()?;
        let input = tidy(input)?;
        let new = crate::ids::new_id();
        let id = input.id.clone().unwrap_or_else(|| new.clone());
        let command = input.command.clone();
        let another = self.check_folder(project_id, &input).await?;
        let mut known = None;
        let mut reading = None;
        if let Some((folder_id, folder)) = another.clone() {
            let manager = self.clone();
            let (project, command) = (project_id.to_owned(), command.clone());
            let mut read = self
                .deps()
                .rt
                .spawn(async move { manager.checks_read(project, folder, command).await });
            match tokio::time::timeout(self.shared().knobs.check_read, &mut read).await {
                Ok(done) => known = done.ok().flatten().map(|recipe| (folder_id, recipe)),
                Err(_) => reading = Some((folder_id, read)),
            }
        }
        let page = self
            .checks_write(
                project_id,
                Command::Save {
                    project_id: project_id.to_owned(),
                    id: new,
                    input,
                    known,
                },
            )
            .await?;
        if another.is_some() {
            self.checks_dropped(&id);
        }
        // A large folder keeps nobody waiting: what stood there is written down when it is read.
        if let Some((folder_id, read)) = reading {
            let manager = self.clone();
            self.deps().rt.spawn(async move {
                let Ok(Some(recipe)) = read.await else { return };
                let allowed = Command::Allow {
                    check_id: id,
                    command,
                    folder_id,
                    recipe,
                };
                if let Err(error) = manager.checks_store(allowed).await {
                    tracing::warn!(%error, "what a new check runs was not kept, so its first run asks");
                }
            });
        }
        Ok(page)
    }

    /// The folder a check is saved for, when its command or its folder is another one than before:
    /// then what it runs is read there. `None` when both stay as they are.
    async fn check_folder(
        &self,
        project_id: &str,
        input: &CheckInput,
    ) -> Result<Option<(String, PathBuf)>, SessionError> {
        let Reply::Project(Some(rows)) = self
            .checks_store(Command::Project(project_id.to_owned()))
            .await?
        else {
            // The write says what is wrong.
            return Ok(None);
        };
        let before = rows
            .checks
            .iter()
            .find(|check| Some(&check.id) == input.id.as_ref());
        let folder = match input
            .folder_id
            .as_ref()
            .or(before.map(|check| &check.folder_id))
        {
            Some(wanted) => rows.folders.iter().find(|(id, _)| id == wanted),
            None => rows.folders.first(),
        };
        let Some((folder_id, folder)) = folder else {
            return Ok(None);
        };
        if before
            .is_some_and(|check| check.command == input.command && check.folder_id == *folder_id)
        {
            return Ok(None);
        }
        Ok(Some((folder_id.clone(), PathBuf::from(folder))))
    }

    /// A check that was removed, or is another command now, does not go on as it was.
    fn checks_dropped(&self, id: &str) {
        self.checks().stop_where(CheckStop::Person, |run, _| {
            run.results
                .iter()
                .any(|result| result.check_id == id && result.state.open())
        });
    }

    pub async fn remove_check(
        &self,
        asker: Asker,
        project_id: &str,
        id: &str,
    ) -> Result<ProjectChecks, SessionError> {
        asker.may_change()?;
        let page = self
            .checks_write(
                project_id,
                Command::Remove {
                    project_id: project_id.to_owned(),
                    id: id.to_owned(),
                },
            )
            .await?;
        self.checks_dropped(id);
        Ok(page)
    }

    /// Puts a project's checks into this order: they run in it.
    pub async fn order_checks(
        &self,
        asker: Asker,
        project_id: &str,
        ids: Vec<String>,
    ) -> Result<ProjectChecks, SessionError> {
        asker.may_change()?;
        self.checks_write(
            project_id,
            Command::Order {
                project_id: project_id.to_owned(),
                ids,
            },
        )
        .await
    }

    /// How often a project's failures go back to the agent by themselves; none tells the person.
    pub async fn set_checks_rule(
        &self,
        asker: Asker,
        project_id: &str,
        send_back: u32,
    ) -> Result<ProjectChecks, SessionError> {
        asker.may_change()?;
        if send_back > MAX_SEND_BACK {
            return Err(refused(format!(
                "A failure goes back to the agent at most {MAX_SEND_BACK} times by itself."
            )));
        }
        self.checks_write(
            project_id,
            Command::Rule {
                project_id: project_id.to_owned(),
                send_back,
            },
        )
        .await
    }

    /// A chat's runs, the oldest first, as they stand now.
    pub async fn chat_checks(&self, chat_id: &str) -> Result<Vec<CheckRun>, SessionError> {
        let Reply::Runs(rows) = self.checks_store(Command::Runs(chat_id.to_owned())).await? else {
            return Err(unexpected());
        };
        let mut found: Vec<CheckRun> = rows.into_iter().map(|row| row.run).collect();
        let runs = lock(&self.checks().runs);
        for run in runs.of_chat(chat_id) {
            match found.iter_mut().find(|known| known.id == run.id) {
                Some(known) => known.clone_from(run),
                None => found.push(run.clone()),
            }
        }
        Ok(found)
    }

    /// The end of what each check of a run printed, in the order of its results; of one that runs
    /// now, what it printed so far. Its secrets are masked: those the run has, which stay with it
    /// while it runs, and those the project has by now ([`Self::checks_masker`]).
    pub async fn checks_output(&self, run_id: &str) -> Result<Vec<String>, SessionError> {
        let mut row = self.checks_row(run_id).await?;
        let runs = |row: &RunRow| {
            row.run
                .results
                .iter()
                .position(|result| result.state == CheckState::Running)
        };
        // A run that is over took its secrets along, and what it printed is saved by then.
        if runs(&row).is_some() && self.checks().own_masker(run_id).is_none() {
            row = self.checks_row(run_id).await?;
        }
        let masker = self.checks_masker(&row.run).await;
        let mut outputs = self.checks_shown(masker.as_ref(), row.outputs.clone());
        if let Some(at) = runs(&row)
            && self.checks().own_masker(run_id).is_some()
            && let Some(terminals) = self.agent_terminals()
            && let Some(terminal) = row.run.results[at]
                .terminal_id
                .as_deref()
                .and_then(|id| terminals.by_id(id))
        {
            outputs[at] = match &masker {
                Some(masker) => self.checks_printed(&terminal, masker, false),
                None => words::UNSAFE.to_owned(),
            };
        }
        Ok(outputs)
    }

    async fn checks_row(&self, run_id: &str) -> Result<RunRow, SessionError> {
        match self.checks_store(Command::Run(run_id.to_owned())).await? {
            Reply::Run(Some(row)) => Ok(*row),
            Reply::Run(None) => Err(refused("These checks are no longer kept.")),
            _ => Err(unexpected()),
        }
    }

    /// What the project's checks said last about `chat_id`'s work: its newest run, going on or
    /// ended. `None` for a chat without one.
    pub async fn last_checks(&self, chat_id: &str) -> Option<LastChecks> {
        let Ok(Reply::Run(Some(row))) =
            self.checks_store(Command::Newest(chat_id.to_owned())).await
        else {
            return None;
        };
        let live = lock(&self.checks().runs)
            .of_chat(chat_id)
            .find(|run| run.id == row.run.id)
            .cloned();
        let current = matches!(
            self.checks_store(Command::Current(row.run.id.clone()))
                .await,
            Ok(Reply::Flag(true))
        );
        let masker = self.checks_masker(&row.run).await;
        let run = self.checks_for_others(&live.unwrap_or(row.run), masker.as_ref());
        Some(LastChecks {
            said: words::said(&run),
            outputs: self.checks_shown(masker.as_ref(), row.outputs),
            run,
            current,
        })
    }

    /// Whether a chat's checks have yet to say something about its work: they run or wait to, or
    /// its last turn is still being looked at.
    pub fn checks_pending(&self, chat_id: &str) -> bool {
        lock(&self.checks().settling).contains_key(chat_id) || self.chat_checks_run(chat_id)
    }

    /// Waits until a chat's checks have said what they have to say, at most `limit`; false when
    /// they have not by then. Whoever tells somebody that a chat finished asks this first. A
    /// failure may have gone back to the agent meanwhile, so look at the chat again after it.
    pub async fn checks_settled(&self, chat_id: &str, limit: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + limit;
        loop {
            let mut moved = self.checks().moved.subscribe();
            if !self.checks_pending(chat_id) {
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

    /// Whether checks run or wait anywhere: the computer stays awake for them as for an agent.
    pub fn checks_running(&self) -> bool {
        !self.checks().running().is_empty()
    }

    /// Of every chat a list shows its newest run, when a list says something about it.
    pub fn checks_standing(&self) -> Vec<CheckRun> {
        lock(&self.checks().standing).values().cloned().collect()
    }

    /// The person saw what a chat's checks said: it no longer asks for them.
    pub async fn checks_seen(&self, chat_id: &str) -> Result<(), SessionError> {
        let told = {
            let mut standing = lock(&self.checks().standing);
            match standing.get_mut(chat_id).filter(|run| run.needs) {
                Some(run) => {
                    run.needs = false;
                    Some(run.clone())
                }
                None => None,
            }
        };
        let Some(run) = told else {
            return Ok(());
        };
        self.checks_store(Command::Seen(chat_id.to_owned())).await?;
        self.checks().tell(&run.project_id, Some(&run));
        Ok(())
    }

    /// The person stopped the chat: what its checks find is told to them, not to the agent.
    pub(super) fn checks_leave_be(&self, chat_id: &str) {
        self.checks().step(chat_id);
    }

    /// Stops a run, whether it runs or waits.
    pub fn stop_checks(&self, run_id: &str) {
        self.checks()
            .stop_where(CheckStop::Person, |run, _| run.id == run_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small invented project.
    pub(super) fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    fn input(name: &str, command: &str, limit_minutes: u32) -> CheckInput {
        CheckInput {
            id: None,
            name: name.into(),
            command: command.into(),
            limit_minutes,
            automatic: true,
            folder_id: None,
        }
    }

    #[test]
    fn a_check_is_tidied_and_one_that_cannot_be_is_refused_with_what_to_do() {
        let tidied = tidy(input(
            "  Unit \n tests ",
            "\r\n npm test\r\nnpm run lint \n",
            10,
        ))
        .unwrap();
        assert_eq!(
            (tidied.name.as_str(), tidied.command.as_str()),
            ("Unit tests", "npm test\nnpm run lint")
        );
        tidy(input("T", "a\tb", 1)).unwrap();
        tidy(input(
            &"é".repeat(MAX_NAME_CHARS),
            "true",
            MAX_LIMIT_MINUTES,
        ))
        .unwrap();
        for (input, wanted) in [
            (input(" \n", "true", 10), "Give the check a name"),
            (
                input(&"n".repeat(MAX_NAME_CHARS + 1), "true", 10),
                "at most 40 characters",
            ),
            (input("Tests", " \n ", 10), "Give the command"),
            (
                input("Tests", &"x".repeat(MAX_COMMAND_BYTES + 1), 10),
                "Put it into a script",
            ),
            (input("Te\u{1b}sts", "true", 10), "cannot be typed"),
            (input("Tests", "true\u{0}", 10), "cannot be typed"),
            (input("Tests", "true", 0), "1 to 240 minutes"),
            (
                input("Tests", "true", MAX_LIMIT_MINUTES + 1),
                "1 to 240 minutes",
            ),
        ] {
            let said = tidy(input).unwrap_err().to_string();
            assert!(said.contains(wanted), "{said}");
        }
    }
}
