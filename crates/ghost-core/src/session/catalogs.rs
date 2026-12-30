//! The model catalog each agent connection last reported: its models, the thinking levels each
//! model offered while it was current, the model it starts on when nothing is chosen, and its
//! access: the native access and workflow controls it listed and the access levels it supports. A
//! chat whose agent is not running offers these, so a model, a thinking level or an access level
//! can be chosen before the agent starts (a new chat's is still starting); the choice applies when
//! it does.
//!
//! Every list a running agent reports refreshes its connection's catalog, and the profile's
//! database keeps the catalogs across restarts as one device-only setting (another device runs
//! other agent versions). Each list belongs to the installation that supplied it. A process
//! still finishing work after an update keeps its own options but cannot publish them to other
//! chats. Detection failures leave the last good installation alone.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use ghost_protocol::session::{
    AgentEntry, Availability, ConfigCategory, ConfigChoice, ConfigKind, ConfigOption,
};
use ghost_protocol::{Autonomy, Millis};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::runtime::Handle;
use tokio::sync::watch;

use super::{SessionManager, lock};
use crate::chatstore::ChatStore;
use crate::chatstore::agent_catalogs::{Command, MAX_BYTES};
use crate::time::now_millis;

/// The saved record's layout.
const VERSION: u32 = 1;

/// Connections kept at most; the one updated longest ago goes first.
const MAX_CATALOGS: usize = 64;

/// Models kept per connection at most (the drivers' own choice limit).
const MAX_MODELS: usize = 500;

/// A save waits this long for more changes.
const SAVE_DELAY: Duration = Duration::from_millis(300);

/// Providers can roll out a model without a binary update. Recheck on demand after this
/// interval, or on the first read of a saved list in a new process.
const MODEL_FRESHNESS: Duration = Duration::from_secs(15 * 60);

/// What an agent's list calls whatever it starts on when nothing is chosen (Claude Code's
/// `default`). It names no model: the agent's own settings may choose another than the one the list
/// describes there.
pub(crate) const UNNAMED_MODEL: &str = "default";

/// Compare the exact executable and version (including the adapter version) without saving a
/// user's path. Driver-reported versions need not name the same thing as the CLI's version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Installation {
    executable: String,
    version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Change {
    Version,
    Executable,
}

pub(super) fn installation(availability: &Availability) -> Option<Installation> {
    let Availability::Ready {
        version: Some(version),
        path,
    } = availability
    else {
        return None;
    };
    Some(Installation {
        executable: format!("{:x}", Sha256::digest(path.as_bytes())),
        version: format!("{:x}", Sha256::digest(version.as_bytes())),
    })
}

/// One connection's catalog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Catalog {
    /// The product agent (`claude` for both `claude` and `claude-acp`), for Settings.
    pub(crate) agent: String,
    #[serde(default)]
    installation: Option<Installation>,
    pub(crate) updated_at: Millis,
    /// The Model option as last reported. Its `current` is the model the agent starts on when
    /// nothing is chosen, empty until a start without a chosen model showed it.
    pub(crate) model: ConfigOption,
    /// By model value: the thinking level option the agent offered while that model was current
    /// (its `current` means nothing), or `None` when that model offered none.
    pub(crate) efforts: BTreeMap<String, Option<ConfigOption>>,
    /// The native access and workflow controls (`aura.access`, `aura.workflow`) as last listed,
    /// their choices only: which one is chosen belongs to each chat. Older records have none.
    #[serde(default)]
    pub(crate) controls: Vec<ConfigOption>,
    /// The access levels the connection said it supports when it last started.
    #[serde(default)]
    pub(crate) autonomy_levels: Vec<Autonomy>,
}

impl Catalog {
    /// The thinking level option of `model`: `None` when unknown, `Some(None)` when it has none.
    pub(crate) fn effort(&self, model: &str) -> Option<Option<&ConfigOption>> {
        self.efforts.get(model).map(Option::as_ref)
    }

    /// The model the agent starts on when nothing is chosen, when known.
    pub(crate) fn default_model(&self) -> Option<&str> {
        match &self.model.kind {
            ConfigKind::Select { current, .. } if !current.is_empty() => Some(current),
            _ => None,
        }
    }

    pub(crate) fn models(&self) -> &[ConfigChoice] {
        match &self.model.kind {
            ConfigKind::Select { choices, .. } => choices,
            ConfigKind::Toggle { .. } => &[],
        }
    }

