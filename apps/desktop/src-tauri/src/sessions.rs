//! Chat sessions in the shell: the channels a chat view's frames and the chat list's updates travel
//! on, the startup wiring of the session manager, the page-load hook, and the answers of the folder
//! picker and "Show log". How they end is in [`crate::quit`].
//!
//! Everything here is glue over ghost-core's [`SessionManager`]. The parts with decisions in them are
//! written against small seams ([`Outside`], plain closures), so their tests drive them with fakes
//! instead of a running app.
//!
//! - **Channels.** [`ChannelSink`] carries one open chat view's frames, [`StatusChannelSink`] one
//!   webview's chat-list updates. A failed send answers [`SinkGone`], which removes the subscriber;
//!   detaching drops the last Rust clone, so Tauri ends the JavaScript channel.
//! - **Page loads.** A reloaded page has new channel callbacks, so frames for the old ones would be
//!   lost without an error. [`page_load`] drops every subscription of the webview through the
//!   manager, and each sink also carries the [`PageToken`] of the page that asked for it, so a sink
//!   registered while the reload was starting fails its first send instead of lingering (see
//!   [`Pages`] for an attach whose handler starts only after the reload began).
//! - **Startup** ([`start_chats`]): the chat store takes the opened store and the owner lock, then
//!   the leftover registry, the sweep and log retention (in the background), one redactor shared by
//!   the env resolver, the protocol logs and the manager, the detector, and the manager itself.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use ghost_agents::Detector;
use ghost_core::chatstore::ChatStore;
use ghost_core::profile::Profile;
use ghost_core::project_env::ProjectEnv;
use ghost_core::session::{
    FrameSink, ManagerDeps, ManagerLimits, SessionManager, SessionTimings, SinkGone, StatusSink,
};
use ghost_drivers::driver::DriverFactory;
use ghost_drivers::factory::StandardDriverFactory;
use ghost_process::{
    EnvResolver, EnvResolverConfig, LeftoverRegistry, LogFactory, ProcessSpawner, Redactor,
    RetentionPolicy, Spawner, SweepReport, sweep_stale,
};
use ghost_protocol::EventBatch;
use ghost_protocol::session::ChatStatusUpdate;
use tauri::ipc::Channel;
use tauri::webview::PageLoadEvent;
use tokio::runtime::Handle;

use crate::boot::Booted;
use crate::error::{AppError, AppErrorCode};
use crate::sync::lock;

// ---------- Channels and pages ----------

/// Each webview's current page. A page that starts loading gets a new generation, and every
/// [`PageToken`] taken for the page before goes stale.
///
/// A command does not say which page sent it, and its handler can start after the next page began
/// loading: an attach the old page sent just before a reload would then get the new page's token
/// for a channel nobody reads (sending to it still succeeds), keeping that chat's frames flowing
/// into the webview and holding one of its subscriptions. So while a page loads, until the new
/// page subscribes to chat-list updates (the app store's first call) or finishes loading, a chat
/// view's token is stale from the start: its sink goes at its first frame, and a view of the new
/// page that met this joins again when its channel ends.
#[derive(Debug, Default)]
pub struct Pages {
    pages: Mutex<HashMap<String, Page>>,
}

#[derive(Debug, Default)]
struct Page {
    generation: Arc<AtomicU64>,
    /// A page started loading and has not shown itself yet.
    loading: bool,
}

impl Pages {
    pub(crate) fn invalidate_all(&self) -> Vec<String> {
        let mut pages = lock(&self.pages);
        for page in pages.values_mut() {
            page.generation.fetch_add(1, Ordering::AcqRel);
            page.loading = true;
        }
        pages.keys().cloned().collect()
    }
    fn token(&self, label: &str, settles: bool) -> PageToken {
        let mut pages = lock(&self.pages);
        let page = pages.entry(label.to_owned()).or_default();
        if settles {
            page.loading = false;
        }
        let generation = page.generation.load(Ordering::Acquire);
        PageToken {
            counter: Arc::clone(&page.generation),
            generation: (!page.loading).then_some(generation),
        }
    }

    /// The page a chat view's sink is made for now: stale from the start while a page loads,
    /// since the call may come from the page before it.
    pub fn for_view(&self, label: &str) -> PageToken {
        self.token(label, false)
    }

    /// The page a status channel's sink is made for now. The app store subscribes before anything
    /// else, so this is the new page's first call after a load: the page is settled from here on.
    pub fn for_status(&self, label: &str) -> PageToken {
        self.token(label, true)
    }

    /// A new page started loading in `label`.
    pub fn page_started(&self, label: &str) {
        let mut pages = lock(&self.pages);
        let page = pages.entry(label.to_owned()).or_default();
        page.generation.fetch_add(1, Ordering::AcqRel);
        page.loading = true;
    }

    /// The page in `label` finished loading: whatever the page before it sent was handled long
    /// before.
    pub fn page_finished(&self, label: &str) {
        if let Some(page) = lock(&self.pages).get_mut(label) {
            page.loading = false;
        }
    }
}

