//! Fetches an extension from GitHub with the person's own Git: the files of one folder of one
//! commit, into memory, and nothing else.
//!
//! Git writes no working copy and runs nothing: the repository is bare and in a folder of its own
//! that goes away again, hooks and prompts are off, only `https` and `ssh` are allowed, and the
//! files are read out of the commit by Ghost, which checks every path itself. First only the
//! folders are fetched, then exactly the files that are wanted, so one small extension in a large
//! repository stays a small download.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use ghost_protocol::extensions::{ExtensionSource, ExtensionSourceKind};
use serde::{Deserialize, Serialize};

use super::manifest;
use super::package::{Content, MAX_ALL, MAX_FILES, Package, quoted};
use crate::gitworkspaces::git::{Extra, Git, args};

/// The most a fetch may put on the disk before it is stopped.
const MAX_FETCHED: u64 = 96 * 1024 * 1024;

/// How long Git may take for the whole of it, and for a question to the server.
const FETCH: Duration = Duration::from_secs(120);
const ASK: Duration = Duration::from_secs(30);

/// Branch names have slashes of their own. This many parts of an address are tried as one.
const BRANCH_PARTS: usize = 6;

/// Where an extension came from, as the profile keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Origin {
    Folder {
        path: String,
    },
    Github {
        /// `owner/repository`.
        repository: String,
        /// The folder inside it, empty for the whole of it.
        folder: String,
        /// The branch, tag or commit its address named.
        reference: Option<String>,
        /// Over SSH, because the person's address was one.
        ssh: bool,
        commit: String,
        /// Git's name for exactly the files of the folder at that commit.
        tree: String,
    },
}

/// Where Git puts the files of a folder it fetched for a moment, in `scratch`.
pub(crate) const SCRATCH: &str = ".fetch-";

impl Origin {
    pub(crate) fn shown(&self) -> ExtensionSource {
        match self {
            Origin::Folder { path } => ExtensionSource {
                kind: ExtensionSourceKind::Folder,
                address: path.clone(),
                reference: None,
                commit: None,
                page: None,
            },
            Origin::Github {
                repository,
                folder,
                reference,
                commit,
                ..
            } => {
                let inside = match folder.is_empty() {
                    true => String::new(),
                    false => format!("/{folder}"),
                };
                ExtensionSource {
                    kind: ExtensionSourceKind::Github,
                    address: format!("{repository}{inside}"),
                    reference: reference.clone(),
                    commit: Some(commit.clone()),
                    page: Some(format!(
                        "https://github.com/{repository}/tree/{commit}{}",
                        encoded(&inside)
                    )),
                }
            }
        }
    }
}

/// An address on GitHub as the person gave it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Address {
    pub(crate) repository: String,
    pub(crate) ssh: bool,
    /// What the address says after `tree`: a branch, tag or commit, and a folder. Only the
    /// repository can tell where one ends and the other begins.
    pub(crate) after: Vec<String>,
}

