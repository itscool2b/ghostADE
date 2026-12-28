//! On Windows, takes away the installers that updates leave among the temporary files.
//!
//! Tauri's updater writes the new version's installer into a folder of its own there, starts it and
//! ends. Nobody removes it: 185 MB for every update, until Windows clears its temporary files,
//! which it does by itself only when the disk is nearly full. One computer had 30 of them after five
//! weeks, 5 GB (28 December 2026). On a Mac and on Linux the updater cleans up after itself.

use std::path::Path;
use std::time::{Duration, SystemTime};

/// What Ghost was called by the versions that left them (docs/name.md).
const NAMES: [&str; 3] = ["Ghost", "o7", "auracode"];

/// A younger one may be at work: it has just installed this version, or another copy of Ghost has
/// just written it and is about to start it.
const LEFT_ALONE_FOR: Duration = Duration::from_secs(60 * 60);

/// Removes what earlier updates left in `temp`. Only what the updater writes is touched: the one
/// file it puts in a folder of its own, by its exact name, and then the folder, if nothing else is
/// in it. What cannot be removed, as an installer that still runs, stays until the next time.
pub fn remove(temp: &Path, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(temp) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(installer) = name.to_str().and_then(installer) else {
            continue;
        };
        // Not followed: a link by such a name is not the updater's.
        let old = entry.metadata().is_ok_and(|folder| {
            folder.is_dir()
                && folder.modified().is_ok_and(|at| {
                    now.duration_since(at)
                        .is_ok_and(|age| age >= LEFT_ALONE_FOR)
                })
        });
        if !old {
            continue;
        }
        let folder = entry.path();
        let _ = std::fs::remove_file(folder.join(installer));
        match std::fs::remove_dir(&folder) {
            Ok(()) => tracing::info!(folder = ?name, "removed an earlier update's installer"),
            Err(error) => {
                tracing::debug!(%error, folder = ?name, "an earlier update's installer stays")
            }
        }
    }
}

