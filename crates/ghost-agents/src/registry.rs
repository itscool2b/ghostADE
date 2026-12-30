//! The public list of agents the Agent Client Protocol keeps, read as somebody else's data.
//!
//! - It is read from one address over HTTPS, without following a redirect, up to 2 MiB. The last
//!   good copy stays in `<data root>/agents/registry.json` and answers while there is no network.
//! - An entry counts only when every part Ghost needs has the shape the list promises. One that
//!   does not is left out; nothing about it is guessed.
//! - Of the ways an entry offers its program, Ghost takes the first it can hold to something: a
//!   file for this computer whose SHA-256 the list names, else an npm package at an exact version,
//!   else a Python package at an exact version. An entry with none of them stays in the list with
//!   the reason ([`Listed::way`]).
//! - Agents Ghost drives itself are not offered a second time ([`driven_by_ghost`]).
//!
//! Names, descriptions and marks are text and pictures from strangers: they are cleaned here and
//! shown as text and as images, never as markup and never as instructions.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use ghost_fetch::Web;
pub(crate) use ghost_protocol::added::plain_line as line;
use ghost_protocol::added::{AgentOrigin, MarkImage};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Where the list is.
pub const ADDRESS: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/// The list's own name, as a release's source.
pub const NAME: &str = "ACP Registry";

const MAX_DOCUMENT: usize = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 1000;
/// The largest mark kept. The list's own are 16 by 16 drawings of a few KB.
const MAX_MARK: usize = 48 * 1024;
/// A copy younger than this answers without asking again.
const FRESH_MS: i64 = 6 * 60 * 60 * 1000;
/// After a failed read, the next one waits this long unless a person asks for it.
const RETRY_MS: i64 = 15 * 60 * 1000;
/// Marks are fetched again after this long.
const MARK_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// One agent of the list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub maker: Option<String>,
    pub license: Option<String>,
    pub license_url: Option<String>,
    pub website: Option<String>,
    pub repository: Option<String>,
    /// How Ghost gets it on this computer, or why it cannot: a sentence for the person.
    pub way: Result<Way, String>,
    /// Where it comes from, whether or not Ghost can get it here.
    pub origin: AgentOrigin,
}

/// One way to get an agent's program, and how it starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Way {
    pub from: From,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum From {
    Npm {
        package: String,
        version: String,
    },
    Python {
        package: String,
        version: String,
    },
    Download {
        url: String,
        /// Lowercase hex.
        sha256: String,
        kind: Kind,
        /// The program inside the unpacked file, relative, with `/` between its parts. For
        /// [`Kind::Program`] it is the name the file gets.
        program: String,
    },
}

/// What a download is, by its address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Zip,
    TarGz,
    TarBz2,
    /// The program itself, not an archive.
    Program,
}

/// The computer an entry is read for, in the words of `std::env::consts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Platform {
    pub os: &'static str,
    pub arch: &'static str,
}

impl Platform {
    pub fn here() -> Platform {
        Platform {
            os: std::env::consts::OS,
            arch: std::env::consts::ARCH,
        }
    }

    /// The list's keys this computer runs, best first. Linux takes a musl build when the plain one
    /// is missing: it carries what it needs. Windows on ARM runs x64 programs; a Mac may lack the
    /// translator for them, so it is not given one.
    fn keys(self) -> &'static [&'static str] {
        match (self.os, self.arch) {
            ("windows", "aarch64") => &["windows-aarch64", "windows-x86_64"],
            ("windows", "x86_64") => &["windows-x86_64"],
            ("macos", "aarch64") => &["darwin-aarch64"],
            ("macos", "x86_64") => &["darwin-x86_64"],
            ("linux", "aarch64") => &["linux-aarch64", "linux-aarch64-musl"],
            ("linux", "x86_64") => &["linux-x86_64", "linux-x86_64-musl"],
            _ => &[],
        }
    }

    fn prefix(self) -> &'static str {
        match self.os {
            "macos" => "darwin-",
            "windows" => "windows-",
            _ => "linux-",
        }
    }

    fn name(self) -> &'static str {
        match self.os {
            "windows" => "Windows",
            "macos" => "macOS",
            "linux" => "Linux",
            _ => "this system",
        }
    }
}

