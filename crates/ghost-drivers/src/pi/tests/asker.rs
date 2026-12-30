//! A side chat's lock in Pi: how it is started, what Ghost's extension must report before a
//! question goes, and what happens when it does not (docs/side-chat.md).
use super::*;
use crate::driver::{NativeStartOptions, ReadyInfo};
use ghost_process::testing::FakeCall;
use ghost_protocol::session::ConfigValue;

const SECRET: &str = "an answer nobody may read";

fn asker() -> SessionSetup {
    let mut settings = setup();
    settings.autonomy = Autonomy::Ask;
    settings.mcp_servers = vec![crate::mcp::tests::files()];
    settings.native_start = NativeStartOptions {
        read_only: true,
        ..Default::default()
    };
    settings
}

/// What Ghost's extension says of an asker that holds its lock.
fn locked() -> Value {
    json!({"reads":true,"tools":["read_file","search_files","list_files"]})
}

/// Reports that are not the lock, and what the person is told of each.
fn wrong() -> Vec<(Value, &'static str)> {
    vec![
        (json!({}), "only reads"),
        (json!({"reads":false,"tools":["read_file"]}), "only reads"),
        (json!({"reads":true}), "which tools"),
        (json!({"reads":true,"tools":null}), "which tools"),
        // Ghost's reading server did not answer.
        (json!({"reads":true,"tools":[]}), "nothing to read with"),
        (
            json!({"reads":true,"tools":["read_file","search_files","list_files","bash"]}),
            "the tool bash",
        ),
        // Pi's own tools read a name in more ways than the one that was judged.
        (
            json!({"reads":true,"tools":["read_file","read"]}),
            "the tool read",
        ),
    ]
}

impl Harness {
    /// A report of the extension with `lock` in it, under `token`. It offers to plan, which an
    /// asker is never given.
    fn says(&self, token: &str, seq: &str, lock: &Value) {
        let mut said =
            json!({"token":token,"seq":seq,"access":"ask","workflow":"execute","plan":true});
        for (key, value) in lock.as_object().unwrap() {
            said[key] = value.clone();
        }
        self.send(
            json!({"type":"extension_ui_request","id":format!("status-{seq}"),
            "method":"setStatus","statusKey":"ghost-control","statusText":said.to_string()}),
        );
    }
    /// Pi's answers to the five questions of a start.
    async fn opens(&mut self, commands: &Value) {
        for _ in 0..5 {
            let query = self.wire().await;
            if query["type"] == "get_commands" {
                self.reply(&query, json!({"commands":commands}));
            } else {
                self.answer(&query);
            }
        }
    }
    fn ask(&self, turn: &str) {
        self.tx
            .send(DriverCommand::Prompt {
                    speed:crate::driver::PromptSpeed::Chosen,
                turn: TurnRef {
                    turn_id: turn.into(),
                },
                parts: vec![PromptPart::Text {
                    text: "Why?".into(),
                }],
            })
            .unwrap();
    }
    /// The frame that asks the extension for its report, and the number the report must bear.
    async fn proof(&mut self) -> (Value, String) {
        let command = self.wire_until("prompt").await;
        let rest = command["message"]
            .as_str()
            .unwrap()
            .strip_prefix(&format!("/ghost-control {} ", self.token()))
            .expect("the extension is asked before the question goes")
            .to_owned();
        let (seq, said) = rest.split_once(' ').unwrap();
        assert_eq!(said, "report");
        (command, seq.to_owned())
    }
    /// The question is with Pi, and Pi answers it to the end.
    async fn answered(&mut self, question: &Value, turn: &str) {
        assert_eq!(question["message"], "Why?");
        self.reply(question, json!({"disposition":"started"}));
        self.send(json!({"type":"agent_start"}));
        self.send(json!({"type":"agent_settled"}));
        loop {
            if let DriverEvent::TurnEnded {
                turn_id,
                stop_reason,
                ..
            } = self.event().await
            {
                assert_eq!((turn_id.as_str(), stop_reason), (turn, StopReason::EndTurn));
                return;
            }
        }
    }
}

fn extension() -> Value {
    json!([{"name":"ghost-control","source":"extension"}])
}

