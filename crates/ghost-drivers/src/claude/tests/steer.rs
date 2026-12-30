//! Messages into a running turn. The frames and their order are those of Claude Code 2.1.358.
use super::*;
use crate::driver::{SteerFate, SteerResult};
use tokio::sync::oneshot;

const FIRST: &str = "019a0000-0000-7000-8000-0000000000a1";
const SECOND: &str = "019a0000-0000-7000-8000-0000000000a2";

/// A turn Claude Code works on.
async fn working() -> Harness {
    let mut h = Harness::start().await;
    h.ready().await;
    h.prompt();
    assert_eq!(h.wire().await["uuid"], "t1");
    state(&h, "running").await;
    says(&h, "t1", "queued").await;
    says(&h, "t1", "started").await;
    h
}

async fn state(h: &Harness, state: &str) {
    h.send(json!({"type":"system","subtype":"session_state_changed","state":state}))
        .await;
}

async fn says(h: &Harness, uuid: &str, state: &str) {
    h.send(json!({"type":"command_lifecycle","command_uuid":uuid,"state":state}))
        .await;
}

async fn answers(h: &Harness, text: &str) {
    h.send(json!({"type":"assistant","parent_tool_use_id":null,
        "message":{"id":format!("msg-{text}"),"content":[{"type":"text","text":text}]}}))
        .await;
}

/// The end of a turn that read these messages; Claude Code names the turn by the last one that
/// was there when it began.
async fn result(h: &Harness, opened_by: &str, read: &[&str]) {
    h.send(
        json!({"type":"result","subtype":"success","stop_reason":"end_turn",
        "terminal_reason":"completed","user_message_uuid":opened_by,"user_message_uuids":read}),
    )
    .await;
}

async fn given_back(h: &Harness, request: &Value, given: bool) {
    let uuid = &request["request"]["message_uuid"];
    if given {
        says(h, uuid.as_str().expect("uuid"), "cancelled").await;
    }
    h.send(
        json!({"type":"control_response","response":{"subtype":"success",
        "request_id":request["request_id"],"response":{"cancelled":given,"message_uuid":uuid}}}),
    )
    .await;
}

fn send_parts(h: &Harness, id: &str, parts: Vec<PromptPart>) -> oneshot::Receiver<SteerResult> {
    let (reply, answer) = oneshot::channel();
    h.tx.send(DriverCommand::Steer {
        turn_id: "t1".into(),
        message_id: id.into(),
        parts,
        reply,
    })
    .expect("steer");
    answer
}

fn steer(h: &Harness, id: &str) -> oneshot::Receiver<SteerResult> {
    let text = format!("words of {id}");
    send_parts(h, id, vec![PromptPart::Text { text }])
}

/// Sends a message into the turn, and has Claude Code take it.
async fn taken(h: &mut Harness, id: &str) {
    let answer = steer(h, id);
    let line = h.wire().await;
    assert_eq!(line["type"], "user", "nothing but the message goes out");
    assert_eq!(line["uuid"], id);
    assert_eq!(line["message"]["content"], format!("words of {id}"));
    says(h, id, "queued").await;
    assert_eq!(answer.await.expect("answer"), SteerResult::Waiting);
}

/// What the session hears of its turns until the agent is idle: opened, read, ended, and the words
/// with the turn they stand in.
async fn until_idle(h: &mut Harness) -> Vec<String> {
    let mut heard = Vec::new();
    loop {
        match h.event().await {
            DriverEvent::RunState { idle: true } => return heard,
            event => heard.extend(told(event)),
        }
    }
}

fn told(event: DriverEvent) -> Option<String> {
    let name = |id: &str| match id {
        FIRST => "first".to_owned(),
        SECOND => "second".to_owned(),
        other => other.to_owned(),
    };
    Some(match event {
        DriverEvent::Steered { message_id, fate } => match fate {
            SteerFate::Read { turn_id } => {
                format!("{} read in {}", name(&message_id), name(&turn_id))
            }
            SteerFate::Opens { turn_id } => {
                format!("{} opens {}", name(&message_id), name(&turn_id))
            }
            SteerFate::Unread => format!("{} unread", name(&message_id)),
            SteerFate::Unknown => format!("{} unknown", name(&message_id)),
        },
        DriverEvent::TurnEnded {
            turn_id,
            stop_reason,
            ..
        } => format!("{} ended {}", name(&turn_id), stop_reason.as_str()),
        DriverEvent::Event {
            turn,
            event: GhostEvent::MessageDelta { text, .. },
        } => format!(
            "{text} in {}",
            turn.map_or("no turn".into(), |id| name(&id))
        ),
        _ => return None,
    })
}

