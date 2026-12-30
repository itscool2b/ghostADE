//! The agents a person added (docs/more-agents.md), as the window works with them: adding and
//! removing, a command of their own, what each is started with, and signing in. Their records and
//! programs are the detector's; who may start one, and with what, is decided here.
//!
//! An added agent is somebody else's program:
//!
//! - Nothing of it runs before the person added it. Asking it what it can do is one short run in an
//!   empty folder, without a chat, and it is ended with everything it started.
//! - Its chats begin at Ask, whatever new chats begin at otherwise ([`first_access`]).
//! - Only the person starts it, until they let bots and Software Factory start it too
//!   ([`SessionManager::set_agent_unattended`]).

use super::closing::{Of, WorkKind};
use super::project_env::{AppliedEnv, LogSecrets};
use super::*;
use crate::project_env::{
    ChatEnv, EnvError, MAX_BYTES, MAX_VARS, Masker, OpenVar, ProjectEnv, SealedVar,
    check_agent_name, check_value,
};
use ghost_agents::added::{OwnAgent, SealedVariable};
use ghost_agents::{AgentSpec, LaunchError};
use ghost_drivers::acp::errand::{self, Errand, Refused};
use ghost_drivers::acp::wire::{AuthMethodKind, InitializeReply};
use ghost_process::{EnvKey, LaunchSpec, ProcessCwd, SpawnSpec};
use ghost_protocol::added::{
    AddingAgent, AgentAnswer, AgentVariable, AgentVariableInput, MoreAgents, OwnAgentInput,
    plain_line,
};
use std::collections::{BTreeMap, BTreeSet};
use tokio::sync::watch;

const UNAVAILABLE: &str = "Variables for agents cannot be kept in this build.";

/// Said when the person ended a question or a sign-in themselves.
const STOPPED: &str = "Stopped.";

/// The most arguments and variables a sign-in of the agent's own may name for its terminal.
const MAX_WORDS: usize = 64;

/// What is asked under this name is a command that is not kept yet.
const TRYING: &str = "a command being tried";

/// What is under way with added agents, and the key of their variables.
#[derive(Default)]
pub(crate) struct AddedAgents {
    /// One for this computer, as the agents are.
    keys: Mutex<Option<Arc<ProjectEnv>>>,
    /// The runs without a chat, one for each agent at a time.
    running: Mutex<HashMap<String, watch::Sender<bool>>>,
}

impl AddedAgents {
    pub(crate) fn keys(&self) -> Option<Arc<ProjectEnv>> {
        lock(&self.keys).clone()
    }

    fn begin(&self, id: &str) -> Result<watch::Receiver<bool>, SessionError> {
        let mut running = lock(&self.running);
        if running.contains_key(id) {
            return Err(SessionError::AgentUnavailable(
                "It is being asked already. Wait for that to end, or stop it.".into(),
            ));
        }
        let (stop, stopped) = watch::channel(false);
        running.insert(id.to_owned(), stop);
        Ok(stopped)
    }

    fn stop(&self, id: &str) {
        if let Some(stop) = lock(&self.running).get(id) {
            stop.send_replace(true);
        }
    }

    /// Ghost closes: no program that was only asked something outlives it.
    pub(super) fn stop_all(&self) {
        for stop in lock(&self.running).values() {
            stop.send_replace(true);
        }
    }
}

/// A run under way. However it ends, the next one may begin.
struct Running {
    shared: Arc<Shared>,
    id: String,
}

impl Drop for Running {
    fn drop(&mut self) {
        lock(&self.shared.added.running).remove(&self.id);
    }
}

/// What a variable of `id` is sealed for.
fn scope(id: &str) -> String {
    format!("agent:{id}")
}

fn kept(variable: SealedVar) -> SealedVariable {
    SealedVariable {
        name: variable.name,
        secret: variable.secret,
        nonce: variable.nonce,
        sealed: variable.sealed,
        updated_at: variable.updated_at,
    }
}

fn sealed(variable: SealedVariable) -> SealedVar {
    SealedVar {
        name: variable.name,
        secret: variable.secret,
        nonce: variable.nonce,
        sealed: variable.sealed,
        updated_at: variable.updated_at,
    }
}

/// The errors of the seal speak of a project's variables.
fn variables_error(error: EnvError) -> String {
    match error {
        EnvError::KeyLost => "The key that opens this agent's variables is gone from this computer's secure storage. Give their values again.".into(),
        EnvError::Storage(error) => format!("The variables could not be saved. {error}"),
        other => other.to_string(),
    }
}

