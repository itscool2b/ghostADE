//! Speeds over ACP: an option of the session that every prompt runs at. What Ghost sends goes at
//! the ordinary one, the person's comes back with their next prompt, and nothing is claimed that
//! the agent did not say.

use super::*;
use ghost_protocol::session::{ConfigCategory, ConfigOption};

fn on() -> ConfigValue {
    ConfigValue::Toggle { value: true }
}

fn off() -> ConfigValue {
    ConfigValue::Toggle { value: false }
}

fn choice(value: &str) -> ConfigValue {
    ConfigValue::Choice {
        value: value.into(),
    }
}

/// Fast as a switch, as claude-acp sends it.
fn switch(on: bool) -> Value {
    json!({"id": "fast", "name": "Fast mode", "category": "model_config", "type": "boolean",
           "currentValue": on})
}

/// Speeds as a list.
fn list(current: &str) -> Value {
    json!({"id": "speed", "name": "Speed", "type": "select", "currentValue": current, "options": [
        {"value": "flex", "name": "Flex"}, {"value": "standard", "name": "Standard"},
        {"value": "fast", "name": "Fast"}, {"value": "ultrafast", "name": "Ultrafast"},
    ]})
}

fn model(current: &str) -> Value {
    json!({"id": "model", "name": "Model", "category": "model", "type": "select",
           "currentValue": current,
           "options": [{"value": "a", "name": "A"}, {"value": "b", "name": "B"}]})
}

fn options(entries: &[Value]) -> Value {
    json!({"configOptions": entries})
}

/// An agent whose session opens with `entries`, and with `saved` chosen earlier. The speed it
/// shows first.
async fn ready(
    dialect: &str,
    saved: Option<(&str, ConfigValue)>,
    entries: &[Value],
) -> (Harness, Option<ConfigOption>) {
    let mut setup = setup(dialect);
    if let Some((id, value)) = saved {
        setup.desired.insert(id.into(), value);
    }
    let mut harness = Harness::start(setup).await;
    let mut new = options(entries);
    new["sessionId"] = json!(SESSION);
    let events = open_with(&mut harness, init_result(), new).await;
    assert_eq!(notices(&events), [""; 0], "nothing is missing");
    let shown = shown(&events);
    (harness, shown)
}

/// The speed in the last options among `events`.
fn shown(events: &[DriverEvent]) -> Option<ConfigOption> {
    events.iter().rev().find_map(|event| match event {
        DriverEvent::Options(options) => Some(
            options
                .iter()
                .find(|option| option.category == ConfigCategory::Speed)
                .cloned(),
        ),
        _ => None,
    })?
}

fn speeds_of(events: &[DriverEvent]) -> Vec<Option<String>> {
    events
        .iter()
        .filter_map(|event| match event {
            DriverEvent::TurnSpeed { speed, .. } => Some(speed.clone()),
            _ => None,
        })
        .collect()
}

fn send(harness: &Harness, turn_id: &str, speed: PromptSpeed) {
    harness.command(DriverCommand::Prompt {
        turn: TurnRef {
            turn_id: turn_id.into(),
        },
        parts: vec![PromptPart::Text { text: "go".into() }],
        speed,
    });
}

/// The next request changes a speed to `value`, and nothing else went out before it.
async fn asks(harness: &mut Harness, id: &str, value: &ConfigValue) -> Value {
    let (request, params) = harness.request("session/set_config_option").await;
    let wanted = match value {
        ConfigValue::Toggle { value } => json!(value),
        ConfigValue::Choice { value } => json!(value),
    };
    assert_eq!(
        (&params["configId"], &params["value"]),
        (&json!(id), &wanted),
        "{params}"
    );
    request
}

/// Nothing goes out while nothing else happens.
async fn quiet(harness: &mut Harness) {
    tokio::time::sleep(Duration::from_millis(10)).await;
    harness.no_line();
}

/// The agent answers nothing for as long as it may take.
async fn silence() {
    tokio::time::sleep(DriverTimings::STANDARD.request + Duration::from_millis(1)).await;
}

/// The prompt leaves, and the agent ends its turn. What was said meanwhile.
async fn runs(harness: &mut Harness) -> Vec<DriverEvent> {
    let (id, _) = harness.request("session/prompt").await;
    harness.reply(&id, json!({"stopReason": "end_turn"}));
    harness.events_until(is_turn_ended).await
}