/// The page a sink was made for.
#[derive(Debug, Clone)]
pub struct PageToken {
    counter: Arc<AtomicU64>,
    /// `None`: made while a page loaded, so stale from the start.
    generation: Option<u64>,
}

impl PageToken {
    /// Whether that page is still the one its webview shows.
    pub fn is_current(&self) -> bool {
        self.generation == Some(self.counter.load(Ordering::Acquire))
    }
}

/// What a page load does: one that starts has new channel callbacks, so the webview's old
/// subscriptions are dropped (`drop_owner`, the manager's) and their sinks fail from now on; a
/// finished one settles the page. Returns whether the subscriptions were dropped.
pub fn page_load(
    pages: &Pages,
    label: &str,
    event: PageLoadEvent,
    drop_owner: impl FnOnce(&str),
) -> bool {
    match event {
        PageLoadEvent::Started => {
            pages.page_started(label);
            drop_owner(label);
            true
        }
        PageLoadEvent::Finished => {
            pages.page_finished(label);
            false
        }
    }
}

/// One open chat view's frames: the view's channel, the webview it belongs to, and the page that
/// asked for it.
pub struct ChannelSink {
    channel: Channel<EventBatch>,
    owner: String,
    page: PageToken,
}

impl ChannelSink {
    pub fn new(channel: Channel<EventBatch>, owner: impl Into<String>, page: PageToken) -> Self {
        ChannelSink {
            channel,
            owner: owner.into(),
            page,
        }
    }
}

impl FrameSink for ChannelSink {
    fn send(&self, frame: &EventBatch) -> Result<(), SinkGone> {
        if !self.page.is_current() {
            return Err(SinkGone);
        }
        self.channel.send(frame.clone()).map_err(|error| {
            tracing::debug!(%error, owner = %self.owner, chat = %frame.chat_id, "a chat view's channel failed; removing it");
            SinkGone
        })
    }

    fn owner(&self) -> &str {
        &self.owner
    }
}

/// One webview's chat-list updates.
pub struct StatusChannelSink {
    channel: Channel<ChatStatusUpdate>,
    owner: String,
    page: PageToken,
}

impl StatusChannelSink {
    pub fn new(
        channel: Channel<ChatStatusUpdate>,
        owner: impl Into<String>,
        page: PageToken,
    ) -> Self {
        StatusChannelSink {
            channel,
            owner: owner.into(),
            page,
        }
    }
}

impl StatusSink for StatusChannelSink {
    fn send(&self, update: &ChatStatusUpdate) -> Result<(), SinkGone> {
        if !self.page.is_current() {
            return Err(SinkGone);
        }
        self.channel.send(update.clone()).map_err(|error| {
            tracing::debug!(%error, owner = %self.owner, "a status channel failed; removing it");
            SinkGone
        })
    }

    fn owner(&self) -> &str {
        &self.owner
    }
}

// ---------- Startup ----------

/// What startup built for chats: the chat store, the session manager on top of it, and what
/// quitting needs.
pub struct ChatRuntime {
    pub store: Arc<ChatStore>,
    pub manager: SessionManager,
    pub registry: Arc<LeftoverRegistry>,
    /// Sentences that arrive after startup (the sweep's), shown with `app_info`'s notices.
    pub late_notices: Arc<Mutex<Vec<String>>>,
    pub(crate) services: Arc<RuntimeServices>,
    /// The profile's folder: the browser keeps its pages' data in `browser` inside it.
    pub profile_dir: PathBuf,
}

/// Process ownership and agent discovery belong to the app instance, not one profile. Reusing
/// these avoids opening competing registry files when a macOS profile switch prepares its target.
pub(crate) struct RuntimeServices {
    registry: Arc<LeftoverRegistry>,
    pub(crate) redactor: Arc<Redactor>,
    pub(crate) outside: Outside,
    /// What seals the variables of the agents a person added, which every profile shares.
    agent_keys: OnceLock<Arc<ProjectEnv>>,
}

impl std::fmt::Debug for ChatRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChatRuntime")
            .field("manager", &self.manager)
            .finish_non_exhaustive()
    }
}

/// The parts of the chat runtime that reach outside Ghost: the login shell, agent probes and
/// adapter installs, real processes, agent drivers. Tests pass their own.
#[derive(Clone)]
pub struct Outside {
    pub env: Arc<EnvResolver>,
    pub detector: Arc<Detector>,
    pub spawner: Arc<dyn ProcessSpawner>,
    pub drivers: Arc<dyn DriverFactory>,
}