/// Opens the variables of an added agent, off the async threads: the key's store may block.
async fn opened(
    detector: &Detector,
    keys: Option<Arc<ProjectEnv>>,
    id: &str,
) -> Result<Vec<OpenVar>, String> {
    let variables: Vec<SealedVar> = detector
        .sealed_variables(id)
        .into_iter()
        .map(sealed)
        .collect();
    if variables.is_empty() {
        return Ok(Vec::new());
    }
    let keys = keys.ok_or(UNAVAILABLE)?;
    let scope = scope(id);
    tokio::task::spawn_blocking(move || keys.open_vars(&scope, variables))
        .await
        .unwrap_or_else(|_| Err(EnvError::Vault("Reading the variables stopped.".into())))
        .map_err(variables_error)
}

/// What an added agent starts with. One that cannot be read stops the start: without a key it
/// needs, the agent would fail in words nobody could follow.
async fn start_variables(
    detector: &Detector,
    keys: Option<Arc<ProjectEnv>>,
    id: &str,
) -> Result<ChatEnv, String> {
    let variables = opened(detector, keys, id).await?;
    let unread: Vec<&str> = variables
        .iter()
        .filter(|variable| variable.value.is_none())
        .map(|variable| variable.name.as_str())
        .collect();
    if !unread.is_empty() {
        return Err(format!(
            "Ghost cannot read {} any more. Give {} again on the Agents page.",
            unread.join(", "),
            if unread.len() == 1 {
                "its value"
            } else {
                "their values"
            }
        ));
    }
    Ok(ChatEnv::new(None, variables))
}

/// Gives a chat's start what the person set for an added agent, after the project's variables: the
/// agent's own win. Its secrets are hidden in the chat and in the log as the project's are.
pub(super) async fn with_variables(
    detector: &Detector,
    keys: Option<Arc<ProjectEnv>>,
    spec: &AgentSpec,
    mut launch: LaunchSpec,
    mut applied: AppliedEnv,
) -> Result<(LaunchSpec, AppliedEnv), String> {
    let variables = start_variables(detector, keys, spec.id).await?;
    if variables.vars.is_empty() {
        return Ok((launch, applied));
    }
    launch.set_env.extend(variables.command_vars());
    applied.masker = Masker::new(&variables).keeping(&applied.masker);
    applied.log_secrets.0.extend(LogSecrets::of(&variables).0);
    Ok((launch, applied))
}

/// The access a chat with this agent begins at. A program Ghost does not know asks before
/// everything, whatever new chats begin at otherwise; the person can choose more in the chat.
pub(super) fn first_access(detector: &Detector, agent_id: &str, chosen: Autonomy) -> Autonomy {
    if detector.is_added(agent_id) {
        Autonomy::Ask
    } else {
        chosen
    }
}

/// Why a chat's agent cannot start when it is not among this computer's agents.
pub(super) fn not_here(agent_id: &str) -> String {
    match ghost_agents::name_of(agent_id) {
        Some(name) => format!(
            "{name} is not among your agents any more. Add it again on the Agents page, or hand this chat to another agent."
        ),
        None => SessionError::UnknownAgent(agent_id.to_owned()).to_string(),
    }
}

/// Checks variables as the person gave them, before any is sealed.
fn check_variables(inputs: &[AgentVariableInput]) -> Result<(), SessionError> {
    if inputs.len() > MAX_VARS {
        return Err(SessionError::OptionInvalid(format!(
            "An agent holds at most {MAX_VARS} variables."
        )));
    }
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut bytes = 0;
    for input in inputs {
        check_agent_name(&input.name).map_err(SessionError::OptionInvalid)?;
        if let Some(value) = &input.value {
            check_value(&input.name, value).map_err(SessionError::OptionInvalid)?;
            bytes += input.name.len() + value.len();
        }
        // Windows reads names without case.
        if !seen.insert(input.name.to_ascii_uppercase()) {
            return Err(SessionError::OptionInvalid(format!(
                "{} is listed twice. Keep one.",
                input.name
            )));
        }
    }
    if bytes > MAX_BYTES {
        return Err(SessionError::OptionInvalid(format!(
            "The variables are too long: an agent holds {} KB of them.",
            MAX_BYTES / 1024
        )));
    }
    Ok(())
}

