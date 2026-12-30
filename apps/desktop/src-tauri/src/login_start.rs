//! Opening Ghost when the person signs in to the computer (Settings > Remote access), so a phone or
//! a bot can reach it after a restart without anyone opening it by hand. Off unless the person
//! turns it on.
//!
//! The operating system's own record is the only one: a value under Windows' `Run` key, a launch
//! agent on macOS, an autostart entry on Linux. Ghost keeps no copy, so a start turned off elsewhere
//! (Windows' Startup apps, a removed file) reads as off here, and an entry that opens another
//! copy of Ghost (an older install somewhere else) is not this one's. The start passes
//! [`BACKGROUND_ARG`]: the window stays hidden until the tray icon, the Dock or another launch
//! opens it.
//!
//! A development build keeps an entry of its own under another name, so trying it never touches
//! the installed app's. A launch with its own data folder (`GHOST_DATA_DIR`) cannot have one: the
//! start at sign-in would open the usual folder instead.
//!
//! This was added while the app was o7 (19 to 26 November 2026), so a start turned on then is
//! recorded under that name and starts that program. [`carry_earlier`] moves it to this name the
//! first time the renamed app starts.
//!
//! Deleting all of Ghost's data takes the start along, under both names: what is a file by
//! ghost-core's list (`uninstall::Targets`), what is in Windows' registry by [`forget`].
//! Where nobody deleted anything and the program is gone, the system opens nothing and says
//! nothing: Windows and macOS skip a program they cannot find, and the Linux entry names it in
//! `TryExec` for that.

use std::path::{Path, PathBuf};

use ghost_core::uninstall::RUN_VALUES;
use serde::Serialize;
use specta::Type;
use tauri::State;

use crate::{
    error::{AppError, AppErrorCode},
    state::AppState,
};

/// What a start at sign-in passes, so the window stays hidden.
pub const BACKGROUND_ARG: &str = "--background";

/// The entry's name: the installed app's, or a development build's own.
const NAME: &str = if cfg!(debug_assertions) {
    "Ghost (development)"
} else {
    RUN_VALUES[0]
};

/// Whether this launch asked to start in the background. `args` are the program's, its own
/// path first.
pub fn in_background(args: &[String]) -> bool {
    args.iter().skip(1).any(|arg| arg == BACKGROUND_ARG)
}

/// Whether Windows' shell started this process, as it starts the entries under the `Run` key at
/// sign-in. An update's installer starts the new version itself, with the old one's arguments,
/// `--background` included, so a start in the background by anything but Explorer is the restart
/// of an update the person just installed, and it opens its window. This matters most for an
/// update installed by a version from before the restart note (`quit::opens_its_window`).
/// Not knowing reads as the shell: the window stays hidden, as it did before.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn started_by_shell() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    // SAFETY: one snapshot of the process list, walked with a properly sized entry the calls fill
    // in, and closed before returning.
    let processes = unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return true;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Vec::new();
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            let name = &entry.szExeFile;
            let end = name
                .iter()
                .position(|&unit| unit == 0)
                .unwrap_or(name.len());
            found.push((
                entry.th32ProcessID,
                entry.th32ParentProcessID,
                String::from_utf16_lossy(&name[..end]),
            ));
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
        found
    };
    parent_is_shell(&processes, std::process::id())
}

#[cfg(not(windows))]
pub fn started_by_shell() -> bool {
    true
}

/// Whether `pid`'s parent among `processes` (id, parent id, program) is Explorer. A parent that has
/// gone, as an installer goes once it has started the new version, is not.
#[cfg_attr(not(windows), allow(dead_code))]
fn parent_is_shell(processes: &[(u32, u32, String)], pid: u32) -> bool {
    let Some(&(_, parent, _)) = processes.iter().find(|(id, _, _)| *id == pid) else {
        return true;
    };
    processes
        .iter()
        .find(|(id, _, _)| *id == parent)
        .is_some_and(|(_, _, program)| program.eq_ignore_ascii_case("explorer.exe"))
}

/// Whether this copy of Ghost opens when the person signs in, for Settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct LoginStart {
    pub on: bool,
    /// Why it cannot be switched in this copy, when it cannot.
    pub unavailable: Option<String>,
}

#[tauri::command(async)]
#[specta::specta]
pub fn login_start_status(state: State<'_, AppState>) -> LoginStart {
    status(&state)
}

/// Opens this copy of Ghost at sign-in, in the background, or stops.
#[tauri::command(async)]
#[specta::specta]
pub fn login_start_set(state: State<'_, AppState>, on: bool) -> Result<LoginStart, AppError> {
    if let Some(reason) = unavailable(&state) {
        return Err(AppError::invalid_argument(reason));
    }
    let failed = |error: std::io::Error| {
        tracing::warn!(%error, on, "could not change the start at sign-in");
        AppError::new(
            AppErrorCode::StorageUnavailable,
            format!("The system did not take the change: {error}"),
        )
    };
    platform::set(on, &program().map_err(failed)?).map_err(failed)?;
    Ok(status(&state))
}

