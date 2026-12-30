//! The cleanup on temporary folders with real Git. Nothing here touches the real data folder or
//! any real agent home.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use super::*;

const FAST: Retry = Retry {
    attempts: 3,
    step: Duration::from_millis(10),
};

/// Git for building fixtures, with no global or system configuration of the person's.
fn fixture_git(dir: &Path, args: &[&str]) -> String {
    let empty = dir.parent().unwrap_or(dir).join(".fixture-gitconfig");
    if !empty.exists() {
        let _ = std::fs::write(&empty, "");
    }
    let output = Command::new("git")
        .args([
            "-c",
            "user.name=auracode test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "init.defaultBranch=main",
            "-c",
            "core.autocrlf=false",
        ])
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", &empty)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .expect("git runs");
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

/// The person's repository with one commit on main.
fn repository(parent: &Path) -> PathBuf {
    let repo = parent.join("project");
    std::fs::create_dir_all(&repo).unwrap();
    fixture_git(&repo, &["init", "-q"]);
    std::fs::write(repo.join("README.md"), "project\n").unwrap();
    fixture_git(&repo, &["add", "README.md"]);
    fixture_git(&repo, &["commit", "-q", "-m", "first"]);
    repo
}

/// A worktree made the way Ghost makes one: in the data folder, on its own branch, locked.
fn auracode_worktree(repo: &Path, root: &Path, name: &str, branch: &str) -> PathBuf {
    let path = root
        .join("profiles")
        .join("local")
        .join("worktrees")
        .join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    fixture_git(
        repo,
        &[
            "worktree",
            "add",
            "-q",
            "--lock",
            "--reason",
            &format!("auracode {name}"),
            "-b",
            branch,
            path.to_str().unwrap(),
            "HEAD",
        ],
    );
    path
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A data folder with what Ghost keeps: identity, a profile with its database, checkpoints
/// (with a read-only Git object), logs, adapters and the Windows webview profile.
fn data_folder(root: &Path) {
    write(&root.join("device.json"), "{}");
    write(&root.join("state.json"), "{}");
    let profile = root.join("profiles").join("local");
    write(&profile.join("profile.json"), "{}");
    write(&profile.join("aura.db"), "db");
    write(&profile.join("owner.lock"), "");
    write(&profile.join("logs/protocol/chat/spawn.jsonl"), "{}");
    let object = profile.join("checkpoints/folder.git/objects/ab/cdef");
    write(&object, "object");
    let mut permissions = std::fs::metadata(&object).unwrap().permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&object, permissions).unwrap();
    write(
        &root.join("adapters/claude-agent-acp-1.0.0/node_modules/x/index.js"),
        "x",
    );
    write(&root.join("EBWebView/Default/Cookies"), "cookies");
    for file in [
        "remote.json",
        "door.json",
        "whats-new.json",
        "counted.json",
        "update-restart.json",
        "agents/agents.json",
        "agents/agents.lock",
        "agents/variables.json",
        "agents/registry.json",
        "agents/marks/one.svg",
        "agents/installed/one/1.0.0/node_modules/one/index.js",
        "agents/leftover/one-0.9.0/index.js",
        "agents/empty/.keep",
        "devices/android/avd/one.ini",
        "devices/ios/simulators.json",
        "game/chats.json",
        "game/godot/4.5/godot.exe",
        "links/a1.link",
        "logs/ghost.log",
        "logs/ghost.1.log",
        "models/dictation/large.bin",
        "runtime/node/v24.1.0/node.exe",
        "runtime/npm/package.json",
    ] {
        write(&root.join(file), "x");
    }
}

/// The person's agent homes, with configuration Ghost must never touch.
fn agent_homes(home: &Path) -> Vec<PathBuf> {
    let files = vec![
        home.join(".claude/settings.json"),
        home.join(".claude/CLAUDE.md"),
        home.join(".codex/config.toml"),
        home.join(".pi/agent/settings.json"),
        home.join(".claude.json"),
    ];
    for file in &files {
        write(file, "the person's own");
    }
    files
}

struct Machine {
    _temp: tempfile::TempDir,
    home: PathBuf,
    dirs: PlatformDirs,
}

fn machine() -> Machine {
    let temp = tempfile::tempdir().unwrap();
    let base = temp.path().to_path_buf();
    let home = base.join("home");
    let dirs = PlatformDirs {
        home: Some(home.clone()),
        local_data: Some(base.join("local")),
        config: Some(base.join("roaming")),
        cache: Some(base.join("local")),
        temp: Some(base.join("tmp")),
    };
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(base.join("tmp")).unwrap();
    Machine {
        _temp: temp,
        home,
        dirs,
    }
}

#[test]
fn a_machine_cleanup_removes_everything_and_touches_no_agent_home_or_repository() {
    let m = machine();
    let targets = Targets::machine(Os::Windows, &m.dirs, None);
    let root = targets.data_roots[0].clone();
    data_folder(&root);
    write(
        &m.dirs
            .config
            .clone()
            .unwrap()
            .join(crate::paths::APP_IDENTIFIER)
            .join(".window-state.json"),
        "{}",
    );
    let temp = m.dirs.temp.clone().unwrap();
    write(
        &temp.join("Ghost-0.2.0-updater-abc123/Ghost_0.2.0_x64-setup.exe"),
        "exe",
    );
    write(&temp.join("ghost-cli-probe-xyz/repo/file"), "x");
    write(
        &temp.join("auracode-preview/d/device.json"),
        "another app's test data",
    );
    write(&temp.join("unrelated.txt"), "not ours");
    let agents = agent_homes(&m.home);
    let repo = repository(&m.home.join("code"));
    let clean = auracode_worktree(&repo, &root, "clean0000001", "ghost/clean");

    let git = GitTool::from_path();
    let plan = plan(&targets, &git);
    assert_eq!(plan.worktrees.len(), 1);
    assert!(!plan.worktrees[0].unsaved(), "{:?}", plan.worktrees[0]);
    let kinds: Vec<_> = plan.items.iter().map(|item| item.kind).collect();
    assert_eq!(
        kinds,
        [
            ItemKind::Data,
            ItemKind::App,
            ItemKind::Temporary,
            ItemKind::Temporary
        ]
    );
    let report = execute(&plan, &WorktreeChoice::KeepUnsaved, &git, &FAST);

    assert!(report.complete(), "{:?}", report.failed);
    assert!(!root.exists());
    assert!(
        !m.dirs
            .config
            .clone()
            .unwrap()
            .join(crate::paths::APP_IDENTIFIER)
            .exists()
    );
    assert!(!temp.join("Ghost-0.2.0-updater-abc123").exists());
    assert!(!temp.join("ghost-cli-probe-xyz").exists());
    assert!(temp.join("auracode-preview/d/device.json").exists());
    assert!(temp.join("unrelated.txt").exists());
    assert!(!clean.exists());
    for file in agents {
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "the person's own");
    }
    // The repository: its files, its branches (Ghost's too) and no stale registration.
    assert_eq!(
        std::fs::read_to_string(repo.join("README.md")).unwrap(),
        "project\n"
    );
    let branches = fixture_git(&repo, &["branch", "--list", "--format=%(refname:short)"]);
    assert!(
        branches.lines().any(|branch| branch == "main"),
        "{branches}"
    );
    assert!(
        branches.lines().any(|branch| branch == "ghost/clean"),
        "{branches}"
    );
    let registered = fixture_git(&repo, &["worktree", "list", "--porcelain"]);
    assert_eq!(registered.matches("worktree ").count(), 1, "{registered}");

    // A second run finds nothing and changes nothing.
    let again = super::plan(&targets, &git);
    assert!(again.is_empty(), "{:?}", again.items);
    let second = execute(&again, &WorktreeChoice::KeepUnsaved, &git, &FAST);
    assert!(second.complete() && second.removed.is_empty() && second.kept.is_empty());
}

