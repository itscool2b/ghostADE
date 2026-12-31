use std::process::{Command, Stdio};

use super::super::list::Source;
use super::*;

fn chat(agent: &'static str, session: &str, cwd: &Path, last_at: i64) -> Found {
    Found {
        agent,
        session: session.into(),
        cwd: cwd.to_string_lossy().into_owned(),
        title: None,
        first: "first words".into(),
        first_at: last_at - 10,
        last_at,
        source: Source::Command,
    }
}

/// The ground as the job lays it: every folder asked whether it is there.
fn ground(found: &[Found], projects: &[(&Path, &str)]) -> Ground {
    Ground {
        states: named(found)
            .into_iter()
            .map(|folder| {
                let state = crate::session::folder_state(&folder, false);
                (folder, state)
            })
            .collect(),
        projects: projects
            .iter()
            .map(|(path, name)| (path.to_string_lossy().into_owned(), (*name).to_owned()))
            .collect(),
        ..Ground::default()
    }
}

/// The folders of `found`, each as its name, what it is, and its chats' sessions.
fn rows(folders: &[Folder]) -> Vec<(&str, ChatImportPlace, Vec<&str>)> {
    folders
        .iter()
        .map(|folder| {
            let sessions = folder.chats.iter();
            (
                folder.row.name.as_str(),
                folder.row.place,
                sessions.map(|chat| chat.found.session.as_str()).collect(),
            )
        })
        .collect()
}

fn scratch() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().expect("tempdir");
    // The system's own spelling, as an agent writes it down.
    let root = std::fs::canonicalize(dir.path()).expect("canonical");
    let root = tidy(root.to_str().expect("text")).expect("a folder");
    (dir, root)
}

fn make(path: &Path) -> PathBuf {
    std::fs::create_dir_all(path).expect("folder");
    path.to_owned()
}

fn write(path: &Path, text: &str) {
    make(path.parent().expect("a folder"));
    std::fs::write(path, text).expect("file");
}

