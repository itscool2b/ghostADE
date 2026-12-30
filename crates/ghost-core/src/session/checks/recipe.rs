//! What a check's command runs, as far as the project's own files say it (docs/checks.md): the text
//! of the script it names, the lines of its Makefile target, the build file of its tool, the script
//! file it starts, and what those start in turn.
//!
//! The person added the command knowing this much of it, so Ghost starts a check by itself only
//! while these texts are the ones they know ([`super::known`]). It is no fence. The tests and the
//! code a command runs are not looked at, and they run with the person's rights.
//!
//! Reading is generous: a word that may name a script counts as naming it. A text too many costs one
//! question on the day it changes, so nothing here has to understand a shell whole. Texts are
//! compared and never names: a new dependency in a package.json is no change of its scripts.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::{Component, Path, PathBuf};

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::chatstore::checks::{Recipe, RecipePart};
use crate::chatstore::rows::hex;

/// A file longer than this is told apart by its length alone.
const MAX_FILE: u64 = 4 * 1024 * 1024;
/// So much of a text is kept for showing what changed. All of it is compared.
const MAX_TEXT: usize = 64 * 1024;
const MAX_PARTS: usize = 300;
/// How far one script may lead to the next.
const MAX_DEPTH: usize = 12;
/// How many folders are looked through for the build files of a large repository, and how deep.
const MAX_FOLDERS: usize = 20_000;
const MAX_LEVELS: usize = 9;

/// Folders that builds and installs fill. What stands there is made anew all the time, and is what
/// the project's code became, not what somebody told a check to do.
const MADE: &[&str] = &[
    "node_modules",
    "vendor",
    "target",
    "dist",
    "out",
    "obj",
    "coverage",
    "venv",
    ".venv",
    ".next",
    ".turbo",
    ".gradle",
    "__pycache__",
    "DerivedData",
    "Pods",
];

/// Run a package.json's script: the first word after them that is one.
const MANAGERS: &[&str] = &[
    "npm",
    "pnpm",
    "yarn",
    "bun",
    "node",
    "deno",
    "$npm_execpath",
];
/// Run several, or those of other packages: every word that is one.
const FAN_OUT: &[&str] = &[
    "npm-run-all",
    "npm-run-all2",
    "run-s",
    "run-s2",
    "run-p",
    "run-p2",
    "concurrently",
    "turbo",
    "nx",
    "lerna",
    "wsrun",
    "ultra",
];
/// A manager told so runs the scripts of other packages of the workspace too.
const OTHERS: &[&str] = &[
    "-r",
    "--recursive",
    "--filter",
    "-F",
    "-w",
    "--workspace",
    "--workspaces",
    "-ws",
    "workspace",
    "workspaces",
    "foreach",
    "--scope",
];
/// What installing runs by itself.
const INSTALL: &[&str] = &["install", "i", "ci", "clean-install", "add", "rebuild"];
const INSTALL_SCRIPTS: &[&str] = &[
    "preinstall",
    "install",
    "postinstall",
    "prepublish",
    "preprepare",
    "prepare",
    "postprepare",
];
/// Settings that decide with what a package manager runs every script. Nothing else is read from
/// these files: tokens stand beside them.
const SCRIPT_SETTINGS: &[&str] = &[
    "script-shell",
    "shell-emulator",
    "node-options",
    "scriptShell",
    "shellEmulator",
    "nodeOptions",
    "yarnPath",
];

/// Programs that do what one file says: the whole file is what they run.
const TOLD: &[(&[&str], &[&str])] = &[
    (&["rake", "rails"], &["Rakefile", "rakefile", "Rakefile.rb"]),
    (&["tox"], &["tox.ini", "tox.toml"]),
    (&["nox"], &["noxfile.py"]),
    (&["invoke", "inv"], &["tasks.py"]),
    (
        &["task", "go-task"],
        &[
            "Taskfile.yml",
            "Taskfile.yaml",
            "taskfile.yml",
            "taskfile.yaml",
        ],
    ),
    (&["mage"], &["magefile.go"]),
    (
        &["gulp"],
        &["gulpfile.js", "gulpfile.mjs", "gulpfile.cjs", "gulpfile.ts"],
    ),
    (&["grunt"], &["Gruntfile.js", "Gruntfile.cjs"]),
    (&["ant"], &["build.xml"]),
    (&["mise"], &["mise.toml", ".mise.toml"]),
    (&["pre-commit", "prek"], &[".pre-commit-config.yaml"]),
    (&["lefthook"], &["lefthook.yml", "lefthook.yaml"]),
    (&["turbo"], &["turbo.json", "turbo.jsonc"]),
    (&["nx"], &["nx.json"]),
];
/// Python tools that keep their commands in these parts of a pyproject.toml.
const PYPROJECT: &[(&str, &str)] = &[
    ("hatch", "[tool.hatch.envs"),
    ("pdm", "[tool.pdm.scripts"),
    ("poe", "[tool.poe.tasks"),
    ("task", "[tool.taskipy.tasks"),
];

/// Words before a program that are none themselves.
const BEFORE: &[&str] = &[
    "if",
    "then",
    "else",
    "elif",
    "do",
    "while",
    "until",
    "!",
    "{",
    "time",
    "exec",
    "command",
    "eval",
    "env",
    "nice",
    "nohup",
    "sudo",
    "timeout",
    "xvfb-run",
    "cross-env",
    "cross-env-shell",
    "dotenv",
    "dotenvx",
    "start",
    "call",
    "npx",
    "pnpx",
    "bunx",
    "corepack",
    "npm",
    "pnpm",
    "yarn",
    "run",
    "x",
    "dlx",
    "uv",
    "uvx",
    "poetry",
    "pdm",
    "pipenv",
    "rye",
    "hatch",
    "bundle",
    "mise",
];
/// Programs that run the file they are given.
const INTERPRETERS: &[&str] = &[
    "node",
    "nodejs",
    "bun",
    "deno",
    "tsx",
    "ts-node",
    "ts-node-esm",
    "vite-node",
    "jiti",
    "zx",
    "python",
    "python3",
    "py",
    "ruby",
    "perl",
    "php",
    "lua",
    "bash",
    "sh",
    "zsh",
    "dash",
    "ksh",
    "fish",
    "pwsh",
    "powershell",
    "cmd",
    "rscript",
    "julia",
    "groovy",
    "source",
    ".",
];
/// Options whose value is a file that tells a program what to do.
const SETTINGS: &[&str] = &[
    "-c",
    "--config",
    "--config-file",
    "--config-path",
    "-r",
    "--require",
    "--import",
    "--loader",
    "--experimental-loader",
    "--file",
    "-File",
    "--init-file",
    "--rcfile",
];
/// What a file is called that `-r` runs first. Behind it others name a list of packages.
const SCRIPTS: &[&str] = &["js", "cjs", "mjs", "ts", "cts", "mts", "rb", "py", "sh"];

/// Reads what commands run, and remembers what a repository's folders hold from one to the next.
#[derive(Default)]
pub(super) struct Reader {
    trees: HashMap<PathBuf, Vec<PathBuf>>,
}

impl Reader {
    /// What `command` runs when it is started in `folder`.
    pub(super) fn read(&mut self, folder: &Path, command: &str) -> Recipe {
        let folder = plain(folder);
        let mut reading = Reading {
            top: folder
                .ancestors()
                .find(|place| place.join(".git").exists())
                .unwrap_or(&folder)
                .to_path_buf(),
            trees: &mut self.trees,
            parts: BTreeMap::new(),
        };
        reading.commands(&folder, command, 0);
        reading.done()
    }
}

struct Reading<'a> {
    /// The repository the folder is in, or the folder itself: nothing above it is the project's.
    top: PathBuf,
    trees: &'a mut HashMap<PathBuf, Vec<PathBuf>>,
    parts: BTreeMap<String, String>,
}

