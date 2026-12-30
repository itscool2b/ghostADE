//! The commands a project's own files name that could be its checks (docs/checks.md): what the
//! person may add with one press, each with what the script it names runs. Nothing is run here,
//! nothing is added, and no file can make either happen.

use std::path::{Path, PathBuf};

use serde_json::Value;

/// The most of a file that is read for this.
const MAX_FILE: u64 = 1024 * 1024;
/// The most suggestions one folder gives: a project has six checks.
const MAX_FOUND: usize = 10;

/// A command found in a folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Found {
    pub(super) name: String,
    pub(super) command: String,
    /// The file that names it.
    pub(super) from: String,
    /// What the script it names runs, for one that names a script.
    pub(super) runs: Option<String>,
}

/// Collects what is found, and gives two commands of one kind names that tell them apart.
#[derive(Default)]
struct List(Vec<Found>);

impl List {
    /// `plain` is what it is called alone (`Tests`), `full` when another has that name already
    /// (`Cargo tests`).
    fn add(&mut self, plain: &str, full: &str, command: impl Into<String>, from: &str) {
        self.add_script(plain, full, command, from, None);
    }

    fn add_script(
        &mut self,
        plain: &str,
        full: &str,
        command: impl Into<String>,
        from: &str,
        runs: Option<String>,
    ) {
        let taken = |name: &str| self.0.iter().any(|found| found.name == name);
        let name = if taken(plain) { full } else { plain };
        if self.0.len() < MAX_FOUND && !taken(name) {
            self.0.push(Found {
                name: name.to_owned(),
                command: command.into(),
                from: from.to_owned(),
                runs,
            });
        }
    }
}

fn read(folder: &Path, name: &str) -> Option<String> {
    let path = folder.join(name);
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn first<'a>(folder: &Path, names: &[&'a str]) -> Option<(&'a str, String)> {
    names
        .iter()
        .find_map(|name| read(folder, name).map(|text| (*name, text)))
}

