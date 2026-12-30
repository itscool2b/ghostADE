//! Searching a project's files: what is found, and what is never read out.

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

/// A project over the rig's folder, which is a repository.
async fn project() -> (Rig, ProjectSummary) {
    let mut rig = rig(Vec::new(), WriterConfig::STANDARD, Knobs::STANDARD);
    enable_worktree_fixture(&mut rig).await;
    let vault: Arc<dyn TokenVault> = Arc::new(MemoryVault::default());
    rig.manager
        .set_project_env_keys(Some(Arc::new(ProjectEnv::open(
            &rig.profile.dir,
            Ok(vault),
        ))));
    let project = rig
        .manager
        .project_create(ProjectCreate {
            project: ProjectInput {
                name: "Harbor".into(),
                color: None,
                default_agent: None,
                default_model: None,
            },
            folder: rig.folder.to_string_lossy().into_owned(),
        })
        .await
        .expect("project");
    (rig, project)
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
    write(&rig.folder, "notes/tide list.md", "Timeout, then retry\n");
    let all = rig
        .manager
        .find_code(&project.id, "timeout retry", |_| true)
        .await
        .expect("a search");
    assert_eq!(
        found(&all),
        [
            ("notes/tide list.md", 1, "Timeout, then retry"),
            ("src/tide.rs", 2, "let Retry = the_timeout; // Tide"),
        ],
        "both words, in either order; what Git ignores is not searched"
    );
    assert!(all.lines.iter().all(|line| line.folder.is_none()));
    let quoted = rig
        .manager
        .find_code(&project.id, "\"then retry\"", |_| true)
        .await
        .expect("a search");
    assert_eq!(
        found(&quoted),
        [("notes/tide list.md", 1, "Timeout, then retry")]
    );
    // A word is a word, never an option or a pattern.
    for odd in ["--files-with-matches", ".*", "-e"] {
        let none = rig
            .manager
            .find_code(&project.id, odd, |_| true)
            .await
            .expect("a search");
        assert_eq!(found(&none), [], "{odd}");
    }
    let empty = rig.manager.find_code(&project.id, "  ", |_| true).await;
    assert!(empty.is_err());
    let nowhere = rig
        .manager
        .find_code("no-such-project", "x", |_| true)
        .await;
    assert!(nowhere.is_err());
}

#[tokio::test]
async fn keys_and_the_projects_secrets_are_never_read_out() {
    let (rig, project) = project().await;
    let value = secret();
    rig.manager
        .set_project_env(
            &project.id,
            vec![ProjectEnvInput {
                name: "HARBOR_KEY".into(),
                value: value.clone(),
                secret: true,
            }],
        )
        .await
        .expect("a secret");
    write(&rig.folder, ".env", &format!("HARBOR_KEY={value}\n"));
    write(&rig.folder, "keys/harbor.pem", "harbor\n");
    write(
        &rig.folder,
        "src/client.ts",
        &format!("const harbor = \"{value}\";\n"),
    );
    let all = rig
        .manager
        .find_code(&project.id, "harbor", |_| true)
        .await
        .expect("a search");
    assert_eq!(all.lines.len(), 1, "{all:?}");
    assert_eq!(all.lines[0].path, "src/client.ts");
    assert!(
        !all.lines[0].text.contains(&value) && all.lines[0].text.contains("HARBOR_KEY"),
        "{}",
        all.lines[0].text
    );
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
    let both = rig
        .manager
        .find_code(&project.id, "anchor", |_| true)
        .await
        .expect("a search");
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
    let left = rig
        .manager
        .find_code(&project.id, "anchor", |_| true)
        .await
        .expect("a search");
    assert_eq!(found(&left), [("a.txt", 1, "anchor")]);
    assert_eq!(left.left_out.len(), 1, "{left:?}");
}
