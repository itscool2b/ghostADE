//! Agents the person added (docs/more-agents.md): one of the public list ([`crate::registry`]),
//! which Ghost puts into its own folder, or a command of the person's own.
//!
//! ```text
//! <data root>/agents/
//!   agents.json                  the agents, each with what starts it
//!   registry.json, marks/        the public list's last good copy
//!   installed/<id>/<version>/    one agent's program, a folder for each version
//!   leftover/                    programs nobody needs any more, until they are deleted
//!   empty/                       where an agent runs while Ghost asks what it can do
//! ```
//!
//! - Nothing here runs or is fetched by itself. Both follow a press of the person's own, and
//!   detection only looks whether a program is still where it was put.
//! - An agent's line in `agents.json` is written last. A folder without one is left over from
//!   something that stopped halfway, and goes at the next start; so does the version before an
//!   update, which a chat may still be running from.
//! - The file is never written over while it cannot be read, and an entry this version does not
//!   understand stays in it as it is.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use ghost_fetch::Web;
use ghost_process::{EnvKey, EnvMap, find_program};
use ghost_protocol::added::{
    AddStep, AddedAgent, AddingAgent, AgentAnswer, AgentOrigin, MarkImage, OwnCommand,
};
use ghost_protocol::agents::LatestRelease;
use ghost_protocol::plugins::HarnessStatus;
use ghost_protocol::{DriverKind, Millis};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;

use crate::catalog::{AgentSpec, Recipe};
use crate::install::{create_private, inside};
use crate::registry::{self, Held as List, Listed, Platform, Shelf};

pub(crate) mod place;

const FILE: &str = "agents.json";
const LOCK: &str = "agents.lock";

/// What Ghost makes in the folder of added agents, for whoever deletes it: the folder's name is
/// one anybody may use.
pub const ENTRIES: &[&str] = &[
    FILE,
    LOCK,
    LEFTOVER,
    "installed",
    "empty",
    "registry.json",
    "marks",
];

/// How long a change waits for another Ghost's. One takes milliseconds, but on a computer that is
/// very busy it takes seconds, and what waits may be the end of a long download.
const PATIENCE: Duration = Duration::from_secs(30);

const BUSY: &str = "Another Ghost is changing your agents. Try again in a moment.";
const LEFTOVER: &str = "leftover";
const VERSION: u32 = 1;
const MAX_FILE: u64 = 16 * 1024 * 1024;
/// More agents than anybody has are a damaged file, or somebody else's.
const MAX_AGENTS: usize = 64;
/// Removed agents whose names are remembered for their chats.
const MAX_REMOVED: usize = 200;
/// The start of an id Ghost gives a command of the person's own. No entry of the list has it.
const OWN: &str = "own-";

/// A variable of an added agent, sealed by whoever holds the key: here it is only carried.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SealedVariable {
    pub name: String,
    pub secret: bool,
    pub nonce: Vec<u8>,
    pub sealed: Vec<u8>,
    pub updated_at: Millis,
}

/// A command of the person's own, checked and ready to be kept.
#[derive(Debug, Clone)]
pub struct OwnAgent {
    /// From [`Detector::own_agent_id`](crate::Detector::own_agent_id), or that of the one to change.
    pub id: String,
    pub name: String,
    pub command: OwnCommand,
    pub variables: Vec<SealedVariable>,
}

/// Where the list and the packages are asked for. Only a test names other places.
#[derive(Debug, Clone)]
pub struct Sources {
    pub web: Web,
    pub list: String,
    /// npm's registry and Python's index, for how large a package is.
    pub npm: String,
    pub python: String,
    pub platform: Platform,
}

impl Sources {
    pub fn public() -> Result<Sources, ghost_fetch::DownloadError> {
        Ok(Sources {
            web: Web::public()?,
            list: registry::ADDRESS.into(),
            npm: "https://registry.npmjs.org".into(),
            python: "https://pypi.org/pypi".into(),
            platform: Platform::here(),
        })
    }
}

/// The program Ghost put into `installed/<id>/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Program {
    /// Its version's folder.
    pub(crate) folder: String,
    /// The file inside it, with `/` between its parts.
    pub(crate) file: String,
    /// Node.js runs it.
    #[serde(default)]
    pub(crate) node: bool,
}