impl Address {
    /// Reads `owner/repository`, a page of GitHub's, or an SSH address of GitHub's.
    pub(crate) fn read(text: &str) -> Result<Address, String> {
        let example = "such as https://github.com/owner/repository.";
        let text = text.trim();
        if text.is_empty() {
            return Err(format!("Paste the address of the repository, {example}"));
        }
        if text.len() > 1024 || text.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(format!(
                "This is not the address of a repository, {example}"
            ));
        }
        let lower = text.to_ascii_lowercase();
        for refused in ["http://", "git://", "file:", "ext::"] {
            if lower.starts_with(refused) {
                return Err(format!(
                    "Use the https:// address of the repository, {example}"
                ));
            }
        }
        let (path, ssh) = if let Some(path) =
            strip(text, "git@github.com:").or_else(|| strip(text, "ssh://git@github.com/"))
        {
            (path, true)
        } else {
            let bare = strip(text, "https://").unwrap_or(text);
            let path = strip(bare, "github.com/").or_else(|| strip(bare, "www.github.com/"));
            match path {
                Some(path) => (path, false),
                // `owner/repository` alone.
                None if !text.contains("://") && !text.contains([':', '@', '\\']) => (text, false),
                None => {
                    return Err(
                        "Extensions are added from GitHub, or from a folder on this computer."
                            .into(),
                    );
                }
            }
        };
        let path = path.split(['?', '#']).next().unwrap_or_default();
        let mut parts = path.trim_end_matches('/').split('/');
        let (owner, name) = (
            parts.next().unwrap_or_default(),
            parts.next().unwrap_or_default(),
        );
        let name = name.strip_suffix(".git").unwrap_or(name);
        let owner_like = !owner.is_empty()
            && owner.len() <= 39
            && !owner.starts_with('-')
            && !owner.ends_with('-')
            && owner
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
        let name_like = !name.is_empty()
            && name.len() <= 100
            && !matches!(name, "." | "..")
            && !name.starts_with('-')
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte));
        if !owner_like || !name_like {
            return Err(format!(
                "This is not the address of a repository, {example}"
            ));
        }
        let mut after = Vec::new();
        match parts.next() {
            None => {}
            Some(kind @ ("tree" | "blob")) => {
                for part in parts {
                    let part = decoded(part)
                        .filter(|part| {
                            !part.is_empty()
                                && !matches!(part.as_str(), "." | "..")
                                && !part.starts_with('-')
                                && !part.contains(['/', '\\', ':', '~', '^', '*', '?', '['])
                                && !part.chars().any(|c| c.is_control() || manifest::hidden(c))
                        })
                        .ok_or("The address names a folder that Ghost cannot read.")?;
                    after.push(part);
                }
                if kind == "blob" {
                    // The page of the file itself: its folder is meant.
                    if after.pop().as_deref() != Some(manifest::FILE) {
                        return Err(format!(
                            "This is the page of one file. Paste the address of the folder that holds {}.",
                            manifest::FILE
                        ));
                    }
                }
                if after.is_empty() {
                    return Err(format!(
                        "This is not the address of a repository, {example}"
                    ));
                }
            }
            Some(_) => {
                return Err(format!(
                    "This is a page inside the repository. Use https://github.com/{owner}/{name}, or the address of a folder in it."
                ));
            }
        }
        Ok(Address {
            repository: format!("{owner}/{name}"),
            ssh,
            after,
        })
    }

    fn url(&self) -> String {
        url(&self.repository, self.ssh)
    }
}

fn url(repository: &str, ssh: bool) -> String {
    match ssh {
        true => format!("ssh://git@github.com/{repository}.git"),
        false => format!("https://github.com/{repository}.git"),
    }
}

/// `text` after `start`, whatever case the start is written in.
fn strip<'a>(text: &'a str, start: &str) -> Option<&'a str> {
    text.get(..start.len())
        .filter(|head| head.eq_ignore_ascii_case(start))
        .and_then(|_| text.get(start.len()..))
}

/// What to fetch: everything Git is asked for, so that a test can name a repository of its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Wanted {
    pub(crate) url: String,
    pub(crate) place: Place,
    /// Which transports Git may use, as `GIT_ALLOW_PROTOCOL` takes them.
    pub(crate) protocols: &'static str,
}

/// Which files of the repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Place {
    /// What an address says after `tree`, not yet told apart.
    Named(Vec<String>),
    /// A branch, tag or commit that is known, and the folder in it.
    Known {
        reference: Option<String>,
        folder: String,
    },
}

impl Wanted {
    pub(crate) fn at(address: &Address) -> Wanted {
        Wanted {
            url: address.url(),
            place: match address.after.is_empty() {
                true => Place::Known {
                    reference: None,
                    folder: String::new(),
                },
                false => Place::Named(address.after.clone()),
            },
            protocols: "https:ssh",
        }
    }

    /// The same place again, for an update.
    pub(crate) fn again(
        repository: &str,
        ssh: bool,
        reference: Option<&str>,
        folder: &str,
    ) -> Wanted {
        Wanted {
            url: url(repository, ssh),
            place: Place::Known {
                reference: reference.map(str::to_owned),
                folder: folder.to_owned(),
            },
            protocols: "https:ssh",
        }
    }
}

/// The files of one folder at one commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Fetched {
    pub(crate) package: Package,
    pub(crate) reference: Option<String>,
    pub(crate) folder: String,
    pub(crate) commit: String,
    pub(crate) tree: String,
}

/// What is installed: enough to know whether a repository has anything else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Installed<'a> {
    pub(crate) commit: &'a str,
    pub(crate) tree: &'a str,
}

/// Fetches the files `wanted` names.
pub(crate) async fn fetch(git: &Git, scratch: &Path, wanted: &Wanted) -> Result<Fetched, String> {
    within_limits(git, scratch, wanted, None)
        .await?
        .ok_or_else(unread)
}

/// Fetches them when they are not the ones that are installed, and asks for as little as it takes
/// to find that out.
pub(crate) async fn newer(
    git: &Git,
    scratch: &Path,
    wanted: &Wanted,
    installed: Installed<'_>,
) -> Result<Option<Fetched>, String> {
    within_limits(git, scratch, wanted, Some(installed)).await
}

