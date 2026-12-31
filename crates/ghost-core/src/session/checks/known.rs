//! What a check's command runs is what the person knows it to run, or it waits for them
//! (docs/checks.md).
//!
//! They added a command, and were told that Ghost runs it on code an agent just wrote. A turn that
//! changes what the command itself does is another matter: it would make that permission one for
//! something they never saw. So Ghost goes by the files that are others than they were as the turn
//! began. Where one of them can decide what a command runs ([`decides`]: a Makefile, a build file,
//! a file the command names), or a package.json has another script than it had, the checks wait and
//! say which, and only the person lets them run, from the row that shows it. What nobody can say is
//! asked about like a change.
//!
//! It is a courtesy and no fence. These files are told apart and never understood. The code a check
//! runs, a test an agent just wrote among it, runs with the person's rights.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{ErrorKind, Read};

use ghost_process::Redactor;
use ghost_protocol::checks::{CheckChanged, CheckPart};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::runs::Spot;
use super::*;
use crate::chatstore::rows::hex;
use crate::gitworkspaces::changed::{Files, Found};

/// Without Git a folder is looked through whole, up to so many entries. For a larger one nobody can
/// say what changed.
const MAX_ENTRIES: usize = 100_000;
/// So many files are read as a commit has them. Where more moved, nobody can say either.
const MAX_BLOBS: usize = 200;
/// A longer package.json is a file like any other.
const MAX_MANIFEST: usize = 4 * 1024 * 1024;
/// So much of a script is kept, and so much of it and so many changes are shown.
const KEPT_CHARS: usize = 20_000;
const SHOWN_CHARS: usize = 2_000;
const SHOWN_PARTS: usize = 8;

/// Of these it matters what they say, and not that they changed.
const MANIFESTS: &[&str] = &["package.json", "composer.json"];
/// The parts of them that decide what a command runs.
const MANIFEST_PARTS: &[&str] = &["scripts", "packageManager", "config", "workspaces"];
/// Every other file that can decide what a command runs counts by its name.
const NAMES: &[&str] = &[
    "makefile",
    "gnumakefile",
    "justfile",
    ".justfile",
    "gradle.properties",
    "gradlew",
    "gradlew.bat",
    "mvnw",
    "mvnw.cmd",
    "pom.xml",
    "build.xml",
    "build.rs",
    ".npmrc",
    "pnpm-workspace.yaml",
    "turbo.json",
    "turbo.jsonc",
    "nx.json",
    "deno.json",
    "deno.jsonc",
    "bunfig.toml",
    "tox.ini",
    "tox.toml",
    "noxfile.py",
    "rakefile",
    "rakefile.rb",
    "magefile.go",
    "mise.toml",
    ".mise.toml",
    ".pre-commit-config.yaml",
];
const BEGIN: &[&str] = &[
    "build.gradle",
    "settings.gradle",
    "gradle-wrapper.",
    ".yarnrc",
    ".pnpmfile.",
    "taskfile.",
    "gulpfile.",
    "gruntfile.",
];
const END: &[&str] = &[".mk", ".make", ".just", ".gradle", ".gradle.kts", ".rake"];
/// Folders whose files say it, beside the ones a check runs in and above.
const TELLING: &[&str] = &[".cargo", ".mvn", "gradle"];
/// Folders that installs and builds fill, which Git is told to ignore where there is one.
const MADE: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "venv",
    "__pycache__",
];

/// Whether the file at `path` (from where the repository begins, with slashes) can decide what one
/// of `commands` runs in the folder `here`.
fn decides(path: &str, here: &str, commands: &[String]) -> bool {
    let path = path.to_lowercase();
    let mut names = path.rsplit('/');
    let (name, folder) = (names.next().unwrap_or_default(), names.next());
    MANIFESTS.contains(&name)
        || NAMES.contains(&name)
        || BEGIN.iter().any(|begin| name.starts_with(begin))
        || END.iter().any(|end| name.ends_with(end))
        || (folder == Some(".cargo") && name.starts_with("config"))
        || path.split('/').any(|folder| folder == ".mvn")
        || commands
            .iter()
            .any(|command| names_file(&command.to_lowercase(), &path, &here.to_lowercase()))
}

