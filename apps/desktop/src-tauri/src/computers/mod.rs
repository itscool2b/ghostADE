//! The person's other computers, used from this window (docs/remote-sessions.md, "From another
//! computer").
//!
//! The other computer runs Ghost with remote access, and Ghost's website has a whole client for it:
//! the remote page. This part holds that page, one for each computer, over the place of a chat. The
//! page pairs, keeps its key and speaks to the computer by itself, sealed end to end, as it does in
//! any browser: Ghost here never holds another computer's key and reads none of its messages.
//!
//! A web page inside the app's window is the one thing here to be careful about, so:
//!
//! - it is no webview of Tauri's: no command, protocol or key of Ghost's reaches it ([`pages`]);
//! - nothing but the remote page loads in it, and nothing it asks a browser for is given ([`address`],
//!   [`pages`]);
//! - what it says is heard only from the remote page's own address, as the engine tells it, from
//!   the present opening of the page, in a closed set of short messages without any chat's title or
//!   text ([`bridge`], [`state`]);
//! - what it keeps is its computer's own, apart from the browser beside the chat, and goes with the
//!   computer ([`storage`]). Agents have no way to these pages: the browser's tools know its tabs only.
//!
//! Nothing of it exists before the first computer is added: no page, no engine, no timer and no
//! folder. One list is read from the database once the chats are in.

mod address;
mod bridge;
pub mod commands;
mod pages;
mod state;
mod storage;
#[cfg(windows)]
mod webview2;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ghost_core::ids::new_id;
use ghost_core::session::{MAX_COMPUTERS, SavedComputer, SessionManager};
use ghost_protocol::Millis;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Notify;
use tokio::time::{Instant, timeout, timeout_at};

use crate::browser::{BrowserRect, door};
use crate::error::{AppError, AppErrorCode};
use crate::state::AppState;
use crate::sync::lock;
use crate::watchdog::on_window;
use crate::window::MAIN_WINDOW;

use address::{Pairing, Site};
use bridge::{Can, Link, Tell, Why};
pub use state::ComputerState;
use state::{Adding, Computer, Computers, Effect, Page};
use storage::Shelf;

/// The window event everything about the computers goes out on ([`ComputersEvent`]).
pub const EVENT: &str = "ghost-computers";

/// From the window's start to the first page: opening Ghost comes first.
const STARTS_AFTER: Duration = Duration::from_secs(4);
/// The longest one page holds up the next while Ghost starts.
const NEXT_AFTER: Duration = Duration::from_secs(8);
/// How long the website has to bring the page.
const LOADS_WITHIN: Duration = Duration::from_secs(20);
/// How long a page that has loaded has to say hello. One that does not is from before it could.
const SPEAKS_WITHIN: Duration = Duration::from_secs(6);
/// How long a computer has to answer a pairing.
const PAIRS_WITHIN: Duration = Duration::from_secs(45);
/// How long a computer that is said to be away has to come back while it is being paired: its Ghost
/// may be connecting again this moment.
const AWAY_FOR: Duration = Duration::from_secs(12);
/// How long a computer has to answer before it is removed without being told, and to be told.
const REACHED_WITHIN: Duration = Duration::from_secs(8);
const TOLD_WITHIN: Duration = Duration::from_secs(6);
/// How long the engine has to empty a removed computer's storage.
const EMPTIED_WITHIN: Duration = Duration::from_secs(4);
/// After how long a page that did not load is asked for again, by how often it was.
const AGAIN_AFTER: [Duration; 5] = [
    Duration::from_secs(15),
    Duration::from_secs(30),
    Duration::from_secs(60),
    Duration::from_secs(120),
    Duration::from_secs(300),
];
/// After how long a page whose process ended is opened again by itself: its computer's notices come
/// through it, whether or not somebody looks.
const RISES_AFTER: Duration = Duration::from_secs(60);
/// How often the computers that stay connected are written down as seen.
const NOTED_EVERY: Duration = Duration::from_secs(300);
/// How long the pages have to close: they live on the window's thread.
const PAGES_CLOSE_WITHIN: Duration = Duration::from_secs(3);
/// Changes that come together go to the window together.
const TOLD_TOGETHER: Duration = Duration::from_millis(60);
/// Whoever waits for a page looks again this often at least: how long something has lasted is told
/// by no change.
const LOOKS_EVERY: Duration = Duration::from_secs(1);

/// Another computer, as the window draws it.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct OtherComputer {
    pub id: String,
    pub name: String,
    pub state: ComputerState,
    /// When it last answered.
    pub seen_at: Option<Millis>,
    /// Its page is loaded, and can be shown.
    pub open: bool,
    /// The chat its page shows.
    pub chat: Option<String>,
    /// The chats there that wait for the person.
    pub waiting: Vec<WaitingThere>,
}

/// A chat on another computer that waits for the person.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct WaitingThere {
    pub chat: String,
    /// What it waits for: "Codex wants to run a command".
    pub text: String,
    /// Since when, as far as this window saw: a chat that asks again has another time.
    pub since: Millis,
}

/// Every other computer.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct OtherComputers {
    /// Why this system cannot show one, when it cannot.
    pub unavailable: Option<String>,
    pub computers: Vec<OtherComputer>,
}

/// Where a pressed notification leads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ComputerTarget {
    pub computer: String,
    pub chat: String,
}

