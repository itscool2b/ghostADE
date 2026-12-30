//! What Ghost fetched for itself and no longer needs: the versions of its own tools that a newer one
//! has taken the place of, and downloads that were cut off.
//!
//! Ghost keeps each tool (an agent's adapter, Node.js, the game engine) in a folder named by its
//! version, and fetches the version it was built for when somebody needs it. An older one is of no
//! use once that is there. It goes a day later: what was started from it may still run, as the
//! engine's editor that stayed open over an update of Ghost.
//!
//! Everything is told by its exact name. Nothing else in these folders is touched, and no link is
//! followed. The desktop app calls [`clear`] shortly after its start, beside clearing the installers
//! of earlier updates.

use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::fsutil;
use crate::uninstall::{Removal, Retry, is_link};

/// A tool Ghost keeps in versions, a folder for each.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Versions {
    /// The folder they are all in.
    pub folder: PathBuf,
    /// What their names begin with before the version: `v` for Node.js, nothing for the engine.
    pub named: String,
    /// The version this Ghost uses.
    pub current: String,
}

/// How long the version in use has been there before the others go, and how long nothing was
/// written into a download before it counts as cut off.
const A_DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// The name of a folder on its way out, so that a removal that was cut off never leaves half a
/// version under the name of a whole one.
const LEAVING: &str = "leaving-";

/// What is still in use is not worth a wait: there is a next time.
const RETRY: Retry = Retry {
    attempts: 2,
    step: Duration::from_millis(200),
};

/// Removes the old versions of `tools` and what cut-off downloads left in `downloads`, and returns
/// the names of what went.
pub fn clear(tools: &[Versions], downloads: &[PathBuf], now: SystemTime) -> Vec<String> {
    let mut old: Vec<PathBuf> = Vec::new();
    for tool in tools {
        old.extend(leaving(&tool.folder));
        old.extend(old_versions(tool, now));
    }
    for folder in downloads {
        old.extend(cut_off(folder, now));
    }
    old.sort();
    old.dedup();
    old.into_iter()
        .filter(|path| remove(path))
        .map(|path| fsutil::file_name_lossy(&path))
        .collect()
}

/// What is in a folder by its name, links left out.
fn entries(folder: &Path) -> Vec<(String, PathBuf, Metadata)> {
    fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let meta = entry.metadata().ok()?;
            let name = entry.file_name().into_string().ok()?;
            (!is_link(&meta)).then(|| (name, entry.path(), meta))
        })
        .collect()
}

fn leaving(folder: &Path) -> impl Iterator<Item = PathBuf> {
    entries(folder)
        .into_iter()
        .filter(|(name, _, meta)| name.starts_with(LEAVING) && meta.is_dir())
        .map(|(_, path, _)| path)
}

fn old_versions(tool: &Versions, now: SystemTime) -> Vec<PathBuf> {
    let current = format!("{}{}", tool.named, tool.current);
    let there = entries(&tool.folder);
    let settled = there
        .iter()
        .any(|(name, _, meta)| *name == current && meta.is_dir() && is_a_day_old(meta, now));
    if !settled {
        return Vec::new();
    }
    there
        .into_iter()
        .filter(|(name, _, meta)| {
            meta.is_dir()
                && *name != current
                && name
                    .strip_prefix(tool.named.as_str())
                    .is_some_and(is_version)
        })
        .map(|(_, path, _)| path)
        .collect()
}

/// `24.23.0`, `4.7.2` or `1.0.0-beta.3`, and nothing that only looks a little like it.
fn is_version(text: &str) -> bool {
    let (numbers, label) = text.split_once('-').unwrap_or((text, "0"));
    let numbers: Vec<&str> = numbers.split('.').collect();
    let digits = |part: &&str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    numbers.len() == 3
        && numbers.iter().all(digits)
        && !label.is_empty()
        && label
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.')
}

fn cut_off(folder: &Path, now: SystemTime) -> Vec<PathBuf> {
    entries(folder)
        .into_iter()
        .filter(|(name, path, meta)| {
            // A download writes into its file, and the folder that file is in stays as it was.
            is_download(name, meta)
                && is_a_day_old(meta, now)
                && (!meta.is_dir()
                    || entries(path)
                        .iter()
                        .all(|(_, _, meta)| is_a_day_old(meta, now)))
        })
        .map(|(_, path, _)| path)
        .collect()
}

/// The names Ghost's own downloads have until they are whole: `ghost-agents/src/node_runtime.rs`,
/// `ghost-game/src/godot.rs`, `ghost-devices/src/{axe,install}.rs`.
fn is_download(name: &str, meta: &Metadata) -> bool {
    let number = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    if meta.is_dir() {
        let random =
            |text: &str| text.len() == 6 && text.bytes().all(|byte| byte.is_ascii_alphanumeric());
        return name == ".fetch"
            || name.strip_prefix(".fetch-").is_some_and(random)
            || name.strip_prefix("unpacking-").is_some_and(number);
    }
    name.strip_prefix("download-")
        .and_then(|rest| {
            rest.strip_suffix(".zip")
                .or_else(|| rest.strip_suffix(".tar.gz"))
        })
        .is_some_and(number)
}

