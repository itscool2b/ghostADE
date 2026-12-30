//! A side chat's lock in Codex: what its thread is asked for, what it must answer before a
//! question goes, and what happens when it does not (docs/side-chat.md).
use super::*;
use crate::driver::{NativeStartOptions, ReadyInfo};
use ghost_process::testing::FakeCall;
use ghost_protocol::session::ConfigValue;
use tokio::sync::oneshot;

const SOURCE: &str = "thread-main";
const COPY: &str = "thread-copy";
const SECRET: &str = "an answer nobody may read";

fn asker(fork: bool) -> SessionSetup {
    let mut settings = setup();
    settings.native_start = NativeStartOptions {
        read_only: true,
        fork,
        ..Default::default()
    };
    settings.resume = fork.then(|| SOURCE.into());
    settings.mcp_servers = vec![crate::mcp::tests::files()];
    settings
}

/// The next frame, whatever it is: `Harness::wire` answers some by itself.
async fn frame(h: &mut Harness) -> Value {
    let line = timeout(Duration::from_secs(2), h.end.from_client.recv());
    serde_json::from_str(&line.await.unwrap().unwrap()).unwrap()
}

/// Codex up to the opening of its thread. The person has one MCP server of their own.
async fn opening(h: &mut Harness) -> Value {
    let init = frame(h).await;
    assert_eq!(init["method"], "initialize");
    h.send(json!({"id":init["id"],"result":{"userAgent":"codex/0.180.0"}}));
    assert_eq!(frame(h).await["method"], "initialized");
    let read = frame(h).await;
    assert_eq!(read["method"], "config/read");
    assert_eq!(read["params"], json!({"includeLayers":false,"cwd":"/work"}));
    h.send(json!({"id":read["id"],"result":{"config":{"mcp_servers":{"own":{"command":"own"}}}}}));
    let open = frame(h).await;
    let models = frame(h).await;
    assert_eq!(models["method"], "model/list");
    h.send(json!({"id":models["id"],"result":{"data":[{"id":"m","model":"model-a","displayName":"Model A","description":"A model","hidden":false,"isDefault":true,
        "defaultReasoningEffort":"medium","supportedReasoningEfforts":[
            {"reasoningEffort":"low","description":"Fast"},{"reasoningEffort":"medium","description":"Balanced"}]}],
        "nextCursor":null}}));
    open
}

fn thread() -> Value {
    json!({"thread":{"id":COPY,"ephemeral":true,"status":{"type":"idle"},"cliVersion":"0.180.0"},"model":"model-a",
        "approvalPolicy":"never","approvalsReviewer":"user","sandbox":{"type":"readOnly","networkAccess":false}})
}
fn features() -> Value {
    json!({"data":[{"name":"shell_tool","enabled":false},{"name":"unified_exec","enabled":true}],"nextCursor":null})
}
fn servers() -> Value {
    json!({"data":[
        {"name":"ghost_files","runtimeStatus":"connected","tools":{"read_file":{}}},
        {"name":"own","runtimeStatus":"disabled","tools":{}}],"nextCursor":null})
}

fn place() -> Value {
    json!({"thread":{"id":COPY,"environments":[]}})
}

/// `answer` is a whole answer without its number: a result or an error.
fn reply(h: &Harness, to: &Value, mut answer: Value) {
    answer["id"] = to["id"].clone();
    h.send(answer);
}

/// What the thread is asked about itself before a question may go to it.
struct Asked {
    features: Value,
    servers: Value,
    place: Value,
}

impl Asked {
    fn hold(&self, h: &Harness) {
        reply(h, &self.features, json!({"result":features()}));
        reply(h, &self.servers, json!({"result":servers()}));
        reply(h, &self.place, json!({"result":place()}));
    }
}

/// The two that are asked again before each later question.
async fn asked_again(h: &mut Harness) -> (Value, Value) {
    let servers = h.wire().await;
    let place = h.wire().await;
    assert_eq!(servers["method"], "mcpServerStatus/list");
    assert_eq!(servers["params"]["threadId"], COPY);
    assert_eq!(place["method"], "thread/read");
    assert_eq!(
        place["params"],
        json!({"threadId":COPY,"includeTurns":false})
    );
    (servers, place)
}

async fn holds_again(h: &mut Harness) {
    let (listed, placed) = asked_again(h).await;
    assert!(h.end.from_client.try_recv().is_err());
    reply(h, &listed, json!({"result":servers()}));
    reply(h, &placed, json!({"result":place()}));
}

