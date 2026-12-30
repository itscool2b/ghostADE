//! Whether a repository's files are others than they were a while ago, however they changed: by an
//! agent's edits, by a command it ran, or by a commit it checked out. Read only, and cheap: Git's
//! own list of what is changed, and the size and time of each file in it.
//!
//! What counts is the files in the folder, not what Git calls them. Staging a file, or committing
//! what was changed before, changes no file. A repository inside this one counts as one file, which
//! is another as soon as any of its own is.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use sha2::{Digest, Sha256};

use super::{GitError, GitWorkspaces, Result, git, git::args};
use crate::chatstore::rows::hex;

/// The most of a listing that is read, and the most changed files that are looked at. A
/// repository with more of either is one Git cannot answer for here.
const MAX_LISTING: usize = 8 * 1024 * 1024;
const MAX_DIRTY: usize = 20_000;
/// The longest file that is read as a commit has it.
const MAX_BLOB: usize = 16 * 1024 * 1024;

/// A repository's files at one moment, as far as telling a later one apart needs them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Files {
    root: PathBuf,
    /// The commit that is checked out; none before the first.
    head: Option<String>,
    /// Every path Git calls changed or new, and how its file was.
    dirty: BTreeMap<PathBuf, Stamp>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Stamp {
    File {
        bytes: u64,
        written: Option<SystemTime>,
    },
    Gone,
    /// A repository inside this one: a hash of how it stands itself.
    Repository(String),
}

/// What Git says of the files a folder is in.
#[derive(Debug, Clone)]
pub(crate) enum Found {
    Files(Files),
    /// No repository, or no Git to ask.
    NoRepository,
    /// There is one, and Git cannot say: more is changed than is looked at, or it failed.
    Unknown,
}

impl Files {
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn head(&self) -> Option<&str> {
        self.head.as_deref()
    }

    /// Every path Git calls changed or new; with a repository inside this one, how that stands.
    pub(crate) fn changed(&self) -> impl Iterator<Item = (&Path, Option<&str>)> {
        self.dirty.iter().map(|(path, stamp)| {
            let inner = match stamp {
                Stamp::Repository(stands) => Some(stands.as_str()),
                Stamp::File { .. } | Stamp::Gone => None,
            };
            (path.as_path(), inner)
        })
    }

    /// Two that stand alike have the same hash.
    fn stands(&self) -> String {
        let mut hash = Sha256::new();
        hash.update(self.head.as_deref().unwrap_or_default());
        for (path, stamp) in &self.dirty {
            hash.update(b"\0");
            hash.update(path.as_os_str().as_encoded_bytes());
            hash.update(match stamp {
                Stamp::File { bytes, written } => {
                    let written = written
                        .and_then(|written| written.duration_since(SystemTime::UNIX_EPOCH).ok())
                        .unwrap_or_default();
                    format!("\0{bytes} {}", written.as_nanos())
                }
                Stamp::Gone => "\0gone".to_owned(),
                Stamp::Repository(stands) => format!("\0{stands}"),
            });
        }
        hex(&hash.finalize())
    }
}

fn stamp(path: &Path) -> Stamp {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => Stamp::File {
            bytes: meta.len(),
            written: meta.modified().ok(),
        },
        Err(_) => Stamp::Gone,
    }
}

#[cfg(unix)]
fn path_of(bytes: &[u8]) -> PathBuf {
    use std::os::unix::ffi::OsStrExt as _;
    PathBuf::from(std::ffi::OsStr::from_bytes(bytes))
}

#[cfg(not(unix))]
fn path_of(bytes: &[u8]) -> PathBuf {
    PathBuf::from(String::from_utf8_lossy(bytes).into_owned())
}

/// The commit checked out and the changed paths in `git status --porcelain=v2 --branch -z`; with
/// each, whether it is a repository of its own.
fn listed(output: &[u8]) -> (Option<String>, Vec<(PathBuf, bool)>) {
    let mut head = None;
    let mut paths = Vec::new();
    let mut records = output.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        // How many fields stand before the path.
        let before = match record.first() {
            Some(b'#') => {
                if let Some(oid) = record.strip_prefix(b"# branch.oid ") {
                    head = std::str::from_utf8(oid)
                        .ok()
                        .filter(|oid| git::oid(oid))
                        .map(str::to_owned);
                }
                continue;
            }
            Some(b'?') => 1,
            Some(b'1') => 8,
            Some(b'2') => 9,
            Some(b'u') => 10,
            _ => continue,
        };
        let mut fields = record.splitn(before + 1, |byte| *byte == b' ');
        let sub = fields.nth(2).map(<[u8]>::to_vec);
        let Some(path) = record.splitn(before + 1, |byte| *byte == b' ').nth(before) else {
            continue;
        };
        // One Git does not know yet is a folder in a list of files.
        let inner = match path.strip_suffix(b"/") {
            Some(_) => true,
            None => before > 1 && sub.is_some_and(|sub| sub.first() == Some(&b'S')),
        };
        let path = path.strip_suffix(b"/").unwrap_or(path);
        paths.push((path_of(path), inner));
        // A renamed file's old path is a record of its own.
        if record.first() == Some(&b'2')
            && let Some(old) = records.next()
        {
            paths.push((path_of(old), false));
        }
    }
    (head, paths)
}