fn refused(reason: String) -> SessionError {
    SessionError::AgentUnavailable(reason)
}

impl SessionManager {
    /// Gives this computer's key for the variables of added agents. Without one (tests, the CLI)
    /// they keep none.
    pub fn set_agent_variable_keys(&self, keys: Option<Arc<ProjectEnv>>) {
        *lock(&self.shared().added.keys) = keys;
    }

    fn added_agent(&self, id: &str) -> Result<AgentSpec, SessionError> {
        let detector = &self.deps().detector;
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        detector
            .spec(id)
            .filter(|_| detector.is_added(id))
            .ok_or_else(|| refused(not_here(id)))
    }

    /// The public list. `refresh`: the person pressed Refresh, so the network is asked now.
    pub async fn more_agents(&self, refresh: bool) -> Result<MoreAgents, SessionError> {
        self.deps()
            .detector
            .more_agents(refresh)
            .await
            .map_err(refused)
    }

    /// How large an agent of the list is, when its place says so.
    pub async fn offered_agent_size(&self, id: &str) -> Option<u64> {
        self.deps().detector.offer_size(id).await
    }

    /// The agents on their way in, and the ones that did not make it.
    pub fn adding_agents(&self) -> Vec<AddingAgent> {
        self.deps().detector.adding_agents()
    }

    /// Adds an agent of the list, once the person read what it is and pressed Add. Ghost puts its
    /// program into its own folder, then asks it once what it can do. False: the person stopped it.
    /// It goes on when its caller is gone, and Ghost does not close over it unasked.
    pub async fn add_agent(&self, id: &str, version: &str) -> Result<bool, SessionError> {
        let name = self
            .deps()
            .detector
            .offered_name(id)
            .unwrap_or_else(|| id.to_owned());
        let work = self.begin(WorkKind::Install, Of::Named(name))?;
        let (manager, id, version) = (self.clone(), id.to_owned(), version.to_owned());
        self.deps()
            .rt
            .spawn(async move {
                let _work = work;
                let (asker, asked) = (manager.clone(), id.clone());
                manager
                    .deps()
                    .detector
                    .add_agent(&id, &version, move || async move {
                        // What it says, or why it says nothing, stands on its page.
                        let _ = asker.check_added_agent(&asked).await;
                    })
                    .await
                    .map_err(refused)
            })
            .await
            .map_err(|_| SessionError::Internal("Adding the agent stopped.".into()))?
    }

    /// Stops an agent on its way in, or puts away the line of one that did not make it.
    pub fn stop_adding_agent(&self, id: &str) {
        self.shared().added.stop(id);
        self.deps().detector.stop_adding(id);
    }

    /// Takes an added agent out again: its program and its variables go, its chats stay.
    pub async fn remove_added_agent(&self, id: &str) -> Result<(), SessionError> {
        let name = self.added_agent(id)?.name;
        self.refuse_while_working(id, "Remove it").await?;
        self.shared().added.stop(id);
        let stopped = self
            .stop_unless_working(StopScope::Chats(self.chats_with(id).await?))
            .await;
        if !stopped.kept.is_empty() || !stopped.stopping.is_empty() {
            return Err(refused(format!(
                "{name} still runs in a chat. Stop it there, then remove it."
            )));
        }
        let (manager, id) = (self.clone(), id.to_owned());
        self.deps()
            .rt
            .spawn(async move { manager.deps().detector.remove_agent(&id).await })
            .await
            .map_err(|_| SessionError::Internal("Removing the agent stopped.".into()))?
            .map_err(refused)
    }

    /// Starts a command of the person's own once, to say whether it is an agent. Nothing is kept.
    pub async fn try_own_agent(&self, input: OwnAgentInput) -> Result<AgentAnswer, SessionError> {
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        check_variables(&input.variables)?;
        let mut launch = self
            .deps()
            .detector
            .own_launch(&input.command)
            .await
            .map_err(SessionError::OptionInvalid)?;
        let variables = self
            .given_variables(input.id.as_deref(), input.variables)
            .await?;
        launch.set_env.extend(variables.command_vars());
        let reply = self
            .run_errand(TRYING, Errand::Ask, launch, &variables)
            .await?;
        Ok(errand::answer(&reply, now_millis()))
    }

