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

/// Waits for a process to end, then opens an app. Its words are [`Reopening`]'s, in this order.
///
/// - A copy that has not ended after all its looks hangs. Two buttons in the Dock are better than
///   no Ghost, so the app opens beside it. A copy that hangs early still answers for Ghost, and the
///   new one hands over to it and ends (the single-instance plugin), so the app opens once more
///   when that copy has gone: without `-n`, which leaves one that runs by then alone.
/// - An app that cannot be opened is started by the one program it has inside, as Tauri's restart
///   does. `exec`, since what a shell starts in the background is deaf to Ctrl+C, and so would be
///   every terminal in Ghost.
/// - A shell counts itself in `SHLVL`, and `open` hands its environment on to the app. The login
///   shell Ghost asks for its own would count as a second one, and some startup files set `PATH` in
///   a first one only.
const WAIT_AND_OPEN: &str = r#"
unset SHLVL
gone=$1 looks=$2 pauses=$3 open=$4 behind=$5 app=$6
shift 6
there() { kill -0 "$gone" 2> /dev/null; }
opens() {
    for pause in $pauses; do
        "$open" $new $behind "$app" --args "$@" && return
        sleep "$pause"
    done
    return 1
}

while there && [ "$looks" -gt 0 ]; do
    sleep 0.05
    looks=$((looks - 1))
done
new=-n
if there; then
    opens "$@"
    while there; do sleep 1; done
    new=
