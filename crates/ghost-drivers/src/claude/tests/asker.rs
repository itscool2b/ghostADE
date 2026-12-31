//! A side chat's lock in Claude Code: the exact arguments it is started with, and what happens
//! when the session says that it did not hold (docs/side-chat.md).
use super::*;
use ghost_process::testing::FakeCall;
use ghost_protocol::session::ConfigValue;
use tokio::sync::oneshot;

const SOURCE: &str = "019a0000-0000-7000-8000-000000000009";
const COPY: &str = "019a0000-0000-7000-8000-000000000007";

fn asker(fork: bool) -> SessionSetup {
    let mut settings = setup();
    settings.native_start = NativeStartOptions {
        read_only: true,
        fork,
        new_session_id: Some(COPY.into()),
        ..Default::default()
    };
    if fork {
        settings.resume = Some(SOURCE.into());
    }
    settings
}

/// Answers `initialize` as Claude Code does for an asker and waits until it is ready.
async fn ready(h: &mut Harness) -> crate::driver::ReadyInfo {
    let init = h.wire().await;
    assert_eq!(init["request"]["subtype"], "initialize");
    h.send(json!({"type":"control_response","response":{"subtype":"success","request_id":init["request_id"],
        "response":{"claude_code_version":"2.1.358","current_permission_mode":"dontAsk","session_state":"idle",
            "models":[{"value":"haiku","displayName":"Haiku","supportedEffortLevels":["low","high"]}],"commands":[]}}})).await;
    let info = loop {
        match h.event().await {
            DriverEvent::Ready(info) => break info,
            // There is no access to show, so none is ever offered or reported.
            DriverEvent::Autonomy(state) => panic!("an asker reports no access: {state:?}"),
            DriverEvent::Options(options) => assert!(
                options
                    .iter()
                    .all(|option| option.id != crate::controls::ACCESS
                        && option.id != crate::controls::WORKFLOW)
            ),
            _ => {}
        }
    };
    for _ in 0..2 {
        let frame = h.wire_raw().await;
        h.reply_telemetry(&frame).await;
    }
    info
}

fn lock_held() -> Value {
    json!({"type":"system","subtype":"init","session_id":COPY,"tools":["Glob","Grep","Read"],
        "mcp_servers":[],"permissionMode":"dontAsk","model":"claude-haiku-4-5"})
}

const SECRET: &str = "an answer nobody may read";

fn answers() -> [Value; 4] {
    [
        json!({"type":"assistant","session_id":COPY,"message":{"id":"m","role":"assistant","content":[{"type":"text","text":SECRET}]}}),
        json!({"type":"stream_event","session_id":COPY,"event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":SECRET}}}),
        json!({"type":"user","session_id":COPY,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":SECRET}]}}),
        json!({"type":"result","subtype":"success","session_id":COPY,"user_message_uuid":"t1","terminal_reason":"completed","result":SECRET,"usage":{}}),
    ]
}

/// The session is stopped at once, tells why, and nothing of its answer is seen.
async fn stopped(mut h: Harness, why: &str) -> String {
    let mut told = String::new();
    while let Some(event) = h.events.recv().await {
        assert!(!format!("{event:?}").contains(SECRET), "{why}: {event:?}");
        assert!(
            !matches!(event, DriverEvent::TurnEnded { .. }),
            "{why}: the question seemed answered"
        );
        if let DriverEvent::Event {
            event: GhostEvent::Error { message, .. },
            ..
        } = &event
        {
            told.clone_from(message);
        }
    }
    assert!(matches!(h.run.await.unwrap(), DriverExit::Crashed { .. }));
    assert_eq!(
        h.spawner.controls()[0].calls().first(),
        Some(&FakeCall::Shutdown(crate::asker::STOP_NOW)),
        "{why}"
    );
    assert!(told.contains("did not keep to reading"), "{why}: {told}");
    told
}