/// The paths in `git diff-tree --raw -z`, or in `git ls-tree -z` (`whole`), and whether each is a
/// repository of its own.
fn tree_paths(output: &[u8], whole: bool) -> Vec<(PathBuf, bool)> {
    const INNER: &[u8] = b"160000";
    let mut paths = Vec::new();
    let mut records = output
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());
    while let Some(record) = records.next() {
        if whole {
            // `<mode> <type> <id>`, a tab, the path.
            if let Some(tab) = record.iter().position(|byte| *byte == b'\t') {
                paths.push((path_of(&record[tab + 1..]), record.starts_with(INNER)));
            }
        } else if let Some(path) = records.next() {
            // `:<mode> <mode> <id> <id> <status>`, then the path.
            let inner = record.get(1..7) == Some(INNER) || record.get(8..14) == Some(INNER);
            paths.push((path_of(path), inner));
        }
    }
    paths
}

async fn read_files(git: &git::Git, folder: &Path) -> Result<Option<Files>> {
    let Some(root) = super::branch_diff::work_tree_root(git, folder).await? else {
        return Ok(None);
    };
    let output = git
        .run(
            &root,
            args(&[
                "status",
                "--porcelain=v2",
                "--branch",
                "-z",
                "--no-renames",
                "--untracked-files=all",
                "--ignore-submodules=none",
            ]),
            MAX_LISTING,
        )
        .await?;
    let (head, paths) = listed(&output);
    if paths.len() > MAX_DIRTY {
        return Err(GitError::Message(
            "More files are changed than are looked at.".into(),
        ));
    }
    let (inner, paths): (Vec<_>, Vec<_>) = paths.into_iter().partition(|(_, inner)| *inner);
    let folder = root.clone();
    let mut dirty: BTreeMap<PathBuf, Stamp> = tokio::task::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|(path, _)| {
                let stamp = stamp(&folder.join(&path));
                (path, stamp)
            })
            .collect()
    })
    .await
    .map_err(|_| GitError::Message("Reading the changed files stopped.".into()))?;
    for (path, _) in inner {
        // Asked again itself: of one that is changed inside, Git says no more than that.
        let stands = match Box::pin(read_files(git, &root.join(&path))).await? {
            Some(files) if files.root != root => files.stands(),
            _ => "empty".to_owned(),
        };
        dirty.insert(path, Stamp::Repository(stands));
    }
    Ok(Some(Files { root, head, dirty }))
}

impl GitWorkspaces {
    /// The files of the repository `folder` is in, as they are now.
    pub(crate) async fn files_now(&self, folder: &Path) -> Found {
        let Ok(git) = self.git().await else {
            return Found::NoRepository;
        };
        match read_files(&git, folder).await {
            Ok(Some(files)) => Found::Files(files),
            Ok(None) => Found::NoRepository,
            Err(error) => {
                tracing::debug!(%error, "Git cannot say which files are changed");
                Found::Unknown
            }
        }
    }

    /// The commit `folder` has checked out. `None` when Git cannot say, or before the first.
    pub(crate) async fn commit_now(&self, folder: &Path) -> Option<String> {
        let git = self.git().await.ok()?;
        git::resolve_commit(&git, folder, "HEAD").await.ok()
    }

