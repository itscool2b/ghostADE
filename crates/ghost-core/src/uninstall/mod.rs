//! Deleting everything Ghost keeps on this device, as if it had never been installed.
//!
//! The Windows uninstaller and Settings' "Delete all Ghost data" both run this through the app
//! binary's `--uninstall-cleanup` mode (the desktop crate's `uninstall` module), so one tested
//! piece of Rust decides what goes on every platform. [`plan`] looks without changing anything;
//! [`execute`] deletes what the plan found, in this order:
//!
//! 1. Ghost's worktrees ([`worktrees`]): clean ones, and those with unsaved work the person chose
//!    to delete, go with their Git registration; the rest stay where they are, unlocked;
//! 2. the folders and files Ghost names after itself ([`Targets`]), around kept worktrees, and
//!    the file that opens it at sign-in;
//! 3. in a data folder chosen with `GHOST_DATA_DIR`, only the entries Ghost made in it;
//! 4. the updater's leftovers in the temporary folder.
//!
//! The desktop removes what is no file beside this: what Ghost kept in secure storage (for the
//! profiles by [`secret_ids`]) and, on Windows, the registry's start at sign-in ([`RUN_VALUES`]).
//!
//! What stays, and why, is in `docs/uninstall.md`: the person's agents and every agent home
//! (`~/.claude`, `~/.codex`, `~/.pi` and the rest are never read), their repositories, branches
//! and commits, and files Ghost wrote into agent folders at their request. Nothing here starts
//! an agent, contacts the network or follows a link out of the folder it is deleting. A file that
//! cannot be deleted is retried ([`Retry`]) and then reported, never skipped in silence, and a
//! second run over a clean machine is a no-op.

mod remove;
mod targets;
#[cfg(test)]
mod tests;
mod worktrees;

use std::path::{Path, PathBuf};

pub use remove::Retry;
pub(crate) use remove::{Removal, is_link};
pub use targets::{
    AUTOSTART_ENTRIES, LAUNCH_AGENTS, Os, PlatformDirs, RUN_VALUES, TERMINAL_LOCATION, Targets,
};
pub use worktrees::{GitTool, Worktree};

/// How far a cleanup reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// Everything for this user on this device: the default data folder, the platform's folders
    /// for Ghost and the updater's leftovers.
    Machine,
    /// One data folder chosen with `GHOST_DATA_DIR`: only what Ghost made in it.
    DataFolder,
}

/// What one plan item is, for the review.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ItemKind {
    /// The data folder: chats, settings, worktrees, checkpoints, adapters and the webview profile
    /// on Windows.
    Data,
    /// Another folder or file the platform keeps for Ghost: window position, web caches,
    /// preferences.
    App,
    /// What opens Ghost at sign-in.
    Start,
    /// An entry Ghost made in a data folder it does not own by name.
    Entry,
    /// A leftover of the updater or the CLI in the temporary folder.
    Temporary,
}

/// One thing a cleanup removes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub kind: ItemKind,
    pub path: PathBuf,
    /// Its size on disk, when counting it stayed within the budget.
    pub bytes: Option<u64>,
}

/// What a cleanup would remove, read without changing anything.
#[derive(Debug, Clone)]
pub struct Plan {
    pub scope: Scope,
    pub items: Vec<Item>,
    /// Every Ghost worktree found in the data folders, clean or not.
    pub worktrees: Vec<Worktree>,
    /// The data folders looked at.
    pub data_roots: Vec<PathBuf>,
}

impl Plan {
    /// Worktrees whose folder holds work that is not saved anywhere else, or could not be checked.
    pub fn unsaved(&self) -> impl Iterator<Item = &Worktree> {
        self.worktrees.iter().filter(|worktree| worktree.unsaved())
    }

    /// Nothing left to remove (a second run, or a machine Ghost never ran on).
    pub fn is_empty(&self) -> bool {
        self.items.is_empty() && self.worktrees.is_empty()
    }
}

/// What happens to worktrees with unsaved work. Clean worktrees always go.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorktreeChoice {
    /// Keep every worktree with unsaved work (the default, and what a quiet uninstall does).
    KeepUnsaved,
    /// Delete these unsaved worktrees too (the ones the person saw in the review); any other
    /// unsaved worktree, such as one that changed since, stays.
    Remove(Vec<PathBuf>),
}