/// One added agent, as `agents.json` keeps it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Record {
    pub(crate) id: String,
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) description: String,
    pub(crate) origin: AgentOrigin,
    /// The list's version of it. Empty for a command of the person's own.
    #[serde(default)]
    pub(crate) version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) maker: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) website: Option<String>,
    /// What Ghost installed; `None` for a command of the person's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) program: Option<Program>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) command: Option<OwnCommand>,
    /// The list's arguments and variables for it.
    #[serde(default)]
    pub(crate) args: Vec<String>,
    #[serde(default)]
    pub(crate) env: Vec<(String, String)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) size: Option<u64>,
    #[serde(default)]
    pub(crate) variables: Vec<SealedVariable>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) answer: Option<AgentAnswer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) trouble: Option<String>,
    #[serde(default)]
    pub(crate) unattended: bool,
    /// The way to sign in that worked last, by the agent's own id for it: a chat's start asks for
    /// it again where the agent wants that.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) signed_in_with: Option<String>,
    #[serde(default)]
    pub(crate) added_at: Millis,
    /// What a newer Ghost wrote beside this.
    #[serde(flatten)]
    rest: serde_json::Map<String, Value>,
}

impl Record {
    /// A record for what was just put in place. What the person chose for the same agent before
    /// (its variables, whether it may start on its own) comes from `before`.
    pub(crate) fn listed(
        listed: &Listed,
        way: &registry::Way,
        placed: place::Placed,
        before: Option<&Record>,
        now: Millis,
    ) -> Record {
        Record {
            id: listed.id.clone(),
            name: listed.name.clone(),
            description: listed.description.clone(),
            origin: listed.origin.clone(),
            version: listed.version.clone(),
            maker: listed.maker.clone(),
            license: listed.license.clone(),
            website: listed.website.clone().or_else(|| listed.repository.clone()),
            program: Some(placed.program),
            command: None,
            args: way.args.clone(),
            env: way.env.clone(),
            size: Some(placed.size),
            variables: before.map(|b| b.variables.clone()).unwrap_or_default(),
            answer: before.and_then(|b| b.answer.clone()),
            trouble: None,
            unattended: before.is_some_and(|b| b.unattended),
            signed_in_with: before.and_then(|b| b.signed_in_with.clone()),
            added_at: before.map_or(now, |b| b.added_at),
            rest: before.map(|b| b.rest.clone()).unwrap_or_default(),
        }
    }

    /// A record for a command of the person's own, new or changed.
    pub(crate) fn own(own: OwnAgent, before: Option<&Record>, now: Millis) -> Record {
        // What another command said of itself says nothing about this one.
        let same = before.filter(|before| before.command.as_ref() == Some(&own.command));
        Record {
            id: own.id,
            name: own.name,
            description: "A command of your own.".into(),
            origin: AgentOrigin::Command,
            version: String::new(),
            maker: None,
            license: None,
            website: None,
            program: None,
            command: Some(own.command),
            args: Vec::new(),
            env: Vec::new(),
            size: None,
            variables: own.variables,
            answer: same.and_then(|before| before.answer.clone()),
            trouble: same.and_then(|before| before.trouble.clone()),
            unattended: before.is_some_and(|before| before.unattended),
            signed_in_with: same.and_then(|before| before.signed_in_with.clone()),
            added_at: before.map_or(now, |before| before.added_at),
            rest: before.map(|before| before.rest.clone()).unwrap_or_default(),
        }
    }

    /// Whether every part is one Ghost would have written: the file lies on a disk where anything
    /// may have changed it, and its ids and paths name folders.
    fn sound(&self) -> bool {
        let whole = match (&self.program, &self.command, &self.origin) {
            (Some(program), None, origin) => {
                !matches!(origin, AgentOrigin::Command)
                    && registry::valid_version(&program.folder)
                    && registry::program_path(&program.file).is_some()
                    && self.args.len() <= 64
                    && self.env.len() <= 64
            }
            (None, Some(command), AgentOrigin::Command) => check_command(command).is_ok(),
            _ => false,
        };
        whole
            && registry::valid_id(&self.id)
            && crate::catalog::get(&self.id).is_none()
            && registry::line(&self.name, 60).as_deref() == Some(self.name.as_str())
    }

    /// The version a person sees: the list's, or what a command of their own says it is.
    pub(crate) fn shown_version(&self) -> Option<&str> {
        Some(self.version.as_str())
            .filter(|version| !version.is_empty())
            .or_else(|| self.answer.as_ref()?.version.as_deref())
    }

    /// How it starts, for the person's own eyes.
    fn label(&self) -> String {
        match &self.command {
            Some(command) => format!("{} {}", command.program, command.arguments)
                .trim_end()
                .to_owned(),
            None => std::iter::once(self.id.as_str())
                .chain(self.args.iter().map(String::as_str))
                .collect::<Vec<_>>()
                .join(" "),
        }
    }

