//! The agents a person added, as the detector serves them: found, started, added, updated and
//! removed. Their records and programs are [`crate::added`]'s, the public list is
//! [`crate::registry`]'s.
//!
//! Detection runs nothing of theirs. It looks whether the program is where it was put, and for one
//! that Node.js runs, whether there is a Node.js for it. What a program can do is asked by the
//! session manager, after the person added it.

use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;

use ghost_process::ResolvedEnv;
use ghost_protocol::added::{
    AddStep, AddingAgent, AgentAnswer, MoreAgents, Offer, OfferedAgent, OwnCommand,
};
use ghost_protocol::agents::{
    AgentHost, AgentInstallation, AgentMaintenance, InstallChannel, VersionVerification,
};
use serde_json::Value;

use super::*;
use crate::added::{
    self, Added, GONE, NOT_OURS, OwnAgent, Record, SealedVariable, Sources, UNLISTED, place,
};
use crate::maintenance::MaintenanceError;
use crate::probe::Located;
use crate::registry::{From, Listed, Wanted};

/// Why an added agent has no other executables to choose from.
pub(super) const NO_CHOICE: &str = "This agent has one program: the one you added.";

/// Said by a detector that keeps no added agents (tests, a bare catalog).
const NOT_HERE: &str = "Agents cannot be added here.";

/// The window hears of a download's progress at most this often.
const PROGRESS_MS: i64 = 250;

impl Live {
    /// Every connection, in order: the catalog's, then the added agents.
    pub(super) fn specs(&self) -> Vec<&'static AgentSpec> {
        self.specs
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Takes the added agents as they are recorded now.
    fn renew_specs(&self) {
        let Some(added) = self.added.get() else {
            return;
        };
        let mut specs = self
            .specs
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let records = added.records();
        added::learn_names(added.removed(), &records);
        *specs = added::specs(&specs, &records);
    }

    fn record(&self, id: &str) -> Option<Arc<Record>> {
        self.added.get()?.record(id)
    }

    /// Whether the agent can start here, without running anything of its own.
    pub(super) async fn detect_added(
        &self,
        id: &str,
        env: &Arc<ResolvedEnv>,
        own_node: bool,
    ) -> Detection {
        let Some((added, record)) = self.added.get().cloned().zip(self.record(id)) else {
            return Detection::missing(GONE.into());
        };
        let version = record.shown_version().map(str::to_owned);
        let shown = Some(match &version {
            Some(version) => format!("{} {version}", record.name),
            None => record.name.clone(),
        });
        let ready = |path: PathBuf, node: Option<PathBuf>, needs_download: bool| Detection {
            installation: None,
            availability: Availability::Ready {
                version: shown.clone(),
                path: path.display().to_string(),
            },
            needs_download,
            located: Some(Located {
                program: path,
                prefix_args: Vec::new(),
                node,
                set_env: Vec::new(),
            }),
        };
        if let Some(command) = record.command.clone() {
            let env = Arc::clone(env);
            return match install::blocking(move || added::find_own(&command.program, &env.vars))
                .await
            {
                Ok(path) => ready(path, None, false),
                Err(reason) => Detection::missing(reason),
            };
        }
        let there = {
            let record = Arc::clone(&record);
            install::blocking(move || Ok(added.installed(&record)))
                .await
                .ok()
                .flatten()
        };
        let Some(program) = there else {
            return Detection::broken(
                "Its program is gone from Ghost's folder. Remove the agent and add it again."
                    .into(),
            );
        };
        let node = if record.program.as_ref().is_some_and(|program| program.node) {
            let node = crate::node_runtime::usable_node(&env.vars, &self.registry).await;
            if node.is_none() && !own_node {
                return Detection::missing(format!(
                    "Node.js {} or newer was not found on your PATH.",
                    crate::node_runtime::FLOOR_TEXT
                ));
            }
            Some(node)
        } else {
            None
        };
        // Ghost fetches its own Node.js before the first start.
        let needs_node = matches!(node, Some(None));
        let mut found = ready(program.clone(), node.flatten(), needs_node);
        found.installation = Some(AgentInstallation {
            agent_id: record.id.clone(),
            provider: record.id.clone(),
            host: AgentHost::Native,
            launch_path: program.display().to_string(),
            resolved_path: Some(program.display().to_string()),
            version: record.version.clone(),
            channel: InstallChannel::Bundled {
                application: "Ghost".into(),
            },
            verification: VersionVerification::Untested {
                last_verified: None,
            },
        });
        found
    }

