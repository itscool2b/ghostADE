//! Chats without a folder, from a page, a phone and a bot (`src/loose.rs`).
use super::*;

/// The id such chats are listed and started under.
const CHATS: &str = ghost_remote::loose::CHATS;

/// A chat without a folder as the app lists it: in a project of its own, which it leaves out.
pub(super) fn chat_without_a_folder(id: &str, status: SessionStatus) -> WorkspaceChat {
    let mut made = chat(id, status);
    made.project_id = format!("hidden-{id}");
    made.folder_id = Some(format!("hidden-folder-{id}"));
    made.chat.folder = "/home/ghost/2026-12-30-b2c4".into();
    made.chat.updated_at = now_ms();
    made.marks.loose = true;
    made
}

fn list(rig: &Rig, id: &str) {
    rig.app.listed.lock().expect("listed").push((
        chat_without_a_folder(id, SessionStatus::Ready),
        Some(Vec::new()),
    ));
}

fn answered(rig: &Rig) -> Vec<String> {
    rig.app.answered.lock().expect("answered").clone()
}

/// The last message the app was sent, and the chat it went to.
fn sent(rig: &Rig) -> (String, String) {
    rig.app
        .sent
        .lock()
        .expect("sent")
        .last()
        .cloned()
        .expect("a message")
}

/// A page files every chat under a project and starts new ones in a project's folder, so it is
/// given one more project for them, before there is any, and never sees the ones that hold them.
#[tokio::test]
async fn a_page_finds_them_in_one_project_and_starts_them_there() {
    let rig = rig().await;
    let mut relay = online(&rig).await;
    let (mut page, _, _) = pair(&rig, &mut relay, "aaaaaaaaaaaaaaaa").await;
    let projects = |overview: &Value| {
        overview["data"]["projects"]
            .as_array()
            .expect("projects")
            .iter()
            .map(|project| {
                format!(
                    "{} {} {}",
                    project["id"].as_str().expect("id"),
                    project["name"].as_str().expect("name"),
                    project["folders"][0]["id"].as_str().expect("folder"),
                )
            })
            .collect::<Vec<_>>()
    };
    let before = page.request(&mut relay, json!({ "op": "overview" })).await;
    assert_eq!(
        projects(&before),
        ["p1 app f1".to_owned(), format!("{CHATS} Chats {CHATS}")]
    );
    // What an older phone needs of a folder is there, and no path is.
    let folder = &before["data"]["projects"][1]["folders"][0];
    assert_eq!(folder["project_id"], CHATS);
    assert_eq!(folder["display_name"], "No folder");
    assert_eq!(folder["folder_state"], "ok");
    assert_eq!(folder["kind"], "local");
    assert_eq!(folder["path"], Value::Null);
    list(&rig, "c7");
    list(&rig, "c8");
    let now = page.request(&mut relay, json!({ "op": "overview" })).await;
    assert_eq!(projects(&now).len(), 2, "{now}");
    assert!(!now.to_string().contains("hidden-"), "{now}");
    for (id, project) in [("c1", "p1"), ("c7", CHATS), ("c8", CHATS)] {
        let chat = now["data"]["chats"]
            .as_array()
            .expect("chats")
            .iter()
            .find(|entry| entry["chat"]["id"] == id)
            .expect("the chat");
        assert_eq!(chat["project_id"], project, "{chat}");
        assert!(chat["chat"]["folder"].is_string(), "{chat}");
    }
    // New chat, as a page sends it: the folder it was shown, and the agent it chose or none.
    for (agent, made) in [
        (json!(null), "loose None"),
        (json!("codex"), "loose Some(\"codex\")"),
    ] {
        let started = page
            .request(
                &mut relay,
                json!({ "op": "create", "folder_id": CHATS, "agent_id": agent, "text": "Read this log" }),
            )
            .await;
        assert_eq!(started["ok"], true, "{started}");
        assert_eq!(started["data"]["chat"]["project_id"], CHATS, "{started}");
        assert_eq!(answered(&rig).last().map(String::as_str), Some(made));
        let id = started["data"]["chat"]["chat"]["id"].as_str().expect("id");
        assert_eq!(sent(&rig), (id.to_owned(), "Read this log".to_owned()));
    }
    // A folder of a project is what it was.
    page.request(
        &mut relay,
        json!({ "op": "create", "folder_id": "f1", "agent_id": null, "text": "Hi" }),
    )
    .await;
    assert_eq!(
        answered(&rig).last().map(String::as_str),
        Some("create f1 None")
    );
}