fn choose(
    harness: &Harness,
    id: &str,
    value: ConfigValue,
) -> oneshot::Receiver<Result<(), DriverError>> {
    let (reply, answer) = oneshot::channel();
    harness.command(DriverCommand::SetOption {
        option_id: id.into(),
        value,
        reply,
    });
    answer
}

fn fast() -> Vec<Option<String>> {
    vec![Some("Fast".into())]
}

#[tokio::test(start_paused = true)]
async fn a_saved_speed_is_asked_for_with_the_first_prompt() {
    let (mut h, shown_first) = ready("generic", Some(("fast", on())), &[switch(false)]).await;
    // Shown as the person left it, and not asked for while nothing runs.
    assert_eq!(shown_first.expect("a speed").current(), on());
    quiet(&mut h).await;
    send(&h, "T1", PromptSpeed::Chosen);
    let request = asks(&mut h, "fast", &on()).await;
    quiet(&mut h).await;
    h.reply(&request, options(&[switch(true)]));
    let events = runs(&mut h).await;
    assert_eq!((speeds_of(&events), notices(&events)), (fast(), Vec::new()));
    // It holds, so the next goes as it is.
    send(&h, "T2", PromptSpeed::Chosen);
    assert_eq!(speeds_of(&runs(&mut h).await), fast());
}

/// Saved for a model that had speeds; the one it opens with has none.
#[tokio::test(start_paused = true)]
async fn a_saved_speed_waits_without_a_word_for_a_model_that_has_it() {
    let (mut h, shown_first) = ready("generic", Some(("fast", on())), &[model("b")]).await;
    assert_eq!(shown_first, None);
    send(&h, "T1", PromptSpeed::Chosen);
    let events = runs(&mut h).await;
    assert_eq!((speeds_of(&events), notices(&events)), (vec![], Vec::new()));
    let answer = choose(&h, "model", choice("a"));
    let (request, _) = h.request("session/set_config_option").await;
    h.reply(&request, options(&[model("a"), switch(false)]));
    assert_eq!(answer.await.expect("answered"), Ok(()));
    let events = h
        .events_until(|event| matches!(event, DriverEvent::Options(_)))
        .await;
    assert_eq!(shown(&events).expect("a speed").current(), on());
    send(&h, "T2", PromptSpeed::Chosen);
    let request = asks(&mut h, "fast", &on()).await;
    h.reply(&request, options(&[model("a"), switch(true)]));
    assert_eq!(speeds_of(&runs(&mut h).await), fast());
}

#[tokio::test(start_paused = true)]
async fn a_prompt_of_ghosts_goes_at_the_ordinary_speed_and_the_persons_comes_back() {
    for (id, entry, faster, ordinary) in [
        (
            "fast",
            (|fast: bool| switch(fast)) as fn(bool) -> Value,
            on(),
            off(),
        ),
        (
            "speed",
            |fast: bool| list(if fast { "fast" } else { "standard" }),
            choice("fast"),
            choice("standard"),
        ),
    ] {
        let (mut h, _) = ready("generic", None, &[entry(false)]).await;
        let answer = choose(&h, id, faster.clone());
        let request = asks(&mut h, id, &faster).await;
        h.reply(&request, options(&[entry(true)]));
        assert_eq!(answer.await.expect("answered"), Ok(()));
        send(&h, "T1", PromptSpeed::Chosen);
        assert_eq!(speeds_of(&runs(&mut h).await), fast());

        send(&h, "T2", PromptSpeed::Ordinary);
        let request = asks(&mut h, id, &ordinary).await;
        // Not before the agent said yes.
        quiet(&mut h).await;
        h.reply(&request, options(&[entry(false)]));
        let events = runs(&mut h).await;
        assert_eq!((speeds_of(&events), notices(&events)), (vec![], Vec::new()));
        assert_eq!(
            shown(&events).expect("a speed").current(),
            faster,
            "the choice does not move"
        );

        send(&h, "T3", PromptSpeed::Chosen);
        let request = asks(&mut h, id, &faster).await;
        h.reply(&request, options(&[entry(true)]));
        assert_eq!(speeds_of(&runs(&mut h).await), fast());
    }
}