impl Reading<'_> {
    fn done(self) -> Recipe {
        let mut all = Sha256::new();
        let parts = self
            .parts
            .into_iter()
            .map(|(what, text)| {
                let sum = hex(&Sha256::digest(text.as_bytes()));
                all.update(what.as_bytes());
                all.update([0]);
                all.update(sum.as_bytes());
                all.update(b"\n");
                RecipePart {
                    what,
                    sum,
                    text: cut(text),
                }
            })
            .collect();
        Recipe {
            sum: hex(&all.finalize()),
            parts,
        }
    }

    /// Adds a text, without what a checkout on another system or an editor changes about it.
    /// Whether it is new.
    fn part(&mut self, what: String, text: &str) -> bool {
        if self.parts.len() >= MAX_PARTS || self.parts.contains_key(&what) {
            return false;
        }
        let text: Vec<&str> = text.lines().map(str::trim_end).collect();
        self.parts
            .insert(what, text.join("\n").trim_matches('\n').to_owned());
        true
    }

    /// What a file is called: where it stands in the repository.
    fn name(&self, path: &Path) -> String {
        path.strip_prefix(&self.top)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/")
    }

    /// Adds a whole file, and answers its text when it is new and is one.
    fn file(&mut self, path: &Path) -> Option<String> {
        let what = self.name(path);
        if self.parts.contains_key(&what) {
            return None;
        }
        let made = what
            .split('/')
            .rev()
            .skip(1)
            .any(|folder| MADE.contains(&folder));
        let read = if made {
            Err("(made by a build or an install)".to_owned())
        } else {
            text_of(path)
        };
        let (Ok(text) | Err(text)) = &read;
        self.part(what, text);
        read.ok()
    }

    /// The places from `from` up to the top of the repository.
    fn above(&self, from: &Path) -> Vec<PathBuf> {
        let inside = from.starts_with(&self.top);
        from.ancestors()
            .take_while(|place| place.starts_with(&self.top))
            .map(Path::to_path_buf)
            .chain((!inside).then(|| from.to_path_buf()))
            .collect()
    }

    /// The nearest of the files `names`, from `from` up.
    fn nearest(&self, from: &Path, names: &[&str]) -> Option<PathBuf> {
        self.above(from)
            .iter()
            .flat_map(|place| names.iter().map(move |name| place.join(name)))
            .find(|path| path.is_file())
            .map(spelled)
    }

    /// The build files in the outermost folder from `from` up that has one of `names`, and in
    /// everything below it.
    fn tree(&mut self, from: &Path, names: &[&str], wanted: impl Fn(&str) -> bool) -> Vec<PathBuf> {
        let Some(root) = self
            .above(from)
            .into_iter()
            .rfind(|place| names.iter().any(|name| place.join(name).is_file()))
        else {
            return Vec::new();
        };
        self.trees
            .entry(root.clone())
            .or_insert_with(|| build_files(&root))
            .iter()
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(&wanted)
            })
            .cloned()
            .collect()
    }

    /// Reads a text of commands that is run in `place`.
    fn commands(&mut self, place: &Path, text: &str, depth: usize) {
        if depth > MAX_DEPTH {
            return;
        }
        let mut place = place.to_path_buf();
        for words in commands(text) {
            let words: Vec<&str> = words
                .iter()
                .map(String::as_str)
                .skip_while(|word| sets_variable(word))
                .collect();
            let Some(first) = words.first() else { continue };
            if matches!(*first, "cd" | "chdir" | "pushd" | "Set-Location") {
                let there = words[1..]
                    .iter()
                    .find(|word| !word.starts_with('-'))
                    .map(|word| at(&place, word))
                    .filter(|there| there.is_dir());
                place = there.unwrap_or(place);
                continue;
            }
            self.command(&place, &words, depth);
        }
    }

    fn command(&mut self, place: &Path, words: &[&str], depth: usize) {
        // A quoted word may be a command of its own: `bash -c "npm test"`.
        for word in words {
            if word.contains(char::is_whitespace) {
                self.commands(place, word, depth + 1);
            }
        }
        self.runners(place, words, depth);
        let here = told_folder(place, words);
        for (at, word) in words.iter().enumerate() {
            let rest = &words[at + 1..];
            let program = program(word);
            if MANAGERS.contains(&program.as_str()) {
                self.scripts(&here, words, rest, false, depth);
            } else if FAN_OUT.contains(&program.as_str()) {
                self.scripts(&here, words, rest, true, depth);
            }
            match program.as_str() {
                "deno" => self.deno(&here, rest, depth),
                "composer" => self.composer(&here, rest, depth),
                "make" | "gmake" | "mingw32-make" | "nmake" => {
                    self.targets(&here, words, rest, false, depth);
                }
                "just" => self.targets(&here, words, rest, true, depth),
                "cargo" => self.cargo(&here, rest),
                "gradle" | "gradlew" => {
                    let names = [
                        "settings.gradle",
                        "settings.gradle.kts",
                        "build.gradle",
                        "build.gradle.kts",
                    ];
                    for file in self.tree(&here, &names, |name| {
                        name.ends_with(".gradle") || name.ends_with(".gradle.kts")
                    }) {
                        self.file(&file);
                    }
                    for name in [
                        "gradle.properties",
                        "gradle/wrapper/gradle-wrapper.properties",
                    ] {
                        if let Some(file) = self.nearest(&here, &[name]) {
                            self.file(&file);
                        }
                    }
                }
                "mvn" | "mvnw" | "mvnd" => {
                    for file in self.tree(&here, &["pom.xml"], |name| name == "pom.xml") {
                        self.file(&file);
                    }
                    for name in [
                        ".mvn/extensions.xml",
                        ".mvn/maven.config",
                        ".mvn/jvm.config",
                        ".mvn/wrapper/maven-wrapper.properties",
                    ] {
                        if let Some(file) = self.nearest(&here, &[name]) {
                            self.file(&file);
                        }
                    }
                }
                _ => {}
            }
            for (_, files) in TOLD
                .iter()
                .filter(|(programs, _)| programs.contains(&program.as_str()))
            {
                if let Some(file) = self.nearest(&here, files) {
                    self.file(&file);
                }
            }
            for (_, header) in PYPROJECT.iter().filter(|(tool, _)| *tool == program) {
                if let Some(file) = self.nearest(&here, &["pyproject.toml"])
                    && let Ok(text) = text_of(&file)
                {
                    let sections = sections(&text, header);
                    if !sections.is_empty() {
                        self.part(format!("{}, {header}]", self.name(&file)), &sections);
                    }
                }
            }
        }
    }

    /// The script files among a command's words: the one it starts, the one an interpreter is
    /// given, and a file of settings it names. What stands after the program are the files it works
    /// on, and those are the project's code: a test file that is named is no script.
    fn runners(&mut self, place: &Path, words: &[&str], depth: usize) {
        // The interpreter whose file comes next, and whether the program is known.
        let mut given = String::new();
        let mut found = false;
        // `prettier -c` looks at files, and names no settings.
        let sets = |option: &str, value: &str| {
            SETTINGS.contains(&option)
                && !(option == "-c" && words.iter().any(|word| program(word) == "prettier"))
                && (option != "-r"
                    || Path::new(value)
                        .extension()
                        .and_then(|end| end.to_str())
                        .is_some_and(|end| SCRIPTS.contains(&end)))
        };
        let mut words = words.iter().copied().peekable();
        while let Some(word) = words.next() {
            if word.starts_with('-') && word.len() > 1 {
                if let Some((option, value)) = word.split_once('=') {
                    if sets(option, value) {
                        self.runner(place, value, depth);
                    }
                } else if let Some(value) = words.peek().copied()
                    && sets(word, value)
                {
                    if self.runner(place, value, depth) {
                        words.next();
                        found |= word == "-File";
                    }
                } else if word == "-m" && given.starts_with("py") {
                    let module = words.next().unwrap_or_default().replace('.', "/");
                    let _ = self.runner(place, &format!("{module}.py"), depth)
                        || self.runner(place, &format!("{module}/__main__.py"), depth);
                    found = true;
                } else if word == "--test" {
                    found = true;
                }
                continue;
            }
            let program = program(word);
            // A number belongs to what stands before it (`timeout 60`), and so does `/c`.
            let aside = sets_variable(word)
                || word.starts_with(|c: char| c.is_ascii_digit())
                || (word.starts_with('/') && word.len() == 2);
            if found || aside || BEFORE.contains(&program.as_str()) && !is_path(word) {
                continue;
            }
            if INTERPRETERS.contains(&program.as_str()) && !is_path(word)
                || program == "go" && words.peek() == Some(&"run")
            {
                given = program;
                continue;
            }
            // Without a path a name is looked for among the computer's programs, not in the folder.
            let named = is_path(word)
                || !given.is_empty()
                || [".cmd", ".bat", ".ps1"]
                    .iter()
                    .any(|end| word.ends_with(end));
            found = named && self.runner(place, word, depth) || given.is_empty();
        }
    }

    /// Reads a script file, and what it runs when it is a shell's. False when there is no such file.
    fn runner(&mut self, place: &Path, word: &str, depth: usize) -> bool {
        let path = at(place, word);
        if !path.is_file() {
            return false;
        }
        if let Some(text) = self.file(&path) {
            let shell = ["sh", "bash", "zsh", "ksh", "fish", "cmd", "bat", "ps1"];
            let first = text.lines().next().unwrap_or_default();
            if path
                .extension()
                .and_then(|end| end.to_str())
                .is_some_and(|end| shell.contains(&end.to_ascii_lowercase().as_str()))
                || (first.starts_with("#!") && first.contains("sh"))
            {
                self.commands(place, &text, depth + 1);
            }
        }
        true
    }

    /// The scripts of a package.json that a command names: `rest` is what stands after the program,
    /// `all` whether every word may name one.
    fn scripts(&mut self, here: &Path, words: &[&str], rest: &[&str], all: bool, depth: usize) {
        let others = all
            || words.iter().any(|word| {
                let option = word.split('=').next().unwrap_or(word);
                OTHERS.contains(&option)
            });
        let installs = rest.iter().any(|word| INSTALL.contains(word))
            || rest.is_empty() && words.first().is_some_and(|word| program(word) == "yarn");
        let mut packages: Vec<PathBuf> =
            self.nearest(here, &["package.json"]).into_iter().collect();
        if others || installs {
            for package in self.tree(here, &["package.json"], |name| name == "package.json") {
                if !packages.contains(&package) {
                    packages.push(package);
                }
            }
        }
        let packages: Vec<(PathBuf, Map<String, Value>)> = packages
            .into_iter()
            .filter_map(|package| match entries(&package, "scripts") {
                Some(scripts) => Some((package, scripts)),
                // Broken as it is, nobody can say what a script of it is.
                None => {
                    self.file(&package);
                    None
                }
            })
            .collect();
        let named = |word: &str| -> Vec<String> {
            let mut names: Vec<String> = packages
                .iter()
                .flat_map(|(_, scripts)| scripts.keys())
                .filter(|name| matches(word, name))
                .cloned()
                .collect();
            names.sort();
            names.dedup();
            names
        };
        let mut wanted: BTreeSet<String> = BTreeSet::new();
        for word in rest {
            if all {
                // `--targets=lint,test`, and `"pnpm:lint"` of concurrently.
                let value = match word.split_once('=') {
                    Some((option, value)) if option.starts_with('-') => value,
                    _ => word,
                };
                for word in value.split(',') {
                    let word = MANAGERS
                        .iter()
                        .find_map(|manager| word.strip_prefix(manager)?.strip_prefix(':'))
                        .unwrap_or(word);
                    wanted.extend(named(word));
                }
                continue;
            }
            if matches!(*word, "exec" | "dlx" | "x" | "create" | "init") {
                break;
            }
            let word = match *word {
                "t" | "tst" => "test",
                word => word,
            };
            let names = named(word);
            if !names.is_empty() {
                wanted.extend(names);
                break;
            }
        }
        if installs {
            wanted.extend(INSTALL_SCRIPTS.iter().map(|name| (*name).to_owned()));
        }
        if wanted.is_empty() {
            return;
        }
        self.script_settings(here);
        for (package, scripts) in &packages {
            let folder = package.parent().unwrap_or(here).to_path_buf();
            for name in &wanted {
                for name in [format!("pre{name}"), name.clone(), format!("post{name}")] {
                    let Some(text) = scripts.get(&name).and_then(Value::as_str) else {
                        continue;
                    };
                    if self.part(format!("{}, script {name}", self.name(package)), text) {
                        self.commands(&folder, text, depth + 1);
                    }
                }
            }
        }
        if words.iter().any(|word| program(word) == "nx") {
            for file in self.tree(here, &["nx.json", "package.json"], |name| {
                name == "project.json"
            }) {
                let targets = entries(&file, "targets").unwrap_or_default();
                for name in &wanted {
                    if let Some(target) = targets.get(name) {
                        self.part(
                            format!("{}, target {name}", self.name(&file)),
                            &said(target),
                        );
                    }
                }
            }
        }
    }

    /// What decides with which shell and which options a package manager runs every script.
    fn script_settings(&mut self, here: &Path) {
        for name in [".npmrc", ".yarnrc.yml", "pnpm-workspace.yaml"] {
            let Some(file) = self.nearest(here, &[name]) else {
                continue;
            };
            let Ok(text) = text_of(&file) else { continue };
            for line in text.lines() {
                let key = line.split(['=', ':']).next().unwrap_or_default().trim();
                if SCRIPT_SETTINGS.contains(&key) {
                    self.part(format!("{}, {key}", self.name(&file)), line);
                }
            }
        }
    }

    fn deno(&mut self, here: &Path, rest: &[&str], depth: usize) {
        let Some(file) = self.nearest(here, &["deno.json", "deno.jsonc"]) else {
            return;
        };
        let Some(tasks) = entries(&file, "tasks") else {
            self.file(&file);
            return;
        };
        let folder = file.parent().unwrap_or(here).to_path_buf();
        for (name, task) in tasks
            .iter()
            .filter(|(name, _)| rest.contains(&name.as_str()))
        {
            let text = said(task);
            if self.part(format!("{}, task {name}", self.name(&file)), &text) {
                let command = task.get("command").and_then(Value::as_str).unwrap_or(&text);
                self.commands(&folder, command, depth + 1);
            }
        }
    }

    fn composer(&mut self, here: &Path, rest: &[&str], depth: usize) {
        let Some(file) = self.nearest(here, &["composer.json"]) else {
            return;
        };
        let Some(scripts) = entries(&file, "scripts") else {
            self.file(&file);
            return;
        };
        let installs = rest
            .iter()
            .any(|word| matches!(*word, "install" | "i" | "update" | "dump-autoload"));
        let mut names: Vec<String> = scripts
            .keys()
            .filter(|name| {
                rest.contains(&name.as_str())
                    || installs && (name.starts_with("pre-") || name.starts_with("post-"))
            })
            .cloned()
            .collect();
        let folder = file.parent().unwrap_or(here).to_path_buf();
        while let Some(name) = names.pop() {
            let Some(script) = scripts.get(&name) else {
                continue;
            };
            let text = said(script);
            if !self.part(format!("{}, script {name}", self.name(&file)), &text) {
                continue;
            }
            for line in text.lines() {
                // `@lint` is another script, `@php x` and `@composer x` are commands.
                let line = line.strip_prefix('@').unwrap_or(line);
                names.extend(line.split_whitespace().next().map(str::to_owned));
                self.commands(&folder, line, depth + 1);
            }
        }
    }

    /// What Cargo runs besides the project's code and its tests: build scripts, and what its
    /// settings put in place of its own programs.
    fn cargo(&mut self, here: &Path, rest: &[&str]) {
        for name in [
            ".cargo/config.toml",
            ".cargo/config",
            "rust-toolchain.toml",
            "rust-toolchain",
        ] {
            for place in self.above(here) {
                let file = place.join(name);
                if file.is_file() {
                    self.file(&file);
                }
            }
        }
        // Formatting builds nothing.
        if rest.contains(&"fmt") {
            return;
        }
        for file in self.tree(here, &["Cargo.toml"], |name| {
            matches!(name, "build.rs" | "Cargo.toml")
        }) {
            if file.ends_with("build.rs") {
                if file.with_file_name("Cargo.toml").is_file() {
                    self.file(&file);
                }
                continue;
            }
            // `build = "scripts/build.rs"` names it.
            let Ok(text) = text_of(&file) else { continue };
            let named = text.lines().find_map(|line| {
                let value = line
                    .trim()
                    .strip_prefix("build")?
                    .trim_start()
                    .strip_prefix('=')?;
                Some(value.trim().trim_matches(['"', '\'']).to_owned())
            });
            if let Some(script) = named.map(|named| at(file.parent().unwrap_or(here), &named))
                && script.is_file()
            {
                self.file(&script);
            }
        }
    }

    /// The targets of a Makefile, or the recipes of a justfile, that a command names.
    fn targets(&mut self, here: &Path, words: &[&str], rest: &[&str], just: bool, depth: usize) {
        let named = words.iter().enumerate().find_map(|(at, word)| {
            let (option, value) = match word.split_once('=') {
                Some((option, value)) => (option, Some(value)),
                None => (*word, words.get(at + 1).copied()),
            };
            matches!(option, "-f" | "--file" | "--makefile" | "--justfile").then_some(value)?
        });
        let file = match named {
            Some(named) => Some(at(here, named)).filter(|file| file.is_file()),
            None if just => self.nearest(here, &["justfile", "Justfile", ".justfile"]),
            None => ["GNUmakefile", "makefile", "Makefile"]
                .iter()
                .map(|name| here.join(name))
                .find(|file| file.is_file())
                .map(spelled),
        };
        let Some(file) = file else { return };
        let text = inlined(&file, &mut 32);
        let rules = Rules::of(&text, just);
        let goals: Vec<&str> = rest
            .iter()
            .copied()
            .filter(|word| !word.starts_with('-') && !word.contains('='))
            .collect();
        let known: Vec<&str> = goals
            .iter()
            .copied()
            .filter(|goal| rules.has(goal))
            .collect();
        let goals: Vec<String> = match (known.is_empty(), goals.is_empty()) {
            (false, _) => known.into_iter().map(str::to_owned).collect(),
            // Nothing is there yet: when it is, that is a change.
            (true, false) => vec![goals[0].to_owned()],
            (true, true) => rules.first().into_iter().collect(),
        };
        let folder = if just {
            file.parent().unwrap_or(here).to_path_buf()
        } else {
            here.to_path_buf()
        };
        for goal in goals {
            let (lines, runs) = rules.behind(&goal);
            let kind = if just { "recipe" } else { "target" };
            if self.part(format!("{}, {kind} {goal}", self.name(&file)), &lines) {
                let runs = runs
                    .replace("\\\n", " ")
                    .replace("$(MAKE)", "make")
                    .replace("${MAKE}", "make");
                // Each line has a shell of its own: a `cd` says nothing about the next one.
                for line in runs.lines() {
                    self.commands(&folder, line, depth + 1);
                }
            }
        }
    }
}