/// What in a command may name a file.
fn words(command: &str) -> impl Iterator<Item = String> {
    command
        .split(|c: char| c.is_whitespace() || "'\"`;&|()<>={},$:".contains(c))
        // A pattern names the code a check is about.
        .filter(|word| !word.is_empty() && !word.contains(['*', '?', '[']))
        .map(|word| word.replace('\\', "/"))
}

/// Whether `command` names the file at `path` or lies in it: `sh ci.sh`, `./scripts/test.sh`, `node
/// tools/check`. Read generously, whatever folder the command goes to first: one too many costs one
/// question.
fn names_file(command: &str, path: &str, here: &str) -> bool {
    let ends = |long: &str, short: &str| {
        long.strip_suffix(short)
            .is_some_and(|rest| rest.is_empty() || rest.ends_with('/'))
    };
    let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
    // `tools/check` may stand for `tools/check.mjs`.
    let bare = match path.rsplit_once('.') {
        Some((bare, ending)) if !(ending.contains('/') || name.starts_with('.')) => bare,
        _ => path,
    };
    words(command).any(|word| {
        if word.contains('/') {
            let mut word = word.as_str();
            while let Some(rest) = word.strip_prefix("./").or(word.strip_prefix("../")) {
                word = rest;
            }
            !word.is_empty()
                && [path, bare]
                    .iter()
                    .any(|path| ends(path, word) || ends(word, path))
        } else if word.contains('.') {
            word == name
        } else {
            word == name && folder == here
        }
    })
}

/// A path as it is compared and shown.
fn slashes(path: &Path) -> String {
    let path = path.to_string_lossy();
    if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.into_owned()
    }
}

/// What stood at a path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Stood {
    Nothing,
    /// Something that cannot be read, so nobody can say that it is still the same.
    Unread,
    /// The hash of a file's bytes, however many and of whatever kind.
    File(String),
    /// A short, redacted script that can be reviewed in the window.
    Script(Text),
    /// The texts of a package.json or a composer.json that decide what a command runs.
    Manifest(BTreeMap<String, Text>),
    /// The hash of how a repository of its own stands.
    Repository(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Text {
    sum: String,
    text: String,
}

impl Text {
    fn of(value: &Value, hide: &Redactor) -> Text {
        let text = suggest::script_text(value).unwrap_or_default();
        Text {
            sum: hex(&Sha256::digest(value.to_string())),
            text: hide.redact_text(&text).chars().take(KEPT_CHARS).collect(),
        }
    }
}

/// What a package.json or a composer.json says of what its commands run. Nothing else in it counts:
/// a new dependency is no other script. `None` when it cannot be read as one.
fn manifest(bytes: &[u8], hide: &Redactor) -> Option<BTreeMap<String, Text>> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let Ok(Value::Object(file)) = serde_json::from_slice(bytes) else {
        return None;
    };
    let mut texts = BTreeMap::new();
    for part in MANIFEST_PARTS {
        match file.get(*part) {
            Some(Value::Object(scripts)) if *part == "scripts" => {
                for (name, script) in scripts {
                    texts.insert(format!("script {name}"), Text::of(script, hide));
                }
            }
            Some(value) => {
                texts.insert((*part).to_owned(), Text::of(value, hide));
            }
            None => {}
        }
    }
    Some(texts)
}

