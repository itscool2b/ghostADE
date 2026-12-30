//! Fast: told only right before a prompt that runs at it, taken back before anything that must not,
//! and shown only as Claude reports it. It is paid from usage credits, so what goes over the wire
//! is checked frame by frame.
use super::*;
use crate::driver::{DriverError, PromptSpeed};
use ghost_protocol::session::{ConfigCategory, ConfigKind, ConfigOption, ConfigValue};
use ghost_protocol::{ErrorKind, NoticeLevel};

fn choice(value: &str) -> ConfigValue {
    ConfigValue::Choice {
        value: value.into(),
    }
}

/// A chat on `model` with `speed` saved, when they are named.
async fn start(model: Option<&str>, speed: Option<&str>) -> Harness {
    let mut settings = setup();
    for (id, value) in [("model", model), ("speed", speed)] {
        if let Some(value) = value {
            settings.desired.insert(id.into(), choice(value));
        }
    }
    Harness::start_with(settings).await
}

/// Answers `initialize` as Claude Code 2.1.358 does, with `more` over it, up to `Ready`. The speed
/// it offered first.
async fn opened(h: &mut Harness, more: Value) -> Option<ConfigOption> {
    let init = h.wire().await;
    assert_eq!(init["request"]["subtype"], "initialize");
    let mut answer = json!({
        "claude_code_version": "2.1.358", "current_permission_mode": "default",
        "session_state": "idle", "commands": [],
        "models": [
            {"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5", "supportsFastMode": true},
            {"value": "fable", "resolvedModel": "claude-fable-5-2", "displayName": "Fable 5.2", "supportsFastMode": true},
            {"value": "sonnet", "resolvedModel": "claude-sonnet-5-5", "displayName": "Sonnet 5.5"},
            {"value": "claude-opus-4-8", "resolvedModel": "claude-opus-4-8", "displayName": "Opus 4.8", "supportsFastMode": true},
        ],
        "fast_mode_state": "off", "fast_mode_disabled_reason": "sdk_opt_in_required",
        "account": {"subscriptionType": "max"},
    });
    for (key, value) in more.as_object().expect("fields") {
        answer[key] = value.clone();
    }
    reply(h, &init, answer).await;
    let mut offered = None;
    loop {
        match h.event().await {
            DriverEvent::Options(options) => offered = speed_of(options),
            DriverEvent::Ready(_) => return offered,
            _ => {}
        }
    }
}

fn speed_of(options: Vec<ConfigOption>) -> Option<ConfigOption> {
    options
        .into_iter()
        .find(|option| option.category == ConfigCategory::Speed)
}

fn current(option: &ConfigOption) -> &str {
    match &option.kind {
        ConfigKind::Select { current, .. } => current,
        ConfigKind::Toggle { .. } => panic!("speeds are a list"),
    }
}

async fn reply(h: &Harness, request: &Value, answer: Value) {
    h.send(json!({"type":"control_response","response":{"subtype":"success","request_id":request["request_id"],"response":answer}})).await;
}

async fn refuse(h: &Harness, request: &Value, why: &str) {
    h.send(json!({"type":"control_response","response":{"subtype":"error","request_id":request["request_id"],"error":why}})).await;
}

/// The next frame is Fast going on or off, and nothing else.
async fn told(h: &mut Harness, on: bool) -> Value {
    let frame = h.wire().await;
    assert_eq!(
        frame["request"],
        json!({"subtype":"apply_flag_settings","settings":{"fastMode":on}}),
        "{frame}"
    );
    frame
}

/// The same, answered with yes.
async fn tells(h: &mut Harness, on: bool) {
    let frame = told(h, on).await;
    reply(h, &frame, Value::Null).await;
}

fn send(h: &Harness, turn: &str, speed: PromptSpeed) {
    says(h, turn, "hello", speed);
}

fn says(h: &Harness, turn: &str, text: &str, speed: PromptSpeed) {
    h.tx.send(DriverCommand::Prompt {
        turn: TurnRef {
            turn_id: turn.into(),
        },
        parts: vec![PromptPart::Text { text: text.into() }],
        speed,
    })
    .expect("command");
}

/// The next frame is the prompt of `turn`.
async fn goes(h: &mut Harness, turn: &str) {
    let frame = h.wire().await;
    assert_eq!(
        (&frame["type"], &frame["uuid"]),
        (&json!("user"), &json!(turn)),
        "{frame}"
    );
}

