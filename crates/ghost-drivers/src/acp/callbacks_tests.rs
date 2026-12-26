use super::callbacks::*;
use super::dialect::DialectReply;
use ghost_protocol::{UiAnswer, UiPrompt, UiQuestionAnswer};
use serde_json::{Value, json};

#[test]
fn form_choice_labels_and_descriptions_preserve_native_answer_values() {
    for property in [
        json!({"type":"string", "oneOf":[{"const":"native_yes", "title":"Approve changes", "description":"Write the proposed files"}]}),
        json!({"type":"string", "enum":["native_yes"], "enumNames":["Approve changes"]}),
    ] {
        let has_description = property.get("oneOf").is_some();
        let call = call(
            "elicitation/create",
            json!({"mode":"form","sessionId":"s","message":"Review",
            "requestedSchema":{"type":"object","properties":{"choice":property}}}),
            false,
        );
        let UiPrompt::Questions { questions, .. } = &call.prompt else {
            panic!("questions");
        };
        assert_eq!(questions[0].options[0].label, "Approve changes");
        assert_eq!(
            questions[0].options[0].description,
            if has_description {
                "Write the proposed files"
            } else {
                ""
            }
        );
        assert_eq!(
            call.answer(&UiAnswer::Questions {
                answers: vec![UiQuestionAnswer {
                    question_id: "choice".into(),
                    selected: vec![0],
                    text: None,
                }]
            }),
            Some(json!({"action":"accept","content":{"choice":"native_yes"}}))
        );
    }
}

#[test]
fn plan_approval_displays_separate_tasks_and_phases_before_confirmation() {
    let call = call(
        "cursor/create_plan",
        json!({"toolCallId":"p", "plan":"Overview only",
        "todos":[{"id":"t","content":"Remove obsolete files","status":"pending"}],
        "phases":[{"name":"Verification", "todos":[{"id":"v","content":"Run tests","status":"pending"}]}]}),
        true,
    );
    let context = call.context.unwrap();
    assert!(context.contains("Remove obsolete files"));
    assert!(context.contains("Verification"));
    assert!(context.contains("Run tests"));
}

fn call(method: &str, params: Value, cursor: bool) -> UiCall {
    match request(method, &params, cursor) {
        DialectReply::Deferred(call) => *call,
        reply => panic!("expected deferred input, got {reply:?}"),
    }
}

#[test]
fn cursor_answers_keep_native_ids_and_require_valid_explicit_choices() {
    let call = call(
        "cursor/ask_question",
        json!({"toolCallId":"call1","questions":[
        {"id":"native-q","prompt":"Choose","options":[{"id":"native-option","label":"Visible"}]}]}),
        true,
    );
    let answer = |selected| UiAnswer::Questions {
        answers: vec![UiQuestionAnswer {
            question_id: "native-q".into(),
            selected,
            text: None,
        }],
    };
    assert_eq!(
        call.answer(&answer(vec![0])),
        Some(json!({"outcome":{"outcome":"answered",
        "answers":[{"questionId":"native-q","selectedOptionIds":["native-option"]}]}}))
    );
    assert_eq!(call.answer(&answer(vec![1])), None);
    assert_eq!(call.answer(&answer(vec![0, 0])), None);
    assert_eq!(call.answer(&answer(vec![])), None);
    assert_eq!(call.answer(&UiAnswer::Confirm { yes: true }), None);
    assert_eq!(call.cancelled(), json!({"outcome":{"outcome":"cancelled"}}));
}

#[test]
fn cursor_plan_preserves_the_full_markdown_and_never_approves_on_dismissal() {
    let plan = "A complete plan paragraph.\n".repeat(200);
    let call = call(
        "cursor/create_plan",
        json!({"toolCallId":"plan","name":"Work","plan":plan,"todos":[]}),
        true,
    );
    assert!(call.context.as_ref().unwrap().contains(&plan));
    assert_eq!(
        call.answer(&UiAnswer::Confirm { yes: true }),
        Some(json!({"outcome":{"outcome":"accepted"}}))
    );
    assert_eq!(
        call.answer(&UiAnswer::Confirm { yes: false }),
        Some(json!({"outcome":{"outcome":"rejected"}}))
    );
    assert_eq!(call.cancelled(), json!({"outcome":{"outcome":"cancelled"}}));
}