/// What became of a computer that was removed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct RemovedComputer {
    /// It was told, and has forgotten this computer. When not, it still lists it.
    pub told: bool,
}

/// What the window is told.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ComputersEvent {
    Changed {
        computers: Vec<OtherComputer>,
    },
    /// One of Ghost's own shortcuts was pressed in a computer's page: the key beside Ctrl or Cmd.
    Key {
        key: String,
    },
    /// A notification was pressed: the window takes where it leads (`computers_take_navigation`).
    Open,
}

/// How a page's load went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Loaded {
    Yes,
    #[cfg(any(windows, target_os = "linux"))]
    No,
}

/// The Ghost profile whose computers these are.
struct Profile {
    shelf: Shelf,
    manager: SessionManager,
}

#[derive(Default)]
struct Inner {
    computers: Computers,
    profile: Option<Profile>,
    /// Which profile's turn it is: what an earlier one still waits for ends.
    epoch: u64,
    /// The list was read.
    read: bool,
    /// The openings whose page has loaded, and has not said hello yet.
    loaded: Vec<u64>,
    /// Where a pressed notification leads, until the window takes it.
    target: Option<ComputerTarget>,
    /// The window is about to be told.
    telling: bool,
    /// The computers that stay connected are being written down as seen.
    noting: bool,
    closed: bool,
}

pub struct Service {
    app: AppHandle,
    site: Option<Site>,
    unavailable: Option<String>,
    inner: Mutex<Inner>,
    /// Something changed: whoever waits looks again.
    changed: Notify,
    /// One page opens at a time.
    opening: tokio::sync::Mutex<()>,
    /// The list is read once.
    reading: tokio::sync::Mutex<()>,
}

fn now() -> Millis {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            Millis::try_from(since.as_millis()).unwrap_or(Millis::MAX)
        })
}

fn refused(why: impl Into<String>) -> AppError {
    AppError::new(AppErrorCode::InvalidArgument, why)
}

fn failed(why: impl Into<String>) -> AppError {
    AppError::new(AppErrorCode::Internal, why)
}

/// Starts the part during setup, on the window's thread: what this system allows, and the open
/// profile's computers. Smoke runs have none.
pub fn setup(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.launch.is_smoke() {
        return;
    }
    let (relay, site) = crate::remote::origins();
    app.manage(Arc::new(Service {
        app: app.clone(),
        site: Site::new(&relay, &site),
        unavailable: unavailable(),
        inner: Mutex::default(),
        changed: Notify::new(),
        opening: tokio::sync::Mutex::new(()),
        reading: tokio::sync::Mutex::new(()),
    }));
    begin(app, false);
}

/// Why this system cannot show another computer's page, when it cannot.
fn unavailable() -> Option<String> {
    if door::unavailable() {
        return Some("Ghost cannot show another computer on this display.".into());
    }
    // Only from macOS 14 on does each page get storage of its own. Before, every page of the app
    // shares one, which is the browser's beside the chat, and agents work in that.
    #[cfg(target_os = "macos")]
    if crate::os::OsInfo::detect()
        .version
        .is_none_or(|version| version < crate::os::OsVersion::new(14, 0, 0))
    {
        return Some("Using another computer from this window needs macOS 14 or later.".into());
    }
    None
}

fn service(app: &AppHandle) -> Option<Arc<Service>> {
    app.try_state::<Arc<Service>>()
        .map(|service| Arc::clone(service.inner()))
}

/// Another profile opened: its computers take the place of the last one's.
pub fn profile_changed(app: &AppHandle) {
    begin(app, true);
}

fn begin(app: &AppHandle, switched: bool) {
    let Some(service) = service(app) else {
        return;
    };
    let state = app.state::<AppState>();
    let profile = state.chats().map(|chats| Profile {
        shelf: Shelf::new(
            &chats.profile_dir,
            &state
                .profile()
                .map(|profile| profile.id)
                .unwrap_or_default(),
        ),
        manager: chats.manager.clone(),
    });
    let (epoch, had) = {
        let mut inner = lock(&service.inner);
        let had = inner
            .computers
            .rows
            .iter()
            .any(|row| row.page != Page::Asleep)
            || inner.computers.pending.is_some();
        let dark = inner.computers.dark;
        *inner = Inner {
            epoch: inner.epoch + 1,
            closed: inner.closed,
            profile,
            ..Inner::default()
        };
        inner.computers.dark = dark;
        (inner.epoch, had)
    };
    service.changed.notify_waiters();
    if had {
        let _ = on_window(app, "computers_close", pages::close_all);
    }
    tauri::async_runtime::spawn(async move { service.start(epoch, switched).await });
}

/// The window was minimized or restored.
pub fn window_shown(app: &AppHandle, shown: bool) {
    if service(app).is_some_and(|service| !lock(&service.inner).computers.rows.is_empty()) {
        let _ = on_window(app, "computers_shown", move || pages::window_shown(shown));
    }
}

/// A computer's notification was pressed.
pub(crate) fn open_from_notice(app: &AppHandle, computer: &str, chat: &str) {
    let Some(service) = service(app) else {
        return;
    };
    // Both come from this app's own notice; the chat only ever goes to that computer's page.
    if !bridge::is_chat(chat) || lock(&service.inner).computers.get(computer).is_none() {
        return;
    }
    lock(&service.inner).target = Some(ComputerTarget {
        computer: computer.to_owned(),
        chat: chat.to_owned(),
    });
    crate::window::focus_main(app);
    let _ = app.emit_to(MAIN_WINDOW, EVENT, &ComputersEvent::Open);
}

