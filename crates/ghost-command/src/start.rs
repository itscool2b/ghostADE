//! Starting Ghost from a terminal: it belongs to the person, not to the terminal, so it goes on
//! when the terminal closes and holds nothing of it.

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use ghost_door::link;

/// What the app is started with to open its window on a folder; the folder follows. The app reads
/// it (`apps/desktop/src-tauri/src/cli.rs`), at its start and from a second start.
pub const FOLDER_SWITCH: &str = "--open-folder";
/// What the app is started with to stay out of sight (`login_start::BACKGROUND_ARG`).
pub const BACKGROUND_SWITCH: &str = "--background";

/// How Ghost's window is started on this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum App {
    /// A program to run: `ghost.exe`, `/usr/bin/ghost`, an AppImage.
    Program(PathBuf),
    /// macOS: the app, which the system opens.
    Bundle(PathBuf),
    /// It is not where this command looks for it.
    Unknown,
}

/// How it shows itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Show<'a> {
    /// Not at all: something was asked of it from a terminal.
    Background,
    Window,
    /// On this folder.
    Folder(&'a str),
}

impl App {
    /// The app that `command`, this program of its own, was installed with: `ghost.exe` in the
    /// folder above `bin`, or beside it where both were just built.
    pub fn beside(command: &Path) -> Self {
        let app = OsString::from(format!("ghost{}", std::env::consts::EXE_SUFFIX));
        let folder = match command.parent() {
            Some(bin) if command.file_name() == Some(&app) => bin.parent(),
            folder => folder,
        };
        folder
            .map(|folder| folder.join(app))
            .filter(|app| app.is_file())
            .map_or(Self::Unknown, Self::Program)
    }

    /// Starts Ghost and comes back at once.
    pub fn start(&self, show: Show) -> io::Result<()> {
        let mut command = match self {
            Self::Unknown => return Err(io::ErrorKind::NotFound.into()),
            Self::Program(program) => {
                let mut command = Command::new(program);
                // Not the terminal's folder: a program holds the folder it was started in.
                if let Some(folder) = program.parent() {
                    command.current_dir(folder);
                }
                command
            }
            Self::Bundle(bundle) => {
                let mut command = Command::new("/usr/bin/open");
                if show == Show::Background {
                    command.arg("-g");
                }
                command.arg("-a").arg(bundle);
                if show != Show::Window {
                    command.arg("--args");
                }
                command
            }
        };
        match show {
            Show::Window => {}
            Show::Background => {
                command.arg(BACKGROUND_SWITCH);
            }
            Show::Folder(folder) => {
                command.arg(FOLDER_SWITCH).arg(folder);
            }
        }
        command
            .env_remove(link::CHAT_ENV)
            .env_remove(link::FILE_ENV)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        crate::system::keep_ends();
        if matches!(self, Self::Bundle(_)) {
            // `open` is done once the system has the request.
            let status = command.status()?;
            return if status.success() {
                Ok(())
            } else {
                Err(io::Error::other(format!("{status}")))
            };
        }
        detached(&mut command)
    }
}

/// Starts `command` as nobody's child: no console, no shared Ctrl+C, and on after this terminal.
fn detached(command: &mut Command) -> io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        // Out of a terminal's own group of programs, which some end together, where it allows it.
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        let own = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
        command
            .creation_flags(own | CREATE_BREAKAWAY_FROM_JOB)
            .spawn()
            .or_else(|_| command.creation_flags(own).spawn())
            .map(drop)
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0).spawn().map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_is_the_one_this_command_came_with() {
        let folder = tempfile::tempdir().expect("a folder");
        let name = |stem: &str| format!("{stem}{}", std::env::consts::EXE_SUFFIX);
        let app = folder.path().join(name("ghost"));
        let bin = folder.path().join("bin");
        std::fs::create_dir(&bin).expect("made");
        let installed = bin.join(name("ghost"));
        let built = folder.path().join(name("ghost-command"));
        assert_eq!(App::beside(&installed), App::Unknown, "no app there");
        std::fs::write(&app, "").expect("written");
        assert_eq!(App::beside(&installed), App::Program(app.clone()));
        assert_eq!(App::beside(&built), App::Program(app));
        assert_eq!(App::beside(Path::new("")), App::Unknown);
    }

    #[test]
    fn an_app_that_is_not_there_says_so() {
        assert!(App::Unknown.start(Show::Background).is_err());
        let gone = tempfile::tempdir().expect("a folder").path().join("ghost");
        assert!(App::Program(gone).start(Show::Window).is_err());
    }
}
