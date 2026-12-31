//! What the project's page looks like after its checks.

use super::*;
use crate::chatstore::checks::PagePicture;
use crate::session::checks::PageCamera;
use ghost_protocol::checks::CheckPicture;
use ghost_protocol::git::{WorktreeChatInput, WorktreeChatPreview};
use ghost_protocol::worktree_setup::{SetupCommand, WorktreeSetupInput};

/// Whom the camera was asked about, and at which address.
type Asked = Arc<Mutex<Vec<(String, Option<String>)>>>;

/// A page that shows itself when the test says so.
struct Camera {
    asked: Asked,
    ready: tokio::sync::watch::Receiver<bool>,
    picture: Option<PagePicture>,
}

impl PageCamera for Camera {
    fn page(
        &self,
        chat_id: String,
        address: Option<String>,
    ) -> futures::future::BoxFuture<'static, Option<PagePicture>> {
        lock(&self.asked).push((chat_id, address));
        let mut ready = self.ready.clone();
        let picture = self.picture.clone();
        Box::pin(async move {
            ready.wait_for(|ready| *ready).await.ok()?;
            picture
        })
    }
}

fn camera(rig: &Rig, picture: bool) -> (Asked, tokio::sync::watch::Sender<bool>) {
    let asked = Asked::default();
    let (say, ready) = tokio::sync::watch::channel(true);
    rig.manager.set_page_camera(Arc::new(Camera {
        asked: Arc::clone(&asked),
        ready,
        picture: picture.then(|| PagePicture {
            jpeg: vec![1, 2, 3],
            width: 1280,
            height: 800,
        }),
    }));
    (asked, say)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_gets_a_picture_of_the_page_unless_the_chat_went_on() {
    let (driver, handle) = agent("native", 4);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    let (asked_for, ready) = camera(&rig, true);

    let mut changes = rig.manager.checks_changes();
    // It passes, and the picture comes a moment later, by itself.
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "0");
    ends(&handle, &turn, StopReason::EndTurn);
    let first = runs(&rig, &chat, 1).await.remove(0);
    let pictured = async || {
        let deadline = tokio::time::Instant::now() + PATIENCE;
        loop {
            let run = rig
                .manager
                .chat_checks(&chat)
                .await
                .expect("runs")
                .pop()
                .expect("a run");
            if run.picture.is_some() {
                return run;
            }
            assert!(tokio::time::Instant::now() < deadline, "no picture");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    let run = pictured().await;
    assert_eq!(
        (run.id.as_str(), run.picture),
        (
            first.id.as_str(),
            Some(CheckPicture {
                width: 1280,
                height: 800
            })
        )
    );
    assert_eq!(
        rig.manager.checks_picture(&run.id).await.expect("jpeg"),
        [1, 2, 3]
    );
    let told = async {
        while let Ok(change) = changes.recv().await {
            if change.run.is_some_and(|run| run.picture.is_some()) {
                return;
            }
        }
        panic!("nobody hears of the picture");
    };
    tokio::time::timeout(PATIENCE, told)
        .await
        .expect("whoever shows the run hears of its picture");
    assert_eq!(*lock(&asked_for), [(chat.clone(), None)]);

    // The person goes on while the page still loads: what it shows then belongs to nothing.
    ready.send_replace(false);
    rig.manager.send(&chat, "more".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 2).await;
    write_state(&rig, "1");
    ends(&handle, &turn, StopReason::EndTurn);
    runs(&rig, &chat, 2).await;
    eventually("it is asked for a picture", || lock(&asked_for).len() == 2).await;
    rig.manager.send(&chat, "ask".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 3).await;
    ready.send_replace(true);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(runs(&rig, &chat, 2).await[1].picture, None);
    ends(&handle, &turn, StopReason::EndTurn);
    eventually("the turn is looked at", || seen(&rig).1 == 3).await;

    // A failure the agent is at already has none either: the page changes at once.
    rig.manager
        .set_checks_rule(Asker::Person, &project, 1)
        .await
        .expect("rule");
    std::fs::write(rig.folder.join("another"), "file").expect("work");
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 4).await;
    std::fs::write(rig.folder.join("another"), "work").expect("work");
    ends(&handle, &turn, StopReason::EndTurn);
    assert!(runs(&rig, &chat, 3).await[2].sent);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(lock(&asked_for).len(), 2, "nobody is asked for one");
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_a_page_a_run_is_as_it_was_and_nobody_is_told() {
    let (driver, _handle) = agent("native", 0);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", "exit 0")).await;
    let (asked_for, _ready) = camera(&rig, false);
    rig.manager
        .run_chat_checks(&chat, None, Asker::Person)
        .await
        .expect("run");
    let run = runs(&rig, &chat, 1).await.remove(0);
    eventually("it is asked for a picture", || lock(&asked_for).len() == 1).await;
    let mut changes = rig.manager.checks_changes();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(changes.try_recv().is_err());
    let after = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!((after.state, after.picture), (CheckState::Passed, None));
    let missing = rig.manager.checks_picture(&run.id).await;
    assert!(missing.is_err());
    // A run from the project's page belongs to no chat, and so to no browser.
    rig.manager
        .run_project_checks(&project, None, None, Asker::Person)
        .await
        .expect("run");
    let deadline = tokio::time::Instant::now() + PATIENCE;
    while rig
        .manager
        .project_checks(&project)
        .await
        .expect("page")
        .run
        .is_none_or(|run| run.state.open())
    {
        assert!(tokio::time::Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(lock(&asked_for).len(), 1);
    close(&rig).await;
}

/// A chat in a worktree of its own serves its page at its own port, where Run starts it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_page_a_worktree_s_run_command_serves_is_looked_for_at_its_port() {
    let (direct, _direct) = agent("direct", 0);
    let (driver, _handle) = agent("worktree", 0);
    let rig = bench(vec![direct, driver], Knobs::STANDARD).await;
    let first = chat(&rig).await;
    let project = project_of(&rig, &first).await;
    let folder_id = add(&rig, &project, check("Tests", "exit 0")).await.checks[0]
        .folder_id
        .clone();
    let preview = rig
        .manager
        .worktree_chat_preview(WorktreeChatInput {
            folder_id,
            agent_id: "mock".into(),
            start_branch: None,
            branch: None,
            title: None,
            bring_changes: false,
            run_setup: false,
            from_remote: false,
        })
        .await
        .expect("preview");
    let WorktreeChatPreview::Worktree { plan } = preview else {
        panic!("a repository");
    };
    let made = rig
        .manager
        .worktree_chat_apply(&plan.token)
        .await
        .expect("the worktree")
        .chat
        .chat;
    status(&rig, &made.id, SessionStatus::Ready).await;
    let (asked_for, _ready) = camera(&rig, false);
    let checked = async |count: usize| {
        rig.manager
            .run_chat_checks(&made.id, None, Asker::Person)
            .await
            .expect("run");
        runs(&rig, &made.id, count).await;
        eventually("it is asked for a picture", || {
            lock(&asked_for).len() == count
        })
        .await;
    };
    checked(1).await;
    let setup = rig.manager.worktree_setup(&made.id).await.expect("setup");
    rig.manager
        .worktree_setup_save(
            &made.id,
            WorktreeSetupInput {
                run: Some(SetupCommand {
                    program: "node".into(),
                    args: vec!["server.js".into()],
                }),
                ..setup.input
            },
        )
        .await
        .expect("a Run command");
    let port = rig
        .manager
        .worktree_run(&made.id)
        .await
        .expect("run")
        .expect("a worktree")
        .port;
    checked(2).await;
    let asked_for = lock(&asked_for).clone();
    assert_eq!(
        asked_for,
        [
            (made.id.clone(), None),
            (made.id.clone(), Some(format!("http://localhost:{port}")))
        ],
        "only where a Run command is saved"
    );
    close(&rig).await;
}