    /// Whether the files are others in `now` than they were in `before`. `None` when Git cannot
    /// say (the commit from before is gone, or this is another repository).
    pub(crate) async fn files_changed(&self, before: &Files, now: &Files) -> Option<bool> {
        if before.root != now.root {
            return None;
        }
        if now
            .dirty
            .keys()
            .any(|path| !before.dirty.contains_key(path))
        {
            return Some(true);
        }
        let (was, is, root) = (before.dirty.clone(), now.dirty.clone(), now.root.clone());
        let others = tokio::task::spawn_blocking(move || {
            was.iter().any(|(path, was)| match is.get(path) {
                Some(is) => is != was,
                // Git calls it unchanged now: committed as it was, or put back.
                None => match was {
                    Stamp::Repository(_) => true,
                    _ => stamp(&root.join(path)) != *was,
                },
            })
        })
        .await
        .ok()?;
        if others {
            return Some(true);
        }
        if before.head == now.head {
            return Some(false);
        }
        // Another commit: what differs between the two moved with it, but for what was changed
        // before already and only became a commit.
        let moved = self
            .moved(&now.root, before.head(), now.head())
            .await
            .ok()?;
        Some(
            moved
                .iter()
                .any(|(path, _)| !before.dirty.contains_key(path)),
        )
    }

    /// The paths that differ between two commits of the repository at `root`, and whether each is a
    /// repository of its own.
    pub(crate) async fn moved(
        &self,
        root: &Path,
        before: Option<&str>,
        now: Option<&str>,
    ) -> Result<Vec<(PathBuf, bool)>> {
        let (command, whole) = match (before, now) {
            (Some(before), Some(now)) => (
                args(&[
                    "diff-tree",
                    "-r",
                    "--no-renames",
                    "--raw",
                    "-z",
                    before,
                    now,
                ]),
                false,
            ),
            (None, Some(only)) | (Some(only), None) => {
                (args(&["ls-tree", "-r", "-z", only]), true)
            }
            (None, None) => return Ok(Vec::new()),
        };
        let git = self.git().await?;
        let output = git.run(root, command, MAX_LISTING).await?;
        Ok(tree_paths(&output, whole))
    }