#[test]
fn worktrees_with_unsaved_work_are_reported_and_kept_unless_chosen() {
    let m = machine();
    let targets = Targets::machine(Os::Windows, &m.dirs, None);
    let root = targets.data_roots[0].clone();
    data_folder(&root);
    let repo = repository(&m.home.join("code"));
    let dirty = auracode_worktree(&repo, &root, "dirty0000001", "ghost/dirty");
    write(&dirty.join("notes.txt"), "not committed");
    std::fs::write(dirty.join("README.md"), "edited\n").unwrap();
    let ahead = auracode_worktree(&repo, &root, "ahead0000001", "ghost/ahead");
    write(&ahead.join("feature.txt"), "feature");
    fixture_git(&ahead, &["add", "feature.txt"]);
    fixture_git(&ahead, &["commit", "-q", "-m", "feature"]);
    let detached = auracode_worktree(&repo, &root, "detach000001", "ghost/detached");
    fixture_git(&detached, &["checkout", "-q", "--detach"]);
    write(&detached.join("lost.txt"), "lost");
    fixture_git(&detached, &["add", "lost.txt"]);
    fixture_git(&detached, &["commit", "-q", "-m", "on no branch"]);
    let clean = auracode_worktree(&repo, &root, "clean0000002", "ghost/clean");

    let git_tool = GitTool::from_path();
    let plan = plan(&targets, &git_tool);
    let find = |path: &Path| {
        plan.worktrees
            .iter()
            .find(|worktree| worktree.path == path)
            .unwrap()
            .clone()
    };
    let dirty_report = find(&dirty);
    assert_eq!(dirty_report.changed_files, 2);
    assert_eq!(dirty_report.unique_commits, 0);
    assert_eq!(dirty_report.branch.as_deref(), Some("ghost/dirty"));
    assert_eq!(
        dirty_report
            .repository
            .as_deref()
            .map(std::fs::canonicalize)
            .map(Result::unwrap),
        Some(std::fs::canonicalize(&repo).unwrap())
    );
    assert_eq!(find(&ahead).unique_commits, 1);
    assert_eq!(find(&ahead).summary(), "1 commit only on ghost/ahead");
    assert_eq!(find(&detached).branch, None);
    assert_eq!(find(&detached).summary(), "1 commit on no branch");
    assert!(!find(&clean).unsaved());
    assert_eq!(plan.unsaved().count(), 3);

    // The default keeps every unsaved worktree, in place and registered, and unlocked.
    let report = execute(&plan, &WorktreeChoice::KeepUnsaved, &git_tool, &FAST);
    assert!(report.complete(), "{:?}", report.failed);
    assert_eq!(report.kept.len(), 3);
    assert_eq!(
        std::fs::read_to_string(dirty.join("notes.txt")).unwrap(),
        "not committed"
    );
    assert!(ahead.join("feature.txt").exists() && detached.join("lost.txt").exists());
    assert!(!clean.exists());
    assert!(!root.join("device.json").exists() && !root.join("EBWebView").exists());
    assert!(!root.join("profiles/local/aura.db").exists());
    let listed = fixture_git(&repo, &["worktree", "list", "--porcelain"]);
    assert_eq!(listed.matches("worktree ").count(), 4, "{listed}");
    assert!(!listed.contains("locked"), "{listed}");

    // Choosing to delete one of them deletes that one only; its branch and commits stay.
    let again = super::plan(&targets, &git_tool);
    let chosen = WorktreeChoice::Remove(vec![ahead.clone()]);
    let report = execute(&again, &chosen, &git_tool, &FAST);
    assert!(report.complete(), "{:?}", report.failed);
    assert!(!ahead.exists());
    assert!(dirty.exists() && detached.exists());
    assert_eq!(
        fixture_git(&repo, &["log", "-1", "--format=%s", "ghost/ahead"]).trim(),
        "feature"
    );
    let listed = fixture_git(&repo, &["worktree", "list", "--porcelain"]);
    assert_eq!(listed.matches("worktree ").count(), 3, "{listed}");
}