/// Whether Ghost drives this entry's agent itself, so that the list never offers it again: by the
/// list's own ids for them, by Ghost's ids, and by the packages they come as.
fn driven_by_ghost(id: &str, name: &str, package: Option<&str>) -> bool {
    const LISTED: &[&str] = &[
        "claude-acp",
        "codex-acp",
        "cursor",
        "grok-build",
        "pi-acp",
        "antigravity-acp",
        "hermes-agent",
        "oh-my-pi",
    ];
    const PACKAGES: &[&str] = &[
        "@agentclientprotocol/claude-agent-acp",
        "@agentclientprotocol/codex-acp",
        "@anthropic-ai/claude-code",
        "@openai/codex",
        "@earendil-works/pi-coding-agent",
        "@oh-my-pi/pi-coding-agent",
        "@xai-official/grok",
        "opencode-ai",
        "pi-acp",
        "hermes-agent",
    ];
    LISTED.contains(&id)
        || id.starts_with("opencode")
        || crate::catalog::get(id).is_some()
        || crate::catalog::catalog()
            .iter()
            .any(|spec| spec.name.eq_ignore_ascii_case(name))
        || package.is_some_and(|package| PACKAGES.contains(&package))
}

/// The list's document, as the agents this computer is offered, by name. `Err` when it is not the
/// list at all.
pub fn read(bytes: &[u8], platform: Platform) -> Result<Vec<Listed>, &'static str> {
    read_for(bytes, platform, &public)
}

fn public(url: &str) -> bool {
    url.parse().is_ok_and(|url| ghost_fetch::is_public(&url))
}

/// Whether a file's address is one Ghost would fetch from.
type Allowed<'a> = &'a dyn Fn(&str) -> bool;

fn read_for(
    bytes: &[u8],
    platform: Platform,
    allowed: Allowed<'_>,
) -> Result<Vec<Listed>, &'static str> {
    const NOT_IT: &str = "What the server sent is not the list Ghost knows.";
    if bytes.len() > MAX_DOCUMENT {
        return Err("The list is larger than Ghost reads.");
    }
    let document: Value = serde_json::from_slice(bytes).map_err(|_| NOT_IT)?;
    // The address says v1, and so must the list: another layout is not read as this one.
    if !document["version"]
        .as_str()
        .is_some_and(|version| version.starts_with("1."))
    {
        return Err(NOT_IT);
    }
    let entries = document["agents"].as_array().ok_or(NOT_IT)?;
    if entries.len() > MAX_ENTRIES {
        return Err("The list is longer than Ghost reads.");
    }
    let mut agents: Vec<Listed> = Vec::with_capacity(entries.len());
    let mut doubled: Vec<String> = Vec::new();
    for entry in entries {
        let Some(listed) = read_entry(entry, platform, allowed) else {
            continue;
        };
        // Two entries of one id say two things about one agent: neither is taken.
        if agents.iter().any(|agent| agent.id == listed.id) {
            doubled.push(listed.id);
            continue;
        }
        agents.push(listed);
    }
    agents.retain(|agent| !doubled.contains(&agent.id));
    agents.sort_by_key(|agent| (agent.name.to_lowercase(), agent.id.clone()));
    Ok(agents)
}

