//! `ghost --icons-changed`: has Windows draw Ghost's icon anew, and exits.
//!
//! Windows remembers a program's icon by the path of its file, and an update keeps the path: after
//! the one to 0.30.0, the first with the light blue ghost, the taskbar went on showing the earlier
//! icon until the next sign-in, and the desktop's shortcut for longer. Two notices change that
//! (measured on fresh machines, 28 December 2026):
//!
//! - `SHCNE_ASSOCCHANGED` empties that memory, and the desktop and every new button read the icon
//!   again. It does so only from a program built for the system's own width. From a 32-bit one, as
//!   every NSIS installer is, Windows takes the same call and changes nothing.
//! - A button pinned to the taskbar keeps what it has drawn through that. `SHCNE_UPDATEITEM` about
//!   its own shortcut draws it anew.
//!
//! So the installer sends neither. Its last step runs the Ghost it has just installed with
//! [`ICONS_FLAG`] (`windows/hooks.nsh`, `NSIS_HOOK_POSTINSTALL`), before Ghost itself opens.

use std::ffi::{OsStr, OsString};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

/// The argument that selects this mode.
pub const ICONS_FLAG: &str = "--icons-changed";

/// Where Windows keeps the shortcuts behind the taskbar's pinned buttons, under `%APPDATA%`.
const PINNED: &str = r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar";

/// Tells Windows, when the process was started for that. Answers whether it was: any other launch
/// goes on to start the app.
pub fn run_from_args() -> bool {
    let asked = asks(std::env::args_os().skip(1));
    if asked {
        tell_windows(&own_pins());
    }
    asked
}

/// Whether the arguments (without the program's own) begin with [`ICONS_FLAG`].
fn asks(mut args: impl Iterator<Item = OsString>) -> bool {
    args.next().as_deref() == Some(OsStr::new(ICONS_FLAG))
}

/// The pinned buttons that open this program. None when Windows does not say where they are.
fn own_pins() -> Vec<PathBuf> {
    let program = std::env::current_exe()
        .ok()
        .and_then(|path| Some(path.file_name()?.to_str()?.to_owned()));
    match (std::env::var_os("APPDATA"), program) {
        (Some(roaming), Some(program)) => pins(&Path::new(&roaming).join(PINNED), &program),
        _ => Vec::new(),
    }
}

/// The shortcuts in `folder` to a program of that name. What they are called themselves says
/// nothing: one pinned while the app was o7 opens Ghost and is still `o7.lnk`.
fn pins(folder: &Path, program: &str) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut pins: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|end| end.eq_ignore_ascii_case("lnk"))
        })
        .filter(|path| std::fs::read(path).is_ok_and(|link| names(&link, program)))
        .collect();
    pins.sort();
    pins
}

/// Whether a shortcut's file names `program`: it has its target's path in it as text, with one
/// byte or two to a letter.
fn names(link: &[u8], program: &str) -> bool {
    let wide: Vec<u8> = program.encode_utf16().flat_map(u16::to_le_bytes).collect();
    [program.as_bytes(), &wide].into_iter().any(|name| {
        link.windows(name.len().max(1))
            .any(|part| part.eq_ignore_ascii_case(name))
    })
}

/// Each notice returns once Explorer has taken it, so the window that opens next finds the new
/// icon. Windows bounds the wait itself: 5 seconds, measured with an Explorer that stood still.
#[allow(unsafe_code)]
fn tell_windows(pins: &[PathBuf]) {
    use windows_sys::Win32::UI::Shell::{
        SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM, SHCNF_FLUSH, SHCNF_PATHW, SHChangeNotify,
    };
    // SAFETY: this notice is about no item, and both of its pointers are to be null.
    unsafe {
        SHChangeNotify(
            SHCNE_ASSOCCHANGED.cast_signed(),
            SHCNF_FLUSH,
            std::ptr::null(),
            std::ptr::null(),
        );
    }
    for pin in pins {
        let path: Vec<u16> = pin.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: the item is a path, as SHCNF_PATHW says, ends in a null and outlives the call.
        unsafe {
            SHChangeNotify(
                SHCNE_UPDATEITEM.cast_signed(),
                SHCNF_PATHW | SHCNF_FLUSH,
                path.as_ptr().cast(),
                std::ptr::null(),
            );
        }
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

    #[test]
    fn finds_the_pinned_buttons_that_open_this_program() {
        let folder = tempfile::tempdir().unwrap();
        let write = |name: &str, bytes: &[u8]| {
            let path = folder.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        };
        let wide = |text: &str| -> Vec<u8> {
            // An odd byte before it: a shortcut keeps its texts wherever they fall.
            [
                vec![7],
                text.encode_utf16().flat_map(u16::to_le_bytes).collect(),
            ]
            .concat()
        };
        let ours = write(
            "Ghost.lnk",
            &wide(r"C:\Users\Zoë\AppData\Local\Ghost\Ghost.EXE"),
        );
        let earlier = write("o7.LNK", br"C:\Users\me\AppData\Local\Ghost\ghost.exe");
        write(
            "Steam.lnk",
            &wide(r"C:\Program Files (x86)\Steam\steam.exe"),
        );
        write("empty.lnk", b"");
        write("desktop.ini", br"C:\Users\me\AppData\Local\Ghost\ghost.exe");
        assert_eq!(pins(folder.path(), "ghost.exe"), [ours, earlier]);
        assert_eq!(
            pins(&folder.path().join("none"), "ghost.exe"),
            [] as [PathBuf; 0]
        );
    }
}