#[test]
fn a_data_folder_from_the_environment_loses_only_what_auracode_made_in_it() {
    let m = machine();
    let folder = m.home.join("chosen");
    data_folder(&folder);
    write(&folder.join("device.json.corrupt-1792840000000"), "{");
    write(&folder.join(".state.json.tmp-1a2b"), "{");
    write(&folder.join("my-notes.txt"), "the person's own");
    write(&folder.join("project/README.md"), "the person's own");
    let targets = Targets::data_folder(folder.clone());
    let git = GitTool::from_path();
    let plan = plan(&targets, &git);
    assert!(plan.items.iter().all(|item| item.kind == ItemKind::Entry));
    let report = execute(&plan, &WorktreeChoice::KeepUnsaved, &git, &FAST);
    assert!(report.complete(), "{:?}", report.failed);
    for gone in [
        "device.json",
        "state.json",
        "profiles",
        "adapters",
        "EBWebView",
        "remote.json",
        "door.json",
        "whats-new.json",
        "counted.json",
        "update-restart.json",
        "agents",
        "devices",
        "game",
        "links",
        "logs",
        "models",
        "runtime",
    ] {
        assert!(!folder.join(gone).exists(), "{gone}");
    }
    assert!(!folder.join("device.json.corrupt-1792840000000").exists());
    assert!(!folder.join(".state.json.tmp-1a2b").exists());
    assert!(folder.join("my-notes.txt").exists() && folder.join("project/README.md").exists());

    // An emptied data folder of its own goes as well.
    let lone = m.home.join("lone");
    data_folder(&lone);
    let plan = super::plan(&Targets::data_folder(lone.clone()), &git);
    let report = execute(&plan, &WorktreeChoice::KeepUnsaved, &git, &FAST);
    assert!(report.complete());
    assert!(!lone.exists());
}