    /// The file at `path` as `commit` has it; `None` when it has none there.
    pub(crate) async fn blob(
        &self,
        root: &Path,
        commit: &str,
        path: &str,
    ) -> Result<Option<Vec<u8>>> {
        let git = self.git().await?;
        let command = args(&["cat-file", "blob", &format!("{commit}:{path}")]);
        let output = git.output(root, command, MAX_BLOB).await?;
        match output.exit.as_ref().and_then(|exit| exit.code) {
            Some(0) => Ok(Some(output.stdout)),
            Some(_) => Ok(None),
            None => Err(GitError::Message("Git did not say what a file was.".into())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{Rig, rig};
    use super::*;

    async fn git(rig: &Rig, command: &[&str]) {
        rig.git
            .run(&rig.work, args(command), 64 * 1024)
            .await
            .expect("fixture Git");
    }

    async fn commit(rig: &Rig, message: &str) {
        git(rig, &["add", "--all"]).await;
        git(
            rig,
            &["-c", "commit.gpgSign=false", "commit", "-m", message],
        )
        .await;
    }

    fn write(rig: &Rig, path: &str, text: &str) {
        let path = rig.work.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    async fn files(rig: &Rig, folder: &Path) -> Files {
        match rig.service.files_now(folder).await {
            Found::Files(files) => files,
            other => panic!("a repository: {other:?}"),
        }
    }

    /// Whether what `act` does to the folder changes files.
    async fn after<F: AsyncFnOnce(&Rig)>(rig: &Rig, act: F) -> Option<bool> {
        let before = files(rig, &rig.work).await;
        // File times are coarse on some systems: an edit of the same length must not hide in one.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        act(rig).await;
        let now = files(rig, &rig.work).await;
        rig.service.files_changed(&before, &now).await
    }

    #[tokio::test]
    async fn what_a_turn_did_to_the_files_is_told_apart_from_what_git_calls_them() {
        let rig = rig().await;
        write(&rig, ".gitignore", "*.log\n");
        write(&rig, "src/a.txt", "a\n");
        commit(&rig, "start").await;

        assert_eq!(after(&rig, async |_| {}).await, Some(false), "nothing");
        assert_eq!(
            after(&rig, async |rig| write(rig, "build.log", "noise")).await,
            Some(false),
            "what the repository ignores is no change to it"
        );
        assert_eq!(
            after(&rig, async |rig| write(rig, "src/a.txt", "b\n")).await,
            Some(true),
            "an edit"
        );
        // It is changed already: only another edit counts, whatever Git calls it by then.
        assert_eq!(after(&rig, async |_| {}).await, Some(false));
        assert_eq!(
            after(&rig, async |rig| git(rig, &["add", "--all"]).await).await,
            Some(false),
            "staging"
        );
        assert_eq!(
            after(&rig, async |rig| commit(rig, "what was changed").await).await,
            Some(false),
            "a commit of what was changed before"
        );
        assert_eq!(
            after(&rig, async |rig| write(rig, "new/deep/c.txt", "c\n")).await,
            Some(true),
            "a new file"
        );
        assert_eq!(
            after(&rig, async |rig| write(rig, "new/deep/c.txt", "d\n")).await,
            Some(true),
            "a new file, changed again"
        );
        assert_eq!(
            after(&rig, async |rig| {
                write(rig, "src/a.txt", "edited and committed\n");
                commit(rig, "in one go").await;
            })
            .await,
            Some(true),
            "an edit and its commit in one turn"
        );
        assert_eq!(
            after(&rig, async |rig| {
                std::fs::remove_file(rig.work.join("src/a.txt")).unwrap();
            })
            .await,
            Some(true),
            "a file that is gone"
        );
        assert_eq!(
            after(&rig, async |rig| git(rig, &["checkout", "--", "."]).await).await,
            Some(true),
            "and one that is back"
        );
        assert_eq!(
            after(&rig, async |rig| {
                git(rig, &["checkout", "HEAD~1", "--detach"]).await;
            })
            .await,
            Some(true),
            "another commit checked out"
        );
    }

    #[tokio::test]
    async fn a_folder_inside_counts_for_its_repository_and_one_without_git_is_not_known() {
        let rig = rig().await;
        write(&rig, "inner/a.txt", "a\n");
        commit(&rig, "start").await;
        let inner = rig.work.join("inner");
        let before = files(&rig, &inner).await;
        write(&rig, "beside.txt", "b\n");
        let now = files(&rig, &inner).await;
        assert_eq!(rig.service.files_changed(&before, &now).await, Some(true));

        let plain = tempfile::tempdir().unwrap();
        assert!(matches!(
            rig.service.files_now(plain.path()).await,
            Found::NoRepository
        ));
        assert!(matches!(
            rig.service.files_now(&plain.path().join("gone")).await,
            Found::Unknown
        ));
        // Two repositories have nothing to say about each other.
        let other = super::super::tests::rig().await;
        let there = files(&other, &other.work).await;
        assert_eq!(rig.service.files_changed(&now, &there).await, None);
    }

    #[tokio::test]
    async fn a_repository_before_its_first_commit_has_files_too() {
        let rig = rig().await;
        let young = rig.work.parent().unwrap().join("young");
        std::fs::create_dir(&young).unwrap();
        rig.git
            .run(&young, args(&["init", "-b", "main"]), 8192)
            .await
            .unwrap();
        let empty = files(&rig, &young).await;
        assert_eq!(empty.head(), None);
        std::fs::write(young.join("a.txt"), "a\n").unwrap();
        let first = files(&rig, &young).await;
        assert_eq!(rig.service.files_changed(&empty, &first).await, Some(true));
        rig.git
            .run(&young, args(&["add", "--all"]), 8192)
            .await
            .unwrap();
        rig.git
            .run(
                &young,
                args(&[
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=fixture@localhost",
                    "-c",
                    "commit.gpgSign=false",
                    "commit",
                    "-m",
                    "first",
                ]),
                8192,
            )
            .await
            .unwrap();
        let committed = files(&rig, &young).await;
        assert!(committed.head().is_some());
        assert_eq!(
            rig.service.files_changed(&first, &committed).await,
            Some(false),
            "the first commit of what was there"
        );
    }

    /// What stands in a repository inside this one is as much another as any file here is.
    #[tokio::test]
    async fn a_repository_inside_this_one_counts_with_what_is_in_it() {
        let rig = rig().await;
        write(&rig, "a.txt", "a\n");
        commit(&rig, "start").await;
        let inner = rig.work.join("inner");
        std::fs::create_dir(&inner).unwrap();
        rig.git
            .run(&inner, args(&["init", "-b", "main"]), 8192)
            .await
            .unwrap();
        let told = |files: &Files| {
            files
                .changed()
                .map(|(path, inner)| (path.to_owned(), inner.is_some()))
                .collect::<Vec<_>>()
        };
        write(&rig, "inner/one.txt", "1\n");
        assert_eq!(
            told(&files(&rig, &rig.work).await),
            [(PathBuf::from("inner"), true)]
        );
        assert_eq!(after(&rig, async |_| {}).await, Some(false));
        for text in ["22\n", "333\n"] {
            assert_eq!(
                after(&rig, async |rig| write(rig, "inner/one.txt", text)).await,
                Some(true),
                "a file of its own, changed again"
            );
        }
    }

    #[tokio::test]
    async fn what_a_commit_has_is_read_from_it() {
        let rig = rig().await;
        write(&rig, "tools/a file.mk", "all:\n");
        commit(&rig, "start").await;
        let first = rig.service.commit_now(&rig.work).await.expect("a commit");
        write(&rig, "tools/a file.mk", "all: more\n");
        write(&rig, "b.txt", "b\n");
        commit(&rig, "more").await;
        let second = rig.service.commit_now(&rig.work).await.expect("a commit");
        let blob = async |commit: &str, path: &str| {
            let read = rig.service.blob(&rig.work, commit, path).await;
            read.expect("Git answers")
                .map(|bytes| String::from_utf8(bytes).unwrap().replace("\r\n", "\n"))
        };
        assert_eq!(
            blob(&first, "tools/a file.mk").await.as_deref(),
            Some("all:\n")
        );
        assert_eq!(
            blob(&second, "tools/a file.mk").await.as_deref(),
            Some("all: more\n")
        );
        assert_eq!(blob(&first, "b.txt").await, None, "not there yet");
        let moved = async |before: Option<&str>, now: Option<&str>| {
            let mut paths: Vec<String> = rig
                .service
                .moved(&rig.work, before, now)
                .await
                .expect("Git answers")
                .into_iter()
                .map(|(path, inner)| {
                    assert!(!inner);
                    path.to_string_lossy().replace('\\', "/")
                })
                .collect();
            paths.sort();
            paths
        };
        assert_eq!(
            moved(Some(&first), Some(&second)).await,
            ["b.txt", "tools/a file.mk"]
        );
        assert_eq!(moved(Some(&second), Some(&second)).await, [""; 0]);
        assert!(moved(None, Some(&second)).await.len() >= 2, "all it has");
        let gone = "1".repeat(40);
        assert!(
            rig.service
                .moved(&rig.work, Some(&gone), Some(&second))
                .await
                .is_err(),
            "a commit that is gone is no answer"
        );
    }

    #[test]
    fn a_tree_says_which_of_its_paths_are_repositories() {
        let id = "1111111111111111111111111111111111111111";
        let raw = format!(
            ":100644 100644 {id} {id} M\0a file.txt\0:160000 160000 {id} {id} M\0inner\0\
             :000000 160000 {id} {id} A\0new\0:160000 000000 {id} {id} D\0old\0"
        );
        let listed = format!("100644 blob {id}\ta file.txt\x00160000 commit {id}\tinner\0");
        let told = |output: &str, whole: bool| {
            tree_paths(output.as_bytes(), whole)
                .into_iter()
                .map(|(path, inner)| (path.to_string_lossy().into_owned(), inner))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            told(&raw, false),
            [
                ("a file.txt".to_owned(), false),
                ("inner".to_owned(), true),
                ("new".to_owned(), true),
                ("old".to_owned(), true)
            ]
        );
        assert_eq!(
            told(&listed, true),
            [("a file.txt".to_owned(), false), ("inner".to_owned(), true)]
        );
    }

    #[test]
    fn git_s_listing_is_read_as_it_is_written() {
        let listing =
            b"# branch.oid 1111111111111111111111111111111111111111\0# branch.head main\0\
            1 .M N... 100644 100644 100644 1111 2222 a file.txt\0\
            2 R. N... 100644 100644 100644 1111 2222 R100 new name.txt\0old name.txt\0\
            u UU N... 100644 100644 100644 100644 1 2 3 both.txt\0\
            1 .M SC.. 160000 160000 160000 1111 1111 inner\0\
            ? un tracked.txt\0? cloned/\0";
        let (head, paths) = listed(listing);
        assert_eq!(
            head.as_deref(),
            Some("1111111111111111111111111111111111111111")
        );
        let paths: Vec<(String, bool)> = paths
            .into_iter()
            .map(|(path, inner)| (path.to_string_lossy().into_owned(), inner))
            .collect();
        assert_eq!(
            paths,
            [
                ("a file.txt".to_owned(), false),
                ("new name.txt".to_owned(), false),
                ("old name.txt".to_owned(), false),
                ("both.txt".to_owned(), false),
                ("inner".to_owned(), true),
                ("un tracked.txt".to_owned(), false),
                ("cloned".to_owned(), true),
            ]
        );
        assert_eq!(listed(b"# branch.oid (initial)\0").0, None);
    }
}