impl Outside {
    /// The real ones: the user's login shell (its secret literals go to `redactor`), then
    /// everything [`Outside::over_env`] builds on it.
    pub fn real(
        registry: &Arc<LeftoverRegistry>,
        redactor: &Arc<Redactor>,
        data_dir: &Path,
        rt: &Handle,
    ) -> Outside {
        let env = EnvResolver::start(
            EnvResolverConfig {
                redactor: Some(Arc::clone(redactor)),
                // Ghost's own Node.js goes first when this computer has none that will do.
                finish: Some(ghost_agents::node_runtime::env_finish(
                    data_dir.join(RUNTIME_DIR),
                    Arc::clone(registry),
                )),
                ..EnvResolverConfig::standard()
            },
            Arc::clone(registry),
            rt.clone(),
        );
        let outside = Outside::over_env(env, registry, data_dir, rt);
        outside
            .detector
            .enable_release_checks(data_dir.join("catalog-releases.json"));
        outside.detector.enable_own_node(data_dir.join(RUNTIME_DIR));
        outside
            .detector
            .enable_added(data_dir.join(AGENTS_DIR), true);
        outside
    }

    /// The real detector, processes and drivers over `env`: the catalog's agents with their
    /// adapters in `<data root>/adapters` (detection starts in the background once `env`
    /// resolves), processes registered in `registry`, and the drivers Ghost ships (the ACP
    /// driver and the demo agent's). [`Outside::real`] passes the login shell's resolver; a test
    /// passes a fixed env whose `PATH` finds no agent, so nothing it starts reaches a real one.
    pub fn over_env(
        env: Arc<EnvResolver>,
        registry: &Arc<LeftoverRegistry>,
        data_dir: &Path,
        rt: &Handle,
    ) -> Outside {
        let detector = Detector::with_preferences(
            Arc::clone(&env),
            Arc::clone(registry),
            data_dir.join(ADAPTERS_DIR),
            rt.clone(),
            data_dir.join("agent-executables.json"),
        );
        Outside {
            env,
            detector,
            spawner: Spawner::new(Arc::clone(registry), rt.clone()),
            drivers: StandardDriverFactory::new(),
        }
    }
}

/// `<data root>/run`: one leftover registry file per running Ghost process.
pub const RUN_DIR: &str = "run";

/// `<data root>/adapters`: the npm adapters, one folder per package version.
pub const ADAPTERS_DIR: &str = "adapters";
/// `<data root>/agents`: the agents a person added, with their programs (docs/more-agents.md).
pub const AGENTS_DIR: &str = "agents";
/// Ghost's own Node.js (`<data>/runtime/node`) and its npm prefix (`<data>/runtime/npm`), fetched
/// only when this computer has no usable Node (`ghost_agents::node_runtime`).
pub const RUNTIME_DIR: &str = "runtime";

/// Starts the chat store and the session manager on what [`crate::boot::boot`] opened: the store
/// and the profile's owner lock move into the chat store's writer thread. `None` when startup did
/// not get that far (its error screen shows instead), and when the chat store cannot start, which
/// then becomes startup's fatal error. Every constructor that spawns gets `rt`, since Tauri's
/// `setup` hook runs outside any Tokio context.
pub fn start_chats(
    booted: &mut Booted,
    app_version: &str,
    rt: &Handle,
    outside: impl FnOnce(&Arc<LeftoverRegistry>, &Arc<Redactor>, &Path, &Handle) -> Outside,
) -> Option<ChatRuntime> {
    start_profile_chats(booted, app_version, rt, outside, None)
}