/// The text of a script: itself, or a line for each command of a list.
pub(super) fn script_text(script: &Value) -> Option<String> {
    let line = |script: &Value| match script {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    let text = match script {
        Value::Array(commands) => commands.iter().map(line).collect::<Vec<_>>().join("\n"),
        other => line(other),
    };
    Some(text).filter(|text| !text.trim().is_empty())
}

/// A file as its folder spells it: on Windows and macOS a `Makefile` answers to `makefile` too.
fn spelled(path: PathBuf) -> PathBuf {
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

/// What `folder`'s files name, the most telling first.
pub(super) fn found_in(folder: &Path) -> Vec<Found> {
    let mut list = List::default();
    javascript(folder, &mut list);
    rust(folder, &mut list);
    go(folder, &mut list);
    python(folder, &mut list);
    ruby(folder, &mut list);
    php(folder, &mut list);
    java(folder, &mut list);
    recipes(
        folder,
        &mut list,
        "make",
        &["Makefile", "makefile", "GNUmakefile"],
    );
    recipes(
        folder,
        &mut list,
        "just",
        &["justfile", "Justfile", ".justfile"],
    );
    list.0
}

/// The package manager the project's lockfile names, in this folder or in the workspace above it;
/// else the one its `packageManager` names; else npm.
fn package_manager(folder: &Path, package: &Value) -> &'static str {
    const LOCKS: [(&str, &str); 7] = [
        ("pnpm-lock.yaml", "pnpm"),
        ("yarn.lock", "yarn"),
        ("bun.lock", "bun"),
        ("bun.lockb", "bun"),
        ("package-lock.json", "npm"),
        ("npm-shrinkwrap.json", "npm"),
        ("deno.lock", "deno"),
    ];
    for place in folder.ancestors().take(6) {
        if let Some((_, manager)) = LOCKS.iter().find(|(lock, _)| place.join(lock).is_file()) {
            // Deno runs a package's scripts as tasks; its own lockfile says nothing about npm's.
            return if *manager == "deno" { "npm" } else { manager };
        }
        // Not past the repository: what lies above it is another project's.
        if place.join(".git").exists() {
            break;
        }
    }
    let named = package.get("packageManager").and_then(Value::as_str);
    match named.and_then(|named| named.split('@').next()) {
        Some("pnpm") => "pnpm",
        Some("yarn") => "yarn",
        Some("bun") => "bun",
        _ => "npm",
    }
}

fn javascript(folder: &Path, list: &mut List) {
    const FILE: &str = "package.json";
    let Some(package) =
        read(folder, FILE).and_then(|text| serde_json::from_str::<Value>(&text).ok())
    else {
        return;
    };
    let Some(scripts) = package.get("scripts").and_then(Value::as_object) else {
        return;
    };
    let manager = package_manager(folder, &package);
    for (name, spellings) in [
        ("Tests", &["test", "tests", "test:unit"][..]),
        ("Lint", &["lint"][..]),
        (
            "Types",
            &[
                "typecheck",
                "type-check",
                "check-types",
                "check:types",
                "types",
                "tsc",
            ][..],
        ),
        ("Check", &["check"][..]),
        ("Build", &["build"][..]),
    ] {
        let found = spellings.iter().find_map(|spelling| {
            let said = scripts.get(*spelling)?;
            let script = said.as_str()?;
            runs_once(script).map(|arguments| {
                let mut command = format!("{manager} run {spelling}");
                if let Some(arguments) = arguments {
                    // npm keeps what follows for itself unless it is told where the script's begin.
                    let dashes = if manager == "npm" { " --" } else { "" };
                    command.push_str(&format!("{dashes} {arguments}"));
                }
                (command, script_text(said))
            })
        });
        if let Some((command, runs)) = found {
            list.add_script(name, name, command, FILE, runs);
        }
    }
}

/// Whether a script ends by itself, and what it needs to be told so that it does. `None` for one
/// that waits for changes, and for the placeholder npm writes into a new project.
fn runs_once(script: &str) -> Option<Option<&'static str>> {
    /// Test runners that watch unless they are told not to.
    const WATCHERS: [(&str, &str); 4] = [
        ("react-scripts test", "--watchAll=false"),
        ("react-app-rewired test", "--watchAll=false"),
        ("craco test", "--watchAll=false"),
        ("ng test", "--watch=false"),
    ];
    let script = script.trim();
    if script.is_empty() || script.contains("no test specified") {
        return None;
    }
    let told = ["--watch=false", "--watchAll=false", "--no-watch"]
        .iter()
        .any(|word| script.contains(word));
    if !told {
        if script.contains("--watch") || script.split_whitespace().any(|word| word == "watch") {
            return None;
        }
        if let Some((_, arguments)) = WATCHERS.iter().find(|(runner, _)| script.contains(runner)) {
            return Some(Some(arguments));
        }
    }
    Some(None)
}

fn rust(folder: &Path, list: &mut List) {
    const FILE: &str = "Cargo.toml";
    let Some(text) = read(folder, FILE) else {
        return;
    };
    let all = if text.lines().any(|line| line.trim() == "[workspace]") {
        " --workspace"
    } else {
        ""
    };
    list.add("Tests", "Cargo tests", format!("cargo test{all}"), FILE);
    list.add(
        "Clippy",
        "Clippy",
        format!("cargo clippy{all} --all-targets"),
        FILE,
    );
    list.add("Format", "Cargo format", "cargo fmt --all --check", FILE);
}

fn go(folder: &Path, list: &mut List) {
    const FILE: &str = "go.mod";
    if folder.join(FILE).is_file() {
        list.add("Tests", "Go tests", "go test ./...", FILE);
        list.add("Vet", "Go vet", "go vet ./...", FILE);
    }
}

