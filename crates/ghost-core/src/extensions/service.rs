//! What the person sees of their extensions and does with them: the switch, the list, looking at one
//! before it is added, adding, switching, giving rights, looking for updates and removing.
//!
//! Nothing of an extension runs while it is looked at, and only the files that were shown can be
//! added: they are held in memory under a token, and read from nowhere again.

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use ghost_process::{Spawner, find_program};
use ghost_protocol::extensions::{
    Extension, ExtensionCard, ExtensionChange, ExtensionFile, ExtensionGiven, ExtensionList,
    ExtensionPreview, ExtensionRun, ExtensionSourceKind, ExtensionUpdate, ExtensionsChanged,
};
use tokio::sync::{Semaphore, broadcast};

use super::fetch::{Address, Fetched, Installed, Origin, Wanted};
use super::package::{self, Package};
use super::{
    AT_ONCE, ExtensionParts, Extensions, Inner, Looked, MAX_EXTENSIONS, State, blocking, fetch,
    manifest, odd, run,
};
use crate::chatstore::extensions::{Command, Kept, Reply};
use crate::gitworkspaces::git::Git;
use crate::time::now_millis;

/// What was looked at can be added for this long.
const LOOKED: Duration = Duration::from_secs(15 * 60);

/// The question for an update is asked again after this long, or when the person asks.
const CHECKED: Duration = Duration::from_secs(60 * 60);

/// The most projects a person can name for one extension.
const MAX_PROJECTS: usize = 500;

const GONE: &str = "This extension is no longer here.";

impl Extensions {
    pub fn new(parts: ExtensionParts) -> Extensions {
        Extensions(Arc::new(Inner {
            dir: parts.profile.join("extensions"),
            spawner: Spawner::new(Arc::clone(&parts.registry), parts.rt.clone()),
            on: AtomicBool::new(false),
            turn: AtomicU64::new(0),
            closed: AtomicBool::new(false),
            closing: OnceLock::new(),
            changes: tokio::sync::Mutex::new(()),
            state: Mutex::new(State::default()),
            places: Arc::new(Semaphore::new(AT_ONCE)),
            news: broadcast::channel(64).0,
            parts,
        }))
    }

    /// How the service learns that Ghost is about to close, when nothing new may begin.
    pub(crate) fn gate(&self, closing: impl Fn() -> bool + Send + Sync + 'static) {
        let _ = self.0.closing.set(Box::new(closing));
    }

    /// Whether the experiment is on.
    pub fn on(&self) -> bool {
        self.0.on.load(Ordering::Acquire)
    }

    /// The experiment's switch. Off ends every program before this returns and forgets what was
    /// read; on reads the list and lets the schedules go on.
    pub(crate) fn switch(&self, on: bool) {
        if self.0.on.swap(on, Ordering::AcqRel) == on {
            return;
        }
        let turn = self.0.turn.fetch_add(1, Ordering::AcqRel) + 1;
        if !on {
            self.0.end_all();
            self.0.tell(None);
            return;
        }
        let this = self.clone();
        self.0.parts.rt.spawn(async move {
            if let Err(error) = this.0.read().await {
                tracing::warn!(%error, "the extensions could not be read");
            }
            this.0.tell(None);
            this.schedules(turn).await;
        });
    }

    /// Ghost quits, or another profile opens: every program ends before this returns, and none
    /// starts any more.
    pub(crate) fn stop_all(&self) {
        self.0.closed.store(true, Ordering::Release);
        self.0.end_all();
    }

    /// Every change, for the window.
    pub fn changes(&self) -> broadcast::Receiver<ExtensionsChanged> {
        self.0.news.subscribe()
    }

