use ghost_protocol::rules::RulesAgent;

use super::*;
use crate::chatstore::rules::Quote;

fn model(value: &str, name: &str) -> ConfigChoice {
    ConfigChoice {
        value: value.into(),
        name: name.into(),
        description: None,
        group: None,
    }
}

fn reader(agent: &str, ready: bool, models: &[&str]) -> Reader {
    Reader {
        spec: ghost_agents::get("claude").expect("claude").clone(),
        option: "model".into(),
        shown: RulesAgent {
            agent: agent.into(),
            name: agent.into(),
            maker: String::new(),
            ready,
            models: models
                .iter()
                .map(|model| RulesModel {
                    value: (*model).into(),
                    name: (*model).into(),
                })
                .collect(),
            light: None,
        },
    }
}

fn choice(agent: &str, model: Option<&str>) -> RulesChoice {
    RulesChoice {
        agent: agent.into(),
        model: model.map(str::to_owned),
    }
}

#[test]
fn who_reads_is_the_persons_choice_while_it_can_and_else_the_first_that_is_here() {
    let here = [
        reader("claude", true, &["haiku", "opus"]),
        reader("codex", true, &["mini"]),
        reader("later", false, &["small"]),
    ];
    let first = Some(choice("claude", None));
    assert_eq!(chosen(&here, None), first);
    let table = [
        (choice("codex", Some("mini")), choice("codex", Some("mini"))),
        // A model it no longer offers is not asked for.
        (choice("codex", Some("gone")), choice("codex", None)),
        // Neither is an agent that is not here, or not any more.
        (choice("later", Some("small")), choice("claude", None)),
        (choice("removed", None), choice("claude", None)),
    ];
    for (saved, wanted) in table {
        assert_eq!(chosen(&here, Some(&saved)), Some(wanted), "{saved:?}");
    }
    assert_eq!(chosen(&here[2..], Some(&choice("later", None))), None);
    assert_eq!(chosen(&[], None), None);
}

#[test]
fn the_smallest_model_of_an_agent_reads() {
    let claude = [
        model("fable", "Fable 5.2"),
        model("opus", "Opus 5.6"),
        model("sonnet", "Sonnet 5"),
        model("haiku", "Haiku 5"),
    ];
    assert_eq!(
        light(&claude).map(|model| model.value.as_str()),
        Some("haiku")
    );
    let named = [model("one", "One Pro"), model("two", "Two Mini")];
    assert_eq!(light(&named).map(|model| model.value.as_str()), Some("two"));
    assert_eq!(light(&[]), None);
}

#[test]
fn agents_are_named_as_people_list_them() {
    let either = |names: &[&str]| super::either(names.iter().copied());
    assert_eq!(either(&["Claude Code"]), "Claude Code");
    assert_eq!(either(&["Claude Code", "Codex"]), "Claude Code or Codex");
    assert_eq!(either(&["A", "B", "C"]), "A, B or C");
    assert_eq!(maker("codex", "Codex"), "OpenAI");
    assert_eq!(maker("mock", "Demo agent"), "Demo agent");
}

fn quote(chat: &str, folder: Option<&str>, text: &str) -> Quote {
    Quote {
        project_id: "p".into(),
        chat_id: chat.into(),
        chat: "A chat".into(),
        project: "shop".into(),
        folder_id: folder.map(str::to_owned),
        at: 1,
        text: text.into(),
    }
}

#[test]
fn a_proposal_says_where_it_was_said_and_shows_the_start_of_long_messages() {
    let kept = Kept {
        id: "r1".into(),
        rule: "Skip the tests.".into(),
        proposed: "Run fewer checks.".into(),
        chosen: false,
        folder_id: None,
        widens: None,
        against: Some("Always run the tests.".into()),
        opposes: vec!["r2".into()],
        messages: vec![
            quote("c1", Some("garden"), "one"),
            quote("c2", Some("shop"), &"long ".repeat(400)),
            quote("c2", Some("shop"), "three"),
            quote("c3", None, "four"),
        ],
    };
    let shown = proposal(kept.clone(), |text| text.replace("one", "[hidden]"));
    assert_eq!((shown.chats, shown.messages.len()), (3, 4));
    assert_eq!(shown.folders, ["shop", "garden"]);
    assert_eq!(shown.messages[0].text, "[hidden]");
    assert!(shown.messages[1].text.len() <= SHOWN + 8);
    // The words are the person's now. What Ghost can tell of them holds, what somebody said about
    // the words before does not.
    assert_eq!(shown.widens, Some(RuleWidens::Checks));
    assert_eq!(shown.against, None);
    let same = proposal(
        Kept {
            proposed: kept.rule.clone(),
            ..kept
        },
        str::to_owned,
    );
    assert_eq!(same.against.as_deref(), Some("Always run the tests."));
}