impl Stood {
    /// What `bytes` are, as those of the file at `path`.
    fn of(path: &str, mut bytes: impl Read, hide: &Redactor) -> Stood {
        let name = path.rsplit('/').next().unwrap_or(path).to_lowercase();
        let (mut sum, mut whole) = (Sha256::new(), Vec::new());
        let script = [".sh", ".bash", ".ps1", ".cmd", ".bat"]
            .iter()
            .any(|ext| name.ends_with(ext));
        let mut keeps = script || MANIFESTS.contains(&name.as_str());
        let mut buffer = vec![0; 64 * 1024];
        loop {
            match bytes.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    sum.update(&buffer[..count]);
                    keeps = keeps && whole.len() + count <= MAX_MANIFEST;
                    if keeps {
                        whole.extend_from_slice(&buffer[..count]);
                    }
                }
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(_) => return Stood::Unread,
            }
        }
        if script
            && keeps
            && !whole.contains(&0)
            && let Ok(text) = std::str::from_utf8(&whole)
        {
            return Stood::Script(Text {
                sum: hex(&sum.finalize()),
                text: hide
                    .redact_text(text.trim_end())
                    .chars()
                    .take(KEPT_CHARS)
                    .collect(),
            });
        }
        match (keeps && !script).then(|| manifest(&whole, hide)).flatten() {
            Some(texts) => Stood::Manifest(texts),
            None => Stood::File(hex(&sum.finalize())),
        }
    }

    fn at(root: &Path, path: &str, hide: &Redactor) -> Stood {
        let file = root.join(path);
        match std::fs::metadata(&file) {
            Ok(meta) if meta.is_dir() => Stood::Repository(String::new()),
            Ok(meta) if meta.is_file() => match std::fs::File::open(&file) {
                Ok(bytes) => Stood::of(path, bytes, hide),
                Err(_) => Stood::Unread,
            },
            // A link that leads nowhere is something all the same.
            Err(error)
                if error.kind() == ErrorKind::NotFound
                    && std::fs::symlink_metadata(&file).is_err() =>
            {
                Stood::Nothing
            }
            Ok(_) | Err(_) => Stood::Unread,
        }
    }

    /// What it says, for one that is there and says something, or is not there and says nothing.
    fn texts(&self) -> Option<BTreeMap<String, Text>> {
        match self {
            Stood::Manifest(texts) => Some(texts.clone()),
            Stood::Nothing => Some(BTreeMap::new()),
            Stood::Unread | Stood::File(_) | Stood::Script(_) | Stood::Repository(_) => None,
        }
    }
}

/// How the files that can decide what a folder's checks run stood at one moment: those Git called
/// changed, and those in the folder and above it, which Git may have been told to ignore. Every
/// other is as the commit has it. Without Git these are all there are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Known {
    root: PathBuf,
    git: bool,
    head: Option<String>,
    files: BTreeMap<String, Stood>,
    /// The ones Git called changed, and where in the repository the checks run.
    #[serde(skip)]
    changed: BTreeSet<String>,
    #[serde(skip)]
    here: String,
}

/// Looks through folders for what can decide what a spot's checks run.
struct Gatherer<'a> {
    root: PathBuf,
    here: String,
    commands: &'a [String],
    hide: &'a Redactor,
    /// How many entries may still be looked at.
    left: usize,
    files: BTreeMap<String, Stood>,
}

impl Gatherer<'_> {
    fn takes(&mut self, path: String) {
        if !self.files.contains_key(&path) {
            let stood = Stood::at(&self.root, &path, self.hide);
            self.files.insert(path, stood);
        }
    }

    /// Takes in what stands in `folder`, and in the folders in it when `whole`. `None` when it
    /// cannot be looked through.
    fn gather(&mut self, folder: &Path, whole: bool) -> Option<()> {
        let entries = match std::fs::read_dir(folder) {
            Ok(entries) => entries,
            // It went away meanwhile.
            Err(error) if error.kind() == ErrorKind::NotFound => return Some(()),
            Err(_) => return None,
        };
        for entry in entries {
            let entry = entry.ok()?;
            self.left = self.left.checked_sub(1)?;
            let (path, name) = (
                entry.path(),
                entry.file_name().to_string_lossy().to_lowercase(),
            );
            let telling = TELLING.contains(&name.as_str()) && path.is_dir();
            if telling || entry.file_type().ok()?.is_dir() {
                if telling || (whole && !MADE.contains(&name.as_str())) {
                    self.gather(&path, true)?;
                }
                continue;
            }
            let path = slashes(path.strip_prefix(&self.root).ok()?);
            if decides(&path, &self.here, self.commands) {
                self.takes(path);
            }
        }
        Some(())
    }
}