    pub async fn list(&self) -> Result<ExtensionList, String> {
        if !self.on() {
            return Ok(ExtensionList::default());
        }
        self.0.read().await?;
        let (list, running) = {
            let state = self.0.lock();
            let running: BTreeSet<String> = state
                .lives
                .iter()
                .filter(|(_, life)| life.runs())
                .map(|(id, _)| id.clone())
                .collect();
            (state.list.clone(), running)
        };
        let files = list.iter().map(|kept| kept.file.clone()).collect();
        let missing = self.0.missing(files).await;
        let extensions = list
            .into_iter()
            .zip(missing)
            .map(|(kept, missing)| Extension {
                source: kept.origin.shown(),
                given: kept.given,
                on: kept.on,
                stopped: kept.stopped,
                added_at: kept.added_at,
                updated_at: kept.updated_at,
                last_used_at: kept.last_used_at,
                running: running.contains(&kept.file.id),
                missing,
                link: self.0.parts.links.link_of(&kept.file.id),
                file: kept.file,
            });
        Ok(ExtensionList {
            on: true,
            extensions: extensions.collect(),
        })
    }

    /// Reads an extension from a folder or a repository's address and shows what it is. Nothing of
    /// it is started or kept.
    pub async fn look(
        &self,
        kind: ExtensionSourceKind,
        address: &str,
    ) -> Result<ExtensionPreview, String> {
        self.0.open()?;
        let (package, origin) = match kind {
            ExtensionSourceKind::Folder => self.0.from_folder(address).await?,
            ExtensionSourceKind::Github => {
                let address = Address::read(address)?;
                let git = self.0.git().await?;
                let fetched = fetch::fetch(&git, &self.0.dir, &Wanted::at(&address)).await?;
                from_github(fetched, &address.repository, address.ssh)
            }
        };
        self.0.show(package, origin).await
    }

    /// Looks again where an installed extension came from: at its newest version, or at the one that
    /// is installed when there is none.
    pub async fn look_again(&self, id: &str) -> Result<ExtensionPreview, String> {
        self.0.open()?;
        let origin = self.0.known(id).await?.origin;
        let (package, origin) = match &origin {
            Origin::Folder { path } => self.0.from_folder(path).await?,
            Origin::Github {
                repository,
                folder,
                reference,
                ssh,
                ..
            } => {
                let git = self.0.git().await?;
                let wanted = Wanted::again(repository, *ssh, reference.as_deref(), folder);
                let fetched = fetch::fetch(&git, &self.0.dir, &wanted).await?;
                from_github(fetched, repository, *ssh)
            }
        };
        let file = package.manifest()?;
        if file.id != id {
            return Err(format!(
                "What is there now is another extension, with the id {}. Add it as a new one if you want it.",
                file.id
            ));
        }
        self.0.show(package, origin).await
    }

    /// Whether there is anything newer where an extension came from. Nothing of it is kept. The
    /// answer of the last hour stands, unless the person asks `now`.
    pub async fn check(&self, id: &str, now: bool) -> Result<Option<ExtensionUpdate>, String> {
        self.0.open()?;
        let kept = self.0.known(id).await?;
        if !now
            && let Some((at, found)) = self.0.lock().checked.get(id)
            && at.elapsed() < CHECKED
        {
            return Ok(found.clone());
        }
        let found = self.0.newer(&kept).await?;
        self.0
            .lock()
            .checked
            .insert(id.to_owned(), (Instant::now(), found.clone()));
        Ok(found)
    }

    /// The person said yes to exactly what `token` showed them: its files are kept and it is
    /// switched on, with what they gave it.
    pub async fn add(&self, token: &str, given: ExtensionGiven) -> Result<(), String> {
        self.0.open()?;
        let looked = self
            .0
            .lock()
            .looked
            .clone()
            .filter(|looked| looked.token == token)
            .ok_or("Ghost no longer has what you looked at. Look at it again, then add it.")?;
        let given = fair(given, &looked.file)?;
        let id = looked.file.id.clone();
        let _change = self.0.changes.lock().await;
        self.0.read_now().await?;
        let before = self.0.find(&id);
        self.0.room(before.as_ref(), &looked.origin)?;
        // Nothing of the version before starts from here on, and what runs of it ends.
        self.0.halt(&id, None);

        let files = looked.package.entries();
        let now = now_millis();
        let kept = Kept {
            file: looked.file.clone(),
            origin: looked.origin.clone(),
            digest: package::digest(&files),
            files,
            given,
            on: true,
            stopped: None,
            added_at: before.as_ref().map_or(now, |kept| kept.added_at),
            updated_at: now,
            last_used_at: before.as_ref().and_then(|kept| kept.last_used_at),
            scheduled_at: before.as_ref().and_then(|kept| kept.scheduled_at),
        };
        if let Err(error) = self.0.put(&kept, &looked, before.is_none()).await {
            if let Some(before) = before {
                self.0.edit(&id, |kept| {
                    (kept.on, kept.stopped) = (before.on, before.stopped);
                });
            }
            self.0.tell(None);
            return Err(error);
        }
        {
            let mut state = self.0.lock();
            state.checked.remove(&id);
            state.looked = None;
            state.list.retain(|kept| kept.file.id != id);
            state.list.push(kept);
            in_order(&mut state.list);
        }
        self.0.sweep(&id).await;
        self.0.tell(None);
        Ok(())
    }