    fn entry(&self, mark: Option<MarkImage>) -> AddedAgent {
        AddedAgent {
            origin: self.origin.clone(),
            maker: self.maker.clone(),
            license: self.license.clone(),
            website: self.website.clone(),
            mark,
            size: self.size,
            command: self.command.clone(),
            variables: self
                .variables
                .iter()
                .map(|variable| variable.name.clone())
                .collect(),
            answer: self.answer.clone(),
            trouble: self.trouble.clone(),
            unattended: self.unattended,
        }
    }
}

/// The names of the agents people added, the removed ones among them: chats keep only an id.
static NAMES: LazyLock<Mutex<BTreeMap<String, String>>> = LazyLock::new(Mutex::default);

/// What an agent is called, for text about a chat it worked in: one of Ghost's own, one the person
/// added, or one they removed since.
pub fn name_of(id: &str) -> Option<String> {
    match crate::catalog::get(id) {
        Some(spec) => Some(spec.name.to_owned()),
        None => lock(&NAMES).get(id).cloned(),
    }
}

/// Learns the names of the agents as they are recorded now.
pub(crate) fn learn_names(removed: BTreeMap<String, String>, records: &[Arc<Record>]) {
    let mut names = lock(&NAMES);
    names.extend(removed);
    names.extend(
        records
            .iter()
            .map(|record| (record.id.clone(), record.name.clone())),
    );
}

/// Checks a command as a person typed it, without looking for its program.
pub(crate) fn check_command(command: &OwnCommand) -> Result<Vec<String>, String> {
    let program = unquoted(&command.program);
    if program.is_empty() {
        return Err("Say which command starts it.".into());
    }
    if program.len() > 2048 || program.chars().any(char::is_control) {
        return Err("The command cannot be used as it is written.".into());
    }
    if command.arguments.len() > 16 * 1024 {
        return Err("The arguments are longer than Ghost keeps.".into());
    }
    split_arguments(&command.arguments, cfg!(windows))
}

/// A path pasted with the quotes around it, without them.
fn unquoted(program: &str) -> &str {
    let program = program.trim();
    ['"', '\'']
        .iter()
        .find_map(|quote| program.strip_prefix(*quote)?.strip_suffix(*quote))
        .unwrap_or(program)
}

/// The words of one line of arguments, as a terminal reads them: apart by spaces, together inside
/// quotes. Nothing in the line is replaced or run: `$NAME`, `~` and `|` are ordinary characters.
///
/// `windows` picks how a backslash reads. There it is a part of a path, and only one before a
/// double quote says that the quote is meant; elsewhere it makes the next character ordinary.
pub fn split_arguments(line: &str, windows: bool) -> Result<Vec<String>, String> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut quote: Option<char> = None;
    let mut characters = line.chars().peekable();
    while let Some(c) = characters.next() {
        match (quote, c) {
            (Some(open), c) if c == open => quote = None,
            (Some('\''), c) => word.get_or_insert_default().push(c),
            (_, '\\') if windows => {
                // Windows' own rule: only backslashes right before a double quote are special, two
                // for one, and an odd one makes the quote ordinary.
                let mut run = 1;
                while characters.next_if_eq(&'\\').is_some() {
                    run += 1;
                }
                let word = word.get_or_insert_default();
                if characters.peek() == Some(&'"') {
                    word.extend(std::iter::repeat_n('\\', run / 2));
                    if run % 2 == 1 {
                        word.push('"');
                        characters.next();
                    }
                } else {
                    word.extend(std::iter::repeat_n('\\', run));
                }
            }
            (open, '\\') => {
                let word = word.get_or_insert_default();
                match characters.peek().copied() {
                    Some(next) if open.is_none() || matches!(next, '"' | '\\' | '$' | '`') => {
                        word.push(next);
                        characters.next();
                    }
                    _ => word.push('\\'),
                }
            }
            (None, '"') => {
                quote = Some('"');
                word.get_or_insert_default();
            }
            // An apostrophe inside a word is one; Windows itself knows no such quotes at all, and
            // a line copied from a guide has them around whole words.
            (None, '\'') if !windows || word.is_none() => {
                quote = Some('\'');
                word.get_or_insert_default();
            }
            (None, c) if c.is_whitespace() => words.extend(word.take()),
            (_, c) if c.is_control() => {
                return Err("The arguments hold a character that cannot be typed.".into());
            }
            (_, c) => word.get_or_insert_default().push(c),
        }
    }
    if quote.is_some() {
        return Err("A quote in the arguments is not closed.".into());
    }
    words.extend(word);
    if words.len() > 256 {
        return Err("There are more arguments than Ghost keeps.".into());
    }
    Ok(words)
}

