//! Searching a project's files and chats for who asks from outside: what is found, and what no
//! search tells, however often it is asked.

use super::worktree_guards::enable_worktree_fixture;
use super::*;
use crate::agent_accounts::TokenVault;
use crate::project_env::{MemoryVault, ProjectEnv};
use ghost_protocol::project_env::ProjectEnvInput;
use ghost_protocol::workspace::{ProjectCreate, ProjectInput, ProjectSummary};

/// A secret's value, built at run time so no scanner takes it for a real credential.
fn secret() -> String {
    ["quiet", "harbor", "only", "for", "this", "test"].join("-")
}

fn write(folder: &Path, path: &str, text: &str) {
    let path = folder.join(path);
    std::fs::create_dir_all(path.parent().expect("a folder")).expect("folders");
    std::fs::write(path, text).expect("a file");
}

fn git(folder: &Path, args: &[&str]) {
    let done = std::process::Command::new("git")
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@localhost",
        ])
        .args(["-c", "commit.gpgSign=false"])
        .args(args)
        .current_dir(folder)
        .output()
        .expect("git");
    assert!(done.status.success(), "{args:?}: {done:?}");
}

fn link_folder(from: &Path, to: &Path) {
    #[cfg(windows)]
    {
        // A junction needs no privilege, unlike a symbolic link.
        let done = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(from)
            .arg(to)
            .output()
            .expect("mklink");
        assert!(done.status.success(), "{done:?}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, from).expect("a link");
}

/// Keys for the profile's variables, in a vault of their own: what other keys sealed they do not
/// open.
fn new_keys(rig: &Rig) {
    let vault: Arc<dyn TokenVault> = Arc::new(MemoryVault::default());
    rig.manager
        .set_project_env_keys(Some(Arc::new(ProjectEnv::open(
            &rig.profile.dir,
            Ok(vault),
        ))));
}

/// A project over the rig's folder, which is a repository.
async fn project() -> (Rig, ProjectSummary) {
    let mut rig = rig(Vec::new(), WriterConfig::STANDARD, Knobs::STANDARD);
    enable_worktree_fixture(&mut rig).await;
    new_keys(&rig);
    let project = project_in(&rig, "Harbor", &rig.folder.clone()).await;
    (rig, project)
}

async fn project_in(rig: &Rig, name: &str, folder: &Path) -> ProjectSummary {
    rig.manager
        .project_create(ProjectCreate {
            project: ProjectInput {
                name: name.into(),
                color: None,
                default_agent: None,
                default_model: None,
            },
            folder: folder.to_string_lossy().into_owned(),
        })
        .await
        .expect("project")
}

async fn keep_secret(rig: &Rig, project: &ProjectSummary, name: &str, value: &str) {
    rig.manager
        .set_project_env(
            &project.id,
            vec![ProjectEnvInput {
                name: name.into(),
                value: value.into(),
                secret: true,
            }],
        )
        .await
        .expect("a secret");
}

async fn find(rig: &Rig, project: &ProjectSummary, words: &str) -> ProjectLines {
    rig.manager
        .find_code(&project.id, words, |_| true)
        .await
        .expect("a search")
}

fn found(lines: &ProjectLines) -> Vec<(&str, u32, &str)> {
    let mut found: Vec<_> = lines
        .lines
        .iter()
        .map(|line| (line.path.as_str(), line.line, line.text.as_str()))
        .collect();
    found.sort_unstable();
    found
}

#[tokio::test]
async fn code_is_found_by_every_word_on_a_line_whatever_its_case() {
    let (rig, project) = project().await;
    write(&rig.folder, ".gitignore", "build/\n");
    write(
        &rig.folder,
        "src/tide.rs",
        "fn low() {}\n  let Retry = the_timeout; // Tide\nfn retry() {}\n",
    );
    write(&rig.folder, "build/tide.js", "retry timeout\n");
    write(
        &rig.folder,
        "notes/tide list.md",
        "Timeout, then retry\r\nÄnderung\n",
    );
    let all = find(&rig, &project, "timeout retry").await;
    assert_eq!(
        found(&all),
        [
            ("notes/tide list.md", 1, "Timeout, then retry"),
            ("src/tide.rs", 2, "let Retry = the_timeout; // Tide"),
        ],
        "both words, in either order; what Git ignores is not searched"
    );
    assert!(all.whole && !all.more);
    assert!(all.lines.iter().all(|line| line.folder.is_none()));
    let quoted = find(&rig, &project, "\"then retry\"").await;
    assert_eq!(
        found(&quoted),
        [("notes/tide list.md", 1, "Timeout, then retry")]
    );
    assert_eq!(
        found(&find(&rig, &project, "änderung").await),
        [("notes/tide list.md", 2, "Änderung")]
    );
    // A word is a word, never an option or a pattern.
    for odd in ["--files-with-matches", ".*", "-e"] {
        assert_eq!(found(&find(&rig, &project, odd).await), [], "{odd}");
    }
    for wrong in ["  ", "\"\"", &"word ".repeat(9), &"w".repeat(201)] {
        let refused = rig.manager.find_code(&project.id, wrong, |_| true).await;
        assert!(refused.is_err(), "{wrong}");
    }
    let nowhere = rig
        .manager
        .find_code("no-such-project", "x", |_| true)
        .await;
    assert!(nowhere.is_err());
}

#[tokio::test]
async fn files_of_keys_and_what_git_ignores_are_never_read_out() {
    let (rig, project) = project().await;
    let value = secret();
    keep_secret(&rig, &project, "HARBOR_KEY", &value).await;
    write(&rig.folder, "logs/tracked.log", "harbor\n");
    git(&rig.folder, &["add", "logs/tracked.log"]);
    git(&rig.folder, &["commit", "-m", "a log"]);
    write(&rig.folder, ".gitignore", "*.log\nprivate/\n");
    write(&rig.folder, "logs/new.log", "harbor\n");
    write(&rig.folder, "private/notes.txt", "harbor\n");
    for private in [
        ".env",
        ".envrc",
        "web/.env.local",
        "keys/harbor.pem",
        "ios/Harbor.p8",
        ".aws/credentials",
    ] {
        write(&rig.folder, private, "harbor\n");
    }
    git(
        &rig.folder,
        &["add", "--force", ".envrc", "keys/harbor.pem"],
    );
    git(&rig.folder, &["commit", "-m", "kept by mistake"]);
    write(
        &rig.folder,
        "src/client.ts",
        &format!("const harbor = \"{value}\";\n"),
    );
    let all = find(&rig, &project, "harbor").await;
    assert_eq!(
        found(&all),
        [(
            "src/client.ts",
            1,
            "const harbor = \"[secret HARBOR_KEY]\";"
        )]
    );
}

#[tokio::test]
async fn a_secret_is_hidden_whole_wherever_a_long_line_is_cut() {
    let (rig, project) = project().await;
    let value = secret();
    keep_secret(&rig, &project, "KEY", &value).await;
    // Every place the end of what is shown can fall in it, and the beginning, on a line each.
    let lines: String = (0..400)
        .map(|before| {
            let filler = "x".repeat(before);
            format!("{filler}{value}{filler} anchor {filler}{value}{filler}\n")
        })
        .collect();
    write(&rig.folder, "long.txt", &lines);
    let all = rig
        .manager
        .find_code(&project.id, "anchor", |_| true)
        .await
        .expect("a search");
    assert_eq!(all.lines.len(), 200);
    assert!(all.more);
    write(
        &rig.folder,
        "long.txt",
        &lines.lines().skip(200).collect::<Vec<_>>().join("\n"),
    );
    let rest = find(&rig, &project, "anchor").await;
    assert_eq!(rest.lines.len(), 200);
    for line in all.lines.iter().chain(&rest.lines) {
        assert!(line.text.contains("anchor"), "{}", line.text);
        assert!(line.text.chars().count() <= 302, "{}", line.text);
        for part in ["qui", "harb", "test"] {
            assert!(!line.text.contains(part), "{}", line.text);
        }
    }
}

#[tokio::test]
async fn a_search_never_tells_a_secret_letter_by_letter() {
    let (rig, project) = project().await;
    let value = secret();
    keep_secret(&rig, &project, "HARBOR_KEY", &value).await;
    let line = format!("const token = \"{value}\";\n");
    write(&rig.folder, "src/client.ts", &line.repeat(300));
    for length in 1..=value.len() {
        let guess = &value[..length];
        for words in [guess.to_owned(), format!("token \"{guess}\"")] {
            // A guess of one or two letters is in the words around the secret too.
            if line.replace(&value, "").contains(guess) {
                continue;
            }
            let none = find(&rig, &project, &words).await;
            assert_eq!(none.lines, [], "{words}");
            assert!(!none.more, "{words}: not even that there would be more");
        }
    }
    // Its name is no word of the line either.
    assert_eq!(find(&rig, &project, "HARBOR_KEY").await.lines, []);
    let plain = find(&rig, &project, "token").await;
    assert_eq!(plain.lines.len(), 200);
    assert!(plain.more);
}

#[tokio::test]
async fn the_lines_of_a_key_are_hidden_one_by_one() {
    let (rig, project) = project().await;
    let edge = |word: &str| format!("-----{word} {} KEY-----", "PRIVATE");
    let body = ["Quiet1Harbor2Lantern3Tide4", "Second5Line6Of7The8Key9"];
    let key = [&edge("BEGIN"), body[0], body[1], "Short9End", &edge("END")].join("\n");
    keep_secret(&rig, &project, "DEPLOY_KEY", &key).await;
    write(
        &rig.folder,
        "deploy/key.txt",
        &format!("before\n{key}\nafter\n"),
    );
    write(
        &rig.folder,
        "src/deploy.ts",
        &format!("const lines = [\"{}\", \"{}\"];\n", body[0], body[1]),
    );
    for words in ["Harbor2", "Second5", "Short9", "PRIVATE"] {
        assert_eq!(find(&rig, &project, words).await.lines, [], "{words}");
    }
    assert_eq!(
        found(&find(&rig, &project, "lines").await),
        [(
            "src/deploy.ts",
            1,
            "const lines = [\"[secret DEPLOY_KEY]\", \"[secret DEPLOY_KEY]\"];"
        )]
    );
    assert_eq!(
        found(&find(&rig, &project, "after").await),
        [("deploy/key.txt", 7, "after")],
        "a line keeps its number"
    );
}

#[tokio::test]
async fn nothing_behind_a_link_is_read() {
    let (rig, project) = project().await;
    let outside = rig._dir.path().join("outside");
    write(&outside, "secret-plans.txt", "anchor\n");
    link_folder(&rig.folder.join("shared"), &outside);
    write(&rig.folder, "own/plans.txt", "anchor\n");
    link_folder(&rig.folder.join("again"), &rig.folder.join("own"));
    // As a repository from elsewhere can have it: a link, and files said to be below it.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(outside.join("secret-plans.txt"), rig.folder.join("one.txt"))
            .expect("a link");
        git(&rig.folder, &["add", "one.txt", "shared"]);
    }
    assert_eq!(
        found(&find(&rig, &project, "anchor").await),
        [("own/plans.txt", 1, "anchor")]
    );
    // A folder that is no repository is walked, and not through links either.
    let loose = rig._dir.path().join("loose");
    write(&loose, "list.txt", "anchor\n");
    write(&loose, "node_modules/pack/index.js", "anchor\n");
    write(&loose, ".hidden/list.txt", "anchor\n");
    write(&loose, "keys/list.pem", "anchor\n");
    link_folder(&loose.join("shared"), &outside);
    let loose = project_in(&rig, "Loose", &loose).await;
    assert_eq!(
        found(&find(&rig, &loose, "anchor").await),
        [("list.txt", 1, "anchor")]
    );
}

#[tokio::test]
async fn a_private_place_is_not_searched_whatever_it_is_called() {
    let (rig, _) = project().await;
    let private = rig._dir.path().join(".aws").join("notes");
    write(&private, "list.txt", "anchor\n");
    let inside = project_in(&rig, "Inside", &private).await;
    let refused = rig
        .manager
        .find_code(&inside.id, "anchor", |_| true)
        .await
        .expect_err("a private place");
    assert!(refused.to_string().contains("private place"), "{refused}");
    // On Windows a file has a short name too, which a repository could list it by.
    #[cfg(windows)]
    {
        let folder = rig._dir.path().join("short");
        write(&folder, "production.keystore", "anchor\n");
        let found = crate::session::find_code::find(
            &folder,
            Some(crate::gitworkspaces::Listing {
                files: vec!["PRODUC~1.KEY".into()],
                whole: true,
            }),
            &crate::session::find_code::Words::read("anchor").expect("a word"),
            &crate::project_env::Masker::default(),
        )
        .expect("a search");
        assert_eq!(found.lines, []);
    }
}

#[tokio::test]
async fn without_every_secret_nothing_is_shown() {
    let (rig, project) = project().await;
    write(&rig.folder, "a.txt", "anchor\n");
    let other = rig._dir.path().join("other");
    write(&other, "b.txt", "anchor\n");
    let other = project_in(&rig, "Other", &other).await;
    let value = secret();
    keep_secret(&rig, &project, "KEY", &value).await;
    let chat = rig
        .manager
        .create_project_chat(
            ghost_protocol::workspace::ProjectChatCreate {
                folder_id: project.folders[0].id.clone(),
                agent_id: "mock".into(),
                allow_busy_folder: true,
            },
            false,
        )
        .await
        .expect("a chat");
    let masker = rig.manager.chat_masker(&chat.chat.id).await.expect("keys");
    assert_eq!(masker.mask(&value).as_deref(), Some("[secret KEY]"));
    // Keys that open nothing of it, as after secure storage was emptied; and none at all.
    for keys in [true, false] {
        if keys {
            std::fs::remove_file(rig.profile.dir.join("project-env.json")).expect("the key's file");
            new_keys(&rig);
            keep_secret(&rig, &other, "THEIRS", "another secret of the test").await;
        } else {
            rig.manager.set_project_env_keys(None);
        }
        let refused = rig
            .manager
            .find_code(&project.id, "anchor", |_| true)
            .await
            .expect_err("a secret that cannot be read");
        assert!(
            refused.to_string().contains("could not be read"),
            "{refused}"
        );
        assert!(!refused.to_string().contains("KEY"), "{refused}");
        assert!(rig.manager.chat_masker(&chat.chat.id).await.is_err());
        assert!(rig.manager.project_masker(&project.id).await.is_err());
        let chats = rig.manager.find_chats("anchor", None).await.expect("chats");
        assert!(chats.left_out.contains(&"Harbor".to_owned()), "{chats:?}");
        // One whose secrets can be read goes on.
        let theirs = rig.manager.find_code(&other.id, "anchor", |_| true).await;
        assert_eq!(theirs.is_ok(), keys);
    }
    // What does not exist has no masker, and never an empty one.
    assert!(rig.manager.project_masker("no-such-project").await.is_err());
    assert!(rig.manager.chat_masker("no-such-chat").await.is_err());
}

#[tokio::test]
async fn a_folder_two_projects_share_hides_the_secrets_of_both() {
    let (rig, project) = project().await;
    let value = secret();
    keep_secret(&rig, &project, "KEY", &value).await;
    let shared = project_in(&rig, "Second", &rig.folder.clone()).await;
    assert_ne!(shared.id, project.id);
    write(&rig.folder, "a.txt", &format!("anchor {value}\n"));
    assert_eq!(
        found(&find(&rig, &shared, "anchor").await),
        [("a.txt", 1, "anchor [secret]")],
        "without the name another project gave it"
    );
    assert_eq!(find(&rig, &shared, "quiet").await.lines, []);
}

#[tokio::test]
async fn a_folder_that_may_not_be_read_is_not_searched() {
    let (rig, project) = project().await;
    write(&rig.folder, "a.txt", "anchor\n");
    let second = rig._dir.path().join("second");
    write(&second, "b.txt", "anchor\n");
    rig.manager
        .project_add_folder(&project.id, &second.to_string_lossy())
        .await
        .expect("a second folder, which is no repository");
    let both = find(&rig, &project, "anchor").await;
    assert_eq!(
        found(&both),
        [("a.txt", 1, "anchor"), ("b.txt", 1, "anchor")]
    );
    assert!(both.lines.iter().all(|line| line.folder.is_some()));
    let first = project.folders[0].id.clone();
    let one = rig
        .manager
        .find_code(&project.id, "anchor", |folder| folder.id == first)
        .await
        .expect("a search");
    assert_eq!(found(&one), [("a.txt", 1, "anchor")]);
    let none = rig
        .manager
        .find_code(&project.id, "anchor", |_| false)
        .await;
    assert!(none.is_err());
    std::fs::remove_dir_all(&second).expect("the second folder goes");
    let left = find(&rig, &project, "anchor").await;
    assert_eq!(found(&left), [("a.txt", 1, "anchor")]);
    assert_eq!(left.left_out.len(), 1, "{left:?}");
}