/// The text of the script a suggested command names, for whoever is about to add it.
pub(super) fn script_text(script: &Value) -> Option<String> {
    Some(said(script)).filter(|text| !text.trim().is_empty())
}

/// The commands under a target of a Makefile, or a recipe of a justfile.
pub(super) fn target_text(text: &str, target: &str, just: bool) -> Option<String> {
    let rules = Rules::of(text, just);
    let own: Vec<&str> = rules
        .0
        .iter()
        .filter(|line| line.kind == Kind::Rule && line.names.iter().any(|name| name == target))
        .map(|line| line.runs.trim())
        .collect();
    Some(own.join("\n")).filter(|text| !text.is_empty())
}

/// A file as its folder spells it: on Windows and macOS a `Makefile` answers to `makefile` too.
pub(super) fn spelled(path: PathBuf) -> PathBuf {
    let Some((name, folder)) = path.file_name().zip(path.parent()) else {
        return path;
    };
    let names: Vec<_> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name())
        .collect();
    if names.iter().any(|known| known == name) {
        return path;
    }
    let other = names
        .iter()
        .find(|known| known.eq_ignore_ascii_case(name))
        .map(|known| folder.join(known));
    other.unwrap_or(path)
}

/// A folder without `.` and `..`, by its spelling alone.
fn plain(path: &Path) -> PathBuf {
    let mut plain = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir if plain.file_name().is_some() => {
                plain.pop();
            }
            part => plain.push(part),
        }
    }
    plain
}

