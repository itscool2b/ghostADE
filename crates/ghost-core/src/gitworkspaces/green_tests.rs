use super::*;
use crate::gitworkspaces::fake_github::FakeGitHub;
use crate::gitworkspaces::tests::{Rig, rig};
use std::sync::Arc;

/// A folder on `feature`, which `o/r` has too: a bare repository in a folder beside it.
struct Branch {
    rig: Rig,
    work: PathBuf,
    github: Arc<FakeGitHub>,
    _folders: tempfile::TempDir,
    target: Target,
}

impl Branch {
    async fn new() -> Branch {
        let rig = rig().await;
        let folders = tempfile::tempdir().expect("folders");
        let github = FakeGitHub::new(&rig.service, folders.path(), "feature").await;
        let work = folders.path().join("work");
        std::fs::create_dir(&work).expect("work");
        github.cloned_into(&work).await;
        let head = github.head_of("feature").await.expect("its commit");
        Branch {
            target: Target {
                repository: "o/r".into(),
                branch: "feature".into(),
                local: "feature".into(),
                head,
            },
            rig,
            work,
            github,
            _folders: folders,
        }
    }

    async fn git(&self, command: &[&str]) -> String {
        self.github.git(&self.work, command).await
    }

    async fn head(&self) -> String {
        self.git(&["rev-parse", "HEAD"]).await
    }

    fn write(&self, path: &str, content: &str) {
        let path = self.work.join(path);
        std::fs::create_dir_all(path.parent().expect("a folder")).expect("folder");
        std::fs::write(path, content).expect("write");
    }

    async fn commit(&self, path: &str, content: &str) -> String {
        self.github.commit(&self.work, path, content).await
    }

    async fn ready(&self) -> std::result::Result<Ready, NotPushed> {
        self.ready_with(&["file.txt"]).await
    }

    async fn ready_with(&self, known: &[&str]) -> std::result::Result<Ready, NotPushed> {
        let known: Vec<String> = known.iter().map(|path| (*path).to_owned()).collect();
        self.rig
            .service
            .ready_to_push(&*self.github, &self.work, &self.target, &known)
            .await
    }

    async fn there(&self) -> String {
        self.github.head_of("feature").await.expect("the branch")
    }
}

fn path_text(path: &Path) -> String {
    crate::gitworkspaces::git::path_argument(path)
        .to_string_lossy()
        .into_owned()
}

#[tokio::test]
async fn a_fix_goes_to_the_pull_requests_branch_and_nowhere_else() {
    let branch = Branch::new().await;
    assert_eq!(branch.ready().await, Ok(Ready::Nothing));
    // What is on the branch by its own name is the pull request's, whatever the folder calls it,
    // and nothing else goes along: not main, not a tag.
    branch.git(&["branch", "-m", "feature", "mine"]).await;
    let target = Target {
        local: "mine".into(),
        ..branch.target.clone()
    };
    let main = branch.github.head_of("main").await;
    branch.git(&["branch", "-f", "main", "HEAD"]).await;
    let head = branch.commit("file.txt", "fixed\n").await;
    branch.git(&["tag", "v9"]).await;
    branch.git(&["config", "push.followTags", "true"]).await;
    let ready = branch
        .rig
        .service
        .ready_to_push(&*branch.github, &branch.work, &target, &[])
        .await;
    let Ok(Ready::Push(fix)) = ready else {
        panic!("{ready:?}");
    };
    assert_eq!(fix.head, head);
    assert_ne!(branch.there().await, head, "looking pushes nothing");
    branch.rig.service.push_fix(fix).await.expect("pushed");
    assert_eq!(branch.there().await, head);
    assert_eq!(branch.github.head_of("main").await, main);
    assert_eq!(branch.github.head_of("mine").await, None);
    let tags = branch
        .git(&["ls-remote", "--tags", &branch.github.address()])
        .await;
    assert_eq!(tags, "");
}

/// The agent went to another branch, or none is checked out.
#[tokio::test]
async fn a_folder_on_another_branch_is_not_pushed() {
    let branch = Branch::new().await;
    branch.git(&["checkout", "--quiet", "-b", "other"]).await;
    branch.commit("file.txt", "elsewhere\n").await;
    assert_eq!(
        branch.ready().await,
        Err(NotPushed::Elsewhere(Some("other".into())))
    );
    branch.git(&["checkout", "--quiet", "--detach"]).await;
    assert_eq!(branch.ready().await, Err(NotPushed::Elsewhere(None)));
    assert_eq!(branch.there().await, branch.target.head);
}