    /// Ends what [`try_own_agent`](Self::try_own_agent) started.
    pub fn stop_trying_agent(&self) {
        self.shared().added.stop(TRYING);
    }

    /// Keeps a command of the person's own, new or changed, and gives its id. It is asked what it
    /// can do right after, and its idle chats start again with it before their next message.
    pub async fn save_own_agent(&self, input: OwnAgentInput) -> Result<String, SessionError> {
        let detector = &self.deps().detector;
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        check_variables(&input.variables)?;
        let id = match input.id {
            Some(id) => self.added_agent(&id)?.id.to_owned(),
            None => detector.own_agent_id(&input.name),
        };
        let variables = self.seal_variables(&id, input.variables).await?;
        detector
            .save_own_agent(OwnAgent {
                id: id.clone(),
                name: input.name,
                command: input.command,
                variables,
            })
            .await
            .map_err(SessionError::OptionInvalid)?;
        self.agent_changed(&id).await;
        self.check_behind(&id);
        Ok(id)
    }

    /// The variables of an added agent, a secret one without its value.
    pub async fn agent_variables(&self, id: &str) -> Result<Vec<AgentVariable>, SessionError> {
        self.added_agent(id)?;
        Ok(
            opened(&self.deps().detector, self.shared().added.keys(), id)
                .await
                .map_err(refused)?
                .into_iter()
                .map(|variable| AgentVariable {
                    unreadable: variable.value.is_none(),
                    value: variable
                        .value
                        .filter(|_| !variable.secret)
                        .map(|value| value.to_string()),
                    name: variable.name,
                    secret: variable.secret,
                })
                .collect(),
        )
    }

    /// Replaces what an added agent is started with, all of it or nothing. The agent is asked
    /// again, and its chats start it again before their next message.
    pub async fn set_agent_variables(
        &self,
        id: &str,
        inputs: Vec<AgentVariableInput>,
    ) -> Result<(), SessionError> {
        self.added_agent(id)?;
        check_variables(&inputs)?;
        let variables = self.seal_variables(id, inputs).await?;
        self.deps()
            .detector
            .set_sealed_variables(id, variables)
            .await
            .map_err(refused)?;
        self.agent_changed(id).await;
        self.check_behind(id);
        Ok(())
    }

    /// Seals what the person gave for `id`. A variable without a value keeps the one it has, and
    /// one that was a secret stays one: its value would come back out otherwise.
    async fn seal_variables(
        &self,
        id: &str,
        inputs: Vec<AgentVariableInput>,
    ) -> Result<Vec<SealedVariable>, SessionError> {
        if inputs.is_empty() {
            return Ok(Vec::new());
        }
        let keys = self
            .shared()
            .added
            .keys()
            .ok_or_else(|| refused(UNAVAILABLE.into()))?;
        if let Some(why) = keys.unavailable() {
            return Err(refused(why));
        }
        let mut there: BTreeMap<String, SealedVariable> = self
            .deps()
            .detector
            .sealed_variables(id)
            .into_iter()
            .map(|variable| (variable.name.clone(), variable))
            .collect();
        let (scope, now) = (scope(id), now_millis());
        tokio::task::spawn_blocking(move || {
            inputs
                .into_iter()
                .map(|input| match input.value {
                    Some(value) => keys
                        .seal(&scope, &input.name, input.secret, &value, now)
                        .map(kept)
                        .map_err(|error| refused(variables_error(error))),
                    None => there
                        .remove(&input.name)
                        .map(|variable| SealedVariable {
                            secret: variable.secret || input.secret,
                            ..variable
                        })
                        .ok_or_else(|| {
                            SessionError::OptionInvalid(format!("Give {} a value.", input.name))
                        }),
                })
                .collect()
        })
        .await
        .map_err(|_| SessionError::Internal("Sealing the variables stopped.".into()))?
    }

