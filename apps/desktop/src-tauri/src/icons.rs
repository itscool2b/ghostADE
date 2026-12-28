//! `ghost --icons-changed`: has Windows read every program's icon anew, and exits.
//!
//! Windows remembers a program's icon by the path of its file, and an update keeps the path: after
//! the one to 0.30.0, the first with the light blue ghost, the taskbar went on showing the earlier
//! icon until the next sign-in, and the desktop's shortcut for longer. One notice empties that
//! memory, `SHCNE_ASSOCCHANGED`, and only from a program built for the system's own width. The same
//! call from a 32-bit program changes nothing, and every NSIS installer is one (measured on fresh
//! machines, 28 December 2026). So the installer does not send it. Its last step runs the Ghost it
//! has just installed with [`ICONS_FLAG`] (`windows/hooks.nsh`, `NSIS_HOOK_POSTINSTALL`), before
//! Ghost itself opens.

use std::ffi::{OsStr, OsString};

/// The argument that selects this mode.
pub const ICONS_FLAG: &str = "--icons-changed";

/// Tells Windows, when the process was started for that. Answers whether it was: any other launch
/// goes on to start the app.
pub fn run_from_args() -> bool {
    let asked = asks(std::env::args_os().skip(1));
    if asked {
        tell_windows();
    }
    asked
}

/// Whether the arguments (without the program's own) begin with [`ICONS_FLAG`].
fn asks(mut args: impl Iterator<Item = OsString>) -> bool {
    args.next().as_deref() == Some(OsStr::new(ICONS_FLAG))
}

/// Returns once Explorer has taken the notice, so the window that opens next has the new icon.
/// Windows bounds the wait itself: 5 seconds, measured with an Explorer that stood still.
#[allow(unsafe_code)]
fn tell_windows() {
    use windows_sys::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_FLUSH, SHChangeNotify};
    // SAFETY: this notice is about no item, and both of its pointers are to be null.
    unsafe {
        SHChangeNotify(
            SHCNE_ASSOCCHANGED.cast_signed(),
            SHCNF_FLUSH,
            std::ptr::null(),
            std::ptr::null(),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(args: &[&str]) -> bool {
        asks(args.iter().map(OsString::from))
    }

    /// The installer waits for this mode to end: a launch that is taken for it opens no app, and
    /// one that is not would keep the installer open for as long as Ghost runs.
    #[test]
    fn only_its_own_argument_selects_the_mode() {
        assert!(asked(&[ICONS_FLAG]));
        assert!(!asked(&[]));
        assert!(!asked(&["--background"]));
        assert!(!asked(&["--background", ICONS_FLAG]));
        assert!(!asked(&["--icons-changed-not"]));
    }
}