async fn within_limits(
    git: &Git,
    scratch: &Path,
    wanted: &Wanted,
    installed: Option<Installed<'_>>,
) -> Result<Option<Fetched>, String> {
    let repository = tempfile::Builder::new()
        .prefix(SCRATCH)
        .tempdir_in(scratch)
        .map_err(|_| "Ghost could not write to its own folder. Is the disk full?".to_owned())?;
    let steps = Steps {
        git,
        dir: repository.path(),
        protocols: wanted.protocols,
    };
    let work = steps.all(wanted, installed);
    let watch = too_much(repository.path());
    let limit = tokio::time::sleep(FETCH);
    tokio::select! {
        done = work => done,
        () = watch => Err(format!(
            "This repository is larger than {} MB, which is more than Ghost fetches for an extension.",
            MAX_FETCHED / 1024 / 1024
        )),
        () = limit => Err("GitHub did not answer in time. Check the connection and try again.".into()),
    }
}

/// A branch, tag or commit of the repository.
struct Named {
    /// Its whole name, as a fetch takes it.
    full: String,
    /// How many parts of the address are its name.
    parts: usize,
    /// What it stands for, as the server says.
    object: Option<String>,
}

struct Steps<'a> {
    git: &'a Git,
    dir: &'a Path,
    protocols: &'static str,
}