/// Where a command of the person's own is now, or why it cannot be started, in a sentence.
pub(crate) fn find_own(program: &str, env: &EnvMap) -> Result<PathBuf, String> {
    let program = unquoted(program);
    let path = match program
        .strip_prefix("~/")
        .or_else(|| program.strip_prefix("~\\"))
    {
        Some(rest) => home(env).map(|home| home.join(rest)),
        None => None,
    }
    .unwrap_or_else(|| PathBuf::from(program));
    if !path.is_absolute() {
        if path.components().count() != 1 {
            return Err(
                "Give the program's whole path, or a name that is found on your PATH.".into(),
            );
        }
        let found =
            find_program(program, env).ok_or(format!("{program} was not found on your PATH."))?;
        return startable(found);
    }
    if path.is_dir() {
        return Err(format!("{} is a folder.", path.display()));
    }
    if !path.is_file() {
        return Err(format!("There is no program at {}.", path.display()));
    }
    startable(path)
}

fn home(env: &EnvMap) -> Option<PathBuf> {
    env.get(&EnvKey::from(if cfg!(windows) {
        "USERPROFILE"
    } else {
        "HOME"
    }))
    .map(PathBuf::from)
    .filter(|home| home.is_absolute())
}

/// A file the system starts by itself.
fn startable(path: PathBuf) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let known = path.extension().is_some_and(|extension| {
            ["exe", "com", "cmd", "bat"]
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        });
        if !known {
            return Err(format!(
                "Windows cannot start {} by itself. Give the program that runs it, such as node or python, and this file as its first argument.",
                path.display()
            ));
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let runs = std::fs::metadata(&path)
            .is_ok_and(|file| file.is_file() && file.permissions().mode() & 0o111 != 0);
        if !runs {
            return Err(format!(
                "{} is not marked as a program. Give the program that runs it, or make it one with chmod +x.",
                path.display()
            ));
        }
    }
    Ok(path)
}

/// `text` for the life of the program, each text once. [`AgentSpec`] is made of such strings, and an
/// agent the person adds brings its own: what stays behind is its name and its description.
fn lasting(text: &str) -> &'static str {
    static KEPT: LazyLock<Mutex<HashSet<&'static str>>> = LazyLock::new(Default::default);
    let mut kept = lock(&KEPT);
    if let Some(known) = kept.get(text) {
        return known;
    }
    let text: &'static str = Box::leak(text.to_owned().into_boxed_str());
    kept.insert(text);
    text
}

/// The agent as the rest of Ghost knows agents.
fn spec(record: &Record) -> &'static AgentSpec {
    let id = lasting(&record.id);
    Box::leak(Box::new(AgentSpec {
        id,
        agent: id,
        connection: "ACP",
        name: lasting(&record.name),
        description: lasting(&record.description),
        kind: DriverKind::Acp,
        dialect: "added",
        recipe: Recipe::Added,
        startup_timeout: Duration::from_secs(60),
        turns_survive_process: false,
        daemons: Vec::new(),
        // Nobody tried a version of it with Ghost.
        last_verified: "",
    }))
}

/// The catalog and the added agents after it. A spec that says the same as before is the same one.
pub(crate) fn specs(
    before: &[&'static AgentSpec],
    records: &[Arc<Record>],
) -> Vec<&'static AgentSpec> {
    let mut specs: Vec<&'static AgentSpec> = crate::catalog::catalog().iter().collect();
    specs.extend(records.iter().map(|record| {
        before
            .iter()
            .copied()
            .find(|spec| {
                spec.recipe == Recipe::Added
                    && spec.id == record.id
                    && spec.name == record.name
                    && spec.description == record.description
            })
            .unwrap_or_else(|| spec(record))
    }));
    specs
}

/// What the file says.
#[derive(Debug, Clone, Default)]
pub(crate) struct Held {
    pub(crate) records: Vec<Arc<Record>>,
    /// Entries this version cannot use, kept as they are.
    strange: Vec<Value>,
    /// The names of agents that were removed: their chats still say whose they are.
    pub(crate) removed: BTreeMap<String, String>,
}

impl Held {
    pub(crate) fn get(&self, id: &str) -> Option<&Arc<Record>> {
        self.records.iter().find(|record| record.id == id)
    }

    /// `record` in the place of the one with its id, or after the others.
    pub(crate) fn put(&mut self, record: Record) {
        self.removed.remove(&record.id);
        let record = Arc::new(record);
        match self.records.iter_mut().find(|old| old.id == record.id) {
            Some(old) => *old = record,
            None => self.records.push(record),
        }
    }