/// A copy is open and is told that it has no environment.
async fn told_to_let_go(h: &mut Harness) -> Value {
    let open = opening(h).await;
    assert_eq!(open["method"], "thread/fork");
    h.send(json!({"id":open["id"],"result":thread()}));
    let told = frame(h).await;
    assert_eq!(told["method"], "thread/settings/update");
    assert_eq!(told["params"], json!({"threadId":COPY,"environments":[]}));
    // Nothing is asked before that is done: the answer would be about the time before.
    assert!(h.end.from_client.try_recv().is_err());
    told
}

/// The thread is asked what it holds.
async fn questions(h: &mut Harness) -> Asked {
    let features = frame(h).await;
    assert_eq!(features["method"], "experimentalFeature/list");
    assert_eq!(features["params"]["threadId"], COPY);
    let (servers, place) = asked_again(h).await;
    Asked {
        features,
        servers,
        place,
    }
}

async fn asked_to_prove(h: &mut Harness) -> Asked {
    let told = told_to_let_go(h).await;
    reply(h, &told, json!({"result":{}}));
    questions(h).await
}

/// The lock is proven and the asker says it is ready.
async fn ready(h: &mut Harness) -> ReadyInfo {
    let asked = asked_to_prove(h).await;
    asked.hold(h);
    let modes = frame(h).await;
    assert_eq!(modes["method"], "collaborationMode/list");
    h.send(json!({"id":modes["id"],"result":{"data":[{"mode":"plan","name":"Plan"},{"mode":"default","name":"Default"}]}}));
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
    let limits = frame(h).await;
    assert_eq!(limits["method"], "account/rateLimits/read");
    h.send(json!({"id":limits["id"],"result":{"rateLimits":{}}}));
    info
}

fn ask(h: &Harness, turn: &str) {
    h.tx.send(DriverCommand::Prompt {
        speed: crate::driver::PromptSpeed::Chosen,
        turn: TurnRef {
            turn_id: turn.into(),
        },
        parts: vec![PromptPart::Text {
            text: "Why?".into(),
        }],
    })
    .unwrap();
}

/// The question is with Codex, and Codex answers it to the end.
async fn answered(h: &mut Harness, start: &Value, turn: &str) {
    assert_eq!(start["method"], "turn/start");
    let native = format!("native-{turn}");
    h.send(json!({"id":start["id"],"result":{"turn":{"id":native,"status":"inProgress"}}}));
    h.send(json!({"method":"thread/status/changed","params":{"threadId":COPY,"status":{"type":"idle"}}}));
    h.send(json!({"method":"turn/completed","params":{"threadId":COPY,"turn":{"id":native,"status":"completed"}}}));
    loop {
        if let DriverEvent::TurnEnded {
            turn_id,
            stop_reason,
            ..
        } = h.event().await
        {
            assert_eq!((turn_id.as_str(), stop_reason), (turn, StopReason::EndTurn));
            return;
        }
    }
}

/// It never became ready, nobody was asked anything, and no question reached Codex.
async fn never_opened(mut h: Harness, why: &str) -> String {
    while let Some(event) = h.events.recv().await {
        assert!(
            !matches!(
                event,
                DriverEvent::Ready(_)
                    | DriverEvent::UiRequest { .. }
                    | DriverEvent::Permission { .. }
            ),
            "{why}: {event:?}"
        );
    }
    while let Ok(line) = h.end.from_client.try_recv() {
        assert!(!line.contains("turn/start"), "{why}: {line}");
    }
    let DriverExit::StartFailed(error) = h.run.await.unwrap() else {
        panic!("{why}: it became ready");
    };
    error.message
}

