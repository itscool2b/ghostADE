//! Puts one agent's program into a folder of its own.
//!
//! - **npm**: `npm install --ignore-scripts` of the package at the exact version the list names,
//!   in a folder that holds nothing else, by npm's own entry under Node.js and never by the shell
//!   file npm comes with. npm checks each package against its registry's own checksum, and
//!   nothing a package brings runs while it is installed.
//! - **Python**: `uv tool install --no-build`, with the person's own uv, from built packages only,
//!   which run nothing while they are installed. uv's cache and any Python it fetches stay in the
//!   agent's folder.
//! - **A file**: downloaded and held to the SHA-256 the list names before it is opened, then
//!   unpacked so that nothing lands outside the folder.
//!
//! Nothing global changes: no `PATH`, no shared folder, no setting of npm's or uv's. Whatever goes
//! wrong, or when the person stops it, the folder is deleted again.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use ghost_fetch::{Digest, DownloadError, Sum, Web};
use ghost_process::{
    HelperEnv, HelperOutput, HelperSpec, LeftoverRegistry, Redactor, ResolvedEnv, find_exe,
    find_program, run_helper, secret_values,
};
use ghost_protocol::added::AddStep;
use tokio::sync::watch;

use super::{Program, clear};
use crate::INSTALL_TIMEOUT;
use crate::complaint::complaint;
use crate::install::{blocking, create_private, inside, npm_error_line};
use crate::registry::{From, Kind, Way, program_path};

/// The largest file Ghost fetches for an agent, and the most it unpacks one into.
const MAX_FILE: u64 = 1024 * 1024 * 1024;
const MAX_UNPACKED: u64 = 3 * MAX_FILE;
const OUTPUT: usize = 64 * 1024;

/// What was put in place.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Placed {
    pub(crate) program: Program,
    /// What its folder holds, in bytes.
    pub(crate) size: u64,
}

/// One agent to put in place.
pub(crate) struct Job<'a> {
    pub(crate) way: &'a Way,
    /// `installed/<id>`.
    pub(crate) home: PathBuf,
    /// The folder in it: the list's version.
    pub(crate) version: String,
    pub(crate) web: &'a Web,
    pub(crate) env: Arc<ResolvedEnv>,
    pub(crate) registry: &'a LeftoverRegistry,
}

/// Why nothing was put in place.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Failed {
    /// The person stopped it.
    Stopped,
    /// A sentence for the person.
    Because(String),
}

impl<T: Into<String>> std::convert::From<T> for Failed {
    fn from(reason: T) -> Failed {
        Failed::Because(reason.into())
    }
}

/// Puts the program in place, saying how far it is through `step`. `stop` ends it at the next
/// moment where nothing is half written.
pub(crate) async fn place(
    job: &Job<'_>,
    step: &(dyn Fn(AddStep) + Send + Sync),
    stop: &mut watch::Receiver<bool>,
) -> Result<Placed, Failed> {
    let folder = job.home.join(&job.version);
    // What an earlier try left there.
    let old = folder.clone();
    blocking(move || clear(&old)).await?;
    let made = folder.clone();
    blocking(move || create_private(&made)).await?;
    let placed = match &job.way.from {
        From::Npm { package, version } => npm(job, &folder, package, version, step, stop).await,
        From::Python { package, version } => {
            python(job, &folder, package, version, step, stop).await
        }
        From::Download { .. } => file(job, &folder, step, stop).await,
    };
    let (file, node) = match placed {
        Ok(program) if !*stop.borrow() => program,
        other => {
            let failed = folder.clone();
            let _ = blocking(move || clear(&failed)).await;
            return Err(other.err().unwrap_or(Failed::Stopped));
        }
    };
    let weighed = folder.clone();
    let size = blocking(move || Ok(weigh(&weighed))).await?;
    Ok(Placed {
        program: Program {
            folder: job.version.clone(),
            file,
            node,
        },
        size,
    })
}

/// `work`, unless the person stops it first; dropping it ends the program it runs.
async fn unless_stopped<T>(
    stop: &mut watch::Receiver<bool>,
    work: impl Future<Output = T>,
) -> Result<T, Failed> {
    tokio::select! {
        done = work => Ok(done),
        Ok(_) = stop.wait_for(|stop| *stop) => Err(Failed::Stopped),
    }
}