/// The lock is proven and the asker says it is ready.
async fn ready(h: &mut Harness) -> ReadyInfo {
    h.says(&h.token(), "start", &locked());
    h.opens(&extension()).await;
    loop {
        match h.event().await {
            DriverEvent::Ready(info) => return info,
            // There is no access to show and nothing of Pi's to list or type.
            event @ (DriverEvent::Autonomy(_)
            | DriverEvent::Commands(_)
            | DriverEvent::Loaded(_)) => {
                panic!("an asker reports none of this: {event:?}")
            }
            DriverEvent::Options(options) => assert!(
                options
                    .iter()
                    .all(|option| option.id != crate::controls::ACCESS
                        && option.id != crate::controls::WORKFLOW)
            ),
            _ => {}
        }
    }
}

/// It never became ready, nobody was asked anything, and no question reached Pi.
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
        assert!(!line.contains("Why?"), "{why}: {line}");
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
    // Neither the question goes nor is Pi asked once more: one bad answer is enough.
    while let Ok(line) = h.end.from_client.try_recv() {
        assert!(!line.contains("Why?"), "{why}: {line}");
        assert!(!line.contains("ghost-control"), "{why}: {line}");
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

/// What Pi leaves out about itself counts as not locked, and then no question ever reaches it: not
/// at the start, and not when it is asked again before a later question.
pub(crate) async fn silence_is_a_no() {
    for (lock, says) in wrong() {
        let h = Harness::start_with(asker()).await;
        h.ask("t1");
        h.says(&h.token(), "start", &lock);
        let told = never_opened(h, &lock.to_string()).await;
        assert!(told.contains(says), "{lock}: {told}");
        assert!(told.contains("did not keep to reading"), "{lock}: {told}");
    }
    // A report that is not the extension's, none at all, and no extension.
    for (token, commands, says) in [
        (Some("somebody-else"), extension(), "which tools"),
        (None, extension(), "which tools"),
        (None, json!([]), "Ghost's extension"),
        (None, json!([{"name":"review"}]), "Ghost's extension"),
    ] {
        let why = format!("{token:?} {commands}");
        let mut h = Harness::start_with(asker()).await;
        h.ask("t1");
        if let Some(token) = token {
            h.says(token, "start", &locked());
        }
        h.opens(&commands).await;
        // The extension is there and has not said anything yet: it is asked once, and is silent.
        if commands == extension() {
            let (command, _) = h.proof().await;
            h.reply(&command, json!({"disposition":"handled"}));
        }
        let told = never_opened(h, &why).await;
        assert!(told.contains(says), "{why}: {told}");
    }
    // Before a later question: something else, nothing, a refusal, and no answer at all.
    enum Later {
        Says(Value),
        Handled,
        Refused,
        Silent,
    }
    let mut later: Vec<Later> = wrong()
        .into_iter()
        .map(|(lock, _)| Later::Says(lock))
        .collect();
    later.extend([Later::Handled, Later::Refused, Later::Silent]);
    for (at, answer) in later.into_iter().enumerate() {
        let why = format!("later {at}");
        let mut h = Harness::start_with(asker()).await;
        ready(&mut h).await;
        h.ask("t1");
        let question = h.wire().await;
        h.answered(&question, "t1").await;
        h.ask("t2");
        let (command, seq) = h.proof().await;
        match answer {
            Later::Says(lock) => {
                h.says(&h.token(), &seq, &lock);
                h.send(json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":SECRET}}));
                h.reply(&command, json!({"disposition":"handled"}));
            }
            Later::Handled => h.reply(&command, json!({"disposition":"handled"})),
            Later::Refused => h.send(json!({"type":"response","id":command["id"],"command":"prompt","success":false,"error":"no"})),
            Later::Silent => {}
        }
        stopped(h, &why).await;
    }
}

#[tokio::test(start_paused = true)]
async fn nothing_reaches_a_pi_that_has_not_proven_its_lock() {
    silence_is_a_no().await;
}

#[tokio::test(start_paused = true)]
async fn an_asker_starts_with_its_reading_and_names_it_before_every_question() {
    let mut h = Harness::start_with(asker()).await;
    h.ask("t1");
    let launch = &h.end.spec.launch;
    let args: Vec<_> = launch
        .args
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let extension = args.iter().position(|arg| arg == "--extension").unwrap();
    let mut wanted: Vec<String> = [
        "--mode",
        "rpc",
        "--no-session",
        "--tools",
        "read_file,search_files,list_files",
        "--no-mcp",
        "--no-extensions",
        "--no-prompt-templates",
        "--no-skills",
        "--no-approve",
        "--session-id",
    ]
    .map(Into::into)
    .into();
    wanted.push(h.id());
    // The only extension is Ghost's own, which holds the lock.
    wanted.extend(["--extension".into(), args[extension + 1].clone()]);
    assert_eq!(args, wanted);
    let told = launch
        .set_env
        .iter()
        .find(|(key, _)| key == "GHOST_PI_CONTROL")
        .map(|(_, value)| value.to_string_lossy().into_owned())
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&told).unwrap(),
        json!({"token":h.token(),"access":"ask","workflow":"execute",
            "reads":{"command":"/bin/ghost","args":["--ghost-files-helper","--mcp"]}})
    );
    // Its reader is not a server of Pi's: Pi's support for them would start the person's own.
    assert!(
        launch
            .set_env
            .iter()
            .all(|(key, _)| key != "GHOST_SHARED_MCP")
    );

    let info = ready(&mut h).await;
    let can = info.capabilities;
    assert!(can.autonomy_levels.is_empty() && !can.permissions && !can.plans);
    assert!(!can.resume && !can.fork && !can.slash_commands);
    assert!(can.set_model && can.set_effort && can.interrupt);
    // The question was there from the beginning, and what the start proved counts for it.
    let question = h.wire().await;
    h.answered(&question, "t1").await;
    for turn in ["t2", "t3"] {
        h.ask(turn);
        let (command, seq) = h.proof().await;
        assert!(h.end.from_client.try_recv().is_err());
        h.says(&h.token(), &seq, &locked());
        h.reply(&command, json!({"disposition":"handled"}));
        let question = h.wire_until("prompt").await;
        h.answered(&question, turn).await;
    }
    h.stop().await;
}