    /// What an added agent's entry says beside every agent's.
    pub(super) fn dress_added(&self, id: &str, entry: &mut AgentEntry) {
        if let Some((added, record)) = self.added.get().zip(self.record(id)) {
            added.dress(&record, entry, now());
        }
    }

    /// How an added agent starts: in the chat's folder, with the arguments it was added with.
    /// The label leaves the person's own arguments out, since some hold a key.
    pub(super) async fn launch_added(
        &self,
        spec: &AgentSpec,
        located: Option<Located>,
        progress: &mpsc::UnboundedSender<String>,
    ) -> Result<LaunchSpec, LaunchError> {
        let missing = |reason: String| LaunchError::Missing { reason };
        let (record, located) = self
            .record(spec.id)
            .zip(located)
            .ok_or_else(|| missing(GONE.into()))?;
        let mut launch = launch::binary(spec, &located.program, spec.name, &[]);
        launch.args = match &record.command {
            Some(command) => added::split_arguments(&command.arguments, cfg!(windows))
                .map_err(missing)?
                .into_iter()
                .map(Into::into)
                .collect(),
            None => record.args.iter().map(Into::into).collect(),
        };
        if record.program.as_ref().is_some_and(|program| program.node) {
            launch.program = match located.node {
                Some(node) => node,
                None => {
                    let node = self.ensure_node(progress).await?;
                    self.set_needs_download(spec, false);
                    node
                }
            };
            launch
                .args
                .insert(0, located.program.clone().into_os_string());
        }
        launch.set_env = record
            .env
            .iter()
            .map(|(name, value)| (name.into(), value.into()))
            .collect();
        Ok(launch)
    }

    pub(super) fn added_maintenance(&self, id: &str) -> AgentMaintenance {
        let reason = match self.added.get().zip(self.record(id)) {
            None => Some(GONE.to_owned()),
            Some((_, record)) if record.program.is_none() => Some(NOT_OURS.into()),
            Some((added, record)) => match added.shelf.snapshot().get(&record.id) {
                Some(listed) => added::next(&record, listed).err(),
                None => Some(UNLISTED.into()),
            },
        };
        AgentMaintenance {
            auth_status: false,
            login_available: false,
            update_unavailable: reason,
        }
    }

    /// Asks for the list when an agent of it is among the person's own, so a newer version is
    /// noticed. Nothing is asked for anybody else.
    pub(super) async fn refresh_list_for_added(&self) {
        let Some(added) = self.added.get() else {
            return;
        };
        if !added
            .records()
            .iter()
            .any(|record| record.program.is_some())
        {
            return;
        }
        let before = added.shelf.snapshot().read_at;
        if added.shelf.list(Wanted::Fresh, now()).await.read_at != before {
            self.bump();
        }
    }

    /// Drops what is known of an agent whose program changed; its row shows the last detection
    /// until the next one.
    fn drop_results(&self, id: &str) {
        let mut state = lock(&self.state);
        state.generation += 1;
        let floor = state.generation;
        state.minimum_generation.insert(id.to_owned(), floor);
        state.probes.remove(id);
        if let Some((_, detection)) = state.results.remove(id) {
            state.shown.insert(id.to_owned(), detection);
        }
    }

    /// Detects an agent again after a change of its record.
    async fn detect_again(self: &Arc<Self>, id: &str) {
        self.renew_specs();
        self.drop_results(id);
        self.bump();
        if let Some(spec) = self.specs().into_iter().find(|spec| spec.id == id) {
            self.probe(spec, true).wait().await;
        }
    }

