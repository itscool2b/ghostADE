//! Whether a repository's files are others than they were a while ago, however they changed: by an
//! agent's edits, by a command it ran, or by a commit it checked out. Read only, and cheap: Git's
//! own list of what is changed, and the size and time of each file in it.
//!
//! What counts is the files in the folder, not what Git calls them. Staging a file, or committing
//! what was changed before, changes no file.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::{GitWorkspaces, Result, git, git::args};

/// The most of a listing that is read, and the most changed files that are looked at. A
/// repository with more of either is one Git cannot answer for here.
const MAX_LISTING: usize = 8 * 1024 * 1024;
const MAX_DIRTY: usize = 20_000;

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
    /// A repository inside this one, by what Git says of it.
    Repository(String),
}

fn stamp(path: &Path) -> Stamp {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => Stamp::Repository(String::new()),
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
/// each, what Git says of it when it is a repository of its own.
fn listed(output: &[u8]) -> (Option<String>, Vec<(PathBuf, Option<String>)>) {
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
        let inner = sub
            .filter(|sub| before > 1 && sub.first() == Some(&b'S'))
            .map(|sub| String::from_utf8_lossy(&sub).into_owned());
        paths.push((path_of(path), inner));
        // A renamed file's old path is a record of its own.
        if record.first() == Some(&b'2')
            && let Some(old) = records.next()
        {
            paths.push((path_of(old), None));
        }
    }
    (head, paths)
}

impl GitWorkspaces {
    /// The files of the repository `folder` is in, as they are now. `None` when Git cannot say: no
    /// repository, no Git, or more changed than is looked at.
    pub(crate) async fn files_now(&self, folder: &Path) -> Option<Files> {
        match self.read_files(folder).await {
            Ok(files) => files,
            Err(error) => {
                tracing::debug!(%error, "Git cannot say which files are changed");
                None
            }
        }
    }

    async fn read_files(&self, folder: &Path) -> Result<Option<Files>> {
        let git = self.git().await?;
        let Some(root) = super::branch_diff::work_tree_root(&git, folder).await? else {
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
                ]),
                MAX_LISTING,
            )
            .await?;
        let (head, paths) = listed(&output);
        if paths.len() > MAX_DIRTY {
            return Ok(None);
        }
        let folder = root.clone();
        let dirty = tokio::task::spawn_blocking(move || {
            paths
                .into_iter()
                .map(|(path, inner)| {
                    let stamp = match inner {
                        Some(said) => Stamp::Repository(said),
                        None => stamp(&folder.join(&path)),
                    };
                    (path, stamp)
                })
                .collect()
        })
        .await
        .map_err(|_| super::GitError::Message("Reading the changed files stopped.".into()))?;
        Ok(Some(Files { root, head, dirty }))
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
        let moved = self.moved(before, now).await.ok()?;
        Some(moved.iter().any(|path| !before.dirty.contains_key(path)))
    }

    /// The paths that differ between the two commits.
    async fn moved(&self, before: &Files, now: &Files) -> Result<Vec<PathBuf>> {
        let git = self.git().await?;
        let command = match (&before.head, &now.head) {
            (Some(before), Some(now)) => args(&[
                "diff-tree",
                "-r",
                "--no-renames",
                "--name-only",
                "-z",
                before,
                now,
            ]),
            (None, Some(only)) | (Some(only), None) => {
                args(&["ls-tree", "-r", "--name-only", "-z", only])
            }
            (None, None) => return Ok(Vec::new()),
        };
        let output = git.run(&now.root, command, MAX_LISTING).await?;
        Ok(output
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
            .map(path_of)
            .collect())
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

    /// Whether what `act` does to the folder changes files.
    async fn after<F: AsyncFnOnce(&Rig)>(rig: &Rig, act: F) -> Option<bool> {
        let before = rig
            .service
            .files_now(&rig.work)
            .await
            .expect("a repository");
        // File times are coarse on some systems: an edit of the same length must not hide in one.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        act(rig).await;
        let now = rig
            .service
            .files_now(&rig.work)
            .await
            .expect("a repository");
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
        let before = rig.service.files_now(&inner).await.expect("a repository");
        write(&rig, "beside.txt", "b\n");
        let now = rig.service.files_now(&inner).await.expect("a repository");
        assert_eq!(rig.service.files_changed(&before, &now).await, Some(true));

        let plain = tempfile::tempdir().unwrap();
        assert!(rig.service.files_now(plain.path()).await.is_none());
        assert!(
            rig.service
                .files_now(&plain.path().join("gone"))
                .await
                .is_none()
        );
        // Two repositories have nothing to say about each other.
        let other = super::super::tests::rig().await;
        let there = other.service.files_now(&other.work).await.unwrap();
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
        let empty = rig.service.files_now(&young).await.expect("a repository");
        assert_eq!(empty.head, None);
        std::fs::write(young.join("a.txt"), "a\n").unwrap();
        let first = rig.service.files_now(&young).await.unwrap();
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
        let committed = rig.service.files_now(&young).await.unwrap();
        assert!(committed.head.is_some());
        assert_eq!(
            rig.service.files_changed(&first, &committed).await,
            Some(false),
            "the first commit of what was there"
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
            ? un tracked.txt\0";
        let (head, paths) = listed(listing);
        assert_eq!(
            head.as_deref(),
            Some("1111111111111111111111111111111111111111")
        );
        let paths: Vec<(String, Option<String>)> = paths
            .into_iter()
            .map(|(path, inner)| (path.to_string_lossy().into_owned(), inner))
            .collect();
        assert_eq!(
            paths,
            [
                ("a file.txt".to_owned(), None),
                ("new name.txt".to_owned(), None),
                ("old name.txt".to_owned(), None),
                ("both.txt".to_owned(), None),
                ("inner".to_owned(), Some("SC..".to_owned())),
                ("un tracked.txt".to_owned(), None),
            ]
        );
        assert_eq!(listed(b"# branch.oid (initial)\0").0, None);
    }
}