/// The phone files its archived chats the same way, and can hand a task to a chat without a
/// folder. They share no brief, and it is told so instead of being shown somebody else's.
#[tokio::test]
async fn a_phone_finds_the_archived_ones_and_hands_tasks_to_new_ones() {
    let rig = rig().await;
    let mut relay = online(&rig).await;
    let (mut phone, _, _) = pair_app(&rig, &mut relay, "aaaaaaaaaaaaaaaa").await;
    let mut old = chat_without_a_folder("c9", SessionStatus::Stopped);
    old.archived = true;
    rig.app.archived.lock().expect("archived").push(old);
    let archived = phone.request(&mut relay, json!({ "op": "archived" })).await;
    assert_eq!(
        archived["data"]["chats"][0]["project_id"], CHATS,
        "{archived}"
    );
    for op in [
        json!({ "op": "memory", "project_id": CHATS }),
        json!({ "op": "set_memory", "project_id": CHATS, "markdown": "x" }),
    ] {
        let refused = phone.request(&mut relay, op).await;
        assert_eq!(refused["ok"], false, "{refused}");
        assert!(refused.to_string().contains("share no brief"), "{refused}");
    }
    assert!(rig.app.acted.lock().expect("acted").is_empty());
    let task = phone
        .request(
            &mut relay,
            json!({ "op": "task", "goal": "Compare the two logs", "project_id": CHATS, "review": true, "access": "ask" }),
        )
        .await;
    assert_eq!(task["ok"], true, "{task}");
    // There is no branch in an empty folder, and so nothing to review.
    assert_eq!(task["data"]["branch"], Value::Null, "{task}");
    assert_eq!(task["data"]["review_agent"], Value::Null, "{task}");
    assert_eq!(
        answered(&rig).last().map(String::as_str),
        Some("loose None")
    );
    let (chat, brief) = sent(&rig);
    assert_eq!(task["data"]["chat_id"], chat);
    assert!(
        brief.starts_with("Compare the two logs\n\n---\n"),
        "{brief}"
    );
    assert!(brief.contains("empty folder that Ghost made"), "{brief}");
    assert!(
        rig.app
            .acted
            .lock()
            .expect("acted")
            .contains(&Action::SetAccess {
                chat_id: chat,
                access: "ask".into()
            })
    );
}

/// Where there is no project at all a bot's task gets a chat without a folder. Where there is
/// one the rule is what it was: such a chat never decides where a task goes.
#[tokio::test]
async fn a_bots_task_goes_to_one_only_where_there_is_no_project() {
    let rig = rig().await;
    let mut relay = online(&rig).await;
    let made = rig
        .service
        .create_bot("Grok Bot", ghost_remote::bot::Rights::CHATS)
        .expect("bot");
    relay.next().await;
    let (bot, token) = made
        .url
        .rsplit_once('/')
        .and_then(|(_, reference)| reference.split_once('.'))
        .map(|(bot, token)| (bot.to_owned(), token.to_owned()))
        .expect("id.token");
    let mut said = async |tool: &str, args: Value| {
        relay
            .send(format!(
                "b{}",
                json!({ "rid": "r1", "bot": bot, "token": token, "tool": tool, "args": args })
            ))
            .await;
        let answer: Value =
            serde_json::from_str(relay.next().await.strip_prefix('b').expect("answer"))
                .expect("json");
        assert_eq!(answer["error"], false, "{answer}");
        answer["text"].as_str().expect("text").to_owned()
    };
    // A real task creation registers the chat before its scoped answer is released.
    rig.app.keeps.store(true, Ordering::Relaxed);
    // The one that went on last is without a folder.
    list(&rig, "c7");
    let task = json!({ "goal": "Compare the two logs" });
    let started = said("task", task.clone()).await;
    assert!(
        started.starts_with("Started task c2 in app with"),
        "{started}"
    );
    let projects = said("projects", json!({})).await;
    assert!(projects.starts_with("Project p1 \"app\""), "{projects}");
    let chats = said("chats", json!({})).await;
    assert!(chats.contains("| no project | Claude Code"), "{chats}");
    for text in [&projects, &chats] {
        assert!(!text.contains("hidden-") && !text.contains(CHATS), "{text}");
    }

    rig.app.no_projects.store(true, Ordering::Relaxed);
    let projects = said("projects", json!({})).await;
    assert!(
        projects.starts_with(
            "There are no projects yet. A task without a project gets a chat without a folder."
        ),
        "{projects}"
    );
    let mut task = task;
    task["once"] = json!("no-project");
    let started = said("task", task).await;
    assert!(
        started.contains(
            " in a chat without a folder with Claude Code. Its files go in a new folder Ghost made for it on the computer. No review: there is no branch to read."
        ),
        "{started}"
    );
    assert_eq!(
        answered(&rig).last().map(String::as_str),
        Some("loose None")
    );
    assert!(sent(&rig).1.contains("empty folder that Ghost made"));
    // A link that may not approve gets a chat that asks first, there as anywhere.
    assert!(matches!(
        rig.app.acted.lock().expect("acted").last(),
        Some(Action::SetAccess { access, .. }) if access == "auto_edit" || access == "ask"
    ));
    let queued = said(
        "task",
        json!({ "goal": "Compare the two logs", "when": "tonight" }),
    )
    .await;
    assert!(
        queued.contains("\"Compare the two logs\" in a chat without a folder. Ghost starts it"),
        "{queued}"
    );
    assert!(!queued.contains("its own branch"), "{queued}");
}