/// Whether nothing happened to it for a day. A time from the future, after the clock was put back,
/// is not old.
fn is_a_day_old(meta: &Metadata, now: SystemTime) -> bool {
    let old = |at: std::io::Result<SystemTime>| {
        at.ok()
            .map(|at| now.duration_since(at).is_ok_and(|age| age >= A_DAY))
    };
    // What was unpacked may have the times of its archive, but it was made here when it was made.
    // Not every disk knows that.
    old(meta.modified()) == Some(true) && old(meta.created()).unwrap_or(true)
}

/// Removes a file or a folder with everything in it; false when it stays.
fn remove(path: &Path) -> bool {
    let name = fsutil::file_name_lossy(path);
    let mut going = path.to_path_buf();
    if !name.starts_with(LEAVING) && path.is_dir() {
        going = path.with_file_name(format!("{LEAVING}{name}"));
        if let Err(error) = fs::rename(path, &going) {
            // On Windows that is so while a program in it runs. Then it is not touched at all.
            tracing::debug!(%error, %name, "an old version is still in use");
            return false;
        }
    }
    let mut removal = Removal::new(&RETRY);
    removal.remove(&going, &[]);
    match removal.failed.first() {
        None => {
            tracing::info!(%name, "removed what Ghost no longer needs");
            true
        }
        Some(failure) => {
            tracing::debug!(path = %failure.path.display(), error = %failure.error, "something Ghost no longer needs stays");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file in a folder of the tool's, both made if they are not there.
    fn file(path: PathBuf) {
        fs::create_dir_all(path.parent().expect("parent")).expect("folder");
        fs::write(path, "x").expect("file");
    }

    fn there(folder: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(folder)
            .expect("folder")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .into_string()
                    .expect("name")
            })
            .collect();
        names.sort();
        names
    }

    fn node(root: &Path) -> Versions {
        Versions {
            folder: root.join("node"),
            named: "v".into(),
            current: "24.23.0".into(),
        }
    }

    fn in_a_day() -> SystemTime {
        SystemTime::now() + A_DAY + Duration::from_secs(60)
    }

    #[test]
    fn older_versions_go_a_day_after_the_one_in_use_came() {
        let root = tempfile::tempdir().expect("tempdir");
        let tool = node(root.path());
        for version in ["v20.1.0", "v22.0.0", "v24.23.0"] {
            file(tool.folder.join(version).join("bin").join("node"));
        }
        assert!(clear(std::slice::from_ref(&tool), &[], SystemTime::now()).is_empty());
        // The clock was put back since.
        let earlier = SystemTime::now() - 30 * A_DAY;
        assert!(clear(std::slice::from_ref(&tool), &[], earlier).is_empty());
        assert_eq!(there(&tool.folder), ["v20.1.0", "v22.0.0", "v24.23.0"]);

        let gone = clear(std::slice::from_ref(&tool), &[], in_a_day());
        assert_eq!(gone, ["v20.1.0", "v22.0.0"]);
        assert_eq!(there(&tool.folder), ["v24.23.0"]);
        assert!(tool.folder.join("v24.23.0/bin/node").is_file());
    }

    /// A newer Ghost was started once, and this one is back: its tool may be the only one there.
    #[test]
    fn nothing_goes_while_the_one_in_use_is_missing() {
        let root = tempfile::tempdir().expect("tempdir");
        let tool = node(root.path());
        file(tool.folder.join("v25.0.0").join("node"));
        // A file by its name is not it.
        file(tool.folder.join("v24.23.0"));
        assert!(clear(std::slice::from_ref(&tool), &[], in_a_day()).is_empty());
        assert_eq!(there(&tool.folder), ["v24.23.0", "v25.0.0"]);
        assert!(clear(&[node(&root.path().join("nowhere"))], &[], in_a_day()).is_empty());
    }

    #[test]
    fn only_versions_of_that_tool_go() {
        let root = tempfile::tempdir().expect("tempdir");
        let tool = Versions {
            folder: root.path().join("adapters"),
            named: "org-claude-agent-acp-".into(),
            current: "0.95.0".into(),
        };
        let kept = [
            "org-claude-agent-acp-0.95.0",
            "org-claude-agent-acp-0.95",
            "org-claude-agent-acp-mine",
            "org-claude-agent-acp-0.9.x",
            "org-claude-agent-acp-0.9.1-",
            "org-claude-agent-acp-0.9.1-my copy",
            "org-codex-acp-2.0.0",
            "0.9.0",
            "notes",
        ];
        for name in kept.iter().chain(&[
            "org-claude-agent-acp-0.9.0",
            "org-claude-agent-acp-0.96.0-beta.3",
        ]) {
            file(tool.folder.join(name).join("package.json"));
        }
        file(tool.folder.join("org-claude-agent-acp-0.8.0"));
        let gone = clear(std::slice::from_ref(&tool), &[], in_a_day());
        assert_eq!(
            gone,
            [
                "org-claude-agent-acp-0.9.0",
                "org-claude-agent-acp-0.96.0-beta.3"
            ]
        );
        let mut left: Vec<&str> = kept.to_vec();
        // A file, not a folder of Ghost's.
        left.push("org-claude-agent-acp-0.8.0");
        left.sort_unstable();
        assert_eq!(there(&tool.folder), left);
    }

    #[test]
    fn downloads_that_were_cut_off_go_and_others_stay() {
        let root = tempfile::tempdir().expect("tempdir");
        let folder = root.path().join("godot");
        file(folder.join("download-4711.zip"));
        file(folder.join("download-4711.tar.gz"));
        file(folder.join("unpacking-4711").join("Godot.exe"));
        file(folder.join(".fetch").join("0.zip"));
        file(folder.join(".fetch-Ab12Cd").join("node.zip"));
        let kept = [
            ".fetch-my-own",
            "4.7.2",
            "download-4711.zip.txt",
            "download-mine.zip",
            "unpacking-notes",
        ];
        for name in kept {
            file(folder.join(name).join("file"));
        }
        // One that goes on: the file grows, and its folder stays as it was.
        assert!(clear(&[], std::slice::from_ref(&folder), SystemTime::now()).is_empty());
        let gone = clear(&[], std::slice::from_ref(&folder), in_a_day());
        assert_eq!(
            gone,
            [
                ".fetch",
                ".fetch-Ab12Cd",
                "download-4711.tar.gz",
                "download-4711.zip",
                "unpacking-4711"
            ]
        );
        assert_eq!(there(&folder), kept);
    }

    /// A download that goes on for longer than a day: the folder is old, the file in it is not.
    #[test]
    fn a_download_that_still_grows_stays() {
        let root = tempfile::tempdir().expect("tempdir");
        let folder = root.path().join("sdk");
        file(folder.join(".fetch").join("0.zip"));
        let growing = fs::File::options()
            .write(true)
            .open(folder.join(".fetch").join("0.zip"))
            .expect("open");
        growing
            .set_modified(in_a_day() - Duration::from_secs(5))
            .expect("time");
        drop(growing);
        assert!(clear(&[], std::slice::from_ref(&folder), in_a_day()).is_empty());
        assert_eq!(there(&folder), [".fetch"]);
    }

    /// What a removal that was cut off left goes the next time, whatever else is there.
    #[test]
    fn half_a_version_goes_the_next_time() {
        let root = tempfile::tempdir().expect("tempdir");
        let tool = node(root.path());
        file(tool.folder.join("leaving-v20.1.0").join("node"));
        let gone = clear(std::slice::from_ref(&tool), &[], SystemTime::now());
        assert_eq!(gone, ["leaving-v20.1.0"]);
        assert_eq!(there(&tool.folder), Vec::<String>::new());
    }

    #[test]
    fn a_link_by_such_a_name_is_left_alone() {
        let root = tempfile::tempdir().expect("tempdir");
        let elsewhere = tempfile::tempdir().expect("tempdir");
        file(elsewhere.path().join("node"));
        let tool = node(root.path());
        file(tool.folder.join("v24.23.0").join("node"));
        let link = tool.folder.join("v20.1.0");
        #[cfg(unix)]
        std::os::unix::fs::symlink(elsewhere.path(), &link).expect("link");
        #[cfg(windows)]
        assert!(
            // A junction, which needs no rights of its own.
            std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .args([&link, elsewhere.path()])
                .output()
                .expect("mklink")
                .status
                .success()
        );
        assert!(clear(std::slice::from_ref(&tool), &[], in_a_day()).is_empty());
        assert_eq!(there(&tool.folder), ["v20.1.0", "v24.23.0"]);
        assert!(elsewhere.path().join("node").is_file());
    }

    /// On Windows a folder a program runs in, or has a file open in, is left whole.
    #[cfg(windows)]
    #[test]
    fn one_that_is_still_used_stays_whole() {
        let root = tempfile::tempdir().expect("tempdir");
        let tool = node(root.path());
        for file_of in ["v20.1.0/node.exe", "v20.1.0/npm/a.js", "v24.23.0/node.exe"] {
            file(tool.folder.join(file_of));
        }
        let used = fs::File::open(tool.folder.join("v20.1.0/node.exe")).expect("open");
        assert!(clear(std::slice::from_ref(&tool), &[], in_a_day()).is_empty());
        assert_eq!(there(&tool.folder.join("v20.1.0")), ["node.exe", "npm"]);
        drop(used);
        assert_eq!(
            clear(std::slice::from_ref(&tool), &[], in_a_day()),
            ["v20.1.0"]
        );
    }
}