impl Steps<'_> {
    async fn all(
        &self,
        wanted: &Wanted,
        installed: Option<Installed<'_>>,
    ) -> Result<Option<Fetched>, String> {
        self.run(args(&["init", "--bare", "--quiet", "--template="]), 4096)
            .await?;
        self.run(args(&["config", "remote.origin.url", &wanted.url]), 4096)
            .await?;
        // Files are left with the server until they are asked for.
        self.run(args(&["config", "remote.origin.promisor", "true"]), 4096)
            .await?;
        self.run(
            args(&["config", "remote.origin.partialclonefilter", "blob:none"]),
            4096,
        )
        .await?;
        let (full, reference, folder) = match &wanted.place {
            Place::Known { reference, folder } => {
                let named = match reference {
                    Some(reference) => self.resolve(std::slice::from_ref(reference)).await?,
                    None => Named {
                        full: "HEAD".into(),
                        parts: 0,
                        // One question more, asked only where its answer can save the rest.
                        object: match installed {
                            Some(_) => self.asked(&["HEAD".into()]).await?.pop().map(|(_, at)| at),
                            None => None,
                        },
                    },
                };
                if installed.is_some_and(|now| named.object.as_deref() == Some(now.commit)) {
                    return Ok(None);
                }
                (named.full, reference.clone(), folder.clone())
            }
            Place::Named(parts) => {
                let Named {
                    full, parts: count, ..
                } = self.resolve(parts).await?;
                (
                    full,
                    Some(parts[..count].join("/")),
                    parts[count..].join("/"),
                )
            }
        };
        self.run(
            args(&[
                "fetch",
                "--quiet",
                "--depth=1",
                "--no-tags",
                "--recurse-submodules=no",
                "--filter=blob:none",
                "origin",
                &full,
            ]),
            4096,
        )
        .await?;
        let commit = self.name("FETCH_HEAD^{commit}").await?.ok_or_else(|| {
            "Git could not find a commit there. Check the address and that your account can see it."
                .to_owned()
        })?;
        let there = match folder.is_empty() {
            true => Some(commit.clone()),
            false => self.name(&format!("{commit}:{folder}")).await?,
        };
        let tree = match there {
            Some(there) => self.name(&format!("{there}^{{tree}}")).await?,
            None => None,
        };
        let Some(tree) = tree else {
            return Err(format!(
                "There is no folder {} in this repository.",
                quoted(&folder)
            ));
        };
        // Another commit, but none that touched this folder.
        if installed.is_some_and(|now| now.commit == commit || now.tree == tree) {
            return Ok(None);
        }
        let listed = self
            .run(
                args(&["ls-tree", "-r", "-z", "--full-tree", &tree]),
                4 * 1024 * 1024,
            )
            .await?;
        let files = files(&listed)?;
        if !files.iter().any(|file| file.path == manifest::FILE) {
            return Err(nowhere(&files));
        }
        if files.len() > MAX_FILES {
            return Err(format!(
                "This folder holds more than {MAX_FILES} files. An extension holds only what it needs to run."
            ));
        }
        if let Some(link) = files.iter().find(|file| file.kind == Kind::Link) {
            return Err(format!(
                "{} is a link. An extension holds real files, so that what you look at is what runs.",
                quoted(&link.path)
            ));
        }
        let package = self.contents(&files).await?;
        Ok(Some(Fetched {
            package,
            reference,
            folder,
            commit,
            tree,
        }))
    }

    /// The branch, tag or commit that the first of `parts` name together.
    async fn resolve(&self, parts: &[String]) -> Result<Named, String> {
        let first = &parts[0];
        if whole_commit(first) {
            return Ok(Named {
                full: first.clone(),
                parts: 1,
                object: Some(first.clone()),
            });
        }
        let names: Vec<(String, usize)> = (1..=parts.len().min(BRANCH_PARTS))
            .rev()
            .flat_map(|count| {
                let name = parts[..count].join("/");
                [
                    (format!("refs/heads/{name}"), count),
                    (format!("refs/tags/{name}"), count),
                ]
            })
            .collect();
        let asked: Vec<String> = names.iter().map(|(name, _)| name.clone()).collect();
        let mut known: std::collections::HashMap<String, String> =
            self.asked(&asked).await?.into_iter().collect();
        names
            .into_iter()
            .find_map(|(full, parts)| {
                let object = known.remove(&full)?;
                Some(Named {
                    full,
                    parts,
                    object: Some(object),
                })
            })
            .ok_or_else(|| {
                format!(
                    "This repository has no branch or tag called {}.",
                    quoted(&parts.join("/"))
                )
            })
    }

    /// Which of these names the server knows, and what each stands for there.
    async fn asked(&self, names: &[String]) -> Result<Vec<(String, String)>, String> {
        let mut ask = args(&["ls-remote", "--quiet", "origin"]);
        ask.extend(names.iter().map(OsString::from));
        let answer = self.run_within(ask, 256 * 1024, None, ASK).await?;
        Ok(String::from_utf8_lossy(&answer)
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .map(|(object, name)| (name.trim_end().to_owned(), object.trim().to_owned()))
            .filter(|(name, _)| names.contains(name))
            .collect())
    }

    /// What `expression` names, or `None` when there is no such thing.
    async fn name(&self, expression: &str) -> Result<Option<String>, String> {
        let output = self
            .git
            .output_with(
                self.dir,
                args(&[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    "--end-of-options",
                    expression,
                ]),
                4096,
                self.extra(None, ASK),
            )
            .await
            .map_err(|error| error.to_string())?;
        let name = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        Ok(whole_commit(&name).then_some(name))
    }

    /// Reads the files out of what was fetched, after asking the server for all of them at once.
    async fn contents(&self, files: &[Listed]) -> Result<Package, String> {
        let names = files
            .iter()
            .map(|file| format!("{}\n", file.object))
            .collect::<String>()
            .into_bytes();
        // What Git itself does for one missing file after another, done once for all. A server that
        // sent everything already refuses the question, and an old Git does not know it: then the
        // next step fetches what is missing, one by one.
        let _ = self
            .run_within(
                args(&[
                    "-c",
                    "fetch.negotiationAlgorithm=noop",
                    "fetch",
                    "origin",
                    "--quiet",
                    "--no-tags",
                    "--no-write-fetch-head",
                    "--recurse-submodules=no",
                    "--filter=blob:none",
                    "--stdin",
                ]),
                4096,
                Some(names.clone()),
                FETCH,
            )
            .await;
        let bytes = self
            .run_within(
                args(&["cat-file", "--batch"]),
                MAX_ALL + MAX_FILES * 128,
                Some(names),
                FETCH,
            )
            .await?;
        let mut rest = bytes.as_slice();
        let mut package = Package::default();
        for file in files {
            let (content, after) = object(rest, &file.object).ok_or_else(unread)?;
            rest = after;
            package.add(
                &file.path,
                Content {
                    bytes: content.to_vec(),
                    executable: file.kind == Kind::Program,
                },
            )?;
        }
        Ok(package)
    }

    async fn run(&self, arguments: Vec<OsString>, maximum: usize) -> Result<Vec<u8>, String> {
        self.run_within(arguments, maximum, None, FETCH).await
    }

    async fn run_within(
        &self,
        arguments: Vec<OsString>,
        maximum: usize,
        input: Option<Vec<u8>>,
        timeout: Duration,
    ) -> Result<Vec<u8>, String> {
        let output = self
            .git
            .output_with(self.dir, arguments, maximum, self.extra(input, timeout))
            .await
            .map_err(|_| too_large())?;
        if output.exit.as_ref().and_then(|exit| exit.code) == Some(0) {
            return Ok(output.stdout);
        }
        Err(crate::cloning::why_git_failed(&output.stderr_tail))
    }

    fn extra(&self, input: Option<Vec<u8>>, timeout: Duration) -> Extra {
        Extra {
            set: vec![
                ("GIT_ALLOW_PROTOCOL".into(), self.protocols.into()),
                // Never a repository above this folder.
                (
                    "GIT_CEILING_DIRECTORIES".into(),
                    self.dir.parent().unwrap_or(self.dir).into(),
                ),
            ],
            input,
            timeout: Some(timeout),
            allow_cut: false,
        }
    }
}