    /// Changes the records off the async threads: it writes a file.
    async fn change_added<T: Send + 'static>(
        &self,
        change: impl FnOnce(&mut added::Held) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let added = Arc::clone(self.added.get().ok_or(NOT_HERE)?);
        install::blocking(move || added.change(change)).await
    }

    /// Puts one listed agent's program in place, reporting to its line among what is being added.
    async fn place(
        &self,
        added: &Added,
        listed: &Listed,
        stop: &mut watch::Receiver<bool>,
        step: &(dyn Fn(AddStep) + Send + Sync),
    ) -> Result<place::Placed, place::Failed> {
        let way = listed.way.as_ref().map_err(String::as_str)?;
        let env = self.env.get().await;
        place::place(
            &place::Job {
                way,
                home: added.home(&listed.id),
                version: listed.version.clone(),
                web: &added.sources.web,
                env,
                registry: &self.registry,
            },
            step,
            stop,
        )
        .await
    }
}

/// An agent on its way in. However it ends, it stops standing as one that is still coming.
struct Coming {
    live: Arc<Live>,
    added: Arc<Added>,
    id: String,
    open: bool,
}

impl Coming {
    fn failed(mut self, message: &str) {
        self.open = false;
        self.end(message);
    }

    fn done(mut self) {
        self.open = false;
        self.added.finish(&self.id);
        self.live.bump();
    }

    fn end(&self, message: &str) {
        self.added.step(
            &self.id,
            AddStep::Failed {
                message: message.to_owned(),
            },
        );
        self.live.bump();
    }
}

impl Drop for Coming {
    fn drop(&mut self) {
        if self.open {
            self.end("Adding it stopped before it finished. Nothing was added.");
        }
    }
}

impl Detector {
    fn added(&self) -> Option<(&Arc<Live>, &Arc<Added>)> {
        match &self.mode {
            Mode::Live(live) => Some((live, live.added.get()?)),
            Mode::Fixed { .. } => None,
        }
    }

    /// Keeps the agents the person adds in `folder` (`<data root>/agents`). `at_start` is for the
    /// app's own start, when none of them can be running: what nobody needs any more goes then.
    pub fn enable_added(&self, folder: PathBuf, at_start: bool) {
        match Sources::public() {
            Ok(sources) => self.enable_added_from(folder, sources, at_start),
            Err(error) => tracing::warn!(%error, "agents cannot be added in this run"),
        }
    }

    /// [`enable_added`](Self::enable_added) with other addresses for the list and the packages.
    pub fn enable_added_from(&self, folder: PathBuf, sources: Sources, at_start: bool) {
        let Mode::Live(live) = &self.mode else {
            return;
        };
        let added = Arc::new(Added::open(folder, sources));
        if live.added.set(Arc::clone(&added)).is_err() {
            return;
        }
        if at_start {
            added.set_strays_aside();
        }
        live.renew_specs();
        live.bump();
        let live = Arc::clone(live);
        live.rt.clone().spawn(async move {
            if at_start {
                let added = Arc::clone(&added);
                let _ = install::blocking(move || {
                    added.delete_leftover();
                    Ok(())
                })
                .await;
            }
            // The kept copy says whether a newer version is out; the network is not asked.
            added.shelf.list(Wanted::Kept, now()).await;
            for record in added.records() {
                live.detect_again(&record.id).await;
            }
        });
    }

    /// The public list. The kept copy answers at once, and a newer one is asked for behind it;
    /// the network is waited for only when there is none, or the person pressed Refresh.
    pub async fn more_agents(&self, refresh: bool) -> Result<MoreAgents, String> {
        let (live, added) = self.added().ok_or(NOT_HERE)?;
        let mut held = if refresh {
            added.shelf.list(Wanted::Now, now()).await
        } else {
            added.shelf.list(Wanted::Kept, now()).await
        };
        if held.read_at.is_none() && !refresh {
            held = added.shelf.list(Wanted::Fresh, now()).await;
        }
        let ids: Vec<String> = held.agents.iter().map(|agent| agent.id.clone()).collect();
        let (live, behind) = (Arc::clone(live), Arc::clone(added));
        live.rt.clone().spawn(async move {
            let before = behind.shelf.snapshot().read_at;
            let renewed = behind.shelf.list(Wanted::Fresh, now()).await.read_at != before;
            if behind.shelf.fetch_marks(ids, now()).await || renewed {
                live.bump();
            }
        });
        let env = match &self.mode {
            Mode::Live(live) => live.env.get().await,
            Mode::Fixed { .. } => return Err(NOT_HERE.into()),
        };
        let has_uv = find_program("uv", &env.vars).is_some();
        Ok(MoreAgents {
            agents: held
                .agents
                .iter()
                .map(|listed| offered(added, listed, has_uv))
                .collect(),
            read_at: held.read_at,
            notice: added.trouble().or_else(|| held.trouble.clone()),
        })
    }