    /// Switches one on or off. Off ends its programs at once.
    pub async fn set_on(&self, id: &str, on: bool) -> Result<(), String> {
        self.0.open()?;
        let _change = self.0.changes.lock().await;
        let kept = self.0.known_now(id).await?;
        if on {
            self.0.unchanged(&kept).await?;
        } else {
            // Before it is written down: whatever happens there, it is off.
            self.0.halt(id, None);
        }
        let written = self
            .0
            .store(Command::Switch {
                id: id.to_owned(),
                on,
                stopped: None,
            })
            .await;
        if on && written.is_ok() {
            self.0.edit(id, |kept| {
                kept.on = true;
                kept.stopped = None;
            });
        }
        self.0.tell(None);
        written.map(|_| ())
    }

    /// Sets what it may do, never more than its file asks for. It holds from its next step on, also
    /// for a program that runs.
    pub async fn give(&self, id: &str, given: ExtensionGiven) -> Result<(), String> {
        self.0.open()?;
        let _change = self.0.changes.lock().await;
        let kept = self.0.known_now(id).await?;
        let given = fair(given, &kept.file)?;
        // The link first: a right that was taken is gone even if it cannot be written down.
        self.0.hold(id, &given).await?;
        self.0
            .store(Command::Give {
                id: id.to_owned(),
                given: given.clone(),
            })
            .await?;
        self.0.edit(id, |kept| kept.given = given);
        self.0.tell(None);
        Ok(())
    }

    /// Ends its programs and its link, and deletes its files, its log, its cards and what it kept.
    pub async fn remove(&self, id: &str) -> Result<(), String> {
        self.0.open()?;
        let _change = self.0.changes.lock().await;
        self.0.known_now(id).await?;
        self.0.halt(id, None);
        self.0.parts.links.forget(id).await;
        self.0.store(Command::Remove(id.to_owned())).await?;
        {
            let mut state = self.0.lock();
            state.list.retain(|kept| kept.file.id != id);
            state.checked.remove(id);
        }
        self.0.tell(None);
        let folder = self.0.dir.join(id);
        blocking(move || {
            // One that is still in use goes the next time the list is read.
            if let Err(error) = package::away(&folder) {
                tracing::warn!(%error, "the files of a removed extension are still in use");
            }
            Ok(())
        })
        .await
    }

    /// The log of one extension, newest first.
    pub async fn runs(&self, id: &str) -> Result<Vec<ExtensionRun>, String> {
        self.0.open()?;
        self.0.known(id).await?;
        match self.0.store(Command::Runs(id.to_owned())).await? {
            Reply::Runs(runs) => Ok(runs),
            _ => Err(odd()),
        }
    }

    /// The folder an extension keeps its own things in.
    pub async fn data_folder(&self, id: &str) -> Result<PathBuf, String> {
        self.0.open()?;
        self.0.known(id).await?;
        self.0.data(id).await
    }

