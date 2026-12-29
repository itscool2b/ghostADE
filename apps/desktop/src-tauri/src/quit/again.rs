//! Ghost opens again once it has closed: after an update, and when somebody opened it once more
//! while it was closing for good, when no window was left to show them.
//!
//! A copy that ends leaves a note in its data folder for the one that comes after it. Windows'
//! installer starts the new version with this copy's arguments, and so do reopen.rs on a Mac and
//! Tauri's restart on Linux, so a copy that opened at sign-in (`--background`, login_start.rs) came
//! back hidden in the tray after every update and had to be opened by hand (owner,
//! 30 November 2026: "it updates, yeah, but then I have to click the app again"). The note says
//! that the person asked for Ghost a moment ago, so it opens its window.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager as _};

use crate::state::AppState;

const NOTE: &str = "update-restart.json";
/// A start this long after the note was left is not the one it is for: a start at sign-in the next
/// morning stays in the tray as it should.
pub(super) const WITHIN: u64 = 15 * 60;

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Restart {
    /// Seconds since 1970 when the note was left.
    at: u64,
    /// The version that left it.
    from: String,
}

/// Closes this copy and opens Ghost again, in its window. Everything has stopped already.
pub fn restart(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.quit.finish();
    }
    mark(app);
    super::host::ends_for_sure(0);
    // On a Mac the next copy opens once this one is gone, or the Dock has two of them.
    #[cfg(target_os = "macos")]
    match crate::reopen::once_gone(app) {
        Ok(()) => return app.exit(0),
        Err(error) => tracing::warn!(%error, "opening the next copy beside this one"),
    }
    app.request_restart();
}

/// Leaves the note: whichever copy starts next, within a few minutes, opens its window.
pub fn mark(app: &AppHandle) {
    if let Some(dir) = data_dir(app) {
        leave_note(&dir, now_secs(), &app.package_info().version.to_string());
    }
}

/// Takes the note back: nothing opens after all.
pub fn forget(app: &AppHandle) {
    if let Some(dir) = data_dir(app) {
        let _ = std::fs::remove_file(dir.join(NOTE));
    }
}

/// Whether this start is the one somebody asked for a moment ago, so its window opens even when it
/// was started in the background. The note is read once and removed, whatever it says.
pub fn opens_its_window(dir: &Path) -> bool {
    noted(dir, now_secs())
}

fn data_dir(app: &AppHandle) -> Option<PathBuf> {
    app.try_state::<AppState>()?
        .data_dir()
        .map(Path::to_path_buf)
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

pub(super) fn leave_note(dir: &Path, at: u64, from: &str) {
    let note = Restart {
        at,
        from: from.to_owned(),
    };
    let written = serde_json::to_vec(&note)
        .map_err(std::io::Error::other)
        .and_then(|bytes| std::fs::write(dir.join(NOTE), bytes));
    if let Err(error) = written {
        tracing::warn!(%error, "could not leave the restart's note; the next copy may open hidden");
    }
}

pub(super) fn noted(dir: &Path, now: u64) -> bool {
    let path = dir.join(NOTE);
    let Ok(bytes) = std::fs::read(&path) else {
        return false;
    };
    let _ = std::fs::remove_file(&path);
    let Ok(note) = serde_json::from_slice::<Restart>(&bytes) else {
        return false;
    };
    // A note from the future beyond a little clock drift is not believed either.
    let recent = note.at <= now.saturating_add(60) && now.saturating_sub(note.at) <= WITHIN;
    if recent {
        tracing::info!(from = %note.from, "opened again");
    }
    recent
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_next_copy_opens_its_window_once_and_only_soon_after() {
        let dir = tempfile::tempdir().unwrap();
        let note = dir.path().join(NOTE);
        // No note: an ordinary start.
        assert!(!noted(dir.path(), 1_000));
        // A note from a moment ago is this start's, and is used up.
        leave_note(dir.path(), 1_000, "0.16.1");
        assert!(note.exists());
        assert!(noted(dir.path(), 1_030));
        assert!(!note.exists());
        assert!(!noted(dir.path(), 1_031), "read once");
        // At the edge of the window, and past it.
        leave_note(dir.path(), 1_000, "0.16.1");
        assert!(noted(dir.path(), 1_000 + WITHIN));
        leave_note(dir.path(), 1_000, "0.16.1");
        assert!(!noted(dir.path(), 1_001 + WITHIN));
        assert!(!note.exists(), "an old note goes too");
        // A note from well in the future, or one that makes no sense, is not believed.
        leave_note(dir.path(), 10_000, "0.16.1");
        assert!(!noted(dir.path(), 1_000));
        std::fs::write(&note, b"not json").unwrap();
        assert!(!noted(dir.path(), 1_000));
        assert!(!note.exists());
        // A little clock drift is fine.
        leave_note(dir.path(), 1_050, "0.16.1");
        assert!(noted(dir.path(), 1_000));
    }
}