/// The agent's own settings have it fast, and nobody chose anything here.
#[tokio::test(start_paused = true)]
async fn a_speed_of_the_agents_own_comes_back_too() {
    let (mut h, shown_first) = ready("generic", None, &[switch(true)]).await;
    assert_eq!(shown_first.expect("a speed").current(), on());
    send(&h, "T1", PromptSpeed::Ordinary);
    let request = asks(&mut h, "fast", &off()).await;
    h.reply(&request, options(&[switch(false)]));
    let events = runs(&mut h).await;
    assert_eq!(shown(&events).expect("a speed").current(), on());
    send(&h, "T2", PromptSpeed::Chosen);
    let request = asks(&mut h, "fast", &on()).await;
    h.reply(&request, options(&[switch(true)]));
    runs(&mut h).await;
}

/// A slower speed costs less, so Ghost leaves it alone.
#[tokio::test(start_paused = true)]
async fn a_slower_speed_stays_for_a_prompt_of_ghosts() {
    let (mut h, _) = ready("generic", None, &[list("flex")]).await;
    send(&h, "T1", PromptSpeed::Ordinary);
    let events = runs(&mut h).await;
    assert_eq!((speeds_of(&events), notices(&events)), (vec![], Vec::new()));
}

#[tokio::test(start_paused = true)]
async fn a_speed_chosen_for_one_prompt_is_that_prompts_alone() {
    let (mut h, _) = ready("generic", None, &[list("standard")]).await;
    send(&h, "T1", PromptSpeed::Exactly(choice("ultrafast")));
    let request = asks(&mut h, "speed", &choice("ultrafast")).await;
    h.reply(&request, options(&[list("ultrafast")]));
    let events = runs(&mut h).await;
    assert_eq!(speeds_of(&events), [Some("Ultrafast".to_owned())]);
    assert_eq!(
        shown(&events).expect("a speed").current(),
        choice("standard")
    );
    send(&h, "T2", PromptSpeed::Chosen);
    let request = asks(&mut h, "speed", &choice("standard")).await;
    h.reply(&request, options(&[list("standard")]));
    assert_eq!(speeds_of(&runs(&mut h).await), []);
    // One this agent does not have is the ordinary speed.
    send(&h, "T3", PromptSpeed::Exactly(choice("warp")));
    assert_eq!(speeds_of(&runs(&mut h).await), []);
}

#[tokio::test(start_paused = true)]
async fn a_prompt_that_cannot_be_brought_down_is_not_sent() {
    enum Answer {
        Refuses,
        Nothing,
        YesAndStays,
    }
    for (answer, message) in [
        (
            Answer::Refuses,
            "Fake Agent stayed at Fast (not on this plan), so this prompt was not sent.",
        ),
        (
            Answer::Nothing,
            "Fake Agent may still be at Fast (the agent did not answer within 30 seconds), so this prompt was not sent.",
        ),
        (
            Answer::YesAndStays,
            "Fake Agent stayed at Fast (it kept the speed it had), so this prompt was not sent.",
        ),
    ] {
        let (mut h, _) = ready("generic", None, &[switch(true)]).await;
        send(&h, "T1", PromptSpeed::Ordinary);
        let request = asks(&mut h, "fast", &off()).await;
        match answer {
            Answer::Refuses => h.reply_error(&request, -32602, "not on this plan"),
            Answer::Nothing => silence().await,
            Answer::YesAndStays => h.reply(&request, options(&[switch(true)])),
        }
        let events = h.events_until(is_turn_ended).await;
        let (turn, reason, _, error) = turn_ended(&events);
        assert_eq!((turn.as_str(), reason), ("T1", StopReason::Error));
        let error = error.expect("why");
        assert_eq!(
            (error.kind, error.message.as_str()),
            (ErrorKind::NotSent, message)
        );
        quiet(&mut h).await;
        // The next asks again, and the person's own goes as it is.
        send(&h, "T2", PromptSpeed::Ordinary);
        let request = asks(&mut h, "fast", &off()).await;
        h.reply(&request, options(&[switch(false)]));
        assert_eq!(speeds_of(&runs(&mut h).await), []);
    }
}