/// Anybody may have folders named "models" or "logs". In a folder that Ghost shares with other
/// things, theirs lose only what is Ghost's.
#[test]
fn a_folder_with_a_name_anybody_may_use_keeps_what_is_not_ghosts() {
    let m = machine();
    let folder = m.home.join("chosen");
    data_folder(&folder);
    // What a write of Ghost's left behind when the computer went off.
    write(&folder.join("agents/.agents.json.tmp-1a2b"), "{");
    write(&folder.join("agents/variables.json.corrupt-1"), "{");
    let theirs = [
        "agents/reviewer.md",
        "agents/agents.json.bak",
        "devices/printer.txt",
        "game/level-1.map",
        "links/bookmarks.html",
        "logs/ghostwriter.log",
        "logs/ghost.old.log",
        "models/my-model.gguf",
        "runtime/python/python.exe",
    ];
    for file in theirs {
        write(&folder.join(file), "the person's own");
    }
    let git = GitTool::from_path();
    let plan = plan(&Targets::data_folder(folder.clone()), &git);
    let report = execute(&plan, &WorktreeChoice::KeepUnsaved, &git, &FAST);
    assert!(report.complete(), "{:?}", report.failed);
    for file in theirs {
        assert!(folder.join(file).exists(), "{file}");
    }
    for gone in [
        "agents/.agents.json.tmp-1a2b",
        "agents/agents.json",
        "agents/agents.lock",
        "agents/empty",
        "agents/installed",
        "agents/leftover",
        "agents/marks",
        "agents/registry.json",
        "agents/variables.json",
        "agents/variables.json.corrupt-1",
        "devices/android",
        "devices/ios",
        "game/chats.json",
        "game/godot",
        "links/a1.link",
        "logs/ghost.log",
        "logs/ghost.1.log",
        "models/dictation",
        "runtime/node",
        "runtime/npm",
    ] {
        assert!(!folder.join(gone).exists(), "{gone}");
    }
}

/// The installed app's folder, the one a copy had under an earlier name, and a chosen one.
#[test]
fn the_profiles_a_cleanup_removes_name_what_they_keep_in_secure_storage() {
    let m = machine();
    let chosen = m.home.join("chosen");
    data_folder(&chosen);
    let targets = Targets::machine(Os::Windows, &m.dirs, Some(chosen.clone()));
    let [used, earlier] = [&targets.data_roots[0], &targets.data_roots[2]];
    write(
        &used.join("profiles/local/agent-accounts.json"),
        r#"{"version":1,"agents":{"claude":{"active":"b","accounts":[{"id":"a","name":"Work","added_at":1},{"id":"b","name":"Home","added_at":2}]}}}"#,
    );
    write(
        &used.join("profiles/local/project-env.json"),
        r#"{"version":1,"key":"d"}"#,
    );
    // The key for Linear is in secure storage under a name of its own.
    write(
        &earlier.join("profiles/second/linear.json"),
        r#"{"version":1,"key":"0123456789abcdef","workspace":"Acme","person":"Ana","address":"acme"}"#,
    );
    write(&used.join("profiles/broken/agent-accounts.json"), "{");
    let spare = |id: &str| {
        format!(
            r#"{{"version":1,"agents":{{"claude":{{"accounts":[{{"id":"{id}","name":"Spare","added_at":3}}]}}}}}}"#
        )
    };
    write(
        &earlier.join("profiles/second/agent-accounts.json"),
        &spare("c"),
    );
    write(
        &chosen.join("profiles/local/agent-accounts.json"),
        &spare("e"),
    );
    assert_eq!(
        secret_ids(&targets.data_roots),
        [
            "a",
            "b",
            "c",
            "e",
            "linear-0123456789abcdef",
            "project-env-key:d"
        ]
    );
    assert_eq!(secret_ids(&Targets::data_folder(chosen).data_roots), ["e"]);
}

/// The variables of added agents are sealed for the whole computer, not for a profile.
#[test]
fn the_key_of_the_added_agents_variables_is_named_for_every_data_folder() {
    let m = machine();
    let chosen = m.home.join("chosen");
    let targets = Targets::machine(Os::Windows, &m.dirs, Some(chosen.clone()));
    assert!(agents_key_ids(&targets.data_roots).is_empty());
    write(
        &targets.data_roots[0].join("agents/variables.json"),
        r#"{"version":1,"key":"here"}"#,
    );
    write(
        &chosen.join("agents/variables.json"),
        r#"{"version":1,"key":"there"}"#,
    );
    assert_eq!(
        agents_key_ids(&targets.data_roots),
        ["project-env-key:here", "project-env-key:there"]
    );
}

