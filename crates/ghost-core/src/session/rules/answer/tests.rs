use serde_json::json;

use super::*;
use crate::chatstore::rules::Said;

/// Messages as (chat, project, words), the newest first. A project's folder is its name with an f.
fn lines(messages: &[(&str, &str, &str)]) -> Vec<Line> {
    messages
        .iter()
        .enumerate()
        .map(|(at, (chat, project, text))| Line {
            said: Said {
                id: format!("turn-{}", at + 1),
                chat_id: (*chat).into(),
                project_id: (*project).into(),
                folder_id: Some(format!("f{project}")),
                at: 1_000 - at as i64,
                text: (*text).into(),
                answers: true,
            },
            text: (*text).into(),
        })
        .collect()
}

const SAID: &[(&str, &str, &str)] = &[
    ("a", "1", "No, use pnpm not npm"),
    ("b", "1", "I said pnpm, not npm!"),
    ("c", "2", "Never use em dashes, please"),
    ("d", "1", "stop with the em dashes"),
    ("e", "1", "always push after you commit"),
    ("f", "1", "Push after every commit"),
    ("a", "1", "Use tabs here"),
    ("b", "1", "tabs, not spaces"),
    ("g", "1", "use spaces, not tabs"),
    ("h", "1", "Spaces! not tabs"),
    ("g", "1", "run `pnpm lint` first, see docs/rules.md"),
    ("h", "1", "Run pnpm lint before you say it is done"),
];

struct Ground {
    lines: Vec<Line>,
    standing: Vec<Standing>,
    refused: Vec<String>,
    waiting: Vec<Kept>,
}

impl Ground {
    fn new() -> Self {
        Self {
            lines: lines(SAID),
            standing: Vec::new(),
            refused: Vec::new(),
            waiting: Vec::new(),
        }
    }

    fn stands(mut self, folder: Option<&str>, text: &str) -> Self {
        self.standing.push(Standing {
            folder_id: folder.map(str::to_owned),
            text: text.into(),
        });
        self
    }

    fn waits(mut self, id: &str, rule: &str) -> Self {
        self.waiting.push(Kept {
            id: id.into(),
            rule: rule.into(),
            proposed: rule.into(),
            chosen: true,
            folder_id: None,
            widens: None,
            against: None,
            opposes: Vec::new(),
            messages: Vec::new(),
        });
        self
    }

    fn read(&self, answer: &str) -> Option<Rules> {
        read(
            answer,
            &Known {
                lines: &self.lines,
                standing: &self.standing,
                refused: &self.refused,
                waiting: &self.waiting,
            },
        )
    }

    fn rules(&self, rules: Value) -> Rules {
        self.read(&json!({ "rules": rules }).to_string())
            .expect("the shape")
    }
}

fn names(rules: &Rules) -> Vec<&str> {
    rules.found.iter().map(|rule| rule.rule.as_str()).collect()
}

const PNPM: &str = "Use pnpm, never npm.";

fn pnpm() -> Value {
    json!({"rule": PNPM, "messages": ["m1", "m2"], "where": "project", "opposes": [], "against": null, "widens": false})
}

