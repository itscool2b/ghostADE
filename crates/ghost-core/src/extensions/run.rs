//! Starts one program of an extension and holds it to its limits: its time, what it may print, and
//! an environment with only what a program needs in it.
//!
//! The program runs with the rights of the person whose computer it is, like any other, and nothing
//! here changes that. What is held is what Ghost gives it. It gets no variable that is not on
//! [`allowed`]'s list, so neither the project's secrets nor the tokens of the person's own shell
//! come along by accident; its input is empty; and it ends with everything it started, when it is
//! done, when its time is over, and when the person or Ghost stops it.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use ghost_process::{
    EnvKey, EnvMap, LaunchSpec, MAX_LINE_BYTES, ProcessControl, ProcessCwd, RawProcess,
    ResolvedEnv, SpawnError, SpawnSpec, Spawner, find_program, strip_ansi,
};
use ghost_protocol::extensions::ExtensionOutcome;
use tokio::io::{AsyncRead, AsyncReadExt};

use super::manifest;
use super::package::{on_disk, quoted};

/// How much of what a program prints is kept. It may print more; that is read and dropped.
pub(crate) const MAX_OUTPUT: usize = 1024 * 1024;

/// How much of the end of its errors is kept.
const MAX_ERRORS: usize = 16 * 1024;

/// How long the output is still read after the program ended: something it started may hold on to it.
const DRAIN: Duration = Duration::from_secs(1);

/// How long starting a program may take.
const STARTING: Duration = Duration::from_secs(15);

/// One start, everything decided.
#[derive(Debug, Clone)]
pub(crate) struct Start {
    /// What the logs call it.
    pub(crate) label: String,
    /// The folder with the extension's files, in which it runs.
    pub(crate) dir: PathBuf,
    /// The program and its arguments, as [`manifest`] checked them.
    pub(crate) run: Vec<String>,
    pub(crate) seconds: u32,
    /// What Ghost adds to the environment.
    pub(crate) set: Vec<(OsString, OsString)>,
    /// Folders that come before those of the person's PATH.
    pub(crate) first: Vec<PathBuf>,
}

/// A program that runs.
pub(crate) struct Program {
    pub(crate) control: ProcessControl,
    output: Reader,
    errors: Reader,
    began: Instant,
    limit: Duration,
}

/// How it went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Ended {
    pub(crate) outcome: ExtensionOutcome,
    pub(crate) exit_code: Option<i32>,
    /// What it printed, as plain text.
    pub(crate) output: String,
    /// Whether it printed more than is kept.
    pub(crate) cut: bool,
    /// The end of what it printed as errors, as plain text.
    pub(crate) errors: String,
    pub(crate) took: Duration,
}

/// Starts it, or says in a sentence why that is not possible.
pub(crate) async fn start(
    spawner: &Spawner,
    env: &ResolvedEnv,
    start: Start,
) -> Result<Program, String> {
    let vars = environment(&env.vars, &start.first);
    let Some((name, arguments)) = start.run.split_first() else {
        return Err("There is nothing to run.".into());
    };
    let program = locate(name, &start.dir, &vars)?;
    let launch = LaunchSpec {
        label: start.label,
        program,
        args: arguments.iter().map(OsString::from).collect(),
        cwd: ProcessCwd::Fixed(start.dir.clone()),
        set_env: start.set,
        daemons: Vec::new(),
        startup_timeout: STARTING,
    };
    let began = Instant::now();
    let spawned = tokio::time::timeout(
        STARTING,
        spawner.spawn_raw(SpawnSpec {
            launch,
            folder: start.dir,
            env: Arc::new(ResolvedEnv {
                vars,
                source: env.source.clone(),
                warnings: Vec::new(),
                resolved_at_ms: env.resolved_at_ms,
            }),
            max_line_bytes: MAX_LINE_BYTES,
        }),
    )
    .await
    .map_err(|_| format!("{} did not start in time.", quoted(name)))?
    .map_err(|error| why(name, &error))?;
    let RawProcess {
        stdin,
        stdout,
        stderr,
        control,
    } = spawned;
    // It reads nothing from Ghost: everything it may know is in its environment or asked for
    // through the command.
    stdin.close();
    Ok(Program {
        control,
        output: Reader::start(stdout, MAX_OUTPUT, Keep::Beginning),
        errors: Reader::start(stderr, MAX_ERRORS, Keep::End),
        began,
        limit: Duration::from_secs(u64::from(start.seconds)),
    })
}