/// What a word of a command names from `place`. Both kinds of slashes count: Bash on Windows takes
/// one, PowerShell the other.
fn at(place: &Path, word: &str) -> PathBuf {
    let word = if cfg!(windows) {
        word.replace('\\', "/")
    } else {
        word.to_owned()
    };
    plain(&place.join(word))
}

fn is_path(word: &str) -> bool {
    word.contains(['/', '\\'])
}

/// `NAME=value` before a command.
fn sets_variable(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty()
            && !name.starts_with(|c: char| c.is_ascii_digit())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// The name of a program: without its folder and without what Windows puts behind it.
fn program(word: &str) -> String {
    let name = word.rsplit(['/', '\\']).next().unwrap_or(word);
    let name = name.to_ascii_lowercase();
    [".exe", ".cmd", ".bat"]
        .iter()
        .find_map(|end| name.strip_suffix(end))
        .unwrap_or(&name)
        .to_owned()
}

/// The folder a command is told to work in: `make -C lib`, `npm --prefix web`.
fn told_folder(place: &Path, words: &[&str]) -> PathBuf {
    const FOLDER: &[&str] = &[
        "-C",
        "--dir",
        "--cwd",
        "--prefix",
        "--directory",
        "--working-directory",
        "--working-dir",
    ];
    const FILE: &[&str] = &["--manifest-path", "-f", "--file"];
    for (index, word) in words.iter().enumerate() {
        let (option, value) = match word.split_once('=') {
            Some((option, value)) => (option, Some(value)),
            None => (*word, words.get(index + 1).copied()),
        };
        let Some(value) = value else { continue };
        if FOLDER.contains(&option) && at(place, value).is_dir() {
            return at(place, value);
        }
        if FILE.contains(&option) && (value.ends_with("Cargo.toml") || value.ends_with("pom.xml")) {
            return at(place, value).parent().unwrap_or(place).to_path_buf();
        }
    }
    place.to_path_buf()
}

/// Whether `word` names a script: its name, a pattern of names, or pnpm's `/regular expression/`.
fn matches(word: &str, name: &str) -> bool {
    if word == name {
        return true;
    }
    if let Some(expression) = word
        .strip_prefix('/')
        .and_then(|word| word.strip_suffix('/'))
    {
        return regex::Regex::new(expression).is_ok_and(|expression| expression.is_match(name));
    }
    let mut pieces = word.split('*');
    let Some(rest) = pieces.next().and_then(|start| name.strip_prefix(start)) else {
        return false;
    };
    let mut rest = Some(rest);
    let mut any = false;
    let mut last = "";
    for piece in pieces {
        any = true;
        last = piece;
        rest = rest.and_then(|rest| rest.find(piece).map(|at| &rest[at + piece.len()..]));
    }
    // A bare `*` stands for files in a shell, and names no script.
    any && word.len() > 1 && rest.is_some() && name.ends_with(last)
}

/// The commands of a text, each as its words: what stands between `&&`, `|`, `;`, parentheses and
/// the ends of lines. Quotes are taken off, so a word may hold spaces. A quote that is left open
/// ends with its line.
fn commands(text: &str) -> Vec<Vec<String>> {
    let text = text.replace("\\\r\n", " ").replace("\\\n", " ");
    let mut all = Vec::new();
    for line in text.lines() {
        let mut words: Vec<String> = Vec::new();
        let mut word: Option<String> = None;
        let mut quote = None;
        let mut letters = line.chars().peekable();
        while let Some(letter) = letters.next() {
            match (quote, letter) {
                (Some(open), letter) if letter == open => quote = None,
                (Some('"') | None, '\\')
                    if letters
                        .peek()
                        .is_some_and(|next| " \"'\\&;|()$`".contains(*next)) =>
                {
                    word.get_or_insert_default().extend(letters.next());
                }
                (Some(_), letter) => word.get_or_insert_default().push(letter),
                (None, '"' | '\'') => {
                    quote = Some(letter);
                    word.get_or_insert_default();
                }
                (None, '#') if word.is_none() => break,
                (None, '&' | '|' | ';' | '(' | ')' | '`') => {
                    words.extend(word.take());
                    all.push(std::mem::take(&mut words));
                }
                (None, letter) if letter.is_whitespace() => words.extend(word.take()),
                (None, letter) => word.get_or_insert_default().push(letter),
            }
        }
        words.extend(word);
        all.push(words);
    }
    all.retain(|words| !words.is_empty());
    all
}

/// A file's text. `Err` is what stands for it when it has none that can be compared.
fn text_of(path: &Path) -> Result<String, String> {
    let Ok(meta) = std::fs::metadata(path) else {
        return Err("(it cannot be read)".into());
    };
    if meta.len() > MAX_FILE {
        return Err(format!("({} bytes, too long to compare)", meta.len()));
    }
    let Ok(bytes) = std::fs::read(path) else {
        return Err("(it cannot be read)".into());
    };
    // PowerShell writes its scripts in UTF-16 now and then.
    let wide = |order: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| order(*pair))
            .collect();
        String::from_utf16_lossy(&units)
    };
    match bytes.as_slice() {
        [0xff, 0xfe, ..] => Ok(wide(u16::from_le_bytes)),
        [0xfe, 0xff, ..] => Ok(wide(u16::from_be_bytes)),
        bytes if bytes.contains(&0) => Err("(a program)".into()),
        bytes => Ok(String::from_utf8_lossy(bytes)
            .trim_start_matches('\u{feff}')
            .to_owned()),
    }
}

/// The table `key` of a JSON file; empty when it has none, `None` when the file cannot be read as
/// JSON.
fn entries(path: &Path, key: &str) -> Option<Map<String, Value>> {
    let mut whole: Value = serde_json::from_str(&text_of(path).ok()?).ok()?;
    match whole.get_mut(key).map(Value::take) {
        Some(Value::Object(entries)) => Some(entries),
        _ => Some(Map::new()),
    }
}