/// Whether a Python project's file sets `tool` up or asks for it.
fn python_has(text: &str, tool: &str) -> bool {
    text.lines().any(|line| {
        let line = line.trim();
        if line.starts_with('#') {
            return false;
        }
        line.starts_with(&format!("[tool.{tool}"))
            || line
                .strip_prefix(tool)
                .is_some_and(|rest| rest.trim_start().starts_with('='))
            || ['"', '\''].iter().any(|quote| {
                line.match_indices(&format!("{quote}{tool}"))
                    .any(|(at, found)| {
                        line[at + found.len()..]
                            .starts_with(|next: char| next == *quote || " <>=~!;[".contains(next))
                    })
            })
    })
}

fn python(folder: &Path, list: &mut List) {
    const FILE: &str = "pyproject.toml";
    let Some(text) = read(folder, FILE) else {
        return;
    };
    let run = [
        ("uv.lock", "uv run "),
        ("poetry.lock", "poetry run "),
        ("pdm.lock", "pdm run "),
        ("Pipfile.lock", "pipenv run "),
    ]
    .iter()
    .find(|(lock, _)| folder.join(lock).is_file())
    .map_or("", |(_, run)| run);
    if python_has(&text, "pytest") {
        list.add("Tests", "Python tests", format!("{run}pytest"), FILE);
    }
    if python_has(&text, "ruff") {
        list.add("Ruff", "Ruff", format!("{run}ruff check ."), FILE);
    }
}

fn ruby(folder: &Path, list: &mut List) {
    const FILE: &str = "Gemfile";
    let Some(text) = read(folder, FILE) else {
        return;
    };
    let has = |gem: &str| {
        text.lines().any(|line| {
            let line = line.trim();
            line.starts_with("gem") && line.contains(gem)
        })
    };
    if has("rspec") {
        list.add("Tests", "RSpec", "bundle exec rspec", FILE);
    } else if folder.join("Rakefile").is_file() && folder.join("test").is_dir() {
        list.add("Tests", "Rake tests", "bundle exec rake test", FILE);
    }
    if has("rubocop") {
        list.add("RuboCop", "RuboCop", "bundle exec rubocop", FILE);
    }
}

fn php(folder: &Path, list: &mut List) {
    const FILE: &str = "composer.json";
    let Some(package) =
        read(folder, FILE).and_then(|text| serde_json::from_str::<Value>(&text).ok())
    else {
        return;
    };
    let script = |name: &str| package.get("scripts").and_then(|scripts| scripts.get(name));
    if let Some(test) = script("test") {
        list.add_script(
            "Tests",
            "PHP tests",
            "composer run-script test",
            FILE,
            script_text(test),
        );
    } else if package
        .get("require-dev")
        .and_then(|dev| dev.get("phpunit/phpunit"))
        .is_some()
    {
        list.add("Tests", "PHP tests", "vendor/bin/phpunit", FILE);
    }
    for (name, scripts) in [
        ("Lint", &["lint"][..]),
        ("Check", &["check"][..]),
        ("Analysis", &["analyse", "analyze", "phpstan"][..]),
    ] {
        if let Some((found, said)) = scripts.iter().find_map(|name| Some((name, script(name)?))) {
            list.add_script(
                name,
                &format!("Composer {found}"),
                format!("composer run-script {found}"),
                FILE,
                script_text(said),
            );
        }
    }
}

fn java(folder: &Path, list: &mut List) {
    let here = |names: &[&'static str]| {
        names
            .iter()
            .copied()
            .find(|name| folder.join(name).is_file())
    };
    if let Some(file) = here(&[
        "build.gradle.kts",
        "build.gradle",
        "settings.gradle.kts",
        "settings.gradle",
    ]) {
        let gradle = if here(&["gradlew"]).is_some() {
            "./gradlew"
        } else {
            "gradle"
        };
        list.add("Check", "Gradle check", format!("{gradle} check"), file);
    }
    if let Some(file) = here(&["pom.xml"]) {
        let maven = if here(&["mvnw"]).is_some() {
            "./mvnw"
        } else {
            "mvn"
        };
        list.add("Tests", "Maven tests", format!("{maven} -B test"), file);
    }
}