impl Known {
    /// Reads how they stand now. `None` when nobody can say.
    fn read(found: &Found, spot: &Spot, hide: &Redactor) -> Option<Known> {
        let folder = std::fs::canonicalize(&spot.folder).ok()?;
        let files = match found {
            Found::Files(files) => Some(files),
            Found::NoRepository => None,
            Found::Unknown => return None,
        };
        let root = files.map_or(folder.as_path(), Files::root).to_owned();
        let mut gatherer = Gatherer {
            here: slashes(folder.strip_prefix(&root).ok()?),
            commands: &spot.commands,
            hide,
            left: if files.is_some() {
                usize::MAX
            } else {
                MAX_ENTRIES
            },
            files: BTreeMap::new(),
            root,
        };
        let mut changed = BTreeSet::new();
        for (path, inner) in files.into_iter().flat_map(Files::changed) {
            let path = slashes(path);
            if let Some(stands) = inner {
                let stands = Stood::Repository(stands.to_owned());
                gatherer.files.insert(path.clone(), stands);
            } else if decides(&path, &gatherer.here, &spot.commands) {
                gatherer.takes(path.clone());
            } else {
                continue;
            }
            changed.insert(path);
        }
        match files {
            None => gatherer.gather(&folder, true)?,
            Some(files) => {
                for place in folder.ancestors() {
                    gatherer.gather(place, false)?;
                    if place == files.root() {
                        break;
                    }
                }
            }
        }
        // What a command names may be ignored too, or lie outside.
        for word in spot.commands.iter().flat_map(|command| words(command)) {
            if let Ok(file) = std::fs::canonicalize(folder.join(word))
                && file.is_file()
            {
                gatherer.takes(match file.strip_prefix(&gatherer.root) {
                    Ok(path) => slashes(path),
                    Err(_) => file.to_string_lossy().into_owned(),
                });
            }
        }
        Some(Known {
            root: gatherer.root,
            git: files.is_some(),
            head: files.and_then(Files::head).map(str::to_owned),
            files: gatherer.files,
            changed,
            here: gatherer.here,
        })
    }
}

/// What in a folder is other than the person knows it.
#[derive(Debug, Default)]
pub(super) struct Unlike {
    /// The hash of what it is now: a press where it is shown allows this and nothing else.
    pub(super) sum: String,
    /// Whether anybody can say what changed.
    pub(super) sure: bool,
    /// The turn that began as the person knows the files.
    pub(super) since: Option<String>,
    parts: Vec<CheckPart>,
}

impl Unlike {
    /// It as it is shown, with what `hide` finds in the texts hidden.
    pub(super) fn shown(&self, by_turn: bool, hide: impl Fn(&str) -> String) -> CheckChanged {
        let parts = self.parts.iter().take(SHOWN_PARTS).map(|part| {
            let shown = |text: &Option<String>| text.as_deref().map(|text| short(&hide(text)));
            let (was, mut now) = (shown(&part.was), shown(&part.now));
            if now.is_some() && was == now {
                now = Some("(It differs in a part that is not shown.)".into());
            }
            CheckPart {
                what: visible(&part.what),
                was,
                now,
            }
        });
        CheckChanged {
            by_turn,
            parts: parts.collect(),
            more: self.parts.len().saturating_sub(SHOWN_PARTS) as u32,
        }
    }
}

/// In what a file is another: each text of a package.json, and of every other file its name.
fn differences(path: &str, was: &Stood, now: &Stood) -> Vec<CheckPart> {
    let path = path.trim_start_matches(r"\\?\");
    let mut parts = Vec::new();
    if let (Stood::Script(was), Stood::Script(now)) = (was, now) {
        return vec![CheckPart {
            what: path.to_owned(),
            was: Some(was.text.clone()),
            now: Some(now.text.clone()),
        }];
    }
    if let (Some(was), Some(now)) = (was.texts(), now.texts()) {
        for name in was.keys().chain(now.keys()).collect::<BTreeSet<_>>() {
            let (was, now) = (was.get(name), now.get(name));
            if was.map(|text| &text.sum) != now.map(|text| &text.sum) {
                parts.push(CheckPart {
                    what: format!("{path}, {name}"),
                    was: was.map(|text| text.text.clone()),
                    now: now.map(|text| text.text.clone()),
                });
            }
        }
    }
    if parts.is_empty() {
        let how = match (was, now) {
            (Stood::Repository(_), _) | (_, Stood::Repository(_)) => " (a repository of its own)",
            (_, Stood::Unread) => " (cannot be read)",
            (Stood::Nothing, _) => " (new)",
            (_, Stood::Nothing) => " (removed)",
            _ => "",
        };
        parts.push(CheckPart {
            what: format!("{path}{how}"),
            was: None,
            now: None,
        });
    }
    parts
}

/// The beginning of a text that is too long to show, which says that it goes on.
fn short(text: &str) -> String {
    let count = text.chars().count();
    if count <= SHOWN_CHARS {
        return visible(text);
    }
    let start: String = text.chars().take(SHOWN_CHARS).collect();
    format!(
        "{}\n[{} more characters are left out]",
        visible(&start),
        count - SHOWN_CHARS
    )
}

/// Characters that show nothing, or turn around what stands beside them, are written out: a text an
/// agent wrote must not read as something else than it is.
fn visible(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let hides = c.is_control() && !matches!(c, '\n' | '\t')
            || matches!(c,
                '\u{ad}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{180e}' | '\u{3164}' | '\u{feff}' | '\u{ffa0}'
                | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
                | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}');
        if hides {
            out.extend(c.escape_unicode());
        } else {
            out.push(c);
        }
    }
    out
}