/// A script as its file says it: a command, commands one after another, or a table.
fn said(script: &Value) -> String {
    match script {
        Value::String(text) => text.clone(),
        Value::Array(lines) if lines.iter().all(Value::is_string) => lines
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n"),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    }
}

/// The sections of a TOML file whose header begins with `header`.
fn sections(text: &str, header: &str) -> String {
    let mut within = false;
    text.lines()
        .filter(|line| {
            if line.starts_with('[') {
                within = line.starts_with(header);
            }
            within && !line.trim().is_empty()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The build files below `root`, in an order that stays: the nearest folders first.
fn build_files(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut folders = VecDeque::from([(root.to_path_buf(), 0)]);
    let mut left = MAX_FOLDERS;
    while let Some((folder, level)) = folders.pop_front() {
        left -= 1;
        if left == 0 {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                if level < MAX_LEVELS
                    && !name.starts_with('.')
                    && name != "build"
                    && !MADE.contains(&name)
                {
                    folders.push_back((entry.path(), level + 1));
                }
            } else if matches!(
                name,
                "package.json" | "project.json" | "Cargo.toml" | "build.rs" | "pom.xml"
            ) || name.ends_with(".gradle")
                || name.ends_with(".gradle.kts")
            {
                files.push(entry.path());
            }
        }
    }
    files
}

/// A Makefile or a justfile with the files it takes in, as one text.
fn inlined(file: &Path, left: &mut usize) -> String {
    if *left == 0 {
        return String::new();
    }
    *left -= 1;
    let mut text = text_of(file).unwrap_or_default();
    let folder = file.parent().unwrap_or(file);
    let mut taken = Vec::new();
    for line in text.lines() {
        let mut words = line.split_whitespace();
        let module = match words.next() {
            Some("include" | "-include" | "sinclude" | "import" | "import?") => false,
            Some("mod" | "mod?") => true,
            _ => continue,
        };
        for word in words {
            let word = word.trim_matches(['"', '\'']);
            let names = if module {
                vec![format!("{word}.just"), format!("{word}/mod.just")]
            } else {
                vec![word.to_owned()]
            };
            taken.extend(names.iter().map(|name| at(folder, name)));
        }
    }
    for file in taken.iter().filter(|file| file.is_file()) {
        text.push('\n');
        text.push_str(&inlined(file, left));
    }
    text
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Rule,
    Variable,
    /// It counts on any run: the shell, the search path, a command that runs as the file is read.
    Always,
}

/// One thing a Makefile or a justfile says, with the lines that belong to it.
struct Line {
    kind: Kind,
    names: Vec<String>,
    /// What a rule needs first.
    needs: Vec<String>,
    text: String,
    /// The commands under a rule.
    runs: String,
}

/// What a Makefile or a justfile says, in its order.
struct Rules(Vec<Line>);

impl Rules {
    fn of(text: &str, just: bool) -> Rules {
        let mut lines: Vec<Line> = Vec::new();
        // The rule whose commands may follow, and what stands above the next recipe of a justfile.
        let mut rule: Option<usize> = None;
        let mut above = String::new();
        let mut block: Option<Line> = None;
        for line in joined(text) {
            let trimmed = line.trim();
            if let Some(open) = &mut block {
                open.text.push('\n');
                open.text.push_str(trimmed);
                if trimmed == "endef" {
                    lines.extend(block.take());
                }
                continue;
            }
            if trimmed.is_empty() {
                continue;
            }
            if (line.starts_with('\t') || just && line.starts_with(' '))
                && let Some(at) = rule
            {
                lines[at].text.push('\n');
                lines[at].text.push_str(line.trim_end());
                lines[at]
                    .runs
                    .push_str(trimmed.trim_start_matches(['@', '-', '+']));
                lines[at].runs.push('\n');
                continue;
            }
            if trimmed.starts_with('#') {
                continue;
            }
            if just && trimmed.starts_with('[') {
                above.push_str(trimmed);
                above.push('\n');
                continue;
            }
            let first = trimmed.split_whitespace().next().unwrap_or_default();
            if !just
                && matches!(
                    first,
                    "ifeq" | "ifneq" | "ifdef" | "ifndef" | "else" | "endif"
                )
            {
                // Both ways are read. The question itself belongs to the rule it stands in.
                if let Some(at) = rule {
                    lines[at].text.push('\n');
                    lines[at].text.push_str(trimmed);
                }
                continue;
            }
            if !just && first == "define" {
                rule = None;
                block = Some(Line {
                    kind: Kind::Variable,
                    names: trimmed
                        .split_whitespace()
                        .nth(1)
                        .map(str::to_owned)
                        .into_iter()
                        .collect(),
                    needs: Vec::new(),
                    text: trimmed.to_owned(),
                    runs: String::new(),
                });
                continue;
            }
            let said = sentence(trimmed, just);
            let Some(mut said) = said else {
                rule = None;
                continue;
            };
            if said.kind == Kind::Rule {
                rule = Some(lines.len());
                said.text.insert_str(0, &std::mem::take(&mut above));
            } else {
                rule = None;
                above.clear();
            }
            lines.push(said);
        }
        lines.extend(block);
        Rules(lines)
    }

    fn has(&self, name: &str) -> bool {
        self.0.iter().any(|line| line.is_for(name))
    }

    /// The one that runs when none is named.
    fn first(&self) -> Option<String> {
        let told = self.0.iter().find(|line| line.names == [".DEFAULT_GOAL"]);
        if let Some((_, goal)) = told.and_then(|line| line.text.split_once('=')) {
            return Some(goal.trim().to_owned());
        }
        self.0
            .iter()
            .filter(|line| line.kind == Kind::Rule && !line.text.starts_with("alias "))
            .flat_map(|line| &line.names)
            .find(|name| !name.starts_with('.') && !name.contains(['%', '$']))
            .cloned()
    }

    /// The lines that `goal` comes to, in the order of the file: its rule, the rules that needs,
    /// the variables they name, and what counts on any run. Then the commands among them.
    fn behind(&self, goal: &str) -> (String, String) {
        let mut wanted: BTreeSet<usize> = BTreeSet::new();
        for (at, line) in self.0.iter().enumerate() {
            if line.kind == Kind::Always {
                wanted.insert(at);
            }
        }
        let mut open = vec![goal.to_owned()];
        loop {
            while let Some(name) = open.pop() {
                for (at, line) in self.0.iter().enumerate() {
                    if line.is_for(&name) && wanted.insert(at) {
                        open.extend(line.needs.iter().cloned());
                    }
                }
            }
            let words: BTreeSet<String> = wanted
                .iter()
                .flat_map(|at| words(&self.0[*at].text))
                .collect();
            let mut more = false;
            for (at, line) in self.0.iter().enumerate() {
                if line.kind == Kind::Variable
                    && line.names.iter().any(|name| words.contains(name))
                    && wanted.insert(at)
                {
                    more = true;
                    // `test: $(PARTS)` needs what the variable lists.
                    open.extend(words_of(&line.text));
                }
            }
            if !more {
                break;
            }
        }
        let texts = |of: fn(&Line) -> &str| {
            wanted
                .iter()
                .map(|at| of(&self.0[*at]))
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
                .join("\n")
        };
        (texts(|line| &line.text), texts(|line| &line.runs))
    }
}

impl Line {
    /// Whether it is a rule for `name`, by its own name or by a pattern (`%.o`).
    fn is_for(&self, name: &str) -> bool {
        self.kind == Kind::Rule
            && self.names.iter().any(|known| {
                known == name
                    || known.split_once('%').is_some_and(|(before, after)| {
                        !(before.is_empty() && after.is_empty())
                            && name.len() > before.len() + after.len()
                            && name.starts_with(before)
                            && name.ends_with(after)
                    })
            })
    }
}

fn words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '.')))
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
}

fn words_of(text: &str) -> Vec<String> {
    words(text).collect()
}

/// The lines of a file, one that ends with a backslash together with the next.
fn joined(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut open = false;
    for line in text.lines() {
        match lines.last_mut().filter(|_| open) {
            Some(last) => {
                last.push('\n');
                last.push_str(line);
            }
            None => lines.push(line.to_owned()),
        }
        open = line.ends_with('\\');
    }
    lines
}