#[tokio::test]
async fn custom_root_cleanup_removes_clone_journals_and_preserves_destination_repositories() {
    let m = machine();
    let folder = m.home.join("chosen");
    data_folder(&folder);
    write(&folder.join("my-notes.txt"), "unrelated custom-root file");
    let source = repository(&m.home.join("source"));
    let bin = m.home.join("synthetic-bin");
    let synthetic = bin.join(if cfg!(windows) { "git.exe" } else { "git" });
    write(&synthetic, "synthetic executable, never run");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&synthetic, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let env = std::sync::Arc::new(ghost_process::ResolvedEnv {
        vars: [("PATH".into(), bin.into_os_string())].into(),
        source: ghost_process::EnvSource::Fallback {
            reason: "fixture".into(),
        },
        warnings: Vec::new(),
        resolved_at_ms: 0,
    });
    let clones = crate::cloning::Clones::new(Some(folder.clone()));
    let mut destinations = Vec::new();
    for (parent, name) in [
        (&folder, "cloned-in-root"),
        (&m.home, "cloned-outside-root"),
    ] {
        let review = clones
            .check(
                "fixture",
                ghost_protocol::setup_actions::CloneInput {
                    remote: "https://github.com/fixture/repository".into(),
                    parent: Some(parent.to_string_lossy().into_owned()),
                    name: Some(name.into()),
                },
                env.clone(),
            )
            .await
            .unwrap()
            .review
            .unwrap();
        // This creates the real app-owned lifecycle record without executing the synthetic Git.
        let (prepared, job) = clones.take("fixture", &review.id).unwrap();
        drop(prepared);
        drop(job);
        let destination = parent.join(name);
        fixture_git(
            &m.home,
            &[
                "clone",
                "-q",
                source.to_str().unwrap(),
                destination.to_str().unwrap(),
            ],
        );
        write(&destination.join("untracked-note.txt"), "keep user work");
        let head = fixture_git(&destination, &["rev-parse", "HEAD"]);
        destinations.push((destination, head));
    }
    drop(clones);
    assert_eq!(std::fs::read_dir(folder.join("clones")).unwrap().count(), 2);
    let targets = Targets::data_folder(folder.clone());
    let git = GitTool::from_path();
    let reviewed = plan(&targets, &git);
    let report = execute(&reviewed, &WorktreeChoice::KeepUnsaved, &git, &FAST);
    assert!(report.complete(), "{report:?}");
    assert!(
        !folder.join("clones").exists(),
        "app-owned clone recovery journals must be removed"
    );
    assert_eq!(
        std::fs::read_to_string(folder.join("my-notes.txt")).unwrap(),
        "unrelated custom-root file"
    );
    for (destination, head) in &destinations {
        assert_eq!(fixture_git(destination, &["rev-parse", "HEAD"]), *head);
        assert_eq!(
            std::fs::read_to_string(destination.join("README.md")).unwrap(),
            "project\n"
        );
        assert_eq!(
            std::fs::read_to_string(destination.join("untracked-note.txt")).unwrap(),
            "keep user work"
        );
        assert!(destination.join(".git").is_dir());
    }
    let again = plan(&targets, &git);
    assert!(again.is_empty());
    let second = execute(&again, &WorktreeChoice::KeepUnsaved, &git, &FAST);
    assert!(second.complete() && second.removed.is_empty());
    for (destination, head) in &destinations {
        assert_eq!(fixture_git(destination, &["rev-parse", "HEAD"]), *head);
        assert!(destination.join("untracked-note.txt").exists());
    }
}

#[test]
fn the_macos_layout_covers_webkit_caches_and_preferences() {
    let m = machine();
    let targets = Targets::machine(Os::Macos, &m.dirs, None);
    let library = m.home.join("Library");
    let id = crate::paths::APP_IDENTIFIER;
    for dir in [
        library.join("WebKit").join(id),
        library.join("HTTPStorages").join(id),
        library
            .join("Saved Application State")
            .join(format!("{id}.savedState")),
        m.dirs.cache.clone().unwrap().join(id),
    ] {
        assert!(targets.owned_dirs.contains(&dir), "{dir:?}");
    }
    assert!(
        targets
            .owned_files
            .contains(&library.join("Preferences").join(format!("{id}.plist")))
    );
    // A data folder from the environment is cleaned too, by its entries.
    let env = m.home.join("custom");
    let with_env = Targets::machine(Os::Macos, &m.dirs, Some(env.clone()));
    assert_eq!(with_env.shared_roots, std::slice::from_ref(&env));
    assert!(with_env.data_roots.contains(&env));
    // The default folder given as the environment's is not counted twice.
    let default = targets.data_roots[0].clone();
    let same = Targets::machine(Os::Macos, &m.dirs, Some(default));
    assert!(same.shared_roots.is_empty());
}