/// Nothing goes out for as long as nothing else happens, but for the free questions about usage.
async fn quiet(h: &mut Harness) {
    while let Ok(line) = timeout(Duration::from_millis(50), h.end.from_client.recv()).await {
        let frame: Value = serde_json::from_str(&line.expect("open")).expect("json");
        let subtype = frame["request"]["subtype"].as_str();
        assert!(
            matches!(subtype, Some("get_context_usage" | "get_usage")),
            "nothing may go out: {frame}"
        );
        h.reply_telemetry(&frame).await;
    }
}

fn set(
    h: &Harness,
    id: &str,
    value: &str,
) -> tokio::sync::oneshot::Receiver<Result<(), DriverError>> {
    let (reply, wait) = tokio::sync::oneshot::channel();
    h.tx.send(DriverCommand::SetOption {
        option_id: id.into(),
        value: choice(value),
        reply,
    })
    .expect("command");
    wait
}

async fn answered(
    wait: tokio::sync::oneshot::Receiver<Result<(), DriverError>>,
) -> Result<(), String> {
    timeout(Duration::from_secs(2), wait)
        .await
        .expect("an answer in time")
        .expect("an answer")
        .map_err(|error| error.message)
}

/// What a turn said beside its text.
#[derive(Debug, Default, PartialEq)]
struct Said {
    speeds: Vec<Option<String>>,
    notices: Vec<String>,
    option: Option<ConfigOption>,
    error: Option<(ErrorKind, String)>,
}

/// Everything up to the end of `turn`.
async fn ended(h: &mut Harness, turn: &str) -> Said {
    let mut said = Said::default();
    loop {
        match h.event().await {
            DriverEvent::TurnSpeed { turn_id, speed } => {
                assert_eq!(turn_id, turn);
                said.speeds.push(speed);
            }
            DriverEvent::Event {
                event: GhostEvent::Notice { level, message },
                ..
            } => {
                assert_eq!(level, NoticeLevel::Warning);
                said.notices.push(message);
            }
            DriverEvent::Options(options) => said.option = speed_of(options),
            DriverEvent::TurnEnded { turn_id, error, .. } => {
                assert_eq!(turn_id, turn);
                said.error = error.map(|error| (error.kind, error.message));
                return said;
            }
            _ => {}
        }
    }
}

/// Claude runs the turn at `speed` and reports Fast as `state`.
async fn runs(h: &mut Harness, turn: &str, speed: &str, state: &Value) -> Said {
    begins(h, state).await;
    message(h, "m1", speed, None).await;
    finishes(h, turn, speed, state).await
}

async fn begins(h: &Harness, state: &Value) {
    let mut frame = json!({"type":"system","subtype":"init","session_id":h.native_id(),"model":""});
    for (key, value) in state.as_object().expect("fields") {
        frame[key] = value.clone();
    }
    h.send(frame).await;
}

async fn message(h: &Harness, id: &str, speed: &str, parent: Option<&str>) {
    h.send(json!({"type":"stream_event","parent_tool_use_id":parent,"event":{"type":"message_start","message":{"id":id,"usage":{"speed":speed}}}})).await;
}

