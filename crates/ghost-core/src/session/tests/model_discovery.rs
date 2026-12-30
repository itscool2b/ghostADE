//! Discovery can read the list without a conversation only on protocols that support it.
use super::*;
use ghost_process::testing::FakeLine;
use serde_json::{Value, json};

fn catalog_rig(id: &str) -> Rig {
    rig_with_spec(
        ghost_drivers::testing::ScriptedDriverFactory::new(vec![]),
        WriterConfig::STANDARD,
        Knobs::STANDARD,
        ghost_agents::get(id).unwrap().clone(),
    )
}

async fn start(id: &'static str) -> (Rig, FakeAgentEnd, tokio::task::JoinHandle<()>) {
    let mut rig = catalog_rig(id);
    let manager = rig.manager.clone();
    let read = tokio::spawn(async move {
        tokio::join!(manager.ensure_models(id), manager.ensure_models(id));
    });
    let agent = tokio::time::timeout(Duration::from_secs(2), rig._ends.recv())
        .await
        .unwrap()
        .unwrap();
    (rig, agent, read)
}

async fn query(agent: &mut FakeAgentEnd) -> Value {
    let line = tokio::time::timeout(Duration::from_secs(2), agent.from_client.recv())
        .await
        .unwrap()
        .unwrap();
    serde_json::from_str(&line).unwrap()
}

fn reply(agent: &FakeAgentEnd, value: Value) {
    agent
        .to_client
        .send(FakeLine::Line(value.to_string()))
        .unwrap();
}

#[tokio::test]
async fn terminal_only_users_get_current_claude_choices_without_a_chat_or_prompt() {
    let (rig, mut agent, read) = start("claude").await;
    assert_ne!(agent.spec.folder, rig.folder);
    for flag in [
        "--safe-mode",
        "--no-session-persistence",
        "--strict-mcp-config",
    ] {
        assert!(agent.spec.launch.args.contains(&flag.into()));
    }
    let request = query(&mut agent).await;
    assert_eq!(request["request"]["subtype"], "initialize");
    agent.to_client.send(FakeLine::Line(json!({
        "type":"control_response","response":{
            "request_id":request["request_id"], "subtype":"success",
            "response":{"models":[
                {"value":"default","displayName":"Default","supportsEffort":true,"supportedEffortLevels":["high"]},
                {"value":"opus","displayName":"Opus 5.6","supportsEffort":true,"supportedEffortLevels":["max"]}
            ]}
        }
    }).to_string())).unwrap();
    // The model of the person's own Claude settings, which the list says nothing of.
    let context = query(&mut agent).await;
    assert_eq!(context["request"]["subtype"], "get_context_usage");
    reply(
        &agent,
        json!({
            "type":"control_response","response":{
                "request_id":context["request_id"], "subtype":"success","response":{"model":"opus"}
            }
        }),
    );
    assert!(agent.from_client.recv().await.is_none(), "no prompt");
    read.await.unwrap();
    assert_eq!(rig.manager.reported_models("claude")[1].name, "Opus 5.6");
    assert_eq!(
        rig.manager.reported_thinking("claude", None)[1].value,
        "max"
    );
    rig.manager.ensure_models("claude").await;
    assert_eq!(rig.spawner.controls().len(), 1);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn codex_reads_all_pages_or_none_and_never_starts_a_thread() {
    for repeated in [false, true] {
        let (rig, mut agent, read) = start("codex").await;
        let init = query(&mut agent).await;
        assert_eq!(init["method"], "initialize");
        reply(
            &agent,
            json!({"id":init["id"],"result":{"userAgent":"codex"}}),
        );
        assert_eq!(query(&mut agent).await["method"], "initialized");
        for id in ["first", "last"] {
            let page = query(&mut agent).await;
            assert_eq!(page["method"], "model/list");
            assert_eq!(page["params"]["includeHidden"], false);
            if id == "last" {
                assert_eq!(page["params"]["cursor"], "next");
            }
            let next = (id == "first" || repeated).then_some("next");
            reply(
                &agent,
                json!({"id":page["id"],"result":{"nextCursor":next,"data":[{
                    "id":id,"model":id,"displayName":id,"isDefault":id == "last",
                    "defaultReasoningEffort":"high","supportedReasoningEfforts":[{"reasoningEffort":"high","description":"High"}]
                }]}}),
            );
        }
        if !repeated {
            // One of the person's own Codex settings, which is not the list's.
            let config = query(&mut agent).await;
            assert_eq!(config["method"], "config/read");
            reply(
                &agent,
                json!({"id":config["id"],"result":{"config":{"model":"first"}}}),
            );
            // Whether it can plan, which is the same in every chat.
            let modes = query(&mut agent).await;
            assert_eq!(modes["method"], "collaborationMode/list");
            reply(
                &agent,
                json!({"id":modes["id"],"result":{"data":[{"mode":"plan"},{"mode":"default"}]}}),
            );
        }
        assert!(agent.from_client.recv().await.is_none());
        read.await.unwrap();
        let models = rig.manager.reported_models("codex");
        if repeated {
            assert!(models.is_empty());
            rig.manager.ensure_models("codex").await;
            assert_eq!(rig.spawner.controls().len(), 1);
        } else {
            assert_eq!(models.len(), 2);
            assert_eq!(models[1].value, "last");
            let shared = rig.manager.shared();
            let catalog = shared.catalogs.get("codex").expect("a catalog");
            assert_eq!(catalog.default_model(), Some("first"));
            assert!(catalog.control(ghost_drivers::controls::WORKFLOW).is_some());
            assert_eq!(
                rig.manager.reported_thinking("codex", None)[1].value,
                "high"
            );
        }
        rig.manager.shutdown_all(Duration::from_secs(5)).await;
    }
}

#[tokio::test]
async fn pi_uses_only_metadata_and_the_drivers_model_ids() {
    let (rig, mut agent, read) = start("pi").await;
    for flag in ["--no-session", "--no-extensions", "--no-tools"] {
        assert!(agent.spec.launch.args.contains(&flag.into()));
    }
    let model = json!({"provider":"local","id":"test","name":"Test"});
    for (command, data) in [
        ("get_state", json!({"model":model,"thinkingLevel":"low"})),
        ("get_available_models", json!({"models":[model]})),
        (
            "get_available_thinking_levels",
            json!({"levels":["low","high"]}),
        ),
    ] {
        let request = query(&mut agent).await;
        assert_eq!(request["type"], command);
        reply(
            &agent,
            json!({"type":"response","id":request["id"],"command":command,"success":true,"data":data}),
        );
    }
    assert!(agent.from_client.recv().await.is_none());
    read.await.unwrap();
    let models = rig.manager.reported_models("pi");
    assert_eq!(models[0].name, "Test");
    assert!(models[0].value.starts_with("pi-model-"));
    assert_eq!(
        rig.manager.reported_thinking("pi", Some(&models[0].value))[1].value,
        "high"
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn discovery_ignores_unrelated_replies_and_never_opens_an_acp_session() {
    let (rig, mut agent, read) = start("claude").await;
    query(&mut agent).await;
    reply(
        &agent,
        json!({"type":"control_response","response":{
            "request_id":"another","subtype":"success","response":{"models":[{"value":"wrong"}]}
        }}),
    );
    read.await.unwrap();
    assert!(rig.manager.reported_models("claude").is_empty());
    assert_eq!(rig.spawner.controls().len(), 1);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;

    let rig = catalog_rig("hermes");
    rig.manager.ensure_models("hermes").await;
    assert!(rig.spawner.controls().is_empty());
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}