    /// What the list calls an agent, as Ghost read it last.
    pub fn offered_name(&self, id: &str) -> Option<String> {
        let list = self.added()?.1.shelf.snapshot();
        Some(list.get(id)?.name.clone())
    }

    /// How much there is to fetch for an agent of the list, when its place says so. For an npm
    /// package it is what the package itself unpacks to, without the packages it uses.
    pub async fn offer_size(&self, id: &str) -> Option<u64> {
        let (_, added) = self.added()?;
        let listed = added.shelf.list(Wanted::Kept, now()).await.get(id)?.clone();
        let key = (listed.id.clone(), listed.version.clone());
        if let Some(known) = lock(&added.sizes).get(&key) {
            return *known;
        }
        let within = Duration::from_secs(15);
        let document = |url: String| async move {
            let bytes = added.sources.web.read(&url, 4 * 1024 * 1024, within).await;
            serde_json::from_slice::<Value>(&bytes.ok()?).ok()
        };
        let size = match &listed.way.as_ref().ok()?.from {
            From::Download { url, .. } => added.sources.web.size(url, within).await,
            From::Npm { package, version } => document(format!(
                "{}/{}/{version}",
                added.sources.npm,
                package.replace('/', "%2f")
            ))
            .await
            .and_then(|found| found["dist"]["unpackedSize"].as_u64()),
            From::Python { package, version } => {
                document(format!("{}/{package}/{version}/json", added.sources.python))
                    .await
                    .and_then(|found| {
                        found["urls"]
                            .as_array()?
                            .iter()
                            .filter(|file| file["packagetype"] == "bdist_wheel")
                            .filter_map(|file| file["size"].as_u64())
                            .max()
                    })
            }
        };
        // One that did not answer is asked again the next time.
        if size.is_some() {
            lock(&added.sizes).insert(key, size);
        }
        size
    }

    /// The agents on their way in, and the ones that did not make it.
    pub fn adding_agents(&self) -> Vec<AddingAgent> {
        self.added()
            .map_or_else(Vec::new, |(_, added)| added.adding())
    }

    /// Adds an agent of the list, after the person read what it is and pressed Add. `version` is
    /// the one they read about: when the list says another by now, they are asked again.
    ///
    /// `check` runs once the program is in place and the agent stands among the others; the agent
    /// counts as added whatever it finds. Gives false when the person stopped it.
    pub async fn add_agent<F, Fut>(&self, id: &str, version: &str, check: F) -> Result<bool, String>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = ()>,
    {
        let (live, added) = self.added().ok_or(NOT_HERE)?;
        let list = added.shelf.list(Wanted::Kept, now()).await;
        let listed = list
            .get(id)
            .ok_or("This agent is not in the public list any more. Refresh the list.")?
            .clone();
        if listed.version != version {
            return Err(format!(
                "The list names version {} of {} by now. Look at it again, then add it.",
                listed.version, listed.name
            ));
        }
        if let Some(there) = added.record(id) {
            return Err(format!("{} is among your agents already.", there.name));
        }
        if let Some(trouble) = added.trouble() {
            return Err(trouble);
        }
        let mut stop = added.begin(id, &listed.name)?;
        live.bump();
        let coming = Coming {
            live: Arc::clone(live),
            added: Arc::clone(added),
            id: id.to_owned(),
            open: true,
        };
        match self.bring(live, added, &listed, &mut stop).await {
            Ok(()) => {
                added.step(id, AddStep::Checking);
                live.detect_again(id).await;
                check().await;
                coming.done();
                Ok(true)
            }
            Err(place::Failed::Stopped) => {
                coming.done();
                Ok(false)
            }
            Err(place::Failed::Because(reason)) => {
                coming.failed(&reason);
                Err(reason)
            }
        }
    }