/// The daily watch starts the newest Pi as an asker and has a model try to write
/// (docs/harness-watch.md). It must be this very start that it proves.
#[test]
fn the_watch_tries_the_same_lock() {
    let script = include_str!("../../../../../.github/scripts/pi-control.mjs");
    let (_, list) = script.split_once("export const ASKER = [").unwrap();
    let (list, _) = list.split_once("];").unwrap();
    let args: Vec<_> = list
        .split(['\n'])
        .map(|line| line.trim().trim_end_matches(',').trim_matches('"'))
        .filter(|arg| !arg.is_empty())
        .collect();
    assert_eq!(args, super::super::asker::LOCK);
}

#[tokio::test(start_paused = true)]
async fn an_ordinary_chat_is_not_told_to_only_read() {
    let mut h = Harness::start_with(ask_setup(Autonomy::Ask)).await;
    let args = &h.end.spec.launch.args;
    assert!(
        args.iter()
            .all(|arg| arg != "--tools" && arg != "--no-session")
    );
    let info = h.controlled("ask", "execute").await;
    assert!(info.capabilities.permissions && info.capabilities.plans);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_stop_while_the_lock_is_proven_leaves_the_question_unsent() {
    let mut h = Harness::start_with(asker()).await;
    ready(&mut h).await;
    h.ask("t1");
    let question = h.wire().await;
    h.answered(&question, "t1").await;
    h.ask("t2");
    let (command, seq) = h.proof().await;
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
    h.says(&h.token(), &seq, &locked());
    h.reply(&command, json!({"disposition":"handled"}));
    let clear = h.wire_until("clear_queue").await;
    h.reply(&clear, json!({"steering":[],"followUp":[]}));
    let abort = h.wire_until("abort").await;
    h.reply(&abort, json!({}));
    // What was proven for that question does not count for another.
    h.ask("t3");
    let (command, seq) = h.proof().await;
    h.says(&h.token(), &seq, &locked());
    h.reply(&command, json!({"disposition":"handled"}));
    let question = h.wire_until("prompt").await;
    h.answered(&question, "t3").await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn nobody_is_asked_for_an_asker() {
    let mut h = Harness::start_with(asker()).await;
    ready(&mut h).await;
    let token = h.token();
    let mut plan = json!({"type":"extension_ui_request","id":"ask-plan","method":"editor",
        "title":format!("ghost-plan:{token}"),"prefill":"1. Write a file"});
    plan["message"] = json!("plan");
    for request in [
        approval("ask-write", &token, "write", json!({"path":"a.txt"})),
        plan,
        json!({"type":"extension_ui_request","id":"ask-select","method":"select","title":"Which?","options":["a","b"]}),
        json!({"type":"extension_ui_request","id":"ask-input","method":"input","title":"What?"}),
        json!({"type":"extension_ui_request","id":"ask-confirm","method":"confirm","title":"May I?","message":"All of it"}),
    ] {
        h.send(request.clone());
        let answer = h.wire_until("extension_ui_response").await;
        assert_eq!(answer["id"], request["id"]);
        assert_eq!(answer["cancelled"], true, "{answer}");
        assert!(answer.get("confirmed").is_none_or(|yes| yes == false));
    }
    while let Ok(Some(event)) = timeout(Duration::from_millis(50), h.events.recv()).await {
        assert!(
            !matches!(
                event,
                DriverEvent::UiRequest { .. } | DriverEvent::Permission { .. }
            ),
            "{event:?}"
        );
    }
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn an_asker_takes_another_thinking_level_and_no_other_change() {
    let mut h = Harness::start_with(asker()).await;
    ready(&mut h).await;
    for level in [Autonomy::Ask, Autonomy::AutoEdit, Autonomy::FullAuto] {
        let (reply, receive) = oneshot::channel();
        h.tx.send(DriverCommand::SetAutonomy {
            autonomy: level,
            reply,
        })
        .unwrap();
        let refused = receive.await.unwrap().unwrap_err();
        assert_eq!(refused.message, crate::asker::READS_ONLY);
    }
    for (option, value) in [
        (crate::controls::ACCESS, "full_auto"),
        (crate::controls::WORKFLOW, "plan"),
        (crate::controls::WORKFLOW, "execute"),
    ] {
        let (reply, receive) = oneshot::channel();
        h.tx.send(DriverCommand::SetOption {
            option_id: option.into(),
            value: ConfigValue::Choice {
                value: value.into(),
            },
            reply,
        })
        .unwrap();
        assert!(receive.await.unwrap().is_err(), "{option} {value}");
    }
    let (reply, receive) = oneshot::channel();
    h.tx.send(DriverCommand::SetOption {
        option_id: "effort".into(),
        value: ConfigValue::Choice {
            value: "low".into(),
        },
        reply,
    })
    .unwrap();
    let set = h.wire_until("set_thinking_level").await;
    assert_eq!(set["level"], "low");
    h.reply(&set, json!({}));
    let mut now = h.state();
    now["thinkingLevel"] = json!("low");
    let applied = tokio::spawn(receive);
    while !applied.is_finished() {
        let Ok(Some(line)) = timeout(Duration::from_millis(50), h.end.from_client.recv()).await
        else {
            break;
        };
        let query: Value = serde_json::from_str(&line).unwrap();
        if query["type"] == "get_state" {
            h.reply(&query, now.clone());
        } else {
            h.answer(&query);
        }
    }
    applied.await.unwrap().unwrap().unwrap();
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn work_nobody_asked_for_stops_an_asker() {
    let mut h = Harness::start_with(asker()).await;
    ready(&mut h).await;
    h.send(json!({"type":"agent_start"}));
    h.send(json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":SECRET}}));
    let told = stopped(h, "work of its own").await;
    assert!(told.contains("nobody asked for"), "{told}");
}

#[tokio::test(start_paused = true)]
async fn a_start_that_is_not_an_askers_never_becomes_a_process() {
    type Slip = fn(&mut SessionSetup);
    let slips: [(&str, Slip); 7] = [
        ("a copy of the chat's session", |s| {
            s.resume = Some("main".into());
            s.native_start.fork = true;
        }),
        ("the chat's own session", |s| s.resume = Some("main".into())),
        ("full access", |s| s.autonomy = Autonomy::FullAuto),
        ("a server of its own", |s| {
            s.mcp_servers.push(crate::mcp::tests::server());
        }),
        ("nothing to read with", |s| s.mcp_servers.clear()),
        ("another folder", |s| s.add_dirs = vec!["/other".into()]),
        ("a workflow", |s| {
            s.desired.insert(
                crate::controls::WORKFLOW.into(),
                ConfigValue::Choice {
                    value: "execute".into(),
                },
            );
        }),
    ];
    for (name, slip) in slips {
        let mut settings = asker();
        slip(&mut settings);
        let (spawner, mut ends) = FakeSpawner::new();
        let (_tx, commands) = mpsc::unbounded_channel();
        let (events, _rx) = event_channel();
        let exit = Box::new(PiDriver::new())
            .run(DriverContext {
                commands,
                events,
                spawner: Arc::new(Quiet(spawner)),
                setup: settings,
            })
            .await;
        assert!(
            matches!(exit, DriverExit::StartFailed(_)),
            "{name}: {exit:?}"
        );
        assert!(ends.try_recv().is_err(), "{name}");
    }
}