    /// The cards under a chat, of the extensions that are on.
    pub async fn cards(&self, chat_id: &str) -> Result<Vec<ExtensionCard>, String> {
        if !self.on() {
            return Ok(Vec::new());
        }
        self.0.read().await?;
        let names: HashMap<String, String> = {
            let state = self.0.lock();
            let on = state.list.iter().filter(|kept| kept.on);
            on.map(|kept| (kept.file.id.clone(), kept.file.name.clone()))
                .collect()
        };
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let Reply::Cards(cards) = self.0.store(Command::Cards(chat_id.to_owned())).await? else {
            return Err(odd());
        };
        let cards = cards.into_iter().filter_map(|card| {
            Some(ExtensionCard {
                extension: names.get(&card.extension_id)?.clone(),
                chat_id: card.chat_id,
                extension_id: card.extension_id,
                markdown: card.markdown,
                cut: card.cut,
                at: card.at,
            })
        });
        Ok(cards.collect())
    }

    /// The person took a card away.
    pub async fn drop_card(&self, chat_id: &str, id: &str) -> Result<(), String> {
        self.0.open()?;
        self.0
            .store(Command::DropCard {
                chat_id: chat_id.to_owned(),
                extension_id: id.to_owned(),
            })
            .await?;
        self.0.tell(Some(chat_id));
        Ok(())
    }
}

impl Inner {
    // ---------- The list ----------

    /// Reads the list, once for each turn of the switch.
    pub(super) async fn read(&self) -> Result<(), String> {
        if self.lock().read == Some(self.turn.load(Ordering::Acquire)) {
            return Ok(());
        }
        let _change = self.changes.lock().await;
        self.read_now().await
    }

    /// The same for one who changes the list, and holds the lock for it already.
    async fn read_now(&self) -> Result<(), String> {
        let turn = self.turn.load(Ordering::Acquire);
        if self.lock().read == Some(turn) {
            return Ok(());
        }
        // Whatever the log says is running was ended with the Ghost or the switch that ran it.
        self.store(Command::Settle).await?;
        let Reply::List(mut list) = self.store(Command::List).await? else {
            return Err(odd());
        };
        in_order(&mut list);
        let dir = self.dir.clone();
        let known: BTreeSet<String> = list.iter().map(|kept| kept.file.id.clone()).collect();
        blocking(move || {
            package::clear(&dir, &known);
            Ok(())
        })
        .await?;
        let mut state = self.lock();
        // Turned off meanwhile: nobody wants to know any more.
        if self.on.load(Ordering::Acquire) && self.turn.load(Ordering::Acquire) == turn {
            state.list = list;
            state.read = Some(turn);
        }
        Ok(())
    }

    pub(super) async fn known(&self, id: &str) -> Result<Kept, String> {
        self.read().await?;
        self.find(id).ok_or_else(|| GONE.into())
    }

    async fn known_now(&self, id: &str) -> Result<Kept, String> {
        self.read_now().await?;
        self.find(id).ok_or_else(|| GONE.into())
    }

    // ---------- Looking ----------

    async fn from_folder(&self, path: &str) -> Result<(Package, Origin), String> {
        let folder = PathBuf::from(path.trim());
        if !folder.is_absolute() {
            return Err("Choose the folder that holds the extension.".into());
        }
        let own = self.dir.clone();
        blocking(move || {
            let real = std::fs::canonicalize(&folder).unwrap_or_else(|_| folder.clone());
            let own = std::fs::canonicalize(&own).unwrap_or(own);
            if real.starts_with(&own) {
                return Err(
                    "This is Ghost's own copy of an extension. Choose the folder it was written in."
                        .into(),
                );
            }
            let package = package::read_folder(&folder)?;
            let path = crate::fsutil::plain_path(&real);
            Ok((
                package,
                Origin::Folder {
                    path: path.to_string_lossy().into_owned(),
                },
            ))
        })
        .await
    }

    async fn git(&self) -> Result<Git, String> {
        let dir = self.dir.clone();
        blocking(move || {
            crate::fsutil::create_private_dir_all(&dir)
                .map_err(|_| "Ghost could not write to its own folder. Is the disk full?".into())
        })
        .await?;
        let registry = Arc::clone(&self.parts.registry);
        Git::new(&self.parts.env, registry, self.dir.join("no-hooks"))
            .await
            .map_err(|_| {
                "Git is not on this computer. An extension from GitHub is fetched with it; one in a folder needs nothing."
                    .into()
            })
    }

