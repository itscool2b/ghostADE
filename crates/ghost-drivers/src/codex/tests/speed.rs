//! The speeds of a Codex model: offered, chosen, sent with every turn, taken back, and named only
//! as Codex reports them.
use super::*;
use crate::driver::{DriverError, PermissionOutcome, PromptSpeed};
use ghost_protocol::session::{ConfigCategory, ConfigKind, ConfigOption, ConfigValue};

fn choice(value: &str) -> ConfigValue {
    ConfigValue::Choice {
        value: value.into(),
    }
}

/// Opens a thread on `model-a` (Fast and Ultrafast), beside `model-b`, which has one speed. The
/// thread's own tier is `tier`.
async fn opened(h: &mut Harness, tier: Value) -> Value {
    let init = h.wire().await;
    h.send(json!({"id":init["id"],"result":{"userAgent":"codex/0.180.0"}}));
    assert_eq!(h.wire().await["method"], "initialized");
    let open = h.wire().await;
    let models = h.wire().await;
    assert_eq!(models["method"], "model/list");
    let efforts = json!([{"reasoningEffort":"medium","description":"Balanced"}]);
    h.send(json!({"id":models["id"],"result":{"data":[
        {"id":"a","model":"model-a","displayName":"Model A","description":"","defaultReasoningEffort":"medium","supportedReasoningEfforts":efforts,"defaultServiceTier":null,
         "serviceTiers":[{"id":"priority","name":"Fast","description":"2x speed, increased usage"},{"id":"ultrafast","name":"Ultrafast","description":"Up to 4.5x speed"},{"name":"No id"}]},
        {"id":"b","model":"model-b","displayName":"Model B","description":"","defaultReasoningEffort":"medium","supportedReasoningEfforts":efforts,"serviceTiers":[]},
    ],"nextCursor":null}}));
    h.send(json!({"id":open["id"],"result":{"thread":{"id":"thread-1","status":{"type":"idle"}},"model":"model-a","approvalPolicy":"untrusted","approvalsReviewer":"user","sandbox":{"type":"readOnly"},"serviceTier":tier}}));
    loop {
        if let DriverEvent::Ready(_) = h.event().await {
            return open;
        }
    }
}

/// The next options' speed, if they have one.
async fn speeds(h: &mut Harness) -> Option<ConfigOption> {
    loop {
        if let DriverEvent::Options(options) = h.event().await {
            return options
                .into_iter()
                .find(|option| option.category == ConfigCategory::Speed);
        }
    }
}

fn shown(option: Option<ConfigOption>) -> (String, Vec<String>) {
    match option.expect("the model has speeds").kind {
        ConfigKind::Select { current, choices } => (
            current,
            choices.into_iter().map(|choice| choice.value).collect(),
        ),
        ConfigKind::Toggle { .. } => panic!("speeds are a list"),
    }
}

async fn set(h: &Harness, id: &str, value: ConfigValue) -> Result<(), DriverError> {
    let (reply, wait) = tokio::sync::oneshot::channel();
    h.tx.send(DriverCommand::SetOption {
        option_id: id.into(),
        value,
        reply,
    })
    .unwrap();
    wait.await.unwrap()
}

/// Sends a prompt of the person's, starts its turn as `native` and returns what went out.
async fn turn(h: &mut Harness, id: &str, native: &str) -> Value {
    turn_at(h, id, native, PromptSpeed::Chosen).await
}

/// The same with a prompt that runs at `rule`.
async fn turn_at(h: &mut Harness, id: &str, native: &str, rule: PromptSpeed) -> Value {
    h.tx.send(DriverCommand::Prompt {
        turn: TurnRef { turn_id: id.into() },
        parts: vec![PromptPart::Text {
            text: "hello".into(),
        }],
        speed: rule,
    })
    .unwrap();
    let request = h.wire().await;
    assert_eq!(request["method"], "turn/start");
    h.send(json!({"id":request["id"],"result":{"turn":{"id":native,"status":"inProgress","items":[]}}}));
    request["params"].clone()
}

fn settings(h: &Harness, tier: Value) {
    h.send(json!({"method":"thread/settings/updated","params":{"threadId":"thread-1","threadSettings":{"model":"model-a","serviceTier":tier}}}));
}

/// Ends the open turn and returns the speeds passed on for it, in order.
async fn finish(h: &mut Harness, native: &str) -> Vec<Option<String>> {
    h.send(json!({"method":"turn/completed","params":{"threadId":"thread-1","turn":{"id":native,"status":"completed","items":[]}}}));
    h.send(json!({"method":"thread/status/changed","params":{"threadId":"thread-1","status":{"type":"idle"}}}));
    let mut speeds = Vec::new();
    loop {
        match h.event().await {
            DriverEvent::TurnSpeed { speed, .. } => speeds.push(speed),
            DriverEvent::TurnEnded { .. } => break,
            _ => {}
        }
    }
    while !matches!(h.event().await, DriverEvent::RunState { idle: true }) {}
    speeds
}