    async fn bring(
        &self,
        live: &Arc<Live>,
        added: &Arc<Added>,
        listed: &Listed,
        stop: &mut watch::Receiver<bool>,
    ) -> Result<(), place::Failed> {
        let way = listed.way.as_ref().map_err(String::as_str)?.clone();
        self.node_for(&way.from, stop).await?;
        let last = std::sync::atomic::AtomicI64::new(0);
        let step = |step: AddStep| {
            let moved = matches!(&step, AddStep::Downloading { received, .. } if *received > 0);
            added.step(&listed.id, step);
            let now = now();
            let before = last.load(std::sync::atomic::Ordering::Relaxed);
            if !moved || now.saturating_sub(before) >= PROGRESS_MS {
                last.store(now, std::sync::atomic::Ordering::Relaxed);
                live.bump();
            }
        };
        let placed = live.place(added, listed, stop, &step).await?;
        let record = Record::listed(listed, &way, placed, None, now());
        let id = listed.id.clone();
        let saved = live
            .change_added(move |held| {
                held.put(record);
                Ok(())
            })
            .await;
        if let Err(reason) = saved {
            let added = Arc::clone(added);
            let _ = install::blocking(move || {
                added.set_home_aside(&id);
                added.delete_leftover();
                Ok(())
            })
            .await;
            return Err(reason.into());
        }
        Ok(())
    }

    /// Ghost's own Node.js for a package that needs one where the computer has none.
    async fn node_for(
        &self,
        from: &From,
        stop: &mut watch::Receiver<bool>,
    ) -> Result<(), place::Failed> {
        if !matches!(from, From::Npm { .. }) {
            return Ok(());
        }
        tokio::select! {
            ready = self.prepare_node() => Ok(ready?),
            Ok(_) = stop.wait_for(|stop| *stop) => Err(place::Failed::Stopped),
        }
    }

    /// Stops an agent on its way in, or puts away the line of one that did not make it.
    pub fn stop_adding(&self, id: &str) {
        if let Some((live, added)) = self.added() {
            added.stop(id);
            live.bump();
        }
    }

    /// An id for a command of the person's own that no other agent has.
    pub fn own_agent_id(&self, name: &str) -> String {
        let known: Vec<&str> = self.specs().iter().map(|spec| spec.id).collect();
        let removed = self.removed_agents();
        added::own_id(name, |id| {
            known.contains(&id) || removed.contains_key(id) || crate::catalog::get(id).is_some()
        })
    }

    /// Keeps a command of the person's own, or changes the one with its id. Nothing runs.
    pub async fn save_own_agent(&self, own: OwnAgent) -> Result<(), String> {
        let (live, _) = self.added().ok_or(NOT_HERE)?;
        let name = crate::registry::line(&own.name, 60).ok_or("Give the agent a name.")?;
        added::check_command(&own.command)?;
        if self.is_updating_or_coming(&own.id) {
            return Err(format!("{name} is being changed already."));
        }
        let taken = self
            .specs()
            .iter()
            .any(|spec| spec.id != own.id && spec.name.eq_ignore_ascii_case(&name));
        if taken {
            return Err(format!("Another agent is called {name} already."));
        }
        let own = OwnAgent {
            name,
            command: OwnCommand {
                program: own.command.program.trim().to_owned(),
                arguments: own.command.arguments.trim().to_owned(),
            },
            ..own
        };
        let id = own.id.clone();
        live.change_added(move |held| {
            let before = held.get(&own.id).cloned();
            if before
                .as_ref()
                .is_some_and(|before| before.program.is_some())
            {
                return Err("Ghost keeps the command of this agent itself.".into());
            }
            held.put(Record::own(own, before.as_deref(), now()));
            Ok(())
        })
        .await?;
        live.detect_again(&id).await;
        Ok(())
    }