pub(crate) fn start_profile_chats(
    booted: &mut Booted,
    app_version: &str,
    rt: &Handle,
    outside: impl FnOnce(&Arc<LeftoverRegistry>, &Arc<Redactor>, &Path, &Handle) -> Outside,
    reuse: Option<Arc<RuntimeServices>>,
) -> Option<ChatRuntime> {
    if booted.fatal.is_some() {
        return None;
    }
    let (Some(data_dir), Some(meta), Some(dir), Some(device)) = (
        booted.data_dir.clone(),
        booted.profile.clone(),
        booted.profile_dir.clone(),
        booted.device.clone(),
    ) else {
        return None;
    };
    let (Some(store), Some(owner)) = (booted.store.take(), booted.owner.take()) else {
        return None;
    };
    let profile = Profile { meta, dir };
    let store = match ChatStore::start(store, owner, &profile, device.device_id.clone(), rt.clone())
    {
        Ok(store) => store,
        Err(error) => {
            tracing::error!(%error, "the chat store could not start");
            booted.fatal = Some(error.to_string());
            return None;
        }
    };

    let run_dir = data_dir.join(RUN_DIR);
    let registry = match reuse
        .as_ref()
        .map(|services| Ok(services.registry.clone()))
        .unwrap_or_else(|| LeftoverRegistry::open(&run_dir, rt.clone()))
    {
        Ok(registry) => registry,
        Err(error) => {
            tracing::warn!(%error, path = %run_dir.display(), "the leftover registry is unavailable; agents run without it");
            LeftoverRegistry::disabled()
        }
    };
    let late_notices = Arc::new(Mutex::new(Vec::new()));
    let own = registry.own().clone();
    let notices = Arc::clone(&late_notices);
    if reuse.is_none() {
        rt.spawn(async move {
            let report = sweep_stale(&run_dir, &own).await;
            log_sweep(&report);
            if let Some(notice) = sweep_notice(&report) {
                lock(&notices).push(notice);
            }
        });
    }

    let services = reuse.unwrap_or_else(|| {
        let redactor = Arc::new(Redactor::standard());
        Arc::new(RuntimeServices {
            outside: outside(&registry, &redactor, &data_dir, rt),
            registry: registry.clone(),
            redactor,
            agent_keys: OnceLock::new(),
        })
    });
    let redactor = services.redactor.clone();
    let Outside {
        env,
        detector,
        spawner,
        drivers,
    } = services.outside.clone();
    let logs = LogFactory::new(
        profile.logs_dir().join("protocol"),
        Arc::clone(&redactor),
        rt.clone(),
    );
    let pruning = logs.clone();
    rt.spawn(async move {
        let report = pruning.prune(RetentionPolicy::STANDARD).await;
        if report.files_removed > 0 || !report.errors.is_empty() {
            tracing::info!(
                files = report.files_removed,
                bytes = report.bytes_removed,
                errors = report.errors.len(),
                "pruned old protocol logs"
            );
        }
    });
    let worktrees =
        ghost_core::gitworkspaces::GitWorkspaces::new(&profile, env.clone(), registry.clone());
    let checkpoints =
        ghost_core::checkpoints::Checkpoints::new(&profile, env.clone(), registry.clone());
    let manager = SessionManager::new(ManagerDeps {
        worktrees: Some(worktrees),
        checkpoints: Some(checkpoints),
        store: Arc::clone(&store),
        env: env.clone(),
        spawner,
        detector,
        drivers,
        logs,
        redactor,
        device_id: device.device_id,
        app_version: app_version.to_owned(),
        limits: ManagerLimits::STANDARD,
        timings: SessionTimings::STANDARD,
        rt: rt.clone(),
    });
    // Added agent accounts keep their tokens in secure storage and their names in a plain file.
    let tokens = crate::agent_account_commands::ProfileTokens::open()
        .map(|tokens| Arc::new(tokens) as Arc<dyn ghost_core::agent_accounts::TokenVault>);
    // Usage percentages and reset times only.
    manager.persist_agent_usage(&profile.dir.join("agent-usage.json"));
    manager.set_agent_accounts(Some(Arc::new(
        ghost_core::agent_accounts::AgentAccountsStore::open(&profile.dir, tokens),
    )));
    // Project variables are sealed under a key kept the same way (docs/project-environment.md).
    let env_keys = crate::agent_account_commands::ProfileTokens::open()
        .map(|tokens| Arc::new(tokens) as Arc<dyn ghost_core::agent_accounts::TokenVault>);
    let agent_keys = services.agent_keys.get_or_init(|| {
        Arc::new(ProjectEnv::for_agents(
            &data_dir.join(AGENTS_DIR),
            env_keys.clone(),
        ))
    });
    manager.set_agent_variable_keys(Some(Arc::clone(agent_keys)));
    manager.set_project_env_keys(Some(Arc::new(ProjectEnv::open(&profile.dir, env_keys))));
    // Pull requests and issues (docs/pull-requests.md), asked of the computer's own `gh` and of
    // Linear, whose key is kept the same way. Nothing is asked until the page or a message wants it.
    let linear_key = crate::agent_account_commands::ProfileTokens::open()
        .map(|tokens| Arc::new(tokens) as Arc<dyn ghost_core::agent_accounts::TokenVault>);
    manager.set_pulls(Some(ghost_core::pulls::Pulls::open(
        &profile.dir,
        env,
        registry.clone(),
        linear_key,
    )));
    // Commands agents run in the agent terminal (docs/agent-terminal.md): owned processes like
    // every agent's, ended with the app.
    manager.set_agent_terminals(Some(ghost_core::agent_terminals::AgentTerminals::new(
        Spawner::new(registry.clone(), rt.clone()),
        rt.clone(),
    )));
    manager.start_checks();
    manager.work_on_pull_requests();
    Some(ChatRuntime {
        store,
        manager,
        registry,
        late_notices,
        services,
        profile_dir: profile.dir.clone(),
    })
}

fn log_sweep(report: &SweepReport) {
    if report.files_removed == 0 && report.killed.is_empty() && report.errors.is_empty() {
        return;
    }
    tracing::info!(
        files = report.files_removed,
        killed = report.killed.len(),
        live_owners = report.skipped_live_owner,
        reused = report.skipped_reused,
        errors = report.errors.len(),
        "swept what earlier sessions left running"
    );
}

/// The startup notice when the sweep stopped processes a crashed session left running.
pub fn sweep_notice(report: &SweepReport) -> Option<String> {
    match report.killed.len() {
        0 => None,
        1 => Some(
            "Ghost stopped 1 agent process left running by an earlier session that ended unexpectedly."
                .into(),
        ),
        n => Some(format!(
            "Ghost stopped {n} agent processes left running by an earlier session that ended unexpectedly."
        )),
    }
}