/// The installer in a folder the updater made: `Ghost-0.30.2-installer.exe` in
/// `Ghost-0.30.2-updater-Ab12Cd`. Nothing for any other name.
fn installer(folder: &str) -> Option<String> {
    let (release, random) = folder.rsplit_once("-updater-")?;
    let (name, version) = release.split_once('-')?;
    let numbers: Vec<_> = version.split('.').collect();
    let whole = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    (NAMES.contains(&name)
        && numbers.len() == 3
        && numbers.into_iter().all(whole)
        && random.len() == 6
        && random.bytes().all(|byte| byte.is_ascii_alphanumeric()))
    .then(|| format!("{release}-installer.exe"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: Duration = Duration::from_secs(60 * 60);

    /// A folder among the temporary files, with these files in it.
    fn left(temp: &Path, folder: &str, files: &[&str]) {
        std::fs::create_dir(temp.join(folder)).unwrap();
        for file in files {
            std::fs::write(temp.join(folder).join(file), "MZ").unwrap();
        }
    }

    /// Everything there, folders and what they hold, by name.
    fn there(temp: &Path) -> Vec<String> {
        let mut found = Vec::new();
        for entry in std::fs::read_dir(temp).unwrap().flatten() {
            let name = entry.file_name().into_string().unwrap();
            if entry.file_type().unwrap().is_dir() {
                for file in std::fs::read_dir(entry.path()).unwrap().flatten() {
                    found.push(format!("{name}/{}", file.file_name().to_str().unwrap()));
                }
            }
            found.push(name);
        }
        found.sort();
        found
    }

    #[test]
    fn the_installers_of_earlier_updates_go_under_every_name_ghost_had() {
        let temp = tempfile::tempdir().unwrap();
        left(
            temp.path(),
            "Ghost-0.30.1-updater-Ab12Cd",
            &["Ghost-0.30.1-installer.exe"],
        );
        left(
            temp.path(),
            "o7-0.8.2-updater-CDbL2M",
            &["o7-0.8.2-installer.exe"],
        );
        left(
            temp.path(),
            "auracode-0.1.1630-updater-GlqRhO",
            &["auracode-0.1.1630-installer.exe"],
        );
        // Windows took the installer itself and left its folder.
        left(temp.path(), "Ghost-0.22.0-updater-Zr6XYL", &[]);

        remove(temp.path(), SystemTime::now() + HOUR);

        assert_eq!(there(temp.path()), Vec::<String>::new());
    }

    #[test]
    fn one_from_the_last_hour_stays() {
        let temp = tempfile::tempdir().unwrap();
        left(
            temp.path(),
            "Ghost-0.30.2-updater-Ab12Cd",
            &["Ghost-0.30.2-installer.exe"],
        );
        let before = there(temp.path());

        remove(temp.path(), SystemTime::now() + HOUR / 2);
        // A clock that was put back: it is from the future.
        remove(temp.path(), SystemTime::now() - 10 * HOUR);

        assert_eq!(there(temp.path()), before);
    }

    #[test]
    fn what_the_updater_did_not_write_stays() {
        let temp = tempfile::tempdir().unwrap();
        for (folder, file) in [
            ("Ghost-0.30.1-updater-Ab12C", "Ghost-0.30.1-installer.exe"),
            ("Ghost-0.30.1-updater-Ab12Cd7", "Ghost-0.30.1-installer.exe"),
            ("Ghost-0.30.1-updater-Ab-2Cd", "Ghost-0.30.1-installer.exe"),
            ("Ghost-0.30-updater-Ab12Cd", "Ghost-0.30-installer.exe"),
            ("Ghost-0.30.x-updater-Ab12Cd", "Ghost-0.30.x-installer.exe"),
            ("Ghost-0.30.-updater-Ab12Cd", "Ghost-0.30.-installer.exe"),
            ("Ghost-0.30.1-backup-Ab12Cd", "Ghost-0.30.1-installer.exe"),
            ("Ghost-updater-Ab12Cd", "Ghost-installer.exe"),
            (
                "Ghostly-0.30.1-updater-Ab12Cd",
                "Ghostly-0.30.1-installer.exe",
            ),
            (
                "My-Ghost-0.30.1-updater-Ab12Cd",
                "My-Ghost-0.30.1-installer.exe",
            ),
        ] {
            left(temp.path(), folder, &[file]);
        }
        std::fs::write(temp.path().join("Ghost-0.30.1-updater-Ab12Ce"), "a file").unwrap();
        std::fs::write(temp.path().join("Ghost-0.30.1-installer.exe"), "MZ").unwrap();
        let before = there(temp.path());

        remove(temp.path(), SystemTime::now() + HOUR);
        assert_eq!(there(temp.path()), before);

        // A folder of the updater's that holds something else by now keeps that.
        left(
            temp.path(),
            "Ghost-0.30.1-updater-Ab12Cf",
            &["Ghost-0.30.1-installer.exe", "notes.txt"],
        );
        remove(temp.path(), SystemTime::now() + HOUR);
        let mut after = before;
        after.push("Ghost-0.30.1-updater-Ab12Cf".into());
        after.push("Ghost-0.30.1-updater-Ab12Cf/notes.txt".into());
        after.sort();
        assert_eq!(there(temp.path()), after);
    }

    #[test]
    fn a_link_by_such_a_name_is_not_followed() {
        let temp = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let installer = elsewhere.path().join("Ghost-0.30.1-installer.exe");
        std::fs::write(&installer, "MZ").unwrap();
        let link = temp.path().join("Ghost-0.30.1-updater-Ab12Cd");
        #[cfg(unix)]
        std::os::unix::fs::symlink(elsewhere.path(), &link).unwrap();
        #[cfg(windows)]
        assert!(
            // A junction, which needs no rights of its own.
            std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .args([&link, elsewhere.path()])
                .output()
                .unwrap()
                .status
                .success()
        );

        remove(temp.path(), SystemTime::now() + HOUR);

        assert!(installer.exists(), "the link's target was emptied");
        assert!(std::fs::symlink_metadata(&link).is_ok(), "the link is gone");
    }

    /// A program that runs cannot be deleted on Windows, and neither can a file nobody else may open.
    #[cfg(windows)]
    #[test]
    fn an_installer_that_still_runs_stays_until_the_next_time() {
        use std::os::windows::fs::OpenOptionsExt;

        let temp = tempfile::tempdir().unwrap();
        left(
            temp.path(),
            "Ghost-0.30.1-updater-Ab12Cd",
            &["Ghost-0.30.1-installer.exe"],
        );
        let before = there(temp.path());
        let running = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(
                temp.path()
                    .join("Ghost-0.30.1-updater-Ab12Cd/Ghost-0.30.1-installer.exe"),
            )
            .unwrap();

        remove(temp.path(), SystemTime::now() + HOUR);
        assert_eq!(there(temp.path()), before);

        drop(running);
        remove(temp.path(), SystemTime::now() + HOUR);
        assert_eq!(there(temp.path()), Vec::<String>::new());
    }

    #[test]
    fn a_folder_that_is_not_there_is_no_matter() {
        let temp = tempfile::tempdir().unwrap();
        remove(&temp.path().join("gone"), SystemTime::now());
    }
}