/// Ghost closes: every page closes, within a time.
pub async fn close(app: &AppHandle) {
    let Some(service) = service(app) else {
        return;
    };
    let had = {
        let mut inner = lock(&service.inner);
        inner.closed = true;
        inner.epoch += 1;
        inner
            .computers
            .rows
            .iter()
            .any(|row| row.page != Page::Asleep)
            || inner.computers.pending.is_some()
    };
    service.changed.notify_waiters();
    if !had {
        return;
    }
    let (closed, wait) = tokio::sync::oneshot::channel();
    let posted = on_window(app, "computers_close", move || {
        pages::close_all();
        let _ = closed.send(());
    });
    if posted.is_err() || timeout(PAGES_CLOSE_WITHIN, wait).await.is_err() {
        tracing::warn!("the other computers' pages did not close in time");
    }
}

/// The app ends without having closed them before. On the window's thread.
pub fn shutdown(app: &AppHandle) {
    if let Some(service) = service(app) {
        lock(&service.inner).closed = true;
        pages::close_all();
    }
}

/// What the pages report, on the window's thread.
impl Service {
    /// A page said something. `from` is the engine's word on the page that did.
    fn heard(self: &Arc<Self>, id: &str, opening: u64, from: &str, body: &str) {
        if !self.site.as_ref().is_some_and(|site| site.is_page(from)) {
            return;
        }
        let Some(said) = bridge::read(body) else {
            return;
        };
        let effects = lock(&self.inner).computers.said(id, opening, said, now());
        self.carry_out(effects);
    }

    fn loaded(self: &Arc<Self>, id: &str, opening: u64, loaded: Loaded) {
        match loaded {
            Loaded::Yes => {
                let mut inner = lock(&self.inner);
                let waits = inner
                    .computers
                    .get(id)
                    .is_some_and(|row| row.opening == opening && row.page == Page::Opening);
                if waits && !inner.loaded.contains(&opening) {
                    inner.loaded.push(opening);
                }
                drop(inner);
                self.changed.notify_waiters();
            }
            #[cfg(any(windows, target_os = "linux"))]
            Loaded::No => self.landed(id, opening, Page::Unreached),
        }
    }

    /// A page's process ended, or (`whole`, Windows) the engine's and with it every page.
    fn ended(self: &Arc<Self>, id: &str, opening: u64, whole: bool) {
        let gone: Vec<(String, u64)> = {
            let inner = lock(&self.inner);
            let open = |row: &&Computer| {
                matches!(row.page, Page::Opening | Page::Open { .. })
                    && (whole || (row.saved.id == id && row.opening == opening))
            };
            inner
                .computers
                .rows
                .iter()
                .chain(inner.computers.pending.as_ref())
                .filter(open)
                .map(|row| (row.saved.id.clone(), row.opening))
                .collect()
        };
        let app = self.app.clone();
        let ids: Vec<String> = gone.iter().map(|(id, _)| id.clone()).collect();
        let close = move || {
            if whole {
                pages::engine_ended();
            } else {
                for id in ids {
                    pages::close(&app, &id);
                }
            }
        };
        // Asked for from another thread, because this is the engine's own event, and what the
        // window's thread asks of itself it does at once: a page must not close inside it.
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = on_window(&app, "computers_ended", close);
        });
        for (id, opening) in gone {
            self.landed(&id, opening, Page::Stopped);
            self.rises(id, opening);
        }
    }

    /// Opens a page that stopped again after a while, unless somebody was quicker.
    fn rises(self: &Arc<Self>, id: String, opening: u64) {
        let service = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(RISES_AFTER).await;
            let still = {
                let inner = lock(&service.inner);
                !inner.closed
                    && inner.computers.rows.iter().any(|row| {
                        row.saved.id == id && row.opening == opening && row.page == Page::Stopped
                    })
            };
            if still {
                let _ = service.open(&id, 0).await;
            }
        });
    }

    fn landed(self: &Arc<Self>, id: &str, opening: u64, page: Page) {
        let effects = lock(&self.inner).computers.landed(id, opening, page);
        self.carry_out(effects);
    }

    /// A link of the page the person looks at, already checked (`address::outside`).
    fn open_outside(&self, address: String) {
        let app = self.app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = app.opener().open_url(address, None::<&str>) {
                tracing::warn!(%error, "a link could not open in the browser");
            }
        });
    }
}

/// What comes of it.
impl Service {
    fn carry_out(self: &Arc<Self>, effects: Vec<Effect>) {
        for effect in effects {
            match effect {
                Effect::Changed => self.tell_window(),
                Effect::Seen { id, name } => self.write_seen(id, name),
                Effect::Notice {
                    id,
                    chat,
                    name,
                    text,
                } => {
                    let app = self.app.clone();
                    tauri::async_runtime::spawn(async move {
                        crate::native_shell::computers::notice(&app, &id, &chat, &name, &text);
                    });
                }
                Effect::Look { id } => {
                    let dark = lock(&self.inner).computers.dark;
                    self.tell(id, Tell::Look { dark }.script());
                }
                Effect::Show { id, chat } => self.tell(id, Tell::Show(Some(&chat)).script()),
                Effect::Key { id, key } => {
                    let app = self.app.clone();
                    let _ = on_window(&self.app, "computers_key", move || {
                        if pages::pressed(&id) {
                            let key = key.to_owned();
                            let _ = app.emit_to(MAIN_WINDOW, EVENT, &ComputersEvent::Key { key });
                        }
                    });
                }
            }
        }
        self.changed.notify_waiters();
    }

