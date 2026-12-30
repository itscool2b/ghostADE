//! GitHub, for tests: one pull request whose branch is in a bare repository on this computer, so
//! that a push is a real one and goes nowhere. Its checks are told push by push. Nothing here
//! reaches a network.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use futures::future::BoxFuture;
use serde_json::{Value, json};

use super::GitWorkspaces;
use super::git::{Extra, Git, args, path_argument, text};
use super::github::{GitHub, Keep, NoAnswer};

/// A check: its name, how it stands (`SUCCESS`, `FAILURE`, `CANCELLED`, `IN_PROGRESS`), and the end
/// of its log.
#[derive(Debug, Clone)]
pub(crate) struct FakeCheck(
    pub(crate) &'static str,
    pub(crate) &'static str,
    pub(crate) String,
);

pub(crate) struct State {
    pub(crate) standing: &'static str,
    pub(crate) branch: String,
    pub(crate) mergeable: &'static str,
    /// The checks of each push, the first ones first. The last ones stay for what comes after.
    pub(crate) rounds: VecDeque<Vec<FakeCheck>>,
    pub(crate) reviews: Vec<Value>,
    pub(crate) files: Vec<String>,
    /// What answers instead, while it is set.
    pub(crate) down: Option<NoAnswer>,
    pub(crate) from_main: bool,
    seen: HashMap<String, Vec<FakeCheck>>,
    /// Looks at the pull request, and jobs whose logs were asked for.
    pub(crate) looks: usize,
    pub(crate) logs: Vec<u64>,
}

pub(crate) struct FakeGitHub {
    /// The bare repository behind `o/r`.
    pub(crate) remote: PathBuf,
    git: Git,
    state: Mutex<State>,
}

impl FakeGitHub {
    /// `o/r`, a bare repository in `folder`, and its pull request 214 from `branch` into `main`.
    /// It answers for GitHub in `service` from now on.
    pub(crate) async fn new(
        service: &GitWorkspaces,
        folder: &Path,
        branch: &str,
    ) -> Arc<FakeGitHub> {
        let git = service.git().await.expect("git");
        let remote = folder.join("remote.git");
        std::fs::create_dir_all(&remote).expect("remote folder");
        git.run(&remote, args(&["init", "--bare", "-b", "main"]), 8192)
            .await
            .expect("bare remote");
        let github = Arc::new(FakeGitHub {
            remote,
            git,
            state: Mutex::new(State {
                standing: "OPEN",
                branch: branch.into(),
                mergeable: "MERGEABLE",
                rounds: VecDeque::new(),
                reviews: Vec::new(),
                files: vec!["file.txt".into()],
                down: None,
                from_main: false,
                seen: HashMap::new(),
                looks: 0,
                logs: Vec::new(),
            }),
        });
        service.set_github(Arc::clone(&github) as Arc<dyn GitHub>);
        github
    }

    /// Gives it a commit on `main` and one more on the pull request's branch, and clones that into
    /// `folder`, which is empty, with the branch checked out.
    pub(crate) async fn cloned_into(&self, folder: &Path) {
        let branch = self.state().branch.clone();
        let commit = |branch: &str, from: &str, content: &str| {
            format!(
                "commit refs/heads/{branch}\nmark :{}\ncommitter Fixture <fixture@localhost> 1700000000 +0000\ndata 9\na change\n\n{from}M 100644 inline file.txt\ndata {}\n{content}\n",
                if from.is_empty() { 1 } else { 2 },
                content.len(),
            )
        };
        let history = commit("main", "", "main\n") + &commit(&branch, "from :1\n", "feature\n");
        let output = self
            .git
            .output_with(
                &self.remote,
                args(&["-c", "core.fsync=none", "fast-import", "--quiet"]),
                8192,
                Extra {
                    input: Some(history.into_bytes()),
                    ..Extra::default()
                },
            )
            .await
            .expect("a history");
        assert_eq!(
            output.exit.and_then(|exit| exit.code),
            Some(0),
            "{}",
            output.stderr_tail
        );
        let at = path_argument(folder).to_string_lossy().into_owned();
        self.git(
            &self.remote,
            &[
                "clone",
                "--quiet",
                "--branch",
                &branch,
                "--config",
                "user.name=Fixture",
                "--config",
                "user.email=fixture@localhost",
                "--config",
                "commit.gpgSign=false",
                "--config",
                "core.autocrlf=false",
                &self.address(),
                &at,
            ],
        )
        .await;
    }

    /// One Git command of a test's own in `folder`. Nothing of it has to outlast a power cut.
    pub(crate) async fn git(&self, folder: &Path, command: &[&str]) -> String {
        let mut words = args(&["-c", "core.fsync=none"]);
        words.extend(args(command));
        let bytes = self
            .git
            .run(folder, words, 64 * 1024)
            .await
            .unwrap_or_else(|error| panic!("git {command:?}: {error}"));
        text(&bytes).expect("text")
    }

    /// Commits `content` as `path` in `folder`, on the branch checked out there.
    pub(crate) async fn commit(&self, folder: &Path, path: &str, content: &str) -> String {
        let file = folder.join(path);
        std::fs::create_dir_all(file.parent().expect("a folder")).expect("folder");
        std::fs::write(file, content).expect("write");
        self.git(folder, &["add", "--", path]).await;
        self.git(folder, &["commit", "--quiet", "-m", "a change"])
            .await;
        self.git(folder, &["rev-parse", "HEAD"]).await
    }

