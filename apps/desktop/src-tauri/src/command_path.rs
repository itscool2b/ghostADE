//! Install just the user's opt-in terminal shortcut. Debug copies and private profiles never
//! write the real environment. Deleting a folder of Ghost data must not claim another ghost CLI.

use std::{
    io,
    path::{Path, PathBuf},
};

fn isolated() -> bool {
    crate::launch::LaunchOptions::from_env().own_data_dir
}

pub fn executable() -> io::Result<PathBuf> {
    let app = crate::login_start::program()?;
    #[cfg(windows)]
    {
        let folder = app.parent().ok_or(io::ErrorKind::NotFound)?;
        let command = if cfg!(debug_assertions) {
            folder.join("ghost-command.exe")
        } else {
            folder.join("bin").join("ghost.exe")
        };
        Ok(command)
    }
    #[cfg(not(windows))]
    Ok(app)
}

pub fn found() -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    #[cfg(windows)]
    let names = [
        "ghost.com",
        "ghost.exe",
        "ghost.bat",
        "ghost.cmd",
        "ghost.ps1",
    ];
    #[cfg(not(windows))]
    let names = ["ghost"];
    let first = std::env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .flat_map(|p| names.map(|name| p.join(name)))
        .find(|p| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                p.metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            }
            #[cfg(not(unix))]
            p.is_file()
        })?;
    let command = executable().ok()?;
    if first
        .canonicalize()
        .is_ok_and(|path| command.canonicalize().ok().as_ref() == Some(&path))
    {
        Some(command)
    } else {
        Some(first)
    }
}

/// The CLI still runs by absolute path when the shell does not search the link directory.
pub fn path_hint() -> Option<String> {
    #[cfg(unix)]
    if !isolated() && needs_link() {
        let link = link_path().ok()?;
        if !std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .any(|dir| Some(dir.as_path()) == link.parent())
        {
            return Some("export PATH=\"$PATH:$HOME/.local/bin\"".to_owned());
        }
    }
    None
}

pub fn change(on: bool) -> io::Result<()> {
    if isolated() {
        return Ok(());
    }
    let command = executable()?;
    if on && !command.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "The terminal program is missing. Reinstall Ghost.",
        ));
    }
    #[cfg(windows)]
    windows::change(command.parent().ok_or(io::ErrorKind::NotFound)?, on)?;
    #[cfg(unix)]
    if needs_link() {
        let root = ghost_core::paths::DataRoot::resolve().map_err(io::Error::other)?;
        set_link(
            &link_path()?,
            &root.root().join("terminal-link-owner"),
            &command,
            on,
        )?;
    }
    Ok(())
}

/// Machine-wide cleanup calls this separately from the data it owns, because both the PATH
/// and the user's bin directory are shared with other programs.
pub fn forget() -> Vec<(String, io::Result<()>)> {
    if isolated() {
        return Vec::new();
    }
    #[cfg(unix)]
    if !needs_link() {
        return Vec::new();
    }
    vec![(
        ghost_core::uninstall::TERMINAL_LOCATION.into(),
        change(false),
    )]
}

#[cfg(unix)]
fn needs_link() -> bool {
    cfg!(target_os = "macos")
        || std::env::var_os("APPIMAGE").is_some_and(|v| Path::new(&v).is_absolute())
}

#[cfg(unix)]
fn link_path() -> io::Result<PathBuf> {
    Ok(std::env::home_dir()
        .ok_or(io::ErrorKind::NotFound)?
        .join(ghost_core::uninstall::TERMINAL_LOCATION))
}