/// The first turn is over, and Claude Code goes on with something of its own while the next prompt
/// goes out.
async fn prompt_behind_own_work(h: &mut Harness, text: &str) {
    result(h, "t1", &["t1"]).await;
    while !matches!(h.event().await, DriverEvent::TurnEnded { .. }) {}
    state(h, "running").await;
    h.tx.send(DriverCommand::Prompt {
        speed: crate::driver::PromptSpeed::Chosen,
        turn: TurnRef {
            turn_id: FIRST.into(),
        },
        parts: vec![PromptPart::Text { text: text.into() }],
    })
    .expect("prompt");
    while h.wire().await["type"] != "user" {}
    says(h, FIRST, "queued").await;
    tokio::time::sleep(Duration::from_millis(1)).await;
}

/// Nothing more goes to Claude Code but the free questions about context and limits.
async fn silent(h: &mut Harness) {
    while let Ok(Some(line)) = timeout(Duration::from_millis(5), h.end.from_client.recv()).await {
        let line: Value = serde_json::from_str(&line).expect("json");
        assert!(
            matches!(
                line["request"]["subtype"].as_str(),
                Some("get_context_usage" | "get_usage")
            ),
            "{line}"
        );
    }
}

#[tokio::test(start_paused = true)]
async fn a_message_goes_into_the_running_turn_and_stops_nothing() {
    let mut h = working().await;
    let mut answer = steer(&h, FIRST);
    let line = h.wire().await;
    assert_eq!(line["type"], "user");
    assert_eq!(line["uuid"], FIRST);
    assert!(
        answer.try_recv().is_err(),
        "it is answered when Claude Code names it, not when it was written"
    );
    says(&h, FIRST, "queued").await;
    assert_eq!(answer.await.expect("answer"), SteerResult::Waiting);
    // The command that runs finishes first.
    answers(&h, "before").await;
    says(&h, FIRST, "started").await;
    answers(&h, "after").await;
    says(&h, FIRST, "completed").await;
    result(&h, "t1", &["t1", FIRST]).await;
    says(&h, "t1", "completed").await;
    state(&h, "idle").await;
    assert_eq!(
        until_idle(&mut h).await,
        [
            "before in t1",
            "first read in t1",
            "after in t1",
            "t1 ended end_turn"
        ]
    );
    silent(&mut h).await;
    h.stop().await;
}

/// Everything ends whether Claude Code named the message before the turn's result or after it.
#[tokio::test(start_paused = true)]
async fn a_message_the_turn_did_not_read_is_answered_in_a_turn_of_its_own() {
    for written_as_it_ends in [false, true] {
        let mut h = working().await;
        let answer = if written_as_it_ends {
            let answer = steer(&h, FIRST);
            assert_eq!(h.wire().await["uuid"], FIRST);
            result(&h, "t1", &["t1"]).await;
            says(&h, "t1", "completed").await;
            says(&h, FIRST, "queued").await;
            Some(answer)
        } else {
            taken(&mut h, FIRST).await;
            answers(&h, "last words").await;
            result(&h, "t1", &["t1"]).await;
            says(&h, "t1", "completed").await;
            None
        };
        says(&h, FIRST, "started").await;
        answers(&h, "own").await;
        result(&h, FIRST, &[FIRST]).await;
        says(&h, FIRST, "completed").await;
        state(&h, "idle").await;
        let mut heard = until_idle(&mut h).await;
        if let Some(answer) = answer {
            assert_eq!(answer.await.expect("answer"), SteerResult::Waiting);
        } else {
            assert_eq!(heard.remove(0), "last words in t1");
        }
        assert_eq!(
            heard,
            [
                "t1 ended end_turn",
                "first opens first",
                "own in first",
                "first ended end_turn"
            ]
        );
        h.stop().await;
    }
}

/// Claude Code reads everything that waits in one turn and names that turn by the last message of
/// it, as recorded.
#[tokio::test(start_paused = true)]
async fn two_messages_in_a_row_are_read_together() {
    let mut h = working().await;
    taken(&mut h, FIRST).await;
    taken(&mut h, SECOND).await;
    result(&h, "t1", &["t1"]).await;
    says(&h, FIRST, "started").await;
    says(&h, SECOND, "started").await;
    answers(&h, "both").await;
    result(&h, SECOND, &[FIRST, SECOND]).await;
    says(&h, FIRST, "completed").await;
    says(&h, SECOND, "completed").await;
    state(&h, "idle").await;
    assert_eq!(
        until_idle(&mut h).await,
        [
            "t1 ended end_turn",
            "first opens first",
            "second read in first",
            "both in first",
            "first ended end_turn"
        ]
    );
    // In the same turn as well.
    let mut other = working().await;
    taken(&mut other, FIRST).await;
    taken(&mut other, SECOND).await;
    says(&other, FIRST, "started").await;
    says(&other, SECOND, "started").await;
    result(&other, "t1", &["t1", FIRST, SECOND]).await;
    state(&other, "idle").await;
    assert_eq!(
        until_idle(&mut other).await,
        ["first read in t1", "second read in t1", "t1 ended end_turn"]
    );
    h.stop().await;
    other.stop().await;
}