    /// Hands a page a message, on the window's thread.
    fn tell(&self, id: String, script: String) {
        let Some(site) = self.site.clone() else {
            return;
        };
        let _ = on_window(&self.app, "computers_tell", move || {
            pages::tell(&site, &id, &script);
        });
    }

    fn write_seen(&self, id: String, name: String) {
        let Some(manager) = self.manager() else {
            return;
        };
        tauri::async_runtime::spawn(async move {
            if let Err(error) = manager.computer_seen(&id, &name, now()).await {
                tracing::debug!(%error, "a computer could not be written down as seen");
            }
        });
    }

    /// Tells the window what changed, once for what comes together.
    fn tell_window(self: &Arc<Self>) {
        if std::mem::replace(&mut lock(&self.inner).telling, true) {
            return;
        }
        let service = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(TOLD_TOGETHER).await;
            let computers = {
                let mut inner = lock(&service.inner);
                inner.telling = false;
                listed(&inner.computers)
            };
            let _ = service
                .app
                .emit_to(MAIN_WINDOW, EVENT, &ComputersEvent::Changed { computers });
        });
    }

    /// Writes down now and then that the computers which stay connected are there: "last seen" is
    /// right after a crash too.
    fn note(self: &Arc<Self>) {
        let epoch = {
            let mut inner = lock(&self.inner);
            if std::mem::replace(&mut inner.noting, true) {
                return;
            }
            inner.epoch
        };
        let service = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(NOTED_EVERY).await;
                let effects = {
                    let mut inner = lock(&service.inner);
                    if inner.epoch != epoch {
                        return;
                    }
                    if inner.computers.rows.is_empty() {
                        inner.noting = false;
                        return;
                    }
                    inner.computers.seen_now(now())
                };
                service.carry_out(effects);
            }
        });
    }

    fn manager(&self) -> Option<SessionManager> {
        lock(&self.inner)
            .profile
            .as_ref()
            .map(|profile| profile.manager.clone())
    }

    /// Runs `work` on the window's thread, where the pages live, and answers its result.
    async fn on_main<T: Send + 'static>(
        &self,
        what: &'static str,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, AppError> {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        on_window(&self.app, what, move || {
            let _ = sender.send(work());
        })
        .map_err(|error| failed(error.to_string()))?;
        receiver.await.map_err(|_| failed("Ghost is closing."))
    }

    /// Waits until `look` finds what it looks for among the computers, for `limit` at most.
    async fn until<T>(
        &self,
        limit: Duration,
        mut look: impl FnMut(&Inner) -> Option<T>,
    ) -> Option<T> {
        let end = Instant::now() + limit;
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            // Listening before looking: what changes in between is not missed.
            changed.as_mut().enable();
            if let Some(found) = look(&lock(&self.inner)) {
                return Some(found);
            }
            let next = end.min(Instant::now() + LOOKS_EVERY);
            if timeout_at(next, changed).await.is_err() && Instant::now() >= end {
                return look(&lock(&self.inner));
            }
        }
    }
}

fn listed(computers: &Computers) -> Vec<OtherComputer> {
    computers.rows.iter().map(view).collect()
}

fn view(computer: &Computer) -> OtherComputer {
    OtherComputer {
        id: computer.saved.id.clone(),
        name: computer.saved.name.clone(),
        state: computer.state(),
        seen_at: computer.saved.seen_at,
        open: computer.is_open(),
        chat: computer.chat().map(str::to_owned),
        waiting: computer
            .waiting()
            .iter()
            .map(|waiting| WaitingThere {
                chat: waiting.chat.clone(),
                text: waiting.sentence(),
                since: computer.since(&waiting.chat),
            })
            .collect(),
    }
}

/// The pages' coming and going.
impl Service {
    /// Reads the open profile's list, once.
    async fn read(&self) -> Result<(), AppError> {
        let _once = self.reading.lock().await;
        let (manager, epoch) = {
            let inner = lock(&self.inner);
            if inner.read {
                return Ok(());
            }
            let Some(profile) = &inner.profile else {
                return Ok(());
            };
            (profile.manager.clone(), inner.epoch)
        };
        let saved = manager.computers().await?;
        let mut inner = lock(&self.inner);
        if inner.epoch == epoch {
            inner.computers.rows = saved
                .into_iter()
                .filter(|saved| storage::is_id(&saved.id))
                .map(Computer::new)
                .collect();
            inner.read = true;
        }
        Ok(())
    }