/// What a look at the folders of a run found.
#[derive(Default)]
pub(super) struct Looked {
    pub(super) unlike: Option<Unlike>,
    /// What is written down when nothing is unlike, or the person lets it.
    knows: Vec<Command>,
}

/// Where the repository of `folder` begins; without one, the folder.
pub(super) fn root_of(folder: &Path) -> PathBuf {
    folder
        .ancestors()
        .find(|place| place.join(".git").exists())
        .unwrap_or(folder)
        .to_owned()
}

impl SessionManager {
    async fn checks_found(&self, folder: &Path) -> Found {
        match self.worktrees() {
            Ok(service) => service.files_now(folder).await,
            Err(_) => Found::NoRepository,
        }
    }

    async fn checks_known(&self, found: &Found, spot: &Spot) -> Option<Known> {
        let budget = self.shared().knobs.check_read;
        // A ready task can win a zero-duration Tokio timeout. An expired read cannot establish trust.
        if budget.is_zero() {
            return None;
        }
        let (found, spot) = (found.clone(), spot.clone());
        let hide = Arc::clone(&self.deps().redactor);
        let read = self
            .deps()
            .rt
            .spawn_blocking(move || Known::read(&found, &spot, &hide));
        tokio::time::timeout(budget, read).await.ok()?.ok()?
    }

    /// The chats whose agent is at work where the repository at `root` is, or left commands running
    /// there.
    fn checks_at_work(&self, root: &Path) -> Vec<String> {
        let live = &self.shared().live;
        let there = live.holders(&[root.to_owned()]);
        live.ends()
            .into_iter()
            .map(|(chat, _)| chat)
            .filter(|chat| there.contains(chat))
            .collect()
    }

    /// A turn begins: how it finds the files is how the person knows them. `used` tells whether its
    /// agent did something already that may have changed one.
    pub(super) async fn checks_began(
        &self,
        chat_id: &str,
        here: &Here,
        turn: &str,
        used: &AtomicBool,
    ) -> Found {
        // A large repository takes longer to answer than an agent to its first tool, and its commit
        // no time at all.
        let head = match self.worktrees() {
            Ok(service) => service.commit_now(&here.folder).await,
            Err(_) => None,
        };
        let early = used.load(Ordering::Acquire);
        let found = self.checks_found(&here.folder).await;
        let known = self.checks_known(&found, &here.spot()).await;
        let late = used.load(Ordering::Acquire);
        let others = {
            let at_work = self.checks_at_work(&here.root);
            let used = lock(&self.checks().used);
            at_work.iter().filter(|chat| *chat != chat_id).any(|chat| {
                used.get(chat)
                    .is_none_or(|used| used.load(Ordering::Acquire))
            })
        };
        let known = match known {
            _ if early || others => None,
            // What was changed by then is told from the commit, whoever changed it.
            Some(known) if late && known.git && head.is_some() => Some(Known {
                head,
                files: BTreeMap::new(),
                ..known
            }),
            _ if late => None,
            known => known,
        };
        self.checks_write_known(here, turn, known, !late && !others)
            .await;
        found
    }