/// The targets of a Makefile, or the recipes of a justfile, that need nothing said to them.
fn recipes(folder: &Path, list: &mut List, program: &str, names: &[&str]) {
    let Some((file, text)) = first(folder, names) else {
        return;
    };
    let file = spelled(folder.join(file));
    let file = file.file_name().unwrap_or_default().to_string_lossy();
    for (name, spellings) in [
        ("Tests", &["test", "tests"][..]),
        ("Lint", &["lint"][..]),
        ("Types", &["typecheck", "type-check"][..]),
        ("Check", &["check"][..]),
        ("Build", &["build"][..]),
    ] {
        let found = spellings
            .iter()
            .find(|target| text.lines().any(|line| names_target(line, target, program)));
        if let Some(target) = found {
            list.add_script(
                name,
                &format!("{program} {target}"),
                format!("{program} {target}"),
                &file,
                target_text(&text, target, program),
            );
        }
    }
}

/// `test:`, `test::`, `@test:` and, in a Makefile, `test lint: deps`; not `test := x`. In a justfile
/// what follows the name are its parameters: a recipe that must be told something is left out.
fn names_target(line: &str, target: &str, program: &str) -> bool {
    if line.starts_with(char::is_whitespace) || line.starts_with('#') {
        return false;
    }
    let Some((names, rest)) = line.split_once(':') else {
        return false;
    };
    if rest.starts_with('=') {
        return false;
    }
    let mut names = names.split_whitespace();
    if program == "just" {
        return names.next().map(|name| name.trim_start_matches('@')) == Some(target)
            && names.all(|parameter| parameter.contains('=') || parameter.starts_with('*'));
    }
    let names: Vec<&str> = names.collect();
    names.contains(&target) && !names.iter().any(|name| name.contains(['=', '$', '"']))
}