    /// Some seconds after a profile opened: what crashes left goes, and the pages of the first few
    /// computers open one after another, so that their notices come without anybody looking.
    async fn start(self: Arc<Self>, epoch: u64, switched: bool) {
        // A window that is there already shows the last profile's until it is told.
        if switched && self.read().await.is_ok() {
            self.tell_window();
        }
        tokio::time::sleep(STARTS_AFTER).await;
        if !self.is_turn(epoch) {
            return;
        }
        if let Err(error) = self.read().await {
            tracing::warn!(%error, "the other computers could not be read");
            return;
        }
        let (shelf, ids) = {
            let inner = lock(&self.inner);
            let Some(profile) = inner.profile.as_ref().filter(|_| inner.epoch == epoch) else {
                return;
            };
            let ids: Vec<String> = inner
                .computers
                .rows
                .iter()
                .map(|row| row.saved.id.clone())
                .collect();
            (profile.shelf.clone(), ids)
        };
        self.sweep(&shelf, &ids).await;
        if ids.is_empty() {
            return;
        }
        self.note();
        for id in ids.into_iter().take(state::LIVE_LIMIT) {
            let asleep = lock(&self.inner)
                .computers
                .get(&id)
                .is_some_and(|row| row.page == Page::Asleep);
            if !self.is_turn(epoch) {
                return;
            }
            if asleep && self.open(&id, 0).await.is_ok() {
                self.until(NEXT_AFTER, |inner| {
                    let settled = inner
                        .computers
                        .get(&id)
                        .is_none_or(|row| row.page != Page::Opening);
                    settled.then_some(())
                })
                .await;
            }
        }
    }

    /// Removes what is left of computers that are gone, before any page opens.
    async fn sweep(&self, shelf: &Shelf, kept: &[String]) {
        #[cfg(target_os = "macos")]
        {
            // The folder is there once a computer was added: without one there is nothing to ask.
            let there = shelf.root().is_dir();
            if there && self.unavailable.is_none() {
                let (stores, ids) = (shelf.clone(), kept.to_vec());
                let _ = self
                    .on_main("computers_sweep", move || pages::sweep(&stores, &ids))
                    .await;
            }
        }
        let (shelf, kept) = (shelf.clone(), kept.to_vec());
        let _once = self.opening.lock().await;
        let _ = tauri::async_runtime::spawn_blocking(move || shelf.sweep(&kept)).await;
    }

    fn is_turn(&self, epoch: u64) -> bool {
        let inner = lock(&self.inner);
        inner.epoch == epoch && !inner.closed
    }

    /// Opens a computer's page, hidden. `tries` is how often it did not load before.
    async fn open(self: &Arc<Self>, id: &str, tries: usize) -> Result<u64, AppError> {
        self.open_with(id, tries, None).await
    }

    /// The same, with a link in the page's address for one that cannot be told it.
    async fn open_with(
        self: &Arc<Self>,
        id: &str,
        tries: usize,
        link: Option<Pairing>,
    ) -> Result<u64, AppError> {
        if let Some(why) = &self.unavailable {
            return Err(failed(why));
        }
        let site = self
            .site
            .clone()
            .ok_or_else(|| failed("Ghost does not know its website."))?;
        let _one = self.opening.lock().await;
        let closing = lock(&self.inner).computers.closes_first(id);
        if let Some(closing) = closing {
            self.sleep(&closing).await;
        }
        let asked = {
            let mut inner = lock(&self.inner);
            if inner.closed {
                return Err(failed("Ghost is closing."));
            }
            let shelf = inner
                .profile
                .as_ref()
                .map(|profile| profile.shelf.clone())
                .ok_or_else(|| failed("Open a workspace first."))?;
            let opening = inner
                .computers
                .open(id)
                .ok_or_else(|| refused("This computer is not on the list any more."))?;
            pages::Asked {
                id: id.to_owned(),
                opening,
                address: site.page(link.as_ref()),
                dark: inner.computers.dark,
                site,
                shelf,
            }
        };
        self.tell_window();
        let opening = asked.opening;
        let service = Arc::clone(self);
        let built = self
            .on_main("computers_open", move || pages::open(&service, &asked))
            .await?;
        if let Err(why) = built {
            tracing::warn!(%why, "another computer's page could not open");
            self.landed(id, opening, Page::Stopped);
            return Err(failed(why));
        }
        self.see_through(id.to_owned(), opening, tries);
        Ok(opening)
    }

    fn see_through(self: &Arc<Self>, id: String, opening: u64, tries: usize) {
        let service = Arc::clone(self);
        tauri::async_runtime::spawn(async move { service.settle(&id, opening, tries).await });
    }

    /// Sees a page through its first moments: one that did not load is asked for again after a
    /// while, and one that loaded and says nothing is from before it could.
    async fn settle(self: Arc<Self>, id: &str, opening: u64, tries: usize) {
        let page = |inner: &Inner| {
            inner
                .computers
                .get(id)
                .filter(|row| row.opening == opening)
                .map(|row| row.page)
        };
        let past = |inner: &Inner| page(inner) != Some(Page::Opening);
        let landed = self
            .until(LOADS_WITHIN, |inner| {
                (past(inner) || inner.loaded.contains(&opening)).then_some(())
            })
            .await;
        if landed.is_none() {
            self.landed(id, opening, Page::Unreached);
        } else if self
            .until(SPEAKS_WITHIN, |inner| past(inner).then_some(()))
            .await
            .is_none()
        {
            self.landed(id, opening, Page::Open { speaks: false });
        }
        lock(&self.inner).loaded.retain(|known| *known != opening);
        let unreached = |inner: &Inner| page(inner) == Some(Page::Unreached);
        if !unreached(&lock(&self.inner)) {
            return;
        }
        tokio::time::sleep(AGAIN_AFTER[tries.min(AGAIN_AFTER.len() - 1)]).await;
        // Not one that is being added: whoever adds it was told.
        let again = {
            let inner = lock(&self.inner);
            unreached(&inner) && inner.computers.pending.is_none() && !inner.closed
        };
        if again {
            let _ = self.open(id, tries + 1).await;
        }
    }

