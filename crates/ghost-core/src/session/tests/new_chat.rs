//! What New chat shows before there is a chat, and that the chat then starts with exactly that
//! (`session/actor/start.rs`).

use super::*;
use ghost_drivers::factory::StandardDriverFactory;
use ghost_protocol::session::{ConfigCategory, ConfigOption, ConfigValue};
use ghost_protocol::start::{NewChatLists, StartChoices};
use ghost_protocol::{Autonomy, GhostEvent};

const FAST: ConfigValue = ConfigValue::Toggle { value: true };
const ORDINARY: ConfigValue = ConfigValue::Toggle { value: false };

fn choice(value: &str) -> ConfigValue {
    ConfigValue::Choice {
        value: value.into(),
    }
}

fn choices(options: &[(&str, ConfigValue)]) -> StartChoices {
    StartChoices {
        options: options
            .iter()
            .map(|(id, value)| ((*id).to_owned(), value.clone()))
            .collect(),
        ..StartChoices::default()
    }
}

fn demo() -> Rig {
    rig_with(
        StandardDriverFactory::new(),
        WriterConfig::STANDARD,
        Knobs::STANDARD,
    )
}

/// What the lists stand at: model, thinking level and speed.
type Set = (
    Option<ConfigValue>,
    Option<ConfigValue>,
    Option<ConfigValue>,
);

fn set(options: &[ConfigOption]) -> Set {
    let of = |category| {
        options
            .iter()
            .find(|option| option.category == category)
            .map(ConfigOption::current)
    };
    (
        of(ConfigCategory::Model),
        of(ConfigCategory::Effort),
        of(ConfigCategory::Speed),
    )
}

async fn shown(rig: &Rig, choices: &StartChoices) -> NewChatLists {
    rig.manager
        .new_chat_lists("mock", None, choices, false, false)
        .await
        .expect("lists")
}

/// The demo agent has run with each of its models, so New chat knows them all.
async fn known(rig: &Rig) {
    for model in [None, Some("mock-smart"), Some("mock-plain")] {
        let chosen: Vec<_> = model
            .map(|model| ("model", choice(model)))
            .into_iter()
            .collect();
        let (chat, _) = begun(rig, choices(&chosen)).await;
        rig.manager.stop(&chat).await.unwrap();
        status(rig, &chat, SessionStatus::Stopped).await;
    }
}

/// Makes a chat with `choices`, waits until its agent runs, and reads what it runs with.
async fn begun(rig: &Rig, choices: StartChoices) -> (String, SessionLists) {
    let chat = rig
        .manager
        .create_chat_with("mock", &rig.folder, choices)
        .await
        .unwrap();
    status(rig, &chat.id, SessionStatus::Ready).await;
    let lists = rig.manager.lists(&chat.id).await.unwrap();
    (chat.id, lists)
}