// ---- A file ----

async fn file(
    job: &Job<'_>,
    folder: &Path,
    step: &(dyn Fn(AddStep) + Send + Sync),
    stop: &mut watch::Receiver<bool>,
) -> Result<(String, bool), Failed> {
    let From::Download {
        url,
        sha256,
        kind,
        program,
    } = &job.way.from
    else {
        return Err("This agent does not come as a file.".into());
    };
    step(AddStep::Downloading {
        received: 0,
        total: None,
    });
    let arrived = match kind {
        // The file is the program: it gets its name at once.
        Kind::Program => folder.join(program),
        _ => job.home.join(format!("{}.download", job.version)),
    };
    let going = AtomicBool::new(false);
    let report = |received, total| step(AddStep::Downloading { received, total });
    let fetched = unless_stopped(
        stop,
        job.web.download(
            Sum {
                url,
                digest: Digest::Sha256(sha256),
                limit: MAX_FILE,
            },
            &arrived,
            &report,
            &going,
        ),
    )
    .await;
    let fetched = match fetched {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => Err(Failed::Because(not_fetched(&error))),
        Err(stopped) => Err(stopped),
    };
    if let Err(failed) = fetched {
        let _ = tokio::fs::remove_file(&arrived).await;
        return Err(failed);
    }
    step(AddStep::Installing);
    let (into, kind, relative) = (folder.to_owned(), *kind, program.clone());
    blocking(move || {
        if kind != Kind::Program {
            let unpacked = match kind {
                Kind::Zip => ghost_fetch::unzip(&arrived, &into, MAX_UNPACKED),
                Kind::TarGz => ghost_fetch::untar_gz(&arrived, &into, MAX_UNPACKED),
                Kind::TarBz2 => ghost_fetch::untar_bz2(&arrived, &into, MAX_UNPACKED),
                Kind::Program => Ok(()),
            };
            let _ = std::fs::remove_file(&arrived);
            unpacked.map_err(|error| format!("{error} Nothing was added."))?;
        }
        let program = own_file(&into, &relative)
            .ok_or("The file does not hold the program the list names. Nothing was added.")?;
        runnable(&program)?;
        Ok((relative, false))
    })
    .await
    .map_err(Failed::Because)
}

fn not_fetched(error: &DownloadError) -> String {
    match error {
        DownloadError::Mismatch => "What arrived does not match the checksum the list names, so Ghost deleted it. Nothing was added.".into(),
        DownloadError::TooLarge => "The file is larger than Ghost accepts. Nothing was added.".into(),
        error => format!("The download did not finish: {error}. Nothing was added."),
    }
}

/// The file `relative` names inside `folder`, when it is one and no link leads it elsewhere.
fn own_file(folder: &Path, relative: &str) -> Option<PathBuf> {
    let file = inside(folder, Path::new(relative))?;
    let real = std::fs::canonicalize(&file).ok()?;
    let top = std::fs::canonicalize(folder).ok()?;
    (real.is_file() && real.starts_with(top)).then_some(file)
}

/// Marks a file as a program, where systems ask for that.
fn runnable(file: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(file)
            .map_err(|error| error.to_string())?
            .permissions()
            .mode();
        if mode & 0o100 == 0 {
            std::fs::set_permissions(
                file,
                std::fs::Permissions::from_mode((mode | 0o700) & 0o777),
            )
            .map_err(|error| error.to_string())?;
        }
    }
    #[cfg(not(unix))]
    let _ = file;
    Ok(())
}

// ---- npm ----