    /// Closes a page nobody looks at. Its computer connects again when it is opened.
    async fn sleep(self: &Arc<Self>, id: &str) {
        let app = self.app.clone();
        let computer = id.to_owned();
        let _ = self
            .on_main("computers_sleep", move || pages::close(&app, &computer))
            .await;
        let effects = lock(&self.inner).computers.sleep(id, now());
        self.carry_out(effects);
    }
}

/// What the person does.
impl Service {
    async fn list(&self) -> Result<OtherComputers, AppError> {
        self.read().await?;
        Ok(OtherComputers {
            unavailable: self.unavailable.clone(),
            computers: listed(&lock(&self.inner).computers),
        })
    }

    /// Brings a computer's page up, on `chat` when one is named. `again` also asks one that is
    /// open, and away, to try its connection now.
    async fn show(
        self: &Arc<Self>,
        id: &str,
        chat: Option<String>,
        again: bool,
    ) -> Result<(), AppError> {
        if chat.as_deref().is_some_and(|chat| !bridge::is_chat(chat)) {
            return Err(refused("This is no chat."));
        }
        self.read().await?;
        let (page, effects) = {
            let mut inner = lock(&self.inner);
            inner.computers.used(id);
            let page = inner
                .computers
                .get(id)
                .map(|row| row.page)
                .ok_or_else(|| refused("This computer is not on the list any more."))?;
            let effects = chat
                .map(|chat| inner.computers.show(id, &chat))
                .unwrap_or_default();
            (page, effects)
        };
        self.carry_out(effects);
        match page {
            Page::Asleep | Page::Unreached | Page::Stopped => self.open(id, 0).await.map(|_| ()),
            Page::Open { .. } if again => {
                self.tell(id.to_owned(), Tell::Wake.script());
                Ok(())
            }
            Page::Opening | Page::Open { .. } => Ok(()),
        }
    }

    async fn place(
        &self,
        id: Option<String>,
        at: Option<BrowserRect>,
        visible: bool,
    ) -> Result<(), AppError> {
        if at.is_some_and(|at| !door::usable(&at)) {
            return Err(refused("That place is not in the window."));
        }
        {
            let mut inner = lock(&self.inner);
            match (&id, at) {
                (Some(id), Some(_)) => inner.computers.placed = Some(id.clone()),
                (Some(id), None) if inner.computers.placed.as_ref() != Some(id) => {}
                _ => inner.computers.placed = None,
            }
        }
        let app = self.app.clone();
        self.on_main("computers_place", move || {
            pages::place(&app, id.as_deref(), at, visible);
        })
        .await
    }

    async fn picture(&self, id: String) -> Result<Option<String>, AppError> {
        let taking = self
            .on_main("computers_picture", move || pages::picture(&id))
            .await?;
        Ok(match taking {
            Some(taking) => taking.jpeg().await,
            None => None,
        })
    }

    fn set_dark(self: &Arc<Self>, dark: bool) {
        let speaking: Vec<String> = {
            let mut inner = lock(&self.inner);
            if std::mem::replace(&mut inner.computers.dark, dark) == dark {
                return;
            }
            inner
                .computers
                .rows
                .iter()
                .chain(inner.computers.pending.as_ref())
                .filter(|row| row.speaks() && row.can.look)
                .map(|row| row.saved.id.clone())
                .collect()
        };
        for id in speaking {
            self.tell(id, Tell::Look { dark }.script());
        }
    }