impl Program {
    /// Waits until it ends by itself, its time is over, or `stopped` comes, and ends everything it
    /// started in each case.
    pub(crate) async fn finish(self, stopped: impl Future<Output = ()>) -> Ended {
        let exited = self.control.exited();
        let (outcome, exit) = tokio::select! {
            biased;
            () = stopped => (Some(ExtensionOutcome::Stopped), None),
            exit = exited => (None, Some(exit)),
            () = tokio::time::sleep(self.limit) => (Some(ExtensionOutcome::TimedOut), None),
        };
        let took = self.began.elapsed();
        if exit.is_none() {
            self.control.kill_tree();
            let _ = tokio::time::timeout(Duration::from_secs(5), self.control.exited()).await;
        }
        let until = tokio::time::Instant::now() + DRAIN;
        let ((output, cut), (errors, _)) =
            tokio::join!(self.output.finish(until), self.errors.finish(until));
        // What it left running ends with it.
        self.control.kill_tree();
        let exit_code = exit.and_then(|exit| exit.code);
        Ended {
            outcome: outcome.unwrap_or(match exit_code {
                Some(0) => ExtensionOutcome::Done,
                _ => ExtensionOutcome::Failed,
            }),
            exit_code,
            output,
            cut,
            errors,
            took,
        }
    }
}

/// The program `name` stands for: a file of the extension, or one from the PATH. Never one from the
/// folder it happens to run in, and never a guess.
pub(crate) fn locate(name: &str, dir: &Path, vars: &EnvMap) -> Result<PathBuf, String> {
    let Some(inside) = manifest::inside(name) else {
        return find_program(name, vars).ok_or_else(|| {
            format!(
                "{name} is not on this computer. Install it, then try again. Ghost installs nothing for an extension."
            )
        });
    };
    let path = dir.join(on_disk(&inside));
    if cfg!(windows) {
        let runs = path.extension().is_some_and(|extension| {
            ["exe", "com", "cmd", "bat"]
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        });
        if !runs {
            return Err(format!(
                "Windows cannot start {} by itself. Its extension has to name the program that reads it, such as [\"node\", \"main.mjs\"].",
                quoted(&inside)
            ));
        }
    }
    Ok(path)
}

/// Why a program did not start.
fn why(name: &str, error: &SpawnError) -> String {
    let name = quoted(name);
    match error {
        SpawnError::ProgramNotFound { .. } => format!("{name} is not there any more."),
        SpawnError::PermissionDenied { .. } => format!(
            "{name} is not marked as a program, or this computer does not let it start. Its extension has to name the program that reads it, such as [\"sh\", \"run.sh\"]."
        ),
        SpawnError::Spawn { source, .. } => format!("{name} could not be started: {source}."),
        other => format!("{name} could not be started: {other}."),
    }
}

/// The variables a program of an extension starts with: those of the person's own environment that
/// are on the list, and `first` in front of the PATH.
pub(crate) fn environment(vars: &EnvMap, first: &[PathBuf]) -> EnvMap {
    let mut kept: EnvMap = vars
        .iter()
        .filter(|(name, value)| {
            name.as_os_str().to_str().is_some_and(allowed)
                && !(proxy(name) && value.to_string_lossy().contains('@'))
        })
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    let path = EnvKey::from("PATH");
    let theirs = kept.get(&path).cloned().unwrap_or_default();
    let folders = first
        .iter()
        .cloned()
        .chain(std::env::split_paths(&theirs))
        // An empty entry means the folder a program happens to run in.
        .filter(|folder| folder.is_absolute());
    if let Ok(joined) = std::env::join_paths(folders) {
        kept.insert(path, joined);
    }
    kept
}