async fn npm(
    job: &Job<'_>,
    folder: &Path,
    package: &str,
    version: &str,
    step: &(dyn Fn(AddStep) + Send + Sync),
    stop: &mut watch::Receiver<bool>,
) -> Result<(String, bool), Failed> {
    step(AddStep::Installing);
    let (vars, own) = (Arc::clone(&job.env), folder.to_owned());
    let (node, npm) = blocking(move || {
        let needs = "npm was not found, and this agent comes as an npm package. Install Node.js 22.19 or newer, then try again.";
        let node = find_exe("node", &vars.vars).ok_or(needs)?;
        let npm = find_program("npm", &vars.vars)
            .and_then(|npm| crate::installer::npm_entry(&npm))
            .ok_or(needs)?;
        // A package of its own, so npm looks for none in the folders above.
        std::fs::write(own.join("package.json"), "{\"private\": true}\n")
            .map_err(|error| format!("Its folder could not be written: {error}"))?;
        Ok((node, npm))
    })
    .await?;
    let output = run(
        job,
        folder,
        node,
        [
            npm.into_os_string(),
            "install".into(),
            "--ignore-scripts".into(),
            "--no-audit".into(),
            "--no-fund".into(),
            "--save-exact".into(),
            format!("{package}@{version}").into(),
        ]
        .into(),
        vec![
            ("npm_config_update_notifier".into(), "false".into()),
            // For the npm that npm itself starts to prepare a package from a git address, which
            // does not hear the option above; and a newer npm fetches no such package at all.
            ("npm_config_ignore_scripts".into(), "true".into()),
            ("npm_config_allow_git".into(), "none".into()),
        ],
        stop,
    )
    .await?;
    finished(job, "npm", &output, npm_error_line)?;
    let (folder, package, version) = (folder.to_owned(), package.to_owned(), version.to_owned());
    blocking(move || npm_program(&folder, &package, &version, cfg!(windows)))
        .await
        .map_err(Failed::Because)
}

/// The program of an installed package, and whether Node.js runs it: chosen as npx chooses it.
pub(super) fn npm_program(
    folder: &Path,
    package: &str,
    version: &str,
    windows: bool,
) -> Result<(String, bool), String> {
    let root = format!("node_modules/{package}");
    let manifest: serde_json::Value = std::fs::read(folder.join(&root).join("package.json"))
        .ok()
        .filter(|bytes| bytes.len() <= 4 * 1024 * 1024)
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or_else(|| format!("npm left no readable package of {package}."))?;
    // npm drops what stands behind a plus.
    let wanted = version.split('+').next().unwrap_or(version);
    let found = manifest["version"].as_str().unwrap_or_default();
    if found.split('+').next() != Some(wanted) {
        return Err(format!("npm installed {package} {found}, not {version}."));
    }
    let named = npm_bin(&manifest["bin"], package)
        .and_then(program_path)
        .ok_or_else(|| format!("{package} does not say which program starts it."))?;
    let relative = format!("{root}/{named}");
    let file = own_file(folder, &relative)
        .ok_or_else(|| format!("The program {package} names is not in it."))?;
    let ends = |endings: &[&str]| {
        file.extension().is_some_and(|extension| {
            endings
                .iter()
                .any(|ending| extension.eq_ignore_ascii_case(ending))
        })
    };
    if ends(&["js", "mjs", "cjs"]) || crate::npm_entry::node_script(&file) {
        return Ok((relative, true));
    }
    if windows && !ends(&["exe"]) {
        return Err(format!(
            "The program {package} names is not one Windows can start."
        ));
    }
    runnable(&file)?;
    Ok((relative, false))
}

/// npx' own rule: the only program, or the one all names lead to, or the one named as the package.
fn npm_bin<'a>(bin: &'a serde_json::Value, package: &str) -> Option<&'a str> {
    if let Some(only) = bin.as_str() {
        return Some(only);
    }
    let bins = bin.as_object()?;
    let first = bins.values().next()?.as_str()?;
    if bins.values().all(|other| other.as_str() == Some(first)) {
        return Some(first);
    }
    let own = package.rsplit('/').next().unwrap_or(package);
    bins.get(own)?.as_str()
}

// ---- Python ----

