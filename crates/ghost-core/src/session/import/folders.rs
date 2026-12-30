//! Which folder, and so which project, each chat that was found belongs to.
//!
//! A repository's worktrees belong to the repository. Git keeps a note at both ends that names the
//! other, and those notes are read as files: Git itself is never run. A worktree that is gone is
//! still known by the note in its repository, or by the place agents make theirs in.
use std::cmp::Reverse;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use ghost_process::{EnvKey, ResolvedEnv};
use ghost_protocol::chat_import::{ChatImportFolder, ChatImportPlace};
use ghost_protocol::session::FolderState;

use super::list::Found;
use crate::chatstore::import::{Place, folder_name};
use crate::chatstore::stored_path_text;
use crate::paths::{
    APP_IDENTIFIER, DEVELOPMENT_FOLDER, LEGACY_DEVELOPMENT_FOLDERS, LEGACY_IDENTIFIERS,
};

/// How far up from a folder its repository is looked for.
const DEPTH: usize = 32;
/// The longest of Git's notes that is read: one path.
const NOTE_BYTES: u64 = 16 * 1024;
/// Worktrees looked up in one repository.
const WORKTREES_LIMIT: usize = 4096;

/// What the disk and Ghost's projects say of the folders, read once for all chats.
#[derive(Debug, Clone, Default)]
pub(super) struct Ground {
    /// The folders that were asked for ([`named`]). One that did not answer in time is not here, and
    /// counts as there: a drive that sleeps is not a drive that is gone.
    pub states: HashMap<PathBuf, FolderState>,
    /// The folders projects have, each with its project's name, the oldest first.
    pub projects: Vec<(String, String)>,
    /// Where this profile keeps the worktrees Ghost makes.
    pub worktrees: Option<PathBuf>,
    /// Folders the system empties by itself.
    pub temporary: Vec<PathBuf>,
}

/// One row of what was found: a folder with every chat that belongs to it.
#[derive(Debug)]
pub(super) struct Folder {
    pub row: ChatImportFolder,
    /// The newest first.
    pub chats: Vec<Chat>,
}

#[derive(Debug, Clone)]
pub(super) struct Chat {
    pub found: Found,
    pub place: Place,
    /// The worktree it ran in, by name.
    pub worktree: Option<String>,
}

/// Where the chats of one folder go.
#[derive(Debug, Clone)]
struct Stand {
    to: Place,
    worktree: Option<String>,
    place: ChatImportPlace,
}

/// A folder as Ghost keeps it: its plain spelling, with nothing after its last part. Agents write
/// some of theirs with slashes or a small drive letter. `None` for no folder at all.
pub(super) fn tidy(cwd: &str) -> Option<PathBuf> {
    let text = stored_path_text(cwd.trim());
    if text.is_empty() {
        return None;
    }
    if !cfg!(windows) {
        let short = text.trim_end_matches('/');
        return Some(PathBuf::from(if short.is_empty() { "/" } else { short }));
    }
    let mut text = text.replace('/', "\\");
    let drive = text.as_bytes().get(1) == Some(&b':') && text.as_bytes()[0].is_ascii_alphabetic();
    let short = text.trim_end_matches('\\').len();
    text.truncate(short);
    if drive {
        text[..1].make_ascii_uppercase();
        if text.len() == 2 {
            text.push('\\');
        }
    }
    (!text.is_empty()).then(|| PathBuf::from(text))
}

/// Two spellings of one folder give one key: on Windows the case of its letters says nothing.
fn key(folder: &Path) -> String {
    let text = folder.to_string_lossy();
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text.into_owned()
    }
}

fn within(folder: &Path, root: &Path) -> bool {
    Path::new(&key(folder)).starts_with(key(root))
}

/// The folders these chats ran in, each once: whether they are there has to be asked.
pub(super) fn named(found: &[Found]) -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = found.iter().filter_map(|one| tidy(&one.cwd)).collect();
    folders.sort();
    folders.dedup();
    folders
}

/// The folders the system empties by itself.
pub(super) fn temporary(env: &ResolvedEnv) -> Vec<PathBuf> {
    let named = ["TEMP", "TMP", "TMPDIR"]
        .into_iter()
        .filter_map(|name| env.vars.get(&EnvKey::from(name)))
        .filter_map(|path| tidy(path.to_str()?));
    let known: &[&str] = if cfg!(windows) {
        &[]
    } else {
        &[
            "/tmp",
            "/var/tmp",
            "/var/folders",
            "/private/tmp",
            "/private/var/tmp",
            "/private/var/folders",
        ]
    };
    named
        .chain(std::env::temp_dir().to_str().and_then(tidy))
        .chain(known.iter().map(PathBuf::from))
        // `TMP=/` would make every folder a temporary one.
        .filter(|path| path.parent().is_some())
        .collect()
}