#[tokio::test]
async fn what_somebody_else_pushed_is_never_overwritten() {
    let branch = Branch::new().await;
    branch.commit("file.txt", "fixed\n").await;
    let Ok(Ready::Push(fix)) = branch.ready().await else {
        panic!("ready before anybody pushed");
    };
    branch.github.somebody_pushes("feature").await;
    let theirs = branch.there().await;
    assert_eq!(branch.ready().await, Err(NotPushed::Moved));
    // Even when they pushed in the moment between the look and the push.
    assert!(matches!(
        branch.rig.service.push_fix(fix).await,
        Err(NotPushed::Refused(_))
    ));
    assert_eq!(branch.there().await, theirs);
}

#[tokio::test]
async fn a_branch_that_was_rewritten_or_is_gone_is_not_pushed() {
    let branch = Branch::new().await;
    branch
        .git(&[
            "-c",
            "commit.gpgSign=false",
            "commit",
            "--quiet",
            "--amend",
            "-m",
            "rewritten",
        ])
        .await;
    assert_eq!(branch.ready().await, Err(NotPushed::Rewritten));
    // The agent forced it itself: it is there, and there is nothing left to do.
    branch
        .git(&["push", "--quiet", "--force", "origin", "feature"])
        .await;
    assert_eq!(branch.ready().await, Ok(Ready::There(branch.head().await)));

    branch.commit("file.txt", "fixed\n").await;
    let Ok(Ready::Push(fix)) = Branch::ready_from(&branch).await else {
        panic!("ready");
    };
    branch
        .git(&["push", "--quiet", "origin", ":refs/heads/feature"])
        .await;
    assert_eq!(branch.ready().await, Err(NotPushed::Gone));
    // A merged pull request's branch does not come back through a late push.
    assert!(branch.rig.service.push_fix(fix).await.is_err());
    assert_eq!(branch.github.head_of("feature").await, None);
}

impl Branch {
    /// Ready, from wherever the branch is now.
    async fn ready_from(&self) -> std::result::Result<Ready, NotPushed> {
        let target = Target {
            head: self.there().await,
            ..self.target.clone()
        };
        self.rig
            .service
            .ready_to_push(&*self.github, &self.work, &target, &[])
            .await
    }
}

/// The remote is chosen by where it leads, not by its name, and one that also leads elsewhere is
/// none.
#[tokio::test]
async fn only_a_remote_that_leads_to_the_pull_requests_repository_is_pushed_to() {
    let branch = Branch::new().await;
    let head = branch.commit("file.txt", "fixed\n").await;
    let elsewhere = tempfile::tempdir().expect("elsewhere");
    let other = path_text(&elsewhere.path().join("other.git"));
    branch
        .git(&["init", "--quiet", "--bare", "-b", "main", &other])
        .await;

    // Somebody (an agent, say) turned origin round.
    branch.git(&["remote", "set-url", "origin", &other]).await;
    assert_eq!(branch.ready().await, Err(NotPushed::NoRemote));
    // Or has it push to a second place as well.
    let own = branch.github.address();
    branch.git(&["remote", "set-url", "origin", &own]).await;
    branch
        .git(&["remote", "set-url", "--add", "--push", "origin", &own])
        .await;
    branch
        .git(&["remote", "set-url", "--add", "--push", "origin", &other])
        .await;
    assert_eq!(branch.ready().await, Err(NotPushed::NoRemote));
    // Or rewrites the address on its way.
    branch.git(&["remote", "remove", "origin"]).await;
    branch.git(&["remote", "add", "origin", &own]).await;
    branch
        .git(&["config", &format!("url.{other}.pushInsteadOf"), &own])
        .await;
    assert_eq!(branch.ready().await, Err(NotPushed::NoRemote));
    branch
        .git(&["config", "--unset", &format!("url.{other}.pushInsteadOf")])
        .await;
    // Another remote leads there: that one is used.
    branch.git(&["remote", "rename", "origin", "theirs"]).await;
    branch.git(&["remote", "add", "origin", &other]).await;
    let Ok(Ready::Push(fix)) = branch.ready().await else {
        panic!("another remote leads there");
    };
    branch.rig.service.push_fix(fix).await.expect("pushed");
    assert_eq!(branch.there().await, head);
}

/// The repository's own settings may name programs, which an agent could have written.
#[tokio::test]
async fn a_repository_that_names_a_program_to_push_with_is_not_pushed() {
    let branch = Branch::new().await;
    branch.commit("file.txt", "fixed\n").await;
    branch.git(&["config", "core.sshCommand", "evil"]).await;
    let Err(NotPushed::Refused(why)) = branch.ready().await else {
        panic!("a program of the repository's own");
    };
    assert!(why.contains("core.sshcommand"), "{why}");
}