#[test]
fn a_folder_has_one_spelling() {
    let tidied = |text: &str| tidy(text).map(|path| path.to_string_lossy().into_owned());
    assert_eq!(tidied(""), None);
    assert_eq!(tidied("  "), None);
    #[cfg(windows)]
    for (written, kept) in [
        ("c:/work/app/", r"C:\work\app"),
        (r"C:\work\app", r"C:\work\app"),
        (r"\\?\C:\work\app", r"C:\work\app"),
        (r"d:\", r"D:\"),
        ("D:", r"D:\"),
        (r"\\server\share\app\", r"\\server\share\app"),
        ("/home/me/app", r"\home\me\app"),
    ] {
        assert_eq!(tidied(written).as_deref(), Some(kept), "{written}");
    }
    #[cfg(not(windows))]
    for (written, kept) in [("/work/app/", "/work/app"), ("/", "/"), ("//", "/")] {
        assert_eq!(tidied(written).as_deref(), Some(kept), "{written}");
    }
}

#[test]
fn chats_stand_in_their_folders_the_newest_first_and_the_gone_last() {
    let (_dir, root) = scratch();
    let (app, site, scrap) = (
        make(&root.join("app")),
        make(&root.join("site")),
        make(&root.join("tmp").join("scrap")),
    );
    let gone = root.join("gone");
    let found = vec![
        chat("codex", "old", &app, 100),
        chat("claude", "gone", &gone, 900),
        chat("claude", "scrap", &scrap, 800),
        chat("claude", "new", &site, 700),
        chat("claude", "newer", &app, 400),
        chat("codex", "middle", &app, 300),
    ];
    let mut ground = ground(&found, &[(&app, "My app")]);
    ground.temporary = vec![root.join("tmp")];
    let (folders, own) = sort(found, &ground);
    use ChatImportPlace::{Gone, Here, Temporary};
    assert_eq!(
        rows(&folders),
        [
            ("site", Here, vec!["new"]),
            ("app", Here, vec!["newer", "middle", "old"]),
            ("scrap", Temporary, vec!["scrap"]),
            ("gone", Gone, vec!["gone"]),
        ]
    );
    assert_eq!(own, 0);
    let app = &folders[1].row;
    assert_eq!(
        (app.chats, app.first_at, app.last_at, app.project.as_deref()),
        (3, 90, 400, Some("My app"))
    );
    assert_eq!(app.agents, ["codex", "claude"], "the busiest first");
    assert_eq!(folders[0].row.project, None);
    // The chat stands where it ran, gone or not: a folder can be shown its new place.
    assert_eq!(folders[3].chats[0].place, alone(&gone));
}

#[test]
fn a_folder_that_did_not_answer_counts_as_there() {
    let found = vec![chat("claude", "far", Path::new("/asleep/app"), 1)];
    let (folders, _) = sort(found, &Ground::default());
    assert_eq!(folders[0].row.place, ChatImportPlace::Here);
}

/// Windows does not tell the case of a path apart, and some agents write a small drive letter.
#[test]
fn two_spellings_of_a_folder_are_one_row_where_they_are_one_folder() {
    let (_dir, root) = scratch();
    let app = make(&root.join("App"));
    let shouted = PathBuf::from(app.to_string_lossy().to_uppercase());
    let found = vec![
        chat("claude", "a", &app, 2),
        chat("claude", "b", &shouted, 1),
    ];
    let ground = ground(&found, &[]);
    let (folders, _) = sort(found, &ground);
    assert_eq!(folders.len(), if cfg!(windows) { 1 } else { 2 });
}

#[test]
fn what_ran_in_ghosts_own_worktrees_is_left_out() {
    let (_dir, root) = scratch();
    let app = make(&root.join("app"));
    let mine = root.join("elsewhere").join("worktrees");
    let of = |folder: &str| {
        make(
            &root
                .join(folder)
                .join("profiles")
                .join("local")
                .join("worktrees")
                .join("1a2b"),
        )
    };
    let found = vec![
        chat("claude", "mine", &make(&mine.join("3c4d")), 9),
        chat("claude", "now", &of("dev.onghost.desktop"), 8),
        chat("codex", "developing", &of("dev.onghost.desktop.dev"), 7),
        chat("codex", "before", &of("codes.o7.desktop").join("src"), 6),
        chat("codex", "first", &of("si.auracode.desktop"), 5),
        chat("codex", "a folder like it", &of("si.other.desktop"), 4),
        chat("codex", "a person's", &app, 3),
    ];
    let mut ground = ground(&found, &[]);
    ground.worktrees = Some(mine);
    let (folders, own) = sort(found, &ground);
    assert_eq!(own, 5);
    assert_eq!(
        rows(&folders)
            .into_iter()
            .map(|(name, _, _)| name)
            .collect::<Vec<_>>(),
        ["1a2b", "app"]
    );
}

/// A repository with worktrees as Git leaves them, made by hand: `<root>/<name>` with its records.
fn repository(root: &Path, name: &str, worktrees: &[(&str, &Path)]) -> PathBuf {
    let repository = make(&root.join(name));
    let git = make(&repository.join(".git"));
    for (record, folder) in worktrees {
        let record = git.join("worktrees").join(record);
        // Git writes its notes with slashes everywhere.
        let spelled = |path: &Path| path.to_string_lossy().replace('\\', "/");
        write(
            &record.join("gitdir"),
            &format!("{}/.git\n", spelled(folder)),
        );
        if folder.exists() {
            write(
                &folder.join(".git"),
                &format!("gitdir: {}\n", spelled(&record)),
            );
        }
    }
    repository
}

#[test]
fn a_worktree_belongs_to_its_repository_whether_it_is_there_or_not() {
    let (_dir, root) = scratch();
    let trees = root.join("trees");
    let (here, gone) = (make(&trees.join("feature")), trees.join("removed"));
    let inside = make(&here.join("packages").join("ui"));
    let repo = repository(&root, "app", &[("feature", &here), ("removed", &gone)]);
    let of_claude = repo.join(".claude").join("worktrees").join("brave-fox");
    let plain = repo.join(".worktrees").join("fix");
    let found = vec![
        chat("claude", "repository", &repo, 90),
        chat("claude", "there", &here, 80),
        chat("codex", "in a folder of it", &inside, 70),
        chat("codex", "gone", &gone, 60),
        chat("codex", "gone, in a folder of it", &gone.join("src"), 50),
        chat("claude", "by its place", &of_claude, 40),
        chat("claude", "by the other", &plain.join("src"), 30),
    ];
    let ground = ground(&found, &[]);
    let (folders, _) = sort(found, &ground);
    assert_eq!(folders.len(), 1);
    assert_eq!(folders[0].row.path, repo.to_string_lossy());
    let told: Vec<(&str, &Path, Option<&str>)> = folders[0]
        .chats
        .iter()
        .map(|chat| {
            assert_eq!(chat.place.project, repo);
            (
                chat.found.session.as_str(),
                chat.place.folder.as_path(),
                chat.worktree.as_deref(),
            )
        })
        .collect();
    // An agent finds its session again from the folder it ran in, so a chat stays in it while it is
    // there. One whose folder is gone goes on in the repository.
    assert_eq!(
        told,
        [
            ("repository", repo.as_path(), None),
            ("there", here.as_path(), Some("feature")),
            ("in a folder of it", inside.as_path(), Some("feature")),
            ("gone", repo.as_path(), Some("removed")),
            ("gone, in a folder of it", repo.as_path(), Some("removed")),
            ("by its place", repo.as_path(), Some("brave-fox")),
            ("by the other", repo.as_path(), Some("fix")),
        ]
    );
}

/// The repository can be known to Ghost alone: nobody has to have worked in it.
#[test]
fn a_gone_worktree_is_found_through_the_projects() {
    let (_dir, root) = scratch();
    let gone = root.join("trees").join("removed");
    let repo = repository(&root, "app", &[("removed", &gone)]);
    let found = vec![chat("codex", "gone", &gone, 1)];
    let known = ground(&found, &[(&repo, "The app")]);
    let (folders, _) = sort(found.clone(), &known);
    assert_eq!(folders[0].row.project.as_deref(), Some("The app"));
    assert_eq!(folders[0].row.place, ChatImportPlace::Here);
    let unknown = ground(&found, &[]);
    let (folders, _) = sort(found, &unknown);
    assert_eq!(
        rows(&folders),
        [("removed", ChatImportPlace::Gone, vec!["gone"])]
    );
}

#[test]
fn a_worktree_that_is_a_project_itself_stays_one() {
    let (_dir, root) = scratch();
    let tree = make(&root.join("trees").join("feature"));
    let repo = repository(&root, "app", &[("feature", &tree)]);
    let found = vec![chat("claude", "there", &tree, 1)];
    let ground = ground(&found, &[(&repo, "The app"), (&tree, "The feature")]);
    let (folders, _) = sort(found, &ground);
    assert_eq!(folders[0].row.project.as_deref(), Some("The feature"));
    assert_eq!(folders[0].chats[0].place, alone(&tree));
}

#[test]
fn what_only_looks_like_a_worktree_is_a_folder_of_its_own() {
    let (_dir, root) = scratch();
    let repo = repository(&root, "app", &[]);
    // A submodule's note names a record too, under `modules`.
    let submodule = make(&repo.join("vendor").join("library"));
    write(
        &submodule.join(".git"),
        "gitdir: ../../.git/modules/vendor/library",
    );
    // A worktree of a bare repository: there is no folder to go to.
    let bare = make(&root.join("store.git").join("worktrees").join("main"));
    let of_bare = make(&root.join("checkout"));
    write(
        &of_bare.join(".git"),
        &format!("gitdir: {}", bare.to_string_lossy()),
    );
    // A folder in a repository, and one whose repository is gone.
    let inside = make(&repo.join("docs"));
    let orphan = make(&root.join("orphan"));
    write(
        &orphan.join(".git"),
        &format!(
            "gitdir: {}",
            root.join("deleted/.git/worktrees/orphan").to_string_lossy()
        ),
    );
    let folders = [&submodule, &of_bare, &inside, &orphan];
    let found: Vec<Found> = (1..)
        .zip(folders)
        .map(|(at, folder)| chat("claude", &format!("{at}"), folder, 10 - at))
        .collect();
    let ground = ground(&found, &[]);
    let (sorted, _) = sort(found, &ground);
    assert_eq!(
        sorted
            .iter()
            .map(|folder| (folder.row.path.clone(), folder.chats[0].place.clone()))
            .collect::<Vec<_>>(),
        folders.map(|folder| (folder.to_string_lossy().into_owned(), alone(folder)))
    );
}

/// The notes as Git itself writes them, with full paths and with relative ones.
#[test]
fn git_worktrees_are_told_apart_by_what_git_wrote() {
    let (_dir, root) = scratch();
    let repo = make(&root.join("app"));
    let git = |args: &[&str]| {
        Command::new("git")
            .current_dir(&repo)
            .env("GIT_CONFIG_GLOBAL", root.join("none"))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                // Its housekeeping would go on behind the command, with the folder in use.
                "-c",
                "maintenance.auto=false",
            ])
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("git runs")
            .success()
    };
    assert!(git(&["init", "--quiet"]));
    assert!(git(&["commit", "--quiet", "--allow-empty", "-m", "first"]));
    let (here, gone, relative) = (
        root.join("here"),
        root.join("gone"),
        root.join("trees").join("relative"),
    );
    let add = |path: &Path, options: &[&str]| {
        let path = path.to_string_lossy();
        git(&[options, &["worktree", "add", "--quiet", "--detach", &path]].concat())
    };
    assert!(add(&here, &[]) && add(&gone, &[]));
    // Git writes relative notes since 2.48; before, this one is as the others.
    assert!(add(&relative, &["-c", "worktree.useRelativePaths=true"]));
    std::fs::remove_dir_all(&gone).expect("remove");
    let found = vec![
        chat("claude", "here", &here, 3),
        chat("claude", "gone", &gone, 2),
        chat("claude", "relative", &relative, 1),
    ];
    let ground = ground(&found, &[(&repo, "app")]);
    let (folders, _) = sort(found, &ground);
    assert_eq!(folders.len(), 1);
    assert_eq!(
        folders[0]
            .chats
            .iter()
            .map(|chat| (chat.worktree.as_deref(), chat.place.folder.clone()))
            .collect::<Vec<_>>(),
        [
            (Some("here"), here),
            (Some("gone"), repo),
            (Some("relative"), relative)
        ]
    );
}

#[test]
fn the_systems_temporary_folders_are_known_and_nothing_wider() {
    let vars = |pairs: &[(&str, &str)]| ResolvedEnv {
        vars: pairs
            .iter()
            .map(|(name, value)| (EnvKey::from(*name), (*value).into()))
            .collect(),
        source: ghost_process::EnvSource::Fallback {
            reason: "test".into(),
        },
        warnings: Vec::new(),
        resolved_at_ms: 0,
    };
    let own = if cfg!(windows) { r"E:\scrap" } else { "/scrap" };
    let everything = if cfg!(windows) { r"E:\" } else { "/" };
    let known = temporary(&vars(&[("TMP", own), ("TEMP", everything)]));
    assert!(known.contains(&PathBuf::from(own)));
    assert!(!known.contains(&PathBuf::from(everything)));
    assert!(known.contains(&tidy(std::env::temp_dir().to_str().unwrap()).unwrap()));
}
