//! The folders a person names: from where they are, with `~` for home, as a path that means the
//! same thing to Ghost, which stands somewhere else.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use crate::words::Wrong;

/// `typed` as a full path. `~` is home here as well: PowerShell and cmd leave it as it is.
pub fn absolute(typed: &OsStr) -> Result<String, Wrong> {
    let path = at_home(Path::new(typed), std::env::home_dir().as_deref());
    std::path::absolute(&path)
        .ok()
        .and_then(|path| path.into_os_string().into_string().ok())
        .ok_or_else(|| {
            Wrong::new(format!(
                "Ghost cannot make out this folder: {}",
                typed.to_string_lossy()
            ))
        })
}

/// [`absolute`], for a folder that has to be there.
pub fn existing(typed: &OsStr) -> Result<String, Wrong> {
    let full = absolute(typed)?;
    match std::fs::metadata(&full) {
        Ok(found) if found.is_dir() => Ok(full),
        Ok(_) => Err(Wrong::new(format!(
            "That is a file, and Ghost opens folders: {full}"
        ))),
        Err(_) => Err(Wrong::new(format!("There is no folder {full}"))),
    }
}

fn at_home(path: &Path, home: Option<&Path>) -> PathBuf {
    let Some(home) = home else {
        return path.to_owned();
    };
    let mut parts = path.components();
    match parts.next() {
        Some(first) if first.as_os_str() == "~" => {
            let rest = parts.as_path();
            if rest.as_os_str().is_empty() {
                home.to_owned()
            } else {
                home.join(rest)
            }
        }
        _ => path.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_is_named_from_where_the_person_is() {
        let here = std::env::current_dir().expect("a folder");
        let here = here.to_str().expect("text");
        assert_eq!(absolute(OsStr::new(".")).as_deref(), Ok(here));
        assert_eq!(
            absolute(OsStr::new("src")),
            Ok(Path::new(here).join("src").display().to_string())
        );
        assert_eq!(existing(OsStr::new("src")), absolute(OsStr::new("src")));
        let Err(Wrong(gone)) = existing(OsStr::new("not here")) else {
            panic!("there is no such folder");
        };
        assert!(gone.starts_with("There is no folder"), "{gone}");
        let Err(Wrong(file)) = existing(OsStr::new("Cargo.toml")) else {
            panic!("that is a file");
        };
        assert!(file.contains("Ghost opens folders"), "{file}");
    }

    #[test]
    fn a_tilde_is_home_where_no_shell_said_so() {
        let home = Path::new("/home/someone");
        let at = |typed: &str| at_home(Path::new(typed), Some(home));
        assert_eq!(at("~"), home);
        assert_eq!(at("~/code/web"), home.join("code/web"));
        assert_eq!(at("code/~"), Path::new("code/~"));
        assert_eq!(at("~web"), Path::new("~web"), "another person's home");
        assert_eq!(at_home(Path::new("~"), None), Path::new("~"));
    }
}