fn read_entry(entry: &Value, platform: Platform, allowed: Allowed<'_>) -> Option<Listed> {
    let id = entry["id"].as_str().filter(|id| valid_id(id))?;
    let name = line(entry["name"].as_str()?, 60).filter(|name| !name.is_empty())?;
    let version = entry["version"]
        .as_str()
        .filter(|version| valid_version(version))?;
    let distribution = entry["distribution"].as_object()?;
    let npm = package_of(distribution.get("npx"), npm_package);
    let python = package_of(distribution.get("uvx"), python_package);
    let named = match (&npm, &python) {
        (Some(Ok((package, ..))), _) | (_, Some(Ok((package, ..)))) => Some(package.as_str()),
        _ => None,
    };
    if driven_by_ghost(id, &name, named) {
        return None;
    }
    // A part of the entry that is not what the list promises makes the whole entry unreadable.
    let npm = npm.transpose().ok()?;
    let python = python.transpose().ok()?;
    let download = distribution
        .get("binary")
        .map(|binary| download(binary, platform, allowed))
        .transpose()
        .ok()?;
    if npm.is_none() && python.is_none() && download.is_none() {
        return None;
    }
    let from_npm = npm.map(|(package, version, args, env)| Way {
        from: From::Npm { package, version },
        args,
        env,
    });
    let from_python = python.map(|(package, version, args, env)| Way {
        from: From::Python { package, version },
        args,
        env,
    });
    let host = distribution
        .get("binary")
        .and_then(|binary| first_host(binary, allowed));
    let way = match (download, from_npm, from_python) {
        (Some(Ok(way)), _, _) | (_, Some(way), _) | (_, None, Some(way)) => Ok(way),
        (Some(Err(reason)), None, None) => Err(reason),
        (None, None, None) => return None,
    };
    let origin = match &way {
        Ok(way) => way.origin()?,
        Err(_) => AgentOrigin::Download { host: host? },
    };
    Some(Listed {
        id: id.to_owned(),
        name,
        version: version.to_owned(),
        description: line(entry["description"].as_str().unwrap_or_default(), 300)
            .unwrap_or_default(),
        maker: maker(&entry["authors"]),
        license: entry["license"]
            .as_str()
            .and_then(|license| line(license, 60))
            .filter(|license| !license.is_empty())
            .map(|license| {
                if license.eq_ignore_ascii_case("proprietary") {
                    "Proprietary".into()
                } else {
                    license
                }
            }),
        license_url: page(&entry["license_url"]),
        website: page(&entry["website"]),
        repository: page(&entry["repository"]),
        way,
        origin,
    })
}

impl Way {
    pub fn origin(&self) -> Option<AgentOrigin> {
        Some(match &self.from {
            From::Npm { package, version } => AgentOrigin::Npm {
                package: package.clone(),
                version: version.clone(),
            },
            From::Python { package, version } => AgentOrigin::Python {
                package: package.clone(),
                version: version.clone(),
            },
            From::Download { url, .. } => AgentOrigin::Download {
                host: host_of(url)?,
            },
        })
    }
}

type Package = (String, String, Vec<String>, Vec<(String, String)>);

/// The `npx` or `uvx` part of an entry: its package at an exact version, its arguments and its
/// variables. `Some(Err(()))` when the part is there and has another shape.
fn package_of(
    part: Option<&Value>,
    exact: fn(&str) -> Option<(String, String)>,
) -> Option<Result<Package, ()>> {
    let part = part?;
    let read = || {
        let (package, version) = exact(part["package"].as_str()?)?;
        Some((package, version, args(&part["args"])?, env(&part["env"])?))
    };
    Some(read().ok_or(()))
}

/// This computer's file of an entry's `binary` part. `Err` when the part has another shape;
/// `Ok(Err(reason))` when it is sound and has nothing Ghost can use here.
fn download(
    binary: &Value,
    platform: Platform,
    allowed: Allowed<'_>,
) -> Result<Result<Way, String>, ()> {
    let targets = binary.as_object().ok_or(())?;
    if targets.is_empty() || targets.values().any(|target| !target.is_object()) {
        return Err(());
    }
    let mut reason = None;
    for key in platform.keys() {
        let Some(target) = targets.get(*key) else {
            continue;
        };
        let url = target["archive"].as_str().ok_or(())?;
        let program = target["cmd"].as_str().and_then(program_path).ok_or(())?;
        let args = args(&target["args"]).ok_or(())?;
        let env = env(&target["env"]).ok_or(())?;
        if url.len() > 2000 || !allowed(url) {
            return Err(());
        }
        let sha256 = match &target["sha256"] {
            Value::Null => None,
            Value::String(sum) if sum.len() == 64 && sum.bytes().all(|b| b.is_ascii_hexdigit()) => {
                Some(sum.to_ascii_lowercase())
            }
            _ => return Err(()),
        };
        let Some(sha256) = sha256 else {
            reason.get_or_insert_with(|| {
                "The list names no checksum for it, so Ghost cannot tell whether what arrives is the right file. Install it yourself, then add its command under Add your own.".to_owned()
            });
            continue;
        };
        let Some(kind) = kind_of(url) else {
            reason.get_or_insert_with(|| {
                "It comes in a kind of archive Ghost does not open. Install it yourself, then add its command under Add your own.".to_owned()
            });
            continue;
        };
        return Ok(Ok(Way {
            from: From::Download {
                url: url.to_owned(),
                sha256,
                kind,
                program,
            },
            args,
            env,
        }));
    }
    Ok(Err(reason.unwrap_or_else(|| {
        if targets.keys().any(|key| key.starts_with(platform.prefix())) {
            format!(
                "Its {} build is for another kind of processor.",
                platform.name()
            )
        } else {
            format!("Not made for {}.", platform.name())
        }
    })))
}