/// Puts the chats into their folders: the ones that are there first, then the temporary ones, then
/// the gone, each with the newest chat first. The second answer is how many ran in worktrees Ghost
/// made: those are its own, and left out.
pub(super) fn sort(found: Vec<Found>, ground: &Ground) -> (Vec<Folder>, u32) {
    let mut projects = HashMap::<String, (PathBuf, &str)>::new();
    for (path, name) in &ground.projects {
        if let Some(folder) = tidy(path) {
            projects.entry(key(&folder)).or_insert((folder, name));
        }
    }
    let mut own = 0;
    let mut chats = Vec::with_capacity(found.len());
    for one in found {
        match tidy(&one.cwd) {
            Some(cwd) if !ground.ghosts(&cwd) => chats.push((cwd, one)),
            Some(_) => own += 1,
            None => {}
        }
    }
    let mut stands = HashMap::<String, Option<Stand>>::new();
    for (cwd, _) in &chats {
        stands
            .entry(key(cwd))
            .or_insert_with(|| ground.stand(cwd, projects.contains_key(&key(cwd))));
    }
    // What is left are folders that are gone. Some were worktrees of repositories that are not.
    if stands.values().any(Option::is_none) {
        let roots = stands
            .values()
            .flatten()
            .map(|stand| stand.to.project.clone())
            .chain(projects.values().map(|(folder, _)| folder.clone()));
        let noted = noted_worktrees(roots);
        for (cwd, _) in &chats {
            if let Some(stand @ None) = stands.get_mut(&key(cwd)) {
                *stand = Some(ground.gone(cwd, &noted));
            }
        }
    }

    let mut folders = HashMap::<String, Folder>::new();
    for (cwd, found) in chats {
        let Some(stand) = stands.get(&key(&cwd)).and_then(Option::as_ref) else {
            continue;
        };
        let row_key = key(&stand.to.project);
        let project = projects.get(&row_key);
        folders
            .entry(row_key)
            .or_insert_with(|| {
                let path = project.map_or(&stand.to.project, |(folder, _)| folder);
                Folder {
                    row: ChatImportFolder {
                        key: path.to_string_lossy().into_owned(),
                        name: folder_name(path),
                        path: path.to_string_lossy().into_owned(),
                        place: stand.place,
                        chats: 0,
                        first_at: 0,
                        last_at: 0,
                        agents: Vec::new(),
                        project: project.map(|(_, name)| (*name).to_owned()),
                    },
                    chats: Vec::new(),
                }
            })
            .chats
            .push(Chat {
                found,
                place: stand.to.clone(),
                worktree: stand.worktree.clone(),
            });
    }
    let mut folders: Vec<Folder> = folders.into_values().collect();
    for folder in &mut folders {
        folder.tell();
    }
    folders.sort_by(|a, b| {
        let order = |folder: &Folder| {
            let place = match folder.row.place {
                ChatImportPlace::Here => 0,
                ChatImportPlace::Temporary => 1,
                ChatImportPlace::Gone => 2,
            };
            (place, Reverse(folder.row.last_at))
        };
        order(a)
            .cmp(&order(b))
            .then_with(|| a.row.key.cmp(&b.row.key))
    });
    (folders, own)
}

impl Folder {
    /// Puts the chats in order, and says of the folder what they say.
    fn tell(&mut self) {
        self.chats.sort_by(|a, b| {
            (Reverse(a.found.last_at), &a.found.session)
                .cmp(&(Reverse(b.found.last_at), &b.found.session))
        });
        let mut agents: Vec<(&str, u32)> = Vec::new();
        for chat in &self.chats {
            match agents.iter_mut().find(|(id, _)| *id == chat.found.agent) {
                Some((_, count)) => *count += 1,
                None => agents.push((chat.found.agent, 1)),
            }
        }
        // The busiest first; of two alike, the one used last.
        agents.sort_by_key(|(_, count)| Reverse(*count));
        let times = |at: fn(&Found) -> i64| self.chats.iter().map(move |chat| at(&chat.found));
        self.row.first_at = times(|found| found.first_at).min().unwrap_or(0);
        self.row.last_at = times(|found| found.last_at).max().unwrap_or(0);
        self.row.agents = agents.into_iter().map(|(id, _)| id.to_owned()).collect();
        self.row.chats = u32::try_from(self.chats.len()).unwrap_or(u32::MAX);
    }
}

impl Ground {
    /// Whether a folder is Ghost's own: a worktree it made, in this profile or another, under any
    /// name the app has had.
    fn ghosts(&self, folder: &Path) -> bool {
        if self
            .worktrees
            .as_ref()
            .is_some_and(|root| within(folder, root))
        {
            return true;
        }
        let names: Vec<&str> = folder
            .components()
            .filter_map(|part| part.as_os_str().to_str())
            .collect();
        names.windows(2).any(|pair| {
            pair[1] == "profiles"
                && [APP_IDENTIFIER, DEVELOPMENT_FOLDER]
                    .iter()
                    .chain(&LEGACY_IDENTIFIERS)
                    .chain(&LEGACY_DEVELOPMENT_FOLDERS)
                    .any(|identifier| pair[0].eq_ignore_ascii_case(identifier))
        })
    }