fn unread() -> String {
    "Git's answer could not be read. Try again.".into()
}

fn too_large() -> String {
    format!(
        "Its files are more than {} MB together, or GitHub did not answer in time.",
        MAX_ALL / 1024 / 1024
    )
}

/// Whether `reference` is a commit itself, which never becomes another one.
pub(crate) fn whole_commit(reference: &str) -> bool {
    matches!(reference.len(), 40 | 64) && reference.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Returns once the folder holds more than a fetch may.
async fn too_much(dir: &Path) {
    loop {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let dir = dir.to_owned();
        let size = tokio::task::spawn_blocking(move || size(&dir)).await;
        if size.is_ok_and(|size| size > MAX_FETCHED) {
            return;
        }
    }
}

fn size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => size(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map_or(0, |meta| meta.len()),
            _ => 0,
        })
        .sum()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Plain,
    Program,
    /// A symbolic link, or another repository linked in.
    Link,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Listed {
    path: String,
    object: String,
    kind: Kind,
}

/// Reads `git ls-tree -r -z`.
fn files(listed: &[u8]) -> Result<Vec<Listed>, String> {
    let unread = "One of its files has a name that is not plain text.";
    let mut files = Vec::new();
    for entry in listed.split(|byte| *byte == 0).filter(|e| !e.is_empty()) {
        let entry = std::str::from_utf8(entry).map_err(|_| unread)?;
        let (about, path) = entry.split_once('\t').ok_or(unread)?;
        let mut about = about.split(' ');
        let (mode, _, object) = (about.next(), about.next(), about.next());
        let object = object.ok_or(unread)?;
        files.push(Listed {
            path: path.to_owned(),
            object: object.to_owned(),
            kind: match mode {
                Some("100644" | "100664") => Kind::Plain,
                Some("100755") => Kind::Program,
                _ => Kind::Link,
            },
        });
    }
    Ok(files)
}

/// Says where in the repository the file is, when it is somewhere else.
fn nowhere(files: &[Listed]) -> String {
    let end = format!("/{}", manifest::FILE);
    let folders: Vec<String> = files
        .iter()
        .filter_map(|file| file.path.strip_suffix(&end))
        .take(4)
        .map(quoted)
        .collect();
    match folders.as_slice() {
        [] => format!("There is no {} in this repository.", manifest::FILE),
        [folder] => format!(
            "There is no {} at the top of it, but there is one in {folder}. Paste the address of that folder.",
            manifest::FILE
        ),
        [folders @ .., last] => format!(
            "This repository holds more than one extension: {} and {last}. Paste the address of the folder you want.",
            folders.join(", ")
        ),
    }
}

/// The next object of `git cat-file --batch`, which has to be `wanted`, and what follows it.
fn object<'a>(bytes: &'a [u8], wanted: &str) -> Option<(&'a [u8], &'a [u8])> {
    let end = bytes.iter().position(|byte| *byte == b'\n')?;
    let mut head = std::str::from_utf8(&bytes[..end]).ok()?.split(' ');
    if head.next() != Some(wanted) || head.next() != Some("blob") {
        return None;
    }
    let length: usize = head.next()?.parse().ok()?;
    if length > MAX_ALL {
        return None;
    }
    let content = bytes.get(end + 1..end.checked_add(1)?.checked_add(length)?)?;
    let rest = bytes.get(end + 1 + length..)?.strip_prefix(b"\n")?;
    Some((content, rest))
}

/// A folder's path as a part of an address.
fn encoded(path: &str) -> String {
    use std::fmt::Write;
    path.bytes().fold(String::new(), |mut text, byte| {
        if byte.is_ascii_alphanumeric() || b"/._-".contains(&byte) {
            text.push(char::from(byte));
        } else {
            let _ = write!(text, "%{byte:02X}");
        }
        text
    })
}

/// One part of an address without its `%20`s.
fn decoded(part: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(part.len());
    let mut rest = part.as_bytes();
    while let Some((&byte, after)) = rest.split_first() {
        if byte == b'%' {
            let digits = std::str::from_utf8(after.get(..2)?).ok()?;
            bytes.push(u8::from_str_radix(digits, 16).ok()?);
            rest = &after[2..];
        } else {
            bytes.push(byte);
            rest = after;
        }
    }
    String::from_utf8(bytes).ok()
}

#[cfg(test)]
mod tests;