/// What the desktop writes on Linux when the start at sign-in is switched on, as the app's name
/// was at the time.
fn autostart_entry(name: &str, program: &str) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName={name}\nComment=Opens {name} in the background when you sign in\nExec=\"{program}\" --background\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
    )
}

/// Switched on and never thought of again, a start at sign-in would open an app that is gone, or
/// one that was meant to be as if it had never been installed.
#[test]
fn what_opens_ghost_at_sign_in_goes_with_its_data() {
    let agent = "<plist><dict/></plist>";
    let hidden = |text: String| format!("{text}Hidden=true\n");
    for (os, folder, ours, theirs) in [
        (
            Os::Macos,
            "home/Library/LaunchAgents",
            vec![
                ("dev.onghost.open-at-sign-in.plist", agent.to_owned()),
                ("codes.o7.open-at-sign-in.plist", agent.to_owned()),
            ],
            vec![
                (
                    "dev.onghost.development.open-at-sign-in.plist",
                    agent.to_owned(),
                ),
                ("com.example.helper.plist", agent.to_owned()),
            ],
        ),
        (
            Os::Other,
            "roaming/autostart",
            vec![
                ("ghost.desktop", autostart_entry("Ghost", "/usr/bin/ghost")),
                // Switched off in the desktop's own settings, from when the app was o7.
                (
                    "o7.desktop",
                    hidden(autostart_entry("o7", "/home/a b/100%% o7.AppImage")),
                ),
            ],
            vec![
                (
                    "ghost-development.desktop",
                    autostart_entry("Ghost (development)", "/home/me/ghost"),
                ),
                (
                    "keyring.desktop",
                    "[Desktop Entry]\nExec=\"/usr/bin/keyring\" --background\n".to_owned(),
                ),
            ],
        ),
    ] {
        let m = machine();
        let folder = m._temp.path().join(folder);
        for (name, text) in ours.iter().chain(&theirs) {
            write(&folder.join(name), text);
        }
        let targets = Targets::machine(os, &m.dirs, None);
        let git = GitTool::missing();
        let plan = plan(&targets, &git);
        assert_eq!(plan.items.len(), ours.len(), "{:?}", plan.items);
        assert!(plan.items.iter().all(|item| item.kind == ItemKind::Start));
        let report = execute(&plan, &WorktreeChoice::KeepUnsaved, &git, &FAST);
        assert!(report.complete(), "{:?}", report.failed);
        for (name, _) in &ours {
            assert!(!folder.join(name).exists(), "{name}");
        }
        for (name, text) in &theirs {
            let kept = std::fs::read_to_string(folder.join(name)).unwrap();
            assert_eq!(kept, *text, "{name}");
        }
        assert!(super::plan(&targets, &git).is_empty());
    }
}

/// Another program may be called ghost as well.
#[test]
fn another_programs_entry_under_ghosts_name_stays() {
    let m = machine();
    let file = m._temp.path().join("roaming/autostart/ghost.desktop");
    for theirs in [
        "[Desktop Entry]\nName=Ghost\nExec=/opt/blog/ghost --background\n",
        "[Desktop Entry]\nName=Ghost\nExec=\"/opt/blog/ghost\"\nComment=--background\n",
        "",
    ] {
        write(&file, theirs);
        let targets = Targets::machine(Os::Other, &m.dirs, None);
        assert!(targets.login_starts.contains(&file));
        let plan = plan(&targets, &GitTool::missing());
        assert!(plan.is_empty(), "{theirs:?}: {:?}", plan.items);
    }
}

/// A copy with a data folder of its own cannot be opened at sign-in, and deleting its data leaves
/// the installed app's start as it is.
#[test]
fn a_data_folder_of_its_own_leaves_the_start_at_sign_in() {
    let targets = Targets::data_folder(PathBuf::from("/chosen"));
    assert!(targets.login_starts.is_empty() && targets.owned_files.is_empty());
}

/// A file of this repository, by its path from the root.
fn repository_file(path: &str) -> String {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    std::fs::read_to_string(root.join(path)).unwrap_or_else(|error| panic!("{path}: {error}"))
}

/// Every place on a computer that `Targets` takes, as a person would write it.
fn places(os: Os) -> Vec<String> {
    let folders = |local: &str, config: &str, cache: &str| PlatformDirs {
        home: Some("~".into()),
        local_data: Some(local.into()),
        config: Some(config.into()),
        cache: Some(cache.into()),
        temp: None,
    };
    let dirs = match os {
        Os::Windows => folders("%LOCALAPPDATA%", "%APPDATA%", "%LOCALAPPDATA%"),
        Os::Macos => folders(
            "~/Library/Application Support",
            "~/Library/Application Support",
            "~/Library/Caches",
        ),
        Os::Other => folders("~/.local/share", "~/.config", "~/.cache"),
    };
    let targets = Targets::machine(os, &dirs, None);
    let mut places: Vec<String> = targets
        .owned_dirs
        .iter()
        .chain(&targets.owned_files)
        .chain(&targets.login_starts)
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .collect();
    places.sort();
    places
}