    /// What is newer than `kept` where it came from, asked with as little as it takes.
    async fn newer(&self, kept: &Kept) -> Result<Option<ExtensionUpdate>, String> {
        let (package, origin) = match &kept.origin {
            Origin::Folder { path } => self.from_folder(path).await?,
            Origin::Github {
                repository,
                folder,
                reference,
                ssh,
                commit,
                tree,
            } => {
                // Its address names one commit, which never becomes another.
                if reference.as_deref().is_some_and(fetch::whole_commit) {
                    return Ok(None);
                }
                let git = self.git().await?;
                let installed = Installed { commit, tree };
                let wanted = Wanted::again(repository, *ssh, reference.as_deref(), folder);
                match fetch::newer(&git, &self.dir, &wanted, installed).await? {
                    Some(fetched) => from_github(fetched, repository, *ssh),
                    None => return Ok(None),
                }
            }
        };
        let file = package.manifest()?;
        let same = package::digest(&package.entries()) == kept.digest;
        Ok((!same && file.id == kept.file.id).then(|| ExtensionUpdate {
            id: file.id,
            version: file.version,
            commit: origin.shown().commit,
        }))
    }

    /// Checks what was read, holds it under a token, and says what the person has to know.
    async fn show(
        self: &Arc<Self>,
        package: Package,
        origin: Origin,
    ) -> Result<ExtensionPreview, String> {
        let file = package.manifest()?;
        manifest::runs_on(&file, &self.parts.app_version)?;
        self.read().await?;
        let before = self.find(&file.id);
        self.room(before.as_ref(), &origin)?;
        let entries = package.entries();
        let missing = self.missing(vec![file.clone()]).await.pop();
        let token = crate::ids::new_id();
        let preview = ExtensionPreview {
            token: token.clone(),
            file: file.clone(),
            source: origin.shown(),
            files: package::listed(&entries),
            missing: missing.unwrap_or_default(),
            // What is new in it begins off, whatever it is.
            given: before.as_ref().map(|kept| ExtensionGiven {
                rights: kept.given.rights.and(&file.rights).standing(),
                ..kept.given.clone()
            }),
            change: before.map(|kept| change(&kept, &file, &entries)),
        };
        // Its files are in memory, so there is one at a time, and not for ever.
        self.lock().looked = Some(Arc::new(Looked {
            token: token.clone(),
            file,
            origin,
            package,
        }));
        let inner = Arc::downgrade(self);
        self.parts.rt.spawn(async move {
            tokio::time::sleep(LOOKED).await;
            if let Some(inner) = inner.upgrade() {
                let mut state = inner.lock();
                state.looked.take_if(|looked| looked.token == token);
            }
        });
        Ok(preview)
    }

    /// Whether what comes from `origin` may take the place of `before`, or be a new one.
    fn room(&self, before: Option<&Kept>, origin: &Origin) -> Result<(), String> {
        match before {
            // Whoever gives a program the id of one the person trusts would get its rights.
            Some(before) if !same_place(&before.origin, origin) => Err(format!(
                "An extension with the id {} is installed already, from {}. Remove that one first if you want this one.",
                before.file.id,
                before.origin.shown().address
            )),
            Some(_) => Ok(()),
            None if self.lock().list.len() >= MAX_EXTENSIONS => Err(format!(
                "{MAX_EXTENSIONS} extensions are installed. Remove one to add another."
            )),
            None => Ok(()),
        }
    }

    /// For each file, the programs it starts that are not on this computer.
    async fn missing(&self, files: Vec<ExtensionFile>) -> Vec<Vec<String>> {
        let env = self.parts.env.get().await;
        let count = files.len();
        blocking(move || {
            let vars = run::environment(&env.vars, &[]);
            let of = |file: &ExtensionFile| {
                let names: BTreeSet<&String> = manifest::runs(file)
                    .filter_map(|run| run.first())
                    // A file of its own was looked for already, and the command comes with Ghost.
                    .filter(|name| !name.contains('/') && *name != "ghost")
                    .collect();
                names
                    .into_iter()
                    .filter(|name| find_program(name, &vars).is_none())
                    .cloned()
                    .collect()
            };
            Ok(files.iter().map(of).collect())
        })
        .await
        .unwrap_or_else(|_| vec![Vec::new(); count])
    }