#[tokio::test(start_paused = true)]
async fn a_faster_speed_that_does_not_come_is_said_once_and_the_prompt_goes() {
    let (mut h, _) = ready("generic", Some(("fast", on())), &[switch(false)]).await;
    send(&h, "T1", PromptSpeed::Chosen);
    let request = asks(&mut h, "fast", &on()).await;
    h.reply_error(&request, -32602, "Fast mode is not available on this plan");
    let events = runs(&mut h).await;
    assert_eq!(speeds_of(&events), []);
    assert_eq!(
        notices(&events),
        [
            "Fake Agent did not switch to Fast (Fast mode is not available on this plan). It goes on at the speed it had."
        ]
    );
    assert_eq!(shown(&events).expect("a speed").current(), off());
    send(&h, "T2", PromptSpeed::Chosen);
    assert_eq!(notices(&runs(&mut h).await), [""; 0]);

    // Nothing answered: it may have done it after all, so the next prompt makes certain.
    let (mut h, _) = ready("generic", Some(("fast", on())), &[switch(false)]).await;
    send(&h, "T1", PromptSpeed::Chosen);
    asks(&mut h, "fast", &on()).await;
    silence().await;
    let events = runs(&mut h).await;
    assert_eq!(notices(&events).len(), 1);
    assert_eq!(shown(&events).expect("a speed").current(), off());
    send(&h, "T2", PromptSpeed::Ordinary);
    asks(&mut h, "fast", &off()).await;
    silence().await;
    let events = h.events_until(is_turn_ended).await;
    let error = turn_ended(&events).3.expect("not sent");
    assert_eq!(error.kind, ErrorKind::NotSent);
    assert!(error.message.contains("may still be at Fast"), "{error:?}");
    send(&h, "T3", PromptSpeed::Chosen);
    let request = asks(&mut h, "fast", &off()).await;
    h.reply(&request, options(&[switch(false)]));
    runs(&mut h).await;
}

#[tokio::test(start_paused = true)]
async fn what_the_person_chooses_during_a_prompt_of_ghosts_holds_from_their_next() {
    let (mut h, _) = ready("generic", None, &[list("fast")]).await;
    send(&h, "T1", PromptSpeed::Ordinary);
    let request = asks(&mut h, "speed", &choice("standard")).await;
    // While it waits, and while it runs.
    assert_eq!(
        answered_now(choose(&h, "speed", choice("ultrafast"))).await,
        Ok(())
    );
    h.reply(&request, options(&[list("standard")]));
    let (prompt, _) = h.request("session/prompt").await;
    assert_eq!(
        answered_now(choose(&h, "speed", choice("fast"))).await,
        Ok(())
    );
    // One it does not have is refused as ever.
    let refused = answered_now(choose(&h, "speed", choice("warp"))).await;
    assert!(refused.is_err(), "{refused:?}");
    quiet(&mut h).await;
    h.reply(&prompt, json!({"stopReason": "end_turn"}));
    let events = h.events_until(is_turn_ended).await;
    assert_eq!(speeds_of(&events), []);
    assert_eq!(shown(&events).expect("a speed").current(), choice("fast"));
    send(&h, "T2", PromptSpeed::Chosen);
    let request = asks(&mut h, "speed", &choice("fast")).await;
    h.reply(&request, options(&[list("fast")]));
    assert_eq!(speeds_of(&runs(&mut h).await), fast());
}

#[tokio::test(start_paused = true)]
async fn what_the_agent_changes_itself_is_the_persons_and_never_ghosts() {
    let update = |h: &Harness, on: bool| {
        h.update(json!({"sessionUpdate": "config_option_update", "configOptions": [switch(on)]}));
    };
    let (mut h, _) = ready("generic", Some(("fast", off())), &[switch(false)]).await;
    // The person's own turn, in which they told the agent itself to be fast.
    send(&h, "T1", PromptSpeed::Chosen);
    let (prompt, _) = h.request("session/prompt").await;
    update(&h, true);
    let events = h
        .events_until(|event| matches!(event, DriverEvent::TurnSpeed { .. }))
        .await;
    assert_eq!(speeds_of(&events), fast());
    assert_eq!(shown(&events).expect("a speed").current(), on());
    h.reply(&prompt, json!({"stopReason": "end_turn"}));
    h.events_until(is_turn_ended).await;
    send(&h, "T2", PromptSpeed::Chosen);
    assert_eq!(speeds_of(&runs(&mut h).await), fast(), "asked for nothing");

    // The same in a prompt of Ghost's: passed on, taken back once, and the choice stays.
    update(&h, false);
    events_before_marker(&mut h, "off again").await;
    send(&h, "T3", PromptSpeed::Ordinary);
    let (prompt, _) = h.request("session/prompt").await;
    update(&h, true);
    let request = asks(&mut h, "fast", &off()).await;
    h.reply(&request, options(&[switch(false)]));
    update(&h, true);
    quiet(&mut h).await;
    h.reply(&prompt, json!({"stopReason": "end_turn"}));
    let events = h.events_until(is_turn_ended).await;
    assert_eq!(
        speeds_of(&events),
        [Some("Fast".to_owned()), None, Some("Fast".to_owned())]
    );
    assert_eq!(shown(&events).expect("a speed").current(), off());
    send(&h, "T4", PromptSpeed::Ordinary);
    let request = asks(&mut h, "fast", &off()).await;
    h.reply(&request, options(&[switch(false)]));
    runs(&mut h).await;
}

