//! What Ghost takes up on the disk, and the room there is.
//!
//! [`measure`] goes through Ghost's own folders and says what each kind of thing in them takes up,
//! for Settings, Data & privacy. It only looks: no file is opened, nothing outside [`Places`] is
//! read, and no link is followed out of them ([`walk`]). It can take minutes where agents work in
//! many worktrees, so it runs on a thread of its own, works half of the time at most, says what it
//! has so far, and stops as soon as nobody listens.
//!
//! What can be removed is decided where it belongs: the copies of the database by `store/copies.rs`,
//! logs by the session manager, models by the desktop app.

pub mod leftovers;
pub mod room;
pub mod walk;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::chatstore::background::rest_after;
use crate::profile;
use crate::store::{self, Copies};
use walk::{Tally, Walk};

/// What something Ghost keeps is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// The databases: every chat, project and setting.
    Chats,
    /// What is in `backups`: copies made before updates, and what a repair set aside.
    Copies,
    /// The folders agents work in beside the person's own.
    Worktrees,
    /// Pictures and files people attached, and what tools answered at length.
    Files,
    /// What undoing a turn goes back to.
    Checkpoints,
    /// Agents' adapters, and the Node.js they run on where the computer has none.
    Agents,
    /// What listens and speaks.
    Models,
    /// Pages, sign-ins and the cache of Ghost's browser, and the window's own.
    Browser,
    Logs,
    /// Emulators and what drives phones.
    Devices,
    /// The game engine.
    Games,
    /// Everything else in the data folder.
    Other,
}

/// What one kind takes up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct Part {
    pub kind: Kind,
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
    /// It is still being counted: this is what it came to so far.
    pub counting: bool,
    /// Some of it could not be read, so it is at least this much.
    pub unread: bool,
}

/// One worktree's folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct Folder {
    pub path: String,
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
}

/// What Ghost takes up, as far as it is counted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct Usage {
    /// One for each kind there is something of, in no order that says anything.
    pub parts: Vec<Part>,
    /// The worktrees counted so far.
    pub worktrees: Vec<Folder>,
    /// The copies of the databases, and how much the old ones are.
    pub copies: Copies,
    /// The room the disk has left, where the system says it.
    #[specta(type = Option<specta_typescript::Number>)]
    pub free: Option<u64>,
    /// Everything is counted.
    pub done: bool,
}

/// Where everything is.
#[derive(Debug, Clone, Default)]
pub struct Places {
    /// The data folder.
    pub root: PathBuf,
    /// What the system or the app keeps in other places: the web's data on macOS and Linux, and the
    /// models that come with Ghost.
    pub elsewhere: Vec<(Kind, PathBuf)>,
}

/// One folder or file to count.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Tree {
    kind: Kind,
    path: PathBuf,
}

/// It says what it has at most this often.
const TELL_EVERY: Duration = Duration::from_millis(250);

/// It works this long before it rests as long.
const WORK: Duration = Duration::from_millis(40);

/// Counts everything, and tells `tell` how far it is. `None` when that answers false: nobody
/// listens any more.
pub fn measure(places: &Places, tell: &mut dyn FnMut(&Usage) -> bool) -> Option<Usage> {
    let trees = trees(places);
    let mut usage = Usage {
        parts: Vec::new(),
        worktrees: Vec::new(),
        copies: copies(&places.root),
        free: room::free(&places.root).ok(),
        done: false,
    };
    for tree in &trees {
        if !usage.parts.iter().any(|part| part.kind == tree.kind) {
            usage.parts.push(Part {
                kind: tree.kind,
                bytes: 0,
                counting: true,
                unread: false,
            });
        }
    }
    if !tell(&usage) {
        return None;
    }
    let mut walk = Walk::default();
    let mut told = Instant::now();
    let mut since = Instant::now();
    for (at, tree) in trees.iter().enumerate() {
        let part = usage
            .parts
            .iter()
            .position(|part| part.kind == tree.kind)
            .unwrap_or_default();
        let before = usage.parts[part].bytes;
        let show = |usage: &mut Usage, so_far: Tally| {
            let part = &mut usage.parts[part];
            part.bytes = before.saturating_add(so_far.bytes);
            part.unread |= so_far.unread > 0;
        };
        let all = walk
            .tree(&tree.path, &mut |so_far| {
                let worked = since.elapsed();
                if worked >= WORK {
                    std::thread::sleep(rest_after(worked));
                    since = Instant::now();
                }
                show(&mut usage, so_far);
                if told.elapsed() < TELL_EVERY {
                    return true;
                }
                told = Instant::now();
                tell(&usage)
            })
            .ok()?;
        show(&mut usage, all);
        if tree.kind == Kind::Worktrees && all.files > 0 {
            usage.worktrees.push(Folder {
                path: tree.path.display().to_string(),
                bytes: all.bytes,
            });
        }
        // Each kind's folders follow each other, so the last one ends it.
        usage.parts[part].counting = trees.get(at + 1).is_some_and(|next| next.kind == tree.kind);
    }
    usage.done = true;
    tell(&usage).then_some(usage)
}