    /// Record the first command at the folder the person selected, including
    /// when they have not opened a chat. Keep approvals for other folders separate.
    pub(super) async fn checks_first_command(
        &self,
        check: &ProjectCheck,
    ) -> Result<(), SessionError> {
        let folder = PathBuf::from(&check.folder);
        let at = folder.clone();
        let key = self
            .on_disk(move || live::normalize_path(at))
            .await
            .ok_or_else(|| refused("The check's folder is unavailable."))?;
        let spot = Spot {
            folder,
            commands: vec![check.command.clone()],
        };
        let found = self.checks_found(&spot.folder).await;
        let known = self.checks_known(&found, &spot).await;
        self.checks_store(Command::Knows {
            folder: key.to_string_lossy().into_owned(),
            known: known.and_then(|known| serde_json::to_string(&known).ok()),
            turn: None,
            over: false,
        })
        .await?;
        Ok(())
    }

    /// The person wrote a check down while agents work. How the folders of these stand now is how
    /// the person knows them: nobody looked as these turns began.
    pub(in crate::session) async fn checks_added(&self) {
        for (chat, _) in self.shared().live.ends() {
            if let Ok(Some(here)) = self.checks_here(&chat).await
                && !here.checks.is_empty()
            {
                let found = self.checks_found(&here.folder).await;
                let known = self.checks_known(&found, &here.spot()).await;
                let Some(turn) = here.place.turn.clone() else {
                    continue;
                };
                self.checks_write_known(&here, &turn, known, true).await;
            }
        }
    }

    async fn checks_write_known(&self, here: &Here, turn: &str, known: Option<Known>, alone: bool) {
        let began = Command::Began {
            folder: here.key.to_string_lossy().into_owned(),
            known: known.and_then(|known| serde_json::to_string(&known).ok()),
            turn: turn.to_owned(),
            alone,
        };
        if let Err(error) = self.checks_store(began).await {
            tracing::warn!(%error, "how a turn found the files that decide what its checks run was not kept");
        }
    }

    /// Looks whether the files that decide what the checks in `spots` run are as the person knows
    /// them. A folder no turn began in since somebody looked holds nobody's work but theirs.
    pub(super) async fn checks_look(&self, spots: &[Spot]) -> Result<Looked, SessionError> {
        let mut looked = Looked::default();
        let (mut sum, mut unlike) = (Sha256::new(), None::<Unlike>);
        for spot in spots {
            let folder = spot.folder.clone();
            let place = self.on_disk(move || {
                let key = live::normalize_path(folder);
                let root = root_of(&key);
                (key, root)
            });
            let Some((key, root)) = place.await else {
                return Err(refused("Their folder does not answer."));
            };
            let key = key.to_string_lossy().into_owned();
            let Reply::Files(row) = self.checks_store(Command::Files(key.clone())).await? else {
                return Err(unexpected());
            };
            let Some(row) = row else {
                continue;
            };
            let found = self.checks_found(&spot.folder).await;
            let now = self.checks_known(&found, spot).await;
            let was = row
                .known
                .as_deref()
                .and_then(|known| serde_json::from_str::<Known>(known).ok());
            let (parts, sure) = match (&was, &now) {
                (Some(was), Some(now)) => {
                    match self.checks_differ(was, now, &spot.commands, &mut sum).await {
                        Some(parts) => (parts, true),
                        None => (Vec::new(), false),
                    }
                }
                _ => (Vec::new(), false),
            };
            if !sure || !parts.is_empty() {
                let unlike = unlike.get_or_insert_with(|| Unlike {
                    sure: true,
                    since: row.since.clone(),
                    ..Unlike::default()
                });
                unlike.sure &= sure;
                unlike.parts.extend(parts);
            }
            looked.knows.push(Command::Knows {
                folder: key,
                known: now.and_then(|known| serde_json::to_string(&known).ok()),
                turn: row.turn,
                over: self.checks_at_work(&root).is_empty(),
            });
        }
        looked.unlike = unlike.map(|unlike| Unlike {
            sum: match unlike.sure {
                true => hex(&sum.finalize()),
                false => "unknown".into(),
            },
            ..unlike
        });
        Ok(looked)
    }