#[tokio::test(start_paused = true)]
async fn another_model_keeps_the_choice() {
    let (mut h, _) = ready("generic", None, &[model("a"), switch(false)]).await;
    let answer = choose(&h, "fast", on());
    let request = asks(&mut h, "fast", &on()).await;
    h.reply(&request, options(&[model("a"), switch(true)]));
    assert_eq!(answer.await.expect("answered"), Ok(()));
    // A model without a speed, and back to one whose speed starts at the ordinary one.
    for (name, entries, speed) in [
        ("b", vec![model("b")], None),
        ("a", vec![model("a"), switch(false)], Some(on())),
    ] {
        let answer = choose(&h, "model", choice(name));
        let (request, _) = h.request("session/set_config_option").await;
        h.reply(&request, options(&entries));
        assert_eq!(answer.await.expect("answered"), Ok(()));
        let marker = format!("on {name}");
        let events = events_before_marker(&mut h, &marker).await;
        assert_eq!(shown(&events).map(|option| option.current()), speed);
        assert_eq!(notices(&events), [""; 0]);
    }
    send(&h, "T1", PromptSpeed::Chosen);
    let request = asks(&mut h, "fast", &on()).await;
    h.reply(&request, options(&[model("a"), switch(true)]));
    assert_eq!(speeds_of(&runs(&mut h).await), fast());
}

#[tokio::test(start_paused = true)]
async fn a_change_the_agent_only_says_yes_to_is_a_refusal() {
    let (mut h, _) = ready("generic", None, &[switch(false)]).await;
    let answer = choose(&h, "fast", on());
    let request = asks(&mut h, "fast", &on()).await;
    h.reply(&request, options(&[switch(false)]));
    let refused = answer.await.expect("answered").expect_err("it stayed");
    assert_eq!(
        refused.message,
        "Fake Agent did not change its speed: it kept the speed it had."
    );
    send(&h, "T1", PromptSpeed::Chosen);
    assert_eq!(speeds_of(&runs(&mut h).await), []);
}

#[tokio::test(start_paused = true)]
async fn a_prompt_stopped_while_it_waits_for_its_speed_never_goes() {
    let (mut h, _) = ready("generic", None, &[switch(true)]).await;
    send(&h, "T1", PromptSpeed::Ordinary);
    let request = asks(&mut h, "fast", &off()).await;
    h.command(DriverCommand::Interrupt);
    let events = h.events_until(is_turn_ended).await;
    assert_eq!(turn_ended(&events).1, StopReason::Cancelled);
    h.reply(&request, options(&[switch(false)]));
    quiet(&mut h).await;
    // The person's next still gets the speed the agent had.
    send(&h, "T2", PromptSpeed::Chosen);
    let request = asks(&mut h, "fast", &on()).await;
    h.reply(&request, options(&[switch(true)]));
    assert_eq!(speeds_of(&runs(&mut h).await), fast());
}

#[tokio::test(start_paused = true)]
async fn each_agent_says_what_faster_costs_as_far_as_its_maker_does() {
    let note = |shown: Option<ConfigOption>| shown.expect("a speed").note.expect("what it costs");
    let (_h, shown) = ready("generic", None, &[switch(false)]).await;
    assert!(note(shown).contains("up to the agent's maker"));
    for (dialect, words) in [
        ("claude-acp", "usage credits instead of your plan"),
        ("codex-acp", "plan's allowance or credits"),
    ] {
        // Their session needs their own startup, which is not what this is about.
        let mut speeds = speed::Speeds::default();
        let option = options::parse_config_option(&switch(false)).expect("parses");
        let shown = speeds.show(vec![option], dialect).pop();
        assert!(note(shown).contains(words), "{dialect}");
        assert!(!speeds.choose("fast", on()), "nothing was chosen before");
    }
}