    /// Somebody else commits to `branch` and pushes it, from a copy of their own.
    pub(crate) async fn somebody_pushes(&self, branch: &str) {
        let copy = tempfile::tempdir().expect("copy");
        let at = path_argument(copy.path()).to_string_lossy().into_owned();
        self.git(
            &self.remote,
            &[
                "clone",
                "--quiet",
                "--branch",
                branch,
                "--config",
                "user.name=Else",
                "--config",
                "user.email=else@localhost",
                "--config",
                "commit.gpgSign=false",
                &self.address(),
                &at,
            ],
        )
        .await;
        self.commit(copy.path(), "theirs.txt", "theirs\n").await;
        self.git(copy.path(), &["push", "--quiet", "origin", branch])
            .await;
    }

    /// The remote's address, as a folder's `git remote add` takes it.
    pub(crate) fn address(&self) -> String {
        path_argument(&self.remote).to_string_lossy().into_owned()
    }

    pub(crate) fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The commit a branch of the remote is at.
    pub(crate) async fn head_of(&self, branch: &str) -> Option<String> {
        let output = self
            .git
            .output(
                &self.remote,
                args(&[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{branch}"),
                ]),
                256,
            )
            .await
            .expect("the remote's branch");
        text(&output.stdout).ok().filter(|head| !head.is_empty())
    }

    async fn look(&self) -> Result<Vec<u8>, NoAnswer> {
        let branch = self.state().branch.clone();
        let head = self.head_of(&branch).await.ok_or(NoAnswer::Refused)?;
        let base = self.head_of("main").await.unwrap_or_default();
        let mut state = self.state();
        state.looks += 1;
        if !state.seen.contains_key(&head) {
            let round = if state.rounds.len() > 1 {
                state.rounds.pop_front()
            } else {
                state.rounds.front().cloned()
            };
            state.seen.insert(head.clone(), round.unwrap_or_default());
        }
        let contexts: Vec<Value> = state.seen[&head]
            .iter()
            .enumerate()
            .map(|(index, FakeCheck(name, how, _))| {
                let done = *how != "IN_PROGRESS";
                json!({
                    "__typename": "CheckRun", "name": name,
                    "status": if done { "COMPLETED" } else { "IN_PROGRESS" },
                    "conclusion": done.then_some(*how),
                    "detailsUrl": format!("https://github.com/o/r/actions/runs/1/job/{}", index + 1),
                    "title": null, "summary": null
                })
            })
            .collect();
        Ok(json!({"data": {"repository": {"pullRequest": {
            "state": state.standing,
            "headRefOid": head,
            "headRefName": state.branch,
            "baseRefName": "main",
            "baseRefOid": base,
            "mergeable": state.mergeable,
            "isCrossRepository": false,
            "headRepository": {"nameWithOwner": "o/r", "defaultBranchRef": {"name": if state.from_main { state.branch.as_str() } else { "main" }}},
            "files": {"nodes": state.files.iter().map(|path| json!({"path": path})).collect::<Vec<_>>()},
            "trusted": {"nodes": state.reviews.iter().filter(|review| review["authorCanPushToRepository"] == true).collect::<Vec<_>>()},
            "everybody": {"nodes": state.reviews},
            "commits": {"nodes": [{"commit": {"oid": head, "statusCheckRollup": if contexts.is_empty() { Value::Null } else { json!({
                "state": "SUCCESS",
                "contexts": {"pageInfo": {"hasNextPage": false, "endCursor": null}, "nodes": contexts}
            })}}}]}
        }}}})
        .to_string()
        .into_bytes())
    }

    async fn log(&self, job: u64) -> Result<Vec<u8>, NoAnswer> {
        let branch = self.state().branch.clone();
        let head = self.head_of(&branch).await.ok_or(NoAnswer::Refused)?;
        let mut state = self.state();
        state.logs.push(job);
        state
            .seen
            .get(&head)
            .and_then(|checks| checks.get(usize::try_from(job).ok()?.checked_sub(1)?))
            .map(|FakeCheck(_, _, log)| log.clone().into_bytes())
            .ok_or(NoAnswer::Refused)
    }
}

impl GitHub for FakeGitHub {
    fn ask<'a>(
        &'a self,
        _folder: &'a Path,
        command: Vec<OsString>,
        _keep: Keep,
    ) -> BoxFuture<'a, Result<Vec<u8>, NoAnswer>> {
        Box::pin(async move {
            let down = self.state().down;
            if let Some(down) = down {
                return Err(down);
            }
            let words: Vec<String> = command
                .iter()
                .map(|word| word.to_string_lossy().into_owned())
                .collect();
            match (words[0].as_str(), words[1].as_str()) {
                ("pr", "view") => Ok(json!({"url": "https://github.com/o/r/pull/214"})
                    .to_string()
                    .into_bytes()),
                ("api", "graphql") => self.look().await,
                ("api", path) => {
                    let job = path
                        .strip_prefix("repos/o/r/actions/jobs/")
                        .and_then(|rest| rest.strip_suffix("/logs"))
                        .and_then(|job| job.parse().ok())
                        .unwrap_or_else(|| panic!("Ghost only reads: {path}"));
                    self.log(job).await
                }
                _ => panic!("Ghost only reads: {words:?}"),
            }
        })
    }

    /// The bare repository is `o/r`, every other folder here a repository of its own.
    fn repository_of(&self, address: &str) -> Option<String> {
        if super::git::same_path_text(address, &self.remote) {
            return Some("o/r".into());
        }
        Path::new(address)
            .file_stem()
            .map(|name| format!("other/{}", name.to_string_lossy()))
    }
}
