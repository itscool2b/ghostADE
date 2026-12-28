//! On a Mac, the version an update installed opens once this copy of Ghost is gone.
//!
//! Tauri's restart opens the new copy first and ends this one after it. For that moment there are
//! two, and the Dock gives the second a button of its own. Somebody who keeps Ghost in the Dock had
//! two of them after every update: the kept one, without its dot, and a second that took every
//! later start and was still there after signing in again (measured on macOS 15 and 26,
//! 28 December 2026). How the app's files are replaced makes no difference to it. Opening the new
//! version when this one has ended leaves the one button there was, running.
//!
//! A program cannot open anything after its own end, so a few lines of shell do it. They run in a
//! process group of their own, which is why they outlive Ghost, as the cleanup after "Delete all
//! Ghost data" does (data_cleanup_commands.rs).

use std::ffi::OsString;
use std::path::Path;
use std::process::{Command, Stdio};

/// Waits for a process to end, then opens an app. `$1` is the process, `$2` how often to look for
/// it, `$3` the program that opens apps and `$4` the app; the rest is what the app is started with.
/// The words given to `open` are those of Tauri's restart: a new copy, not brought forward, since
/// Ghost shows its own window. Launch Services can refuse for a moment, so it is asked again.
const WAIT_AND_OPEN: &str = r#"
gone=$1 looks=$2 open=$3 app=$4
shift 4
while [ "$looks" -gt 0 ] && kill -0 "$gone" 2> /dev/null; do
    sleep 0.05
    looks=$((looks - 1))
done
for pause in 1 2 4; do
    "$open" -n -g "$app" --args "$@" && exit
    sleep "$pause"
done
"$open" -n -g "$app" --args "$@"
"#;

/// A minute. The longest a copy takes to end is under half of that: an emulator that is asked to
/// save its state and does not (`shutdown` in ghost-devices' manager.rs). One that is still there
/// after it is not waited for any longer: two buttons in the Dock are better than no Ghost.
#[cfg(target_os = "macos")]
const LOOKS: u32 = 1200;

/// Opens the app this program belongs to, with the arguments this copy was started with, as soon as
/// this process has ended. The caller ends it. After an error nothing waits, and nothing opens.
#[cfg(target_os = "macos")]
pub fn once_gone(app: &tauri::AppHandle) -> std::io::Result<()> {
    use tauri::Manager;

    let bundle = crate::uninstall::app_bundle()
        .ok_or_else(|| std::io::Error::other("Ghost does not run from an installed app"))?;
    let arguments: Vec<OsString> = app.env().args_os.into_iter().skip(1).collect();
    let mut wait = waiting(
        std::process::id(),
        LOOKS,
        Path::new("/usr/bin/open"),
        &bundle,
        &arguments,
    );
    ghost_process::spawn_command(&mut wait).map(drop)
}

/// The command that waits for `process`, looking for it `looks` times at most, and then has `open`
/// open `app`.
fn waiting(process: u32, looks: u32, open: &Path, app: &Path, arguments: &[OsString]) -> Command {
    use std::os::unix::process::CommandExt;

    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", WAIT_AND_OPEN, "ghost-reopen"])
        .args([process.to_string(), looks.to_string()])
        .args([open, app])
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    command
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::process::Child;
    use std::time::Duration;

    use super::*;

    /// A program in place of `open`, which writes what it was asked into `asked`, one word a line,
    /// and does as `then` says.
    fn opener(folder: &Path, then: &str) -> (PathBuf, PathBuf) {
        let (open, asked) = (folder.join("open"), folder.join("asked"));
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" >> '{}'\n{then}\n",
            asked.display()
        );
        fs::write(&open, script).unwrap();
        fs::set_permissions(&open, fs::Permissions::from_mode(0o755)).unwrap();
        (open, asked)
    }

    fn running() -> Child {
        ghost_process::spawn_command(Command::new("/bin/sleep").arg("60")).unwrap()
    }

    /// Whether what waits ends well within ten seconds. One that does not is stopped.
    fn ends(mut wait: Child) -> bool {
        for _ in 0..200 {
            if let Some(status) = wait.try_wait().unwrap() {
                return status.success();
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        wait.kill().unwrap();
        wait.wait().unwrap();
        false
    }

    /// The process group `process` is in.
    fn group(process: u32) -> String {
        let mut ps = Command::new("/bin/ps");
        ps.args(["-o", "pgid=", "-p", &process.to_string()])
            .stdout(Stdio::piped());
        let told = ghost_process::spawn_command(&mut ps).unwrap();
        let told = told.wait_with_output().unwrap().stdout;
        String::from_utf8(told).unwrap().trim().to_owned()
    }

    #[test]
    fn the_app_opens_only_when_the_copy_before_it_has_ended() {
        let folder = tempfile::tempdir().unwrap();
        let (open, asked) = opener(folder.path(), "exit 0");
        let mut before = running();
        let arguments = ["--background".into(), "one \"word\" with $HOME".into()];
        let app = Path::new("/Applications/Ghost One.app");
        let mut wait = waiting(before.id(), 600, &open, app, &arguments);
        let wait = ghost_process::spawn_command(&mut wait).unwrap();

        // A copy that opened at sign-in is a launch agent's, and launchd ends the agent's whole group
        // with it.
        assert_eq!(group(wait.id()), wait.id().to_string(), "not in its own");
        std::thread::sleep(Duration::from_millis(700));
        assert!(!asked.exists(), "it opened beside the copy still running");

        before.kill().unwrap();
        before.wait().unwrap();
        assert!(ends(wait), "it did not open");
        assert_eq!(
            fs::read_to_string(&asked).unwrap(),
            "-n\n-g\n/Applications/Ghost One.app\n--args\n--background\none \"word\" with $HOME\n"
        );
    }

    #[test]
    fn a_copy_that_does_not_end_is_not_waited_for_without_end() {
        let folder = tempfile::tempdir().unwrap();
        let (open, asked) = opener(folder.path(), "exit 0");
        let mut before = running();
        let app = Path::new("/Applications/Ghost.app");
        let mut wait = waiting(before.id(), 3, &open, app, &[]);
        let ended = ends(ghost_process::spawn_command(&mut wait).unwrap());
        let still = before.try_wait().unwrap().is_none();
        before.kill().unwrap();
        before.wait().unwrap();
        assert!(ended, "it waits on");
        assert!(still, "the copy it waited for had ended");
        assert_eq!(
            fs::read_to_string(&asked).unwrap(),
            "-n\n-g\n/Applications/Ghost.app\n--args\n"
        );
    }

    #[test]
    fn a_refusal_is_asked_again() {
        let folder = tempfile::tempdir().unwrap();
        // Refuses once: the file it leaves behind tells the second time from the first.
        let (open, asked) = opener(
            folder.path(),
            "[ -e \"$0.refused\" ] && exit 0\ntouch \"$0.refused\"\nexit 1",
        );
        let app = Path::new("/Applications/Ghost.app");
        // Nothing to look for: it opens at once.
        let mut wait = waiting(std::process::id(), 0, &open, app, &[]);
        assert!(ends(ghost_process::spawn_command(&mut wait).unwrap()));
        assert_eq!(
            fs::read_to_string(&asked).unwrap(),
            "-n\n-g\n/Applications/Ghost.app\n--args\n".repeat(2)
        );
    }
}