// ---------- Folder picker and protocol logs ----------

/// The folder picker's answer as `pick_folder` returns it: `None` when the user cancelled. A chat
/// folder must be valid Unicode (the agent gets it as a JSON string), so a name that is not reads
/// as a failure that says why rather than a mangled path.
pub fn picked_folder(
    picked: Option<tauri_plugin_dialog::FilePath>,
) -> Result<Option<String>, AppError> {
    let Some(picked) = picked else {
        return Ok(None);
    };
    // `simplified` drops a Windows `\\?\` prefix, which Node agents mishandle in a `cwd`.
    let path = picked.simplified().into_path().map_err(|error| {
        AppError::new(
            AppErrorCode::DialogFailed,
            format!("The folder picker returned something that isn't a folder: {error}"),
        )
    })?;
    path.into_os_string()
        .into_string()
        .map(Some)
        .map_err(|path| {
            AppError::new(
                AppErrorCode::DialogFailed,
                format!(
                    "{} can't be used: its name isn't valid Unicode.",
                    PathBuf::from(path).display()
                ),
            )
        })
}

/// The newest protocol log in a chat's log folder: logs are named `<spawn id>.jsonl` with UUIDv7
/// spawn ids, so the greatest name is the newest spawn; rotated files (`<spawn id>.1.jsonl`) are
/// older parts of a log. `None` when the folder holds none.
pub fn newest_log(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let stem = name.strip_suffix(".jsonl")?;
            let current = !stem.is_empty() && !stem.contains('.');
            (current && entry.file_type().ok()?.is_file()).then_some(name)
        })
        .max()
        .map(|name| dir.join(name))
}

/// Reveals the newest protocol log in `dir` with `reveal` (the opener plugin's `reveal_item_in_dir`
/// in the app) and returns its path. Generic over `reveal` so tests can check what would be shown
/// without opening a file manager window.
pub fn reveal_newest_log<E: std::fmt::Display>(
    dir: &Path,
    reveal: impl FnOnce(&Path) -> Result<(), E>,
) -> Result<PathBuf, AppError> {
    let path = newest_log(dir).ok_or_else(|| {
        AppError::new(
            AppErrorCode::RevealFailed,
            "This chat has no protocol log yet: one is written once its agent starts.",
        )
    })?;
    reveal(&path).map_err(|error| {
        AppError::new(
            AppErrorCode::RevealFailed,
            format!(
                "Could not show {} in the file manager: {error}",
                path.display()
            ),
        )
    })?;
    Ok(path)
}

/// A chat id names one folder under the protocol log root and nothing else: a single normal path
/// component without separators. The page passes chat ids, so one like `../..` must never reach a
/// path join.
pub fn is_plain_id(id: &str) -> bool {
    let mut components = Path::new(id).components();
    !id.contains(['/', '\\'])
        && matches!(components.next(), Some(Component::Normal(_)))
        && components.next().is_none()
}