    /// Changes one agent's record.
    pub(crate) fn edit(
        &mut self,
        id: &str,
        change: impl FnOnce(&mut Record),
    ) -> Result<(), String> {
        let record = self
            .records
            .iter_mut()
            .find(|record| record.id == id)
            .ok_or(GONE)?;
        change(Arc::make_mut(record));
        Ok(())
    }

    /// Takes an agent out; its name stays for its chats.
    pub(crate) fn take(&mut self, id: &str) -> Result<Arc<Record>, String> {
        let at = self
            .records
            .iter()
            .position(|record| record.id == id)
            .ok_or(GONE)?;
        let record = self.records.remove(at);
        while self.removed.len() >= MAX_REMOVED {
            self.removed.pop_first();
        }
        self.removed.insert(record.id.clone(), record.name.clone());
        Ok(record)
    }
}

pub(crate) const GONE: &str = "This agent is not among the ones you added.";
pub(crate) const NOT_OURS: &str = "Ghost did not install it. Update it the way you installed it.";
pub(crate) const UNLISTED: &str =
    "It is no longer in the public list, so Ghost hears of no newer one.";

#[derive(Serialize, Deserialize)]
struct Saved {
    version: u32,
    #[serde(default)]
    agents: Vec<Value>,
    #[serde(default)]
    removed: BTreeMap<String, String>,
}

/// How far an agent being added is, and the way to stop it.
#[derive(Debug)]
struct Adding {
    name: String,
    step: AddStep,
    stop: watch::Sender<bool>,
}

/// The added agents of this computer.
#[derive(Debug)]
pub(crate) struct Added {
    folder: PathBuf,
    pub(crate) sources: Sources,
    pub(crate) shelf: Shelf,
    held: Mutex<Held>,
    /// One change of the file at a time in this process; the lock file is for other ones.
    changing: Mutex<()>,
    /// Why the file could not be read.
    trouble: Mutex<Option<String>>,
    adding: Mutex<BTreeMap<String, Adding>>,
    /// Sizes asked for in this run, by id and version.
    pub(crate) sizes: Mutex<BTreeMap<(String, String), Option<u64>>>,
}

impl Added {
    /// Reads the file. It blocks for as long as a small file takes.
    pub(crate) fn open(folder: PathBuf, sources: Sources) -> Added {
        let (held, trouble) = match read(&folder.join(FILE)) {
            Ok(held) => (held, None),
            Err(trouble) => {
                tracing::warn!(%trouble, "the added agents could not be read");
                (Held::default(), Some(trouble))
            }
        };
        Added {
            shelf: Shelf::new(
                folder.clone(),
                sources.web.clone(),
                sources.list.clone(),
                sources.platform,
            ),
            folder,
            sources,
            held: Mutex::new(held),
            changing: Mutex::new(()),
            trouble: Mutex::new(trouble),
            adding: Mutex::new(BTreeMap::new()),
            sizes: Mutex::new(BTreeMap::new()),
        }
    }

    pub(crate) fn trouble(&self) -> Option<String> {
        lock(&self.trouble).clone()
    }

    pub(crate) fn records(&self) -> Vec<Arc<Record>> {
        lock(&self.held).records.clone()
    }

    pub(crate) fn record(&self, id: &str) -> Option<Arc<Record>> {
        lock(&self.held).get(id).cloned()
    }

    pub(crate) fn removed(&self) -> BTreeMap<String, String> {
        lock(&self.held).removed.clone()
    }

    /// `installed/<id>`.
    pub(crate) fn home(&self, id: &str) -> PathBuf {
        self.folder.join("installed").join(id)
    }

    /// A folder with nothing in it, where a program runs while Ghost asks what it can do.
    pub(crate) fn empty(&self) -> Result<PathBuf, String> {
        let empty = self.folder.join("empty");
        create_private(&empty)?;
        Ok(empty)
    }

    /// The program Ghost installed for `record`, when it is still there.
    pub(crate) fn installed(&self, record: &Record) -> Option<PathBuf> {
        let program = record.program.as_ref()?;
        let folder = self.home(&record.id).join(&program.folder);
        inside(&folder, Path::new(&program.file)).filter(|file| file.is_file())
    }

    /// Where the agents' programs are now, so that one that changes is noticed. It blocks.
    pub(crate) fn programs(&self, env: &EnvMap) -> Vec<PathBuf> {
        self.records()
            .iter()
            .filter_map(|record| match &record.command {
                Some(command) => find_own(&command.program, env).ok(),
                None => self.installed(record),
            })
            .collect()
    }