fn status(state: &AppState) -> LoginStart {
    let unavailable = unavailable(state);
    LoginStart {
        on: unavailable.is_none() && program().is_ok_and(|program| platform::enabled(&program)),
        unavailable,
    }
}

fn unavailable(state: &AppState) -> Option<String> {
    if state.launch.is_smoke() {
        return Some("Not in a test run.".into());
    }
    if state.launch.names_data_dir {
        return Some(
            "This copy of Ghost opens a data folder of its own, which a start at sign-in would not."
                .into(),
        );
    }
    if !cfg!(any(windows, target_os = "macos", target_os = "linux")) {
        return Some("Not on this system.".into());
    }
    None
}

/// The program a start at sign-in runs: this one, or on Linux the AppImage it came from (the
/// program itself is inside the image, at a place that changes every run).
pub(crate) fn program() -> std::io::Result<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(image) = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|image| image.is_absolute())
    {
        return Ok(image);
    }
    std::env::current_exe()
}

/// Carries a start at sign-in over from the app's earlier name, once. That entry starts the
/// earlier program, which the update replaced, so left alone it would open nothing while Settings
/// showed the start as off. An earlier entry whose program is gone, or is this very program, was
/// this copy's: it is removed, and this copy's entry is made in its place unless the person had
/// switched it off in the system's own list. An entry whose program is still there belongs to
/// another copy and is left as it is.
pub fn carry_earlier() {
    if let Ok(program) = program() {
        platform::carry(&program);
    }
}

/// What opens the installed app at sign-in and is no file, by where a person finds it: values in
/// Windows' registry. A development build's own is not listed. For the review before everything
/// is deleted.
pub fn recorded() -> Vec<String> {
    #[cfg(windows)]
    return platform::recorded();
    #[cfg(not(windows))]
    Vec::new()
}

/// Removes what [`recorded`] lists; what could not be removed comes back with the reason.
pub fn forget() -> Vec<(String, std::io::Result<()>)> {
    #[cfg(windows)]
    return platform::forget();
    #[cfg(not(windows))]
    Vec::new()
}

/// Whether an earlier entry that starts `named` was this copy's: that program is gone, or is
/// `program` itself (Windows' paths ignore case).
#[cfg_attr(
    not(any(windows, target_os = "macos", target_os = "linux")),
    allow(dead_code)
)]
fn replaced(named: &Path, program: &Path) -> bool {
    let same = if cfg!(windows) {
        named.to_string_lossy().to_lowercase() == program.to_string_lossy().to_lowercase()
    } else {
        named == program
    };
    same || !named.exists()
}

fn unwritable() -> std::io::Error {
    std::io::Error::other("the program's path has characters a start at sign-in cannot hold")
}

/// The command under Windows' `Run` key.
#[cfg_attr(not(windows), allow(dead_code))]
fn windows_command(program: &Path) -> std::io::Result<String> {
    let path = program.to_str().filter(|path| !path.contains('"'));
    let path = path.ok_or_else(unwritable)?;
    Ok(format!("\"{path}\" {BACKGROUND_ARG}"))
}

/// The program a `Run` command starts: its first word, quoted or not.
#[cfg_attr(not(windows), allow(dead_code))]
fn run_program(command: &str) -> &str {
    let command = command.trim_start();
    match command.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or_default(),
        None => command.split(' ').next().unwrap_or_default(),
    }
}

/// Whether a `Run` command starts `program`. Windows' paths ignore case.
#[cfg_attr(not(windows), allow(dead_code))]
fn starts(command: &str, program: &Path) -> bool {
    program
        .to_str()
        .is_some_and(|program| run_program(command).to_lowercase() == program.to_lowercase())
}

/// Whether a `Run` command is one [`windows_command`] made, for any copy of the app: another
/// program may be called Ghost as well.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_start(command: &str) -> bool {
    command.trim_start().starts_with('"') && command.trim_end().ends_with(BACKGROUND_ARG)
}

/// A macOS launch agent that opens `program` at sign-in.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn launch_agent(label: &str, program: &Path) -> std::io::Result<String> {
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{}</string>
	<key>ProgramArguments</key>
	<array>
		{}
		<string>{BACKGROUND_ARG}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>ProcessType</key>
	<string>Interactive</string>
</dict>
</plist>
"#,
        xml(label),
        plist_program(program)?
    ))
}

/// The line of a launch agent that names the program, which also tells it is this copy's.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn plist_program(program: &Path) -> std::io::Result<String> {
    let path = program
        .to_str()
        .filter(|path| !path.chars().any(char::is_control));
    Ok(format!(
        "<string>{}</string>",
        xml(path.ok_or_else(unwritable)?)
    ))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// An XDG autostart entry that opens `program` at sign-in. A desktop passes over it in silence