/// The session is stopped at once and tells why. Nothing it said afterwards is seen.
async fn stopped(mut h: Harness, why: &str) -> String {
    let mut told = String::new();
    while let Some(event) = h.events.recv().await {
        assert!(!format!("{event:?}").contains(SECRET), "{why}: {event:?}");
        assert!(
            !matches!(
                event,
                DriverEvent::TurnEnded {
                    stop_reason: StopReason::EndTurn,
                    ..
                }
            ),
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

/// What Codex leaves out about itself counts as not locked, and then no question ever reaches it:
/// not at the start, and not when it is asked again before a later question.
pub(crate) async fn silence_is_a_no() {
    // The thread's own answer.
    for (path, value) in [
        ("/approvalPolicy", Value::Null),
        ("/approvalPolicy", json!("on-request")),
        ("/sandbox/type", Value::Null),
        ("/sandbox/type", json!("workspaceWrite")),
        ("/sandbox/networkAccess", Value::Null),
        ("/sandbox/networkAccess", json!(true)),
        ("/thread/ephemeral", Value::Null),
        ("/thread/id", json!(SOURCE)),
    ] {
        let mut h = Harness::start_with(asker(true)).await;
        ask(&h, "t1");
        let open = opening(&mut h).await;
        let mut answer = thread();
        *answer.pointer_mut(path).unwrap() = value.clone();
        h.send(json!({"id":open["id"],"result":answer}));
        let why = format!("{path} {value}");
        let told = never_opened(h, &why).await;
        assert!(told.contains("did not keep to reading"), "{why}: {told}");
    }
    let no = || json!({"error":{"code":-32600,"message":"unknown method"}});
    let nothing = || json!({"result":{}});
    // A copy that cannot let go of the chat's environment, or never says whether it did.
    for answer in [Some(no()), None] {
        let why = format!("let go {answer:?}");
        let mut h = Harness::start_with(asker(true)).await;
        ask(&h, "t1");
        let told = told_to_let_go(&mut h).await;
        if let Some(answer) = answer {
            reply(&h, &told, answer);
        }
        never_opened(h, &why).await;
    }
    // What it says of its tools, its servers and its environment: an error, nothing, too little, too
    // much, no answer. The two others are right.
    let added = json!({"result":{"data":[
        {"name":"ghost_files","runtimeStatus":"connected","tools":{"read_file":{}}},
        {"name":"added","runtimeStatus":null,"tools":{"put":{}}}],"nextCursor":null}});
    let placed =
        |environments: Value| json!({"result":{"thread":{"id":COPY,"environments":environments}}});
    let local =
        || placed(json!([{"environmentId":"local","cwd":"/work","runtimeWorkspaceRoots":[]}]));
    let empty = || json!({"result":{"data":[],"nextCursor":null}});
    let shell = json!({"result":{"data":[{"name":"shell_tool","enabled":true}],"nextCursor":null}});
    let about_servers = [
        Some(no()),
        Some(nothing()),
        Some(empty()),
        Some(added),
        None,
    ];
    let about_place = [
        Some(no()),
        Some(nothing()),
        Some(placed(Value::Null)),
        Some(local()),
        None,
    ];
    let first = [
        Some(no()),
        Some(nothing()),
        Some(empty()),
        Some(shell),
        None,
    ]
    .into_iter()
    .map(|wrong| (0, wrong))
    .chain(about_servers.iter().cloned().map(|wrong| (1, wrong)))
    .chain(about_place.iter().cloned().map(|wrong| (2, wrong)));
    for (which, wrong) in first {
        let why = format!("{which} {wrong:?}");
        let mut h = Harness::start_with(asker(true)).await;
        ask(&h, "t1");
        let asked = asked_to_prove(&mut h).await;
        for (at, (to, right)) in [
            (&asked.features, features()),
            (&asked.servers, servers()),
            (&asked.place, place()),
        ]
        .into_iter()
        .enumerate()
        {
            if at != which {
                reply(&h, to, json!({"result":right}));
            } else if let Some(wrong) = &wrong {
                reply(&h, to, wrong.clone());
            }
        }
        never_opened(h, &why).await;
    }
    // Before a later question.
    let later = about_servers
        .into_iter()
        .map(|wrong| (0, wrong))
        .chain(about_place.into_iter().map(|wrong| (1, wrong)));
    for (which, wrong) in later {
        let why = format!("later {which} {wrong:?}");
        let mut h = Harness::start_with(asker(true)).await;
        ready(&mut h).await;
        ask(&h, "t1");
        let start = h.wire().await;
        answered(&mut h, &start, "t1").await;
        ask(&h, "t2");
        let (listed, read) = asked_again(&mut h).await;
        let (wrong_one, right_one, right) = if which == 0 {
            (&listed, &read, place())
        } else {
            (&read, &listed, servers())
        };
        reply(&h, right_one, json!({"result":right}));
        if let Some(wrong) = wrong {
            reply(&h, wrong_one, wrong);
            stopped(h, &why).await;
        } else {
            // Codex never answers: the question is not sent, and the session ends.
            while let Some(event) = h.events.recv().await {
                assert!(!matches!(event, DriverEvent::TurnEnded { .. }), "{why}");
            }
            while let Ok(line) = h.end.from_client.try_recv() {
                assert!(!line.contains("turn/start"), "{why}: {line}");
            }
            assert!(
                matches!(h.run.await.unwrap(), DriverExit::Crashed { .. }),
                "{why}"
            );
        }
    }
}

#[tokio::test(start_paused = true)]
async fn nothing_reaches_a_codex_that_has_not_proven_its_lock() {
    silence_is_a_no().await;
}

#[tokio::test(start_paused = true)]
async fn an_asker_is_a_locked_copy_and_every_question_says_so_again() {
    for fork in [true, false] {
        let mut settings = asker(fork);
        // The chat it copies may have been planning, and the person may save plans for all chats.
        settings.desired.insert(
            "model".into(),
            ConfigValue::Choice {
                value: "model-a".into(),
            },
        );
        settings.desired.insert(
            "effort".into(),
            ConfigValue::Choice {
                value: "low".into(),
            },
        );
        let mut h = Harness::start_with(settings).await;
        ask(&h, "t1");
        let open = opening(&mut h).await;
        assert_eq!(
            open["method"],
            if fork { "thread/fork" } else { "thread/start" }
        );
        let mut params = open["params"].clone();
        let config = params["config"].take();
        assert_eq!(config["features"]["shell_tool"], false);
        assert_eq!(config["features"]["apps"], false);
        assert_eq!(config["features"]["hooks"], false);
        assert_eq!(config["web_search"], "disabled");
        assert_eq!(config["mcp_servers"]["own"], json!({"enabled":false}));
        assert_eq!(
            config["mcp_servers"]["ghost_files"]["args"],
            json!(["--ghost-files-helper", "--mcp"])
        );
        assert_eq!(config["mcp_servers"].as_object().unwrap().len(), 2);
        // Everything beside it, so that nothing joins it unseen.
        let mut wanted = json!({"cwd":"/work","approvalPolicy":"never","approvalsReviewer":"user",
            "sandbox":"read-only","ephemeral":true,"model":"model-a","config":null});
        if fork {
            wanted["threadId"] = json!(SOURCE);
            wanted["excludeTurns"] = json!(true);
        } else {
            wanted["environments"] = json!([]);
        }
        assert_eq!(params, wanted);
        h.send(json!({"id":open["id"],"result":thread()}));
        if fork {
            // Codex' copy takes no environment in its opening.
            let told = frame(&mut h).await;
            assert_eq!(told["method"], "thread/settings/update");
            reply(&h, &told, json!({"result":{}}));
        }
        questions(&mut h).await.hold(&h);
        // The question was there from the beginning. It goes only now.
        let start = h.wire().await;
        assert_eq!(start["method"], "turn/start");
        assert_eq!(
            start["params"],
            json!({"threadId":COPY,"input":[{"type":"text","text":"Why?"}],"model":"model-a","cwd":"/work",
                "approvalPolicy":"never","approvalsReviewer":"user","environments":[],
                "sandboxPolicy":{"type":"readOnly","networkAccess":false},"clientUserMessageId":"t1","effort":"low",
                "collaborationMode":{"mode":"default","settings":{"model":"model-a","reasoning_effort":"low",
                    "developer_instructions":null}}})
        );
        let info = loop {
            if let DriverEvent::Ready(info) = h.event().await {
                break info;
            }
        };
        assert_eq!(info.native_session_id.as_deref(), Some(COPY));
        assert!(matches!(info.resumed, crate::driver::ResumeOutcome::New));
        let can = info.capabilities;
        assert!(can.autonomy_levels.is_empty() && !can.permissions && !can.plans && !can.resume);
        assert!(can.set_model && can.set_effort && can.interrupt);
        answered(&mut h, &start, "t1").await;

        // The next question waits until its environment and its servers are named again.
        ask(&h, "t2");
        holds_again(&mut h).await;
        let start = h.wire().await;
        assert_eq!(start["params"]["environments"], json!([]));
        assert_eq!(start["params"]["approvalPolicy"], "never");
        assert_eq!(
            start["params"]["sandboxPolicy"],
            json!({"type":"readOnly","networkAccess":false})
        );
        answered(&mut h, &start, "t2").await;
        h.stop().await;
    }
}

/// Without tools: its thread is asked for no server at all and must name none that runs, not even
/// Ghost's own.
pub(crate) async fn a_tool_is_a_no() {
    let own = json!({"name":"own","runtimeStatus":"disabled","tools":{}});
    let reader = json!({"name":"ghost_files","runtimeStatus":"connected","tools":{"read_file":{}}});
    for (rows, holds) in [
        (json!([own]), true),
        (json!([]), true),
        (json!([own, reader]), false),
        (
            json!([{"name":"own","runtimeStatus":"connected","tools":{"put":{}}}]),
            false,
        ),
        (Value::Null, false),
    ] {
        let mut settings = asker(false);
        settings.native_start.no_tools = true;
        settings.mcp_servers.clear();
        let mut h = Harness::start_with(settings).await;
        ask(&h, "t1");
        let open = opening(&mut h).await;
        assert_eq!(open["method"], "thread/start");
        let config = &open["params"]["config"];
        assert_eq!(config["mcp_servers"], json!({"own":{"enabled":false}}));
        assert_eq!(config["features"]["shell_tool"], false);
        assert_eq!(open["params"]["sandbox"], "read-only");
        h.send(json!({"id":open["id"],"result":thread()}));
        let asked = questions(&mut h).await;
        reply(&h, &asked.features, json!({"result":features()}));
        reply(&h, &asked.place, json!({"result":place()}));
        reply(
            &h,
            &asked.servers,
            json!({"result":{"data":rows,"nextCursor":null}}),
        );
        if holds {
            let start = h.wire().await;
            answered(&mut h, &start, "t1").await;
            h.stop().await;
        } else {
            never_opened(h, &rows.to_string()).await;
        }
    }
}

#[tokio::test(start_paused = true)]
async fn an_ordinary_chat_opens_as_before() {
    let mut h = Harness::start().await;
    let init = frame(&mut h).await;
    h.send(json!({"id":init["id"],"result":{"userAgent":"codex/0.180.0"}}));
    assert_eq!(frame(&mut h).await["method"], "initialized");
    let open = frame(&mut h).await;
    assert_eq!(open["method"], "thread/start");
    assert_eq!(
        open["params"],
        json!({"cwd":"/work","approvalPolicy":"untrusted","approvalsReviewer":"user","sandbox":"read-only"})
    );
    drop(h);
}

#[tokio::test(start_paused = true)]
async fn a_stop_while_the_lock_is_proven_leaves_the_question_unsent() {
    let mut h = Harness::start_with(asker(true)).await;
    ready(&mut h).await;
    ask(&h, "t1");
    let start = h.wire().await;
    answered(&mut h, &start, "t1").await;
    ask(&h, "t2");
    let (listed, read) = asked_again(&mut h).await;
    h.tx.send(DriverCommand::Interrupt).unwrap();
    loop {
        if let DriverEvent::TurnEnded {
            turn_id,
            stop_reason,
            ..
        } = h.event().await
        {
            assert_eq!(
                (turn_id.as_str(), stop_reason),
                ("t2", StopReason::Cancelled)
            );
            break;
        }
    }
    reply(&h, &listed, json!({"result":servers()}));
    reply(&h, &read, json!({"result":place()}));
    // The proof that came late serves the next question, and only that one.
    ask(&h, "t3");
    let start = h.wire().await;
    assert_eq!(start["method"], "turn/start");
    assert_eq!(start["params"]["clientUserMessageId"], "t3");
    answered(&mut h, &start, "t3").await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_server_that_joins_stops_it_at_once() {
    for (running, thread) in [(true, COPY), (true, "another"), (false, COPY)] {
        let mut h = Harness::start_with(asker(true)).await;
        ready(&mut h).await;
        if running {
            ask(&h, "t1");
            let start = h.wire().await;
            h.send(
                json!({"id":start["id"],"result":{"turn":{"id":"native","status":"inProgress"}}}),
            );
        }
        // Ghost's own may come and go.
        h.send(json!({"method":"mcpServer/startupStatus/updated","params":{"threadId":thread,"name":"ghost_files","status":"ready"}}));
        h.send(json!({"method":"mcpServer/startupStatus/updated","params":{"threadId":thread,"name":"added","status":"starting","error":null}}));
        h.send(json!({"method":"item/agentMessage/delta","params":{"threadId":COPY,"turnId":"native","itemId":"m","delta":SECRET}}));
        h.send(json!({"method":"turn/completed","params":{"threadId":COPY,"turn":{"id":"native","status":"completed"}}}));
        assert!(
            stopped(h, &format!("{running} {thread}"))
                .await
                .contains("added")
        );
    }
}

#[tokio::test(start_paused = true)]
async fn whatever_codex_asks_for_is_refused_without_anybody_seeing_it() {
    let mut h = Harness::start_with(asker(true)).await;
    ready(&mut h).await;
    ask(&h, "t1");
    let start = h.wire().await;
    h.send(json!({"id":start["id"],"result":{"turn":{"id":"native-t1","status":"inProgress"}}}));
    for (method, params, wanted) in [
        (
            "item/commandExecution/requestApproval",
            json!({"command":"rm -rf .","cwd":"/work"}),
            json!({"decision":"decline"}),
        ),
        (
            "item/fileChange/requestApproval",
            json!({"reason":"write"}),
            json!({"decision":"decline"}),
        ),
        (
            "item/tool/requestUserInput",
            json!({"questions":[]}),
            json!({"answers":{}}),
        ),
        (
            "mcpServer/elicitation/request",
            json!({"mode":"form","message":"?","serverName":"own"}),
            json!({"action":"cancel","content":null}),
        ),
    ] {
        let mut params = params;
        params["threadId"] = json!(COPY);
        params["turnId"] = json!("native-t1");
        params["itemId"] = json!("item");
        h.send(json!({"id":method,"method":method,"params":params}));
        let answer = h.wire().await;
        assert_eq!(answer["id"], method);
        assert_eq!(answer["result"], wanted, "{method}");
    }
    // More rights for the rest of the turn, and whatever a later Codex may ask for.
    for method in ["item/permissions/requestApproval", "something/new"] {
        h.send(json!({"id":method,"method":method,"params":{"threadId":COPY,"turnId":"native-t1","itemId":"item",
            "permissions":{"network":{"enabled":true},"fileSystem":{"write":["/work"]}}}}));
        let answer = h.wire().await;
        assert_eq!(answer["id"], method);
        let said = answer.to_string();
        assert!(
            answer["error"].is_object() || !said.contains("/work"),
            "{method}: {said}"
        );
    }
    h.send(json!({"method":"turn/completed","params":{"threadId":COPY,"turn":{"id":"native-t1","status":"completed"}}}));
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
    let mut h = Harness::start_with(asker(true)).await;
    ready(&mut h).await;
    let (reply, answer) = oneshot::channel();
    h.tx.send(DriverCommand::SetAutonomy {
        autonomy: Autonomy::FullAuto,
        reply,
    })
    .unwrap();
    assert!(answer.await.unwrap().is_err());
    for (id, value, taken) in [
        (crate::controls::ACCESS, "bypassPermissions", false),
        (crate::controls::WORKFLOW, "execute", false),
        // The thinking level is the person's to change.
        ("effort", "low", true),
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
        assert_eq!(answer.await.unwrap().is_ok(), taken, "{id}");
    }
    let (reply, answer) = oneshot::channel();
    h.tx.send(DriverCommand::McpAction {
        server_name: "ghost_files".into(),
        action: ghost_protocol::mcp::McpSessionAction::Login,
        reply,
    })
    .unwrap();
    assert!(answer.await.unwrap().is_err());
    ask(&h, "t1");
    let start = h.wire().await;
    assert_eq!(start["params"]["approvalPolicy"], "never");
    assert_eq!(start["params"]["sandboxPolicy"]["type"], "readOnly");
    assert_eq!(start["params"]["effort"], "low");
    answered(&mut h, &start, "t1").await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_copy_that_cannot_be_made_ends_the_start_and_asks_nobody() {
    // An ordinary chat would offer Codex' own model in place of this one.
    let mut settings = asker(true);
    settings.desired.insert(
        "model".into(),
        ConfigValue::Choice {
            value: "retired".into(),
        },
    );
    let mut h = Harness::start_with(settings).await;
    ask(&h, "t1");
    let open = opening(&mut h).await;
    h.send(json!({"id":open["id"],"error":{"code":-32600,"message":"no rollout found"}}));
    assert_eq!(never_opened(h, "a failed copy").await, "no rollout found");
}

#[tokio::test(start_paused = true)]
async fn a_start_that_holds_more_than_an_asker_may_have_never_spawns() {
    let mut own_session = asker(true);
    own_session.native_start.fork = false;
    let mut named = asker(true);
    named.native_start.new_session_id = Some("chosen".into());
    let mut allowed = asker(true);
    allowed.autonomy = Autonomy::FullAuto;
    let mut more = asker(true);
    more.mcp_servers.push(crate::mcp::tests::server());
    let mut blind = asker(true);
    blind.mcp_servers.clear();
    for settings in [own_session, named, allowed, more, blind] {
        let (spawner, mut ends) = FakeSpawner::new();
        let (_tx, commands) = mpsc::unbounded_channel();
        let (events, _rx) = event_channel();
        let result = Box::new(CodexDriver::new())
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