#[test]
fn omp_plan_choice_and_boolean_answers_have_their_native_types() {
    let call = call(
        "elicitation/create",
        json!({"mode":"form","sessionId":"s","message":"Approve?",
        "requestedSchema":{"type":"object","properties":{
            "value":{"type":"string","enum":["Approve","Refine"]}, "confirm":{"type":"boolean"}
        },"required":["value","confirm"]}}),
        false,
    );
    let answer = UiAnswer::Questions {
        answers: vec![
            UiQuestionAnswer {
                question_id: "confirm".into(),
                selected: vec![1],
                text: None,
            },
            UiQuestionAnswer {
                question_id: "value".into(),
                selected: vec![1],
                text: None,
            },
        ],
    };
    assert_eq!(
        call.answer(&answer),
        Some(json!({"action":"accept","content":{"value":"Refine","confirm":false}}))
    );
    assert_eq!(call.cancelled(), json!({"action":"cancel"}));
}

#[test]
fn omp_ask_dialog_pairs_other_text_and_preserves_multi_select_values() {
    let call = call(
        "elicitation/create",
        json!({"mode":"form","sessionId":"s","message":"Questions",
        "requestedSchema":{"type":"object","properties":{
            "q0":{"type":"array","items":{"anyOf":[{"const":"A","title":"A"},{"const":"B","title":"B"}]}},
            "q0__other":{"type":"string","title":"Other"},
            "q1":{"type":"string","oneOf":[{"const":"C"}]},"q1__other":{"type":"string"}
        }}}),
        false,
    );
    let answer = UiAnswer::Questions {
        answers: vec![
            UiQuestionAnswer {
                question_id: "q1".into(),
                selected: vec![],
                text: Some("Custom".into()),
            },
            UiQuestionAnswer {
                question_id: "q0".into(),
                selected: vec![0, 1],
                text: Some("Also".into()),
            },
        ],
    };
    assert_eq!(
        call.answer(&answer),
        Some(
            json!({"action":"accept","content":{"q0":["A","B"],"q0__other":"Also","q1__other":"Custom"}})
        )
    );
}

/// What a form of OMP's asks, as its source builds it (`acp-agent.ts`): the words over it, its
/// questions with their short names, and the words an input shows until something is typed.
fn asked(message: &str, properties: Value) -> (String, Vec<(String, String)>, Option<String>) {
    let params = json!({"mode":"form","sessionId":"s","message":message,
        "requestedSchema":{"type":"object","properties":properties}});
    match call("elicitation/create", params, false).prompt {
        UiPrompt::Questions { message, questions } => {
            let questions = questions.into_iter().map(|one| (one.question, one.header));
            (message, questions.collect(), None)
        }
        UiPrompt::Input {
            message,
            placeholder,
        } => (message, Vec::new(), placeholder),
        other => panic!("{other:?}"),
    }
}

const UNTITLED: &str = "Oh My Pi needs your input";