/// What an address' last part says the file is. A name with no known ending is the program itself.
fn kind_of(url: &str) -> Option<Kind> {
    let url: reqwest::Url = url.parse().ok()?;
    let name = url.path_segments()?.next_back()?.to_ascii_lowercase();
    let ends = |endings: &[&str]| endings.iter().any(|ending| name.ends_with(ending));
    if ends(&[".zip"]) {
        Some(Kind::Zip)
    } else if ends(&[".tar.gz", ".tgz"]) {
        Some(Kind::TarGz)
    } else if ends(&[".tar.bz2", ".tbz2", ".tbz"]) {
        Some(Kind::TarBz2)
    } else if ends(&[
        ".tar", ".gz", ".xz", ".bz2", ".zst", ".7z", ".rar", ".msi", ".dmg", ".pkg", ".deb",
        ".rpm", ".whl", ".jar", ".sh", ".ps1", ".bat", ".cmd",
    ]) {
        None
    } else {
        Some(Kind::Program)
    }
}

/// The host an entry's files come from, from whichever of its platforms names a public one.
fn first_host(binary: &Value, allowed: Allowed<'_>) -> Option<String> {
    binary
        .as_object()?
        .values()
        .filter_map(|target| target["archive"].as_str())
        .find(|url| allowed(url))
        .and_then(host_of)
}

fn host_of(url: &str) -> Option<String> {
    let url: reqwest::Url = url.parse().ok()?;
    url.host_str().map(str::to_owned)
}

/// A program inside an archive, as plain parts below its top: the list writes `./x`, `x.exe` and
/// `./folder\\x.exe` alike. `None` for a path that could mean anything else.
pub(crate) fn program_path(text: &str) -> Option<String> {
    if text.is_empty() || text.len() > 400 || text.starts_with(['/', '\\']) {
        return None;
    }
    let mut parts = Vec::new();
    for part in text.split(['/', '\\']) {
        match part {
            "." => {}
            "" | ".." => return None,
            part if plain_name(part) => parts.push(part),
            _ => return None,
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// A file or folder name every system reads the same way.
pub(crate) fn plain_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix)
            .is_some_and(|rest| rest.len() == 1 && rest.bytes().all(|b| b.is_ascii_digit()))
    };
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        })
        && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !numbered("COM")
        && !numbered("LPT")
}

fn args(value: &Value) -> Option<Vec<String>> {
    let list = match value {
        Value::Null => return Some(Vec::new()),
        Value::Array(list) if list.len() <= 32 => list,
        _ => return None,
    };
    list.iter()
        .map(|arg| {
            arg.as_str()
                .filter(|arg| arg.len() <= 1024 && !arg.chars().any(char::is_control))
                .map(str::to_owned)
        })
        .collect()
}

/// Variables an entry sets for its own program. One that decides what other programs load or
/// where they are found makes the entry unreadable: the list has no business setting it.
fn env(value: &Value) -> Option<Vec<(String, String)>> {
    let map = match value {
        Value::Null => return Some(Vec::new()),
        Value::Object(map) if map.len() <= 32 => map,
        _ => return None,
    };
    map.iter()
        .map(|(name, value)| {
            let value = value
                .as_str()
                .filter(|value| value.len() <= 2048 && !value.chars().any(char::is_control))?;
            (variable_name(name) && !steers_the_system(name))
                .then(|| (name.clone(), value.to_owned()))
        })
        .collect()
}