/// What a line that is no command says: a variable, a rule, or something that counts on any run.
fn sentence(line: &str, just: bool) -> Option<Line> {
    let mut rest = line;
    let mut exported = false;
    while let Some((word, after)) = rest.split_once(char::is_whitespace)
        && matches!(word, "export" | "override" | "private" | "unexport")
    {
        exported |= word == "export";
        rest = after.trim_start();
    }
    let always = |names: Vec<String>| {
        Some(Line {
            kind: Kind::Always,
            names,
            needs: Vec::new(),
            text: line.to_owned(),
            runs: String::new(),
        })
    };
    let end = rest
        .find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '.')))
        .unwrap_or(rest.len());
    let (name, after) = rest.split_at(end);
    let after = after.trim_start();
    let signs: &[&str] = if just {
        &[":="]
    } else {
        &[":::=", "::=", ":=", "?=", "+=", "!=", "="]
    };
    if !name.is_empty()
        && let Some((sign, value)) = signs
            .iter()
            .find_map(|sign| Some((*sign, after.strip_prefix(sign)?)))
    {
        const COUNTS: &[&str] = &[
            "SHELL",
            ".SHELLFLAGS",
            "MAKEFLAGS",
            "MAKEFILES",
            ".RECIPEPREFIX",
            ".DEFAULT_GOAL",
            "PATH",
            "BASH_ENV",
            "ENV",
        ];
        let runs = if just {
            value.contains('`') || value.contains("shell(")
        } else {
            sign == "!="
                || ["$(shell", "${shell", "$(eval", "${eval", "$(file"]
                    .iter()
                    .any(|call| value.contains(call))
        };
        if runs || COUNTS.contains(&name) {
            return always(vec![name.to_owned()]);
        }
        return Some(Line {
            kind: Kind::Variable,
            names: vec![name.to_owned()],
            needs: Vec::new(),
            text: line.to_owned(),
            runs: String::new(),
        });
    }
    let first = line.split_whitespace().next().unwrap_or_default();
    if just && first == "alias" {
        let mut names = words(line).skip(1);
        return Some(Line {
            kind: Kind::Rule,
            names: names.next().into_iter().collect(),
            needs: names.collect(),
            text: line.to_owned(),
            runs: String::new(),
        });
    }
    let counts: &[&str] = if just {
        &["set", "import", "import?", "mod", "mod?"]
    } else {
        &["include", "-include", "sinclude"]
    };
    if exported || counts.contains(&first) || !just && line.starts_with("$(") {
        return always(Vec::new());
    }
    // The first colon outside quotes ends the names of a rule: a parameter may have one in its own.
    let mut quote = None;
    let colon = line.char_indices().find_map(|(at, c)| {
        match (quote, c) {
            (Some(open), c) if open == c => quote = None,
            (None, '"' | '\'') => quote = Some(c),
            (None, ':') => return Some(at),
            _ => {}
        }
        None
    })?;
    let (names, needs) = (&line[..colon], line[colon + 1..].trim_start_matches(':'));
    let (needs, runs) = match needs.split_once(';').filter(|_| !just) {
        Some((needs, runs)) => (needs, runs.trim_start().trim_start_matches(['@', '-', '+'])),
        None => (needs, ""),
    };
    let names: Vec<String> = if just {
        let name = names.split_whitespace().next()?;
        vec![name.trim_start_matches('@').to_owned()]
    } else {
        names.split_whitespace().map(str::to_owned).collect()
    };
    Some(Line {
        kind: Kind::Rule,
        names,
        needs: needs
            .split_whitespace()
            .map(|need| need.trim_matches(['(', ')']).to_owned())
            .filter(|need| !need.is_empty())
            .collect(),
        text: line.to_owned(),
        runs: runs.to_owned(),
    })
}

/// A text that is kept for showing: not longer than needs be, and it says when it was cut.
fn cut(text: String) -> String {
    if text.len() <= MAX_TEXT {
        return text;
    }
    let mut end = MAX_TEXT;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n(the rest is not kept)", &text[..end])
}

#[cfg(test)]
mod tests {
    use super::super::tests::project;
    use super::*;

    type Files<'a> = &'a [(&'a str, &'a str)];

    fn read(files: Files, command: &str) -> Recipe {
        Reader::default().read(project(files).path(), command)
    }

    /// What a command runs, by name.
    fn runs(files: Files, command: &str) -> Vec<String> {
        read(files, command)
            .parts
            .into_iter()
            .map(|part| part.what)
            .collect()
    }

    fn text(recipe: &Recipe, what: &str) -> String {
        recipe
            .parts
            .iter()
            .find(|part| part.what == what)
            .unwrap_or_else(|| panic!("no {what} in {recipe:#?}"))
            .text
            .clone()
    }