/// once the program is gone (`TryExec`): a removed package never touches this file, which is in
/// the person's home, and a deleted AppImage has nothing that could.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_entry(program: &Path) -> std::io::Result<String> {
    let exec = desktop_exec(program)?;
    // Not quoted like `Exec`: only the file's own escaping, which doubles a backslash. systemd
    // drops a space at the end and would look for another file, so such a path goes without.
    let there = program.to_string_lossy().replace('\\', "\\\\");
    let there = if there.ends_with(' ') {
        String::new()
    } else {
        format!("TryExec={there}\n")
    };
    Ok(format!(
        "[Desktop Entry]\nType=Application\nName={NAME}\nComment=Opens Ghost in the background when you sign in\n{there}Exec={exec}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
    ))
}

/// The entry's `Exec` value: the program quoted as the Desktop Entry Specification asks. Inside
/// quotes `"`, `` ` ``, `$` and `\` take a backslash, and the file's own escaping doubles every
/// backslash again; `%` starts a field code, so it is doubled.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_exec(program: &Path) -> std::io::Result<String> {
    let path = program
        .to_str()
        .filter(|path| !path.chars().any(char::is_control));
    let mut quoted = String::from("\"");
    for c in path.ok_or_else(unwritable)?.chars() {
        match c {
            '"' | '`' | '$' => {
                quoted.push_str("\\\\");
                quoted.push(c);
            }
            '\\' => quoted.push_str("\\\\\\\\"),
            '%' => quoted.push_str("%%"),
            c => quoted.push(c),
        }
    }
    quoted.push('"');
    Ok(format!("{quoted} {BACKGROUND_ARG}"))
}

/// The program a launch agent made by [`launch_agent`] starts: the first of its arguments.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn agent_program(text: &str) -> Option<PathBuf> {
    let arguments = text.split_once("<array>")?.1;
    let program = arguments
        .split_once("<string>")?
        .1
        .split_once("</string>")?
        .0;
    Some(PathBuf::from(
        program
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&"),
    ))
}