#[tokio::test]
async fn an_agent_that_never_ran_shows_its_access_and_says_that_its_models_are_not_known() {
    let rig = demo();
    let new = shown(&rig, &StartChoices::default()).await;
    assert!(!new.known && !new.can_ask && new.lists.options.is_empty());
    let access: Vec<_> = new
        .lists
        .controls
        .access
        .choices
        .iter()
        .map(|choice| choice.value.as_str())
        .collect();
    assert_eq!(
        access,
        ["legacy:full_auto", "legacy:auto_edit", "legacy:ask"]
    );
    // It can be chosen already, and nothing blocks the chat.
    let ask = StartChoices {
        access: Some("legacy:ask".into()),
        ..StartChoices::default()
    };
    let effective = shown(&rig, &ask).await.lists.controls.access.effective;
    assert_eq!(effective.as_deref(), Some("legacy:ask"));
    let (_, lists) = begun(&rig, ask).await;
    assert_eq!(lists.autonomy.requested, Autonomy::Ask);
    assert!(
        rig.manager
            .new_chat_lists("nobody", None, &StartChoices::default(), false, false)
            .await
            .is_err()
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The rule New chat stands on: a chat starts with what its lists showed, whatever was chosen.
#[tokio::test]
async fn a_chat_starts_with_what_new_chat_showed() {
    let rig = demo();
    known(&rig).await;
    let fast = || (Some(choice("mock-fast")), Some(choice("medium")));
    for (chosen, expected) in [
        // Nothing chosen: the agent's own start, at the ordinary speed.
        (choices(&[]), (fast().0, fast().1, Some(ORDINARY))),
        (choices(&[("fast", FAST)]), (fast().0, fast().1, Some(FAST))),
        (
            choices(&[
                ("model", choice("mock-smart")),
                ("effort", choice("high")),
                ("speed", choice("ultrafast")),
            ]),
            (
                Some(choice("mock-smart")),
                Some(choice("high")),
                Some(choice("ultrafast")),
            ),
        ),
        // Another model's speed: this one starts at its own ordinary one.
        (
            choices(&[("model", choice("mock-smart")), ("fast", FAST)]),
            (
                Some(choice("mock-smart")),
                fast().1,
                Some(choice("standard")),
            ),
        ),
        // A model with one speed has no choice of it.
        (
            choices(&[("model", choice("mock-plain")), ("fast", FAST)]),
            (Some(choice("mock-plain")), fast().1, None),
        ),
    ] {
        let new = shown(&rig, &chosen).await;
        assert!(new.known);
        assert_eq!(set(&new.lists.options), expected, "shown for {chosen:?}");
        let (chat, lists) = begun(&rig, chosen.clone()).await;
        assert_eq!(set(&lists.options), expected, "started with {chosen:?}");
        rig.manager.stop(&chat).await.unwrap();
    }
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The first turn already runs with it: nothing has to be set again before the first message.
#[tokio::test]
async fn the_first_message_runs_with_the_speed_chosen_before_there_was_a_chat() {
    let rig = demo();
    known(&rig).await;
    for (chosen, ran) in [
        (choices(&[("fast", FAST)]), Some("Fast".to_owned())),
        (choices(&[]), None),
    ] {
        let chat = rig
            .manager
            .create_chat_with("mock", &rig.folder, chosen)
            .await
            .unwrap();
        let sink = Arc::new(Sink::default());
        rig.manager.attach(&chat.id, sink.clone()).await.unwrap();
        rig.manager.send(&chat.id, "hello".into()).await.unwrap();
        let ended = || {
            lock(&sink.frames)
                .iter()
                .flat_map(|frame| &frame.events)
                .find_map(|event| match event {
                    GhostEvent::TurnEnded { speed, .. } => Some(speed.clone()),
                    _ => None,
                })
        };
        eventually("the turn ended", || ended().is_some()).await;
        assert_eq!(ended().unwrap(), ran);
        rig.manager.stop(&chat.id).await.unwrap();
    }
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn the_saved_defaults_show_and_a_projects_model_leaves_level_and_speed_out() {
    let rig = demo();
    known(&rig).await;
    rig.manager.set_new_chat_defaults(NewChatDefaults {
        autonomy: Autonomy::AutoEdit,
        autonomy_chosen: true,
        agent: Some("mock".into()),
        model: Some("mock-smart".into()),
        effort: Some("low".into()),
        speed: Some("fast".into()),
    });
    let saved = (
        Some(choice("mock-smart")),
        Some(choice("low")),
        Some(choice("fast")),
    );
    let new = shown(&rig, &StartChoices::default()).await;
    assert_eq!(set(&new.lists.options), saved);
    assert_eq!(new.lists.autonomy.requested, Autonomy::AutoEdit);
    let (chat, lists) = begun(&rig, StartChoices::default()).await;
    assert_eq!(set(&lists.options), saved);
    // The project of that folder has a model of its own now.
    let snapshot = rig
        .manager
        .workspace_snapshot(Default::default())
        .await
        .unwrap();
    let project = &snapshot.projects[0];
    let folder = project.folders[0].id.clone();
    let id = project.id.clone();
    rig.store.with_store(move |store| {
        store
            .conn()
            .execute(
                "UPDATE projects SET default_model='mock-fast', default_agent='mock' WHERE id=?1",
                [&id],
            )
            .unwrap();
    });
    let other = rig
        .manager
        .new_chat_lists(
            "mock",
            Some(&folder),
            &StartChoices::default(),
            false,
            false,
        )
        .await
        .unwrap();
    let own = (
        Some(choice("mock-fast")),
        Some(choice("medium")),
        Some(ORDINARY),
    );
    assert_eq!(set(&other.lists.options), own);
    rig.manager.stop(&chat).await.unwrap();
    let (_, lists) = begun(&rig, StartChoices::default()).await;
    assert_eq!(set(&lists.options), own);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The default was saved for a model that had the speed. When it no longer has it, or its switch is
/// another agent's word, the chat starts at the ordinary one.
#[tokio::test]
async fn a_saved_speed_the_model_does_not_have_is_none() {
    let rig = demo();
    known(&rig).await;
    for (model, speed, shows) in [
        ("mock-smart", "ultrafast", Some(choice("ultrafast"))),
        ("mock-smart", "warp", Some(choice("standard"))),
        ("mock-smart", "on", Some(choice("standard"))),
        ("mock-fast", "on", Some(FAST)),
        ("mock-fast", "fast", Some(ORDINARY)),
        ("mock-plain", "fast", None),
    ] {
        rig.manager.set_new_chat_defaults(NewChatDefaults {
            agent: Some("mock".into()),
            model: Some(model.into()),
            speed: Some(speed.into()),
            ..NewChatDefaults::default()
        });
        let new = shown(&rig, &StartChoices::default()).await;
        assert_eq!(set(&new.lists.options).2, shows, "{model} at {speed}");
        let (chat, lists) = begun(&rig, StartChoices::default()).await;
        assert_eq!(set(&lists.options).2, shows, "{model} at {speed}");
        rig.manager.stop(&chat).await.unwrap();
    }
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// An agent that has not started yet (it needs a sign-in, say) keeps what was chosen over a quit.
#[tokio::test]
async fn what_was_chosen_waits_for_the_first_start_over_a_quit() {
    let rig = demo();
    known(&rig).await;
    let folder = rig
        .manager
        .workspace_snapshot(Default::default())
        .await
        .unwrap()
        .projects[0]
        .folders[0]
        .id
        .clone();
    let request = ghost_protocol::workspace::ProjectChatCreate {
        agent_id: "mock".into(),
        folder_id: folder,
        allow_busy_folder: true,
    };
    let chat = rig
        .manager
        .create_project_chat(request, false)
        .await
        .unwrap()
        .chat
        .id;
    let chosen = StartChoices {
        access: Some("legacy:ask".into()),
        ..choices(&[
            ("model", choice("mock-smart")),
            ("effort", choice("high")),
            ("speed", choice("fast")),
        ])
    };
    rig.manager.keep_choices(&chat, chosen).await;
    let expected = (
        Some(choice("mock-smart")),
        Some(choice("high")),
        Some(choice("fast")),
    );
    let lists = rig.manager.lists(&chat).await.unwrap();
    assert_eq!(set(&lists.options), expected);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
    assert!(rig.store.shutdown(Duration::from_secs(30)).await);

    // The next start of Ghost, with another default since.
    let Rig {
        _dir,
        profile,
        folder,
        store,
        manager,
        ..
    } = rig;
    drop(manager);
    drop(store);
    let owner = ProfileOwner::acquire(&profile).expect("owner");
    let (reopened, _) = Store::open(&profile).expect("reopen");
    let rt = Handle::current();
    let store = ChatStore::start(reopened, owner, &profile, "device".into(), rt).expect("store");
    let rig = rig_from_store(
        _dir,
        profile,
        folder,
        store,
        StandardDriverFactory::new(),
        Knobs::STANDARD,
        ghost_agents::get("mock").expect("mock").clone(),
    );
    rig.manager.set_new_chat_defaults(NewChatDefaults {
        agent: Some("mock".into()),
        model: Some("mock-plain".into()),
        ..NewChatDefaults::default()
    });
    rig.manager.start(&chat, false).await.unwrap();
    status(&rig, &chat, SessionStatus::Ready).await;
    let lists = rig.manager.lists(&chat).await.unwrap();
    assert_eq!(set(&lists.options), expected);
    assert_eq!(lists.autonomy.requested, Autonomy::Ask);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// What was chosen to hold the agent back, and is gone when the chat starts, must not leave it with
/// more than the person chose: it asks before it acts, New chat shows that, and the chat says so.
#[tokio::test]
async fn an_access_or_a_plan_that_is_gone_ends_in_asking() {
    let rig = demo();
    known(&rig).await;
    let chosen = |access: Option<&str>, workflow: Option<&str>| StartChoices {
        access: access.map(str::to_owned),
        workflow: workflow.map(str::to_owned),
        ..StartChoices::default()
    };
    for (choices, gone) in [
        (chosen(Some("acceptEdits"), None), "(Access)"),
        (chosen(None, Some("plan")), "(Plan)"),
        (chosen(Some("legacy:auto_edit"), Some("plan")), "(Plan)"),
    ] {
        let new = shown(&rig, &choices).await.lists;
        assert_eq!(new.autonomy.requested, Autonomy::Ask, "{choices:?}");
        assert_eq!(new.controls.access.effective.as_deref(), Some("legacy:ask"));
        let (chat, lists) = begun(&rig, choices.clone()).await;
        assert_eq!(lists.autonomy.requested, Autonomy::Ask, "{choices:?}");
        let said = notices(&rig, &chat).await;
        assert!(
            said.iter()
                .any(|line| line.contains(gone) && line.contains("asks before it acts")),
            "{said:?}"
        );
        rig.manager.stop(&chat).await.unwrap();
    }
    // Plan put on and taken off again asks for nothing.
    let (chat, lists) = begun(&rig, chosen(None, Some("execute"))).await;
    assert_eq!(lists.autonomy.requested, Autonomy::FullAuto);
    assert!(notices(&rig, &chat).await.is_empty());
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// Fast pressed for one model, and then another model chosen, is out of sight in New chat. The chat
/// does not bring it back when that first model is chosen in it later.
#[tokio::test]
async fn a_speed_out_of_sight_does_not_go_to_the_chat() {
    let rig = demo();
    known(&rig).await;
    for model in ["mock-plain", "mock-smart"] {
        let chosen = choices(&[("fast", FAST), ("model", choice(model))]);
        let (chat, _) = begun(&rig, chosen).await;
        rig.manager
            .set_option(&chat, "model", choice("mock-fast"))
            .await
            .unwrap();
        let lists = rig.manager.lists(&chat).await.unwrap();
        assert_eq!(set(&lists.options).2, Some(ORDINARY), "after {model}");
        rig.manager.stop(&chat).await.unwrap();
    }
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// More than a person can choose is refused before a chat is written.
#[tokio::test]
async fn choices_beyond_their_bounds_make_no_chat() {
    let rig = demo();
    let long = choices(&[("model", choice(&"x".repeat(513)))]);
    assert!(
        rig.manager
            .create_chat_with("mock", &rig.folder, long.clone())
            .await
            .is_err()
    );
    assert!(
        rig.manager
            .new_chat_lists("mock", None, &long, false, false)
            .await
            .is_err()
    );
    assert!(rig.manager.chats().await.unwrap().is_empty());
}

/// What the notices of a chat say.
async fn notices(rig: &Rig, chat: &str) -> Vec<String> {
    let attached = rig
        .manager
        .attach(chat, Arc::new(Sink::default()))
        .await
        .unwrap();
    attached
        .history
        .items
        .iter()
        .filter_map(|item| match &item.event {
            GhostEvent::Notice { message, .. } => Some(message.clone()),
            _ => None,
        })
        .collect()
}

/// What the model does not offer after all is said in the chat, which starts without it.
#[tokio::test]
async fn a_choice_that_is_gone_is_left_out_and_said() {
    let rig = demo();
    known(&rig).await;
    let chat = rig
        .manager
        .create_chat_with(
            "mock",
            &rig.folder,
            choices(&[("effort", choice("extreme")), ("fast", FAST)]),
        )
        .await
        .unwrap();
    status(&rig, &chat.id, SessionStatus::Ready).await;
    let said = notices(&rig, &chat.id).await;
    assert!(
        said.iter()
            .any(|line| line.contains("(Effort)") && !line.contains("asks before it acts")),
        "{said:?}"
    );
    let lists = rig.manager.lists(&chat.id).await.unwrap();
    assert_eq!(
        set(&lists.options),
        (
            Some(choice("mock-fast")),
            Some(choice("medium")),
            Some(FAST)
        )
    );
    // Once it runs, its own lists decide.
    let late = rig
        .manager
        .ask(&chat.id, |reply| ChatMsg::BeginWith {
            choices: choices(&[("model", choice("mock-smart"))]),
            reply,
        })
        .await;
    assert!(late.is_err());
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}