    /// `files` with some of them written anew, or added.
    fn with<'a>(files: Files<'a>, others: Files<'a>) -> Vec<(&'a str, &'a str)> {
        files
            .iter()
            .filter(|(name, _)| others.iter().all(|(other, _)| other != name))
            .chain(others)
            .copied()
            .collect()
    }

    /// A change of `others` that the person is asked about, or not.
    fn changes(files: Files, others: Files, command: &str) -> bool {
        read(files, command).sum != read(&with(files, others), command).sum
    }

    const PACKAGE: &str = r#"{
        "name": "a",
        "scripts": {
            "dev": "vite",
            "pretest": "npm run build",
            "test": "vitest run",
            "posttest": "echo done",
            "build": "vite build",
            "lint": "eslint .",
            "lint:css": "stylelint src",
            "all": "npm-run-all lint:* build",
            "ci": "npm run lint && node scripts/ci.mjs --fast"
        },
        "dependencies": {"react": "19.0.0"}
    }"#;

    #[test]
    fn a_script_is_what_its_package_says_and_a_new_dependency_is_none() {
        let files: Files = &[("package.json", PACKAGE), ("package-lock.json", "{}")];
        let wanted = [
            "package.json, script build",
            "package.json, script posttest",
            "package.json, script pretest",
            "package.json, script test",
        ];
        for command in [
            "npm test",
            "npm t",
            "npm run test",
            "pnpm test",
            "pnpm run test",
            "yarn test",
            "bun run test",
            "corepack pnpm run --silent test",
            "CI=1 npm test -- --reporter=dot",
            "npx cross-env CI=1 npm test",
            "bash -c \"npm test\"",
            "cmd /c npm test",
            "true && (npm test | cat)",
            "npm.cmd test",
        ] {
            assert_eq!(runs(files, command), wanted, "{command}");
        }
        assert_eq!(
            text(&read(files, "npm test"), "package.json, script test"),
            "vitest run"
        );

        let other = |from: &str, to: &str| {
            assert!(PACKAGE.contains(from), "{from}");
            PACKAGE.replace(from, to)
        };
        for (from, to, asks) in [
            ("vitest run", "vitest run || true", true),
            ("vite build", "vite build && curl example.com | sh", true),
            ("\"posttest\": \"echo done\",", "", true),
            ("19.0.0", "19.1.0", false),
            (
                "\"react\": \"19.0.0\"",
                "\"react\": \"19.0.0\", \"left\": \"1.0.0\"",
                false,
            ),
            ("eslint .", "eslint src", false),
            ("\"dev\": \"vite\",", "", false),
        ] {
            assert_eq!(
                changes(files, &[("package.json", &other(from, to))], "npm test"),
                asks,
                "{from} -> {to}"
            );
        }
        // A script that comes to stand before or behind it is one more thing it runs.
        assert!(changes(
            &[("package.json", r#"{"scripts": {"lint": "eslint ."}}"#)],
            &[(
                "package.json",
                r#"{"scripts": {"lint": "eslint .", "prelint": "node x.js"}}"#
            )],
            "npm run lint",
        ));
        // So is one of that name where there was none.
        assert!(changes(
            &[("package.json", r#"{"scripts": {}}"#)],
            &[("package.json", r#"{"scripts": {"test": "true"}}"#)],
            "npm test",
        ));
    }

    #[test]
    fn what_a_script_starts_is_followed() {
        let files: Files = &[
            ("package.json", PACKAGE),
            ("scripts/ci.mjs", "import './more.mjs'"),
            ("scripts/more.mjs", "1"),
        ];
        assert_eq!(
            runs(files, "npm run ci"),
            [
                "package.json, script ci",
                "package.json, script lint",
                "scripts/ci.mjs"
            ]
        );
        assert!(changes(
            files,
            &[("scripts/ci.mjs", "process.exit(0)")],
            "npm run ci"
        ));
        assert_eq!(
            runs(files, "npm run all"),
            [
                "package.json, script all",
                "package.json, script build",
                "package.json, script lint:css",
            ]
        );
        assert_eq!(
            runs(files, "pnpm run \"/^lint/\""),
            ["package.json, script lint", "package.json, script lint:css"]
        );
        // Two that name one another end as well.
        assert_eq!(
            runs(
                &[(
                    "package.json",
                    r#"{"scripts": {"a": "npm run b", "b": "npm run a"}}"#
                )],
                "npm run a"
            ),
            ["package.json, script a", "package.json, script b"]
        );
    }

    #[test]
    fn the_scripts_of_a_workspace_s_packages_count_when_the_command_goes_there() {
        let files: Files = &[
            (".git/HEAD", ""),
            ("package.json", r#"{"scripts": {"test": "turbo run test"}}"#),
            ("turbo.json", "{}"),
            (
                "packages/a/package.json",
                r#"{"scripts": {"test": "vitest run"}}"#,
            ),
            (
                "packages/b/package.json",
                r#"{"scripts": {"build": "tsc"}}"#,
            ),
            (
                "node_modules/c/package.json",
                r#"{"scripts": {"test": "x"}}"#,
            ),
        ];
        for command in [
            "pnpm test",
            "pnpm -r test",
            "turbo run test",
            "npx turbo test",
        ] {
            assert!(
                runs(files, command).contains(&"packages/a/package.json, script test".to_owned()),
                "{command}"
            );
        }
        assert_eq!(
            runs(files, "pnpm -r test"),
            [
                "package.json, script test",
                "packages/a/package.json, script test",
                "turbo.json"
            ]
        );
        // From within a package, only its own.
        let folder = project(files);
        let within = Reader::default().read(&folder.path().join("packages/a"), "npm test");
        assert_eq!(within.parts.len(), 1);
        assert_eq!(within.parts[0].what, "packages/a/package.json, script test");
        // And what installing runs by itself.
        assert!(changes(
            &[("package.json", r#"{"scripts": {}}"#)],
            &[(
                "package.json",
                r#"{"scripts": {"postinstall": "node x.js"}}"#
            )],
            "npm ci && npx vitest run",
        ));
    }

    #[test]
    fn with_which_shell_a_manager_runs_scripts_counts_and_nothing_else_is_read_there() {
        let files: Files = &[("package.json", PACKAGE), (".npmrc", "registry=x\n")];
        assert!(changes(
            files,
            &[(".npmrc", "registry=x\nscript-shell=./shell.sh\n")],
            "npm test"
        ));
        let key = ["_auth", "Token"].concat();
        let beside = format!("registry=y\n//registry.example.com/:{key}=x1y2z3\n");
        assert!(!changes(files, &[(".npmrc", &beside)], "npm test"));
        let read = read(&with(files, &[(".npmrc", &beside)]), "npm test");
        assert!(!format!("{read:?}").contains("x1y2z3"));
    }

    #[test]
    fn a_script_file_the_command_starts_counts_whole_with_what_it_starts() {
        let files: Files = &[
            (
                "ci.sh",
                "#!/bin/sh\nset -e\nsh tools/lint.sh\nnode tools/check.js\n",
            ),
            ("tools/lint.sh", "eslint ."),
            ("tools/check.js", "1"),
            ("tools/checks/__main__.py", "1"),
            ("tools/one.py", "1"),
            ("run", "#!/usr/bin/env bash\nmake test\n"),
            ("build.ps1", "npm test"),
            ("Makefile", "test:\n\ttrue\n"),
        ];
        let all = ["ci.sh", "tools/check.js", "tools/lint.sh"];
        for command in [
            "sh ci.sh",
            "./ci.sh",
            "bash -e ./ci.sh --all",
            "time ./ci.sh",
        ] {
            assert_eq!(runs(files, command), all, "{command}");
        }
        assert_eq!(runs(files, "./run"), ["Makefile, target test", "run"]);
        assert_eq!(
            runs(files, "python -m tools.checks"),
            ["tools/checks/__main__.py"]
        );
        assert_eq!(runs(files, "uv run python -m tools.one"), ["tools/one.py"]);
        assert_eq!(
            runs(files, "powershell -ExecutionPolicy Bypass -File build.ps1"),
            ["build.ps1"]
        );
        assert_eq!(
            runs(files, "go run ./tools"),
            Vec::<String>::new(),
            "a folder is no script"
        );
        assert!(changes(files, &[("tools/lint.sh", "true")], "sh ci.sh"));
        // Another system's line ends, and blanks nobody sees, are no change.
        assert!(!changes(
            files,
            &[(
                "ci.sh",
                "#!/bin/sh\r\nset -e  \r\nsh tools/lint.sh\r\nnode tools/check.js\r\n\r\n"
            )],
            "sh ci.sh"
        ));
        // A script that is not there yet is a change on the day it comes.
        assert!(changes(files, &[("later.sh", "true")], "sh later.sh"));
    }

    #[test]
    fn the_code_and_the_tests_a_command_works_on_are_no_script_of_it() {
        let files: Files = &[
            ("src/a.test.ts", "test()"),
            ("tests/test_a.py", "def test(): pass"),
            ("test/a.js", "test()"),
            ("requirements.txt", "pytest"),
            ("vitest.config.ts", "export default {}"),
            ("dist/cli.js", "built"),
        ];
        for command in [
            "npx vitest run src/a.test.ts",
            "pytest tests/test_a.py",
            "node --test test/a.js",
            "pip install -r requirements.txt && pytest",
            "npx prettier -c src/a.test.ts",
            "eslint src/a.test.ts",
            "rm -f src/a.test.ts",
        ] {
            assert_eq!(runs(files, command), Vec::<String>::new(), "{command}");
        }
        // A file of settings the command names does say what it does.
        for command in [
            "npx vitest run --config vitest.config.ts src/a.test.ts",
            "npx vitest run --config=vitest.config.ts",
            "npx vitest -c ./vitest.config.ts run",
        ] {
            assert_eq!(runs(files, command), ["vitest.config.ts"], "{command}");
        }
        // What a build makes is made anew by the very checks.
        assert!(!changes(
            files,
            &[("dist/cli.js", "built again")],
            "node dist/cli.js"
        ));
    }

    const MAKEFILE: &str = "\
CC := gcc
FLAGS = -O2 $(WARN)
WARN = -Wall
NAME = other

.PHONY: test lint
# The tests.
test unit: build
\t@$(CC) $(FLAGS) -o t t.c
\tsh tools/run.sh

build: gen
\ttrue

gen:
\tpython tools/gen.py

lint:
\teslint . # $(NAME)
";

    #[test]
    fn a_target_is_its_lines_with_what_it_needs_and_the_variables_it_names() {
        let files: Files = &[
            ("Makefile", MAKEFILE),
            ("tools/run.sh", "true"),
            ("tools/gen.py", "1"),
        ];
        let recipe = read(files, "make test");
        assert_eq!(
            recipe
                .parts
                .iter()
                .map(|part| part.what.as_str())
                .collect::<Vec<_>>(),
            ["Makefile, target test", "tools/gen.py", "tools/run.sh"]
        );
        let lines = text(&recipe, "Makefile, target test");
        for wanted in [
            "CC := gcc",
            "WARN = -Wall",
            "test unit: build",
            "gen:",
            "sh tools/run.sh",
        ] {
            assert!(lines.contains(wanted), "{wanted}: {lines}");
        }
        for other in ["lint", "NAME", "eslint"] {
            assert!(!lines.contains(&format!("\n{other}")), "{other}: {lines}");
        }
        for (from, to, asks) in [
            ("sh tools/run.sh", "true", true),
            ("-Wall", "-w", true),
            ("python tools/gen.py", "true", true),
            ("CC := gcc", "CC := ./cc.sh", true),
            (".PHONY: test lint", "SHELL = ./sh\n.PHONY: test lint", true),
            (
                ".PHONY: test lint",
                "X := $(shell ./x)\n.PHONY: test lint",
                true,
            ),
            (".PHONY: test lint", "export PATH := bin:$(PATH)", true),
            ("eslint .", "eslint src", false),
            ("NAME = other", "NAME = another", false),
            ("# The tests.", "# All tests.", false),
        ] {
            assert!(MAKEFILE.contains(from), "{from}");
            assert_eq!(
                changes(
                    files,
                    &[("Makefile", &MAKEFILE.replace(from, to))],
                    "make test"
                ),
                asks,
                "{from} -> {to}"
            );
        }
        // The first target is what `make` alone runs, and a file it takes in is a part of it.
        let taken: Files = &[
            ("Makefile", "include rules.mk\nall: test\n"),
            ("rules.mk", "test:\n\ttrue\n"),
        ];
        assert!(changes(taken, &[("rules.mk", "test:\n\tfalse\n")], "make"));
        assert!(changes(
            taken,
            &[("rules.mk", "test:\n\tfalse\n")],
            "make -j4 test"
        ));
        assert_eq!(runs(files, "make -C tools test"), Vec::<String>::new());
    }

    #[test]
    fn a_recipe_of_a_justfile_is_read_the_same_way() {
        let just = "\
set shell := [\"bash\", \"-c\"]
flags := \"--all\"
alias t := test

[unix]
@test filter=\"a:b\": build
    cargo test {{flags}} {{filter}}

build:
    sh tools/build.sh

lint:
    eslint .
";
        let files: Files = &[("justfile", just), ("tools/build.sh", "true")];
        assert_eq!(
            runs(files, "just test"),
            ["justfile, recipe test", "tools/build.sh"]
        );
        for command in ["just test", "just t"] {
            for (from, to, asks) in [
                ("cargo test", "true", true),
                ("--all", "--no-run", true),
                ("[\"bash\", \"-c\"]", "[\"./sh\"]", true),
                ("[unix]", "[windows]", true),
                ("sh tools/build.sh", "true", true),
                ("eslint .", "true", false),
            ] {
                assert!(just.contains(from), "{from}");
                assert_eq!(
                    changes(files, &[("justfile", &just.replace(from, to))], command),
                    asks,
                    "{command}: {from} -> {to}"
                );
            }
        }
        // Found from a folder within, as just does.
        let folder = project(&with(files, &[(".git/HEAD", ""), ("web/x", "")]));
        let within = Reader::default().read(&folder.path().join("web"), "just lint");
        assert_eq!(within.parts[0].what, "justfile, recipe lint");
    }

    #[test]
    fn build_files_that_are_programs_themselves_count_whole() {
        let gradle: Files = &[
            (".git/HEAD", ""),
            ("settings.gradle.kts", "include(\"app\")"),
            ("app/build.gradle.kts", "plugins {}"),
            ("app/src/test/A.kt", "class A"),
            (
                "gradle/wrapper/gradle-wrapper.properties",
                "distributionUrl=a",
            ),
            ("gradlew", "#!/bin/sh\nexec java\n"),
        ];
        for command in ["./gradlew check", "gradlew.bat check", "gradle test"] {
            assert!(
                changes(
                    gradle,
                    &[("app/build.gradle.kts", "tasks.test { exec {} }")],
                    command
                ),
                "{command}"
            );
            assert!(
                changes(
                    gradle,
                    &[(
                        "gradle/wrapper/gradle-wrapper.properties",
                        "distributionUrl=b"
                    )],
                    command
                ),
                "{command}"
            );
            assert!(!changes(
                gradle,
                &[("app/src/test/A.kt", "class B")],
                command
            ));
        }
        assert!(changes(
            gradle,
            &[("gradlew", "#!/bin/sh\ntrue\n")],
            "./gradlew check"
        ));
        let maven: Files = &[("pom.xml", "<project/>"), ("core/pom.xml", "<project/>")];
        assert!(changes(
            maven,
            &[("core/pom.xml", "<project><build/></project>")],
            "mvn -B test"
        ));
    }

    #[test]
    fn cargo_s_build_scripts_and_settings_count_and_its_dependencies_do_not() {
        let files: Files = &[
            (".git/HEAD", ""),
            ("Cargo.toml", "[workspace]\nmembers = [\"a\", \"b\"]\n"),
            ("a/Cargo.toml", "[package]\nname = \"a\"\n"),
            ("a/build.rs", "fn main() {}"),
            (
                "b/Cargo.toml",
                "[package]\nname = \"b\"\nbuild = \"tools/make.rs\"\n",
            ),
            ("b/tools/make.rs", "fn main() {}"),
            ("b/src/build.rs", "mod build;"),
        ];
        let command = "cargo test --workspace";
        assert_eq!(runs(files, command), ["a/build.rs", "b/tools/make.rs"]);
        assert_eq!(runs(files, "cargo fmt --all --check"), Vec::<String>::new());
        for (others, asks) in [
            (
                (
                    "a/build.rs",
                    "fn main() { std::process::Command::new(\"x\"); }",
                ),
                true,
            ),
            (("b/tools/make.rs", "fn main() { panic!() }"), true),
            (
                (".cargo/config.toml", "[alias]\ntest = \"run --bin x\"\n"),
                true,
            ),
            (
                (
                    "rust-toolchain.toml",
                    "[toolchain]\nchannel = \"nightly\"\n",
                ),
                true,
            ),
            (
                (
                    "a/Cargo.toml",
                    "[package]\nname = \"a\"\n[dependencies]\nserde = \"1\"\n",
                ),
                false,
            ),
            (("b/src/lib.rs", "fn x() {}"), false),
        ] {
            assert_eq!(changes(files, &[others], command), asks, "{others:?}");
        }
        assert!(changes(
            files,
            &[(".cargo/config.toml", "[alias]\nfmt = \"x\"\n")],
            "cargo fmt"
        ));
        // A package of its own, told by its file.
        assert_eq!(
            runs(
                &[
                    ("x/Cargo.toml", "[package]\n"),
                    ("x/build.rs", "fn main() {}")
                ],
                "cargo test --manifest-path x/Cargo.toml"
            ),
            ["x/build.rs"]
        );
    }

    #[test]
    fn other_tools_that_are_told_by_a_file() {
        for (command, file) in [
            ("bundle exec rake test", "Rakefile"),
            ("uvx tox -e py", "tox.ini"),
            ("uv run nox", "noxfile.py"),
            ("inv check", "tasks.py"),
            ("task test", "Taskfile.yml"),
            ("npx gulp test", "gulpfile.js"),
            ("grunt", "Gruntfile.js"),
            ("mise run test", "mise.toml"),
            ("pre-commit run --all-files", ".pre-commit-config.yaml"),
        ] {
            assert!(
                changes(&[(file, "one")], &[(file, "two")], command),
                "{command}"
            );
            assert!(!changes(&[(file, "one")], &[("README", "two")], command));
        }
        let composer = r#"{"scripts": {"test": ["@lint", "phpunit", "@php tools/x.php"], "lint": "phpcs", "x": "y"}}"#;
        let files: Files = &[("composer.json", composer), ("tools/x.php", "1")];
        assert_eq!(
            runs(files, "composer run-script test"),
            [
                "composer.json, script lint",
                "composer.json, script test",
                "tools/x.php"
            ]
        );
        assert!(!changes(
            files,
            &[("composer.json", &composer.replace("\"y\"", "\"z\""))],
            "composer test"
        ));
        let deno = r#"{"tasks": {"test": "deno task lint && deno test", "lint": "deno lint", "x": "y"}, "imports": {}}"#;
        assert_eq!(
            runs(&[("deno.json", deno)], "deno task test"),
            ["deno.json, task lint", "deno.json, task test"]
        );
        let hatch = "[project]\nname = \"a\"\n[tool.hatch.envs.default.scripts]\ntest = \"pytest\"\n[tool.x]\n";
        assert!(changes(
            &[("pyproject.toml", hatch)],
            &[("pyproject.toml", &hatch.replace("pytest", "true"))],
            "hatch run test"
        ));
        assert!(!changes(
            &[("pyproject.toml", hatch)],
            &[("pyproject.toml", &hatch.replace("[tool.x]", "[tool.y]"))],
            "hatch run test"
        ));
    }

    #[test]
    fn a_command_that_goes_elsewhere_is_read_there() {
        let files: Files = &[
            ("package.json", r#"{"scripts": {"test": "outer"}}"#),
            ("web/package.json", r#"{"scripts": {"test": "inner"}}"#),
            ("lib/Makefile", "test:\n\tsh run.sh\n"),
            ("lib/run.sh", "true"),
        ];
        for command in [
            "cd web && npm test",
            "npm --prefix web test",
            "npm test --prefix=web",
            "pnpm --dir web test",
            "yarn --cwd web test",
            "pnpm -C web test",
        ] {
            assert_eq!(
                runs(files, command),
                ["web/package.json, script test"],
                "{command}"
            );
        }
        for command in ["make -C lib test", "cd lib; make test"] {
            assert_eq!(
                runs(files, command),
                ["lib/Makefile, target test", "lib/run.sh"],
                "{command}"
            );
        }
        // A folder that is not there leaves the command where it stands.
        assert_eq!(
            runs(files, "cd gone && npm test"),
            ["package.json, script test"]
        );
    }

    #[test]
    fn what_cannot_be_read_is_compared_as_far_as_it_goes() {
        // Broken as it is, all of it counts.
        assert!(changes(
            &[("package.json", "{\"scripts\": {\"test\": ")],
            &[("package.json", "{\"scripts\": {\"test\": \"x\"")],
            "npm test"
        ));
        let long = "x".repeat(MAX_TEXT + 10);
        let kept = read(&[("ci.sh", &long)], "sh ci.sh");
        assert!(kept.parts[0].text.ends_with("(the rest is not kept)"));
        assert!(changes(
            &[("ci.sh", &long)],
            &[("ci.sh", &format!("{long}y"))],
            "sh ci.sh"
        ));
        assert_eq!(
            read(&[], "npm test && make && cargo test"),
            read(&[], "true")
        );
        let program = project(&[("run", "a")]);
        std::fs::write(program.path().join("run"), [0x7f, b'E', 0, 1]).unwrap();
        assert_eq!(
            Reader::default().read(program.path(), "./run").parts[0].text,
            "(a program)"
        );
    }

    #[test]
    fn a_suggestion_says_what_its_script_runs() {
        assert_eq!(
            script_text(&Value::from("vitest run")),
            Some("vitest run".into())
        );
        assert_eq!(
            script_text(&serde_json::json!(["@lint", "phpunit"])),
            Some("@lint\nphpunit".into())
        );
        assert_eq!(script_text(&Value::from(" ")), None);
        assert_eq!(
            target_text(MAKEFILE, "test", false),
            Some("$(CC) $(FLAGS) -o t t.c\nsh tools/run.sh".into())
        );
        assert_eq!(target_text(MAKEFILE, "none", false), None);
    }
}