    /// Changes the file and what is held here, both or neither. The file is read first: another
    /// Ghost on this computer may have changed it. It blocks.
    pub(crate) fn change<T>(
        &self,
        change: impl FnOnce(&mut Held) -> Result<T, String>,
    ) -> Result<T, String> {
        let _changing = lock(&self.changing);
        create_private(&self.folder)?;
        let _alone = alone(&self.folder.join(LOCK), PATIENCE)?;
        let file = self.folder.join(FILE);
        let mut held = read(&file)?;
        let result = change(&mut held)?;
        if held.records.len() > MAX_AGENTS {
            return Err(format!("Ghost keeps at most {MAX_AGENTS} added agents."));
        }
        write(&file, &held)?;
        *lock(&self.held) = held;
        *lock(&self.trouble) = None;
        Ok(result)
    }

    // ---- What is being added ----

    pub(crate) fn adding(&self) -> Vec<AddingAgent> {
        lock(&self.adding)
            .iter()
            .map(|(id, adding)| AddingAgent {
                id: id.clone(),
                name: adding.name.clone(),
                step: adding.step.clone(),
            })
            .collect()
    }

    pub(crate) fn is_adding(&self, id: &str) -> bool {
        lock(&self.adding)
            .get(id)
            .is_some_and(|adding| !matches!(adding.step, AddStep::Failed { .. }))
    }

    /// Takes the place of `id` among what is being added; `Err` while it is there already.
    pub(crate) fn begin(&self, id: &str, name: &str) -> Result<watch::Receiver<bool>, String> {
        let mut adding = lock(&self.adding);
        if adding
            .get(id)
            .is_some_and(|adding| !matches!(adding.step, AddStep::Failed { .. }))
        {
            return Err(format!("{name} is being added already."));
        }
        let stop = watch::Sender::new(false);
        let stopped = stop.subscribe();
        adding.insert(
            id.to_owned(),
            Adding {
                name: name.to_owned(),
                step: AddStep::Installing,
                stop,
            },
        );
        Ok(stopped)
    }

    pub(crate) fn step(&self, id: &str, step: AddStep) {
        if let Some(adding) = lock(&self.adding).get_mut(id) {
            adding.step = step;
        }
    }

    /// Stops an agent being added, or puts away one that failed. Once its program is in place
    /// there is nothing to stop.
    pub(crate) fn stop(&self, id: &str) {
        let mut adding = lock(&self.adding);
        match adding.get(id).map(|adding| &adding.step) {
            Some(AddStep::Failed { .. }) => {
                adding.remove(id);
            }
            Some(AddStep::Downloading { .. } | AddStep::Installing) => {
                if let Some(adding) = adding.get(id) {
                    adding.stop.send_replace(true);
                }
            }
            Some(AddStep::Checking) | None => {}
        }
    }

    pub(crate) fn finish(&self, id: &str) {
        lock(&self.adding).remove(id);
    }

    // ---- What an entry shows ----

    pub(crate) fn dress(
        &self,
        record: &Record,
        entry: &mut ghost_protocol::session::AgentEntry,
        now: Millis,
    ) {
        use ghost_protocol::session::Availability;
        entry.launch = record.label();
        entry.added = Some(record.entry(if record.program.is_some() {
            self.shelf.mark(&record.id)
        } else {
            None
        }));
        if let Availability::Ready { .. } = entry.availability {
            let (latest, standing) = standing(record, &self.shelf.snapshot(), now);
            entry.latest_release = latest;
            entry.harness = Some(standing);
        }
    }

    /// Takes what no record names out of `installed`: programs whose adding stopped halfway, the
    /// version before an update, agents whose folder was in use when they were removed. Only for
    /// the app's own start, when none of them runs and none is being added. It moves them and
    /// deletes nothing ([`delete_leftover`](Self::delete_leftover)), so it is done at once.
    pub(crate) fn set_strays_aside(&self) {
        // Not while another Ghost changes the file, and not while the file cannot be read: every
        // folder would seem to belong to nobody. A start waits for neither.
        let Ok(_alone) = alone(&self.folder.join(LOCK), Duration::ZERO) else {
            return;
        };
        let Ok(held) = read(&self.folder.join(FILE)) else {
            return;
        };
        let strange: HashSet<&str> = held
            .strange
            .iter()
            .filter_map(|entry| entry["id"].as_str())
            .collect();
        let Ok(homes) = std::fs::read_dir(self.folder.join("installed")) else {
            return;
        };
        for home in homes.flatten() {
            let id = home.file_name();
            let id = id.to_string_lossy();
            if strange.contains(id.as_ref()) {
                continue;
            }
            let kept = held
                .get(&id)
                .and_then(|record| Some(record.program.as_ref()?.folder.clone()));
            let Some(kept) = kept else {
                self.set_aside(&home.path());
                continue;
            };
            for version in std::fs::read_dir(home.path())
                .into_iter()
                .flatten()
                .flatten()
            {
                if version.file_name().to_string_lossy() != kept {
                    self.set_aside(&version.path());
                }
            }
        }
    }

