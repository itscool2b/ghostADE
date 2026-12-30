//! What a check prints never shows a secret, to nobody: not one the run had that the project has
//! no more, not one the project has only by now, not half of one. Where nobody can say what is a
//! secret, nothing of it is shown (docs/checks.md, docs/project-environment.md).
//!
//! The values are short and their variable's name is no secret's. Longer ones the log's redactor
//! learns from the agents that run, and hides all over Ghost; these tests are about what the checks
//! do themselves.

use super::*;
use crate::agent_accounts::TokenVault;
use crate::project_env::{MemoryVault, ProjectEnv};
use crate::session::checks::words::UNSAFE;
use ghost_protocol::project_env::ProjectEnvInput;
use ghost_protocol::workspace::{ProjectChatCreate, ProjectCreate, ProjectInput};

/// Built at run time, so that no scanner takes one for real.
fn secret(name: &str) -> String {
    let value = [name, "1x2"].join("-");
    assert!(value.len() < 12, "the redactor would learn it");
    value
}

struct Bench {
    rig: Rig,
    project: String,
    chat: String,
}

impl Bench {
    /// A project with its variables, then a chat in it: one that changes starts the agent again.
    async fn new(drivers: Vec<ScriptedDriver>, variables: &[(&str, &str, bool)]) -> Bench {
        let rig = bench(drivers, Knobs::STANDARD).await;
        let vault: Arc<dyn TokenVault> = Arc::new(MemoryVault::default());
        rig.manager
            .set_project_env_keys(Some(Arc::new(ProjectEnv::open(
                &rig.profile.dir,
                Ok(vault),
            ))));
        let made = rig
            .manager
            .project_create(ProjectCreate {
                project: ProjectInput {
                    name: "Variables".into(),
                    color: None,
                    default_agent: None,
                    default_model: None,
                },
                folder: rig.folder.to_string_lossy().into_owned(),
            })
            .await
            .expect("project");
        let mut bench = Bench {
            rig,
            project: made.id,
            chat: String::new(),
        };
        if !variables.is_empty() {
            bench.sets(variables).await;
        }
        bench.chat = bench
            .rig
            .manager
            .chat_project_create(ProjectChatCreate {
                agent_id: "mock".into(),
                folder_id: made.folders[0].id.clone(),
                allow_busy_folder: false,
            })
            .await
            .expect("chat")
            .chat
            .id;
        status(&bench.rig, &bench.chat, SessionStatus::Ready).await;
        bench
    }

    /// Writes variables: a name, a value, and whether it is a secret.
    async fn sets(&self, variables: &[(&str, &str, bool)]) {
        let variables = variables
            .iter()
            .map(|(name, value, secret)| ProjectEnvInput {
                name: (*name).into(),
                value: (*value).into(),
                secret: *secret,
            })
            .collect();
        self.rig
            .manager
            .set_project_env(&self.project, variables)
            .await
            .expect("variables");
    }

    async fn forgets(&self, name: &str) {
        self.rig
            .manager
            .remove_project_env(&self.project, name)
            .await
            .expect("it is gone");
    }

    async fn press(&self) -> CheckRun {
        self.rig
            .manager
            .run_chat_checks(&self.chat, None, Asker::Person)
            .await
            .expect("a press")
    }

    async fn shown(&self, run: &str) -> String {
        self.rig
            .manager
            .checks_output(run)
            .await
            .expect("outputs")
            .remove(0)
    }

