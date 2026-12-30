//! The demo agent's speeds, which every check of the app's own speed controls stands on.

use super::*;

fn choice(value: &str) -> ConfigValue {
    ConfigValue::Choice {
        value: value.into(),
    }
}

async fn set(demo: &Demo, id: &str, value: ConfigValue) -> Result<(), DriverError> {
    let (reply, answer) = oneshot::channel();
    demo.command(DriverCommand::SetOption {
        option_id: id.into(),
        value,
        reply,
    });
    answer.await.expect("answered")
}

/// The speed among the last options, by its id and value.
async fn shown(demo: &mut Demo) -> Option<(String, ConfigValue)> {
    let events = demo
        .until(|event| matches!(event, DriverEvent::Options(_)))
        .await;
    let Some(DriverEvent::Options(options)) = events.last() else {
        panic!("Options");
    };
    options
        .iter()
        .find(|option| option.category == ConfigCategory::Speed)
        .map(|option| (option.id.clone(), option.current()))
}

/// The speeds passed on for one turn at `rule`.
async fn runs(demo: &mut Demo, rule: PromptSpeed) -> Vec<Option<String>> {
    demo.command(DriverCommand::Prompt {
        turn: TurnRef {
            turn_id: "t".into(),
        },
        parts: vec![PromptPart::Text { text: "hi".into() }],
        speed: rule,
    });
    demo.until(is_turn_ended)
        .await
        .into_iter()
        .filter_map(|event| match event {
            DriverEvent::TurnSpeed { speed, .. } => Some(speed),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn each_model_has_its_own_speeds_and_keeps_what_was_chosen_for_it() {
    let (mut demo, _) = Demo::ready().await;
    let on = ConfigValue::Toggle { value: true };
    assert_eq!(set(&demo, "fast", on.clone()).await, Ok(()));
    assert_eq!(shown(&mut demo).await, Some(("fast".into(), on.clone())));
    assert_eq!(set(&demo, "model", choice("mock-smart")).await, Ok(()));
    let standard = Some(("speed".to_owned(), choice("standard")));
    assert_eq!(shown(&mut demo).await, standard);
    assert_eq!(set(&demo, "speed", choice("ultrafast")).await, Ok(()));
    let ultrafast = Some(("speed".to_owned(), choice("ultrafast")));
    assert_eq!(shown(&mut demo).await, ultrafast);
    assert_eq!(set(&demo, "model", choice("mock-plain")).await, Ok(()));
    assert_eq!(shown(&mut demo).await, None);
    assert!(set(&demo, "speed", choice("fast")).await.is_err());
    assert_eq!(set(&demo, "model", choice("mock-smart")).await, Ok(()));
    assert_eq!(shown(&mut demo).await, ultrafast);
    assert_eq!(set(&demo, "model", choice("mock-fast")).await, Ok(()));
    assert_eq!(shown(&mut demo).await, Some(("fast".into(), on)));
}

#[tokio::test(start_paused = true)]
async fn a_turn_says_that_it_ran_fast_and_a_prompt_of_ghosts_never_does() {
    let (mut demo, _) = Demo::ready().await;
    assert_eq!(runs(&mut demo, PromptSpeed::Chosen).await, []);
    assert_eq!(
        set(&demo, "fast", ConfigValue::Toggle { value: true }).await,
        Ok(())
    );
    let fast = [Some("Fast".to_owned())];
    assert_eq!(runs(&mut demo, PromptSpeed::Chosen).await, fast);
    assert_eq!(runs(&mut demo, PromptSpeed::Ordinary).await, []);
    assert_eq!(set(&demo, "model", choice("mock-smart")).await, Ok(()));
    assert_eq!(runs(&mut demo, PromptSpeed::Chosen).await, []);
    assert_eq!(
        runs(&mut demo, PromptSpeed::Exactly(choice("ultrafast"))).await,
        [Some("Ultrafast".to_owned())]
    );
}

#[tokio::test(start_paused = true)]
async fn a_saved_speed_waits_for_its_model_without_a_word() {
    let saved = BTreeMap::from([("speed".to_owned(), choice("fast"))]);
    let mut demo = Demo::start_with(MockBehavior::default(), setup(Autonomy::FullAuto, saved));
    let events = demo
        .until(|event| matches!(event, DriverEvent::Ready(_)))
        .await;
    assert!(!events.iter().any(|event| matches!(
        event,
        DriverEvent::Event {
            event: GhostEvent::Notice { .. },
            ..
        }
    )));
    assert_eq!(set(&demo, "model", choice("mock-smart")).await, Ok(()));
    assert_eq!(
        shown(&mut demo).await,
        Some(("speed".into(), choice("fast")))
    );
}