    // ---------- Changing ----------

    /// Puts a version on the disk and into the database.
    async fn put(&self, kept: &Kept, looked: &Arc<Looked>, fresh: bool) -> Result<(), String> {
        let id = &kept.file.id;
        self.hold(id, &kept.given).await?;
        let (home, dir) = (self.dir.join(id), self.version(id, &kept.digest));
        let looked = Arc::clone(looked);
        blocking(move || {
            // What one with this name left behind is not the new one's.
            let made = match fresh {
                true => package::away(&home),
                false => Ok(()),
            };
            made.and_then(|()| looked.package.write(&dir))
                .map_err(|error| format!("Its files could not be written: {error}."))
        })
        .await?;
        self.store(Command::Put(Box::new(kept.clone()))).await?;
        Ok(())
    }

    /// Holds the link an extension has to `given`. One that was never made has nothing to be told:
    /// the next start makes it.
    async fn hold(&self, id: &str, given: &ExtensionGiven) -> Result<(), String> {
        let links = &self.parts.links;
        if links.link_of(id).is_none() {
            return Ok(());
        }
        if given.rights.none() {
            links.forget(id).await;
            return Ok(());
        }
        links.give(id, given).await
    }
}

/// What the person gave, as it can stand: never more than the file asks for.
fn fair(given: ExtensionGiven, file: &ExtensionFile) -> Result<ExtensionGiven, String> {
    if !given.rights.beyond(&file.rights).none() {
        return Err(format!(
            "{} does not ask for this right, so it cannot be given.",
            file.name
        ));
    }
    let projects = given.projects.map(|mut projects| {
        projects.retain(|id| !id.is_empty() && id.len() <= 128);
        projects.truncate(MAX_PROJECTS);
        projects
    });
    Ok(ExtensionGiven {
        rights: given.rights.standing(),
        projects,
        day_limit: given.day_limit,
    })
}

/// Whether both name the same folder, or the same folder of the same repository. The branch may
/// differ: whoever owns the repository owns them all.
fn same_place(a: &Origin, b: &Origin) -> bool {
    match (a, b) {
        (Origin::Folder { path: a }, Origin::Folder { path: b }) => {
            a == b || (cfg!(windows) && a.eq_ignore_ascii_case(b))
        }
        (
            Origin::Github {
                repository: a,
                folder: in_a,
                ..
            },
            Origin::Github {
                repository: b,
                folder: in_b,
                ..
            },
        ) => a.eq_ignore_ascii_case(b) && in_a == in_b,
        _ => false,
    }
}

fn from_github(fetched: Fetched, repository: &str, ssh: bool) -> (Package, Origin) {
    let origin = Origin::Github {
        repository: repository.to_owned(),
        folder: fetched.folder,
        reference: fetched.reference,
        ssh,
        commit: fetched.commit,
        tree: fetched.tree,
    };
    (fetched.package, origin)
}

/// What `file` with `entries` brings that `kept` does not have.
fn change(kept: &Kept, file: &ExtensionFile, entries: &[package::Entry]) -> ExtensionChange {
    let before: HashMap<&str, &package::Entry> = kept
        .files
        .iter()
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let after: BTreeSet<&str> = entries.iter().map(|entry| entry.path.as_str()).collect();
    let mut change = ExtensionChange {
        version: kept.file.version.clone(),
        commit: kept.origin.shown().commit,
        more_rights: file.rights.beyond(&kept.file.rights),
        runs_differ: file.commands != kept.file.commands || file.events != kept.file.events,
        ..Default::default()
    };
    for entry in entries {
        match before.get(entry.path.as_str()) {
            None => change.added.push(entry.path.clone()),
            Some(old) if *old != entry => change.changed.push(entry.path.clone()),
            Some(_) => {}
        }
    }
    let gone = kept.files.iter().map(|entry| &entry.path);
    change.removed = gone
        .filter(|path| !after.contains(path.as_str()))
        .cloned()
        .collect();
    change
}

fn in_order(list: &mut [Kept]) {
    list.sort_by_cached_key(|kept| (kept.file.name.to_lowercase(), kept.file.id.clone()));
}