/// One path that could not be removed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub path: PathBuf,
    pub error: String,
    /// How many times it was tried.
    pub attempts: u32,
}

/// What a cleanup did.
#[derive(Debug, Clone, Default)]
pub struct Report {
    /// The plan items and worktree folders that are gone.
    pub removed: Vec<PathBuf>,
    /// Worktrees left in place, with their unsaved work.
    pub kept: Vec<Worktree>,
    /// Everything that could not be removed. Empty means the cleanup is complete.
    pub failed: Vec<Failure>,
    /// Things worth saying that are not failures (a registration Git could not prune).
    pub notes: Vec<String>,
}

impl Report {
    pub fn complete(&self) -> bool {
        self.failed.is_empty()
    }
}

/// Names Ghost creates directly in a data folder, by this version or an earlier one (the
/// account and configuration-switch files are from when Ghost had accounts). In a folder
/// chosen with `GHOST_DATA_DIR` only these go (with their `.corrupt-*` copies and
/// `.<name>.tmp-*` debris) and what is Ghost's in [`COMMON_FOLDERS`], since that folder may
/// hold other things.
pub const DATA_ENTRIES: &[&str] = &[
    "device.json",
    "state.json",
    "profiles",
    "run",
    "adapters",
    "agent-executables.json",
    "agent-executables.lock",
    "catalog-releases.json",
    "clones",
    "instructions",
    "accounts.lock",
    "account-passphrase-vault",
    "config-profile-transition.json",
    ".config-profile-transition.lock",
    "EBWebView",
    ".window-state.json",
    "remote.json",
    "door.json",
    "whats-new.json",
    "counted.json",
    "update-restart.json",
];

/// Whether an entry of a folder, by its name, is one Ghost made.
type IsOurs = fn(&str) -> bool;

/// Folders Ghost makes in a data folder under names anybody may use, each with what tells
/// Ghost's own entries in it. Such a folder goes whole when nothing else is in it; else only
/// Ghost's entries do.
const COMMON_FOLDERS: &[(&str, IsOurs)] = &[
    ("agents", |name| {
        ghost_agents::added::ENTRIES
            .iter()
            .chain([&crate::project_env::AGENTS_KEY_FILE])
            .any(|known| is_named(name, known))
    }),
    ("devices", |name| matches!(name, "android" | "ios")),
    ("game", |name| {
        matches!(
            name,
            "chats.json" | "chats.json.new" | "exporter" | "exports" | "godot" | "templates"
        )
    }),
    ("links", |name| {
        name.ends_with(".link") || name.ends_with(".link.new")
    }),
    ("logs", |name| {
        name.strip_prefix("ghost.")
            .and_then(|rest| rest.strip_suffix("log"))
            .is_some_and(|number| {
                number
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || byte == b'.')
            })
    }),
    ("models", |name| name == "dictation"),
    ("runtime", |name| matches!(name, "node" | "npm")),
];

/// Looks at what a cleanup over `targets` would remove. Changes nothing, and runs only read-only
/// Git commands in Ghost's own worktrees.
pub fn plan(targets: &Targets, git: &GitTool) -> Plan {
    let mut budget = remove::SizeBudget::default();
    let mut items = Vec::new();
    let mut push = |kind, path: PathBuf, items: &mut Vec<Item>| {
        if std::fs::symlink_metadata(&path).is_ok() {
            let bytes = budget.size(&path);
            items.push(Item { kind, path, bytes });
        }
    };
    for dir in &targets.owned_dirs {
        // Each data folder is data, the earlier name's too, which can hold a whole history.
        let kind = if targets.scope == Scope::Machine && targets.data_roots.contains(dir) {
            ItemKind::Data
        } else {
            ItemKind::App
        };
        push(kind, dir.clone(), &mut items);
    }
    for file in &targets.owned_files {
        push(ItemKind::App, file.clone(), &mut items);
    }
    for file in &targets.login_starts {
        if opens_ghost(file) {
            push(ItemKind::Start, file.clone(), &mut items);
        }
    }
    for root in &targets.shared_roots {
        for entry in data_entries(root) {
            push(ItemKind::Entry, entry, &mut items);
        }
    }
    if let Some(temp) = &targets.temp_dir {
        for leftover in temporary_leftovers(temp) {
            push(ItemKind::Temporary, leftover, &mut items);
        }
    }
    let worktrees = targets
        .data_roots
        .iter()
        .flat_map(|root| worktrees::discover(root))
        .map(|path| git.inspect(&path))
        .collect();
    Plan {
        scope: targets.scope,
        items,
        worktrees,
        data_roots: targets.data_roots.clone(),
    }
}