/// One thing is asked as a message over one field. The field has no title, or the message for one,
/// so its words are the message's and stand there once: "value" is no question.
#[test]
fn one_thing_omp_asks_is_asked_in_its_message() {
    let plan = "Approve plan \"Move the sessions\" and start implementation?\n\n1. The table";
    let once = |message: &str, header: &str| {
        let question = (message.to_owned(), header.to_owned());
        (UNTITLED.to_owned(), vec![question], None)
    };
    let choice = json!({"type":"string","enum":["Approve","Refine"]});
    assert_eq!(asked(plan, json!({ "value": choice })), once(plan, ""));
    // Its key for a title, or an empty one, is no title either.
    for title in [json!(null), json!("value"), json!(""), json!(" \n")] {
        let yes_or_no = json!({"value":{"type":"boolean","title":title}});
        assert_eq!(asked("Go on?", yes_or_no), once("Go on?", ""), "{title}");
    }
    // Only an input has a place for an example: what is said of a choice stays with it.
    let more = json!({"value":{"type":"boolean","description":"It takes a minute."}});
    assert_eq!(
        asked("Go on?", more),
        once("Go on?\n\nIt takes a minute.", "")
    );
    // Its ask dialog: the question's short name is where Claude's is.
    let dialog = |title: &str, name: &str| {
        json!({
            "q0":{"type":"string","title":title,"description":name,"default":"Postgres",
                "oneOf":[{"const":"Postgres","title":"Postgres"}]},
            "q0__other":{"type":"string","title":"Other (type your own)"}
        })
    };
    let which = "Which database?";
    assert_eq!(
        asked(which, dialog(which, "Database")),
        once(which, "Database")
    );
    // A name too long for one, or of several lines, stays with the question.
    for name in ["n".repeat(257), "In\nlines".into()] {
        let all = format!("{which}\n\n{name}");
        assert_eq!(asked(which, dialog(which, &name)), once(&all, ""));
    }
    // A field that says something else has its own words, under the form's.
    let own = asked("Fill in the form", dialog("Where to?", ""));
    assert_eq!(own.0, "Fill in the form");
    assert_eq!(own.1, [("Where to?".to_owned(), String::new())]);
    // Nothing over it, and nothing but a key to go by.
    let nothing = asked(" ", json!({ "value": choice }));
    assert_eq!(nothing.0, UNTITLED);
    assert_eq!(nothing.1, [("value".to_owned(), String::new())]);
}

/// Of several it says only how many they are.
#[test]
fn several_questions_of_omp_are_not_titled_by_their_number() {
    let two = json!({
        "q0":{"type":"boolean","title":"Keep the old table?","description":"Table"},
        "q1":{"type":"array","title":"Which places?","description":"Places",
            "items":{"anyOf":[{"const":"Home"}]}},
        "q1__other":{"type":"string","title":"Other (type your own)"}
    });
    let questions = vec![
        ("Keep the old table?\n\nTable".to_owned(), String::new()),
        ("Which places?".to_owned(), "Places".to_owned()),
    ];
    let titled = |message: &str| (message.to_owned(), questions.clone(), None);
    assert_eq!(asked("Answer 2 questions", two.clone()), titled(UNTITLED));
    for own in [
        "Answer 3 questions",
        "Answer 2 questions.",
        "Before I start",
    ] {
        assert_eq!(asked(own, two.clone()), titled(own));
    }
    // Fields of a form without a label go by their names, which is all there is.
    let fields = json!({"name":{"type":"string","title":"name"},"value":{"type":"boolean"}});
    let names = asked("Fill in the form", fields).1;
    assert_eq!(names[0].0, "name");
    assert_eq!(names[1].0, "value");
    // Nor has one of several an input of its own, which would show an example.
    let fields = json!({"name":{"type":"string","title":"Your name","description":"Ada"},
        "place":{"type":"string","title":"Where to?","description":"Home"}});
    let (_, questions, example) = asked("Fill in the form", fields);
    assert_eq!(questions[0].0, "Your name\n\nAda");
    assert_eq!(questions[1].0, "Where to?\n\nHome");
    assert_eq!(example, None);
}