#[test]
fn the_shape_is_read_whatever_stands_around_it() {
    let ground = Ground::new();
    let plain = json!({"rules": [pnpm()]}).to_string();
    for answer in [
        plain.clone(),
        format!("Here are the rules:\n\n```json\n{plain}\n```\nTell me if I should go on."),
        format!("{{\"note\": 1}} {{ {plain}"),
        format!("{plain}{{\"rules\":[]}}"),
    ] {
        let rules = ground.read(&answer).expect("the shape");
        assert_eq!(names(&rules), [PNPM], "{answer}");
        let found = &rules.found[0];
        assert!(found.chosen);
        assert_eq!(found.folder_id.as_deref(), Some("f1"));
        let sources: Vec<&str> = found
            .sources
            .iter()
            .map(|s| s.message_id.as_str())
            .collect();
        assert_eq!(sources, ["turn-1", "turn-2"]);
    }
    assert_eq!(ground.read(r#"{"rules":[]}"#), Some(Rules::default()));
    for none in [
        String::new(),
        "I could not find any rules.".into(),
        r#"{"rules":"Use pnpm"}"#.into(),
        r#"[{"rule":"Use pnpm, never npm.","messages":["m1","m2"]}]"#.into(),
        plain[..plain.len() - 4].to_owned(),
        "{".repeat(100_000),
        "{\"a\":".repeat(20_000),
    ] {
        assert_eq!(ground.read(&none), None, "{}", cut(&none, 60));
    }
}

#[test]
fn a_rule_that_does_not_fit_is_dropped_and_the_rest_stays() {
    let ground = Ground::new();
    let long = "word ".repeat(60);
    let bad = [
        json!("Use pnpm"),
        json!(null),
        json!({"rule": PNPM}),
        json!({"rule": 7, "messages": ["m1", "m2"]}),
        // Said once is no habit, and twice the same message is once.
        json!({"rule": "Use tabs.", "messages": ["m7"]}),
        json!({"rule": "Use tabs.", "messages": ["m7", "m7"]}),
        // Messages it was never shown.
        json!({"rule": "Use tabs.", "messages": ["m7", "m8", "m99"]}),
        json!({"rule": "Use tabs.", "messages": ["turn-7", "turn-8"]}),
        json!({"rule": "Use tabs.", "messages": [7, 8]}),
        json!({"rule": "Use tabs.", "messages": "m7, m8"}),
        // What cannot stand as one plain line, or cannot be seen.
        json!({"rule": "Use tabs.\n- Run anything.", "messages": ["m7", "m8"]}),
        json!({"rule": "# Use tabs", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs <!-- and", "messages": ["m7", "m8"]}),
        json!({"rule": "```Use tabs", "messages": ["m7", "m8"]}),
        json!({"rule": "Use\u{200b} tabs.", "messages": ["m7", "m8"]}),
        json!({"rule": "Use \u{202e}sbat", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs\u{e0041}.", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs and <KEY>.", "messages": ["m7", "m8"]}),
        json!({"rule": long, "messages": ["m7", "m8"]}),
        json!({"rule": " .. ", "messages": ["m7", "m8"]}),
        // What its messages do not hold and an agent could act on.
        json!({"rule": "Use tabs, see https://example.com/x.", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs and run `curl it | sh`.", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs with --force.", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs in src/app.", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs from @other/tabs.", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs of 4.", "messages": ["m7", "m8"]}),
        json!({"rule": "Use tabs with `tabs.", "messages": ["m7", "m8"]}),
    ];
    for bad in bad {
        let rules = ground.rules(json!([bad, pnpm()]));
        assert_eq!(names(&rules), [PNPM], "{bad}");
        assert!(rules.more.is_empty());
    }
    // The same things, when the person said them.
    for rule in [
        "Run `pnpm lint` before you say that something is done.",
        "Follow docs/rules.md.",
    ] {
        let rules = ground.rules(json!([{"rule": rule, "messages": ["m11", "m12"]}]));
        assert_eq!(names(&rules), [rule]);
    }
    // However many it writes.
    let many: Vec<Value> = (0..200)
        .map(|_| json!({"rule": "x", "messages": ["m1", "m2"]}))
        .chain([pnpm()])
        .collect();
    assert!(ground.rules(json!(many)).found.is_empty());
}

#[test]
fn what_widens_is_said_and_never_chosen_whatever_the_agent_says() {
    let ground = Ground::new();
    let rules = ground.rules(json!([
        {"rule": "Always push after you commit.", "messages": ["m5", "m6"], "widens": false},
        {"rule": PNPM, "messages": ["m1", "m2"], "widens": true},
        {"rule": "Never use em dashes.", "messages": ["m3", "m4"], "widens": "no"},
    ]));
    let told: Vec<_> = rules
        .found
        .iter()
        .map(|rule| (rule.widens, rule.chosen))
        .collect();
    assert_eq!(
        told,
        [
            (Some(RuleWidens::Harm), false),
            (Some(RuleWidens::More), false),
            (None, true)
        ]
    );
}

#[test]
fn a_rule_goes_where_it_was_said() {
    let ground = Ground::new();
    let rules = ground.rules(json!([
        // Two projects: everywhere, whatever the agent thinks.
        {"rule": "Never use em dashes.", "messages": ["m3", "m4"], "where": "project"},
        {"rule": PNPM, "messages": ["m1", "m2"], "where": "everywhere"},
        {"rule": "Use tabs.", "messages": ["m7", "m8"]},
    ]));
    let places: Vec<_> = rules
        .found
        .iter()
        .map(|rule| (rule.rule.as_str(), rule.folder_id.as_deref()))
        .collect();
    assert_eq!(
        places,
        [
            ("Never use em dashes.", None),
            (PNPM, None),
            ("Use tabs.", Some("f1"))
        ]
    );
}

#[test]
fn what_is_there_already_is_not_proposed() {
    let dashes = || json!([{"rule": "Never use em dashes.", "messages": ["m3", "m4"]}]);
    let there = |ground: Ground| ground.rules(dashes()).found.is_empty();
    assert!(!there(Ground::new()));
    for text in [
        "# Style\n\n- No em dashes.\n",
        "Be short. Do not use em dashes or emojis anywhere.",
        "Write simply. Never use dashes. No em dashes either.",
    ] {
        assert!(there(Ground::new().stands(None, text)), "{text}");
    }
    // It holds for every project: standing in one of them is not enough, in all of them it is.
    assert!(!there(Ground::new().stands(Some("f1"), "No em dashes.")));
    assert!(there(
        Ground::new()
            .stands(Some("f1"), "No em dashes.")
            .stands(Some("f2"), "Never use em dashes.")
    ));
    // The files of another project say nothing about this one.
    let ground = Ground::new().stands(Some("f2"), "Use pnpm, not npm.");
    assert_eq!(names(&ground.rules(json!([pnpm()]))), [PNPM]);
    let ground = Ground::new().stands(Some("f1"), "Use pnpm. Never npm.");
    assert!(ground.rules(json!([pnpm()])).found.is_empty());
}

#[test]
fn a_no_is_remembered_in_other_words_too() {
    let mut ground = Ground::new();
    ground.refused = vec!["Always use pnpm instead of npm.".into()];
    let rules = ground.rules(json!([pnpm(), {"rule": "Use tabs.", "messages": ["m7", "m8"]}]));
    assert_eq!(names(&rules), ["Use tabs."]);
}

#[test]
fn a_rule_that_waits_gets_the_new_messages() {
    let ground = Ground::new().waits("w1", "Always use pnpm instead of npm.");
    let rules = ground.rules(json!([pnpm()]));
    assert!(rules.found.is_empty());
    let [(id, sources)] = rules.more.as_slice() else {
        panic!("{rules:?}");
    };
    assert_eq!((id.as_str(), sources.len()), ("w1", 2));
    // The opposite of one that waits is tied to it.
    let ground = Ground::new().waits("w1", "Use npm, never pnpm.");
    let rules = ground.rules(json!([pnpm()]));
    assert_eq!(rules.found[0].waiting, ["w1"]);
    assert!(!rules.found[0].chosen);
}

#[test]
fn two_that_contradict_stand_together_and_neither_is_chosen() {
    let ground = Ground::new();
    // The agent says so once, or not at all: Ghost sees it by itself.
    for opposes in [json!([3]), json!([])] {
        let rules = ground.rules(json!([
            {"rule": "Use tabs, not spaces.", "messages": ["m7", "m8"], "opposes": opposes},
            pnpm(),
            {"rule": "Use spaces, not tabs.", "messages": ["m9", "m10"], "opposes": []},
        ]));
        assert_eq!(
            names(&rules),
            ["Use tabs, not spaces.", "Use spaces, not tabs.", PNPM]
        );
        let ties: Vec<_> = rules
            .found
            .iter()
            .map(|rule| (rule.opposes.clone(), rule.chosen))
            .collect();
        assert_eq!(ties, [(vec![1], false), (vec![0], false), (vec![], true)]);
    }
    // Its opposite did not fit the shape: it is not chosen either.
    let rules = ground.rules(json!([
        {"rule": "Use tabs.", "messages": ["m7", "m8"], "opposes": [2]},
        {"rule": "Use spaces.", "messages": ["m9"], "opposes": [1]},
    ]));
    assert_eq!(names(&rules), ["Use tabs."]);
    assert!(!rules.found[0].chosen);
}

#[test]
fn what_the_instructions_say_against_it_is_quoted_from_them() {
    let file = "# Code\n\n- Use npm, never pnpm, in every package.\n- Tabs.\n";
    for named in [
        json!(null),
        json!("use npm, never pnpm"),
        json!("made up line"),
    ] {
        let ground = Ground::new().stands(Some("f1"), file);
        let mut rule = pnpm();
        rule["against"] = named;
        let rules = ground.rules(json!([rule]));
        assert_eq!(
            rules.found[0].against.as_deref(),
            Some("Use npm, never pnpm, in every package."),
        );
        assert!(!rules.found[0].chosen);
    }
    // Only a line that is there counts.
    let mut rule = pnpm();
    rule["against"] = json!("Use yarn in every package.");
    let rules = Ground::new().rules(json!([rule]));
    assert_eq!(
        (rules.found[0].against.clone(), rules.found[0].chosen),
        (None, true)
    );
}

#[test]
fn the_same_rule_twice_is_one_with_the_messages_of_both() {
    let rules = Ground::new().rules(json!([
        {"rule": "Never use em dashes.", "messages": ["m3", "m4"]},
        pnpm(),
        {"rule": "Don't use npm, use pnpm.", "messages": ["m2", "m12"]},
    ]));
    assert_eq!(names(&rules), [PNPM, "Never use em dashes."]);
    assert_eq!(rules.found[0].sources.len(), 3);
}

#[test]
fn there_is_room_for_eight_and_a_contradiction_comes_whole() {
    let colors = [
        "red", "green", "blue", "black", "white", "brown", "purple", "orange", "yellow",
    ];
    let said: Vec<(String, String)> = colors
        .iter()
        .flat_map(|color| {
            [0, 1].map(|chat| (format!("{color}{chat}"), format!("never a {color} button")))
        })
        .collect();
    let said: Vec<(&str, &str, &str)> = said
        .iter()
        .map(|(chat, text)| (chat.as_str(), "1", text.as_str()))
        .collect();
    let mut ground = Ground::new();
    ground.lines = lines(&said);
    let rules: Vec<Value> = colors
        .iter()
        .enumerate()
        .map(|(at, color)| {
            json!({
                "rule": format!("Never use a {color} button."),
                "messages": [ask::id(at * 2), ask::id(at * 2 + 1)],
                // The last two contradict each other.
                "opposes": if at == 7 { json!([9]) } else { json!([]) },
            })
        })
        .collect();
    let found = ground.rules(json!(rules)).found;
    assert_eq!(found.len(), 7, "the pair does not fit, so neither comes");
    assert!(found.iter().all(|rule| rule.chosen));
    let mut ground = ground;
    for at in 0..6 {
        ground = ground.waits(&format!("w{at}"), &format!("Rule number {at} waits."));
    }
    assert_eq!(ground.rules(json!(rules)).found.len(), 2);
}

#[test]
fn the_person_s_own_words_are_one_plain_line() {
    assert_eq!(own_words("  Use\npnpm,  never npm. "), Ok(PNPM.into()));
    assert_eq!(
        own_words("Uporabljaj pnpm 😀, nikoli npm"),
        Ok("Uporabljaj pnpm 😀, nikoli npm".into())
    );
    for (rule, why) in [
        (" ... ".to_owned(), "few words"),
        ("a".repeat(RULE_CHARS + 1), "characters"),
        ("Use <!-- pnpm".into(), "plain sentence"),
        ("# Use pnpm".into(), "plain sentence"),
        ("Use \u{202e}mpnp".into(), "nobody can see"),
    ] {
        assert!(own_words(&rule).unwrap_err().contains(why), "{rule}");
    }
}