async fn python(
    job: &Job<'_>,
    folder: &Path,
    package: &str,
    version: &str,
    step: &(dyn Fn(AddStep) + Send + Sync),
    stop: &mut watch::Receiver<bool>,
) -> Result<(String, bool), Failed> {
    step(AddStep::Installing);
    let uv = find_program("uv", &job.env.vars).ok_or(NEEDS_UV)?;
    let own = |name: &str| folder.join(name).into_os_string();
    let output = run(
        job,
        folder,
        uv,
        [
            "tool".into(),
            "install".into(),
            "--no-build".into(),
            format!("{package}=={version}").into(),
        ]
        .into(),
        vec![
            ("UV_TOOL_DIR".into(), own("tools")),
            ("UV_TOOL_BIN_DIR".into(), own("bin")),
            ("UV_CACHE_DIR".into(), own("cache")),
            ("UV_PYTHON_INSTALL_DIR".into(), own("python")),
            // Neither a launcher in the person's own folder nor a line in Windows' registry.
            ("UV_PYTHON_INSTALL_BIN".into(), "0".into()),
            ("UV_PYTHON_INSTALL_REGISTRY".into(), "0".into()),
            ("UV_NO_PROGRESS".into(), "1".into()),
        ],
        stop,
    )
    .await?;
    finished(job, "uv", &output, |stderr| {
        complaint(stderr).map(|line| line.chars().take(300).collect())
    })?;
    let (folder, package) = (folder.to_owned(), package.to_owned());
    blocking(move || {
        // Copies of what is in place now.
        let _ = std::fs::remove_dir_all(folder.join("cache"));
        python_program(&folder, &package, cfg!(windows))
    })
    .await
    .map_err(Failed::Because)
}

/// What an agent that comes as a Python package needs, said where it is missing.
pub(crate) const NEEDS_UV: &str =
    "It needs uv, which was not found. Install uv from astral.sh, then refresh.";

/// The program uv made for the package: the one with its name, as `uvx` runs it, else the only one.
pub(super) fn python_program(
    folder: &Path,
    package: &str,
    windows: bool,
) -> Result<(String, bool), String> {
    let ending = if windows { ".exe" } else { "" };
    let named = format!("bin/{package}{ending}");
    if own_file(folder, &named).is_some() {
        return Ok((named, false));
    }
    let mut made: Vec<String> = std::fs::read_dir(folder.join("bin"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| format!("bin/{}", entry.file_name().to_string_lossy()))
        .filter(|file| file.ends_with(ending) && own_file(folder, file).is_some())
        .collect();
    match (made.pop(), made.is_empty()) {
        (Some(only), true) if program_path(&only).is_some() => Ok((only, false)),
        _ => Err(format!("{package} does not say which program starts it.")),
    }
}

// ---- Both ----

async fn run(
    job: &Job<'_>,
    folder: &Path,
    program: PathBuf,
    args: Vec<OsString>,
    set: Vec<(OsString, OsString)>,
    stop: &mut watch::Receiver<bool>,
) -> Result<HelperOutput, Failed> {
    unless_stopped(
        stop,
        run_helper(
            job.registry,
            HelperSpec {
                program,
                args,
                cwd: folder.to_owned(),
                env: HelperEnv::Resolved(Arc::clone(&job.env)),
                set,
                new_session: false,
                timeout: INSTALL_TIMEOUT,
                max_stdout: OUTPUT,
            },
        ),
    )
    .await?
    .map_err(|error| Failed::Because(format!("{error}.")))
}

/// `Err` with the installer's own words when it did not succeed.
fn finished(
    job: &Job<'_>,
    name: &str,
    output: &HelperOutput,
    line: impl Fn(&str) -> Option<String>,
) -> Result<(), String> {
    if output.timed_out {
        return Err(format!(
            "{name} did not finish within 10 minutes. Nothing was added."
        ));
    }
    match output.exit.and_then(|exit| exit.code) {
        Some(0) => Ok(()),
        code => {
            let redactor = Redactor::standard();
            redactor.set_secrets(secret_values(&job.env.vars));
            Err(match (line(&output.stderr_tail), code) {
                (Some(line), _) => format!(
                    "{name} could not install it: {} Nothing was added.",
                    sentence(&redactor.redact_text(&line))
                ),
                (None, Some(code)) => {
                    format!("{name} ended with exit code {code}. Nothing was added.")
                }
                (None, None) => format!("{name} was stopped. Nothing was added."),
            })
        }
    }
}

/// Somebody else's words with an end to them.
fn sentence(words: &str) -> String {
    let words = words.trim();
    if words.ends_with(['.', '!', '?']) {
        words.to_owned()
    } else {
        format!("{words}.")
    }
}

/// How many bytes a folder holds. Links count as nothing: what they lead to is counted itself.
fn weigh(folder: &Path) -> u64 {
    let mut size = 0u64;
    let mut left = vec![folder.to_owned()];
    while let Some(folder) = left.pop() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                left.push(entry.path());
            } else if kind.is_file() {
                size = size.saturating_add(entry.metadata().map_or(0, |file| file.len()));
            }
        }
    }
    size
}