    /// How a command of the person's own would start, to try it before it is kept.
    pub async fn own_launch(&self, command: &OwnCommand) -> Result<LaunchSpec, String> {
        let (live, _) = self.added().ok_or(NOT_HERE)?;
        let args = added::check_command(command)?;
        let env = live.env.get().await;
        let program = command.program.clone();
        let program = install::blocking(move || added::find_own(&program, &env.vars)).await?;
        Ok(LaunchSpec {
            label: program
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            program,
            args: args.into_iter().map(Into::into).collect(),
            cwd: ghost_process::ProcessCwd::ChatFolder,
            set_env: Vec::new(),
            daemons: Vec::new(),
            startup_timeout: Duration::from_secs(60),
        })
    }

    /// Takes an agent the person added out again: its program goes, its chats stay. The caller
    /// stops what runs of it first.
    pub async fn remove_agent(&self, id: &str) -> Result<(), String> {
        let (live, added) = self.added().ok_or(NOT_HERE)?;
        let record = added.record(id).ok_or(GONE)?;
        if self.is_updating_or_coming(id) {
            return Err(format!(
                "{} is being changed. Try again when that is done.",
                record.name
            ));
        }
        let gone = id.to_owned();
        live.change_added(move |held| held.take(&gone).map(|_| ()))
            .await?;
        live.renew_specs();
        {
            let mut state = lock(&live.state);
            state.generation += 1;
            let floor = state.generation;
            state.minimum_generation.insert(id.to_owned(), floor);
            state.results.remove(id);
            state.shown.remove(id);
            state.probes.remove(id);
            state.updates.remove(id);
            state.releases.remove(id);
        }
        live.bump();
        let (added, id) = (Arc::clone(added), id.to_owned());
        install::blocking(move || {
            added.set_home_aside(&id);
            added.delete_leftover();
            Ok(())
        })
        .await
    }

    fn is_updating_or_coming(&self, id: &str) -> bool {
        self.added()
            .is_some_and(|(live, added)| live.is_updating(id) || added.is_adding(id))
    }

    /// The agent's next version, put beside the one it has. The old folder stays until Ghost's
    /// next start: a chat may still be running from it.
    pub(super) async fn update_added<F, Fut>(
        &self,
        live: &Arc<Live>,
        spec: &AgentSpec,
        ready: F,
    ) -> Result<(Detection, String), MaintenanceError>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<(), String>>,
    {
        let refused = |reason: &str| MaintenanceError::Refused(reason.to_owned());
        let added = live.added.get().ok_or(MaintenanceError::Unsupported)?;
        let record = added.record(spec.id).ok_or_else(|| refused(GONE))?;
        if record.program.is_none() {
            return Err(refused(NOT_OURS));
        }
        let list = added.shelf.list(Wanted::Fresh, now()).await;
        let listed = list.get(spec.id).ok_or_else(|| refused(UNLISTED))?.clone();
        let way = added::next(&record, &listed)
            .map_err(MaintenanceError::Refused)?
            .clone();
        let env = live.env.get().await;
        let own_node = lock(&live.state).own_node.is_some();
        let from = record.version.clone();
        if !added::newer(&listed.version, &from) {
            return Ok((live.detect_added(spec.id, &env, own_node).await, from));
        }
        ready().await.map_err(MaintenanceError::Refused)?;
        let kept_running = watch::Sender::new(false);
        let mut stop = kept_running.subscribe();
        let because = |failed: place::Failed| match failed {
            place::Failed::Because(reason) => MaintenanceError::Refused(reason),
            place::Failed::Stopped => refused("The update was stopped."),
        };
        self.node_for(&way.from, &mut stop).await.map_err(because)?;
        let placed = live
            .place(added, &listed, &mut stop, &|_| {})
            .await
            .map_err(because)?;
        live.change_added(move |held| {
            let before = held.get(&listed.id).cloned().ok_or(GONE)?;
            held.put(Record::listed(&listed, &way, placed, Some(&before), now()));
            Ok(())
        })
        .await
        .map_err(MaintenanceError::Refused)?;
        live.renew_specs();
        let env = live.env.get().await;
        let detection = live.detect_added(spec.id, &env, own_node).await;
        if !matches!(detection.availability, Availability::Ready { .. }) {
            return Err(MaintenanceError::VerificationFailed);
        }
        Ok((detection, from))
    }