async fn finishes(h: &mut Harness, turn: &str, speed: &str, state: &Value) -> Said {
    let mut frame = json!({"type":"result","subtype":"success","is_error":false,"user_message_uuid":turn,"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1,"speed":speed}});
    for (key, value) in state.as_object().expect("fields") {
        frame[key] = value.clone();
    }
    h.send(frame).await;
    h.send(json!({"type":"system","subtype":"session_state_changed","state":"idle"}))
        .await;
    ended(h, turn).await
}

fn on() -> Value {
    json!({"fast_mode_state":"on"})
}

fn off() -> Value {
    json!({"fast_mode_state":"off","fast_mode_disabled_reason":"sdk_opt_in_required"})
}

fn fast() -> Vec<Option<String>> {
    vec![Some("Fast".into())]
}

#[tokio::test(start_paused = true)]
async fn fast_is_offered_with_a_model_that_has_it_and_says_what_it_costs() {
    for (model, offered) in [
        ("opus", true),
        ("fable", true),
        ("claude-opus-5-5", true),
        ("sonnet", false),
        // Its maker ended Fast for it, and the list still says it has it.
        ("claude-opus-4-8", false),
        ("nobody-knows-it", false),
    ] {
        let mut h = start(Some(model), None).await;
        let option = opened(&mut h, json!({})).await;
        assert_eq!(option.is_some(), offered, "{model}");
        if let Some(option) = option {
            assert_eq!(current(&option), "standard");
            assert_eq!(option.unavailable, None);
            let note = option.note.expect("what it costs");
            assert!(
                note.contains("usage credits instead of your plan"),
                "{note}"
            );
        } else {
            let refused = answered(set(&h, "speed", "fast")).await;
            assert_eq!(refused, Err("This model has one speed.".to_owned()));
        }
        h.stop().await;
    }
    // An account that pays for each token has no plan to spare.
    let mut h = start(Some("opus"), None).await;
    let option = opened(&mut h, json!({"account":{"apiKeySource":"user"}})).await;
    let note = option
        .and_then(|option| option.note)
        .expect("what it costs");
    assert!(note.contains("a higher price for each token"), "{note}");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_chat_that_never_chose_a_speed_is_never_told_one() {
    let mut h = start(Some("opus"), None).await;
    opened(&mut h, json!({})).await;
    for (turn, rule) in [
        ("t1", PromptSpeed::Chosen),
        ("t2", PromptSpeed::Ordinary),
        ("t3", PromptSpeed::Exactly(choice("standard"))),
    ] {
        send(&h, turn, rule);
        goes(&mut h, turn).await;
        let said = runs(&mut h, turn, "standard", &off()).await;
        assert_eq!(said, Said::default());
    }
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn fast_goes_on_right_before_the_prompt_and_off_at_once() {
    let mut h = start(Some("opus"), None).await;
    opened(&mut h, json!({})).await;
    // Chosen: shown at once, and nothing runs fast yet, so nothing is told yet.
    assert_eq!(answered(set(&h, "speed", "fast")).await, Ok(()));
    quiet(&mut h).await;

    send(&h, "t1", PromptSpeed::Chosen);
    let request = told(&mut h, true).await;
    quiet(&mut h).await;
    reply(&h, &request, Value::Null).await;
    goes(&mut h, "t1").await;
    let said = runs(&mut h, "t1", "fast", &on()).await;
    assert_eq!((said.speeds, said.notices), (fast(), vec![]));

    // It holds, so the next one goes as it is.
    send(&h, "t2", PromptSpeed::Chosen);
    goes(&mut h, "t2").await;
    assert_eq!(runs(&mut h, "t2", "fast", &on()).await.speeds, fast());

    // Off is told right away and answered only once Claude confirmed it.
    let mut wait = set(&h, "speed", "standard");
    let request = told(&mut h, false).await;
    assert!(wait.try_recv().is_err());
    reply(&h, &request, Value::Null).await;
    assert_eq!(answered(wait).await, Ok(()));
    send(&h, "t3", PromptSpeed::Chosen);
    goes(&mut h, "t3").await;
    assert_eq!(runs(&mut h, "t3", "standard", &off()).await.speeds, []);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_saved_choice_is_asked_for_with_the_first_prompt() {
    let mut h = start(Some("opus"), Some("fast")).await;
    let option = opened(&mut h, json!({})).await.expect("speeds");
    assert_eq!(current(&option), "fast");
    quiet(&mut h).await;
    send(&h, "t1", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_prompt_of_ghosts_waits_for_off_and_the_persons_speed_comes_back() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    runs(&mut h, "t1", "fast", &on()).await;

    send(&h, "t2", PromptSpeed::Ordinary);
    let request = told(&mut h, false).await;
    // Not before Claude confirmed it.
    quiet(&mut h).await;
    reply(&h, &request, Value::Null).await;
    goes(&mut h, "t2").await;
    let said = runs(&mut h, "t2", "standard", &off()).await;
    assert_eq!(said, Said::default(), "the shown choice does not move");

    send(&h, "t3", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t3").await;
    assert_eq!(runs(&mut h, "t3", "fast", &on()).await.speeds, fast());
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_prompt_that_must_not_run_fast_is_not_sent_when_off_is_refused_or_unanswered() {
    for refused in [true, false] {
        let mut h = start(Some("opus"), Some("fast")).await;
        opened(&mut h, json!({})).await;
        send(&h, "t1", PromptSpeed::Chosen);
        tells(&mut h, true).await;
        goes(&mut h, "t1").await;
        runs(&mut h, "t1", "fast", &on()).await;

        send(&h, "t2", PromptSpeed::Ordinary);
        let request = told(&mut h, false).await;
        if refused {
            refuse(&h, &request, "not now").await;
        } else {
            tokio::time::advance(DriverTimings::STANDARD.request + Duration::from_millis(1)).await;
        }
        let (kind, message) = ended(&mut h, "t2").await.error.expect("not sent");
        assert_eq!(kind, ErrorKind::NotSent);
        assert!(message.contains("did not turn Fast off"), "{message}");
        quiet(&mut h).await;

        // It is still on, or nobody knows, so the next one asks again before it goes.
        send(&h, "t3", PromptSpeed::Ordinary);
        tells(&mut h, false).await;
        goes(&mut h, "t3").await;
        h.stop().await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_speed_chosen_for_one_prompt_is_that_prompts_alone() {
    let mut h = start(Some("opus"), None).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Exactly(choice("fast")));
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    let said = runs(&mut h, "t1", "fast", &on()).await;
    assert_eq!(said.speeds, fast());
    assert!(
        said.option
            .is_none_or(|option| current(&option) == "standard")
    );
    send(&h, "t2", PromptSpeed::Chosen);
    tells(&mut h, false).await;
    goes(&mut h, "t2").await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn what_the_person_chooses_during_a_prompt_of_ghosts_holds_from_their_next() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Ordinary);
    goes(&mut h, "t1").await;
    assert_eq!(answered(set(&h, "speed", "standard")).await, Ok(()));
    assert_eq!(answered(set(&h, "speed", "fast")).await, Ok(()));
    quiet(&mut h).await;
    let said = runs(&mut h, "t1", "standard", &off()).await;
    assert_eq!(said.speeds, []);
    assert_eq!(current(&said.option.expect("shown at once")), "fast");
    send(&h, "t2", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t2").await;

    // In a turn of their own that began fast, off and on again hold from the next request.
    let wait = set(&h, "speed", "standard");
    tells(&mut h, false).await;
    assert_eq!(answered(wait).await, Ok(()));
    let wait = set(&h, "speed", "fast");
    tells(&mut h, true).await;
    assert_eq!(answered(wait).await, Ok(()));
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn fast_refused_goes_at_standard_and_is_said_once() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    let request = told(&mut h, true).await;
    refuse(&h, &request, "Fast mode is currently unavailable").await;
    goes(&mut h, "t1").await;
    let said = runs(&mut h, "t1", "standard", &off()).await;
    assert_eq!(
        said.notices,
        [
            "Claude did not switch to Fast (Fast mode is currently unavailable). It goes on at Standard."
        ]
    );
    assert_eq!(current(&said.option.expect("shown")), "standard");
    send(&h, "t2", PromptSpeed::Chosen);
    goes(&mut h, "t2").await;
    assert_eq!(
        runs(&mut h, "t2", "standard", &off()).await.notices,
        [""; 0]
    );

    // One that was chosen for a single prompt ends the same way, and does not ask for ever.
    send(&h, "t3", PromptSpeed::Exactly(choice("fast")));
    let request = told(&mut h, true).await;
    refuse(&h, &request, "no").await;
    goes(&mut h, "t3").await;
    runs(&mut h, "t3", "standard", &off()).await;

    // No answer at all: it may stand at either, so off is confirmed before the words leave.
    send(&h, "t4", PromptSpeed::Exactly(choice("fast")));
    told(&mut h, true).await;
    tokio::time::advance(DriverTimings::STANDARD.request + Duration::from_millis(1)).await;
    tells(&mut h, false).await;
    goes(&mut h, "t4").await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn every_reason_is_said_in_plain_words_where_fast_would_be_chosen() {
    for (reason, words) in [
        ("free", "no paid plan or usage credits"),
        ("extra_usage_disabled", "Usage credits are off"),
        ("preference", "Your organization has turned Fast off"),
        ("network_error", "did not reach api.anthropic.com"),
        ("unknown", "could not tell"),
        ("not_first_party", "provider Claude Code uses here"),
        ("disabled_by_env", "CLAUDE_CODE_DISABLE_FAST_MODE"),
        ("model_not_allowed", "does not allow Fast for this model"),
        ("a_new_reason", "\"a_new_reason\""),
    ] {
        let mut h = start(Some("opus"), Some("fast")).await;
        let option = opened(&mut h, json!({"fast_mode_disabled_reason": reason}))
            .await
            .expect("still shown, with its reason");
        let said = option.unavailable.expect("why not");
        assert!(said.contains(words), "{reason}: {said}");
        let refused = answered(set(&h, "speed", "fast")).await;
        assert_eq!(refused, Err(said.clone()), "{reason}");

        // The prompt goes at the ordinary speed, untold, and the reason is given once.
        send(&h, "t1", PromptSpeed::Chosen);
        goes(&mut h, "t1").await;
        let state = json!({"fast_mode_state":"off","fast_mode_disabled_reason":reason});
        let first = runs(&mut h, "t1", "standard", &state).await;
        assert_eq!(first.notices, [format!("Fast is not on. {said}")]);
        assert_eq!(first.speeds, []);
        send(&h, "t2", PromptSpeed::Chosen);
        if matches!(reason, "free" | "extra_usage_disabled") {
            // Nobody pays for it, so the chat is at Standard now, and stays so if somebody does.
            tells(&mut h, false).await;
        }
        goes(&mut h, "t2").await;
        let second = runs(&mut h, "t2", "standard", &state).await;
        assert_eq!(second.notices, [""; 0], "{reason}");
        h.stop().await;
    }
    // Neither of these is a reason not to have it.
    for reason in ["sdk_opt_in_required", "pending", ""] {
        let mut h = start(Some("opus"), None).await;
        let option = opened(&mut h, json!({"fast_mode_disabled_reason": reason})).await;
        assert_eq!(option.expect("offered").unavailable, None, "{reason}");
        h.stop().await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_missing_credit_turns_the_choice_off_and_another_reason_keeps_it() {
    for (reason, kept) in [
        ("extra_usage_disabled", false),
        ("free", false),
        ("network_error", true),
    ] {
        let mut h = start(Some("opus"), Some("fast")).await;
        opened(&mut h, json!({})).await;
        send(&h, "t1", PromptSpeed::Chosen);
        tells(&mut h, true).await;
        goes(&mut h, "t1").await;
        let state = json!({"fast_mode_state":"off","fast_mode_disabled_reason":reason});
        begins(&h, &state).await;
        if !kept {
            // Nobody pays for it, so it is off for the rest of this turn as well.
            tells(&mut h, false).await;
        }
        message(&h, "m1", "standard", None).await;
        // Told off, Claude gives its ordinary reason again.
        let last = if kept { state } else { off() };
        let said = finishes(&mut h, "t1", "standard", &last).await;
        assert_eq!(said.notices.len(), 1, "{reason}: {:?}", said.notices);
        let option = said.option.expect("shown");
        if kept {
            // Paused: still chosen, with the reason, and Claude is left to turn it on again.
            assert_eq!(current(&option), "fast");
            assert!(option.unavailable.is_some());
            send(&h, "t2", PromptSpeed::Chosen);
            goes(&mut h, "t2").await;
            let said = runs(&mut h, "t2", "fast", &on()).await;
            assert_eq!((said.speeds, said.notices.len()), (fast(), 0));
            assert_eq!(said.option.expect("shown").unavailable, None);
        } else {
            assert_eq!(current(&option), "standard");
            // Pressing again is another try: credits may have been bought meanwhile.
            assert_eq!(option.unavailable, None);
            send(&h, "t2", PromptSpeed::Chosen);
            goes(&mut h, "t2").await;
            runs(&mut h, "t2", "standard", &off()).await;
            assert_eq!(answered(set(&h, "speed", "fast")).await, Ok(()));
            send(&h, "t3", PromptSpeed::Chosen);
            tells(&mut h, true).await;
            goes(&mut h, "t3").await;
        }
        h.stop().await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_cooldown_pauses_fast_says_so_once_and_ends_by_itself() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    begins(&h, &on()).await;
    message(&h, "m1", "fast", None).await;
    h.send(json!({"type":"system","subtype":"notification","key":"fast-mode-cooldown","text":"Fast limit reached and temporarily disabled · resets in 12m","priority":"high"})).await;
    message(&h, "m2", "standard", None).await;
    let cooling = json!({"fast_mode_state":"cooldown"});
    let said = finishes(&mut h, "t1", "standard", &cooling).await;
    // Both speeds it ran at, and the maker's own words once.
    assert_eq!(said.speeds, [Some("Fast".to_owned()), None]);
    assert_eq!(
        said.notices,
        ["Fast limit reached and temporarily disabled · resets in 12m"]
    );
    let option = said.option.expect("shown");
    assert_eq!(current(&option), "fast");
    assert!(
        option
            .unavailable
            .expect("why it pauses")
            .contains("by itself")
    );

    // Still told, still cooling: nothing is said again, and nothing goes over the wire.
    send(&h, "t2", PromptSpeed::Chosen);
    goes(&mut h, "t2").await;
    assert_eq!(
        runs(&mut h, "t2", "standard", &cooling).await,
        Said::default()
    );
    send(&h, "t3", PromptSpeed::Chosen);
    goes(&mut h, "t3").await;
    let said = runs(&mut h, "t3", "fast", &on()).await;
    assert_eq!((said.speeds, said.notices), (fast(), vec![]));
    assert_eq!(said.option.expect("shown").unavailable, None);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn out_of_credits_ends_fast_in_the_makers_words() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    begins(&h, &on()).await;
    let notice = json!({"type":"system","subtype":"notification","key":"fast-mode-overage-rejected","text":"Fast mode disabled · Out of usage credits","priority":"immediate"});
    h.send(notice.clone()).await;
    // Every further request would be asked for fast and refused again.
    tells(&mut h, false).await;
    h.send(notice).await;
    let said = finishes(&mut h, "t1", "standard", &off()).await;
    assert_eq!(
        said.notices,
        ["Fast mode disabled · Out of usage credits. Claude goes on at Standard."]
    );
    assert_eq!(current(&said.option.expect("shown")), "standard");
    send(&h, "t2", PromptSpeed::Chosen);
    goes(&mut h, "t2").await;
    // A notice about anything else is not about Fast.
    h.send(json!({"type":"system","subtype":"notification","key":"update","text":"A new version is out"})).await;
    assert_eq!(
        runs(&mut h, "t2", "standard", &off()).await,
        Said::default()
    );
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn told_and_not_done_without_a_reason_is_said_and_not_claimed() {
    for (model, hint) in [("opus", false), ("fable", true)] {
        let mut h = start(Some(model), Some("fast")).await;
        opened(&mut h, json!({})).await;
        send(&h, "t1", PromptSpeed::Chosen);
        tells(&mut h, true).await;
        goes(&mut h, "t1").await;
        let said = runs(&mut h, "t1", "standard", &off()).await;
        assert_eq!(said.speeds, []);
        assert_eq!(said.notices.len(), 1);
        assert!(said.notices[0].contains("did not say why"), "{said:?}");
        assert_eq!(said.notices[0].contains("/fast"), hint, "{said:?}");
        assert_eq!(current(&said.option.expect("shown")), "standard");
        h.stop().await;
    }
}

#[tokio::test(start_paused = true)]
async fn only_the_main_thread_says_how_fast_a_turn_ran() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    begins(&h, &on()).await;
    message(&h, "sub", "fast", Some("toolu_1")).await;
    message(&h, "m1", "standard", None).await;
    let said = finishes(&mut h, "t1", "standard", &on()).await;
    assert_eq!(said.speeds, []);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn fast_goes_off_before_the_model_changes_and_on_again_for_the_new_one() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    runs(&mut h, "t1", "fast", &on()).await;

    // To a model without it: off first, then the model, and the choice goes without a word.
    let wait = set(&h, "model", "sonnet");
    tells(&mut h, false).await;
    let model = h.wire().await;
    assert_eq!(
        model["request"],
        json!({"subtype":"set_model","model":"sonnet"})
    );
    reply(&h, &model, json!({})).await;
    assert_eq!(answered(wait).await, Ok(()));
    send(&h, "t2", PromptSpeed::Chosen);
    goes(&mut h, "t2").await;
    let said = runs(&mut h, "t2", "standard", &off()).await;
    assert_eq!(said, Said::default());

    // Back to one with it: the choice is there again, and told with the next prompt.
    let wait = set(&h, "model", "fable");
    let model = h.wire().await;
    assert_eq!(model["request"]["subtype"], "set_model");
    reply(&h, &model, json!({})).await;
    assert_eq!(answered(wait).await, Ok(()));
    quiet(&mut h).await;
    send(&h, "t3", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t3").await;
    let said = runs(&mut h, "t3", "fast", &on()).await;
    assert_eq!(said.speeds, fast());
    assert_eq!(
        said.option
            .map(|option| current(&option).to_owned())
            .as_deref(),
        Some("fast")
    );
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_began_fast_goes_on_fast_with_another_model() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    let wait = set(&h, "model", "fable");
    tells(&mut h, false).await;
    let model = h.wire().await;
    reply(&h, &model, json!({})).await;
    assert_eq!(answered(wait).await, Ok(()));
    tells(&mut h, true).await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_model_stays_when_fast_cannot_be_turned_off_first() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t1").await;
    runs(&mut h, "t1", "fast", &on()).await;
    let wait = set(&h, "model", "sonnet");
    let request = told(&mut h, false).await;
    refuse(&h, &request, "not now").await;
    let refused = answered(wait).await.expect_err("the model stays");
    assert!(refused.contains("its model stays"), "{refused}");
    quiet(&mut h).await;
    h.stop().await;
}

/// Claude's own settings may start another model than its list's first. Told Fast before that is
/// known, Claude would move to a model that has it.
#[tokio::test(start_paused = true)]
async fn fast_waits_until_claude_has_named_its_model() {
    for (named, told_fast) in [
        (json!({"model":"claude-opus-5-5"}), true),
        (json!({"model":"claude-sonnet-5-5"}), false),
        (json!({}), false),
    ] {
        let mut h = start(None, Some("fast")).await;
        let init = json!({"models":[
            {"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default","supportsFastMode":true},
            {"value":"sonnet","resolvedModel":"claude-sonnet-5-5","displayName":"Sonnet 5.5"},
        ]});
        // `opened` answers no telemetry, so the name of the model is still to come.
        let first = h.wire_raw().await;
        assert_eq!(first["request"]["subtype"], "initialize");
        let mut answer = json!({"claude_code_version":"2.1.358","current_permission_mode":"default","session_state":"idle","commands":[],"fast_mode_state":"off","fast_mode_disabled_reason":"sdk_opt_in_required"});
        answer["models"] = init["models"].clone();
        reply(&h, &first, answer).await;
        while !matches!(h.event().await, DriverEvent::Ready(_)) {}
        let context = h.wire_raw().await;
        assert_eq!(context["request"]["subtype"], "get_context_usage");
        let usage = h.wire_raw().await;
        reply(&h, &usage, json!({})).await;

        send(&h, "t1", PromptSpeed::Chosen);
        quiet(&mut h).await;
        reply(&h, &context, named.clone()).await;
        if told_fast {
            tells(&mut h, true).await;
        }
        goes(&mut h, "t1").await;
        let state = if told_fast { on() } else { off() };
        let speed = if told_fast { "fast" } else { "standard" };
        let said = runs(&mut h, "t1", speed, &state).await;
        // Only a model Claude did not name at all is a reason to say anything.
        let expected = usize::from(named == json!({}));
        assert_eq!(said.notices.len(), expected, "{named}: {said:?}");
        h.stop().await;
    }
}

#[tokio::test(start_paused = true)]
async fn fast_from_the_persons_own_settings_is_shown_and_never_ghosts() {
    let mut h = start(Some("opus"), None).await;
    let option = opened(
        &mut h,
        json!({"fast_mode_state":"on","fast_mode_disabled_reason":null}),
    )
    .await
    .expect("speeds");
    assert_eq!(current(&option), "fast");
    send(&h, "t1", PromptSpeed::Chosen);
    goes(&mut h, "t1").await;
    assert_eq!(runs(&mut h, "t1", "fast", &on()).await.speeds, fast());
    send(&h, "t2", PromptSpeed::Ordinary);
    tells(&mut h, false).await;
    goes(&mut h, "t2").await;
    assert_eq!(
        runs(&mut h, "t2", "standard", &off()).await,
        Said::default()
    );
    send(&h, "t3", PromptSpeed::Chosen);
    tells(&mut h, true).await;
    goes(&mut h, "t3").await;
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_prompt_stopped_while_it_waits_never_goes() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    send(&h, "t1", PromptSpeed::Chosen);
    let request = told(&mut h, true).await;
    h.tx.send(DriverCommand::Interrupt).expect("command");
    loop {
        if let DriverEvent::TurnEnded {
            turn_id,
            stop_reason,
            ..
        } = h.event().await
        {
            assert_eq!(
                (turn_id.as_str(), stop_reason),
                ("t1", StopReason::Cancelled)
            );
            break;
        }
    }
    let stop = h.wire().await;
    assert_eq!(stop["request"]["subtype"], "interrupt");
    reply(&h, &stop, Value::Null).await;
    reply(&h, &request, Value::Null).await;
    quiet(&mut h).await;
    // Told on meanwhile: the next prompt of Ghost's still waits for off.
    send(&h, "t2", PromptSpeed::Ordinary);
    tells(&mut h, false).await;
    goes(&mut h, "t2").await;
    h.stop().await;
}

/// Claude's first word may come before it has checked the person's own settings, and those may
/// have Fast on. A prompt of Ghost's does not rely on it.
#[tokio::test(start_paused = true)]
async fn a_first_word_that_is_not_certain_is_not_relied_on() {
    for reason in ["pending", "network_error", "extra_usage_disabled", ""] {
        let mut h = start(Some("opus"), None).await;
        opened(&mut h, json!({"fast_mode_disabled_reason": reason})).await;
        // The person's own prompt goes as their own Claude has it.
        send(&h, "t1", PromptSpeed::Chosen);
        goes(&mut h, "t1").await;
        runs(&mut h, "t1", "standard", &off()).await;
        h.stop().await;

        let mut h = start(Some("opus"), None).await;
        opened(&mut h, json!({"fast_mode_disabled_reason": reason})).await;
        send(&h, "t1", PromptSpeed::Ordinary);
        tells(&mut h, false).await;
        goes(&mut h, "t1").await;
        h.stop().await;

        // Nor does one whose person chose Standard here.
        let mut h = start(Some("opus"), Some("standard")).await;
        opened(&mut h, json!({"fast_mode_disabled_reason": reason})).await;
        send(&h, "t1", PromptSpeed::Chosen);
        tells(&mut h, false).await;
        goes(&mut h, "t1").await;
        h.stop().await;
    }
    // A model with one speed has nothing to take back.
    let mut h = start(Some("sonnet"), None).await;
    opened(&mut h, json!({"fast_mode_disabled_reason": "pending"})).await;
    send(&h, "t1", PromptSpeed::Ordinary);
    goes(&mut h, "t1").await;
    h.stop().await;
}

/// The person's own settings had it on, and Claude could say so only later.
#[tokio::test(start_paused = true)]
async fn fast_that_claude_turns_on_by_itself_is_shown_and_taken_back_from_ghosts_prompts() {
    let mut h = start(Some("opus"), None).await;
    let option = opened(&mut h, json!({"fast_mode_disabled_reason": "pending"})).await;
    assert_eq!(current(&option.expect("speeds")), "standard");
    send(&h, "t1", PromptSpeed::Chosen);
    goes(&mut h, "t1").await;
    let said = runs(&mut h, "t1", "fast", &on()).await;
    assert_eq!((said.speeds, said.notices), (fast(), vec![]));
    assert_eq!(current(&said.option.expect("shown")), "fast");
    send(&h, "t2", PromptSpeed::Ordinary);
    tells(&mut h, false).await;
    goes(&mut h, "t2").await;
    h.stop().await;
}

/// `/fast` is a message like any other. From the person it is their choice; from anybody else it
/// changes nothing for longer than Claude needs to say so.
#[tokio::test(start_paused = true)]
async fn claudes_own_fast_command_is_the_persons_choice_and_nobody_elses() {
    let mut h = start(Some("opus"), None).await;
    opened(&mut h, json!({})).await;
    says(&h, "t1", "/fast on", PromptSpeed::Chosen);
    goes(&mut h, "t1").await;
    begins(&h, &off()).await;
    let said = finishes(&mut h, "t1", "standard", &on()).await;
    assert_eq!(said.notices, [""; 0]);
    assert_eq!(current(&said.option.expect("shown")), "fast");
    send(&h, "t2", PromptSpeed::Chosen);
    goes(&mut h, "t2").await;
    assert_eq!(runs(&mut h, "t2", "fast", &on()).await.speeds, fast());
    says(&h, "t3", "/fast", PromptSpeed::Chosen);
    goes(&mut h, "t3").await;
    begins(&h, &on()).await;
    let said = finishes(&mut h, "t3", "standard", &off()).await;
    assert_eq!(said.notices, [""; 0], "it was asked for, so nothing failed");
    assert_eq!(current(&said.option.expect("shown")), "standard");
    send(&h, "t4", PromptSpeed::Chosen);
    goes(&mut h, "t4").await;
    runs(&mut h, "t4", "standard", &off()).await;

    // Typed by a bot, a schedule or a check: off again at once, and the choice does not move.
    says(&h, "t5", "/fast on", PromptSpeed::Ordinary);
    goes(&mut h, "t5").await;
    begins(&h, &on()).await;
    tells(&mut h, false).await;
    let said = finishes(&mut h, "t5", "standard", &off()).await;
    assert!(
        said.option
            .is_none_or(|option| current(&option) == "standard")
    );
    send(&h, "t6", PromptSpeed::Ordinary);
    goes(&mut h, "t6").await;
    h.stop().await;
}

/// A Claude that refuses the setting altogether still works for its person.
#[tokio::test(start_paused = true)]
async fn a_claude_that_knows_no_fast_setting_is_not_in_the_way() {
    let mut h = start(Some("opus"), Some("fast")).await;
    opened(&mut h, json!({})).await;
    for turn in ["t1", "t2"] {
        send(&h, turn, PromptSpeed::Chosen);
        if turn == "t1" {
            let request = told(&mut h, true).await;
            refuse(&h, &request, "Unknown setting").await;
        }
        goes(&mut h, turn).await;
        runs(&mut h, turn, "standard", &off()).await;
    }
    h.stop().await;
}