    /// Puts a removed agent's folder aside. One that is in use stays until the next start.
    pub(crate) fn set_home_aside(&self, id: &str) {
        let home = self.home(id);
        if home.exists() {
            self.set_aside(&home);
        }
    }

    /// Moves a file or a folder into `leftover`, in one step: whoever makes a folder of that name
    /// next has it alone.
    fn set_aside(&self, path: &Path) {
        static COUNT: AtomicU64 = AtomicU64::new(0);
        let moved = create_private(&self.folder.join(LEFTOVER)).and_then(|()| {
            let name = format!(
                "{}-{}-{}",
                std::process::id(),
                crate::detect::now(),
                COUNT.fetch_add(1, Ordering::Relaxed)
            );
            std::fs::rename(path, self.folder.join(LEFTOVER).join(name))
                .map_err(|error| error.to_string())
        });
        if let Err(error) = moved {
            tracing::warn!(%error, path = %path.display(), "an agent's folder nobody needs is still in use");
        }
    }

    /// Deletes what was set aside; what cannot go yet goes another time. It blocks.
    pub(crate) fn delete_leftover(&self) {
        for left in std::fs::read_dir(self.folder.join(LEFTOVER))
            .into_iter()
            .flatten()
            .flatten()
        {
            let gone = match left.file_type() {
                Ok(kind) if kind.is_dir() => std::fs::remove_dir_all(left.path()),
                _ => std::fs::remove_file(left.path()),
            };
            if let Err(error) = gone {
                tracing::warn!(%error, path = %left.path().display(), "an agent's old folder could not be deleted yet");
            }
        }
    }
}

/// Deletes a folder, trying again for a moment: Windows holds the files of a program that ended
/// just now, and of one a virus scanner is reading. It blocks.
pub(crate) fn clear(folder: &Path) -> Result<(), String> {
    let mut left = 10;
    loop {
        match std::fs::remove_dir_all(folder) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) if left == 0 => {
                return Err(format!(
                    "{} could not be deleted: {error}",
                    folder.display()
                ));
            }
            Err(_) => {
                left -= 1;
                std::thread::sleep(Duration::from_millis(200));
            }
        }
    }
}

/// The installed version against the list's.
fn standing(record: &Record, list: &List, now: Millis) -> (Option<LatestRelease>, HarnessStatus) {
    let version = record.shown_version().map(str::to_owned);
    let unknown = |reason: String| HarnessStatus::Unknown {
        version: version.clone(),
        reason,
    };
    if record.program.is_none() {
        return (None, unknown(NOT_OURS.into()));
    }
    let Some(read_at) = list.read_at else {
        return (
            None,
            if list.trouble.is_some() {
                unknown(format!(
                    "The {} did not answer. You may be offline; Ghost checks again later.",
                    registry::NAME
                ))
            } else {
                HarnessStatus::Checking
            },
        );
    };
    let Some(listed) = list.get(&record.id) else {
        return (None, unknown(UNLISTED.into()));
    };
    let latest = LatestRelease {
        version: Some(listed.version.clone()),
        source: registry::NAME.into(),
        checked_at: Some(read_at),
        stale: list.stale(now),
    };
    let status = if !newer(&listed.version, &record.version) {
        HarnessStatus::UpToDate {
            version: record.version.clone(),
            checked_at: Some(read_at),
        }
    } else if let Err(reason) = next(record, listed) {
        unknown(reason)
    } else {
        HarnessStatus::UpdateAvailable {
            version: record.version.clone(),
            latest: listed.version.clone(),
            source: registry::NAME.into(),
            checked_at: Some(read_at),
        }
    };
    (Some(latest), status)
}

/// Whether two versions of an agent come from one place: the same package, or the same host. The
/// person agreed to that place, not to any other the list may name later.
pub(crate) fn same_source(a: &AgentOrigin, b: &AgentOrigin) -> bool {
    match (a, b) {
        (AgentOrigin::Npm { package: a, .. }, AgentOrigin::Npm { package: b, .. })
        | (AgentOrigin::Python { package: a, .. }, AgentOrigin::Python { package: b, .. })
        | (AgentOrigin::Download { host: a }, AgentOrigin::Download { host: b }) => a == b,
        _ => false,
    }
}