#[cfg(unix)]
fn set_link(link: &Path, owner: &Path, command: &Path, on: bool) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::{ffi::OsStrExt, fs::symlink};
    let ours = std::fs::symlink_metadata(owner)
        .is_ok_and(|meta| meta.is_file() && meta.len() <= 32 * 1024)
        && std::fs::read(owner)
            .ok()
            .is_some_and(|raw| raw == command.as_os_str().as_bytes());
    let same = std::fs::read_link(link).ok().as_deref() == Some(command);
    if !on {
        if ours {
            if same {
                std::fs::remove_file(link)?;
            }
            std::fs::remove_file(owner)?;
        }
        return Ok(());
    }
    if same {
        return Ok(());
    }
    std::fs::create_dir_all(link.parent().ok_or(io::ErrorKind::NotFound)?)?;
    // symlink fails when anything already occupies the name, including a dangling link.
    symlink(command, link)?;
    let save = || -> io::Result<()> {
        if ours {
            return Ok(());
        }
        let mut record = std::fs::File::create_new(owner)?;
        if let Err(error) = record.write_all(command.as_os_str().as_bytes()) {
            let _ = std::fs::remove_file(owner);
            return Err(error);
        }
        Ok(())
    };
    if let Err(error) = save() {
        if std::fs::read_link(link).ok().as_deref() == Some(command) {
            let _ = std::fs::remove_file(link);
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(windows)]
mod windows {
    use super::*;
    use windows_registry::{CURRENT_USER, Key, Transaction, Type, Value};

    const MARKER: &str = "TerminalPath";
    const OWNER: &str = r"Software\dev.onghost.desktop";

    /// Reject an ambiguous or malformed value instead of rewriting it in another encoding.
    fn read(key: &Key, name: &str) -> io::Result<Option<Value>> {
        match key.get_value(name) {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.code().0 == 0x8007_0002_u32 as i32 => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub(super) fn change(dir: &Path, on: bool) -> io::Result<()> {
        let bin = dir.to_str().ok_or(io::ErrorKind::InvalidInput)?;
        if !on
            && CURRENT_USER
                .open(OWNER)
                .and_then(|key| key.get_value(MARKER))
                .is_err()
        {
            return Ok(());
        }
        let tx = Transaction::new()?;
        let owner = CURRENT_USER
            .options()
            .read()
            .write()
            .create()
            .transaction(&tx)
            .open(OWNER)?;
        let env = CURRENT_USER
            .options()
            .read()
            .write()
            .create()
            .transaction(&tx)
            .open("Environment")?;
        if edit(&env, &owner, bin, on)? {
            tx.commit()?;
            notify();
        }
        Ok(())
    }

    #[allow(unsafe_code)]
    fn notify() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
        };
        let section: Vec<u16> = "Environment\0".encode_utf16().collect();
        // SAFETY: the message synchronously borrows this live, nul-terminated UTF-16 string.
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                section.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                200,
                std::ptr::null_mut(),
            );
        }
    }

    fn edit(env: &Key, owner: &Key, bin: &str, on: bool) -> io::Result<bool> {
        if bin.is_empty() || bin.contains([';', '%', '"', '\0']) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let original = read(env, "Path")?;
        let ty = original.as_ref().map_or(Type::ExpandString, Value::ty);
        let path = original
            .clone()
            .map(String::try_from)
            .transpose()?
            .unwrap_or_default();
        if path.contains('\0')
            || original
                .as_ref()
                .is_some_and(|raw| Value::from(path.as_str()).as_ref() != raw.as_ref())
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let marker = read(owner, MARKER)?.map(String::try_from).transpose()?;
        let added = format!("1|{bin}");
        let created = format!("0|{bin}");
        let owned = marker
            .as_ref()
            .is_some_and(|raw| raw == &added || raw == &created);
        if on {
            if path.split(';').any(|p| {
                p.trim()
                    .trim_matches('"')
                    .trim_end_matches(['\\', '/'])
                    .eq_ignore_ascii_case(bin)
            }) {
                return Ok(false);
            }
            if marker.is_some() && !owned {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            let next = if path.is_empty() {
                bin.to_owned()
            } else {
                format!("{path};{bin}")
            };
            if next.encode_utf16().count() >= 32767 {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let mut value = Value::from(next.as_str());
            value.set_ty(ty);
            owner.set_string(MARKER, if original.is_some() { added } else { created })?;
            env.set_value("Path", &value)?;
        } else {
            if !owned {
                return Ok(false);
            }
            if let Some(next) = without_bin(&path, bin) {
                if next.is_empty() && marker.as_ref() == Some(&created) {
                    env.remove_value("Path")?;
                } else {
                    let mut value = Value::from(next.as_str());
                    value.set_ty(ty);
                    env.set_value("Path", &value)?;
                }
            }
            owner.remove_value(MARKER)?;
        }
        Ok(true)
    }

    fn without_bin(path: &str, bin: &str) -> Option<String> {
        let mut entries = path.split(';').collect::<Vec<_>>();
        let at = entries.iter().rposition(|entry| *entry == bin)?;
        entries.remove(at);
        Some(entries.join(";"))
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn only_the_whole_entry_is_removed() {
            assert_eq!(without_bin(";a;;a2;b;", "a").unwrap(), ";;a2;b;");
            assert_eq!(without_bin("a2;b", "a"), None);
        }
        #[test]
        #[allow(unsafe_code)]
        fn the_private_hive_keeps_other_paths_and_their_exact_type() {
            let scratch = tempfile::tempdir().unwrap();
            let hive = winreg::RegKey::load_app_key(scratch.path().join("path.dat"), true).unwrap();
            let handle = hive.raw_handle();
            std::mem::forget(hive);
            // SAFETY: this local registry hive handle is transferred once to Key.
            let user = unsafe { Key::from_raw(handle.cast()) };
            let env = user.create("Environment").unwrap();
            let owner = user.create(OWNER).unwrap();
            let bin = r"C:\Program Files\Ghost\bin";
            for ty in [Type::String, Type::ExpandString] {
                let raw = format!("{};{};;", r"%USERPROFILE%\bin", r"C:\🦀;".repeat(400));
                let mut original = Value::from(raw.as_str());
                original.set_ty(ty);
                env.set_value("Path", &original).unwrap();
                assert!(edit(&env, &owner, bin, true).unwrap());
                assert_eq!(env.get_value("Path").unwrap().ty(), ty);
                assert_eq!(env.get_string("Path").unwrap(), format!("{raw};{bin}"));
                assert!(!edit(&env, &owner, bin, true).unwrap());
                assert!(edit(&env, &owner, bin, false).unwrap());
                assert_eq!(env.get_value("Path").unwrap(), original);
            }
            env.set_string("Path", bin).unwrap();
            assert!(!edit(&env, &owner, bin, true).unwrap());
            assert!(!edit(&env, &owner, bin, false).unwrap());
            assert_eq!(env.get_string("Path").unwrap(), bin);
            env.remove_value("Path").unwrap();
            assert!(edit(&env, &owner, bin, true).unwrap());
            assert!(edit(&env, &owner, bin, false).unwrap());
            assert!(read(&env, "Path").unwrap().is_none());
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn a_link_is_never_placed_over_another_command_or_removed_after_it_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let link = tmp.path().join("bin/ghost");
        let marker = tmp.path().join("owner");
        let command = tmp.path().join("Ghost");
        set_link(&link, &marker, &command, true).unwrap();
        set_link(&link, &marker, &command, true).unwrap();
        set_link(&link, &marker, &command, false).unwrap();
        assert!(!link.is_symlink());
        std::fs::write(&link, b"existing").unwrap();
        assert!(set_link(&link, &marker, &command, true).is_err());
        set_link(&link, &marker, &command, false).unwrap();
        assert_eq!(std::fs::read(&link).unwrap(), b"existing");
    }
}