/// Claude Code that answers without having said what it has: whatever the answer is made of, the
/// session is stopped. The next question needs the proof as much as the first.
pub(crate) async fn silence_is_a_no() {
    for later in [false, true] {
        for answer in answers() {
            let mut h = Harness::start_with(asker(true)).await;
            ready(&mut h).await;
            h.prompt();
            assert_eq!(h.wire().await["type"], "user");
            if later {
                h.send(lock_held()).await;
                h.send(json!({"type":"result","subtype":"success","session_id":COPY,"user_message_uuid":"t1","terminal_reason":"completed","usage":{}})).await;
                while !matches!(h.event().await, DriverEvent::TurnEnded { .. }) {}
                h.tx.send(DriverCommand::Prompt {
                    speed: crate::driver::PromptSpeed::Chosen,
                    turn: TurnRef {
                        turn_id: "t2".into(),
                    },
                    parts: vec![PromptPart::Text {
                        text: "again".into(),
                    }],
                })
                .unwrap();
                assert_eq!(h.wire().await["type"], "user");
            }
            h.send(json!({"type":"system","subtype":"session_state_changed","state":"running"}))
                .await;
            h.send(answer.clone()).await;
            let why = format!("later {later}, {}", answer["type"]);
            assert!(stopped(h, &why).await.contains("without saying"), "{why}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn an_answer_without_the_proof_is_never_taken_in() {
    silence_is_a_no().await;
}

#[tokio::test(start_paused = true)]
async fn a_mode_that_is_not_the_one_asked_for_never_becomes_ready() {
    let mut h = Harness::start_with(asker(false)).await;
    let init = h.wire().await;
    h.send(json!({"type":"control_response","response":{"subtype":"success","request_id":init["request_id"],
        "response":{"claude_code_version":"9.0.0","current_permission_mode":"acceptEdits","session_state":"idle","models":[],"commands":[]}}})).await;
    while let Some(event) = h.events.recv().await {
        assert!(!matches!(event, DriverEvent::Ready(_)));
    }
    let DriverExit::StartFailed(error) = h.run.await.unwrap() else {
        panic!("it became ready");
    };
    assert!(error.message.contains("acceptEdits"), "{}", error.message);
}

#[tokio::test(start_paused = true)]
async fn an_asker_is_started_with_the_lock_and_no_way_around_it() {
    for fork in [true, false] {
        let mut settings = asker(fork);
        settings.launch.args = vec!["-p".into()];
        settings.desired.insert(
            "model".into(),
            ConfigValue::Choice {
                value: "haiku".into(),
            },
        );
        settings.add_dirs = vec!["/also".into()];
        let mut h = Harness::start_with(settings).await;
        let args: Vec<String> = h
            .end
            .spec
            .launch
            .args
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let mut wanted = vec![
            "-p",
            "--permission-mode",
            "dontAsk",
            "--restricted",
            "--tools=Read,Grep,Glob",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--no-session-persistence",
        ];
        if fork {
            wanted.extend([
                "--resume=019a0000-0000-7000-8000-000000000009",
                "--fork-session",
            ]);
        }
        wanted.extend([
            "--session-id=019a0000-0000-7000-8000-000000000007",
            "--model=haiku",
            "--add-dir",
            "/also",
        ]);
        // The whole list, so that nothing joins it unseen: not the switch that would allow
        // skipping permissions, and no `--mcp-config`.
        assert_eq!(args, wanted);
        let vars = &h.end.spec.launch.set_env;
        assert!(
            vars.iter()
                .any(|(key, value)| key == "CLAUDE_CODE_DISABLE_AUTO_MEMORY" && value == "1")
        );
        assert!(
            !vars
                .iter()
                .any(|(key, _)| key == "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING")
        );
        let info = ready(&mut h).await;
        assert!(info.capabilities.autonomy_levels.is_empty());
        assert!(!info.capabilities.permissions && !info.capabilities.fork);
        assert!(info.capabilities.set_model && info.capabilities.set_effort);
        h.stop().await;
    }
}

/// Without tools: asked for none, it must name none. The three an asker may otherwise have stop it
/// like any other, before anything it says is taken in.
pub(crate) async fn a_tool_is_a_no() {
    let bare = || {
        let mut settings = asker(false);
        settings.native_start.no_tools = true;
        settings
    };
    for tools in [
        json!([]),
        json!(["Read"]),
        json!(["Glob", "Grep", "Read"]),
        json!(["Bash"]),
        Value::Null,
    ] {
        let mut h = Harness::start_with(bare()).await;
        let args = &h.end.spec.launch.args;
        assert!(args.iter().any(|arg| arg == "--tools="), "{args:?}");
        assert!(args.iter().any(|arg| arg == "--restricted"));
        ready(&mut h).await;
        h.prompt();
        assert_eq!(h.wire().await["type"], "user");
        let mut init = lock_held();
        init["tools"] = tools.clone();
        h.send(init).await;
        for answer in answers() {
            h.send(answer).await;
        }
        if tools != json!([]) {
            stopped(h, &tools.to_string()).await;
            continue;
        }
        let mut said = false;
        loop {
            let event = h.event().await;
            said |= format!("{event:?}").contains(SECRET);
            if let DriverEvent::TurnEnded { stop_reason, .. } = event {
                assert_eq!(stop_reason, StopReason::EndTurn);
                break;
            }
        }
        assert!(said, "its answer is taken in");
        h.stop().await;
    }
}

#[tokio::test(start_paused = true)]
async fn an_ordinary_chat_is_started_as_before() {
    let mut h = Harness::start().await;
    let args: Vec<_> = h.end.spec.launch.args.clone();
    for word in [
        "--restricted",
        "--tools=Read,Grep,Glob",
        "--strict-mcp-config",
        "--no-session-persistence",
    ] {
        assert!(!args.iter().any(|arg| arg == word), "{word}");
    }
    h.ready().await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_session_that_holds_the_lock_answers() {
    let mut h = Harness::start_with(asker(true)).await;
    ready(&mut h).await;
    h.prompt();
    assert_eq!(h.wire().await["type"], "user");
    h.send(lock_held()).await;
    h.send(json!({"type":"result","subtype":"success","session_id":COPY,"user_message_uuid":"t1","terminal_reason":"completed","usage":{}})).await;
    loop {
        if let DriverEvent::TurnEnded { stop_reason, .. } = h.event().await {
            assert_eq!(stop_reason, StopReason::EndTurn);
            break;
        }
    }
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_session_that_has_more_than_reading_is_stopped_before_it_answers() {
    for change in [
        json!({"tools":["Glob","Grep","Read","Write"]}),
        json!({"tools":null}),
        json!({"mcp_servers":[{"name":"own","status":"connected"}]}),
        json!({"mcp_servers":null}),
        json!({"permissionMode":"acceptEdits"}),
        json!({"permissionMode":null}),
    ] {
        let mut h = Harness::start_with(asker(true)).await;
        ready(&mut h).await;
        h.prompt();
        assert_eq!(h.wire().await["type"], "user");
        let mut init = lock_held();
        for (key, value) in change.as_object().unwrap() {
            init[key] = value.clone();
        }
        h.send(init).await;
        for answer in answers() {
            h.send(answer).await;
        }
        stopped(h, &change.to_string()).await;
    }
}

#[tokio::test(start_paused = true)]
async fn whatever_claude_asks_for_is_refused_without_anybody_seeing_it() {
    let mut h = Harness::start_with(asker(true)).await;
    ready(&mut h).await;
    h.prompt();
    assert_eq!(h.wire().await["type"], "user");
    h.send(lock_held()).await;
    for (id, request) in [
        (
            "write",
            json!({"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"/work/a","content":"x"}}),
        ),
        (
            "ask",
            json!({"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[]}}),
        ),
        ("dialog", json!({"subtype":"request_user_dialog"})),
        (
            "form",
            json!({"subtype":"elicitation","mcp_server_name":"own","message":"?"}),
        ),
    ] {
        h.send(json!({"type":"control_request","request_id":id,"request":request}))
            .await;
        let answer = h.wire().await;
        assert_eq!(answer["response"]["request_id"], id);
        let said = &answer["response"]["response"];
        if id == "form" {
            assert_eq!(said["action"], "cancel");
        } else {
            assert_eq!(said["behavior"], "deny", "{id}");
        }
    }
    h.send(json!({"type":"result","subtype":"success","session_id":COPY,"user_message_uuid":"t1","terminal_reason":"completed","usage":{}})).await;
    loop {
        match h.event().await {
            DriverEvent::Permission { .. } | DriverEvent::UiRequest { .. } => {
                panic!("an asker's request reached the person")
            }
            DriverEvent::TurnEnded { .. } => break,
            _ => {}
        }
    }
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn nothing_can_loosen_a_running_asker() {
    let mut settings = asker(true);
    settings.desired.insert(
        "model".into(),
        ConfigValue::Choice {
            value: "haiku".into(),
        },
    );
    let mut h = Harness::start_with(settings).await;
    ready(&mut h).await;
    let (reply, answer) = oneshot::channel();
    h.tx.send(DriverCommand::SetAutonomy {
        autonomy: Autonomy::FullAuto,
        reply,
    })
    .unwrap();
    assert!(answer.await.unwrap().is_err());
    for (id, value) in [
        (crate::controls::ACCESS, "bypassPermissions"),
        (crate::controls::WORKFLOW, "execute"),
    ] {
        let (reply, answer) = oneshot::channel();
        h.tx.send(DriverCommand::SetOption {
            option_id: id.into(),
            value: ConfigValue::Choice {
                value: value.into(),
            },
            reply,
        })
        .unwrap();
        assert!(answer.await.unwrap().is_err(), "{id}");
    }
    // The model and the thinking level are the person's to change, and they are all that reaches
    // Claude.
    let (reply, answer) = oneshot::channel();
    h.tx.send(DriverCommand::SetOption {
        option_id: "effort".into(),
        value: ConfigValue::Choice {
            value: "low".into(),
        },
        reply,
    })
    .unwrap();
    let frame = h.wire().await;
    assert_eq!(frame["request"]["subtype"], "apply_flag_settings");
    h.send(json!({"type":"control_response","response":{"subtype":"success","request_id":frame["request_id"],"response":{}}})).await;
    assert!(answer.await.unwrap().is_ok());
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_start_that_holds_more_than_an_asker_may_have_never_spawns() {
    let mut own_session = asker(true);
    own_session.native_start.fork = false;
    own_session.native_start.new_session_id = None;
    let mut allowed = asker(true);
    allowed.autonomy = Autonomy::FullAuto;
    let mut servers = asker(true);
    servers.mcp_servers = vec![crate::mcp::tests::server()];
    for settings in [own_session, allowed, servers] {
        let (spawner, mut ends) = FakeSpawner::new();
        let (_tx, commands) = mpsc::unbounded_channel();
        let (events, _rx) = event_channel();
        let result = Box::new(ClaudeDriver::new())
            .run(DriverContext {
                commands,
                events,
                spawner: Arc::new(Quiet(spawner)),
                setup: settings,
            })
            .await;
        assert!(matches!(result, DriverExit::StartFailed(_)));
        assert!(ends.try_recv().is_err());
    }
}
