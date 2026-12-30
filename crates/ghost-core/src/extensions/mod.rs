//! Extensions: small programs a person added to Ghost (docs/extensions.md).
//!
//! An extension is a program with its person's rights on this computer, and nothing here can make it
//! less than that. What Ghost does hold, each in the module that does it:
//!
//! - what it says of itself is read strictly, and what would hide what runs is refused ([`manifest`]);
//! - its files are taken once, shown, kept by their hashes in a folder of Ghost's own, and compared
//!   before every start ([`package`], [`fetch`]), so what runs is what the person said yes to;
//! - a program starts with a bare environment, a time limit and a bounded output, and ends with
//!   everything it started ([`run`]);
//! - what it does through Ghost goes through a link of its own, with the rights the person gave
//!   ([`ExtensionLinks`]), and only while one of its programs runs ([`Extensions::may_call`]);
//! - at most [`AT_ONCE`] programs run at once, nothing an extension did itself starts it again, and
//!   one that starts itself more than [`A_MINUTE`] times in a minute is switched off ([`engine`]);
//! - while the experiment is off, nothing of it is read, listed or started ([`service`]).

mod chats;
mod engine;
pub(crate) mod fetch;
pub(crate) mod manifest;
pub(crate) mod package;
pub(crate) mod run;
mod service;

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Instant;

use futures::future::BoxFuture;
use ghost_process::{EnvResolver, LeftoverRegistry, Redactor, Spawner};
use ghost_protocol::extensions::{
    ExtensionFile, ExtensionGiven, ExtensionUpdate, ExtensionsChanged,
};
use tokio::runtime::Handle;
use tokio::sync::{Semaphore, broadcast};

use crate::chatstore::ChatStore;
use crate::chatstore::extensions::{Command, Kept, Reply};
use chats::Chats;
use engine::Life;
use fetch::Origin;
use package::Package;

/// The most extensions a profile keeps.
pub const MAX_EXTENSIONS: usize = 24;

/// The most programs of all extensions together.
pub(crate) const AT_ONCE: usize = 4;

/// How often one extension may start by itself in a minute before Ghost switches it off.
pub(crate) const A_MINUTE: usize = 10;

/// An extension's way into Ghost: a link like a bot's, with the rights the person gave, for its own
/// programs only. The app makes it and answers it; whoever answers asks
/// [`Extensions::may_call`] each time.
pub trait ExtensionLinks: Send + Sync + 'static {
    /// A program of `extension` is about to start: makes its link when there is none, holds it to
    /// `given`, and says what the program needs to use it.
    fn open<'a>(
        &'a self,
        extension: &'a str,
        name: &'a str,
        given: &'a ExtensionGiven,
    ) -> BoxFuture<'a, Result<ExtensionLink, String>>;

    /// Holds the link it has to `given` from its next step on, also of a program that runs.
    fn give<'a>(
        &'a self,
        extension: &'a str,
        given: &'a ExtensionGiven,
    ) -> BoxFuture<'a, Result<(), String>>;

    /// It was removed, or may do nothing any more: its link goes.
    fn forget<'a>(&'a self, extension: &'a str) -> BoxFuture<'a, ()>;

    /// The id of its link, while it has one.
    fn link_of(&self, extension: &str) -> Option<String>;

    /// Whose link this is, when it is an extension's.
    fn whose(&self, link: &str) -> Option<String>;
}

/// What a program needs to talk to Ghost through its extension's link.
#[derive(Debug, Clone, Default)]
pub struct ExtensionLink {
    /// Variables of its environment. None of them holds the link itself, only the file it is in.
    pub set: Vec<(OsString, OsString)>,
    /// The folder of the `ghost` command.
    pub command: Option<PathBuf>,
}

/// What the service stands on.
pub struct ExtensionParts {
    /// The profile's folder.
    pub profile: PathBuf,
    pub store: Arc<ChatStore>,
    pub env: Arc<EnvResolver>,
    pub registry: Arc<LeftoverRegistry>,
    pub redactor: Arc<Redactor>,
    pub links: Arc<dyn ExtensionLinks>,
    pub app_version: String,
    pub rt: Handle,
}

/// The extensions of one profile. A cheap handle.
#[derive(Clone)]
pub struct Extensions(Arc<Inner>);