/// Removes what `plan` found. Worktrees with unsaved work stay unless `choice` names them.
pub fn execute(plan: &Plan, choice: &WorktreeChoice, git: &GitTool, retry: &Retry) -> Report {
    let mut report = Report::default();
    let removing = |worktree: &Worktree| {
        !worktree.unsaved()
            || match choice {
                WorktreeChoice::KeepUnsaved => false,
                WorktreeChoice::Remove(paths) => {
                    paths.iter().any(|path| same(path, &worktree.path))
                }
            }
    };
    let mut kept = Vec::new();
    for worktree in &plan.worktrees {
        if removing(worktree) {
            let mut removal = remove::Removal::new(retry);
            git.unlock(worktree);
            removal.remove(&worktree.path, &[]);
            if removal.failed.is_empty() {
                report.removed.push(worktree.path.clone());
                if let Some(note) = git.prune(worktree) {
                    report.notes.push(note);
                }
            }
            report.failed.extend(removal.failed);
        } else {
            // Its folder stays where it is, registered with its repository, and is no longer
            // locked by Ghost, so `git worktree remove` works on it like any other.
            git.unlock(worktree);
            kept.push(worktree.path.clone());
            report.kept.push(worktree.clone());
        }
    }
    for item in &plan.items {
        let mut removal = remove::Removal::new(retry);
        removal.remove(&item.path, &kept);
        if removal.failed.is_empty() && !removal.kept_any {
            report.removed.push(item.path.clone());
        }
        report.failed.extend(removal.failed);
    }
    // A data folder chosen with GHOST_DATA_DIR goes too once nothing else is in it.
    for root in &plan.data_roots {
        if std::fs::remove_dir(root).is_ok() {
            report.removed.push(root.clone());
        }
    }
    report.removed.dedup();
    report
}

/// The ids of what every profile in `data_roots` keeps in secure storage, so it leaves with them:
/// the token of each added agent account ([`crate::agent_accounts`]) and the key of the project
/// variables ([`crate::project_env`]). Read before anything is removed.
pub fn secret_ids(data_roots: &[PathBuf]) -> Vec<String> {
    let mut ids: Vec<String> = data_roots
        .iter()
        .filter_map(|root| std::fs::read_dir(root.join("profiles")).ok())
        .flat_map(|entries| entries.filter_map(|entry| entry.ok()))
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .flat_map(|entry| {
            let mut ids = crate::agent_accounts::AgentAccountsStore::stored_ids(&entry.path());
            ids.extend(crate::project_env::ProjectEnv::stored_id(&entry.path()));
            // So is the person's key for Linear.
            ids.extend(crate::pulls::Pulls::stored_id(&entry.path()));
            ids
        })
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

/// Whether what opens at sign-in by the file `path` is Ghost. A launch agent is Ghost's by its
/// name. An autostart entry's name is one another program may use, so its command tells: Ghost
/// has always written one that opens the program in the background.
fn opens_ghost(path: &Path) -> bool {
    path.extension().is_some_and(|kind| kind == "plist")
        || std::fs::read_to_string(path).is_ok_and(|text| {
            text.lines()
                .map(str::trim)
                .any(|line| line.starts_with("Exec=\"") && line.ends_with("\" --background"))
        })
}

/// The keys in secure storage that open the variables of the agents added in `data_roots`, by
/// id. Read before anything is removed.
pub fn agents_key_ids(data_roots: &[PathBuf]) -> Vec<String> {
    data_roots
        .iter()
        .filter_map(|root| crate::project_env::ProjectEnv::stored_agents_id(&root.join("agents")))
        .collect()
}

/// The entries Ghost made in `root`, by [`DATA_ENTRIES`] and [`COMMON_FOLDERS`].
pub fn data_entries(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.filter_map(|entry| entry.ok()) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if DATA_ENTRIES.iter().any(|known| is_named(&name, known)) {
            found.push(entry.path());
        } else if let Some((_, ours)) = COMMON_FOLDERS.iter().find(|(known, _)| name == *known) {
            found.extend(common_folder(&entry.path(), *ours));
        }
    }
    found.sort();
    found
}