/// The variables a program needs to run at all on this system, to find its person's folders, to
/// write their language, and to reach the net the way they do. Everything else stays behind: most
/// of all what is secret, and what makes another program load code (`NODE_OPTIONS`, `LD_PRELOAD`).
fn allowed(name: &str) -> bool {
    const NAMES: [&str; 57] = [
        "PATH",
        "HOME",
        "USER",
        "LOGNAME",
        "SHELL",
        "LANG",
        "LANGUAGE",
        "TZ",
        "TMPDIR",
        "TEMP",
        "TMP",
        // Linux and macOS: the desktop, for a program that opens a window or a browser.
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS",
        "__CF_USER_TEXT_ENCODING",
        "XDG_CACHE_HOME",
        "XDG_CONFIG_DIRS",
        "XDG_CONFIG_HOME",
        "XDG_CURRENT_DESKTOP",
        "XDG_DATA_DIRS",
        "XDG_DATA_HOME",
        "XDG_RUNTIME_DIR",
        "XDG_SESSION_TYPE",
        "XDG_STATE_HOME",
        // Windows.
        "ALLUSERSPROFILE",
        "APPDATA",
        "COMMONPROGRAMFILES",
        "COMMONPROGRAMFILES(X86)",
        "COMMONPROGRAMW6432",
        "COMPUTERNAME",
        "COMSPEC",
        "HOMEDRIVE",
        "HOMEPATH",
        "LOCALAPPDATA",
        "NUMBER_OF_PROCESSORS",
        "OS",
        "PATHEXT",
        "PROCESSOR_ARCHITECTURE",
        "PROGRAMDATA",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "PROGRAMW6432",
        "PUBLIC",
        "SYSTEMDRIVE",
        "SYSTEMROOT",
        "USERDOMAIN",
        "USERNAME",
        "USERPROFILE",
        "WINDIR",
        // The net as the person reaches it. A proxy with a sign-in in it stays behind.
        "ALL_PROXY",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "NODE_EXTRA_CA_CERTS",
        "SSL_CERT_DIR",
        "SSL_CERT_FILE",
    ];
    let plain = name.to_ascii_uppercase();
    let same_case = cfg!(windows) || name == plain || plain.ends_with("_PROXY");
    (same_case && NAMES.contains(&plain.as_str())) || name.starts_with("LC_")
}

fn proxy(name: &EnvKey) -> bool {
    name.as_os_str()
        .to_str()
        .is_some_and(|name| name.to_ascii_uppercase().ends_with("_PROXY"))
}

/// Which part of a long output is kept.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Keep {
    Beginning,
    End,
}

/// Reads a pipe to its end, so that the program never waits for Ghost, and keeps a part of it.
struct Reader {
    kept: Arc<Mutex<Kept>>,
    task: tokio::task::JoinHandle<()>,
}

#[derive(Default)]
struct Kept {
    bytes: Vec<u8>,
    cut: bool,
}

impl Reader {
    fn start(mut pipe: impl AsyncRead + Unpin + Send + 'static, most: usize, keep: Keep) -> Reader {
        let kept = Arc::new(Mutex::new(Kept::default()));
        let into = Arc::clone(&kept);
        let task = tokio::spawn(async move {
            let mut buffer = vec![0; 16 * 1024];
            while let Ok(read @ 1..) = pipe.read(&mut buffer).await {
                let mut kept = into.lock().unwrap_or_else(PoisonError::into_inner);
                kept.take(&buffer[..read], most, keep);
            }
        });
        Reader { kept, task }
    }

    /// What was kept by the time the pipe ended, or by `until`.
    async fn finish(mut self, until: tokio::time::Instant) -> (String, bool) {
        let _ = tokio::time::timeout_at(until, &mut self.task).await;
        let kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        (plain(&kept.bytes), kept.cut)
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Kept {
    fn take(&mut self, bytes: &[u8], most: usize, keep: Keep) {
        match keep {
            Keep::Beginning => {
                let room = most - self.bytes.len();
                self.bytes
                    .extend_from_slice(&bytes[..bytes.len().min(room)]);
                self.cut |= bytes.len() > room;
            }
            Keep::End => {
                self.bytes.extend_from_slice(bytes);
                if self.bytes.len() > most {
                    self.bytes.drain(..self.bytes.len() - most);
                    self.cut = true;
                }
            }
        }
    }
}

/// What a program printed as text and nothing else: nothing in it moves a cursor, colours a line or
/// acts on a terminal it is pasted into.
fn plain(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    strip_ansi(&text.replace("\r\n", "\n").replace('\r', "\n"))
}

#[cfg(test)]
mod tests;