    /// Adds the computer a pairing link is of: its page opens unseen, pairs by itself, and the row
    /// is written once the computer has answered. One that is on the list is paired again.
    pub(crate) async fn add(self: &Arc<Self>, text: &str) -> Result<OtherComputer, AppError> {
        if let Some(why) = &self.unavailable {
            return Err(failed(why));
        }
        let link = Pairing::find(text).ok_or_else(|| {
            refused(
                "That is not a pairing link. On the other computer, open Settings, Remote access, press Pair a device, and copy the link it shows.",
            )
        })?;
        let tag = link.tag();
        if crate::remote::service(&self.app).is_ok_and(|own| own.room_tag() == tag) {
            return Err(refused(
                "This link is of this computer. Make one on the other computer, and paste it here.",
            ));
        }
        self.read().await?;
        let (id, again) = {
            let mut inner = lock(&self.inner);
            if inner.profile.is_none() {
                return Err(failed("Open a workspace first."));
            }
            if inner.computers.adding.is_some() {
                return Err(refused(
                    "Ghost is still adding a computer. Wait for it, or cancel it first.",
                ));
            }
            let known = inner
                .computers
                .rows
                .iter()
                .find(|row| row.saved.tag == tag)
                .map(|row| row.saved.id.clone());
            let again = known.is_some();
            if !again && inner.computers.rows.len() >= MAX_COMPUTERS {
                return Err(refused(format!(
                    "Ghost holds {MAX_COMPUTERS} other computers. Remove one to add another."
                )));
            }
            let id = known.unwrap_or_else(new_id);
            if !again {
                inner.computers.pending = Some(Computer::new(SavedComputer {
                    id: id.clone(),
                    tag: tag.clone(),
                    name: String::new(),
                    added_at: now(),
                    seen_at: None,
                }));
            }
            inner.computers.adding = Some(Adding {
                id: id.clone(),
                cancelled: false,
            });
            (id, again)
        };
        let paired = self.pair(&id, &link).await;
        let added = match paired {
            Ok(name) => self.keep(&id, &tag, &name, again).await,
            Err(why) => Err(why),
        };
        let (cancelled, there) = {
            let mut inner = lock(&self.inner);
            let cancelled = inner
                .computers
                .adding
                .take()
                .is_some_and(|adding| adding.cancelled);
            let pending = inner.computers.pending.take();
            (cancelled, pending.is_some())
        };
        self.changed.notify_waiters();
        self.tell_window();
        match added {
            Ok(added) => Ok(added),
            Err(why) => {
                if again {
                    // With the pairing it had, if that still holds.
                    let _ = self.open(&id, 0).await;
                } else if there {
                    self.discard(&id).await;
                }
                Err(if cancelled {
                    refused("Cancelled.")
                } else {
                    why
                })
            }
        }
    }

    /// Has a computer's page pair with a link. Answers the computer's name; an empty one when the
    /// page is from before it could say, and asks the person itself.
    async fn pair(self: &Arc<Self>, id: &str, link: &Pairing) -> Result<String, AppError> {
        enum First {
            Speaks(Can),
            Quiet,
            Unreached,
            Stopped,
            Cancelled,
        }
        self.open(id, 0).await?;
        let first = self
            .until(LOADS_WITHIN + SPEAKS_WITHIN * 2, |inner| {
                if cancelled(inner) {
                    return Some(First::Cancelled);
                }
                let row = inner.computers.get(id)?;
                match row.page {
                    Page::Open { speaks: true } => Some(First::Speaks(row.can)),
                    Page::Open { speaks: false } => Some(First::Quiet),
                    Page::Unreached => Some(First::Unreached),
                    Page::Stopped => Some(First::Stopped),
                    Page::Asleep | Page::Opening => None,
                }
            })
            .await;
        match first {
            Some(First::Speaks(can)) if can.pair => {}
            // A page that cannot be told finds the link in its own address, and asks the person.
            Some(First::Speaks(_) | First::Quiet) => {
                self.open_with(id, 0, Some(link.clone())).await?;
                return Ok(String::new());
            }
            Some(First::Cancelled) => return Err(refused("Cancelled.")),
            Some(First::Stopped) => {
                return Err(failed("The computer's page stopped. Try again."));
            }
            Some(First::Unreached) | None => {
                return Err(failed(
                    "Ghost's website could not be reached. Check the internet connection, then try again.",
                ));
            }
        }
        let name = self
            .app
            .state::<AppState>()
            .device()
            .map(|device| device.name)
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| "Ghost on another computer".into());
        // What it said before it was told does not count: it may have been with this computer.
        if let Some(row) = lock(&self.inner).computers.find(id) {
            row.standing = None;
        }
        self.tell(id.to_owned(), Tell::Pair { link, name: &name }.script());
        self.answered(id).await
    }

    /// Waits for the computer's answer to a pairing.
    async fn answered(&self, id: &str) -> Result<String, AppError> {
        let mut away_since: Option<Instant> = None;
        let mut last = None;
        let answer = self
            .until(PAIRS_WITHIN, |inner| {
                if cancelled(inner) {
                    return Some(Err(refused("Cancelled.")));
                }
                let row = inner.computers.get(id)?;
                match row.page {
                    Page::Unreached => {
                        return Some(Err(failed(
                            "Ghost's website could not be reached. Check the internet connection, then try again.",
                        )));
                    }
                    Page::Stopped => {
                        return Some(Err(failed("The computer's page stopped. Try again.")));
                    }
                    _ => {}
                }
                let standing = row.standing.as_ref()?;
                last = Some(standing.link);
                match standing.link {
                    Link::Ready => {
                        // Its own word on who it is was checked against the link's (`state`).
                        standing.host.as_ref().map(|host| Ok(host.name.clone()))
                    }
                    Link::Ended(why) => Some(Err(refused(said_no(why)))),
                    Link::Away | Link::SignedOut | Link::Paused => {
                        let since = *away_since.get_or_insert_with(Instant::now);
                        (since.elapsed() >= AWAY_FOR).then(|| Err(failed(no_answer(Some(standing.link)))))
                    }
                    _ => {
                        away_since = None;
                        None
                    }
                }
            })
            .await;
        answer.unwrap_or_else(|| Err(failed(no_answer(last))))
    }

    /// Writes down a computer that has just paired.
    async fn keep(
        self: &Arc<Self>,
        id: &str,
        tag: &str,
        name: &str,
        again: bool,
    ) -> Result<OtherComputer, AppError> {
        let gone = || refused("This computer is not on the list any more.");
        if !again {
            let manager = self
                .manager()
                .ok_or_else(|| failed("Open a workspace first."))?;
            let saved = manager.add_computer(id, tag, name, now()).await?;
            let mut inner = lock(&self.inner);
            // Cancelled at the very end, or another profile opened: the row is not to stay.
            let mut row = inner
                .computers
                .pending
                .take()
                .filter(|row| row.saved.id == id)
                .ok_or_else(gone)?;
            row.saved = saved;
            inner.computers.rows.push(row);
            drop(inner);
            self.note();
        }
        let mut inner = lock(&self.inner);
        inner.computers.used(id);
        inner.computers.get(id).map(view).ok_or_else(gone)
    }

    /// Whoever adds a computer has changed their mind.
    fn cancel_add(&self) {
        if let Some(adding) = &mut lock(&self.inner).computers.adding {
            adding.cancelled = true;
        }
        self.changed.notify_waiters();
    }

    /// Takes a computer off the list. It is told to forget this one, if it can be reached now; its
    /// page closes, and what that kept is deleted, either way.
    async fn remove(self: &Arc<Self>, id: &str) -> Result<RemovedComputer, AppError> {
        self.read().await?;
        if lock(&self.inner).computers.get(id).is_none() {
            return Err(refused("This computer is not on the list any more."));
        }
        let told = self.tell_goodbye(id).await;
        let manager = self
            .manager()
            .ok_or_else(|| failed("Open a workspace first."))?;
        manager.remove_computer(id).await?;
        self.discard(id).await;
        {
            let mut inner = lock(&self.inner);
            inner.computers.rows.retain(|row| row.saved.id != id);
            if inner.computers.placed.as_deref() == Some(id) {
                inner.computers.placed = None;
            }
        }
        self.tell_window();
        Ok(RemovedComputer { told })
    }

    /// Asks a computer to forget this one, through its page: only the page has the key to say it
    /// with. True when it has, or had already.
    async fn tell_goodbye(self: &Arc<Self>, id: &str) -> bool {
        if self.unavailable.is_some() || self.show(id, None, false).await.is_err() {
            return false;
        }
        // Whether it can be told, or need not be: it does not know this computer any more.
        let there = self
            .until(REACHED_WITHIN, |inner| {
                let row = inner.computers.get(id)?;
                match (
                    row.page,
                    row.standing.as_ref().map(|standing| standing.link),
                ) {
                    (Page::Unreached | Page::Stopped | Page::Open { speaks: false }, _) => {
                        Some((false, false))
                    }
                    (_, Some(Link::Ready)) if row.can.forget => Some((true, false)),
                    (_, Some(Link::Ended(Why::Removed))) => Some((false, true)),
                    _ => None,
                }
            })
            .await;
        match there {
            Some((true, _)) => {
                self.tell(id.to_owned(), Tell::Forget.script());
                self.until(TOLD_WITHIN, |inner| inner.computers.get(id)?.forgot)
                    .await
                    .unwrap_or(false)
            }
            Some((false, gone)) => gone,
            None => false,
        }
    }

    /// Closes a computer's page and deletes what it kept.
    async fn discard(self: &Arc<Self>, id: &str) {
        let shelf = lock(&self.inner)
            .profile
            .as_ref()
            .map(|profile| profile.shelf.clone());
        let Some(shelf) = shelf else {
            return;
        };
        let (emptied, wait) = tokio::sync::oneshot::channel();
        let app = self.app.clone();
        let computer = id.to_owned();
        let asked = self
            .on_main("computers_forget", move || {
                pages::forget(&app, &shelf, &computer, move || {
                    let _ = emptied.send(());
                });
            })
            .await;
        if asked.is_ok() && timeout(EMPTIED_WITHIN, wait).await.is_err() {
            tracing::warn!("a removed computer's page took long to empty");
        }
        let app = self.app.clone();
        let computer = id.to_owned();
        let _ = self
            .on_main("computers_close", move || pages::close(&app, &computer))
            .await;
    }
}