#[tokio::test(start_paused = true)]
async fn a_model_offers_its_speeds_and_each_turn_carries_the_chosen_one() {
    let mut h = Harness::start().await;
    opened(&mut h, Value::Null).await;
    assert!(set(&h, "speed", choice("priority")).await.is_ok());
    let (current, values) = shown(speeds(&mut h).await);
    assert_eq!(current, "priority");
    // The tier without an id is left out and the model stays.
    assert_eq!(values, ["standard", "priority", "ultrafast"]);

    let first = turn(&mut h, "t1", "n1").await;
    assert_eq!(first["serviceTier"], "priority");
    settings(&h, json!("priority"));
    assert_eq!(finish(&mut h, "n1").await, [Some("Fast".to_owned())]);

    // The next one names it again, and Codex has nothing new to report: it is still fast.
    let second = turn(&mut h, "t2", "n2").await;
    assert_eq!(second["serviceTier"], "priority");
    assert_eq!(finish(&mut h, "n2").await, [Some("Fast".to_owned())]);

    // Taken back: the ordinary speed goes by its name, because a tier holds for later turns.
    assert!(set(&h, "speed", choice("standard")).await.is_ok());
    let third = turn(&mut h, "t3", "n3").await;
    assert_eq!(third["serviceTier"], "default");
    settings(&h, json!("default"));
    assert_eq!(finish(&mut h, "n3").await, []);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn nothing_chosen_here_sends_no_speed_and_shows_what_codex_has() {
    let mut h = Harness::start().await;
    opened(&mut h, json!("priority")).await;
    let sent = turn(&mut h, "t1", "n1").await;
    assert!(sent.get("serviceTier").is_none());
    // The person's own Codex settings made it fast, and Codex says so.
    assert_eq!(finish(&mut h, "n1").await, [Some("Fast".to_owned())]);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_turn_is_named_fast_only_once_codex_says_it_is() {
    let mut h = Harness::start().await;
    opened(&mut h, json!("default")).await;
    assert!(set(&h, "speed", choice("ultrafast")).await.is_ok());
    assert_eq!(turn(&mut h, "t1", "n1").await["serviceTier"], "ultrafast");
    // Asked for and not confirmed: nothing is claimed.
    assert_eq!(finish(&mut h, "n1").await, []);
    assert_eq!(turn(&mut h, "t2", "n2").await["serviceTier"], "ultrafast");
    settings(&h, json!("ultrafast"));
    assert_eq!(finish(&mut h, "n2").await, [Some("Ultrafast".to_owned())]);
    // The turn after a fast one is not called fast while Codex still reports the old speed.
    assert!(set(&h, "speed", choice("standard")).await.is_ok());
    assert_eq!(turn(&mut h, "t3", "n3").await["serviceTier"], "default");
    assert_eq!(finish(&mut h, "n3").await, []);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_model_without_speeds_takes_the_choice_away_and_brings_it_back() {
    let mut h = Harness::start().await;
    opened(&mut h, Value::Null).await;
    assert!(set(&h, "speed", choice("priority")).await.is_ok());
    assert_eq!(shown(speeds(&mut h).await).0, "priority");

    assert!(set(&h, "model", choice("model-b")).await.is_ok());
    assert_eq!(speeds(&mut h).await, None);
    // The thread would keep the last tier: it is told the ordinary speed.
    assert_eq!(turn(&mut h, "t1", "n1").await["serviceTier"], "default");
    assert_eq!(finish(&mut h, "n1").await, []);
    assert!(set(&h, "speed", choice("priority")).await.is_err());

    assert!(set(&h, "model", choice("model-a")).await.is_ok());
    assert_eq!(shown(speeds(&mut h).await).0, "priority");
    assert_eq!(turn(&mut h, "t2", "n2").await["serviceTier"], "priority");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_saved_speed_is_asked_for_from_the_first_turn() {
    let mut saved = setup();
    saved.desired.insert("speed".into(), choice("priority"));
    let mut h = Harness::start_with(saved).await;
    opened(&mut h, Value::Null).await;
    assert_eq!(turn(&mut h, "t1", "n1").await["serviceTier"], "priority");
    h.stop().await;

    // One the model no longer has is the ordinary speed, without a word.
    let mut saved = setup();
    saved.desired.insert("speed".into(), choice("warp"));
    let mut h = Harness::start_with(saved).await;
    opened(&mut h, Value::Null).await;
    assert_eq!(turn(&mut h, "t1", "n1").await["serviceTier"], "default");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn an_unknown_speed_is_refused_and_changes_nothing() {
    let mut h = Harness::start().await;
    opened(&mut h, Value::Null).await;
    assert!(set(&h, "speed", choice("warp")).await.is_err());
    assert!(
        set(&h, "speed", ConfigValue::Toggle { value: true })
            .await
            .is_err()
    );
    assert!(
        turn(&mut h, "t1", "n1").await.get("serviceTier").is_none(),
        "nothing was chosen"
    );
    h.stop().await;
}

/// Every turn of Ghost's names the ordinary speed, whatever the chat is set to, and the person's
/// next names theirs again: a tier holds for the turns after it.
#[tokio::test(start_paused = true)]
async fn a_prompt_of_ghosts_names_the_ordinary_speed_and_the_choice_comes_back() {
    let mut h = Harness::start().await;
    opened(&mut h, Value::Null).await;
    assert!(set(&h, "speed", choice("priority")).await.is_ok());
    assert_eq!(shown(speeds(&mut h).await).0, "priority");
    assert_eq!(turn(&mut h, "t1", "n1").await["serviceTier"], "priority");
    settings(&h, json!("priority"));
    assert_eq!(finish(&mut h, "n1").await, [Some("Fast".to_owned())]);

    let sent = turn_at(&mut h, "t2", "n2", PromptSpeed::Ordinary).await;
    assert_eq!(sent["serviceTier"], "default");
    settings(&h, json!("default"));
    assert_eq!(finish(&mut h, "n2").await, []);

    // One that was chosen for a single prompt, and one Codex does not have.
    let sent = turn_at(
        &mut h,
        "t3",
        "n3",
        PromptSpeed::Exactly(choice("ultrafast")),
    )
    .await;
    assert_eq!(sent["serviceTier"], "ultrafast");
    settings(&h, json!("ultrafast"));
    assert_eq!(finish(&mut h, "n3").await, [Some("Ultrafast".to_owned())]);
    let sent = turn_at(&mut h, "t4", "n4", PromptSpeed::Exactly(choice("warp"))).await;
    assert_eq!(sent["serviceTier"], "default");
    settings(&h, json!("default"));
    assert_eq!(finish(&mut h, "n4").await, []);

    assert_eq!(turn(&mut h, "t5", "n5").await["serviceTier"], "priority");
    // What the chat is set to never moved.
    assert!(set(&h, "effort", choice("medium")).await.is_ok());
    assert_eq!(shown(speeds(&mut h).await).0, "priority");
    h.stop().await;
}

/// The person's own Codex settings made the thread fast, and nobody chose anything in Ghost.
#[tokio::test(start_paused = true)]
async fn a_threads_own_speed_comes_back_after_a_prompt_of_ghosts() {
    let mut h = Harness::start().await;
    opened(&mut h, json!("priority")).await;
    let sent = turn_at(&mut h, "t1", "n1", PromptSpeed::Ordinary).await;
    assert_eq!(sent["serviceTier"], "default");
    settings(&h, json!("default"));
    assert_eq!(finish(&mut h, "n1").await, []);
    assert!(set(&h, "effort", choice("medium")).await.is_ok());
    assert_eq!(
        shown(speeds(&mut h).await).0,
        "priority",
        "it is still the chat's"
    );
    assert_eq!(turn(&mut h, "t2", "n2").await["serviceTier"], "priority");
    h.stop().await;

    // A slower one of theirs costs less, so it stays for Ghost's own prompts too.
    let mut h = Harness::start().await;
    opened(&mut h, json!("flex")).await;
    let sent = turn_at(&mut h, "t1", "n1", PromptSpeed::Ordinary).await;
    assert_eq!(sent["serviceTier"], "flex");
    h.stop().await;
}

/// An approved plan is carried out by a turn that Codex' driver starts itself.
#[tokio::test(start_paused = true)]
async fn an_approved_plan_runs_at_the_speed_of_its_prompt() {
    for (rule, tier) in [
        (PromptSpeed::Chosen, "priority"),
        (PromptSpeed::Ordinary, "default"),
        (PromptSpeed::Exactly(choice("ultrafast")), "ultrafast"),
    ] {
        let mut h = Harness::start().await;
        opened(&mut h, Value::Null).await;
        assert!(set(&h, "speed", choice("priority")).await.is_ok());
        // `wire` answers the list of modes, so they are there once the first turn went out.
        turn(&mut h, "t0", "n0").await;
        finish(&mut h, "n0").await;
        assert!(
            set(&h, crate::controls::WORKFLOW, choice("plan"))
                .await
                .is_ok()
        );
        let sent = turn_at(&mut h, "t1", "n1", rule).await;
        assert_eq!(sent["serviceTier"], tier);
        h.send(json!({"method":"item/completed","params":{"threadId":"thread-1","turnId":"n1","item":{"id":"p","type":"plan","text":"# Plan"}}}));
        h.send(json!({"method":"thread/status/changed","params":{"threadId":"thread-1","status":{"type":"idle"}}}));
        h.send(json!({"method":"turn/completed","params":{"threadId":"thread-1","turn":{"id":"n1","status":"completed"}}}));
        let request = loop {
            if let DriverEvent::Permission { request, .. } = h.event().await {
                break request;
            }
        };
        h.tx.send(DriverCommand::RespondPermission {
            request_id: request.request_id,
            outcome: PermissionOutcome::Selected("allow".into()),
        })
        .unwrap();
        let next = h.wire().await;
        assert_eq!(next["method"], "turn/start");
        assert_eq!(next["params"]["serviceTier"], tier);
        h.stop().await;
    }
}