/// The commands under a Makefile's target, or a justfile's recipe.
fn target_text(text: &str, target: &str, program: &str) -> Option<String> {
    let commands: Vec<&str> = text
        .lines()
        .skip_while(|line| !names_target(line, target, program))
        .skip(1)
        .take_while(|line| line.starts_with([' ', '\t']) || line.trim().is_empty())
        .map(|line| line.trim().trim_start_matches('@'))
        .filter(|line| !line.is_empty())
        .collect();
    Some(commands.join("\n")).filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use super::super::tests::project;
    use super::*;

    fn found(files: &[(&str, &str)]) -> Vec<(String, String, String)> {
        found_in(project(files).path())
            .into_iter()
            .map(|found| (found.name, found.command, found.from))
            .collect()
    }

    fn commands(files: &[(&str, &str)]) -> Vec<String> {
        found(files)
            .into_iter()
            .map(|(_, command, _)| command)
            .collect()
    }

    #[test]
    fn a_package_s_scripts_go_through_the_manager_its_lockfile_names() {
        let package = r#"{"scripts": {"dev": "vite", "build": "vite build", "test": "vitest run",
            "lint": "eslint .", "type-check": "tsc --noEmit", "check": "biome check"}}"#;
        assert_eq!(
            found(&[("package.json", package), ("pnpm-lock.yaml", "")]),
            [
                ("Tests", "pnpm run test"),
                ("Lint", "pnpm run lint"),
                ("Types", "pnpm run type-check"),
                ("Check", "pnpm run check"),
                ("Build", "pnpm run build"),
            ]
            .map(|(name, command)| (
                name.into(),
                command.into(),
                "package.json".into()
            ))
        );
        for (lock, manager) in [
            ("yarn.lock", "yarn"),
            ("bun.lock", "bun"),
            ("bun.lockb", "bun"),
            ("package-lock.json", "npm"),
        ] {
            assert_eq!(
                commands(&[("package.json", package), (lock, "")])[0],
                format!("{manager} run test")
            );
        }
        // Without a lockfile, what the package itself names, and npm when it names none.
        assert_eq!(commands(&[("package.json", package)])[0], "npm run test");
        assert_eq!(
            commands(&[(
                "package.json",
                r#"{"packageManager": "yarn@4.5.0", "scripts": {"test": "jest"}}"#
            )]),
            ["yarn run test"]
        );
    }

    #[test]
    fn a_package_in_a_workspace_uses_the_workspace_s_lockfile_and_no_other_project_s() {
        let package = r#"{"scripts": {"test": "vitest run"}}"#;
        let workspace = project(&[
            ("pnpm-lock.yaml", ""),
            (".git/HEAD", ""),
            ("packages/a/package.json", package),
        ]);
        assert_eq!(
            found_in(&workspace.path().join("packages/a"))[0].command,
            "pnpm run test"
        );
        let beside = project(&[
            ("yarn.lock", ""),
            ("inner/.git/HEAD", ""),
            ("inner/package.json", package),
        ]);
        assert_eq!(
            found_in(&beside.path().join("inner"))[0].command,
            "npm run test"
        );
    }

    #[test]
    fn a_script_that_never_ends_is_told_to_or_left_out() {
        let with = |script: &str, lock: &str| {
            commands(&[
                (
                    "package.json",
                    &format!(r#"{{"scripts": {{"test": "{script}"}}}}"#),
                ),
                (lock, ""),
            ])
        };
        assert_eq!(
            with("react-scripts test", "package-lock.json"),
            ["npm run test -- --watchAll=false"]
        );
        assert_eq!(
            with("ng test", "pnpm-lock.yaml"),
            ["pnpm run test --watch=false"]
        );
        assert_eq!(
            with("react-scripts test --watchAll=false", "package-lock.json"),
            ["npm run test"]
        );
        assert!(with("jest --watch", "package-lock.json").is_empty());
        assert!(with("vitest watch", "package-lock.json").is_empty());
        assert!(
            with(
                r#"echo \"Error: no test specified\" && exit 1"#,
                "package-lock.json"
            )
            .is_empty(),
            "npm's placeholder is no test"
        );
    }

    #[test]
    fn every_kind_of_project_names_its_own() {
        for (files, wanted) in [
            (
                &[("Cargo.toml", "[package]\nname = \"a\"\n")][..],
                &[
                    "cargo test",
                    "cargo clippy --all-targets",
                    "cargo fmt --all --check",
                ][..],
            ),
            (
                &[("Cargo.toml", "[workspace]\nmembers = []\n")],
                &[
                    "cargo test --workspace",
                    "cargo clippy --workspace --all-targets",
                    "cargo fmt --all --check",
                ],
            ),
            (
                &[("go.mod", "module a\n")],
                &["go test ./...", "go vet ./..."],
            ),
            (
                &[
                    (
                        "pyproject.toml",
                        "[dependency-groups]\ndev = [\"pytest>=8\", \"ruff\"]\n",
                    ),
                    ("uv.lock", ""),
                ],
                &["uv run pytest", "uv run ruff check ."],
            ),
            (
                &[(
                    "pyproject.toml",
                    "[tool.poetry.group.dev.dependencies]\npytest = \"^8\"\n\n[tool.ruff.lint]\n",
                )],
                &["pytest", "ruff check ."],
            ),
            (
                &[(
                    "pyproject.toml",
                    "# pytest = later\ndependencies = [\"pytest-cov\", \"ruff-lsp\"]\n",
                )],
                &[],
            ),
            (
                &[("Gemfile", "gem 'rspec-rails'\ngem \"rubocop\"\n")],
                &["bundle exec rspec", "bundle exec rubocop"],
            ),
            (
                &[
                    ("Gemfile", "gem 'rake'\n"),
                    ("Rakefile", ""),
                    ("test/a_test.rb", ""),
                ],
                &["bundle exec rake test"],
            ),
            (
                &[(
                    "composer.json",
                    r#"{"scripts": {"test": "phpunit", "analyse": "phpstan"}}"#,
                )],
                &["composer run-script test", "composer run-script analyse"],
            ),
            (
                &[(
                    "composer.json",
                    r#"{"require-dev": {"phpunit/phpunit": "^11"}}"#,
                )],
                &["vendor/bin/phpunit"],
            ),
            (
                &[("build.gradle.kts", ""), ("gradlew", "")],
                &["./gradlew check"],
            ),
            (&[("pom.xml", "")], &["mvn -B test"]),
        ] {
            assert_eq!(commands(files), wanted, "{files:?}");
        }
    }

    #[test]
    fn a_makefile_s_targets_are_told_from_its_variables() {
        assert_eq!(
            commands(&[(
                "Makefile",
                "lint := yes\n.PHONY: build\ntest unit: deps\n\tgo test\ncheck::\n\ttrue\n# build: no\nbuild_all:\n"
            )]),
            ["make test", "make check"]
        );
        assert_eq!(
            commands(&[(
                "justfile",
                "set shell := [\"bash\"]\n@test:\n  cargo test\nbuild target:\n  x {{target}}\nlint: test\n  y\ncheck all=\"yes\":\n  z\n"
            )]),
            ["just test", "just lint", "just check"]
        );
    }

    /// Before somebody adds one they see what the script it names does.
    #[test]
    fn one_that_names_a_script_says_what_that_runs() {
        let dir = project(&[
            ("package.json", r#"{"scripts": {"test": "vitest run"}}"#),
            ("Cargo.toml", "[package]\n"),
            ("Makefile", "test: build\n\t@go test ./...\n"),
            (
                "composer.json",
                r#"{"scripts": {"test": ["@lint", "phpunit"]}}"#,
            ),
        ]);
        let runs: Vec<(String, Option<String>)> = found_in(dir.path())
            .into_iter()
            .filter(|found| found.command.contains("test"))
            .map(|found| (found.command, found.runs))
            .collect();
        assert_eq!(
            runs,
            [
                ("npm run test", Some("vitest run")),
                ("cargo test", None),
                ("composer run-script test", Some("@lint\nphpunit")),
                ("make test", Some("go test ./...")),
            ]
            .map(|(command, runs)| (command.to_owned(), runs.map(str::to_owned)))
        );
    }

    #[test]
    fn two_kinds_in_one_folder_have_names_of_their_own() {
        let names: Vec<String> = found(&[
            ("package.json", r#"{"scripts": {"test": "vitest run"}}"#),
            ("Cargo.toml", "[package]\n"),
            ("Makefile", "test:\n\ttrue\n"),
        ])
        .into_iter()
        .map(|(name, _, _)| name)
        .collect();
        assert_eq!(
            names,
            ["Tests", "Cargo tests", "Clippy", "Format", "make test"]
        );
    }

    #[test]
    fn files_that_say_nothing_or_nonsense_give_nothing() {
        for files in [
            &[][..],
            &[("package.json", "not json")],
            &[("package.json", "[]")],
            &[("package.json", r#"{"scripts": ["test"]}"#)],
            &[("package.json", r#"{"scripts": {"test": 5, "lint": ""}}"#)],
            &[("composer.json", "")],
            &[("package.json/inner", "a folder in its place")],
        ] {
            assert!(commands(files).is_empty(), "{files:?}");
        }
        let huge = " ".repeat(MAX_FILE as usize + 1);
        assert!(commands(&[("package.json", &huge)]).is_empty());
        assert!(found_in(Path::new("/no/such/folder")).is_empty());
    }
}