/// `brew uninstall --zap` promises the same as Ghost's own deletion, by a list of its own.
#[test]
fn homebrews_cask_takes_the_same_places() {
    let cask = repository_file("Casks/ghost-ade.rb");
    for (os, block) in [(Os::Macos, "on_macos"), (Os::Other, "on_linux")] {
        let block = cask.split_once(&format!("  {block} do\n")).expect(block).1;
        let block = block.split_once("\n  end\n").expect("its end").0;
        let mut zapped: Vec<String> = block
            .split_once("zap trash: [\n")
            .expect("a zap")
            .1
            .lines()
            .filter_map(|line| line.trim().strip_prefix('"')?.strip_suffix("\","))
            .map(str::to_owned)
            .collect();
        zapped.sort();
        // A socket the app left in /tmp is gone after a restart.
        let places: Vec<String> = places(os)
            .into_iter()
            .filter(|place| !place.starts_with("/tmp/"))
            .collect();
        assert_eq!(zapped, places, "{os:?}");
    }
}

/// The page people read when the app is already gone. It says once that the earlier names' places
/// go too, so only this name's have to be written out.
#[test]
fn the_page_about_uninstalling_names_every_place() {
    let page = repository_file("docs/uninstall.md").replace('\\', "/");
    for os in [Os::Windows, Os::Macos, Os::Other] {
        let now: Vec<String> = places(os)
            .into_iter()
            .filter(|place| {
                let name = place.rsplit('/').next().unwrap_or_default();
                name.starts_with("dev.onghost.")
                    || name.starts_with("dev_onghost_")
                    || name.starts_with("ghost")
            })
            .collect();
        assert!(!now.is_empty());
        for place in now {
            assert!(
                page.contains(&format!("`{place}`")),
                "docs/uninstall.md does not name {place}"
            );
        }
    }
}

/// Makes `link` a link to the folder `to`.
fn link_folder(link: &Path, to: &Path) {
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    #[cfg(windows)]
    {
        // A junction needs no privilege, unlike a symbolic link.
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(to)
            .output()
            .unwrap();
        assert!(status.status.success(), "{status:?}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, link).unwrap();
}

/// Somebody keeps the large models on another disk. Nothing is deleted through such a link.
#[test]
fn nothing_goes_through_a_link_with_a_name_anybody_may_use() {
    let m = machine();
    let elsewhere = m.home.join("elsewhere");
    write(&elsewhere.join("ours/dictation/large.bin"), "x");
    write(&elsewhere.join("mixed/dictation/large.bin"), "x");
    write(&elsewhere.join("mixed/my-model.gguf"), "x");
    let git = GitTool::from_path();
    for (behind, link_goes) in [("ours", true), ("mixed", false)] {
        let folder = m.home.join(behind);
        write(&folder.join("device.json"), "{}");
        let link = folder.join("models");
        let to = elsewhere.join(behind);
        link_folder(&link, &to);
        let plan = plan(&Targets::data_folder(folder.clone()), &git);
        let report = execute(&plan, &WorktreeChoice::KeepUnsaved, &git, &FAST);
        assert!(report.complete(), "{:?}", report.failed);
        assert!(!folder.join("device.json").exists());
        assert_eq!(std::fs::symlink_metadata(&link).is_err(), link_goes);
        assert!(to.join("dictation/large.bin").exists());
    }
}

#[test]
fn links_inside_the_data_folder_are_removed_as_links() {
    let m = machine();
    let targets = Targets::machine(Os::Windows, &m.dirs, None);
    let root = targets.data_roots[0].clone();
    data_folder(&root);
    let outside = m.home.join("projects").join("keep-me");
    write(&outside.join("file.txt"), "the person's own");
    // Native separators: cmd reads a forward slash as a switch.
    let link = root
        .join("profiles")
        .join("local")
        .join("attachments")
        .join("linked");
    link_folder(&link, &outside);
    let git = GitTool::from_path();
    let report = execute(
        &plan(&targets, &git),
        &WorktreeChoice::KeepUnsaved,
        &git,
        &FAST,
    );
    assert!(report.complete(), "{:?}", report.failed);
    assert!(!root.exists());
    assert_eq!(
        std::fs::read_to_string(outside.join("file.txt")).unwrap(),
        "the person's own"
    );
}

#[cfg(windows)]
fn hold(path: &Path) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    // No sharing at all: deleting the file fails while this handle is open.
    std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(path)
        .unwrap()
}

#[cfg(windows)]
#[test]
fn a_locked_file_is_retried_and_then_reported() {
    let m = machine();
    let targets = Targets::machine(Os::Windows, &m.dirs, None);
    let root = targets.data_roots[0].clone();
    data_folder(&root);
    let locked = root.join("EBWebView/Default/Cookies");
    let handle = hold(&locked);
    let git = GitTool::missing();
    let report = execute(
        &plan(&targets, &git),
        &WorktreeChoice::KeepUnsaved,
        &git,
        &FAST,
    );
    assert!(!report.complete());
    assert_eq!(report.failed.len(), 1, "{:?}", report.failed);
    assert_eq!(report.failed[0].path, locked);
    assert_eq!(report.failed[0].attempts, FAST.attempts);
    // Everything else went; the folders holding the locked file stay for the report.
    assert!(locked.exists() && !root.join("device.json").exists());
    assert!(!root.join("profiles").exists());
    assert!(!report.removed.contains(&root));
    drop(handle);
    // Once the file is free, running again finishes the job.
    let report = execute(
        &plan(&targets, &git),
        &WorktreeChoice::KeepUnsaved,
        &git,
        &FAST,
    );
    assert!(report.complete(), "{:?}", report.failed);
    assert!(!root.exists());
}

#[cfg(windows)]
#[test]
fn a_file_freed_while_retrying_is_removed() {
    let m = machine();
    let targets = Targets::machine(Os::Windows, &m.dirs, None);
    let root = targets.data_roots[0].clone();
    data_folder(&root);
    let handle = hold(&root.join("EBWebView/Default/Cookies"));
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        drop(handle);
    });
    let patient = Retry {
        attempts: 6,
        step: Duration::from_millis(60),
    };
    let git = GitTool::missing();
    let report = execute(
        &plan(&targets, &git),
        &WorktreeChoice::KeepUnsaved,
        &git,
        &patient,
    );
    release.join().unwrap();
    assert!(report.complete(), "{:?}", report.failed);
    assert!(!root.exists());
}