    /// The variables of a command being tried: what was typed, and for one that is changed, the
    /// values it has already.
    async fn given_variables(
        &self,
        id: Option<&str>,
        inputs: Vec<AgentVariableInput>,
    ) -> Result<ChatEnv, SessionError> {
        let mut there = match id {
            Some(id) if inputs.iter().any(|input| input.value.is_none()) => {
                self.added_agent(id)?;
                opened(&self.deps().detector, self.shared().added.keys(), id)
                    .await
                    .map_err(refused)?
            }
            _ => Vec::new(),
        };
        let now = now_millis();
        let variables = inputs
            .into_iter()
            .map(|input| match input.value {
                Some(value) => Ok(OpenVar {
                    name: input.name,
                    secret: input.secret,
                    value: Some(value.into()),
                    updated_at: now,
                }),
                None => there
                    .iter()
                    .position(|variable| variable.name == input.name && variable.value.is_some())
                    .map(|at| there.swap_remove(at))
                    .ok_or_else(|| {
                        SessionError::OptionInvalid(format!("Give {} a value.", input.name))
                    }),
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ChatEnv::new(None, variables))
    }

    /// Asks an added agent what it is and what it can do, and keeps what it said, or why it said
    /// nothing.
    pub async fn check_added_agent(&self, id: &str) -> Result<AgentAnswer, SessionError> {
        self.added_agent(id)?;
        let asked = async {
            let (launch, variables) = self.added_launch(id).await?;
            self.run_errand(id, Errand::Ask, launch, &variables).await
        }
        .await
        .map(|reply| errand::answer(&reply, now_millis()));
        let told = match &asked {
            Ok(answer) => Ok(answer.clone()),
            Err(SessionError::AgentUnavailable(reason)) if reason != STOPPED => Err(reason.clone()),
            // Ended by the person or with Ghost: it says nothing about the agent.
            Err(_) => return asked,
        };
        self.deps()
            .detector
            .set_answer(id, told)
            .await
            .map_err(refused)?;
        asked
    }

    /// [`check_added_agent`](Self::check_added_agent) for a caller that does not wait for it.
    pub(super) fn check_behind(&self, id: &str) {
        let (manager, id) = (self.clone(), id.to_owned());
        self.deps().rt.spawn(async move {
            let _ = manager.check_added_agent(&id).await;
        });
    }

    /// Has an added agent sign in by itself, the way of its own the person chose: usually it opens
    /// a page in the browser and answers once they are done there. The way is remembered, for the
    /// agents that want it named at every start.
    pub async fn sign_in_added_agent(&self, id: &str, method: &str) -> Result<(), SessionError> {
        let (launch, variables) = self.added_launch(id).await?;
        let reply = self
            .run_errand(id, Errand::SignIn(method), launch, &variables)
            .await?;
        let detector = &self.deps().detector;
        detector
            .set_signed_in_with(id, Some(method.to_owned()))
            .await
            .map_err(refused)?;
        detector
            .set_answer(id, Ok(errand::answer(&reply, now_millis())))
            .await
            .map_err(refused)?;
        self.agent_changed(id).await;
        Ok(())
    }

    /// Ends a question to an added agent, or a sign-in the person no longer wants.
    pub fn stop_asking_agent(&self, id: &str) {
        self.shared().added.stop(id);
    }

    /// The terminal an added agent signs in with: its own program, with the arguments and the
    /// variables it names for that. They are asked of the agent now, never taken from the window.
    pub async fn prepare_added_sign_in(
        &self,
        id: &str,
        method: &str,
    ) -> Result<SpawnSpec, SessionError> {
        let name = self.added_agent(id)?.name;
        let (mut launch, variables) = self.added_launch(id).await?;
        let reply = self
            .run_errand(id, Errand::Ask, launch.clone(), &variables)
            .await?;
        let offered = reply
            .auth_methods
            .into_iter()
            .find(|offered| offered.id == method && offered.kind == AuthMethodKind::Terminal)
            .ok_or_else(|| {
                refused(format!(
                    "{name} does not offer this way to sign in any more."
                ))
            })?;
        let strange = |text: &str| text.contains('\0');
        if offered.args.len() > MAX_WORDS
            || offered.env.len() > MAX_WORDS
            || offered.args.iter().any(|word| strange(word))
            || offered.env.iter().any(|(name, value)| {
                name.is_empty() || name.contains('=') || strange(name) || strange(value)
            })
        {
            return Err(refused(format!(
                "{name} describes its sign-in in a way Ghost cannot start."
            )));
        }
        let env = self.deps().env.get().await;
        let folder = login::home(&env)?;
        launch.label = format!("{name} sign-in");
        launch.args.extend(offered.args.into_iter().map(Into::into));
        launch.set_env.extend(
            offered
                .env
                .into_iter()
                // Where programs are looked for stays the computer's own.
                .filter(|(name, _)| EnvKey::from(name.as_str()) != EnvKey::from("PATH"))
                .map(|(name, value)| (name.into(), value.into())),
        );
        launch.cwd = ProcessCwd::Fixed(folder.clone());
        Ok(SpawnSpec {
            launch,
            folder,
            env,
            max_line_bytes: ghost_process::MAX_LINE_BYTES,
        })
    }

    /// Lets bots and Software Factory start an added agent, or ends that.
    pub async fn set_agent_unattended(&self, id: &str, allowed: bool) -> Result<(), SessionError> {
        self.added_agent(id)?;
        self.deps()
            .detector
            .set_unattended(id, allowed)
            .await
            .map_err(refused)
    }

    /// Whether this computer has an agent by this id, ready or not.
    pub fn has_agent(&self, agent_id: &str) -> bool {
        self.deps().detector.agent(agent_id).is_some()
    }

    /// Refuses an agent that somebody other than the person named, unless they allowed that.
    pub fn refuse_unattended(&self, agent_id: &str) -> Result<(), SessionError> {
        if self.deps().detector.may_start_unattended(agent_id) {
            return Ok(());
        }
        Err(refused(format!(
            "{} was added by the person, who has not let bots start it. They can, on the Agents page.",
            self.agent_name(agent_id)
        )))
    }

    /// How an added agent starts without a chat, with its variables in place.
    async fn added_launch(&self, id: &str) -> Result<(LaunchSpec, ChatEnv), SessionError> {
        let spec = self.added_agent(id)?;
        let detector = &self.deps().detector;
        let (progress, _unread) = mpsc::unbounded_channel();
        let mut launch =
            detector
                .prepare_launch(&spec, progress)
                .await
                .map_err(|error| match error {
                    LaunchError::InstallFailed { reason }
                    | LaunchError::Missing { reason }
                    | LaunchError::Broken { reason } => refused(reason),
                })?;
        let variables = start_variables(detector, self.shared().added.keys(), id)
            .await
            .map_err(refused)?;
        launch.set_env.extend(variables.command_vars());
        Ok((launch, variables))
    }

    /// One run of an agent without a chat, in a folder with nothing in it. The person can end it.
    async fn run_errand(
        &self,
        id: &str,
        errand: Errand<'_>,
        launch: LaunchSpec,
        variables: &ChatEnv,
    ) -> Result<InitializeReply, SessionError> {
        let mut stop = self.shared().added.begin(id)?;
        let _running = Running {
            shared: Arc::clone(self.shared()),
            id: id.to_owned(),
        };
        let deps = self.deps();
        let folder = deps.detector.empty_folder().await.map_err(refused)?;
        let env = deps.env.get().await;
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        let run = errand::run(
            errand,
            launch,
            folder,
            env,
            &*deps.spawner,
            &deps.app_version,
        );
        tokio::select! {
            reply = run => reply.map_err(|said| self.told(said, variables)),
            _ = stop.wait_for(|stop| *stop) => Err(refused(STOPPED.into())),
        }
    }

    /// Why an agent did not answer: Ghost's sentence, then the line of its own error output that
    /// says what went wrong. That line is somebody else's text: cut to one line, its secrets hidden.
    fn told(&self, said: Refused, variables: &ChatEnv) -> SessionError {
        let own = said.detail.as_deref().and_then(ghost_agents::complaint);
        let own = own.and_then(|line| {
            let hidden = Masker::new(variables)
                .mask(line)
                .unwrap_or_else(|| line.to_owned());
            plain_line(&self.deps().redactor.redact_text(&hidden), 240)
        });
        refused(match own {
            Some(own) => format!("{} It says: {own}", said.message),
            None => said.message,
        })
    }

    /// The chats that work with this agent.
    async fn chats_with(&self, id: &str) -> Result<Vec<String>, SessionError> {
        Ok(self
            .deps()
            .store
            .chats()
            .await
            .map_err(|error| storage_error(&error))?
            .into_iter()
            .filter(|record| record.agent_id == id)
            .map(|record| record.id)
            .collect())
    }

    /// Something the agent starts with changed: the chats it runs in start it again before their
    /// next message, resuming where they were.
    async fn agent_changed(&self, id: &str) {
        for chat in self.chats_with(id).await.unwrap_or_default() {
            if let Some(mailbox) = self.existing_actor(&chat) {
                let _ = mailbox.send(ChatMsg::AgentChanged);
            }
        }
    }
}