    /// What the running check printed, once it holds `word`.
    async fn shown_with(&self, run: &str, word: &str) -> String {
        let deadline = tokio::time::Instant::now() + PATIENCE;
        loop {
            let shown = self.shown(run).await;
            if shown.contains(word) {
                return shown;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "waited for {word}: {shown}"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// Secure storage that does not answer.
    fn lock(&self) {
        self.rig
            .manager
            .set_project_env_keys(Some(Arc::new(ProjectEnv::open(
                &self.rig.profile.dir,
                Err("Secure storage is locked.".into()),
            ))));
    }

    /// What the database keeps of it.
    async fn kept(&self) -> String {
        let (reply, kept) = tokio::sync::oneshot::channel();
        self.rig.store.with_store(move |store| {
            let saved: Vec<String> = store
                .conn()
                .prepare("SELECT output FROM check_results")
                .and_then(|mut rows| rows.query_map([], |row| row.get(0))?.collect())
                .expect("what is kept");
            let _ = reply.send(saved.join("\n"));
        });
        kept.await.expect("what is kept")
    }
}

/// The variable is another by the time somebody looks, and later is gone: what the run printed has
/// the one it ran with.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_secret_of_a_run_stays_hidden_whatever_becomes_of_the_variable() {
    let (first, _first) = agent("first", 0);
    let (second, second_handle) = agent("second", 1);
    let (old, new) = (secret("before"), secret("after"));
    let bench = Bench::new(vec![first, second], &[("CHECK_WORD", &old, true)]).await;
    let command = "echo \"first $CHECK_WORD\"; while [ ! -f go ]; do sleep 0.05; done; \
                   echo \"then $CHECK_WORD\"; exit 1";
    add(&bench.rig, &bench.project, check("Tests", command)).await;
    let run = bench.press().await.id;
    let shown = bench.shown_with(&run, "first ").await;
    assert!(!shown.contains(&old), "{shown}");

    bench.sets(&[("CHECK_WORD", &new, true)]).await;
    let shown = bench.shown_with(&run, "first ").await;
    assert!(!shown.contains(&old), "another value: {shown}");
    bench.forgets("CHECK_WORD").await;
    let shown = bench.shown_with(&run, "first ").await;
    assert!(!shown.contains(&old), "none at all: {shown}");

    std::fs::write(bench.rig.folder.join("go"), "").expect("go");
    let ended = runs(&bench.rig, &bench.chat, 1).await.remove(0);
    assert_eq!(ended.state, CheckState::Failed);
    for (place, text) in [
        ("the window", bench.shown(&run).await),
        ("the database", bench.kept().await),
        (
            "whoever does not see the chat",
            bench
                .rig
                .manager
                .last_checks(&bench.chat)
                .await
                .expect("last")
                .outputs
                .remove(0),
        ),
    ] {
        assert!(
            text.contains("first ") && text.contains("then "),
            "{place}: {text}"
        );
        assert!(!text.contains(&old), "{place}: {text}");
    }
    // The agent is started again without the variable, and does not learn it this way either.
    bench
        .rig
        .manager
        .fix_checks(&bench.chat, &run)
        .await
        .expect("sent");
    let (_, text) = asked(&bench.rig, &second_handle, 0).await;
    assert!(text.contains("then ") && !text.contains(&old), "{text}");
    close(&bench.rig).await;
}

/// A value nobody called a secret is one from the moment the person does, in what was printed
/// before as well.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_becomes_a_secret_later_is_hidden_in_what_was_printed_before() {
    let (driver, _handle) = agent("native", 0);
    let value = secret("later");
    let bench = Bench::new(vec![driver], &[]).await;
    let command = format!("echo \"with {value}\"; while [ ! -f go ]; do sleep 0.05; done; exit 1");
    add(&bench.rig, &bench.project, check("Tests", &command)).await;
    let run = bench.press().await.id;
    let shown = bench.shown_with(&run, "with ").await;
    assert!(shown.contains(&value), "nobody said that it is one");
    bench.sets(&[("CHECK_WORD", &value, true)]).await;
    let shown = bench.shown_with(&run, "with ").await;
    assert!(!shown.contains(&value), "while it runs: {shown}");
    bench.forgets("CHECK_WORD").await;
    std::fs::write(bench.rig.folder.join("go"), "").expect("go");
    runs(&bench.rig, &bench.chat, 1).await;
    let shown = bench.shown(&run).await;
    assert!(shown.contains(&value), "it is none any more: {shown}");
    bench.sets(&[("CHECK_WORD", &value, true)]).await;
    let last = bench
        .rig
        .manager
        .last_checks(&bench.chat)
        .await
        .expect("last");
    for (place, text) in [
        ("the window", bench.shown(&run).await),
        ("others", last.outputs[0].clone()),
        (
            "the command, for others",
            last.run.results[0].command.clone(),
        ),
    ] {
        assert!(
            !text.is_empty() && !text.contains(&value),
            "{place}: {text}"
        );
    }
    close(&bench.rig).await;
}

/// Half a secret is nothing the masker knows. An output that ends where one may begin ends before
/// it, while the check runs and when it was ended there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn half_a_secret_is_not_shown() {
    let (driver, _handle) = agent("native", 0);
    let value = secret("halved");
    let bench = Bench::new(vec![driver], &[("CHECK_WORD", &value, true)]).await;
    let command = "printf 'begun\\nwith %s' \"${CHECK_WORD%????}\"; sleep 60";
    add(&bench.rig, &bench.project, check("Tests", command)).await;
    let half = &value[..value.len() - 4];
    let run = bench.press().await.id;
    let shown = bench.shown_with(&run, "with").await;
    assert!(!shown.contains(half), "{shown}");
    bench.rig.manager.stop_checks(&run);
    runs(&bench.rig, &bench.chat, 1).await;
    let shown = bench.shown(&run).await;
    assert!(shown.contains("with") && !shown.contains(half), "{shown}");
    assert!(!bench.kept().await.contains(half));
    close(&bench.rig).await;
}

/// The project's variables cannot be read: nobody can say what is a secret. Then nothing is shown
/// of what was printed, nothing unmasked is kept, and no check starts.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_the_project_s_variables_nothing_is_shown_and_nothing_starts() {
    let (driver, _handle) = agent("native", 0);
    let value = secret("locked");
    let bench = Bench::new(vec![driver], &[("CHECK_WORD", &value, true)]).await;
    let command = "echo \"with $CHECK_WORD\"; while [ ! -f go ]; do sleep 0.05; done; exit 1";
    add(&bench.rig, &bench.project, check("Tests", command)).await;
    let run = bench.press().await.id;
    bench.shown_with(&run, "with ").await;
    bench.lock();
    assert_eq!(bench.shown(&run).await, UNSAFE, "while it runs");
    std::fs::write(bench.rig.folder.join("go"), "").expect("go");
    runs(&bench.rig, &bench.chat, 1).await;
    assert_eq!(bench.shown(&run).await, UNSAFE, "and when it is over");
    let last = bench
        .rig
        .manager
        .last_checks(&bench.chat)
        .await
        .expect("last");
    assert_eq!(last.outputs, [UNSAFE]);
    assert_eq!(last.said, "Tests failed (exit code 1).");
    assert_eq!(last.run.results[0].command, "", "it may name one");
    let kept = bench.kept().await;
    assert!(kept.contains("with ") && !kept.contains(&value), "{kept}");

    bench.press().await;
    let refused = runs(&bench.rig, &bench.chat, 2).await.remove(1);
    assert_eq!(
        (refused.state, refused.reason),
        (CheckState::Stopped, Some(CheckStop::Start))
    );
    let note = refused.note.expect("why");
    assert!(
        note.starts_with("The project's variables cannot be read. "),
        "{note}"
    );
    assert!(refused.results[0].terminal_id.is_none());
    close(&bench.rig).await;
}