fn cancelled(inner: &Inner) -> bool {
    inner
        .computers
        .adding
        .as_ref()
        .is_none_or(|adding| adding.cancelled)
}

/// Why a computer did not take a link, and what to do.
fn said_no(why: Why) -> &'static str {
    match why {
        Why::Incomplete => {
            "The link is not whole. Copy it again on the other computer, and paste all of it."
        }
        Why::Spent => {
            "This link was used before, or is older than ten minutes. Press Pair a device on the other computer again, and paste the new link."
        }
        Why::Version => {
            "The Ghost there is too old or too new for this. Update Ghost on both computers, then try again."
        }
        Why::Elsewhere | Why::Removed | Why::Refused | Why::Other => {
            "The other computer did not take this one. It may have as many paired devices as it can, or no workspace open. Look at Settings, Remote access there, then try again."
        }
    }
}

/// Why no answer came, and what to do.
fn no_answer(link: Option<Link>) -> &'static str {
    match link {
        Some(Link::SignedOut) => {
            "The other computer is not signed in to its Ghost account. Sign in there, in Settings, Remote access, then try again."
        }
        Some(Link::Paused) => {
            "The other computer is over its plan. Open Settings, Remote access there to see what it has room for."
        }
        Some(Link::Away) => {
            "The other computer does not answer. Open Ghost there, check that Remote access is on, then try again."
        }
        _ => {
            "The other computer did not answer in time. Check that Ghost is open there, and that both computers are online."
        }
    }
}