/// Why Ghost does not take `listed` as the next version of `record`, or the way to get it.
pub(crate) fn next<'a>(record: &Record, listed: &'a Listed) -> Result<&'a registry::Way, String> {
    let way = listed
        .way
        .as_ref()
        .map_err(|reason| format!("Version {} is out. {reason}", listed.version))?;
    if !same_source(&record.origin, &listed.origin) {
        return Err(format!(
            "Version {} is out and comes from another place than the one you added. Remove the agent and add it again to take it from there.",
            listed.version
        ));
    }
    Ok(way)
}

/// Whether the list's version comes after the installed one. Two that differ only behind their
/// numbers, or have none, are in no order Ghost knows: what the list names now is the newer one.
pub(crate) fn newer(listed: &str, installed: &str) -> bool {
    if listed == installed {
        return false;
    }
    match (
        crate::catalog::parse_version(listed),
        crate::catalog::parse_version(installed),
    ) {
        (Some(listed), Some(installed)) if listed != installed => {
            !crate::catalog::version_at_least(&installed, &listed)
        }
        _ => true,
    }
}

/// An id for a command of the person's own that no other agent has.
pub(crate) fn own_id(name: &str, taken: impl Fn(&str) -> bool) -> String {
    let mut slug = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
        if slug.len() >= 40 {
            break;
        }
    }
    let slug = match slug.trim_matches('-') {
        "" => "agent",
        slug => slug,
    };
    let id = format!("{OWN}{slug}");
    if !taken(&id) {
        return id;
    }
    (2u32..)
        .map(|number| format!("{id}-{number}"))
        .find(|id| !taken(id))
        .unwrap_or(id)
}

fn read(file: &Path) -> Result<Held, String> {
    let unreadable = || {
        format!(
            "Ghost could not read the agents you added, in {}. The file stays as it is, and nothing can be added until Ghost can read it.",
            file.display()
        )
    };
    let bytes = match std::fs::metadata(file) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Held::default()),
        Ok(found) if found.len() <= MAX_FILE => std::fs::read(file).map_err(|_| unreadable())?,
        _ => return Err(unreadable()),
    };
    let saved: Saved = serde_json::from_slice(&bytes).map_err(|_| unreadable())?;
    if saved.version != VERSION {
        return Err(format!(
            "A newer Ghost wrote the agents you added, in {}. The file stays as it is; update Ghost to use them.",
            file.display()
        ));
    }
    let mut held = Held {
        removed: saved.removed,
        ..Held::default()
    };
    for entry in saved.agents {
        match serde_json::from_value::<Record>(entry.clone()) {
            Ok(record) if record.sound() && held.get(&record.id).is_none() => {
                held.records.push(Arc::new(record));
            }
            _ => held.strange.push(entry),
        }
    }
    Ok(held)
}

fn write(file: &Path, held: &Held) -> Result<(), String> {
    let failed = |error: String| format!("Ghost could not save your agents: {error}");
    let mut agents = Vec::with_capacity(held.records.len() + held.strange.len());
    for record in &held.records {
        agents.push(serde_json::to_value(&**record).map_err(|error| failed(error.to_string()))?);
    }
    agents.extend(held.strange.iter().cloned());
    let saved = serde_json::to_vec_pretty(&Saved {
        version: VERSION,
        agents,
        removed: held.removed.clone(),
    })
    .map_err(|error| failed(error.to_string()))?;
    registry::replace(file, &saved).map_err(|error| failed(error.to_string()))
}

/// The lock that every change of the file is made under, once `patience` is over with the reason
/// it could not be had.
fn alone(
    path: &Path,
    patience: Duration,
) -> Result<ghost_process::locked_file::LockedFile, String> {
    let failed = |error: std::io::Error| format!("{} could not be locked: {error}", path.display());
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .map_err(failed)?;
    let asked = std::time::Instant::now();
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(ghost_process::locked_file::LockedFile::new(file)),
            Err(std::fs::TryLockError::WouldBlock) => {
                if asked.elapsed() >= patience {
                    return Err(BUSY.into());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            // A file system without locks.
            Err(std::fs::TryLockError::Error(error))
                if error.kind() == std::io::ErrorKind::Unsupported =>
            {
                return Ok(ghost_process::locked_file::LockedFile::new(file));
            }
            Err(std::fs::TryLockError::Error(error)) => return Err(failed(error)),
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
mod tests;