/// The one that waits longer than the turn it opens is that turn's to read, or opens the next.
#[tokio::test(start_paused = true)]
async fn a_message_can_wait_through_another_ones_turn() {
    let mut h = working().await;
    taken(&mut h, FIRST).await;
    taken(&mut h, SECOND).await;
    result(&h, "t1", &["t1"]).await;
    says(&h, FIRST, "started").await;
    tokio::time::sleep(Duration::from_secs(60)).await;
    silent(&mut h).await;
    result(&h, FIRST, &[FIRST]).await;
    says(&h, SECOND, "started").await;
    result(&h, SECOND, &[SECOND]).await;
    state(&h, "idle").await;
    assert_eq!(
        until_idle(&mut h).await,
        [
            "t1 ended end_turn",
            "first opens first",
            "first ended end_turn",
            "second opens second",
            "second ended end_turn"
        ]
    );
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_message_carries_its_pictures_and_files() {
    use sha2::{Digest as _, Sha256};
    let dir = tempfile::tempdir().expect("dir");
    let png = b"\x89PNG\r\n\x1a\nrest";
    let blob = format!("{:x}", Sha256::digest(png));
    std::fs::write(dir.path().join(&blob), png).expect("saved");
    let mut settings = setup();
    settings.attachment_dir = Some(dir.path().to_path_buf());
    let mut h = Harness::start_with(settings).await;
    h.ready().await;
    h.prompt();
    h.wire().await;
    let answer = send_parts(
        &h,
        FIRST,
        vec![
            PromptPart::Text {
                text: "Look".into(),
            },
            PromptPart::Mention {
                path: "/work/a.rs".into(),
            },
            PromptPart::Image {
                blob,
                mime: "image/png".into(),
            },
        ],
    );
    let content = &h.wire().await["message"]["content"];
    assert_eq!(content[0], json!({"type":"text","text":"Look"}));
    assert_eq!(content[1], json!({"type":"text","text":"\n@/work/a.rs"}));
    assert_eq!(content[2]["type"], "image");
    assert_eq!(content[2]["source"]["media_type"], "image/png");
    says(&h, FIRST, "queued").await;
    assert_eq!(answer.await.expect("answer"), SteerResult::Waiting);
    // One that cannot be read is said to be, and never goes out without its picture.
    let gone = send_parts(
        &h,
        SECOND,
        vec![PromptPart::Image {
            blob: "0".repeat(64),
            mime: "image/png".into(),
        }],
    );
    assert!(matches!(
        gone.await.expect("answer"),
        SteerResult::Rejected { message } if message.contains("no longer available")
    ));
    silent(&mut h).await;
    h.stop().await;
}

/// The id on the wire is the one the message has, without the words before it that say who sent
/// it: Claude Code takes only a UUID.
#[tokio::test(start_paused = true)]
async fn a_message_ghost_sends_has_a_uuid_too() {
    let mut h = working().await;
    let id = ghost_protocol::PromptOrigin::Check.message_id(FIRST);
    let answer = steer(&h, &id);
    assert_eq!(h.wire().await["uuid"], FIRST);
    says(&h, FIRST, "started").await;
    assert_eq!(answer.await.expect("answer"), SteerResult::Accepted);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_message_is_refused_where_no_turn_can_take_it() {
    use ghost_protocol::session::ConfigValue;
    let refused = |answer: SteerResult| match answer {
        SteerResult::Rejected { message } => message,
        other => panic!("{other:?}"),
    };
    // Before any turn, and for a turn that is not the open one.
    let mut h = Harness::start().await;
    h.ready().await;
    assert!(refused(steer(&h, FIRST).await.expect("answer")).contains("not started"));
    h.stop().await;
    let mut h = working().await;
    let (reply, answer) = oneshot::channel();
    h.tx.send(DriverCommand::Steer {
        turn_id: "t0".into(),
        message_id: FIRST.into(),
        parts: vec![],
        reply,
    })
    .expect("steer");
    assert!(refused(answer.await.expect("answer")).contains("no longer running"));
    // While a setting is on its way.
    let (reply, _changed) = oneshot::channel();
    h.tx.send(DriverCommand::SetOption {
        option_id: "model".into(),
        value: ConfigValue::Choice {
            value: "sonnet".into(),
        },
        reply,
    })
    .expect("option");
    let change = h.wire().await;
    assert_eq!(change["request"]["subtype"], "set_model");
    assert!(refused(steer(&h, FIRST).await.expect("answer")).contains("changing a setting"));
    h.send(json!({"type":"control_response","response":{"subtype":"success","request_id":change["request_id"],"response":{"model":"sonnet"}}})).await;
    // It goes once the setting is there.
    tokio::time::sleep(Duration::from_millis(1)).await;
    taken(&mut h, FIRST).await;
    // And while the turn is being stopped.
    h.tx.send(DriverCommand::Interrupt).expect("interrupt");
    assert!(refused(steer(&h, SECOND).await.expect("answer")).contains("no longer running"));
    h.stop().await;
}

/// Claude Code would go on with an unread message right after the stop.
#[tokio::test(start_paused = true)]
async fn a_stop_has_unread_messages_back_first() {
    let mut h = working().await;
    taken(&mut h, FIRST).await;
    taken(&mut h, SECOND).await;
    says(&h, FIRST, "started").await;
    tokio::time::sleep(Duration::from_millis(1)).await;
    h.tx.send(DriverCommand::Interrupt).expect("interrupt");
    let back = h.wire().await;
    assert_eq!(back["request"]["subtype"], "cancel_async_message");
    assert_eq!(back["request"]["message_uuid"], SECOND);
    let stop = h.wire().await;
    assert_eq!(
        stop["request"],
        json!({"subtype":"interrupt"}),
        "what the agent does in the background is reported all the same"
    );
    given_back(&h, &back, true).await;
    h.send(json!({"type":"result","subtype":"error_during_execution","is_error":true,
        "terminal_reason":"aborted_tools","user_message_uuid":"t1","user_message_uuids":["t1",FIRST]}))
        .await;
    state(&h, "idle").await;
    assert_eq!(
        until_idle(&mut h).await,
        ["first read in t1", "second unread", "t1 ended cancelled"]
    );
    silent(&mut h).await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_stop_that_comes_too_late_stops_the_turn_that_reads_the_message() {
    let mut h = working().await;
    taken(&mut h, FIRST).await;
    // Claude Code has ended the turn and begun the next when it reads the Stop.
    h.tx.send(DriverCommand::Interrupt).expect("interrupt");
    let back = h.wire().await;
    assert_eq!(h.wire().await["request"]["subtype"], "interrupt");
    result(&h, "t1", &["t1"]).await;
    says(&h, FIRST, "started").await;
    given_back(&h, &back, false).await;
    assert_eq!(h.wire().await["request"]["subtype"], "interrupt");
    h.send(
        json!({"type":"result","subtype":"error_during_execution","is_error":true,
        "terminal_reason":"aborted_streaming","user_message_uuid":FIRST}),
    )
    .await;
    state(&h, "idle").await;
    assert_eq!(
        until_idle(&mut h).await,
        [
            "t1 ended end_turn",
            "first opens first",
            "first ended cancelled"
        ]
    );
    // The stop is over: the next prompt can be steered again.
    h.prompt();
    while h.wire().await["type"] != "user" {}
    taken(&mut h, SECOND).await;
    h.stop().await;
}

/// A message Claude Code forgets is asked back, and the agent is not idle before it is settled.
#[tokio::test(start_paused = true)]
async fn a_message_nobody_reads_comes_back() {
    for (given, fate) in [
        (Some(true), "first unread"),
        (Some(false), "first unknown"),
        (None, "first unknown"),
    ] {
        let mut h = working().await;
        taken(&mut h, FIRST).await;
        result(&h, "t1", &["t1"]).await;
        state(&h, "idle").await;
        loop {
            match h.event().await {
                DriverEvent::TurnEnded { .. } => break,
                DriverEvent::RunState { idle } => assert!(!idle),
                _ => {}
            }
        }
        tokio::time::sleep(Duration::from_secs(4)).await;
        let back = h.wire().await;
        assert_eq!(back["request"]["subtype"], "cancel_async_message");
        if let Some(given) = given {
            given_back(&h, &back, given).await;
        }
        tokio::time::sleep(Duration::from_secs(4)).await;
        assert_eq!(until_idle(&mut h).await, [fate]);
        h.stop().await;
    }
}

/// Claude Code can give a message back by itself, and it can be asked for before it was named.
#[tokio::test(start_paused = true)]
async fn a_message_given_back_at_once_was_never_taken() {
    for state in ["cancelled", "discarded", "refused"] {
        let mut h = working().await;
        let answer = steer(&h, FIRST);
        h.wire().await;
        says(&h, FIRST, state).await;
        assert!(matches!(
            answer.await.expect("answer"),
            SteerResult::Rejected { .. }
        ));
        result(&h, "t1", &["t1"]).await;
        super::steer::state(&h, "idle").await;
        assert_eq!(until_idle(&mut h).await, ["t1 ended end_turn"]);
        h.stop().await;
    }
}

/// Without a word from Claude Code, a message counts as taken because it was written. The turn's
/// result still says whether it was read.
#[tokio::test(start_paused = true)]
async fn a_message_claude_code_does_not_name_counts_as_written() {
    let mut h = working().await;
    let answer = steer(&h, FIRST);
    h.wire().await;
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert_eq!(answer.await.expect("answer"), SteerResult::Waiting);
    result(&h, "t1", &["t1", FIRST]).await;
    state(&h, "idle").await;
    assert_eq!(
        until_idle(&mut h).await,
        ["first read in t1", "t1 ended end_turn"]
    );
    h.stop().await;
}

/// A prompt that goes out while Claude Code still answers something of its own waits behind it,
/// and that answer's end is not the prompt's.
#[tokio::test(start_paused = true)]
async fn the_end_of_claudes_own_work_does_not_end_a_waiting_prompt() {
    let mut h = working().await;
    prompt_behind_own_work(&mut h, "next").await;
    // The report of an agent in the background, answered in a turn no message opened.
    h.send(json!({"type":"result","subtype":"success","terminal_reason":"completed"}))
        .await;
    says(&h, FIRST, "started").await;
    answers(&h, "mine").await;
    result(&h, FIRST, &[FIRST]).await;
    state(&h, "idle").await;
    assert_eq!(
        until_idle(&mut h).await,
        ["mine in first", "first ended end_turn"]
    );
    h.stop().await;
}

/// It never hangs open either: Claude Code at rest has no prompt left.
#[tokio::test(start_paused = true)]
async fn a_waiting_prompt_ends_when_claude_code_comes_to_rest() {
    for (skipped, end) in [(true, "first ended end_turn"), (false, "first ended error")] {
        let mut h = working().await;
        prompt_behind_own_work(&mut h, "/quiet").await;
        if skipped {
            h.send(json!({"type":"result","subtype":"success","terminal_reason":"completed"}))
                .await;
        }
        state(&h, "idle").await;
        assert_eq!(until_idle(&mut h).await, [end]);
        h.stop().await;
    }
}

/// A Stop has the waiting prompt back as well: it would run right after it.
#[tokio::test(start_paused = true)]
async fn a_stop_has_a_waiting_prompt_back() {
    let mut h = working().await;
    prompt_behind_own_work(&mut h, "next").await;
    h.tx.send(DriverCommand::Interrupt).expect("interrupt");
    let back = h.wire().await;
    assert_eq!(back["request"]["message_uuid"], FIRST);
    assert_eq!(h.wire().await["request"]["subtype"], "interrupt");
    given_back(&h, &back, true).await;
    state(&h, "idle").await;
    assert_eq!(until_idle(&mut h).await, ["first ended cancelled"]);
    h.stop().await;
}

/// The end of the session has unread messages back like a Stop, and does not wait for ever.
#[tokio::test(start_paused = true)]
async fn closing_has_unread_messages_back() {
    for answered in [true, false] {
        let mut h = working().await;
        taken(&mut h, FIRST).await;
        h.tx.send(DriverCommand::Shutdown {
            plan: StopPlan {
                cancel_grace: Duration::from_secs(3),
                process: ShutdownPlan::FORCE,
            },
        })
        .expect("stop");
        let back = h.wire().await;
        assert_eq!(back["request"]["message_uuid"], FIRST);
        assert_eq!(h.wire().await["request"]["subtype"], "interrupt");
        if answered {
            given_back(&h, &back, true).await;
            result(&h, "t1", &["t1"]).await;
            state(&h, "idle").await;
        }
        let mut heard = Vec::new();
        while let Some(event) = h.events.recv().await {
            heard.extend(told(event));
        }
        if answered {
            assert_eq!(heard, ["first unread", "t1 ended end_turn"]);
        }
        assert_eq!(h.run.await.expect("driver task"), DriverExit::Closed);
    }
}