impl std::fmt::Debug for Extensions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Extensions")
            .field("on", &self.on())
            .finish_non_exhaustive()
    }
}

struct Inner {
    parts: ExtensionParts,
    /// `<profile>/extensions`: for each one a folder with its versions and what it keeps itself.
    dir: PathBuf,
    spawner: Arc<Spawner>,
    /// The experiment's switch.
    on: AtomicBool,
    /// How often the switch was turned, so that what began under another turn ends.
    turn: AtomicU64,
    /// Ghost quits, or another profile opens: nothing starts any more.
    closed: AtomicBool,
    /// Whether Ghost is about to close, as the session layer knows it.
    closing: OnceLock<Box<dyn Fn() -> bool + Send + Sync>>,
    /// One change to the list at a time.
    changes: tokio::sync::Mutex<()>,
    state: Mutex<State>,
    /// The places of the programs that run.
    places: Arc<Semaphore>,
    news: broadcast::Sender<ExtensionsChanged>,
}

/// What is known while the switch is on; all of it goes when it is turned off.
#[derive(Default)]
struct State {
    /// The turn of the switch the list was read under.
    read: Option<u64>,
    list: Vec<Kept>,
    /// What runs and waits, by extension.
    lives: HashMap<String, Life>,
    chats: Chats,
    looked: Option<Arc<Looked>>,
    /// What the question for an update last came to, by extension.
    checked: HashMap<String, (Instant, Option<ExtensionUpdate>)>,
}

/// Files the person was shown, kept until they say yes or look at something else.
struct Looked {
    token: String,
    file: ExtensionFile,
    origin: Origin,
    package: Package,
}

const OFF: &str = "Extensions are switched off. Turn them on in Settings, Experiments.";
const CLOSING: &str = "Ghost is about to close, so nothing new begins.";

impl Inner {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tell(&self, chat_id: Option<&str>) {
        let _ = self.news.send(ExtensionsChanged {
            chat_id: chat_id.map(str::to_owned),
        });
    }

    async fn store(&self, command: Command) -> Result<Reply, String> {
        self.parts
            .store
            .extensions(command)
            .await
            .map_err(|error| error.to_string())
    }

    /// Whether anything may be done with extensions now. Never asked with the state's lock held: the
    /// session layer has locks of its own.
    fn open(&self) -> Result<(), String> {
        if !self.on.load(Ordering::Acquire) {
            return Err(OFF.into());
        }
        if self.closed.load(Ordering::Acquire) || self.closing.get().is_some_and(|it| it()) {
            return Err(CLOSING.into());
        }
        Ok(())
    }

    fn find(&self, id: &str) -> Option<Kept> {
        self.lock()
            .list
            .iter()
            .find(|kept| kept.file.id == id)
            .cloned()
    }

    fn edit(&self, id: &str, change: impl FnOnce(&mut Kept)) {
        let mut state = self.lock();
        if let Some(kept) = state.list.iter_mut().find(|kept| kept.file.id == id) {
            change(kept);
        }
    }

    /// The folder of one version's files.
    fn version(&self, id: &str, digest: &str) -> PathBuf {
        self.dir.join(id).join(&digest[..16.min(digest.len())])
    }

    /// The folder an extension keeps its own things in, which is made when it is not there.
    async fn data(&self, id: &str) -> Result<PathBuf, String> {
        let data = self.dir.join(id).join(DATA);
        let made = data.clone();
        blocking(move || {
            crate::fsutil::create_private_dir_all(&made)
                .map_err(|_| "Ghost could not make the extension's own folder.".to_owned())
        })
        .await?;
        Ok(data)
    }

    /// Whether its files are still the ones the person said yes to.
    async fn unchanged(&self, kept: &Kept) -> Result<(), String> {
        let dir = self.version(&kept.file.id, &kept.digest);
        let files = kept.files.clone();
        blocking(move || package::unchanged(&dir, &files)).await
    }
}

/// What an extension keeps itself is beside its versions, so it stays from one to the next.
const DATA: &str = "data";

/// Work with files, away from the threads everything else runs on.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|_| odd())?
}

fn odd() -> String {
    "Something went wrong inside Ghost. Try again.".into()
}

#[cfg(test)]
mod tests;