fn variable_name(name: &str) -> bool {
    name.len() <= 128
        && name
            .bytes()
            .next()
            .is_some_and(|first| first.is_ascii_alphabetic() || first == b'_')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn steers_the_system(name: &str) -> bool {
    let name = name.to_ascii_uppercase();
    matches!(
        name.as_str(),
        "PATH"
            | "PATHEXT"
            | "HOME"
            | "USERPROFILE"
            | "HOMEDRIVE"
            | "HOMEPATH"
            | "APPDATA"
            | "LOCALAPPDATA"
            | "PROGRAMDATA"
            | "SYSTEMROOT"
            | "WINDIR"
            | "COMSPEC"
            | "SHELL"
            | "IFS"
            | "ENV"
            | "BASH_ENV"
            | "ZDOTDIR"
            | "NODE_OPTIONS"
            | "NODE_PATH"
            | "NODE_EXTRA_CA_CERTS"
            | "NODE_TLS_REJECT_UNAUTHORIZED"
            | "JAVA_TOOL_OPTIONS"
            | "HTTP_PROXY"
            | "HTTPS_PROXY"
            | "ALL_PROXY"
            | "SSL_CERT_FILE"
            | "SSL_CERT_DIR"
    ) || [
        "LD_",
        "DYLD_",
        "PYTHON",
        "NPM_CONFIG_",
        "UV_",
        "GIT_",
        "GHOST_",
    ]
    .iter()
    .any(|prefix| name.starts_with(prefix))
}

/// `@scope/name@1.2.3` as its name and its exact version: no range, no tag.
fn npm_package(text: &str) -> Option<(String, String)> {
    let at = text.rfind('@').filter(|at| *at > 0)?;
    let (name, version) = (&text[..at], &text[at + 1..]);
    let part = |part: &str| {
        !part.is_empty()
            && !part.starts_with(['.', '_', '-'])
            && part
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-~".contains(&b))
    };
    let named = name.len() <= 214
        && match name.strip_prefix('@') {
            Some(scoped) => scoped
                .split_once('/')
                .is_some_and(|(scope, name)| part(scope) && part(name)),
            None => part(name),
        };
    (named && exact_semver(version)).then(|| (name.to_owned(), version.to_owned()))
}

/// Three numbers, then an optional pre-release and build: what npm reads as one version.
fn exact_semver(version: &str) -> bool {
    let (version, build) = version.split_once('+').unwrap_or((version, "0"));
    let (numbers, pre) = version.split_once('-').unwrap_or((version, "0"));
    let words = |text: &str| {
        text.split('.').all(|word| {
            !word.is_empty() && word.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    };
    let numbers: Vec<&str> = numbers.split('.').collect();
    version.len() <= 64
        && numbers.len() == 3
        && numbers
            .iter()
            .all(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
        && words(pre)
        && words(build)
}

/// `name==1.2.3` or `name@1.2.3`, as uv reads both.
fn python_package(text: &str) -> Option<(String, String)> {
    let (name, version) = text.split_once("==").or_else(|| text.split_once('@'))?;
    let named = name.len() <= 128
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.ends_with(|c: char| c.is_ascii_alphanumeric());
    let exact = version.len() <= 64
        && version.starts_with(|c: char| c.is_ascii_digit())
        && version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+!_-".contains(&b));
    (named && exact).then(|| (name.to_owned(), version.to_owned()))
}

/// An id is a folder's name and a chat's record of its agent.
pub(crate) fn valid_id(id: &str) -> bool {
    id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !id.starts_with('-')
        && !id.ends_with('-')
        && plain_name(id)
}

pub(crate) fn valid_version(version: &str) -> bool {
    version.len() <= 64
        && version.starts_with(|c: char| c.is_ascii_alphanumeric())
        && version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+_-".contains(&b))
        && !version.contains("..")
        && plain_name(version)
}

/// The makers' names, without the addresses some of them write beside theirs.
fn maker(authors: &Value) -> Option<String> {
    let names: Vec<String> = authors
        .as_array()?
        .iter()
        .take(8)
        .filter_map(|author| {
            let author = author.as_str()?;
            let name = author.split(['<', '(']).next().unwrap_or_default();
            line(name, 60).filter(|name| !name.contains('@'))
        })
        .collect();
    let mut shown = names.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
    if names.len() > 3 {
        shown.push_str(" and others");
    }
    (!shown.is_empty()).then_some(shown)
}

/// A page the person may open, or nothing.
fn page(value: &Value) -> Option<String> {
    let text = value.as_str().filter(|text| text.len() <= 500)?;
    let url: reqwest::Url = text.parse().ok()?;
    ghost_fetch::is_public(&url).then(|| url.to_string())
}

/// The kept list, and the marks of its agents.
#[derive(Debug)]
pub(crate) struct Shelf {
    folder: PathBuf,
    web: Web,
    address: String,
    held: std::sync::Mutex<Held>,
    /// Held while the network is asked: one caller asks at a time.
    asking: tokio::sync::Mutex<()>,
    /// The marks read from the folder so far. `None`: looked for, and not there or not usable.
    marks: std::sync::Mutex<std::collections::HashMap<String, Option<MarkImage>>>,
    /// When a mark was last asked for in this run, so one that does not come is not asked for at
    /// every look at the list.
    marks_asked: std::sync::Mutex<std::collections::HashMap<String, i64>>,
    platform: Platform,
}

/// The list as Ghost holds it.
#[derive(Debug, Clone, Default)]
pub(crate) struct Held {
    loaded: bool,
    pub(crate) agents: Arc<Vec<Listed>>,
    pub(crate) read_at: Option<i64>,
    tried_at: i64,
    /// How often the network was asked in this run.
    asked: u64,
    /// Why the last read gave nothing new.
    pub(crate) trouble: Option<String>,
}

impl Held {
    pub(crate) fn get(&self, id: &str) -> Option<&Listed> {
        self.agents.iter().find(|agent| agent.id == id)
    }

    fn due(&self, wanted: Wanted, now: i64) -> bool {
        let age = |since: i64| now.saturating_sub(since);
        match wanted {
            Wanted::Kept => false,
            Wanted::Now => true,
            Wanted::Fresh => {
                let old = self
                    .read_at
                    .is_none_or(|read| !(0..FRESH_MS).contains(&age(read)));
                old && !(self.tried_at > 0 && (0..RETRY_MS).contains(&age(self.tried_at)))
            }
        }
    }

    /// Whether the copy is older than Ghost likes.
    pub(crate) fn stale(&self, now: i64) -> bool {
        self.read_at
            .is_none_or(|read| !(0..FRESH_MS).contains(&now.saturating_sub(read)))
    }
}

/// How much a caller wants the list to be new.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Wanted {
    /// The copy Ghost holds; the network is not asked.
    Kept,
    /// Asked again when the copy is older than six hours.
    Fresh,
    /// Asked again now: the person pressed Refresh.
    Now,
}

#[derive(Serialize, Deserialize)]
struct Kept {
    version: u32,
    read_at: i64,
    list: Value,
}

impl Shelf {
    pub(crate) fn new(folder: PathBuf, web: Web, address: String, platform: Platform) -> Shelf {
        Shelf {
            folder,
            web,
            address,
            held: std::sync::Mutex::new(Held::default()),
            asking: tokio::sync::Mutex::new(()),
            marks: std::sync::Mutex::new(Default::default()),
            marks_asked: std::sync::Mutex::new(Default::default()),
            platform,
        }
    }

    fn file(&self) -> PathBuf {
        self.folder.join("registry.json")
    }

    /// The list as Ghost holds it now, without waiting for anything: empty until it was first
    /// asked for with [`list`](Self::list).
    pub(crate) fn snapshot(&self) -> Held {
        locked(&self.held).clone()
    }

    /// The list. One caller asks the network at a time; the others take its answer.
    pub(crate) async fn list(&self, wanted: Wanted, now: i64) -> Held {
        self.load().await;
        let before = self.snapshot();
        if !before.due(wanted, now) {
            return before;
        }
        let _asking = self.asking.lock().await;
        let held = self.snapshot();
        if held.asked != before.asked || !held.due(wanted, now) {
            return held;
        }
        let answer = self.fetch(now).await;
        let mut held = locked(&self.held);
        held.tried_at = now;
        held.asked += 1;
        match answer {
            Ok(agents) => {
                held.agents = Arc::new(agents);
                held.read_at = Some(now);
                held.trouble = None;
            }
            Err(trouble) => held.trouble = Some(trouble),
        }
        held.clone()
    }

    /// The copy from the folder, the first time.
    async fn load(&self) {
        if self.snapshot().loaded {
            return;
        }
        let (file, platform, web) = (self.file(), self.platform, self.web.clone());
        let kept = tokio::task::spawn_blocking(move || read_kept(&file, platform, &web))
            .await
            .ok()
            .flatten();
        let mut held = locked(&self.held);
        if held.loaded {
            return;
        }
        held.loaded = true;
        if let Some((agents, read_at)) = kept {
            held.agents = Arc::new(agents);
            held.read_at = Some(read_at);
        }
    }

    async fn fetch(&self, now: i64) -> Result<Vec<Listed>, String> {
        let bytes = self
            .web
            .read(&self.address, MAX_DOCUMENT, Duration::from_secs(20))
            .await
            .map_err(|error| format!("Ghost could not read the list: {error}."))?;
        let (file, platform, web) = (self.file(), self.platform, self.web.clone());
        tokio::task::spawn_blocking(move || {
            let agents = read_for(&bytes, platform, &|url| public(url) || web.allows(url))
                .map_err(str::to_owned)?;
            // An empty list is no list: the kept copy says more.
            if agents.is_empty() {
                return Err("The list came back empty.".to_owned());
            }
            if let Err(error) = keep(&file, &bytes, now) {
                tracing::warn!(%error, "the list of agents could not be kept");
            }
            Ok(agents)
        })
        .await
        .map_err(|_| "The list could not be read.".to_owned())?
    }

    /// An agent's mark, when Ghost holds one it can draw. Reads a small file the first time.
    pub(crate) fn mark(&self, id: &str) -> Option<MarkImage> {
        if !valid_id(id) {
            return None;
        }
        locked(&self.marks)
            .entry(id.to_owned())
            .or_insert_with(|| {
                std::fs::read(self.mark_file(id))
                    .ok()
                    .and_then(|bytes| mark_image(&bytes))
            })
            .clone()
    }

    fn mark_file(&self, id: &str) -> PathBuf {
        self.folder.join("marks").join(format!("{id}.svg"))
    }

    /// Fetches the marks Ghost does not hold yet, or has held for a month, beside the list's own
    /// address. True when one arrived. A mark that does not come is letters, never an error.
    pub(crate) async fn fetch_marks(&self, ids: Vec<String>, now: i64) -> bool {
        use futures::StreamExt;
        let Some(beside) = self
            .address
            .rfind('/')
            .map(|end| self.address[..=end].to_owned())
        else {
            return false;
        };
        let due: Vec<String> = ids
            .into_iter()
            .filter(|id| valid_id(id) && self.mark_is_due(id, now))
            .filter(|id| {
                let mut asked = locked(&self.marks_asked);
                let lately = asked
                    .get(id)
                    .is_some_and(|at| (0..RETRY_MS).contains(&now.saturating_sub(*at)));
                if !lately {
                    asked.insert(id.clone(), now);
                }
                !lately
            })
            .collect();
        let arrived = futures::stream::iter(due.into_iter().map(|id| {
            let url = format!("{beside}{id}.svg");
            async move {
                let bytes = self
                    .web
                    .read(&url, MAX_MARK, Duration::from_secs(15))
                    .await
                    .ok()?;
                let mark = mark_image(&bytes);
                let file = self.mark_file(&id);
                // What cannot be drawn is kept too, as an empty file: it is not asked for again
                // until it is due.
                let bytes = if mark.is_some() { bytes } else { Vec::new() };
                tokio::task::spawn_blocking(move || {
                    let _ = file.parent().map(std::fs::create_dir_all);
                    if let Err(error) = replace(&file, &bytes) {
                        tracing::warn!(%error, "an agent's mark could not be kept");
                    }
                })
                .await
                .ok()?;
                let drawn = mark.is_some();
                locked(&self.marks).insert(id, mark);
                Some(drawn)
            }
        }))
        .buffer_unordered(6)
        .collect::<Vec<_>>()
        .await;
        arrived.into_iter().flatten().any(|drawn| drawn)
    }

    fn mark_is_due(&self, id: &str, now: i64) -> bool {
        let Ok(changed) = std::fs::metadata(self.mark_file(id)).and_then(|file| file.modified())
        else {
            return true;
        };
        let changed = changed
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .and_then(|since| i64::try_from(since.as_millis()).ok())
            .unwrap_or_default();
        now.saturating_sub(changed) >= MARK_MS
    }
}

fn locked<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn read_kept(file: &Path, platform: Platform, web: &Web) -> Option<(Vec<Listed>, i64)> {
    let size = std::fs::metadata(file).ok()?.len();
    if size > MAX_DOCUMENT as u64 + 1024 {
        return None;
    }
    let kept: Kept = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    if kept.version != 1 {
        return None;
    }
    // Read by the same rules as one from the network: a newer Ghost may know better, and what is
    // on disk is not trusted more.
    let list = serde_json::to_vec(&kept.list).ok()?;
    let agents = read_for(&list, platform, &|url| public(url) || web.allows(url)).ok()?;
    (!agents.is_empty()).then_some((agents, kept.read_at))
}

fn keep(file: &Path, bytes: &[u8], now: i64) -> std::io::Result<()> {
    let list: Value = serde_json::from_slice(bytes)?;
    let kept = serde_json::to_vec(&Kept {
        version: 1,
        read_at: now,
        list,
    })?;
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    replace(file, &kept)
}

/// The whole file or none of it.
pub(crate) fn replace(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let folder = file
        .parent()
        .ok_or_else(|| std::io::Error::other("a file without a folder"))?;
    // Named after the file, so that what a write leaves behind is known for Ghost's.
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let mut part = tempfile::Builder::new()
        .prefix(&format!(".{name}.tmp-"))
        .tempfile_in(folder)?;
    part.write_all(bytes)?;
    part.as_file().sync_all()?;
    part.persist(file).map_err(|error| error.error)?;
    Ok(())
}

/// A drawing somebody else made, as an image's own address, when it is one still SVG and nothing
/// more. It is only ever drawn as an image, where nothing in it runs or loads; what moves by
/// itself, or carries another file's entities, is refused all the same.
fn mark_image(bytes: &[u8]) -> Option<MarkImage> {
    if bytes.is_empty() || bytes.len() > MAX_MARK {
        return None;
    }
    let text = std::str::from_utf8(bytes)
        .ok()?
        .trim_start_matches('\u{feff}');
    let lower = text.to_ascii_lowercase();
    if !lower.trim_start().starts_with("<svg") && !lower.trim_start().starts_with("<?xml") {
        return None;
    }
    if !lower.contains("<svg") || !lower.contains("</svg>") {
        return None;
    }
    const REFUSED: &[&str] = &[
        "<!doctype",
        "<!entity",
        "<script",
        "<foreignobject",
        "<animate",
        "<set",
        "@keyframes",
        "@import",
        "<image",
        "<iframe",
    ];
    if REFUSED.iter().any(|refused| lower.contains(refused)) {
        return None;
    }
    Some(MarkImage {
        address: data_address(text),
        plain: one_colour(&lower),
    })
}

/// Whether a drawing names no colour of its own, or one alone: its shape says it all, so it can
/// be drawn in the look's ink.
fn one_colour(svg: &str) -> bool {
    if svg.contains("gradient") || svg.contains("<pattern") || svg.contains("<filter") {
        return false;
    }
    let mut colours: Vec<String> = Vec::new();
    for name in ["fill", "stroke", "stop-color", "color"] {
        for (at, _) in svg.match_indices(name) {
            // `fill-rule` and `stroke-width` are other words.
            let before = svg[..at].chars().next_back();
            if before.is_some_and(|c| c.is_ascii_alphanumeric() || c == '-') {
                continue;
            }
            let rest = svg[at + name.len()..].trim_start();
            let value = if let Some(rest) = rest.strip_prefix('=') {
                let rest = rest.trim_start();
                let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\''));
                quote.and_then(|quote| rest[1..].split(quote).next())
            } else if let Some(rest) = rest.strip_prefix(':') {
                rest.split([';', '}', '"', '\'', '<']).next()
            } else {
                None
            };
            let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
                continue;
            };
            let value = match value {
                "none" | "transparent" | "inherit" => continue,
                "currentcolor" | "black" | "#000" | "#000000" => "ink",
                value => value,
            };
            if !colours.iter().any(|known| known == value) {
                colours.push(value.to_owned());
            }
        }
    }
    colours.len() <= 1
}

/// `data:image/svg+xml` and the drawing, escaped for an attribute and for a style alike.
fn data_address(svg: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut address = String::with_capacity(svg.len() * 3 / 2 + 40);
    address.push_str("data:image/svg+xml;charset=utf-8,");
    for byte in svg.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~/:=,; ".contains(&byte) {
            address.push(byte as char);
        } else {
            address.push('%');
            address.push(HEX[usize::from(byte >> 4)] as char);
            address.push(HEX[usize::from(byte & 15)] as char);
        }
    }
    address
}

#[cfg(test)]
pub(crate) mod tests;