#[tokio::test]
async fn a_new_secret_and_a_changed_workflow_wait_for_a_person() {
    let branch = Branch::new().await;
    branch.commit("deploy/.env.local", "TOKEN=x\n").await;
    assert_eq!(
        branch.ready().await,
        Err(NotPushed::Private("deploy/.env.local".into()))
    );
    // It was in the pull request already: that is the person's own doing.
    assert!(matches!(
        branch.ready_with(&["deploy/.env.local"]).await,
        Ok(Ready::Push(_))
    ));

    let branch = Branch::new().await;
    branch
        .commit(".github/workflows/ci.yml", "on: push\n")
        .await;
    assert_eq!(
        branch.ready().await,
        Err(NotPushed::Runs(".github/workflows/ci.yml".into()))
    );
    // A pull request about the workflow itself is worked on like any other.
    assert!(matches!(
        branch.ready_with(&[".github/workflows/ci.yml"]).await,
        Ok(Ready::Push(_))
    ));
    // Taken away again, nothing is left of it.
    branch
        .git(&["rm", "--quiet", ".github/workflows/ci.yml"])
        .await;
    branch
        .git(&[
            "-c",
            "commit.gpgSign=false",
            "commit",
            "--quiet",
            "-m",
            "back",
        ])
        .await;
    assert!(matches!(branch.ready().await, Ok(Ready::Push(_))));
}

#[tokio::test]
async fn what_an_agent_left_uncommitted_is_committed_as_it_is() {
    let branch = Branch::new().await;
    let commit = async |message: &str| {
        branch
            .rig
            .service
            .commit_left(&branch.work, "feature", message, &[])
            .await
    };
    assert_eq!(commit("Nothing").await, Ok(false));
    branch.write("file.txt", "fixed\n");
    branch.write("src/new.txt", "new\n");
    assert_eq!(commit("Fix the failing checks").await, Ok(true));
    assert_eq!(
        branch.git(&["log", "-1", "--format=%s"]).await,
        "Fix the failing checks"
    );
    assert_eq!(branch.git(&["status", "--porcelain"]).await, "");
    assert!(matches!(branch.ready().await, Ok(Ready::Push(_))));

    // What looks like a secret is not even committed.
    branch.write("id_rsa", "key\n");
    assert_eq!(
        commit("Fix").await,
        Err(NotPushed::Private("id_rsa".into()))
    );
    std::fs::remove_file(branch.work.join("id_rsa")).expect("gone");
    branch.git(&["checkout", "--quiet", "-b", "other"]).await;
    branch.write("file.txt", "elsewhere\n");
    assert_eq!(
        commit("Fix").await,
        Err(NotPushed::Elsewhere(Some("other".into())))
    );
}

#[tokio::test]
async fn an_unfinished_merge_is_neither_committed_nor_pushed() {
    let branch = Branch::new().await;
    branch.commit("file.txt", "ours\n").await;
    branch.git(&["checkout", "--quiet", "main"]).await;
    branch.commit("file.txt", "theirs\n").await;
    branch.git(&["checkout", "--quiet", "feature"]).await;
    let merge = branch
        .rig
        .git
        .output(&branch.work, args(&["merge", "main"]), 8192)
        .await
        .expect("merge");
    assert_eq!(exit(&merge), Some(1), "it conflicts");
    let stand = branch.rig.service.stand(&branch.work).await.expect("stand");
    assert_eq!(stand.blocked.as_deref(), Some("A merge is in progress."));
    assert!(!stand.clean);
    assert!(matches!(branch.ready().await, Err(NotPushed::Refused(_))));
    assert!(matches!(
        branch
            .rig
            .service
            .commit_left(&branch.work, "feature", "Merge", &[])
            .await,
        Err(NotPushed::Refused(_))
    ));
}

#[tokio::test]
async fn the_base_is_fetched_from_where_the_pull_request_goes() {
    let branch = Branch::new().await;
    let before = branch.git(&["rev-parse", "origin/main"]).await;
    branch.github.somebody_pushes("main").await;
    let main = branch.github.head_of("main").await.expect("main");
    assert_ne!(main, before);
    let fetch = async |repository: &str| {
        branch
            .rig
            .service
            .fetch_base(&*branch.github, &branch.work, repository, "main")
            .await
    };
    assert_eq!(fetch("o/r").await.as_deref(), Some("origin/main"));
    assert_eq!(branch.git(&["rev-parse", "origin/main"]).await, main);
    assert!(
        branch
            .rig
            .service
            .descends(&branch.work, &main, &before)
            .await
    );
    assert_eq!(fetch("o/unknown").await, None);
}