/// The program an `Exec` value made by [`desktop_exec`] starts, its quoting undone. `None` for a
/// value quoted any other way: it is not one this app wrote.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn exec_program(exec: &str) -> Option<PathBuf> {
    let mut chars = exec.trim().strip_prefix('"')?.chars();
    let mut path = String::new();
    loop {
        match chars.next()? {
            '"' => return Some(PathBuf::from(path)),
            // The file's own escaping doubles every backslash: two stand before a quoted
            // character, four are one backslash of the path.
            '\\' => {
                if chars.next()? != '\\' {
                    return None;
                }
                match chars.next()? {
                    c @ ('"' | '`' | '$') => path.push(c),
                    '\\' if chars.next()? == '\\' => path.push('\\'),
                    _ => return None,
                }
            }
            '%' => {
                if chars.next()? != '%' {
                    return None;
                }
                path.push('%');
            }
            c => path.push(c),
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::path::Path;

    use ghost_core::uninstall::RUN_VALUES;
    use windows_registry::{CURRENT_USER, Key};

    pub(super) const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// Windows' Startup apps switch for each `Run` value: an odd first byte when the person turned
    /// the start off there. A missing one is on.
    pub(super) const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    /// The value's name while the app was o7 (see the module docs).
    pub(super) const EARLIER_NAME: &str = if cfg!(debug_assertions) {
        "o7 (development)"
    } else {
        RUN_VALUES[1]
    };

    pub fn enabled(program: &Path) -> bool {
        enabled_in(CURRENT_USER, program)
    }

    pub fn set(on: bool, program: &Path) -> std::io::Result<()> {
        set_in(CURRENT_USER, on, program)
    }

    /// See [`super::carry_earlier`].
    pub fn carry(program: &Path) {
        carry_in(CURRENT_USER, program);
    }

    /// See [`super::recorded`].
    pub fn recorded() -> Vec<String> {
        recorded_in(CURRENT_USER)
    }

    /// See [`super::forget`].
    pub fn forget() -> Vec<(String, std::io::Result<()>)> {
        forget_in(CURRENT_USER)
    }

    /// The command of the `Run` value `name`, where there is one.
    fn command(user: &Key, name: &str) -> Option<String> {
        user.open(RUN).and_then(|key| key.get_string(name)).ok()
    }

    pub(super) fn enabled_in(user: &Key, program: &Path) -> bool {
        command(user, super::NAME).is_some_and(|command| super::starts(&command, program))
            && !switched_off(user, super::NAME)
    }

    /// Whether Windows' Startup apps switched the `Run` value `name` off.
    fn switched_off(user: &Key, name: &str) -> bool {
        user.open(APPROVED)
            .and_then(|key| key.get_value(name))
            .is_ok_and(|value| value.first().is_some_and(|byte| byte & 1 == 1))
    }

    pub(super) fn set_in(user: &Key, on: bool, program: &Path) -> std::io::Result<()> {
        if on {
            let command = super::windows_command(program)?;
            user.create(RUN)
                .and_then(|key| key.set_string(super::NAME, command))
                .map_err(io)?;
        } else {
            remove(user, RUN, super::NAME)?;
        }
        // Turned on here after Startup apps turned it off: on again. Turned off: nothing left.
        remove(user, APPROVED, super::NAME)
    }

    pub(super) fn carry_in(user: &Key, program: &Path) {
        let Some(earlier) = command(user, EARLIER_NAME) else {
            return;
        };
        if !super::replaced(Path::new(super::run_program(&earlier)), program) {
            return;
        }
        let mine = command(user, super::NAME).is_some();
        if !mine && !switched_off(user, EARLIER_NAME) {
            let _ = set_in(user, true, program);
        }
        let _ = remove(user, RUN, EARLIER_NAME);
        let _ = remove(user, APPROVED, EARLIER_NAME);
    }

    pub(super) fn recorded_in(user: &Key) -> Vec<String> {
        RUN_VALUES
            .into_iter()
            .filter(|name| command(user, name).is_some_and(|command| super::is_start(&command)))
            .map(|name| format!(r"HKCU\{RUN}\{name}"))
            .collect()
    }

    pub(super) fn forget_in(user: &Key) -> Vec<(String, std::io::Result<()>)> {
        let mut gone = Vec::new();
        for name in RUN_VALUES {
            match command(user, name) {
                Some(command) if !super::is_start(&command) => continue,
                Some(_) => gone.push((format!(r"HKCU\{RUN}\{name}"), remove(user, RUN, name))),
                None => {}
            }
            // Windows' own switch for it, which means nothing without it.
            let _ = remove(user, APPROVED, name);
        }
        gone
    }

    fn remove(user: &Key, path: &str, name: &str) -> std::io::Result<()> {
        let removed = user
            .options()
            .read()
            .write()
            .open(path)
            .and_then(|key| key.remove_value(name));
        match removed {
            Ok(()) => Ok(()),
            // ERROR_FILE_NOT_FOUND: no such key or value, so nothing to remove.
            Err(error) if error.code().0 == 0x8007_0002_u32 as i32 => Ok(()),
            Err(error) => Err(io(error)),
        }
    }

    fn io(error: impl std::fmt::Display) -> std::io::Error {
        std::io::Error::other(error.to_string())
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::path::{Path, PathBuf};

    use ghost_core::uninstall::LAUNCH_AGENTS;

    const LABEL: &str = if cfg!(debug_assertions) {
        "dev.onghost.development.open-at-sign-in"
    } else {
        LAUNCH_AGENTS[0]
    };

    /// The label while the app was o7 (see the module docs).
    const EARLIER_LABEL: &str = if cfg!(debug_assertions) {
        "codes.o7.development.open-at-sign-in"
    } else {
        LAUNCH_AGENTS[1]
    };

    fn file() -> std::io::Result<PathBuf> {
        agent(LABEL)
    }

    fn agent(label: &str) -> std::io::Result<PathBuf> {
        let home = std::env::var_os("HOME")
            .filter(|home| !home.is_empty())
            .ok_or_else(|| std::io::Error::other("there is no home folder"))?;
        Ok(PathBuf::from(home)
            .join("Library/LaunchAgents")
            .join(format!("{label}.plist")))
    }

    /// See [`super::carry_earlier`].
    pub fn carry(program: &Path) {
        let (Ok(earlier), Ok(mine)) = (agent(EARLIER_LABEL), file()) else {
            return;
        };
        let Some(named) = std::fs::read_to_string(&earlier)
            .ok()
            .and_then(|text| super::agent_program(&text))
        else {
            return;
        };
        if !super::replaced(&named, program) {
            return;
        }
        if !mine.exists() {
            let _ = set(true, program);
        }
        let _ = std::fs::remove_file(earlier);
    }

    pub fn enabled(program: &Path) -> bool {
        let (Ok(file), Ok(line)) = (file(), super::plist_program(program)) else {
            return false;
        };
        std::fs::read_to_string(file).is_ok_and(|text| text.contains(&line))
    }

    pub fn set(on: bool, program: &Path) -> std::io::Result<()> {
        let file = file()?;
        if !on {
            return match std::fs::remove_file(&file) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                other => other,
            };
        }
        let text = super::launch_agent(LABEL, program)?;
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder)?;
        }
        std::fs::write(&file, text)
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::path::{Path, PathBuf};

    use ghost_core::uninstall::AUTOSTART_ENTRIES;

    const FILE: &str = if cfg!(debug_assertions) {
        "ghost-development.desktop"
    } else {
        AUTOSTART_ENTRIES[0]
    };

    /// `$XDG_CONFIG_HOME/autostart`, by default `~/.config/autostart`.
    fn folder() -> std::io::Result<PathBuf> {
        if let Some(config) = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|config| config.is_absolute())
        {
            return Ok(config.join("autostart"));
        }
        let home = std::env::var_os("HOME")
            .filter(|home| !home.is_empty())
            .ok_or_else(|| std::io::Error::other("there is no home folder"))?;
        Ok(PathBuf::from(home).join(".config/autostart"))
    }

    pub fn enabled(program: &Path) -> bool {
        folder().is_ok_and(|folder| enabled_in(&folder, program))
    }

    pub fn set(on: bool, program: &Path) -> std::io::Result<()> {
        set_in(&folder()?, on, program)
    }

    /// The file's name while the app was o7 (see the module docs).
    pub(super) const EARLIER_FILE: &str = if cfg!(debug_assertions) {
        "o7-development.desktop"
    } else {
        AUTOSTART_ENTRIES[1]
    };

    /// See [`super::carry_earlier`].
    pub fn carry(program: &Path) {
        if let Ok(folder) = folder() {
            carry_in(&folder, program);
        }
    }

    pub(super) fn carry_in(folder: &Path, program: &Path) {
        let earlier = folder.join(EARLIER_FILE);
        let Ok(text) = std::fs::read_to_string(&earlier) else {
            return;
        };
        let Some(named) = text
            .lines()
            .find_map(|line| line.trim().strip_prefix("Exec="))
            .and_then(super::exec_program)
        else {
            return;
        };
        if !super::replaced(&named, program) {
            return;
        }
        let off = text.lines().any(|line| {
            matches!(
                line.trim(),
                "Hidden=true" | "X-GNOME-Autostart-enabled=false"
            )
        });
        if !off && !folder.join(FILE).exists() {
            let _ = set_in(folder, true, program);
        }
        let _ = std::fs::remove_file(earlier);
    }

    /// An entry of this copy's that the desktop has not been told to skip.
    pub(super) fn enabled_in(folder: &Path, program: &Path) -> bool {
        let (Ok(text), Ok(exec)) = (
            std::fs::read_to_string(folder.join(FILE)),
            super::desktop_exec(program),
        ) else {
            return false;
        };
        let exec = format!("Exec={exec}");
        text.lines().any(|line| line.trim() == exec)
            && !text.lines().any(|line| {
                matches!(
                    line.trim(),
                    "Hidden=true" | "X-GNOME-Autostart-enabled=false"
                )
            })
    }

    pub(super) fn set_in(folder: &Path, on: bool, program: &Path) -> std::io::Result<()> {
        let file = folder.join(FILE);
        if !on {
            return match std::fs::remove_file(&file) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                other => other,
            };
        }
        let text = super::desktop_entry(program)?;
        std::fs::create_dir_all(folder)?;
        std::fs::write(&file, text)
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod platform {
    pub fn enabled(_program: &std::path::Path) -> bool {
        false
    }

    pub fn set(_on: bool, _program: &std::path::Path) -> std::io::Result<()> {
        Err(std::io::Error::other("not on this system"))
    }

    pub fn carry(_program: &std::path::Path) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| (*arg).to_owned()).collect()
    }

    #[test]
    fn a_start_in_the_background_is_asked_for_by_its_argument_only() {
        assert!(in_background(&args(&["Ghost", "--background"])));
        assert!(!in_background(&args(&["Ghost"])));
        assert!(
            !in_background(&args(&["--background"])),
            "the program's own path is not an argument"
        );
    }

    #[test]
    fn only_explorer_starts_ghost_at_sign_in() {
        let processes = |parent: &str| {
            vec![
                (4, 0, "System".to_owned()),
                (100, 4, parent.to_owned()),
                (200, 100, "ghost.exe".to_owned()),
            ]
        };
        // Windows starts the Run key's entries from Explorer.
        assert!(parent_is_shell(&processes("explorer.exe"), 200));
        assert!(parent_is_shell(&processes("EXPLORER.EXE"), 200));
        // An update's installer, or anything else, is not the shell.
        assert!(!parent_is_shell(
            &processes("Ghost_0.17.0_x64-setup.exe"),
            200
        ));
        assert!(!parent_is_shell(&processes("cmd.exe"), 200));
        // An installer that has gone once it started the new version is not either.
        assert!(!parent_is_shell(&[(200, 100, "ghost.exe".to_owned())], 200));
        // This process not in the list: not knowing reads as the shell, hidden as before.
        assert!(parent_is_shell(&processes("cmd.exe"), 999));
    }

    #[test]
    fn the_windows_command_quotes_the_program_and_is_found_again() {
        let program = Path::new(r"C:\Users\Ann Lee\AppData\Local\Ghost\ghost.exe");
        let command = windows_command(program).expect("command");
        assert_eq!(
            command,
            r#""C:\Users\Ann Lee\AppData\Local\Ghost\ghost.exe" --background"#
        );
        assert!(starts(&command, program));
        assert!(starts(
            r#""c:\users\ann lee\appdata\local\Ghost\GHOST.EXE" --background"#,
            program
        ));
        assert!(starts(
            r"C:\ghost\ghost.exe --background",
            Path::new(r"C:\ghost\ghost.exe")
        ));
        assert!(
            !starts(r#""C:\Old\ghost.exe" --background"#, program),
            "another copy's"
        );
        assert!(!starts("", program));
    }

    #[test]
    fn a_launch_agent_names_the_program_escaped() {
        let program = Path::new("/Applications/ghost & co.app/Contents/MacOS/ghost");
        let text = launch_agent("dev.onghost.open-at-sign-in", program).expect("agent");
        assert!(text.contains("<string>dev.onghost.open-at-sign-in</string>"));
        assert!(
            text.contains("<string>/Applications/ghost &amp; co.app/Contents/MacOS/ghost</string>")
        );
        assert!(text.contains(&plist_program(program).expect("line")));
        assert!(text.contains("<string>--background</string>"));
        assert!(text.contains("<key>RunAtLoad</key>\n\t<true/>"));
        assert!(plist_program(Path::new("/tmp/ghost\n")).is_err());
    }

    #[test]
    fn an_autostart_entry_quotes_the_program_as_the_spec_asks() {
        assert_eq!(
            desktop_exec(Path::new("/opt/ghost/ghost")).expect("exec"),
            "\"/opt/ghost/ghost\" --background"
        );
        assert_eq!(
            desktop_exec(Path::new("/home/a/$x \"q\" 100%/ghost\\b")).expect("exec"),
            "\"/home/a/\\\\$x \\\\\"q\\\\\" 100%%/ghost\\\\\\\\b\" --background"
        );
        assert!(desktop_exec(Path::new("/tmp/ghost\nExec=evil")).is_err());
        let entry = desktop_entry(Path::new("/opt/ghost/ghost")).expect("entry");
        assert!(entry.starts_with("[Desktop Entry]\nType=Application\n"));
        assert!(entry.contains("\nExec=\"/opt/ghost/ghost\" --background\n"));
        // What a desktop looks for before it starts anything: the plain path, not a command.
        assert!(entry.contains("\nTryExec=/opt/ghost/ghost\n"));
        let odd = desktop_entry(Path::new("/home/a/$x \"q\" 100%/ghost\\b")).expect("entry");
        assert!(
            odd.contains("\nTryExec=/home/a/$x \"q\" 100%/ghost\\\\b\n"),
            "{odd}"
        );
        let space = desktop_entry(Path::new("/home/a/ghost ")).expect("entry");
        assert!(!space.contains("TryExec") && space.contains("\nExec=\"/home/a/ghost \" "));
    }

    /// A start this file writes and ghost-core did not know would outlive the app.
    #[test]
    fn a_cleanup_finds_what_is_written_here() {
        use ghost_core::uninstall::{
            AUTOSTART_ENTRIES, GitTool, LAUNCH_AGENTS, Os, PlatformDirs, Targets, plan,
        };
        let home = tempfile::tempdir().expect("home");
        let dirs = PlatformDirs {
            home: Some(home.path().to_owned()),
            config: Some(home.path().join(".config")),
            ..PlatformDirs::default()
        };
        let program = Path::new("/home/a/$x \"q\" 100%/ghost\\b");
        let [label, _] = LAUNCH_AGENTS;
        for (os, file, text) in [
            (
                Os::Macos,
                format!("Library/LaunchAgents/{label}.plist"),
                launch_agent(label, program).expect("agent"),
            ),
            (
                Os::Other,
                format!(".config/autostart/{}", AUTOSTART_ENTRIES[0]),
                desktop_entry(program).expect("entry"),
            ),
        ] {
            let file = home.path().join(file);
            std::fs::create_dir_all(file.parent().expect("folder")).expect("folder");
            std::fs::write(&file, text).expect("start");
            let found = plan(&Targets::machine(os, &dirs, None), &GitTool::missing());
            let found: Vec<&Path> = found.items.iter().map(|item| item.path.as_path()).collect();
            assert_eq!(found, [file.as_path()], "{os:?}");
        }
        let program = Path::new(r"C:\Users\Ann Lee\AppData\Local\Ghost\ghost.exe");
        assert!(is_start(&windows_command(program).expect("command")));
    }

    /// The registry of a person there is not: a hive in a file of the test's own, which nothing
    /// else on this computer sees.
    #[cfg(windows)]
    #[allow(unsafe_code)]
    fn somebody(folder: &Path) -> windows_registry::Key {
        let hive = winreg::RegKey::load_app_key(folder.join("user.dat"), true).expect("a hive");
        let handle = hive.raw_handle();
        // The key below closes it, so this one must not.
        std::mem::forget(hive);
        // SAFETY: an open key's handle, which from here on has one owner.
        unsafe { windows_registry::Key::from_raw(handle.cast()) }
    }

    /// The names of the values under `path`.
    #[cfg(windows)]
    fn values(user: &windows_registry::Key, path: &str) -> Vec<String> {
        let mut names: Vec<String> = user
            .open(path)
            .and_then(|key| Ok(key.values()?.map(|(name, _)| name).collect()))
            .unwrap_or_default();
        names.sort();
        names
    }

    /// What Windows' Startup apps writes when a person switches the start `name` off there.
    #[cfg(windows)]
    fn switch_off(user: &windows_registry::Key, name: &str) {
        user.create(platform::APPROVED)
            .and_then(|key| key.set_bytes(name, windows_registry::Type::Bytes, &[3; 12]))
            .expect("switched off");
    }

    #[cfg(windows)]
    #[test]
    fn a_start_in_the_registry_is_written_read_and_removed() {
        let folder = tempfile::tempdir().expect("folder");
        let user = somebody(folder.path());
        let program = Path::new(r"C:\Users\Ann Lee\AppData\Local\Ghost\ghost.exe");
        assert!(!platform::enabled_in(&user, program));
        platform::set_in(&user, false, program).expect("nothing to turn off");
        platform::set_in(&user, true, program).expect("on");
        assert!(platform::enabled_in(&user, program));
        assert!(
            !platform::enabled_in(&user, Path::new(r"D:\Ghost\ghost.exe")),
            "another copy's start is not this one's"
        );
        switch_off(&user, NAME);
        assert!(!platform::enabled_in(&user, program), "off in Windows");
        platform::set_in(&user, true, program).expect("on again");
        assert!(platform::enabled_in(&user, program));
        switch_off(&user, NAME);
        platform::set_in(&user, false, program).expect("off");
        assert!(values(&user, platform::RUN).is_empty());
        assert!(values(&user, platform::APPROVED).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn a_start_in_the_registry_under_the_earlier_name_is_carried_once() {
        let folder = tempfile::tempdir().expect("folder");
        let user = somebody(folder.path());
        let program = folder.path().join("ghost.exe");
        std::fs::write(&program, b"").expect("program");
        let earlier = |command: &str| {
            user.create(platform::RUN)
                .and_then(|key| key.set_string(platform::EARLIER_NAME, command))
                .expect("the earlier start");
        };
        // The earlier start names a program the update removed: this copy takes its place.
        earlier(&windows_command(&folder.path().join("o7.exe")).expect("command"));
        platform::carry_in(&user, &program);
        assert!(platform::enabled_in(&user, &program));
        assert_eq!(values(&user, platform::RUN), [NAME]);
        // Switched off in Windows: removed, and not turned on again.
        platform::set_in(&user, false, &program).expect("off");
        earlier(&windows_command(&folder.path().join("o7.exe")).expect("command"));
        switch_off(&user, platform::EARLIER_NAME);
        platform::carry_in(&user, &program);
        assert!(values(&user, platform::RUN).is_empty());
        assert!(values(&user, platform::APPROVED).is_empty());
        // Another copy's, its program still there, is left as it is.
        let other = folder.path().join("elsewhere.exe");
        std::fs::write(&other, b"").expect("another copy");
        earlier(&windows_command(&other).expect("command"));
        platform::carry_in(&user, &program);
        assert_eq!(values(&user, platform::RUN), [platform::EARLIER_NAME]);
    }

    #[cfg(windows)]
    #[test]
    fn deleting_everything_forgets_the_installed_apps_start_and_no_other() {
        let folder = tempfile::tempdir().expect("folder");
        let user = somebody(folder.path());
        assert!(platform::recorded_in(&user).is_empty() && platform::forget_in(&user).is_empty());
        let run = user.create(platform::RUN).expect("the key");
        for (name, command) in [
            (
                "Ghost",
                r#""C:\Users\a b\AppData\Local\Ghost\ghost.exe" --background"#,
            ),
            (
                "o7",
                r#""C:\Users\a b\AppData\Local\o7\o7.exe" --background"#,
            ),
            (
                "Ghost (development)",
                r#""D:\ghost\target\ghost.exe" --background"#,
            ),
            ("Music", r#""C:\Music\music.exe" --background"#),
        ] {
            run.set_string(name, command).expect("a start");
            switch_off(&user, name);
        }
        let places = ["Ghost", "o7"].map(|name| format!(r"HKCU\{}\{name}", platform::RUN));
        assert_eq!(platform::recorded_in(&user), places);
        let gone = platform::forget_in(&user);
        assert!(gone.iter().all(|(_, removed)| removed.is_ok()), "{gone:?}");
        assert!(gone.iter().map(|(place, _)| place).eq(&places), "{gone:?}");
        let left = ["Ghost (development)", "Music"];
        assert_eq!(values(&user, platform::RUN), left);
        assert_eq!(values(&user, platform::APPROVED), left);
        assert!(platform::recorded_in(&user).is_empty() && platform::forget_in(&user).is_empty());
        // Another program may be called Ghost as well: it and its switch stay.
        run.set_string("Ghost", r"C:\Blog\ghost.exe")
            .expect("a start");
        switch_off(&user, "Ghost");
        assert!(platform::recorded_in(&user).is_empty() && platform::forget_in(&user).is_empty());
        for path in [platform::RUN, platform::APPROVED] {
            assert!(values(&user, path).contains(&"Ghost".to_owned()), "{path}");
        }
    }

    #[test]
    fn the_program_an_entry_starts_is_read_back_from_each_systems_record() {
        for path in [
            "/opt/o7/o7",
            "/home/a/$x \"q\" 100%/o7\\b",
            "/Applications/o7 & co <1>.app/Contents/MacOS/o7",
        ] {
            let program = Path::new(path);
            let exec = desktop_exec(program).expect("exec");
            assert_eq!(exec_program(&exec).as_deref(), Some(program), "{path}");
            let agent = launch_agent("label", program).expect("agent");
            assert_eq!(agent_program(&agent).as_deref(), Some(program), "{path}");
        }
        assert_eq!(
            run_program(r#""C:\Program Files\o7\o7.exe" --background"#),
            r"C:\Program Files\o7\o7.exe"
        );
        assert_eq!(run_program(r"C:\o7\o7.exe --background"), r"C:\o7\o7.exe");
        // A value quoted another way is not one this app wrote.
        assert_eq!(exec_program("/opt/o7/o7 --background"), None);
        assert_eq!(exec_program("\"/opt/o7/a\\b\" --background"), None);
        assert_eq!(agent_program("<plist></plist>"), None);
    }

    #[test]
    fn an_earlier_entry_is_this_copys_when_its_program_is_gone_or_is_this_one() {
        let folder = tempfile::tempdir().expect("folder");
        let here = folder.path().join("ghost");
        std::fs::write(&here, b"").expect("program");
        let earlier = folder.path().join("o7");
        assert!(replaced(&earlier, &here), "the earlier program is gone");
        assert!(replaced(&here, &here), "updated in place under one name");
        std::fs::write(&earlier, b"").expect("another copy");
        assert!(!replaced(&earlier, &here), "another copy, still installed");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_start_turned_on_under_the_earlier_name_is_carried_once() {
        let home = tempfile::tempdir().expect("home");
        let autostart = home.path().join("autostart");
        std::fs::create_dir_all(&autostart).expect("folder");
        let program = home.path().join("ghost");
        std::fs::write(&program, b"").expect("program");
        let earlier = autostart.join(platform::EARLIER_FILE);
        // The earlier entry starts a program the update removed: this copy takes its place.
        let gone = desktop_entry(&home.path().join("o7")).expect("entry");
        std::fs::write(&earlier, &gone).expect("earlier entry");
        platform::carry_in(&autostart, &program);
        assert!(!earlier.exists());
        assert!(platform::enabled_in(&autostart, &program));
        // Switched off in the desktop's own list: removed, and not turned on again.
        platform::set_in(&autostart, false, &program).expect("off");
        std::fs::write(&earlier, format!("{gone}Hidden=true\n")).expect("earlier entry");
        platform::carry_in(&autostart, &program);
        assert!(!earlier.exists());
        assert!(!platform::enabled_in(&autostart, &program));
        // Another copy's entry, its program still there, is left as it is.
        let other = home.path().join("elsewhere");
        std::fs::write(&other, b"").expect("another copy");
        let theirs = desktop_entry(&other).expect("entry");
        std::fs::write(&earlier, &theirs).expect("their entry");
        platform::carry_in(&autostart, &program);
        assert_eq!(std::fs::read_to_string(&earlier).expect("kept"), theirs);
        assert!(!platform::enabled_in(&autostart, &program));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn an_autostart_entry_is_written_read_and_removed() {
        let folder = tempfile::tempdir().expect("folder");
        let autostart = folder.path().join("autostart");
        let program = Path::new("/opt/ghost/ghost");
        assert!(!platform::enabled_in(&autostart, program));
        platform::set_in(&autostart, true, program).expect("on");
        assert!(platform::enabled_in(&autostart, program));
        assert!(
            !platform::enabled_in(&autostart, Path::new("/usr/bin/ghost")),
            "another copy's entry is not this one's"
        );
        let file = std::fs::read_dir(&autostart)
            .expect("listed")
            .next()
            .expect("one")
            .expect("entry")
            .path();
        let text = std::fs::read_to_string(&file).expect("read");
        std::fs::write(&file, format!("{text}Hidden=true\n")).expect("hide");
        assert!(
            !platform::enabled_in(&autostart, program),
            "the desktop was told to skip it"
        );
        platform::set_in(&autostart, false, program).expect("off");
        assert!(!file.exists());
        platform::set_in(&autostart, false, program).expect("off again is fine");
    }
}