    /// The files that are others in `now` than in `was`, taken into `sum` as they are now. `None`
    /// when nobody can say.
    async fn checks_differ(
        &self,
        was: &Known,
        now: &Known,
        commands: &[String],
        sum: &mut Sha256,
    ) -> Option<Vec<CheckPart>> {
        if (&was.root, was.git) != (&now.root, now.git) {
            return None;
        }
        let service = self.worktrees().ok().filter(|_| now.git);
        let mut moved = BTreeSet::new();
        if was.head != now.head {
            let paths = service
                .as_ref()?
                .moved(&now.root, was.head.as_deref(), now.head.as_deref())
                .await
                .ok()?;
            for (path, inner) in paths {
                let path = slashes(&path);
                if inner || decides(&path, &now.here, commands) {
                    moved.insert(path);
                }
            }
        }
        let paths: BTreeSet<&String> = was
            .files
            .keys()
            .chain(now.files.keys())
            .chain(&moved)
            .collect();
        let (mut parts, mut blobs) = (Vec::new(), 0);
        for path in paths {
            let before = match (was.files.get(path), &service, &was.head) {
                (Some(stood), _, _) => stood.clone(),
                (None, Some(service), Some(head)) => {
                    blobs += 1;
                    if blobs > MAX_BLOBS {
                        return None;
                    }
                    match service.blob(&now.root, head, path).await.ok()? {
                        // Git calls it what the commit has.
                        Some(_) if !now.changed.contains(path) && !moved.contains(path) => continue,
                        Some(bytes) => Stood::of(path, bytes.as_slice(), &self.deps().redactor),
                        None => Stood::Nothing,
                    }
                }
                (None, _, _) => Stood::Nothing,
            };
            let after = match now.files.get(path) {
                Some(stood) => stood.clone(),
                None => {
                    let (root, path) = (now.root.clone(), path.clone());
                    let hide = Arc::clone(&self.deps().redactor);
                    self.on_disk(move || Stood::at(&root, &path, &hide)).await?
                }
            };
            if before == after && after != Stood::Unread {
                continue;
            }
            sum.update(path);
            sum.update(serde_json::to_vec(&after).ok()?);
            let mut changed = differences(path, &before, &after);
            // A named npm script also runs its lifecycle hooks. Only narrow the
            // review when the requested script is unambiguous and delegates to
            // no other script. Unknown commands still review the full manifest.
            if let (Stood::Manifest(old), Stood::Manifest(new)) = (&before, &after) {
                let mut scripts = BTreeSet::new();
                let specific = commands.iter().all(|command| {
                    let mut words = command
                        .split(|c: char| c.is_whitespace() || ";&|()".contains(c))
                        .filter(|word| !word.is_empty())
                        .skip_while(|word| *word != "npm");
                    if words.next().is_none() {
                        return false;
                    }
                    let Some(script) = words.next().and_then(|word| {
                        if word == "run" {
                            words.next()
                        } else {
                            Some(word)
                        }
                    }) else {
                        return false;
                    };
                    for name in [
                        script.to_owned(),
                        format!("pre{script}"),
                        format!("post{script}"),
                    ] {
                        let key = format!("script {name}");
                        if name == script && !new.contains_key(&key) {
                            return false;
                        }
                        for map in [old, new] {
                            if let Some(info) = map.get(&key)
                                && (info.text.contains("npm")
                                    || info.text.contains("yarn")
                                    || info.text.contains("bun ")
                                    || info.text.contains('$'))
                            {
                                return false;
                            }
                        }
                        scripts.insert(key);
                    }
                    words.all(|word| !matches!(word, "npm" | "yarn" | "pnpm" | "bun"))
                });
                if specific {
                    changed.retain(|part| {
                        part.what
                            .strip_prefix(&format!("{path}, script "))
                            .is_none_or(|name| scripts.contains(&format!("script {name}")))
                    });
                }
            }
            parts.extend(changed);
        }
        Some(parts)
    }

    /// The person knows the files as `looked` found them: nothing that matters is another, or they
    /// let it.
    pub(super) async fn checks_know(&self, looked: Looked) {
        for knows in looked.knows {
            if let Err(error) = self.checks_store(knows).await {
                tracing::warn!(%error, "how the person knows the files of a folder was not kept");
            }
        }
    }

    /// A turn is over that no run looks at. Unless it left something another that decides what the
    /// checks run, whatever changes from here on is the person's own work.
    pub(super) async fn checks_settle(&self, here: &Here) {
        match self.checks_look(&[here.spot()]).await {
            Ok(looked) if looked.unlike.is_none() => self.checks_know(looked).await,
            Ok(_) => {}
            Err(error) => tracing::debug!(%error, "nobody looked at what a turn left"),
        }
    }
}