    /// Whether the person added this agent themselves.
    pub fn is_added(&self, id: &str) -> bool {
        self.added()
            .is_some_and(|(_, added)| added.record(id).is_some())
    }

    /// Whether an agent may be started without the person asking for it by name, by a bot or by
    /// Software Factory: always for the agents Ghost drives itself, and for an added one only
    /// once the person allowed it.
    pub fn may_start_unattended(&self, id: &str) -> bool {
        self.added()
            .and_then(|(_, added)| added.record(id))
            .is_none_or(|record| record.unattended)
    }

    pub async fn set_unattended(&self, id: &str, allowed: bool) -> Result<(), String> {
        self.edit_added(id, move |record| record.unattended = allowed)
            .await
    }

    /// Keeps what the agent said when it was asked, or why it said nothing.
    pub async fn set_answer(
        &self,
        id: &str,
        answer: Result<AgentAnswer, String>,
    ) -> Result<(), String> {
        self.edit_added(id, move |record| match answer {
            Ok(answer) => {
                record.answer = Some(answer);
                record.trouble = None;
            }
            // What it said before may still hold: the reason stands beside it.
            Err(trouble) => record.trouble = Some(trouble),
        })
        .await?;
        // A command of the person's own shows the version it told.
        if let Some((live, _)) = self.added() {
            live.detect_again(id).await;
        }
        Ok(())
    }

    /// The variables of an added agent, sealed as they are kept.
    pub fn sealed_variables(&self, id: &str) -> Vec<SealedVariable> {
        self.added()
            .and_then(|(_, added)| added.record(id))
            .map(|record| record.variables.clone())
            .unwrap_or_default()
    }

    pub async fn set_sealed_variables(
        &self,
        id: &str,
        variables: Vec<SealedVariable>,
    ) -> Result<(), String> {
        self.edit_added(id, move |record| record.variables = variables)
            .await
    }

    async fn edit_added(
        &self,
        id: &str,
        change: impl FnOnce(&mut Record) + Send + 'static,
    ) -> Result<(), String> {
        let (live, _) = self.added().ok_or(NOT_HERE)?;
        let id = id.to_owned();
        live.change_added(move |held| held.edit(&id, change))
            .await?;
        live.bump();
        Ok(())
    }

    /// The way to sign in that worked last with an added agent, by the agent's own id for it.
    pub fn signed_in_with(&self, id: &str) -> Option<String> {
        self.added()?.1.record(id)?.signed_in_with.clone()
    }

    pub async fn set_signed_in_with(&self, id: &str, method: Option<String>) -> Result<(), String> {
        self.edit_added(id, move |record| record.signed_in_with = method)
            .await
    }

    /// The names of agents that were removed, by id, for the chats they left.
    pub fn removed_agents(&self) -> std::collections::BTreeMap<String, String> {
        self.added()
            .map(|(_, added)| added.removed())
            .unwrap_or_default()
    }

    /// A folder with nothing in it, where a program runs while it is asked what it can do.
    pub async fn empty_folder(&self) -> Result<PathBuf, String> {
        let (_, added) = self.added().ok_or(NOT_HERE)?;
        let added = Arc::clone(added);
        install::blocking(move || added.empty()).await
    }
}

/// An agent of the list, with what stands in the way of adding it.
pub(crate) fn offered(added: &Added, listed: &Listed, has_uv: bool) -> OfferedAgent {
    let offer = if added.record(&listed.id).is_some() {
        Offer::Added
    } else {
        match &listed.way {
            Err(reason) => Offer::Closed {
                reason: reason.clone(),
            },
            Ok(way) if matches!(way.from, From::Python { .. }) && !has_uv => Offer::Closed {
                reason: place::NEEDS_UV.into(),
            },
            Ok(_) => Offer::Open,
        }
    };
    OfferedAgent {
        id: listed.id.clone(),
        name: listed.name.clone(),
        description: listed.description.clone(),
        version: listed.version.clone(),
        maker: listed.maker.clone(),
        license: listed.license.clone(),
        license_url: listed.license_url.clone(),
        website: listed.website.clone(),
        repository: listed.repository.clone(),
        mark: added.shelf.mark(&listed.id),
        origin: listed.origin.clone(),
        offer,
    }
}