    fn place(&self, folder: &Path) -> ChatImportPlace {
        if self.temporary.iter().any(|root| within(folder, root)) {
            ChatImportPlace::Temporary
        } else {
            ChatImportPlace::Here
        }
    }

    /// Where the chats of a folder go that is there; `None` when it is not.
    fn stand(&self, folder: &Path, is_a_project: bool) -> Option<Stand> {
        let state = self.states.get(folder);
        if state == Some(&FolderState::Missing) {
            return None;
        }
        let worktree = (state == Some(&FolderState::Ok) && !is_a_project)
            .then(|| worktree_of(folder))
            .flatten()
            .filter(|(_, repository)| repository.is_dir());
        Some(match worktree {
            Some((root, repository)) => Stand {
                place: self.place(&repository),
                worktree: Some(folder_name(&root)),
                to: Place {
                    folder: folder.to_owned(),
                    project: repository,
                },
            },
            None => Stand {
                place: self.place(folder),
                worktree: None,
                to: alone(folder),
            },
        })
    }

    /// Where the chats of a folder go that is gone: a worktree's to its repository, any other's to
    /// the folder as it was, which can be shown its new place.
    fn gone(&self, folder: &Path, noted: &HashMap<String, PathBuf>) -> Stand {
        let by_note = folder.ancestors().take(DEPTH).find_map(|dir| {
            let repository = noted.get(&key(dir))?;
            Some((folder_name(dir), repository.clone()))
        });
        match by_note.or_else(|| by_place(folder)) {
            Some((name, repository)) => Stand {
                place: self.place(&repository),
                worktree: Some(name),
                to: alone(&repository),
            },
            None => Stand {
                place: ChatImportPlace::Gone,
                worktree: None,
                to: alone(folder),
            },
        }
    }
}

fn alone(folder: &Path) -> Place {
    Place {
        folder: folder.to_owned(),
        project: folder.to_owned(),
    }
}

/// The worktree a folder is in, and its repository. A worktree holds a file named `.git` that names
/// the repository's record of it.
fn worktree_of(folder: &Path) -> Option<(PathBuf, PathBuf)> {
    let (root, meta) = folder.ancestors().take(DEPTH).find_map(|dir| {
        let meta = std::fs::metadata(dir.join(".git")).ok()?;
        Some((dir, meta))
    })?;
    if !meta.is_file() {
        return None;
    }
    let note = note(&root.join(".git"))?;
    let record = resolve(root, note.strip_prefix("gitdir:")?.trim())?;
    // `<repository>/.git/worktrees/<name>`. A submodule's record stands under `modules`, and a bare
    // repository has no folder of its own.
    let worktrees = record.parent()?;
    let git = worktrees.parent()?;
    (worktrees.file_name()? == "worktrees" && git.file_name()? == ".git")
        .then(|| Some((root.to_owned(), git.parent()?.to_owned())))
        .flatten()
}

/// The worktrees these repositories have a record of, gone or not, by folder.
fn noted_worktrees(repositories: impl Iterator<Item = PathBuf>) -> HashMap<String, PathBuf> {
    let mut worktrees = HashMap::new();
    for repository in repositories {
        let Ok(records) = std::fs::read_dir(repository.join(".git").join("worktrees")) else {
            continue;
        };
        for record in records.flatten().take(WORKTREES_LIMIT) {
            let record = record.path();
            // `gitdir` names the `.git` file in the worktree.
            let folder = note(&record.join("gitdir"))
                .and_then(|note| resolve(&record, &note))
                .and_then(|file| file.parent().map(key));
            if let Some(folder) = folder {
                worktrees.insert(folder, repository.clone());
            }
        }
    }
    worktrees
}

/// A worktree by where it stood: agents make theirs in `.claude/worktrees` or `.worktrees` of the
/// repository.
fn by_place(folder: &Path) -> Option<(String, PathBuf)> {
    folder.ancestors().take(DEPTH).find_map(|dir| {
        let worktrees = dir.parent()?;
        let repository = match worktrees.file_name()?.to_str()? {
            ".worktrees" => worktrees.parent()?,
            "worktrees" => {
                let claude = worktrees.parent()?;
                (claude.file_name()? == ".claude").then(|| claude.parent())??
            }
            _ => return None,
        };
        repository
            .is_dir()
            .then(|| (folder_name(dir), repository.to_owned()))
    })
}

fn note(path: &Path) -> Option<String> {
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(NOTE_BYTES)
        .read_to_string(&mut text)
        .ok()?;
    Some(text.trim().to_owned())
}

/// A path in one of Git's notes: absolute, or from the folder the note is about.
fn resolve(from: &Path, note: &str) -> Option<PathBuf> {
    let path = tidy(note)?;
    if path.is_absolute() {
        return Some(path);
    }
    let mut whole = PathBuf::new();
    for part in from.join(path).components() {
        match part {
            Component::ParentDir => {
                whole.pop();
            }
            Component::CurDir => {}
            part => whole.push(part),
        }
    }
    Some(whole)
}

#[cfg(test)]
mod tests;