/// An input's example comes as its field's description, and is what the input shows while empty.
#[test]
fn an_input_of_omp_shows_its_example() {
    let input = |message: &str, field: Value| {
        let (message, questions, example) = asked(message, field);
        assert!(questions.is_empty());
        (message, example)
    };
    let field = |property: Value| json!({ "value": property });
    assert_eq!(
        input("Name the branch", field(json!({"type":"string"}))),
        ("Name the branch".to_owned(), None)
    );
    assert_eq!(
        input(
            "Name the branch",
            field(json!({"type":"string","description":"pi/fix"}))
        ),
        ("Name the branch".to_owned(), Some("pi/fix".to_owned()))
    );
    for long in ["n".repeat(257), "One\nTwo".into()] {
        assert_eq!(
            input(
                "Name it",
                field(json!({"type":"string","description":long}))
            ),
            (format!("Name it\n\n{long}"), None)
        );
    }
    // A form's only field has a label of its own.
    let labelled = json!({"type":"string","title":"Your name","description":"Ada"});
    assert_eq!(
        input("Fill in the form", field(labelled)),
        (
            "Fill in the form\n\nYour name".to_owned(),
            Some("Ada".to_owned())
        )
    );
    // A dialog without choices has only the field for another answer: another than what?
    let other = json!({"q0__other":{"type":"string","title":"Other (type your own)"}});
    assert_eq!(
        input("What shall it be called?", other.clone()).0,
        "What shall it be called?"
    );
    let call = call(
        "elicitation/create",
        json!({"mode":"form","sessionId":"s","message":"What shall it be called?",
        "requestedSchema":{"type":"object","properties":other}}),
        false,
    );
    assert_eq!(
        call.answer(&UiAnswer::Input {
            text: "Orbit".into()
        }),
        Some(json!({"action":"accept","content":{"q0__other":"Orbit"}}))
    );
}

/// Cursor sends an empty title as readily as none, or one of its questions, and then nothing is
/// said over them.
#[test]
fn cursor_questions_without_a_title_say_who_asks() {
    let title = |title: &Value, prompts: &[&str]| {
        let questions: Vec<_> = (prompts.iter())
            .map(|prompt| json!({"id":prompt,"prompt":prompt,"options":[{"id":"o","label":"Yes"}]}))
            .collect();
        let params = json!({"toolCallId":"c","title":title,"questions":questions});
        match call("cursor/ask_question", params, true).prompt {
            UiPrompt::Questions { message, .. } => message,
            other => panic!("{other:?}"),
        }
    };
    for prompts in [&["Which color?"][..], &["Which size?", "Which color?"]] {
        for none in [json!(null), json!(""), json!(" \n"), json!("Which color?")] {
            assert_eq!(title(&none, prompts), "Cursor needs your input", "{none}");
        }
        assert_eq!(title(&json!("The new theme"), prompts), "The new theme");
    }
}

/// A choice is shown whole or not at all, and a long one is still shown.
#[test]
fn a_choice_is_whole_up_to_what_a_window_shows() {
    let ask = |chars: usize| {
        let label = "é".repeat(chars);
        let params = json!({"toolCallId":"call1","questions":[
            {"id":"q","prompt":"Choose","options":[{"id":"o","label":label}]}]});
        request("cursor/ask_question", &params, true)
    };
    let DialectReply::Deferred(shown) = ask(256) else {
        panic!("a question")
    };
    assert!(
        matches!(&shown.prompt, UiPrompt::Questions { questions, .. }
            if questions[0].options[0].label == "é".repeat(256))
    );
    assert!(matches!(ask(257), DialectReply::Error { .. }));
}

#[test]
fn unsupported_forms_and_constraints_return_errors_without_a_dialog() {
    for property in [
        json!({"type":"number"}),
        json!({"type":"object"}),
        json!({"type":"string","minLength":3}),
        json!({"type":"string","format":"email"}),
        json!({"type":"array","items":{"anyOf":[{"const":"A","not":{}}]}}),
        json!({"type":"string","enum":["A","A"]}),
    ] {
        assert!(matches!(
            request(
                "elicitation/create",
                &json!({"mode":"form","sessionId":"s","message":"Input",
            "requestedSchema":{"type":"object","properties":{"value":property}}}),
                false
            ),
            DialectReply::Error { .. }
        ));
    }
    assert!(matches!(
        request("elicitation/create", &json!({"mode":"url"}), false),
        DialectReply::Error { .. }
    ));
}