/// What goes of a folder with a name anybody may use: all of it, or only Ghost's entries where it
/// holds something else too. A link to such a folder goes as a link or stays as it is, since
/// nothing here reaches through one.
fn common_folder(path: &Path, ours: fn(&str) -> bool) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(path) else {
        return Vec::new();
    };
    // An entry that cannot be read is somebody else's as far as anybody can tell.
    let mut own = Vec::new();
    let mut all = true;
    for entry in entries {
        match entry {
            Ok(entry) if ours(&entry.file_name().to_string_lossy()) => own.push(entry.path()),
            _ => all = false,
        }
    }
    if all {
        vec![path.to_path_buf()]
    } else if std::fs::symlink_metadata(path).is_ok_and(|meta| !remove::is_link(&meta)) {
        own
    } else {
        Vec::new()
    }
}

/// Whether `name` is `known`, the copy of it that was set aside as damaged, or what a write of it
/// left behind.
fn is_named(name: &str, known: &str) -> bool {
    name == known
        || name
            .strip_prefix(known)
            .is_some_and(|rest| rest.starts_with(".corrupt-"))
        || name
            .strip_prefix('.')
            .and_then(|rest| rest.strip_prefix(known))
            .is_some_and(|rest| rest.starts_with(".tmp-"))
}

/// The updater's downloads (`Ghost-<version>-updater-*`, named after the product, which the
/// updater keeps) and the CLI's probe folders (`ghost-cli-*`) in the temporary folder, and the
/// same under the app's earlier names (`o7-`, `auracode-`, `o7-cli-`, `aura-cli-`), which a copy
/// updated from then may have left.
pub fn temporary_leftovers(temp: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(temp) else {
        return Vec::new();
    };
    let mut found: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let versioned = |prefix: &str| {
                name.strip_prefix(prefix)
                    .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()))
            };
            let updater = ["Ghost-", "o7-", "auracode-"]
                .iter()
                .any(|prefix| versioned(prefix))
                && name.contains("-updater-");
            updater
                || ["ghost-cli-", "o7-cli-", "aura-cli-"]
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
        })
        .map(|entry| entry.path())
        .collect();
    found.sort();
    found
}

/// Profiles another Ghost process holds right now (`<profile>/owner.lock`), and data folders
/// whose `accounts.lock` an earlier version, still running, holds: the cleanup waits until this is
/// empty. Never creates a lock file.
pub fn in_use(data_roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut busy = Vec::new();
    for root in data_roots {
        if held(&root.join("accounts.lock")) {
            busy.push(root.clone());
        }
        let Ok(profiles) = std::fs::read_dir(root.join("profiles")) else {
            continue;
        };
        for profile in profiles.filter_map(|entry| entry.ok()) {
            if held(&profile.path().join("owner.lock")) {
                busy.push(profile.path());
            }
        }
    }
    busy
}

/// Whether another process holds the lock on `path`. A missing file is not held.
fn held(path: &Path) -> bool {
    let Ok(file) = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
    else {
        return false;
    };
    matches!(file.try_lock(), Err(std::fs::TryLockError::WouldBlock))
}

/// Two spellings of one path (`C:/x` and `C:\x`, a verbatim prefix, a different case on Windows).
fn same(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    match (std::fs::canonicalize(left), std::fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => {
            let normal = |path: &Path| {
                let text = path.to_string_lossy().replace('\\', "/");
                let text = text.trim_start_matches("//?/").trim_end_matches('/');
                if cfg!(windows) {
                    text.to_lowercase()
                } else {
                    text.to_owned()
                }
            };
            normal(left) == normal(right)
        }
    }
}