/// The copies in every profile Ghost opens.
fn copies(root: &Path) -> Copies {
    let mut all = Copies::default();
    for profile in profiles(root) {
        all += store::copies(&profile.db_path(), &profile.backups_dir());
    }
    all
}

/// Removes the old copies of the database in every profile Ghost opens, and says what went. The
/// newest good one of each stays (`store/copies.rs`). The first profile whose copies are in the
/// hands of somebody else just now is an error, after the others.
pub fn remove_old_copies(root: &Path) -> crate::Result<Copies> {
    let mut gone = Copies::default();
    let mut failed = None;
    for profile in profiles(root) {
        match store::remove_old_copies(&profile.db_path(), &profile.backups_dir()) {
            Ok(removed) => gone += removed,
            Err(error) => failed = failed.or(Some(error)),
        }
    }
    match failed {
        Some(error) if gone == Copies::default() => Err(error),
        _ => Ok(gone),
    }
}

/// Every profile's folder that is Ghost's to look into. What a removed Ghost account left is not.
fn profiles(root: &Path) -> Vec<profile::Profile> {
    let profiles = profile::Profiles::new(crate::paths::DataRoot::at(root));
    let ids: Vec<String> = profiles
        .list()
        .unwrap_or_default()
        .into_iter()
        .map(|meta| meta.id)
        .collect();
    ids.iter().filter_map(|id| profiles.get(id).ok()).collect()
}

/// What an entry of the data folder is for.
fn in_the_data_folder(name: &str) -> Kind {
    match name {
        "adapters" | "runtime" => Kind::Agents,
        "models" => Kind::Models,
        "EBWebView" => Kind::Browser,
        "logs" => Kind::Logs,
        "devices" => Kind::Devices,
        "game" => Kind::Games,
        _ => Kind::Other,
    }
}

/// What an entry of a profile's folder is for.
fn in_a_profile(name: &str) -> Kind {
    match name {
        "backups" => Kind::Copies,
        "worktrees" => Kind::Worktrees,
        "attachments" => Kind::Files,
        "checkpoints" => Kind::Checkpoints,
        "logs" => Kind::Logs,
        // With what SQLite, a repair and shrinking keep beside it.
        name if name.starts_with(profile::DB_FILE) => Kind::Chats,
        _ => Kind::Other,
    }
}

/// The order they are counted in: what takes a moment first, so the page soon has most of its
/// sizes, and what can take minutes last.
const ORDER: [Kind; 12] = [
    Kind::Chats,
    Kind::Copies,
    Kind::Logs,
    Kind::Models,
    Kind::Files,
    Kind::Other,
    Kind::Games,
    Kind::Browser,
    Kind::Agents,
    Kind::Devices,
    Kind::Checkpoints,
    Kind::Worktrees,
];

/// Everything there is to count, each kind's folders one after another.
fn trees(places: &Places) -> Vec<Tree> {
    let mut trees = Vec::new();
    // Ghost uses its own folders through a link where somebody put one on another disk. Anything
    // else is counted only where it is: a link out of them leads to somebody else's files.
    let mut add = |kind: Kind, path: PathBuf| {
        let own = !matches!(kind, Kind::Other | Kind::Worktrees);
        if own || std::fs::symlink_metadata(&path).is_ok_and(|meta| !is_link(&meta)) {
            trees.push(Tree { kind, path });
        }
    };
    for (name, path) in entries(&places.root) {
        if name == "profiles" {
            for (_, profile) in entries(&path) {
                if !profile.is_dir() || profile::left_by_an_account(&profile) {
                    add(Kind::Other, profile);
                    continue;
                }
                for (name, path) in entries(&profile) {
                    match in_a_profile(&name) {
                        Kind::Worktrees => {
                            for (name, path) in entries(&path) {
                                if name == "retired" {
                                    entries(&path)
                                        .into_iter()
                                        .for_each(|(_, path)| add(Kind::Worktrees, path));
                                } else {
                                    add(Kind::Worktrees, path);
                                }
                            }
                        }
                        kind => add(kind, path),
                    }
                }
            }
        } else {
            add(in_the_data_folder(&name), path);
        }
    }
    for (kind, path) in &places.elsewhere {
        if path.exists() {
            add(*kind, path.clone());
        }
    }
    trees.sort_by_key(|tree| ORDER.iter().position(|kind| *kind == tree.kind));
    trees
}

fn is_link(meta: &std::fs::Metadata) -> bool {
    crate::uninstall::is_link(meta)
}

/// The names in a folder, in the same order every time.
fn entries(folder: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut found: Vec<(String, PathBuf)> = entries
        .flatten()
        .map(|entry| {
            (
                entry.file_name().to_string_lossy().into_owned(),
                entry.path(),
            )
        })
        .collect();
    found.sort();
    found
}

#[cfg(test)]
mod tests;