#[cfg(unix)]
#[test]
fn a_locked_file_is_retried_and_then_reported() {
    use std::os::unix::fs::PermissionsExt;
    // A folder outside the removal that denies changes stands in for a held file on Unix.
    let m = machine();
    let folder = m.home.join("chosen");
    data_folder(&folder);
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o500)).unwrap();
    let git = GitTool::missing();
    let report = execute(
        &plan(&Targets::data_folder(folder.clone()), &git),
        &WorktreeChoice::KeepUnsaved,
        &git,
        &FAST,
    );
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(!report.complete());
    assert!(
        report
            .failed
            .iter()
            .all(|failure| failure.attempts == FAST.attempts)
    );
}

#[test]
fn without_git_every_worktree_counts_as_unsaved() {
    let m = machine();
    let targets = Targets::machine(Os::Windows, &m.dirs, None);
    let root = targets.data_roots[0].clone();
    data_folder(&root);
    let repo = repository(&m.home.join("code"));
    let worktree = auracode_worktree(&repo, &root, "nogit0000001", "ghost/nogit");
    let plan = plan(&targets, &GitTool::missing());
    assert_eq!(plan.unsaved().count(), 1);
    assert!(plan.worktrees[0].summary().contains("Git is not installed"));
    let report = execute(
        &plan,
        &WorktreeChoice::KeepUnsaved,
        &GitTool::missing(),
        &FAST,
    );
    assert!(report.complete());
    assert!(worktree.join("README.md").exists());
}

#[test]
fn a_running_profile_is_detected_without_creating_locks() {
    let m = machine();
    let root = m.home.join("data");
    data_folder(&root);
    write(&root.join("profiles/other/profile.json"), "{}");
    assert!(in_use(std::slice::from_ref(&root)).is_empty());
    assert!(!root.join("profiles/other/owner.lock").exists());
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(root.join("profiles/local/owner.lock"))
        .unwrap();
    lock.try_lock().unwrap();
    // A second handle stands in for another process: the lock conflicts across handles on
    // Windows and Unix alike.
    let busy = in_use(std::slice::from_ref(&root));
    assert_eq!(busy, [root.join("profiles").join("local")]);
    drop(lock);
    // On Unix a program another test is just starting holds a copy of every open file, this lock
    // too, until it has begun: a moment, but one a loaded machine can be caught in.
    let limit = std::time::Instant::now() + Duration::from_secs(20);
    while !in_use(std::slice::from_ref(&root)).is_empty() {
        assert!(std::time::Instant::now() < limit, "the lock is still held");
        std::thread::sleep(Duration::from_millis(10));
    }
}