#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use ghost_agents::FixedAgent;
    use ghost_drivers::testing::ScriptedDriverFactory;
    use ghost_process::testing::FakeSpawner;
    use ghost_process::{EnvMap, EnvSource, ResolvedEnv};
    use ghost_protocol::session::Availability;

    /// Nothing that reaches outside: a fixed env, the demo agent through a fixed detector, fake
    /// processes, no drivers.
    pub fn outside(
        _registry: &Arc<LeftoverRegistry>,
        _redactor: &Arc<Redactor>,
        _data_dir: &Path,
        _rt: &Handle,
    ) -> Outside {
        let mut vars = EnvMap::new();
        vars.insert("PATH".into(), "/usr/bin:/bin".into());
        let env = EnvResolver::fixed(ResolvedEnv {
            vars,
            source: EnvSource::Fallback {
                reason: "test".into(),
            },
            warnings: Vec::new(),
            resolved_at_ms: 0,
        });
        let mock = ghost_agents::get("mock").expect("the demo agent").clone();
        let detector = Detector::fixed(vec![FixedAgent::new(
            mock,
            Availability::Ready {
                version: None,
                path: "builtin".into(),
            },
            None,
        )]);
        let (spawner, _ends) = FakeSpawner::new();
        Outside {
            env,
            detector,
            spawner,
            drivers: ScriptedDriverFactory::new(Vec::new()),
        }
    }

    /// [`start_chats`] on the current runtime with [`outside`].
    pub fn start(booted: &mut Booted) -> Option<ChatRuntime> {
        start_chats(booted, "0.1.0", &Handle::current(), outside)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize};

    use ghost_core::paths::DataRoot;
    use ghost_protocol::session::StorageStatus;
    use tauri::ipc::InvokeResponseBody;

    use super::*;
    use crate::boot::{boot, boot_next};
    use crate::quit::{SESSIONS_DEADLINE, STORE_DEADLINE};

    fn frame(chat: &str, seq: u32) -> EventBatch {
        EventBatch {
            chat_id: chat.into(),
            seq_start: seq,
            events: vec![ghost_protocol::GhostEvent::Notice {
                level: ghost_protocol::NoticeLevel::Info,
                message: format!("frame {seq}"),
            }],
        }
    }

    /// A channel whose messages land in `seen`, failing every send once `fail` is set.
    fn recording<T>(seen: &Arc<Mutex<Vec<String>>>, fail: &Arc<AtomicBool>) -> Channel<T> {
        let seen = Arc::clone(seen);
        let fail = Arc::clone(fail);
        Channel::new(move |body| {
            if fail.load(Ordering::Acquire) {
                return Err(tauri::Error::Io(std::io::Error::other(
                    "the webview is gone",
                )));
            }
            match body {
                InvokeResponseBody::Json(json) => lock(&seen).push(json),
                InvokeResponseBody::Raw(bytes) => {
                    lock(&seen).push(format!("{} bytes", bytes.len()))
                }
            }
            Ok(())
        })
    }

    #[test]
    fn a_channel_sink_sends_frames_as_json_and_names_its_webview() {
        let pages = Pages::default();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let fail = Arc::new(AtomicBool::new(false));
        let sink = ChannelSink::new(recording(&seen, &fail), "main", pages.for_view("main"));
        assert_eq!(sink.owner(), "main");
        sink.send(&frame("c1", 7)).expect("sent");
        let sent = lock(&seen).clone();
        assert_eq!(sent.len(), 1);
        let value: serde_json::Value = serde_json::from_str(&sent[0]).expect("JSON");
        assert_eq!(value["chat_id"], "c1");
        assert_eq!(value["seq_start"], 7);
        assert_eq!(value["events"][0]["type"], "notice");
    }

    /// A failed send answers `SinkGone`, which is how the manager removes a subscriber.
    #[test]
    fn a_channel_sink_removes_itself_on_a_send_error() {
        let pages = Pages::default();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let fail = Arc::new(AtomicBool::new(false));
        let sink = ChannelSink::new(recording(&seen, &fail), "main", pages.for_view("main"));
        fail.store(true, Ordering::Release);
        assert_eq!(sink.send(&frame("c1", 0)), Err(SinkGone));

        let status =
            StatusChannelSink::new(recording(&seen, &fail), "main", pages.for_status("main"));
        let update = ChatStatusUpdate {
            chat_id: "c1".into(),
            status: ghost_protocol::SessionStatus::Ready,
            needs_attention: false,
            snoozed: None,
            title: None,
            updated_at: 1,
            goes_on_at: None,
        };
        assert_eq!(status.send(&update), Err(SinkGone));
        fail.store(false, Ordering::Release);
        status.send(&update).expect("sent once the channel works");
        assert!(lock(&seen)[0].contains("\"status\":\"ready\""));
    }

    /// Counts its drops: a channel holding one shows when its last clone went, which for a
    /// channel the page made is when Tauri ends it on the JavaScript side.
    struct Counted(Arc<AtomicUsize>);

    impl Drop for Counted {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::AcqRel);
        }
    }

    /// A channel that accepts everything and counts its drop in `dropped`.
    fn counted<T>(dropped: &Arc<AtomicUsize>) -> Channel<T> {
        let guard = Counted(Arc::clone(dropped));
        Channel::new(move |_| {
            let _keep = &guard;
            Ok(())
        })
    }

    /// Detaching drops the manager's clone of the sink, the last one: Tauri then ends the
    /// JavaScript channel.
    #[test]
    fn dropping_the_sink_drops_its_channel() {
        let dropped = Arc::new(AtomicUsize::new(0));
        let channel = counted::<EventBatch>(&dropped);
        let pages = Pages::default();
        let sink: Arc<dyn FrameSink> =
            Arc::new(ChannelSink::new(channel, "main", pages.for_view("main")));
        let manager_clone = Arc::clone(&sink);
        drop(sink);
        assert_eq!(
            dropped.load(Ordering::Acquire),
            0,
            "the manager still holds it"
        );
        drop(manager_clone);
        assert_eq!(dropped.load(Ordering::Acquire), 1);
    }

    #[test]
    fn page_load_drops_subscriptions() {
        let pages = Pages::default();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let fail = Arc::new(AtomicBool::new(false));
        let view =
            |label: &str| ChannelSink::new(recording(&seen, &fail), label, pages.for_view(label));
        let update = ChatStatusUpdate {
            chat_id: "c1".into(),
            status: ghost_protocol::SessionStatus::Stopped,
            needs_attention: false,
            snoozed: None,
            title: None,
            updated_at: 0,
            goes_on_at: None,
        };
        let old_view = view("main");
        let old_status =
            StatusChannelSink::new(recording(&seen, &fail), "main", pages.for_status("main"));
        let other_window = view("other");
        old_view.send(&frame("c1", 0)).expect("the page is current");

        let mut dropped = Vec::new();
        assert!(!page_load(
            &pages,
            "main",
            PageLoadEvent::Finished,
            |owner| { dropped.push(owner.to_owned()) }
        ));
        assert!(dropped.is_empty(), "a finished load drops nothing");
        old_view.send(&frame("c1", 1)).expect("still current");

        assert!(page_load(&pages, "main", PageLoadEvent::Started, |owner| {
            dropped.push(owner.to_owned())
        }));
        assert_eq!(
            dropped,
            ["main"],
            "the manager drops the webview's subscriptions"
        );
        // Every sink of the old page fails from now on, so one the manager registered while the
        // reload started is removed at its first frame instead of lingering.
        assert_eq!(old_view.send(&frame("c1", 2)), Err(SinkGone));
        assert_eq!(old_status.send(&update), Err(SinkGone));
        other_window
            .send(&frame("c2", 0))
            .expect("another webview keeps its subscriptions");
        // An attach the old page sent just before the reload, whose handler starts only now,
        // cannot tell the pages apart: its sink is stale from the start.
        assert_eq!(view("main").send(&frame("c1", 3)), Err(SinkGone));

        // The new page subscribes to chat-list updates before anything else; from then on its
        // views work.
        let new_status =
            StatusChannelSink::new(recording(&seen, &fail), "main", pages.for_status("main"));
        new_status
            .send(&update)
            .expect("the new page's status channel works");
        view("main")
            .send(&frame("c1", 4))
            .expect("the new page's views work");

        // A page that never subscribes is settled once it has loaded.
        page_load(&pages, "main", PageLoadEvent::Started, |_| {});
        assert_eq!(view("main").send(&frame("c1", 5)), Err(SinkGone));
        page_load(&pages, "main", PageLoadEvent::Finished, |_| {});
        view("main")
            .send(&frame("c1", 6))
            .expect("settled once loaded");
        assert_eq!(lock(&seen).len(), 6);
    }

    /// The same through the session manager the app wires `page_load` to: a page that starts
    /// loading ends its webview's chat view and status channel, and leaves another webview's.
    #[tokio::test]
    async fn page_load_ends_the_webviews_channels_in_the_manager() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut booted = boot(Ok(DataRoot::at(dir.path().join("data"))));
        let chats = testing::start(&mut booted).expect("chats");
        let folder = dir.path().join("project");
        std::fs::create_dir(&folder).expect("a chat folder");
        let chat = chats
            .manager
            .create_chat("mock", &folder)
            .await
            .expect("a chat");
        let pages = Pages::default();
        let ended = [(); 3].map(|()| Arc::new(AtomicUsize::new(0)));
        let [view, status, other] = &ended;
        chats
            .manager
            .attach(
                &chat.id,
                Arc::new(ChannelSink::new(
                    counted(view),
                    "main",
                    pages.for_view("main"),
                )),
            )
            .await
            .expect("attach");
        chats
            .manager
            .status_subscribe(Arc::new(StatusChannelSink::new(
                counted(status),
                "main",
                pages.for_status("main"),
            )));
        chats
            .manager
            .attach(
                &chat.id,
                Arc::new(ChannelSink::new(
                    counted(other),
                    "other",
                    pages.for_view("other"),
                )),
            )
            .await
            .expect("attach from another webview");

        assert!(page_load(&pages, "main", PageLoadEvent::Started, |owner| {
            chats.manager.drop_owner(owner);
        }));
        for _ in 0..500 {
            if view.load(Ordering::Acquire) == 1 && status.load(Ordering::Acquire) == 1 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert_eq!(
            view.load(Ordering::Acquire),
            1,
            "the chat view's channel ended"
        );
        assert_eq!(
            status.load(Ordering::Acquire),
            1,
            "the status channel ended"
        );
        assert_eq!(
            other.load(Ordering::Acquire),
            0,
            "another webview keeps its view"
        );
        chats.manager.shutdown_all(SESSIONS_DEADLINE).await;
        assert!(chats.store.shutdown(STORE_DEADLINE).await);
    }

    #[test]
    fn the_sweep_notice_counts_what_it_stopped() {
        let mut report = SweepReport::default();
        assert_eq!(sweep_notice(&report), None);
        report.killed.push((5001, "hermes acp".into()));
        assert_eq!(
            sweep_notice(&report).as_deref(),
            Some(
                "Ghost stopped 1 agent process left running by an earlier session that ended unexpectedly."
            )
        );
        report.killed.push((5002, "claude-agent-acp".into()));
        assert_eq!(
            sweep_notice(&report).as_deref(),
            Some(
                "Ghost stopped 2 agent processes left running by an earlier session that ended unexpectedly."
            )
        );
    }

    #[tokio::test]
    async fn startup_moves_the_store_and_the_owner_lock_into_the_chat_store() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = DataRoot::at(dir.path().join("data"));
        let mut booted = boot(Ok(root.clone()));
        let chats = testing::start(&mut booted).expect("chats start");
        assert!(
            booted.store.is_none() && booted.owner.is_none(),
            "both moved"
        );
        assert_eq!(booted.fatal, None);

        let agents = chats.manager.agents(false).await;
        assert_eq!(agents.len(), 1, "the detector given");
        assert_eq!(chats.manager.storage_status(), StorageStatus::default());
        assert!(
            chats
                .manager
                .protocol_log_dir("c1")
                .ends_with(Path::new("logs").join("protocol").join("c1"))
        );
        let second = boot(Ok(root.clone()));
        assert!(
            second
                .fatal
                .as_deref()
                .is_some_and(|fatal| fatal.starts_with("Ghost is already running")),
            "the chat store holds the profile: {:?}",
            second.fatal
        );
        drop(second);

        assert!(chats.store.shutdown(STORE_DEADLINE).await);
        drop(chats);
        let third = boot_next(&root);
        assert_eq!(third.fatal, None, "free once the store closed");
        assert_eq!(third.integrity_check, None, "and closed cleanly");
    }

    #[tokio::test]
    async fn a_failed_startup_starts_no_chats() {
        let mut booted = boot(Err(ghost_core::CoreError::NoDataDir));
        assert!(testing::start(&mut booted).is_none());
        assert!(booted.fatal.is_some());
    }

    // ---------- picker and logs ----------

    #[test]
    fn a_cancelled_picker_returns_nothing_and_a_folder_its_path() {
        assert_eq!(picked_folder(None).expect("cancelled"), None);
        let folder = tauri_plugin_dialog::FilePath::Path(PathBuf::from("/Users/me/code/app"));
        assert_eq!(
            picked_folder(Some(folder)).expect("picked").as_deref(),
            Some("/Users/me/code/app")
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_name_that_is_not_unicode_is_refused() {
        use std::os::unix::ffi::OsStringExt as _;
        let name = std::ffi::OsString::from_vec(b"/tmp/caf\xe9".to_vec());
        let error = picked_folder(Some(tauri_plugin_dialog::FilePath::Path(PathBuf::from(
            name,
        ))))
        .expect_err("refused");
        assert_eq!(error.code, AppErrorCode::DialogFailed);
        assert!(
            error.message.ends_with("its name isn't valid Unicode."),
            "{}",
            error.message
        );
    }

    #[test]
    fn the_newest_log_is_the_greatest_current_spawn() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert_eq!(newest_log(dir.path()), None, "an empty folder");
        assert_eq!(newest_log(&dir.path().join("missing")), None);
        for name in [
            "019a0000-0000-7000-8000-000000000001.jsonl",
            "019a0000-0000-7000-8000-000000000002.jsonl",
            "019a0000-0000-7000-8000-000000000003.1.jsonl",
            "notes.txt",
        ] {
            std::fs::write(dir.path().join(name), b"{}").expect("write");
        }
        std::fs::create_dir(
            dir.path()
                .join("019a0000-0000-7000-8000-000000000009.jsonl"),
        )
        .expect("a folder with a log's name");
        assert_eq!(
            newest_log(dir.path()),
            Some(
                dir.path()
                    .join("019a0000-0000-7000-8000-000000000002.jsonl")
            ),
            "rotated parts, other files and folders are skipped"
        );
    }

    #[test]
    fn show_log_reveals_the_newest_log_or_says_there_is_none() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut shown = Vec::new();
        let error = reveal_newest_log(dir.path(), |path| {
            shown.push(path.to_path_buf());
            Ok::<(), String>(())
        })
        .expect_err("no log yet");
        assert_eq!(error.code, AppErrorCode::RevealFailed);
        assert!(
            error
                .message
                .starts_with("This chat has no protocol log yet")
        );
        assert!(shown.is_empty());

        let log = dir
            .path()
            .join("019a0000-0000-7000-8000-000000000001.jsonl");
        std::fs::write(&log, b"{}").expect("write");
        let revealed = reveal_newest_log(dir.path(), |path| {
            shown.push(path.to_path_buf());
            Ok::<(), String>(())
        })
        .expect("revealed");
        assert_eq!(shown, std::slice::from_ref(&log));
        assert_eq!(revealed, log);

        let error = reveal_newest_log(dir.path(), |_| Err("no file manager is running"))
            .expect_err("failed");
        assert_eq!(error.code, AppErrorCode::RevealFailed);
        assert!(
            error
                .message
                .ends_with("in the file manager: no file manager is running"),
            "{}",
            error.message
        );
    }

    #[test]
    fn only_plain_ids_name_a_log_folder() {
        assert!(is_plain_id("019a0000-0000-7000-8000-000000000001"));
        for id in ["", "..", ".", "../etc", "a/b", "/abs", "a/", "./a"] {
            assert!(!is_plain_id(id), "{id:?}");
        }
    }
}