    /// The native control `id` as last listed, its `current` empty.
    pub(crate) fn control(&self, id: &str) -> Option<&ConfigOption> {
        self.controls.iter().find(|option| option.id == id)
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Record {
    version: u32,
    #[serde(default)]
    catalogs: BTreeMap<String, Catalog>,
}

#[derive(Debug, Default)]
struct State {
    catalogs: BTreeMap<String, Catalog>,
    /// Last successful detection of each connection, including inactive alternatives.
    installations: BTreeMap<String, Installation>,
    selected: BTreeMap<String, Option<String>>,
    confirmed: BTreeMap<String, tokio::time::Instant>,
    probes: BTreeMap<&'static str, Arc<tokio::sync::Mutex<Probe>>>,
    /// Changed since the last save.
    dirty: bool,
    /// A newer Ghost wrote the saved record: it is read, never overwritten.
    keep_saved: bool,
    /// The saved record was read (or there was none): until then nothing is saved over it.
    loaded: bool,
}

#[derive(Debug, Default)]
struct Probe {
    failed: Option<(Installation, tokio::time::Instant)>,
}

impl SessionManager {
    /// Settings, project defaults and roles can be opened without ever starting a chat.
    /// Only use protocols with a conversation-free query. Never install an adapter, mount a
    /// project's files, or send a prompt to discover models.
    pub async fn ensure_models(&self, agent_id: &str) {
        let _ = tokio::time::timeout(Duration::from_secs(10), self.discover_models(agent_id)).await;
    }

    async fn discover_models(&self, agent_id: &str) -> Option<()> {
        let shared = self.shared();
        // Nobody waits for a list of models: closing cuts it short.
        shared.may_begin().ok()?;
        let detector = &shared.deps.detector;
        let agent = ghost_agents::agent_of(agent_id);
        let spec = detector.choose_connection(agent).await.ok()?;
        if !ghost_drivers::model_discovery::supported(spec.kind) {
            return None;
        }
        let book = &shared.catalogs;
        let gate = lock(&book.state).probes.entry(spec.id).or_default().clone();
        let mut probe = gate.lock().await;
        let source = installation(&detector.detect(&spec).await)?;
        book.refresh(detector);
        if lock(&book.state).recent(spec.id)
            || probe
                .failed
                .as_ref()
                .is_some_and(|(key, at)| key == &source && at.elapsed() < Duration::from_secs(15))
        {
            return None;
        }
        // Concurrent model and thinking reads share this attempt, including timeout/failure.
        probe.failed = Some((source.clone(), tokio::time::Instant::now()));
        let launch = detector
            .prepare_launch(&spec, tokio::sync::mpsc::unbounded_channel().0)
            .await
            .ok()?;
        let offered = ghost_drivers::model_discovery::read(
            spec.kind,
            launch,
            shared.deps.env.get().await,
            shared.deps.spawner.as_ref(),
            &shared.deps.app_version,
        )
        .await?;
        book.refresh(detector);
        book.record(
            spec.id,
            spec.agent,
            &offered.options,
            Some(&source),
            Report::Discovery {
                names_model: offered.names_model,
            },
        );
        probe.failed = None;
        Some(())
    }

    /// Includes changes to the selected connection and the arrival of a previously unknown list.
    pub fn model_changes(&self) -> watch::Receiver<u64> {
        self.shared().catalogs.subscribe()
    }
}

enum Report {
    Session {
        shows_default: bool,
    },
    /// `names_model`: the agent said which model it starts on (`Offered::names_model`).
    Discovery {
        names_model: bool,
    },
}

impl State {
    fn recent(&self, connection: &str) -> bool {
        self.current(connection).is_some()
            && self
                .confirmed
                .get(connection)
                .is_some_and(|at| at.elapsed() < MODEL_FRESHNESS)
    }

    fn matches(&self, connection: &str, source: Option<&Installation>) -> bool {
        self.installations
            .get(connection)
            .is_none_or(|current| Some(current) == source)
    }

    fn current(&self, connection: &str) -> Option<&Catalog> {
        self.catalogs
            .get(connection)
            .filter(|catalog| self.matches(connection, catalog.installation.as_ref()))
    }
}

/// Every connection's catalog, shared by the chats of one manager.
#[derive(Debug)]
pub(crate) struct Catalogs {
    state: Mutex<State>,
    /// Advances whenever a catalog changes or the saved ones arrive.
    changes: watch::Sender<u64>,
}

impl Catalogs {
    pub(crate) fn new() -> Arc<Catalogs> {
        Arc::new(Catalogs {
            state: Mutex::new(State::default()),
            changes: watch::Sender::new(0),
        })
    }

    /// Loads the saved catalogs, then saves each change shortly after it, until the manager is
    /// gone. A store that is closed or paused only delays a save until the next change, and a
    /// record that could not be read is never saved over.
    pub(crate) fn keep(self: &Arc<Self>, store: Arc<ChatStore>, rt: &Handle) {
        let catalogs = Arc::downgrade(self);
        let changes = self.changes.subscribe();
        rt.spawn(save_changes(catalogs, changes, store));
    }

    /// Changes from now on.
    pub(crate) fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    pub(super) fn watch_installations(
        self: &Arc<Self>,
        detector: &Arc<ghost_agents::Detector>,
        rt: &Handle,
    ) {
        let changes = detector.changes();
        self.refresh(detector);
        let Some(mut changes) = changes else { return };
        let detector = Arc::downgrade(detector);
        let catalogs = Arc::downgrade(self);
        rt.spawn(async move {
            while changes.changed().await.is_ok() {
                let (Some(detector), Some(catalogs)) = (detector.upgrade(), catalogs.upgrade())
                else {
                    break;
                };
                catalogs.refresh(&detector);
            }
        });
    }

    /// Read and apply the detector snapshot in order, even when discovery, a watch event
    /// and a chat launch all finish at once. The cached read never starts a probe.
    pub(super) fn refresh(&self, detector: &ghost_agents::Detector) -> Vec<AgentEntry> {
        let state = lock(&self.state);
        let entries = detector.cached();
        self.apply(state, &entries);
        entries
    }

    #[cfg(test)]
    pub(super) fn observe(&self, entries: &[AgentEntry]) {
        self.apply(lock(&self.state), entries);
    }

    fn apply(&self, mut state: std::sync::MutexGuard<'_, State>, entries: &[AgentEntry]) {
        let mut changed = false;
        let mut observe = |id: &str, availability: &Availability| {
            if let Some(source) = installation(availability)
                && state.installations.get(id) != Some(&source)
            {
                state.confirmed.remove(id);
                state.installations.insert(id.to_owned(), source);
                changed = true;
            }
        };
        for entry in entries {
            if let Some(connections) = &entry.connections {
                for connection in &connections.options {
                    observe(&connection.id, &connection.availability);
                }
            } else {
                observe(&entry.id, &entry.availability);
            }
        }
        let selected = entries
            .iter()
            .filter_map(|entry| {
                entry
                    .connections
                    .as_ref()
                    .map(|connections| (entry.id.clone(), connections.active.clone()))
            })
            .collect();
        if state.selected != selected {
            state.selected = selected;
            changed = true;
        }
        drop(state);
        if changed {
            self.changes
                .send_modify(|count| *count = count.wrapping_add(1));
        }
    }

    /// Changing the executable in Settings applies to future starts only. A version change
    /// at the same path can be picked up by an idle, resumable session.
    pub(super) fn change(&self, connection: &str, source: &Installation) -> Option<Change> {
        let state = lock(&self.state);
        let current = state.installations.get(connection)?;
        if current.executable != source.executable {
            Some(Change::Executable)
        } else if current.version != source.version {
            Some(Change::Version)
        } else {
            None
        }
    }

    pub(crate) fn get(&self, connection: &str) -> Option<Catalog> {
        let state = lock(&self.state);
        state.current(connection).cloned()
    }

    /// Never borrow another connection's ids or levels when the selected one has no list yet.
    pub(crate) fn for_agent(&self, agent: &str, connection: Option<&str>) -> Option<Catalog> {
        let state = lock(&self.state);
        match connection {
            Some(id) => state.current(id),
            None => state
                .catalogs
                .keys()
                .filter_map(|id| state.current(id))
                .filter(|catalog| catalog.agent == agent)
                .max_by_key(|catalog| catalog.updated_at),
        }
        .cloned()
    }

    /// Records what a running agent of `connection` listed. `shows_default`: these are lists of a
    /// start that chose no model, before its first turn, so their model is the one the agent
    /// starts on.
    pub(super) fn learn(
        &self,
        connection: &str,
        agent: &str,
        options: &[ConfigOption],
        shows_default: bool,
        source: Option<&Installation>,
    ) {
        self.record(
            connection,
            agent,
            options,
            source,
            Report::Session { shows_default },
        );
    }

    fn record(
        &self,
        connection: &str,
        agent: &str,
        options: &[ConfigOption],
        source: Option<&Installation>,
        report: Report,
    ) {
        let Some(model) = options.iter().find(|option| {
            option.category == ConfigCategory::Model
                && matches!(&option.kind, ConfigKind::Select { choices, .. } if !choices.is_empty())
        }) else {
            return;
        };
        let ConfigKind::Select { current, choices } = &model.kind else {
            return;
        };
        let effort = options
            .iter()
            .find(|option| option.category == ConfigCategory::Effort)
            .map(levels_only);
        let mut state = lock(&self.state);
        if !state.matches(connection, source) {
            return;
        }
        // A live chat may have won the race. It knows the actual account and native controls.
        if matches!(report, Report::Discovery { .. }) && state.recent(connection) {
            return;
        }
        state
            .confirmed
            .insert(connection.to_owned(), tokio::time::Instant::now());
        let known = state.current(connection);
        let kept = known
            .and_then(Catalog::default_model)
            .filter(|value| choices.iter().any(|choice| choice.value == *value));
        let shows_default = match report {
            Report::Session { shows_default } => shows_default,
            // The list alone does not say which model that is, and a chat may have.
            Report::Discovery { names_model } => names_model || kept.is_none(),
        };
        let default = if shows_default && !current.is_empty() {
            current.clone()
        } else {
            kept.unwrap_or_default().to_owned()
        };
        let mut efforts = known.map(|known| known.efforts.clone()).unwrap_or_default();
        if !current.is_empty() {
            efforts.insert(current.clone(), effort);
        }
        // A model the agent no longer lists keeps no levels.
        efforts.retain(|value, _| choices.iter().any(|choice| choice.value == *value));
        // A metadata query reports models only. A live session supplies all controls.
        let controls = match report {
            Report::Discovery { .. } => known
                .map(|catalog| catalog.controls.clone())
                .unwrap_or_default(),
            Report::Session { .. } => options
                .iter()
                .filter(|option| is_control(&option.id))
                .map(levels_only)
                .collect(),
        };
        let next = Catalog {
            agent: agent.to_owned(),
            installation: source.cloned(),
            updated_at: now_millis(),
            model: ConfigOption {
                pending: None,
                kind: ConfigKind::Select {
                    current: default,
                    choices: choices.iter().take(MAX_MODELS).cloned().collect(),
                },
                ..model.clone()
            },
            efforts,
            controls,
            autonomy_levels: known
                .map(|known| known.autonomy_levels.clone())
                .unwrap_or_default(),
        };
        if known.is_some_and(|known| same_but_time(known, &next)) {
            return;
        }
        state.catalogs.insert(connection.to_owned(), next);
        while state.catalogs.len() > MAX_CATALOGS {
            let Some(oldest) = state
                .catalogs
                .iter()
                .min_by_key(|(_, catalog)| catalog.updated_at)
                .map(|(connection, _)| connection.clone())
            else {
                break;
            };
            state.catalogs.remove(&oldest);
            state.confirmed.remove(&oldest);
        }
        state.dirty = true;
        drop(state);
        self.changes
            .send_modify(|count| *count = count.wrapping_add(1));
    }

    /// Records the access levels a started agent of `connection` said it supports. A connection
    /// without a catalog (it listed no models) keeps none.
    pub(super) fn learn_levels(
        &self,
        connection: &str,
        levels: &[Autonomy],
        source: Option<&Installation>,
    ) {
        let mut state = lock(&self.state);
        if !state.matches(connection, source) {
            return;
        }
        let Some(catalog) = state.catalogs.get_mut(connection) else {
            return;
        };
        if catalog.installation.as_ref() != source || catalog.autonomy_levels == levels {
            return;
        }
        catalog.autonomy_levels = levels.to_vec();
        catalog.updated_at = now_millis();
        state.dirty = true;
        drop(state);
        self.changes
            .send_modify(|count| *count = count.wrapping_add(1));
    }

    /// The saved catalogs join the ones learned in this run, which are newer.
    fn merge_saved(&self, json: &str) {
        let value: serde_json::Value = match serde_json::from_str(json) {
            Ok(value) => value,
            Err(_) => {
                tracing::warn!("the agents' saved model lists were unreadable and start over");
                return;
            }
        };
        let mut state = lock(&self.state);
        if value
            .get("version")
            .and_then(serde_json::Value::as_u64)
            .is_some_and(|version| version > u64::from(VERSION))
        {
            state.keep_saved = true;
            return;
        }
        let Ok(record) = serde_json::from_value::<Record>(value) else {
            tracing::warn!("the agents' saved model lists were unreadable and start over");
            return;
        };
        let mut added = false;
        for (connection, catalog) in record.catalogs.into_iter().take(MAX_CATALOGS) {
            if let std::collections::btree_map::Entry::Vacant(entry) =
                state.catalogs.entry(connection)
            {
                entry.insert(catalog);
                added = true;
            }
        }
        drop(state);
        if added {
            self.changes
                .send_modify(|count| *count = count.wrapping_add(1));
        }
    }

    /// The record to save, when something changed since the last save and the saved one was read.
    fn take_dirty(&self) -> Option<String> {
        let mut state = lock(&self.state);
        if !state.dirty || state.keep_saved || !state.loaded {
            return None;
        }
        state.dirty = false;
        let record = Record {
            version: VERSION,
            catalogs: state.catalogs.clone(),
        };
        serde_json::to_string(&record)
            .ok()
            .filter(|json| json.len() <= MAX_BYTES)
    }

    fn mark_dirty(&self) {
        lock(&self.state).dirty = true;
    }

    fn loaded(&self) -> bool {
        lock(&self.state).loaded
    }

    /// Saves what changed since the last save at once: a quit does not wait for the next save. One
    /// right after the start can come before the saved record was read, over which nothing is
    /// saved: then it is read first, or what the agents listed until then would be lost.
    pub(crate) async fn save_now(self: &Arc<Self>, store: &ChatStore) {
        let unread = {
            let state = lock(&self.state);
            state.dirty && !state.loaded
        };
        if unread && !load(&Arc::downgrade(self), store).await {
            return;
        }
        let Some(json) = self.take_dirty() else {
            return;
        };
        if store.agent_catalogs(Command::Save(json)).await.is_err() {
            self.mark_dirty();
        }
    }
}

async fn save_changes(
    catalogs: Weak<Catalogs>,
    mut changes: watch::Receiver<u64>,
    store: Arc<ChatStore>,
) {
    load(&catalogs, &store).await;
    // The sender lives in the catalogs: once the manager is gone, this ends.
    while changes.changed().await.is_ok() {
        tokio::time::sleep(SAVE_DELAY).await;
        changes.mark_unchanged();
        let Some(book) = catalogs.upgrade() else {
            return;
        };
        if !book.loaded() {
            drop(book);
            if !load(&catalogs, &store).await {
                continue;
            }
        } else {
            drop(book);
        }
        let Some(json) = catalogs
            .upgrade()
            .and_then(|catalogs| catalogs.take_dirty())
        else {
            continue;
        };
        if let Err(error) = store.agent_catalogs(Command::Save(json)).await {
            tracing::debug!(%error, "the agents' model lists could not be saved yet");
            if let Some(catalogs) = catalogs.upgrade() {
                catalogs.mark_dirty();
            }
        }
    }
}

/// Reads the saved catalogs into `catalogs`; whether the record could be read.
async fn load(catalogs: &Weak<Catalogs>, store: &ChatStore) -> bool {
    match store.agent_catalogs(Command::Load).await {
        Ok(saved) => {
            if let Some(catalogs) = catalogs.upgrade() {
                if let Some(json) = saved {
                    catalogs.merge_saved(&json);
                }
                lock(&catalogs.state).loaded = true;
            }
            true
        }
        Err(error) => {
            tracing::debug!(%error, "the agents' saved model lists could not be read yet");
            false
        }
    }
}

/// The option with its levels only: which one is chosen belongs to each chat.
fn levels_only(option: &ConfigOption) -> ConfigOption {
    ConfigOption {
        pending: None,
        kind: match &option.kind {
            ConfigKind::Select { choices, .. } => ConfigKind::Select {
                current: String::new(),
                choices: choices.iter().take(MAX_MODELS).cloned().collect(),
            },
            ConfigKind::Toggle { .. } => ConfigKind::Toggle { current: false },
        },
        ..option.clone()
    }
}

fn same_but_time(a: &Catalog, b: &Catalog) -> bool {
    a.agent == b.agent
        && a.installation == b.installation
        && a.model == b.model
        && a.efforts == b.efforts
        && a.controls == b.controls
        && a.autonomy_levels == b.autonomy_levels
}

/// The native access and workflow controls, which every chat chooses for itself.
fn is_control(id: &str) -> bool {
    matches!(
        id,
        ghost_drivers::controls::ACCESS | ghost_drivers::controls::WORKFLOW
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_protocol::session::ConfigChoice;

    fn select(id: &str, category: ConfigCategory, current: &str, values: &[&str]) -> ConfigOption {
        ConfigOption {
            id: id.into(),
            name: id.into(),
            description: None,
            category,
            kind: ConfigKind::Select {
                current: current.into(),
                choices: values
                    .iter()
                    .map(|value| ConfigChoice {
                        value: (*value).into(),
                        name: value.to_uppercase(),
                        description: None,
                        group: None,
                    })
                    .collect(),
            },
            pending: None,
            note: None,
            unavailable: None,
        }
    }

    fn lists(model: &str, effort: Option<(&str, &[&str])>) -> Vec<ConfigOption> {
        let mut options = vec![select(
            "model",
            ConfigCategory::Model,
            model,
            &["fast", "smart", "tiny"],
        )];
        if let Some((current, levels)) = effort {
            options.push(select("effort", ConfigCategory::Effort, current, levels));
        }
        options.push(select("mode", ConfigCategory::Mode, "ask", &["ask"]));
        options
    }

    #[tokio::test(start_paused = true)]
    async fn discovery_refreshes_saved_and_older_lists_but_a_live_report_wins() {
        let initial = read();
        let mut options = lists("smart", None);
        options.push(select(
            "aura.access",
            ConfigCategory::Other,
            "ask",
            &["ask", "allow"],
        ));
        initial.learn("agent", "agent", &options, true, None);
        let book = read();
        book.merge_saved(&initial.take_dirty().unwrap());
        let discover = || {
            book.record(
                "agent",
                "agent",
                &lists("tiny", None),
                None,
                Report::Discovery { names_model: true },
            )
        };
        discover();
        assert_eq!(book.get("agent").unwrap().default_model(), Some("tiny"));
        assert!(book.get("agent").unwrap().control("aura.access").is_some());
        book.learn("agent", "agent", &options, true, None);
        discover();
        assert_eq!(book.get("agent").unwrap().default_model(), Some("smart"));
        tokio::time::advance(MODEL_FRESHNESS).await;
        discover();
        assert_eq!(book.get("agent").unwrap().default_model(), Some("tiny"));
    }

    /// Where the query could not say which model the agent starts on, a chat that ran without a
    /// choice knows. A name the agent no longer lists is forgotten all the same, and one that the
    /// agent says itself is the newest there is.
    #[tokio::test(start_paused = true)]
    async fn a_query_that_names_no_model_keeps_the_one_a_chat_named() {
        let models = |current: &str, values: &[&str]| {
            vec![select("model", ConfigCategory::Model, current, values)]
        };
        let book = read();
        let discover = |values: &[&str], names_model| {
            book.record(
                "agent",
                "agent",
                &models("default", values),
                None,
                Report::Discovery { names_model },
            );
        };
        let default = || {
            book.get("agent")
                .and_then(|catalog| catalog.default_model().map(str::to_owned))
        };
        let all = ["default", "smart", "tiny"];
        discover(&all, false);
        assert_eq!(default().as_deref(), Some("default"));
        for (listed, names_model, after) in [
            (&all[..], false, "smart"),
            (&["default", "tiny"], false, "default"),
            (&all, true, "default"),
        ] {
            book.learn("agent", "agent", &models("smart", &all), true, None);
            assert_eq!(default().as_deref(), Some("smart"));
            tokio::time::advance(MODEL_FRESHNESS).await;
            discover(listed, names_model);
            assert_eq!(
                default().as_deref(),
                Some(after),
                "{listed:?} {names_model}"
            );
        }
    }

    #[test]
    fn an_update_rejects_old_lists_even_after_restart_for_every_connection() {
        for spec in ghost_agents::catalog() {
            let catalogs = read();
            let ready = |version: &str, path: &str| Availability::Ready {
                version: Some(version.to_owned()),
                path: path.to_owned(),
            };
            let previous = ready("1", "/first/agent");
            let current = ready("2", "/first/agent");
            let old = installation(&previous);
            let new = installation(&current);
            let detector = ghost_agents::Detector::fixed(vec![ghost_agents::FixedAgent::new(
                spec.clone(),
                previous,
                None,
            )]);
            let mut entries = detector.cached();
            // A singleton fixed detector groups even an alternate under the product name.
            entries[0].id = spec.id.to_owned();
            catalogs.observe(&entries);
            let old_options = lists("smart", Some(("high", &["low", "high"])));
            catalogs.learn(spec.id, spec.agent, &old_options, true, old.as_ref());
            let saved = catalogs.take_dirty().unwrap();
            let book = read();
            book.merge_saved(&saved);
            book.observe(&entries);
            assert!(book.get(spec.id).is_some(), "{}", spec.id);
            entries[0].availability = Availability::Checking;
            book.observe(&entries);
            assert!(book.get(spec.id).is_some());
            entries[0].availability = current;
            book.observe(&entries);
            assert!(book.get(spec.id).is_none());
            assert_eq!(
                book.change(spec.id, old.as_ref().unwrap()),
                Some(Change::Version)
            );
            book.learn(
                spec.id,
                spec.agent,
                &lists("tiny", None),
                false,
                new.as_ref(),
            );
            book.learn(spec.id, spec.agent, &old_options, true, old.as_ref());
            book.learn_levels(spec.id, &[Autonomy::FullAuto], old.as_ref());
            let updated = book.get(spec.id).unwrap();
            assert_eq!(updated.default_model(), None);
            assert_eq!(updated.effort("smart"), None);
            assert_eq!(updated.effort("tiny"), Some(None));
            assert!(updated.autonomy_levels.is_empty());
            assert!(book.for_agent(spec.agent, Some("another")).is_none());
            entries[0].availability = ready("3", "/second/agent");
            book.observe(&entries);
            assert_eq!(
                book.change(spec.id, new.as_ref().unwrap()),
                Some(Change::Executable)
            );
            assert!(book.get(spec.id).is_none());
        }
    }

    #[test]
    fn an_unversioned_list_expires_on_detection_and_a_removed_default_is_forgotten() {
        let catalogs = read();
        catalogs.learn("claude", "claude", &lists("smart", None), true, None);
        let mut options = lists("tiny", None);
        options[0] = select("model", ConfigCategory::Model, "tiny", &["tiny"]);
        catalogs.learn("claude", "claude", &options, false, None);
        assert_eq!(catalogs.get("claude").unwrap().default_model(), None);
        let detector = ghost_agents::Detector::fixed(vec![ghost_agents::FixedAgent::new(
            ghost_agents::get("claude").unwrap().clone(),
            Availability::Ready {
                version: Some("2".into()),
                path: "cli".into(),
            },
            None,
        )]);
        catalogs.observe(&detector.cached());
        assert!(catalogs.get("claude").is_none());
    }

    #[test]
    fn learns_each_models_levels_and_the_default_only_from_a_start_without_a_choice() {
        let catalogs = Catalogs::new();
        let mut changes = catalogs.subscribe();
        catalogs.learn(
            "mock",
            "mock",
            &lists("smart", Some(("high", &["low", "high"]))),
            false,
            None,
        );
        assert!(changes.has_changed().unwrap());
        changes.mark_unchanged();
        let catalog = catalogs.get("mock").expect("learned");
        assert_eq!(
            catalog.default_model(),
            None,
            "a chosen model is no default"
        );
        let effort = catalog.effort("smart").flatten().expect("smart's levels");
        assert!(
            matches!(&effort.kind, ConfigKind::Select { current, choices } if current.is_empty() && choices.len() == 2)
        );
        assert_eq!(catalog.effort("tiny"), None, "unknown");
        catalogs.learn("mock", "mock", &lists("tiny", None), false, None);
        assert_eq!(catalogs.get("mock").unwrap().effort("tiny"), Some(None));
        catalogs.learn(
            "mock",
            "mock",
            &lists("fast", Some(("low", &["low"]))),
            true,
            None,
        );
        let catalog = catalogs.get("mock").unwrap();
        assert_eq!(catalog.default_model(), Some("fast"));
        assert!(catalog.effort("smart").is_some(), "earlier levels stay");
        // Only the chosen level differs: nothing changes, nothing is saved.
        changes.mark_unchanged();
        catalogs.learn(
            "mock",
            "mock",
            &lists("fast", Some(("high", &["low"]))),
            false,
            None,
        );
        assert!(!changes.has_changed().unwrap());
        assert_eq!(catalogs.get("mock").unwrap().default_model(), Some("fast"));
        // A model the agent stopped listing loses its levels.
        let mut fewer = lists("fast", Some(("low", &["low"])));
        fewer[0] = select("model", ConfigCategory::Model, "fast", &["fast", "tiny"]);
        catalogs.learn("mock", "mock", &fewer, false, None);
        assert_eq!(catalogs.get("mock").unwrap().effort("smart"), None);
        // Lists without models teach nothing.
        catalogs.learn(
            "other",
            "other",
            &[select("mode", ConfigCategory::Mode, "a", &["a"])],
            true,
            None,
        );
        assert!(catalogs.get("other").is_none());
    }

    #[test]
    fn learns_the_access_controls_and_levels_without_any_chats_choice() {
        let catalogs = read();
        let mut options = lists("smart", None);
        options.push(select(
            ghost_drivers::controls::ACCESS,
            ConfigCategory::Other,
            "bypassPermissions",
            &["default", "bypassPermissions"],
        ));
        catalogs.learn_levels("mock", &[Autonomy::Ask], None);
        assert!(
            catalogs.get("mock").is_none(),
            "levels alone make no catalog"
        );
        catalogs.learn("mock", "mock", &options, true, None);
        let catalog = catalogs.get("mock").unwrap();
        let access = catalog
            .control(ghost_drivers::controls::ACCESS)
            .expect("access");
        assert!(
            matches!(&access.kind, ConfigKind::Select { current, choices } if current.is_empty() && choices.len() == 2)
        );
        assert!(catalog.control("mode").is_none(), "only native controls");
        catalogs.take_dirty();
        catalogs.learn_levels("mock", &[Autonomy::FullAuto, Autonomy::Ask], None);
        let saved = catalogs.take_dirty().expect("the levels are saved");
        catalogs.learn_levels("mock", &[Autonomy::FullAuto, Autonomy::Ask], None);
        assert!(
            catalogs.take_dirty().is_none(),
            "the same levels change nothing"
        );
        // A later list keeps the levels; one without controls drops them.
        catalogs.learn("mock", "mock", &lists("smart", None), false, None);
        let catalog = catalogs.get("mock").unwrap();
        assert!(catalog.controls.is_empty());
        assert_eq!(catalog.autonomy_levels, [Autonomy::FullAuto, Autonomy::Ask]);
        let restarted = read();
        restarted.merge_saved(&saved);
        assert_eq!(
            restarted.get("mock").unwrap().autonomy_levels,
            [Autonomy::FullAuto, Autonomy::Ask]
        );
        // A record saved before access was kept reads with none.
        let mut older: serde_json::Value = serde_json::from_str(&saved).unwrap();
        let entry = older["catalogs"]["mock"].as_object_mut().unwrap();
        entry.remove("controls");
        entry.remove("autonomy_levels");
        let restarted = read();
        restarted.merge_saved(&older.to_string());
        let catalog = restarted.get("mock").expect("an older record still loads");
        assert!(catalog.controls.is_empty() && catalog.autonomy_levels.is_empty());
    }

    /// A book whose saved record was read.
    fn read() -> Arc<Catalogs> {
        let catalogs = Catalogs::new();
        lock(&catalogs.state).loaded = true;
        catalogs
    }

    /// An agent can list its models before this start has read the saved lists, and the quit can
    /// come then too: its lists are saved all the same, beside those of the agents that did not run.
    #[tokio::test]
    async fn a_quit_before_the_saved_lists_were_read_loses_none() {
        let dir = tempfile::tempdir().unwrap();
        let profile = crate::profile::Profiles::new(crate::paths::DataRoot::at(dir.path()))
            .open_active()
            .unwrap();
        let owner = crate::owner::ProfileOwner::acquire(&profile).unwrap();
        let (opened, _) = crate::store::Store::open(&profile).unwrap();
        let store =
            ChatStore::start(opened, owner, &profile, "device".into(), Handle::current()).unwrap();
        let last_time = read();
        last_time.learn("other", "other", &lists("tiny", None), true, None);
        last_time.save_now(&store).await;

        // Nobody has read them yet, as when the start and the quit are one moment.
        let this_time = Catalogs::new();
        this_time.learn("mock", "mock", &lists("smart", None), true, None);
        this_time.save_now(&store).await;

        let next_time = Catalogs::new();
        assert!(load(&Arc::downgrade(&next_time), &store).await);
        let starts_on = |agent: &str| {
            next_time
                .get(agent)
                .and_then(|catalog| catalog.default_model().map(str::to_owned))
        };
        assert_eq!(starts_on("mock").as_deref(), Some("smart"));
        assert_eq!(starts_on("other").as_deref(), Some("tiny"));
        assert!(store.shutdown(Duration::from_secs(5)).await);
    }

    #[test]
    fn saved_catalogs_round_trip_and_never_replace_newer_ones_or_a_newer_record() {
        let unread = Catalogs::new();
        unread.learn("mock", "mock", &lists("smart", None), true, None);
        assert!(
            unread.take_dirty().is_none(),
            "nothing is saved over an unread record"
        );
        let catalogs = read();
        catalogs.learn("mock", "mock", &lists("smart", None), true, None);
        let saved = catalogs.take_dirty().expect("dirty");
        assert!(catalogs.take_dirty().is_none(), "saved once");
        let restarted = read();
        restarted.merge_saved(&saved);
        assert_eq!(restarted.get("mock"), catalogs.get("mock"));
        assert!(restarted.take_dirty().is_none(), "nothing new to save");
        // A list learned before the saved ones arrived wins over them.
        let fresh = Catalogs::new();
        fresh.learn("mock", "mock", &lists("tiny", None), true, None);
        fresh.merge_saved(&saved);
        assert_eq!(fresh.get("mock").unwrap().default_model(), Some("tiny"));
        assert_eq!(
            fresh
                .for_agent("mock", None)
                .map(|catalog| catalog.default_model().map(str::to_owned)),
            Some(Some("tiny".into()))
        );
        // Unreadable records start over; a newer layout is read-only.
        let broken = Catalogs::new();
        broken.merge_saved("{not json");
        assert!(broken.get("mock").is_none());
        let newer = read();
        newer.merge_saved(r#"{"version":99,"catalogs":{}}"#);
        newer.learn("mock", "mock", &lists("smart", None), true, None);
        assert!(newer.take_dirty().is_none(), "a newer record is kept");
    }
}