fi
opens "$@" && exit
for program in "$app"/Contents/MacOS/*; do
    exec "$program" "$@"
done
"#;

/// What [`WAIT_AND_OPEN`] is told.
struct Reopening<'a> {
    /// The process of the copy that ends.
    gone: u32,
    /// How often to look for it, twenty times a second, before the app opens beside it.
    looks: u32,
    /// Launch Services can refuse for a moment. The seconds to wait after each time it does, and
    /// so how often it is asked.
    pauses: &'a str,
    /// The program that opens apps.
    open: &'a Path,
    /// Whether the app stays behind what is in front.
    behind: bool,
    app: &'a Path,
    /// What the app is started with.
    arguments: &'a [OsString],
}

impl Reopening<'_> {
    fn command(&self) -> Command {
        use std::os::unix::process::CommandExt;

        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", WAIT_AND_OPEN, "ghost-reopen"])
            .args([&self.gone.to_string(), &self.looks.to_string(), self.pauses])
            .arg(self.open)
            .arg(if self.behind { "-g" } else { "" })
            .arg(self.app)
            .args(self.arguments)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0);
        command
    }
}

/// The app `program` is inside, on whichever disk it is.
fn app_of(program: &Path) -> Option<&Path> {
    program
        .parent()
        .filter(|folder| folder.ends_with("Contents/MacOS"))?
        .ancestors()
        .nth(2)
}

/// Opens the app this program belongs to, with the arguments this copy was started with, as soon as
/// this process has ended. The caller ends it. After an error nothing waits, and nothing opens.
#[cfg(target_os = "macos")]
pub fn once_gone(app: &tauri::AppHandle) -> std::io::Result<()> {
    use tauri::Manager;

    let program = std::env::current_exe()?;
    let bundle = app_of(&program)
        .ok_or_else(|| std::io::Error::other("Ghost does not run from an installed app"))?;
    let arguments: Vec<OsString> = app.env().args_os.into_iter().skip(1).collect();
    let mut wait = Reopening {
        gone: std::process::id(),
        // A minute. The longest a copy takes to end is under half of that: an emulator that is
        // asked to save its state and does not (`shutdown` in ghost-devices' manager.rs).
        looks: 1200,
        pauses: "1 2 4 0",
        open: Path::new("/usr/bin/open"),
        // It comes back where it was: in front, unless the person went on to something else.
        behind: another_app_in_front(),
        app: bundle,
        arguments: &arguments,
    }
    .command();
    ghost_process::spawn_command(&mut wait).map(drop)
}

/// Whether the person works in another app by now. One with a place in the Dock: a locked screen and
/// macOS' question for a password are apps in front of all others too, and what comes after those is
/// Ghost again.
#[cfg(target_os = "macos")]
fn another_app_in_front() -> bool {
    use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace};

    let front = NSWorkspace::sharedWorkspace().frontmostApplication();
    front.is_some_and(|front| {
        front.activationPolicy() == NSApplicationActivationPolicy::Regular
            && front != NSRunningApplication::currentApplication()
    })
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::process::Child;
    use std::time::Duration;

    use super::*;

    /// A program at `place` that writes the words it is given into the file it returns, one a line,
    /// and does as `then` says.
    fn program(place: PathBuf, then: &str) -> (PathBuf, PathBuf) {
        let heard = place.with_extension("heard");
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" >> '{}'\n{then}\n",
            heard.display()
        );
        fs::write(&place, script).unwrap();
        fs::set_permissions(&place, fs::Permissions::from_mode(0o755)).unwrap();
        (place, heard)
    }

    fn reopening<'a>(gone: u32, open: &'a Path, app: &'a Path) -> Reopening<'a> {
        Reopening {
            gone,
            looks: 600,
            pauses: "0.1 0.1 0.1 0",
            open,
            behind: false,
            app,
            arguments: &[],
        }
    }

    fn start(reopening: &Reopening) -> Child {
        ghost_process::spawn_command(&mut reopening.command()).unwrap()
    }

    fn running() -> Child {
        ghost_process::spawn_command(Command::new("/bin/sleep").arg("60")).unwrap()
    }

    fn end(mut copy: Child) {
        copy.kill().unwrap();
        copy.wait().unwrap();
    }

    /// The process of a copy that has ended.
    fn ended() -> u32 {
        let copy = running();
        let gone = copy.id();
        end(copy);
        gone
    }

    /// Whether `true` within ten seconds.
    fn soon(mut holds: impl FnMut() -> bool) -> bool {
        (0..200).any(|_| {
            holds() || {
                std::thread::sleep(Duration::from_millis(50));
                false
            }
        })
    }

    /// Whether what waits ends well. One that does not end is stopped.
    fn ends(mut wait: Child) -> bool {
        let over = soon(|| wait.try_wait().unwrap().is_some());
        if !over {
            wait.kill().unwrap();
        }
        wait.wait().unwrap().success() && over
    }

    fn words(heard: &Path) -> String {
        fs::read_to_string(heard).unwrap_or_default()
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
        let (open, asked) = program(folder.path().join("open"), "exit 0");
        let app = Path::new("/Applications/Ghost One.app");
        let before = running();
        let wait = start(&Reopening {
            arguments: &["--background".into(), "one \"word\" with $HOME".into()],
            ..reopening(before.id(), &open, app)
        });

        // A copy that opened at sign-in is a launch agent's, and launchd ends the agent's whole group
        // with it.
        assert_eq!(group(wait.id()), wait.id().to_string(), "not in its own");
        std::thread::sleep(Duration::from_millis(700));
        assert!(!asked.exists(), "it opened beside the copy still running");

        end(before);
        assert!(ends(wait), "it did not open");
        assert_eq!(
            words(&asked),
            "-n\n/Applications/Ghost One.app\n--args\n--background\none \"word\" with $HOME\n"
        );
    }

    #[test]
    fn the_shell_in_between_does_not_count_as_one() {
        let folder = tempfile::tempdir().unwrap();
        let (open, _) = program(folder.path().join("open"), "echo \"$SHLVL\" > \"$0.level\"");
        let level = folder.path().join("open.level");

        let mut alone = Command::new(&open);
        alone.env_remove("SHLVL");
        assert!(ends(ghost_process::spawn_command(&mut alone).unwrap()));
        let first = words(&level);

        let app = Path::new("/Applications/Ghost.app");
        let mut wait = reopening(ended(), &open, app).command();
        wait.env("SHLVL", "1");
        assert!(ends(ghost_process::spawn_command(&mut wait).unwrap()));
        assert_eq!(words(&level), first, "the app would hear of it");
    }

    #[test]
    fn it_stays_behind_what_the_person_went_on_to() {
        let folder = tempfile::tempdir().unwrap();
        let (open, asked) = program(folder.path().join("open"), "exit 0");
        let app = Path::new("/Applications/Ghost.app");
        assert!(ends(start(&Reopening {
            behind: true,
            ..reopening(ended(), &open, app)
        })));
        assert_eq!(words(&asked), "-n\n-g\n/Applications/Ghost.app\n--args\n");
    }

    #[test]
    fn a_copy_that_hangs_gets_one_beside_it_and_one_after_it() {
        let folder = tempfile::tempdir().unwrap();
        let (open, asked) = program(folder.path().join("open"), "exit 0");
        let app = Path::new("/Applications/Ghost.app");
        let mut before = running();
        let mut wait = start(&Reopening {
            looks: 3,
            ..reopening(before.id(), &open, app)
        });
        let beside = "-n\n/Applications/Ghost.app\n--args\n";
        assert!(soon(|| words(&asked) == beside), "none beside it");
        assert!(before.try_wait().unwrap().is_none(), "it had ended");
        // It looks once a second from here on.
        std::thread::sleep(Duration::from_millis(1300));
        assert!(wait.try_wait().unwrap().is_none(), "it waits no longer");
        assert_eq!(words(&asked), beside, "more than one beside it");

        end(before);
        assert!(ends(wait), "none after it");
        assert_eq!(
            words(&asked),
            format!("{beside}/Applications/Ghost.app\n--args\n")
        );
    }

    #[test]
    fn a_refusal_is_asked_again() {
        let folder = tempfile::tempdir().unwrap();
        // Refuses once: the file it leaves behind tells the second time from the first.
        let (open, asked) = program(
            folder.path().join("open"),
            "[ -e \"$0.refused\" ] && exit 0\ntouch \"$0.refused\"\nexit 1",
        );
        let app = Path::new("/Applications/Ghost.app");
        assert!(ends(start(&reopening(ended(), &open, app))));
        assert_eq!(
            words(&asked),
            "-n\n/Applications/Ghost.app\n--args\n".repeat(2)
        );
    }

    #[test]
    fn an_app_that_cannot_be_opened_is_started_by_its_program() {
        let folder = tempfile::tempdir().unwrap();
        let (open, asked) = program(folder.path().join("open"), "exit 1");
        let app = folder.path().join("Ghost One.app");
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        let (_, started) = program(app.join("Contents/MacOS/ghost"), "exit 0");
        assert!(ends(start(&Reopening {
            arguments: &["--background".into(), "one word".into()],
            ..reopening(ended(), &open, &app)
        })));
        assert_eq!(
            words(&asked).matches("--args").count(),
            4,
            "asked too little"
        );
        assert_eq!(words(&started), "--background\none word\n");
    }

    #[test]
    fn the_app_is_found_on_every_disk() {
        for app in ["/Applications/Ghost.app", "/Volumes/Work/My Apps/Ghost.app"] {
            let program = Path::new(app).join("Contents/MacOS/ghost");
            assert_eq!(app_of(&program), Some(Path::new(app)));
        }
        assert_eq!(
            app_of(Path::new("/Users/me/ghost/target/debug/ghost")),
            None
        );
        assert_eq!(app_of(Path::new("/ghost")), None);
    }
}
