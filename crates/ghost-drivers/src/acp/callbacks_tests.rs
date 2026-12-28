use super::callbacks::*;
use super::dialect::DialectReply;
use ghost_protocol::forms::{UiField, UiFieldKind, UiFieldValue, UiValue};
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
            "q0__other":{"type":"string","title":"Other (type your own)"},
            "q1":{"type":"string","oneOf":[{"const":"C"}]},
            "q1__other":{"type":"string","title":"Other (type your own)"}
        }}}),
        false,
    );
    // The choices are the model's own there, and to it none of them is no answer.
    assert_eq!(shown(&call).1[0].1, ["A", "B"]);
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
    let own = asked("Before I start", dialog("Where to?", ""));
    assert_eq!(own.0, "Before I start");
    assert_eq!(own.1, [("Where to?".to_owned(), String::new())]);
    // What it writes over a form without words of its own says nothing.
    let bare = asked("Fill in the form", dialog("Where to?", ""));
    assert_eq!(bare, once("Where to?", ""));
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
    // Fields without a label go by their names, which is all there is.
    let fields = json!({"name":{"type":"string","title":"name","enum":["a"]},
        "value":{"type":"boolean"}});
    let names = asked("Fill in the form", fields).1;
    assert_eq!(names[0].0, "name");
    assert_eq!(names[1].0, "value");
    // Nor has one of several an input of its own, which would show an example.
    let fields = json!({
        "q0__other":{"type":"string","title":"Other (type your own)","description":"Ada"},
        "q1__other":{"type":"string","title":"Other (type your own)"}
    });
    let (_, questions, example) = asked("Answer 2 questions", fields);
    assert_eq!(questions[0].0, "Other (type your own)\n\nAda");
    assert_eq!(questions[1].0, "Other (type your own)");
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
    for (over, asks) in [
        ("Before I start", "Before I start\n\nYour name"),
        ("Fill in the form", "Your name"),
    ] {
        assert_eq!(
            input(over, field(labelled.clone())),
            (asks.to_owned(), Some("Ada".to_owned()))
        );
    }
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
    let refused = |params: Value| match request("elicitation/create", &params, false) {
        DialectReply::Error { message, .. } => message,
        other => panic!("{params}: {other:?}"),
    };
    let form = |schema: Value| json!({"mode":"form","sessionId":"s","message":"Input","requestedSchema":schema});
    let one = |property: Value| form(json!({"type":"object","properties":{"value":property}}));
    for property in [
        json!({"type":"object"}),
        json!({"type":"array"}),
        json!({"type":"array","items":{"anyOf":[{"title":"A"}]}}),
        json!({"type":"string","enum":["A","A"]}),
        json!({"type":"number","minimum":"one"}),
        json!("text"),
    ] {
        refused(one(property));
    }
    for schema in [
        json!({"type":"array","properties":{"a":{"type":"string"}}}),
        json!({"type":"object","properties":{}}),
        json!({"type":"object","properties":{"a":{"type":"string"}},"if":{}}),
        json!({"type":"object","properties":{"a":{"type":"string"}},"required":["b"]}),
        json!({"type":"object","properties":{"a":{"type":"string"}},"required":["a","a"]}),
        json!({"type":"object","properties":{"a":{"type":"string"}},"required":"a"}),
    ] {
        refused(form(schema));
    }
    refused(json!({"mode":"url"}));
    refused(json!({"mode":"form","message":"Input"}));
    // More than a card holds, wherever its words went: the model hears that, and asks for less.
    let long = "é".repeat(200);
    let wide: serde_json::Map<_, _> = (0..20)
        .map(|at| (format!("n{at}"), json!({"type":"number","title":long})))
        .collect();
    assert_eq!(
        refused(form(json!({"type":"object","properties":wide}))),
        "The form is larger than Ghost shows."
    );
    // Whatever its field for another answer holds, nothing falls over.
    let odd = json!({"db":{"type":"string","enum":["a"]},"db__other":null,"n":{"type":"number"}});
    refused(form(json!({"type":"object","properties":odd})));
}

/// A form of OMP 19's `ask` tool, as the real 19.8.14 sent it.
fn omp_form(message: &str, properties: Value, required: Value) -> UiCall {
    let mut schema = json!({"type":"object","properties":properties});
    if !required.is_null() {
        schema["required"] = required;
    }
    call(
        "elicitation/create",
        json!({"mode":"form","sessionId":"s","message":message,"requestedSchema":schema}),
        false,
    )
}

/// A question as the card shows it: its words, its choices, whether it takes several of them, and
/// whether it takes another answer.
type Shown = (String, Vec<String>, bool, bool);

/// What a card says, and its questions.
fn shown(call: &UiCall) -> (String, Vec<Shown>) {
    let UiPrompt::Questions { message, questions } = &call.prompt else {
        panic!("{:?}", call.prompt)
    };
    let questions = questions.iter().map(|one| {
        let labels = one.options.iter().map(|option| option.label.clone());
        (
            one.question.clone(),
            labels.collect(),
            one.multi_select,
            one.allow_free_text,
        )
    });
    (message.clone(), questions.collect())
}

/// One answer to each question: the choices, or words of one's own.
fn pick(answers: &[(&str, &[u32], Option<&str>)]) -> UiAnswer {
    UiAnswer::Questions {
        answers: answers
            .iter()
            .map(|(id, selected, text)| UiQuestionAnswer {
                question_id: (*id).into(),
                selected: selected.to_vec(),
                text: text.map(str::to_owned),
            })
            .collect(),
    }
}

fn accepted(content: Value) -> Option<Value> {
    Some(json!({"action":"accept","content":content}))
}

fn database() -> Value {
    json!({
        "db":{"type":"string","title":"Which database?","oneOf":[
            {"const":"pg","title":"Postgres"},{"const":"my","title":"MySQL"}],"default":"pg"},
        "db__other":{"type":"string","title":"Which database? — Other",
            "description":"Your own answer instead"}
    })
}

/// Its usual form, one question with a recommendation and a field for another answer: asked as
/// Claude's are.
#[test]
fn a_form_of_omp_that_only_asks_to_choose_goes_one_question_at_a_time() {
    let words = "I need one thing before I start.";
    let question = |over: &str| {
        let labels = vec!["Postgres (Recommended)".to_owned(), "MySQL".to_owned()];
        (
            over.to_owned(),
            vec![("Which database?".to_owned(), labels, false, true)],
        )
    };
    let form = omp_form(words, database(), json!(["db"]));
    assert_eq!(shown(&form), question(words));
    let bare = omp_form("Fill in the form", database(), json!(null));
    assert_eq!(shown(&bare), question(UNTITLED));
    for form in [form, bare] {
        assert_eq!(form.context, None);
        let answer = |selected: &[u32], text| form.answer(&pick(&[("db", selected, text)]));
        assert_eq!(answer(&[1], None), accepted(json!({"db":"my"})));
        // Its own text is the answer, also to a question that is required.
        assert_eq!(
            answer(&[], Some("SQLite")),
            accepted(json!({"db__other":"SQLite"}))
        );
        assert_eq!(answer(&[], None), None);
        assert_eq!(answer(&[0], Some("SQLite")), None);
        assert_eq!(form.cancelled(), json!({"action":"cancel"}));
    }

    // A list to choose from has no field for another answer, and several choices only have to be
    // made where one is required.
    let places = json!({
        "region":{"type":"string","title":"Region","oneOf":[{"const":"eu","title":"Ireland"}]},
        "places":{"type":"array","title":"Which places?","items":{"anyOf":[
            {"const":"home","title":"Home"},{"const":"shop","title":"Shop"},
            {"const":"yard","title":"Yard"}]},"default":["home","yard"]},
        "places__other":{"type":"string","title":"Which places? — Other",
            "description":"Another answer, added to those checked"}
    });
    let form = omp_form("Two things", places.clone(), json!(["places"]));
    let labels = |labels: &[&str]| labels.iter().map(|label| (*label).to_owned()).collect();
    assert_eq!(
        shown(&form).1,
        [
            ("Region".to_owned(), labels(&["Ireland"]), false, false),
            (
                "Which places?".to_owned(),
                labels(&["Home (Recommended)", "Shop", "Yard (Recommended)"]),
                true,
                true
            )
        ]
    );
    assert_eq!(
        form.answer(&pick(&[
            ("region", &[0], None),
            ("places", &[1], Some("Garage"))
        ])),
        accepted(json!({"region":"eu","places":["shop"],"places__other":"Garage"}))
    );
    // Where none has to be, that is an answer as well, and what is chosen beside it counts.
    let may_be_none = omp_form("Two things", places.clone(), json!(["region"]));
    assert_eq!(
        shown(&may_be_none).1[1].1,
        [
            "Home (Recommended)",
            "Shop",
            "Yard (Recommended)",
            "None of these"
        ]
    );
    let answer = |places: &[u32], text| {
        may_be_none.answer(&pick(&[("region", &[0], None), ("places", places, text)]))
    };
    assert_eq!(
        answer(&[3], None),
        accepted(json!({"region":"eu","places":[]}))
    );
    assert_eq!(
        answer(&[3, 1], None),
        accepted(json!({"region":"eu","places":["shop"]}))
    );
    assert_eq!(
        answer(&[3], Some("Garage")),
        accepted(json!({"region":"eu","places":[],"places__other":"Garage"}))
    );
    assert_eq!(answer(&[], None), None);
    assert_eq!(answer(&[4], None), None);
    // One that says so itself needs no second one. "none-ls" does not.
    for (title, says_so) in [
        ("None at all", true),
        ("Neither (Recommended)", true),
        ("None of the above.", true),
        ("none-ls", false),
        ("None of the tests may fail", false),
    ] {
        let mut own = places.clone();
        own["places"]["items"]["anyOf"][2] = json!({"const":"n","title":title});
        let own = omp_form("Two things", own, json!(null));
        let mut labels = vec!["Home (Recommended)", "Shop", title];
        labels.extend((!says_so).then_some("None of these"));
        assert_eq!(shown(&own).1[1].1, labels);
    }
}

/// A list (`<select>`) starts with its first entry by itself, which recommends nothing. One that
/// the agent marked further down does, and so does the first of a group.
#[test]
fn the_first_of_a_list_is_not_recommended_for_being_first() {
    let list = |default: &str| {
        let list = json!({"region":{"type":"string","title":"Region","oneOf":[
            {"const":"","title":"Choose one"},{"const":"us","title":"Ohio"}],"default":default}});
        let form = omp_form("Fill in the form", list, json!(null));
        assert_eq!(
            form.answer(&pick(&[("region", &[1], None)])),
            accepted(json!({"region":"us"}))
        );
        shown(&form).1.remove(0).1
    };
    assert_eq!(list(""), ["Choose one", "Ohio"]);
    assert_eq!(list("us"), ["Choose one", "Ohio (Recommended)"]);
    let group = omp_form("Fill in the form", database(), json!(null));
    assert_eq!(shown(&group).1[0].1[0], "Postgres (Recommended)");
}

/// A list may begin with an entry that has neither words nor a value: it is the choice of none,
/// and goes back as it came. One that has either is known by it.
#[test]
fn an_entry_without_a_word_is_the_choice_of_none() {
    let region = |first: Value| {
        json!({"type":"string","title":"Region","default":"",
        "oneOf":[first, {"const":"us","title":"Ohio"}]})
    };
    let blank = region(json!({"const":"","title":" "}));
    let form = omp_form("Fill in the form", json!({"region":blank}), json!(null));
    assert_eq!(shown(&form).1[0].1, ["None of these", "Ohio"]);
    assert_eq!(
        form.answer(&pick(&[("region", &[0], None)])),
        accepted(json!({"region":""}))
    );
    let number = json!({"type":"number","title":"How many?"});
    let several = json!({"type":"array","title":"Which?","items":{"anyOf":[{"const":""}]}});
    let fields = json!({"region":blank,"n":number,"which":several});
    let form = omp_form("Fill in the form", fields, json!(null));
    let choices = |at: usize| match &whole(&form).1[at].kind {
        UiFieldKind::Choice {
            options, default, ..
        } => (options.clone(), default.clone()),
        other => panic!("{other:?}"),
    };
    let none = || "None of these".to_owned();
    assert_eq!(choices(0), (vec![none(), "Ohio".into()], vec![0]));
    assert_eq!(choices(2), (vec![none()], vec![]));
    for (first, label) in [
        (json!({"const":"","title":"Choose one"}), "Choose one"),
        (json!({"const":"eu"}), "eu"),
    ] {
        let form = json!({"region":region(first)});
        let form = omp_form("Fill in the form", form, json!(null));
        assert_eq!(shown(&form).1[0].1[0], label);
    }
}

/// The one text of a form that has to be written is a question, which takes no empty answer. An
/// example is said to be one there; a text that may be left out, and an extension's, is written in
/// directly.
#[test]
fn a_text_that_has_to_be_written_is_asked_as_a_question() {
    let name = |more: Value| {
        let mut name = json!({"type":"string","title":"Project name"});
        for (key, value) in more.as_object().unwrap() {
            name[key] = value.clone();
        }
        json!({ "name": name })
    };
    let form = omp_form("Fill in the form", name(json!({})), json!(["name"]));
    assert_eq!(
        shown(&form),
        (
            UNTITLED.to_owned(),
            vec![("Project name".to_owned(), vec![], false, true)]
        )
    );
    assert_eq!(
        form.answer(&pick(&[("name", &[], Some("orbit"))])),
        accepted(json!({"name":"orbit"}))
    );
    assert_eq!(form.answer(&pick(&[("name", &[], Some("  "))])), None);
    let example = name(json!({"description":"orbit"}));
    let form = omp_form("Fill in the form", example.clone(), json!(["name"]));
    assert_eq!(shown(&form).1[0].0, "Project name\n\nFor example: orbit");
    for (properties, required) in [
        (example, json!(null)),
        (
            json!({"value":{"type":"string","description":"orbit"}}),
            json!(["value"]),
        ),
    ] {
        let form = omp_form("Project name", properties, required);
        let UiPrompt::Input { placeholder, .. } = &form.prompt else {
            panic!("{:?}", form.prompt)
        };
        assert_eq!(placeholder.as_deref(), Some("orbit"));
    }
}

/// Its deck of cards: yes, no, or no answer, one card after the other.
#[test]
fn a_deck_of_omp_is_yes_no_or_skip_for_each_card() {
    let deck = json!({
        "keep":{"type":"boolean","title":"Keep the old table?","description":"It has 12 rows."},
        "ship":{"type":"boolean","title":"Ship on Friday?"},
        "tell":{"type":"boolean","title":"Tell everybody?"}
    });
    let form = omp_form("Fill in the form", deck.clone(), json!(null));
    let sides = || vec!["Yes".to_owned(), "No".to_owned(), "Skip".to_owned()];
    let card = |words: &str| (words.to_owned(), sides(), false, false);
    assert_eq!(
        shown(&form),
        (
            UNTITLED.to_owned(),
            vec![
                card("Keep the old table?\n\nIt has 12 rows."),
                card("Ship on Friday?"),
                card("Tell everybody?")
            ]
        )
    );
    let answers = |keep, ship, tell| {
        form.answer(&pick(&[
            ("keep", &[keep], None),
            ("ship", &[ship], None),
            ("tell", &[tell], None),
        ]))
    };
    assert_eq!(
        answers(0, 1, 2),
        accepted(json!({"keep":true,"ship":false}))
    );
    assert_eq!(answers(2, 2, 2), accepted(json!({})));
    assert_eq!(answers(3, 0, 0), None);
    // One that has to be answered, and an extension's yes or no, have nothing to skip to.
    let one = omp_form("Before I start", deck, json!(["keep"]));
    assert_eq!(shown(&one).1[0].1, ["Yes", "No"]);
    assert_eq!(shown(&one).1[1].1, sides());
    for required in [json!(["value"]), json!(null)] {
        let confirm = omp_form("Go on?", json!({"value":{"type":"boolean"}}), required);
        assert_eq!(shown(&confirm).1[0].1, ["Yes", "No"]);
    }
}

/// A deck that is too much for questions is a whole form, where a card has its three sides too: a
/// checkbox left alone would not tell a no from a card that was skipped. What its cards say is
/// read above it.
#[test]
fn a_deck_with_much_on_its_cards_still_tells_no_from_skipped() {
    let story = "The old table has rows that nothing reads. ".repeat(20);
    let deck = |cards: usize| -> Value {
        let card = |at| {
            let title = format!("Drop table {at}?");
            (
                format!("t{at}"),
                json!({"type":"boolean","title":title,"description":story}),
            )
        };
        Value::Object((0..cards).map(card).collect())
    };
    let form = omp_form("Fill in the form", deck(8), json!(["t7"]));
    let (message, fields) = whole(&form);
    assert_eq!(message, UNTITLED);
    let sides = |at: usize| match &fields[at].kind {
        UiFieldKind::Choice {
            options,
            multiple: false,
            default,
            ..
        } if default.is_empty() => options.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(sides(0), ["Yes", "No", "Skip"]);
    assert_eq!(sides(7), ["Yes", "No"]);
    assert_eq!(
        (&*fields[3].label, &fields[3].description),
        ("Drop table 3?", &None)
    );
    let read = form.context.as_deref().unwrap();
    assert_eq!(read.matches(&*story).count(), 8);
    assert!(read.starts_with(&format!("Drop table 0?\n\n{story}\n\nDrop table 1?")));
    let side = |id, at| (id, UiValue::Choices { selected: vec![at] });
    assert_eq!(
        form.answer(&filled(vec![
            side("t0", 0),
            side("t1", 1),
            side("t2", 2),
            side("t7", 1)
        ])),
        accepted(json!({"t0":true,"t1":false,"t7":false}))
    );
    // Where the words fit, they stay with their cards.
    let few = omp_form("Fill in the form", deck(3), json!(null));
    assert_eq!(few.context, None);
    assert_eq!(shown(&few).1.len(), 3);
}

fn whole(call: &UiCall) -> (&str, &[UiField]) {
    let UiPrompt::Form {
        message,
        source,
        fields,
    } = &call.prompt
    else {
        panic!("{:?}", call.prompt)
    };
    // It is nobody's server that asks.
    assert_eq!(*source, None);
    (message, fields)
}

fn filled(values: Vec<(&str, UiValue)>) -> UiAnswer {
    UiAnswer::Form {
        accept: true,
        values: (values.into_iter())
            .map(|(id, value)| UiFieldValue {
                id: id.into(),
                value,
            })
            .collect(),
    }
}

/// Numbers with their bounds, texts, a checkbox, and what may be left out: the whole form at once,
/// with what the agent put in.
#[test]
fn a_mixed_form_of_omp_is_shown_whole_with_what_it_put_in() {
    let properties = json!({
        "name":{"type":"string","title":"Project name","description":"orbit","minLength":2,"maxLength":20},
        "workers":{"type":"number","title":"How many workers?","minimum":1,"maximum":8,"default":2},
        "places":{"type":"array","title":"Which places?","items":{"anyOf":[
            {"const":"home","title":"Home"},{"const":"shop","title":"Shop"}]},"default":["home"]},
        "places__other":{"type":"string","title":"Which places? — Other",
            "description":"Another answer, added to those checked"},
        "tests":{"type":"boolean","title":"Write tests too","default":false},
        "region":{"type":"string","title":"Region","oneOf":[
            {"const":"eu","title":"Ireland"},{"const":"us","title":"Virginia"}],"default":"us"},
        "notes":{"type":"string","title":"Anything else?","default":"Keep it small.\nThanks."},
        "when":{"type":"string","title":"When?"}
    });
    let form = omp_form(
        "Set up the project\n\nA few things I cannot guess.",
        properties,
        json!(["name", "region"]),
    );
    let (message, fields) = whole(&form);
    assert_eq!(
        message,
        "Set up the project\n\nA few things I cannot guess."
    );
    let field = |id: &str| fields.iter().find(|field| field.id == id).unwrap();
    let labels: Vec<_> = (fields.iter())
        .map(|one| (one.label.as_str(), one.required))
        .collect();
    assert_eq!(
        labels,
        [
            ("Project name", true),
            ("How many workers?", false),
            ("Which places?", false),
            ("Other answer", false),
            ("Write tests too", false),
            ("Region", true),
            ("Anything else?", false),
            ("When?", false)
        ]
    );
    assert_eq!(field("name").description.as_deref(), Some("orbit"));
    assert_eq!(
        field("places__other").description.as_deref(),
        Some("Another answer, added to those checked")
    );
    let choice = |id: &str| match &field(id).kind {
        UiFieldKind::Choice {
            options, default, ..
        } => (options.clone(), default.clone()),
        other => panic!("{other:?}"),
    };
    assert_eq!(
        choice("places"),
        (vec!["Home".into(), "Shop".into(), "Other".into()], vec![0])
    );
    // A list without a field for another answer has no such choice.
    assert_eq!(
        choice("region"),
        (vec!["Ireland".into(), "Virginia".into()], vec![1])
    );
    assert!(matches!(
        &field("workers").kind,
        UiFieldKind::Number { integer: false, minimum: Some(min), maximum: Some(max), default: Some(two) }
            if (*min, *max, *two) == (1.0, 8.0, 2.0)
    ));
    assert!(matches!(
        &field("notes").kind,
        UiFieldKind::Text { default: Some(text), .. } if text == "Keep it small.\nThanks."
    ));

    let text = |text: &str| UiValue::Text { text: text.into() };
    let chosen = |selected: &[u32]| UiValue::Choices {
        selected: selected.to_vec(),
    };
    let answer = |places: Vec<(&str, UiValue)>| {
        let mut values = vec![("name", text("orbit")), ("region", chosen(&[0]))];
        values.extend(places);
        let mut answer = form.answer(&filled(values))?;
        let content = answer["content"].as_object_mut()?;
        assert_eq!(content.remove("name"), Some(json!("orbit")));
        assert_eq!(content.remove("region"), Some(json!("eu")));
        Some(answer["content"].take())
    };
    assert_eq!(
        answer(vec![
            ("workers", UiValue::Number { number: 3.0 }),
            ("tests", UiValue::Boolean { value: true }),
            ("notes", text("Fine.")),
        ]),
        Some(json!({"workers":3.0,"tests":true,"notes":"Fine."}))
    );
    // "Other" is not one of its values: the words beside it are the answer, or the word itself.
    let garage = json!({"places":["shop"],"places__other":"Garage"});
    for selected in [&[1, 2][..], &[1]] {
        let places = vec![
            ("places", chosen(selected)),
            ("places__other", text("Garage")),
        ];
        assert_eq!(answer(places), Some(garage.clone()));
    }
    assert_eq!(
        answer(vec![("places", chosen(&[2]))]),
        Some(json!({"places":[],"places__other":"Other"}))
    );
    assert_eq!(
        answer(vec![("places", chosen(&[0]))]),
        Some(json!({"places":["home"]}))
    );
    // Of several, what is written counts beside what is chosen, as it does there.
    assert_eq!(
        answer(vec![
            ("places", chosen(&[1])),
            ("places__other", text("Garage"))
        ]),
        Some(garage)
    );
    // What does not fit is not sent, and the form stays.
    assert_eq!(
        answer(vec![("workers", UiValue::Number { number: 9.0 })]),
        None
    );
    assert_eq!(answer(vec![("places", chosen(&[3]))]), None);
    let declined = UiAnswer::Form {
        accept: false,
        values: vec![],
    };
    assert_eq!(form.answer(&declined), Some(json!({"action":"decline"})));
    assert_eq!(form.answer(&pick(&[("name", &[], Some("orbit"))])), None);
    assert_eq!(form.cancelled(), json!({"action":"cancel"}));
}

/// Beside other fields a question with a required choice can still have an answer of one's own.
#[test]
fn a_required_choice_beside_other_fields_takes_another_answer() {
    let mut properties = database();
    properties["workers"] = json!({"type":"number","title":"How many workers?"});
    let form = omp_form("Fill in the form", properties, json!(["db"]));
    let (message, fields) = whole(&form);
    assert_eq!(message, UNTITLED);
    assert!(fields[0].required);
    let own = |values: Vec<(&str, UiValue)>| form.answer(&filled(values));
    let other = || ("db", UiValue::Choices { selected: vec![2] });
    let words = || {
        let text = "SQLite".into();
        ("db__other", UiValue::Text { text })
    };
    assert_eq!(
        own(vec![other(), words()]),
        accepted(json!({"db__other":"SQLite"}))
    );
    assert_eq!(own(vec![other()]), accepted(json!({"db__other":"Other"})));
    // Its field alone is no choice, which the form says before it is sent.
    assert_eq!(own(vec![words()]), None);
    // What is written is the answer, as OMP takes it, and not what the agent chose for a start.
    // The form leaves no words there once another choice is made.
    let postgres = || ("db", UiValue::Choices { selected: vec![0] });
    assert_eq!(
        own(vec![postgres(), words()]),
        accepted(json!({"db__other":"SQLite"}))
    );
    assert_eq!(own(vec![postgres()]), accepted(json!({"db":"pg"})));

    // A choice the agent called so itself stands for the field, and there is no second one.
    let mut properties = database();
    properties["db"]["oneOf"] =
        json!([{"const":"pg","title":"Postgres"},{"const":"else","title":"other"}]);
    properties["workers"] = json!({"type":"number","title":"How many workers?"});
    let form = omp_form("Fill in the form", properties, json!(["db"]));
    let UiFieldKind::Choice { options, .. } = &whole(&form).1[0].kind else {
        panic!("a choice")
    };
    assert_eq!(options, &["Postgres", "other"]);
    let its_own = ("db", UiValue::Choices { selected: vec![1] });
    assert_eq!(
        form.answer(&filled(vec![its_own, words()])),
        accepted(json!({"db":"else","db__other":"SQLite"}))
    );
}

/// The field for another answer goes by its choices' name, with more underscores where the form
/// has a field of that name, and by its title. A field that only looks like one keeps its own words.
#[test]
fn only_the_field_named_and_titled_so_is_the_one_for_another_answer() {
    let choices = json!({"type":"string","title":"Which?","oneOf":[{"const":"a","title":"A"}]});
    let field = json!({"type":"string","title":"Which? — Other"});
    let labels = |properties: Value, required: Value| {
        let form = omp_form("Fill in the form", properties, required);
        let fields = whole(&form).1.iter();
        fields.map(|one| one.label.clone()).collect::<Vec<_>>()
    };
    let number = json!({"type":"number","title":"How many?"});
    assert_eq!(
        labels(
            json!({"db":choices,"db__other_":field,"db__other":{"type":"string","title":"Its own"},"n":number}),
            json!(null)
        ),
        ["Which?", "Other answer", "Its own", "How many?"]
    );
    for (properties, required) in [
        // Another name, a number of something, or one that is required.
        (
            json!({"db":choices,"db_other":field,"n":number}),
            json!(null),
        ),
        (
            json!({"db":choices,"db__others":field,"n":number}),
            json!(null),
        ),
        (json!({"db":number,"db__other":field}), json!(null)),
        // Two texts, each of which may be left empty: both at once.
        (
            json!({"db":{"type":"string","title":"Which?"},"db__other":field}),
            json!(null),
        ),
        (
            json!({"db":choices,"db__other":field,"n":number}),
            json!(["db__other"]),
        ),
    ] {
        let labels = labels(properties.clone(), required);
        assert!(
            labels.contains(&"Which? — Other".to_owned()),
            "{properties}: {labels:?}"
        );
    }
    // One of the form's own by that name has another title.
    let its_own = json!({"db":choices,"db__other":{"type":"string","title":"Its own"},"n":number});
    assert_eq!(
        labels(its_own, json!(null)),
        ["Which?", "Its own", "How many?"]
    );
    // It stands under its group, although names that are numbers come before every other in
    // JavaScript, and so does each of two groups' own.
    let numbered = json!({"1":choices,"2":number,"3":choices,"1__other":field,"3__other":field});
    let under = [
        "Which?",
        "Other answer",
        "How many?",
        "Which?",
        "Other answer",
    ];
    assert_eq!(labels(numbered, json!(null)), under);
    for two in [
        json!({"a":choices,"a__other":field,"b":choices,"b__other":field}),
        json!({"1":choices,"2":choices,"1__other":field,"2__other":field}),
    ] {
        let questions = shown(&omp_form("Fill in the form", two, json!(null))).1;
        assert_eq!(questions.len(), 2);
        assert!(questions.iter().all(|(.., own_answer)| *own_answer));
    }
}

/// An extension's editor opens with the text there is to change, and a field with a limit has it.
#[test]
fn an_editor_of_omp_starts_with_its_text() {
    // To the letter: a file's first line may stand in, and its last one end.
    let draft = "  - name: login\n    needs: [who, when]\n";
    let editor = omp_form(
        "Edit the message",
        json!({"value":{"type":"string","default":draft}}),
        json!(["value"]),
    );
    let (message, fields) = whole(&editor);
    assert_eq!(message, "Edit the message");
    assert_eq!(fields.len(), 1);
    assert_eq!(
        (&*fields[0].label, fields[0].required),
        ("Your answer", true)
    );
    assert!(matches!(
        &fields[0].kind,
        UiFieldKind::Text { default: Some(text), .. } if text == draft
    ));
    let text = "Fix the login".to_owned();
    assert_eq!(
        editor.answer(&filled(vec![("value", UiValue::Text { text })])),
        accepted(json!({"value":"Fix the login"}))
    );
    // An editor without a text, and a form's one field without a limit, are written in directly.
    for (property, whole_form) in [
        (json!({"type":"string","title":"Name"}), false),
        (json!({"type":"string","title":"Name","maxLength":20}), true),
        (
            json!({"type":"string","title":"Name","default":"orbit"}),
            true,
        ),
        (json!({"type":"number","title":"Name"}), true),
    ] {
        let form = omp_form("Fill in the form", json!({"name":property}), json!(null));
        assert_eq!(
            matches!(form.prompt, UiPrompt::Form { .. }),
            whole_form,
            "{property}"
        );
    }
}

/// What the agent recommends says so once, and never at the cost of the choice itself.
#[test]
fn a_recommended_choice_says_so_once() {
    let long = "l".repeat(250);
    let labels = |titles: &[&str], default: Value| {
        let choices: Vec<_> = (titles.iter())
            .map(|title| json!({"const":title,"title":title}))
            .collect();
        let properties =
            json!({"q":{"type":"string","title":"Which?","oneOf":choices,"default":default}});
        shown(&omp_form("Go", properties, json!(null))).1[0]
            .1
            .clone()
    };
    assert_eq!(labels(&["A", "B"], json!("B")), ["A", "B (Recommended)"]);
    assert_eq!(labels(&["A", "B"], json!("C")), ["A", "B"]);
    assert_eq!(labels(&["A", "B"], json!(null)), ["A", "B"]);
    let said = "B (recommended)";
    assert_eq!(labels(&["A", said], json!(said)), ["A", said]);
    assert_eq!(labels(&["A", &long], json!(long)), ["A", &long]);
}

/// Words that a card cannot hold are read in the chat, where there is room for them, and the card
/// asks. A plan's first lines come under what is asked of it; a form's words lead up to it.
#[test]
fn long_words_over_a_question_of_omp_go_into_the_chat() {
    let plan = "1. Move the sessions into their own table.\n".repeat(80);
    let asks = "Approve plan \"Sessions\" and start implementation?";
    let approval = omp_form(
        &format!("{asks}\n\n{plan}"),
        json!({"value":{"type":"string","enum":["Approve","Refine"]}}),
        json!(["value"]),
    );
    assert_eq!(shown(&approval).1[0].0, asks);
    assert_eq!(approval.context.as_deref(), Some(&*plan));
    assert_eq!(
        approval.answer(&pick(&[("value", &[0], None)])),
        accepted(json!({"value":"Approve"}))
    );

    let story = "Two ways would work here. ".repeat(100);
    let diff = "-old line\n+new line";
    let list = "- One\n- Two";
    let steps = "1. One\n2. Two";
    let quoted = "It says ```\nand goes on";
    let words = [&story, diff, list, steps, quoted, "Which?"].join("\n\n");
    let form = omp_form(&words, database(), json!(["db"]));
    assert_eq!(shown(&form).0, UNTITLED);
    let read = [
        &*story,
        "```\n-old line\n+new line\n```",
        list,
        steps,
        "````\nIt says ```\nand goes on\n````",
        "Which?",
    ]
    .join("\n\n");
    assert_eq!(form.context.as_deref(), Some(&*read));
    // So is a whole form's.
    let mut mixed = database();
    mixed["workers"] = json!({"type":"number","title":"How many workers?"});
    let mixed = omp_form(&words, mixed, json!(["db"]));
    assert_eq!(whole(&mixed).0, UNTITLED);
    assert_eq!(mixed.context.as_deref(), Some(&*read));
    // What fits stays on the card.
    let short = omp_form(&[diff, list].join("\n\n"), database(), json!(["db"]));
    assert_eq!(shown(&short).0, [diff, list].join("\n\n"));
    assert_eq!(short.context, None);
}

/// The chat reads Markdown and OMP writes plain text: a word with marks that would be taken out of
/// it is code there. What is code already, a link to the web and marks that count for nothing stay.
#[test]
fn words_above_a_card_are_read_to_the_letter() {
    let story = "Two ways would work here. ".repeat(100);
    let above = |words: &str| {
        let form = omp_form(&format!("{story}\n\n{words}"), database(), json!(["db"]));
        let read = form.context.unwrap();
        read.strip_prefix(&format!("{story}\n\n"))
            .map(str::to_owned)
    };
    for (words, read) in [
        (
            "Which of src/__tests__/app.test.ts and src/*.ts,test/*.ts?",
            "Which of `src/__tests__/app.test.ts` and `src/*.ts,test/*.ts`?",
        ),
        (
            "Add $HOME/bin:$PATH (or *.ts, *.js).",
            "Add `$HOME/bin:$PATH` (or `*.ts`, `*.js`).",
        ),
        (
            "(**Careful**: __init__.py!) _So_",
            "(`**Careful**`: `__init__.py`!) `_So_`",
        ),
        ("From $5 to 5$", "From `$5` to `5$`"),
        // One that is code for another mark would end a formula that began at the one before.
        (
            "Remove $HOME/.cache and $TMP/*.log, and every *.bak?",
            "Remove `$HOME/.cache` and `$TMP/*.log`, and every `*.bak`?",
        ),
        (
            "- $HOME: where $TMP/__a and __b go",
            "- `$HOME`: where `$TMP/__a` and `__b` go",
        ),
        (r"\(x\) costs \$5", r"`\(x\)` costs `\$5`"),
        ("It`s *so*", "`` It`s `` `*so*`"),
        (
            "Keep $HOME and $TMP, not *.ts or *.js",
            "Keep $HOME and $TMP, not `*.ts` or `*.js`",
        ),
        ("Not a_b_c, a__ or b__?", "Not a_b_c, `a__` or `b__`?"),
        ("Call handlers[0](event).", "Call `handlers[0](event)`."),
        // Where a line begins.
        ("# Title", "`#` Title"),
        ("\u{a0}> Quoted", "\u{a0}`>` Quoted"),
        ("~~~ and on", "`~~~` and on"),
        ("* One", "`*` One"),
        ("+ One\n\n- +2 *a*b", "`+` One\n\n- +2 `*a*b`"),
        // Its own code.
        (
            "Run `npm test *.ts`, (``a`b`` and *this*)",
            "Run `npm test *.ts`, (``a`b`` and `*this*`)",
        ),
    ] {
        assert_eq!(above(words).as_deref(), Some(read));
    }
    for words in [
        "snake_case_name, some_other_one, $5 and US$10",
        "$ npm install with $HOME and $PATH",
        "2 * 3 * 4 # not > so + much",
        "Only **kwargs and __all of $HOME",
        r"C:\Users\me and C:\me",
        "See [the docs](https://example.com/a), [the plan](docs/plan.md) or [b.ts](a/b.ts)",
        "- One\n- Two",
        "",
    ] {
        assert_eq!(above(words).as_deref(), Some(words));
    }
}

/// What the agent wrote as code can have empty lines and begins where it wants to: it stays one
/// block with its room, and the words before it stay words.
#[test]
fn code_above_a_card_keeps_its_empty_lines_and_its_room() {
    let story = "Two ways would work here. ".repeat(100);
    let above = |words: &str| {
        let form = omp_form(&format!("{story}\n\n{words}"), database(), json!(["db"]));
        let read = form.context.unwrap();
        read.strip_prefix(&format!("{story}\n\n"))
            .map(str::to_owned)
    };
    let kept = |code: &str| format!("```\n{code}\n```");
    let class = "class A:\n    x = 1\n\n    def f(self):\n        return 1\n\n\tdef g(self): ...\n\n\n    y = 2";
    for (words, read) in [
        (class.to_owned(), kept(class)),
        // Four and more line ends are empty lines as well.
        (
            "a:\n  b\n\n\n\n  c\n\n\n\nWhich?".into(),
            format!("{}\n\nWhich?", kept("a:\n  b\n\n\n\n  c")),
        ),
        // One line that begins with room, alone and under words, which are none of it.
        ("    return 1".into(), kept("    return 1")),
        (
            "Drop this *line*, not *that*:\n\n\treturn 1\n\n  and this".into(),
            format!(
                "Drop this `*line*`, not `*that*`:\n\n{}",
                kept("\treturn 1\n\n  and this")
            ),
        ),
        // A list is none, and what begins at the edge may be anything.
        (
            "- One\n- Two\n\n    return 1\n\nWhich?".into(),
            format!("- One\n- Two\n\n{}\n\nWhich?", kept("    return 1")),
        ),
        ("One\n\n\nTwo".into(), "One\n\nTwo".into()),
        ("\u{a0}One".into(), "\u{a0}One".into()),
    ] {
        assert_eq!(above(&words), Some(read));
    }
}

/// What a card has no room for is read whole in the chat above it, and the card keeps how it
/// begins: a choice and what it means, a question, what is said of one. The answer is by position,
/// so it is never a shortened one.
#[test]
fn what_a_card_cuts_is_read_whole_above_it() {
    let long = format!("{} {} end", "é".repeat(254), "é".repeat(50));
    let begins = format!("{}…", "é".repeat(254));
    let fields = |form: &UiCall| {
        let (_, fields) = whole(form);
        let options = |field: &UiField| match &field.kind {
            UiFieldKind::Choice { options, .. } => options.clone(),
            _ => vec![],
        };
        let field = |field: &UiField| {
            (
                field.label.clone(),
                field.description.clone(),
                options(field),
            )
        };
        fields.iter().map(field).collect::<Vec<_>>()
    };
    let second = |form: &UiCall, id| {
        form.answer(&filled(vec![(id, UiValue::Choices { selected: vec![1] })]))
    };

    // A choice, by its title and by its value alone.
    let titled = json!([{"const":"a","title":"The short way"},{"const":"b","title":long}]);
    let html = json!({"way":{"type":"string","title":"Which way?","oneOf":titled}});
    let form = omp_form("Fill in the form", html, json!(null));
    let cut = || vec!["The short way".to_owned(), begins.clone()];
    assert_eq!(fields(&form), [("Which way?".to_owned(), None, cut())]);
    assert_eq!(form.context, Some(format!("Which way?\n\n- {long}")));
    assert_eq!(second(&form, "way"), accepted(json!({"way":"b"})));
    let plain = json!({"value":{"type":"string","enum":["The short way", long]}});
    let form = omp_form("Which way?", plain, json!(["value"]));
    assert_eq!(whole(&form).0, "Which way?");
    assert_eq!(fields(&form), [("Your answer".to_owned(), None, cut())]);
    assert_eq!(form.context, Some(format!("Your answer\n\n- {long}")));
    assert_eq!(second(&form, "value"), accepted(json!({"value":long})));

    // Its ask dialog says what each choice means, which a form has no place for.
    let words = |text: &str| Some(text.to_owned());
    let dialog = |meant: Value| {
        let way = json!({"type":"string","title":"Which way?","description":"way","oneOf":meant});
        let other = json!({"type":"string","title":"Other (type your own)"});
        let dialog = json!({"q0":way,"q0__other":other});
        omp_form("Which way?", dialog, json!(null))
    };
    let form = dialog(json!([
        {"const":"a","title":"One","description":"More\nof it"},{"const":long}
    ]));
    assert_eq!(
        fields(&form),
        [
            (
                "Which way?".to_owned(),
                words("way"),
                vec!["One".to_owned(), begins.clone(), "Other".to_owned()]
            ),
            ("Other answer".to_owned(), None, vec![])
        ]
    );
    assert_eq!(
        form.context,
        Some(format!("Which way?\n\n- One: More of it\n- {long}"))
    );
    let marks = json!([{"const":"a","title":"*.ts","description":"and *.js"}]);
    let marks = json!({"way":{"type":"string","title":"Which of *a* way?","oneOf":marks},
        "n":{"type":"number","title":"How many?"}});
    let read = "Which of `*a*` way?\n\n- `*.ts`: and `*.js`";
    let marks = omp_form("Fill in the form", marks, json!(null));
    assert_eq!(marks.context.as_deref(), Some(read));
    let much = "It has to be said at length. ".repeat(80);
    let form = dialog(json!([{"const":"a","title":"One","description":much}]));
    assert_eq!(fields(&form)[0].2, ["One", "Other"]);
    assert_eq!(form.context, Some(format!("Which way?\n\n- One: {much}")));

    // A question, and what is said of one: a paragraph above a group is its title there.
    let much = format!("{much}\n+ a line of a diff");
    let html = json!({
        "way":{"type":"string","title":long,"oneOf":[{"const":"a","title":"A"},{"const":"b","title":"B"}]},
        "n":{"type":"number","title":"How many?","description":much},
        "m":{"type":"number","title":"How much?","description":"In all"}
    });
    let form = omp_form("Two things", html, json!(null));
    assert_eq!(
        fields(&form),
        [
            (begins, None, vec!["A".to_owned(), "B".to_owned()]),
            ("How many?".to_owned(), None, vec![]),
            ("How much?".to_owned(), words("In all"), vec![])
        ]
    );
    let read = format!("{long}\n\nHow many?\n\n```\n{much}\n```");
    assert_eq!(form.context, Some(read));
    // Words that lead up to the form come before those of its fields.
    let story = "Two ways would work here. ".repeat(100);
    let html = json!({"n":{"type":"number","title":long}});
    let form = omp_form(&story, html, json!(null));
    assert_eq!(whole(&form).0, UNTITLED);
    assert_eq!(form.context, Some(format!("{story}\n\n{long}")));
}

/// Where what is said of the fields is too much for one card, all of it is read above, in turn.
#[test]
fn a_form_with_much_on_its_fields_keeps_their_names() {
    let story = "It counts what nobody has read. ".repeat(20);
    let mut fields = database();
    for at in 0..12 {
        let title = format!("Limit {at}");
        fields[format!("n{at}")] = json!({"type":"number","title":title,"description":story});
    }
    let form = omp_form("Fill in the form", fields, json!(null));
    let (_, fields) = whole(&form);
    assert_eq!(fields.len(), 14);
    assert!(fields.iter().all(|field| field.description.is_none()));
    assert_eq!(fields[13].label, "Limit 11");
    let read = form.context.unwrap();
    assert_eq!(read.matches(&*story).count(), 12);
    assert!(read.starts_with(&format!("Limit 0\n\n{story}\n\nLimit 1\n\n")));
}

/// In a whole form too a group that is required takes no empty answer.
#[test]
fn a_required_group_beside_other_fields_wants_one_of_its_choices() {
    let mut mixed = json!({
        "places":{"type":"array","title":"Which places?","items":{"anyOf":[
            {"const":"home","title":"Home"},{"const":"shop","title":"Shop"}]}},
        "n":{"type":"number","title":"How many?"}
    });
    let least = |form: &UiCall| match &whole(form).1[0].kind {
        UiFieldKind::Choice { min_items, .. } => *min_items,
        other => panic!("{other:?}"),
    };
    let form = omp_form("Fill in the form", mixed.clone(), json!(["places"]));
    assert_eq!(least(&form), Some(1));
    let chosen = |selected: &[u32]| {
        let selected = selected.to_vec();
        form.answer(&filled(vec![("places", UiValue::Choices { selected })]))
    };
    assert_eq!(chosen(&[]), None);
    assert_eq!(chosen(&[1]), accepted(json!({"places":["shop"]})));
    assert_eq!(
        least(&omp_form("Fill in the form", mixed.clone(), json!(null))),
        None
    );
    // One that says how many keeps to it.
    mixed["places"]["minItems"] = json!(2);
    assert_eq!(
        least(&omp_form("Fill in the form", mixed, json!(["places"]))),
        Some(2)
    );
}

/// The daily watch gives the newest Oh My Pi these answers and records what its model hears of each
/// (docs/harness-watch.md). This is the other half: everything it was recorded to ask is shown, and
/// the answers the watch gives are the ones a person's become here.
#[test]
fn what_omp_was_recorded_to_ask_is_shown_and_answered_as_the_watch_does() {
    /// A whole number is the same one however it is written.
    fn plain(value: Value) -> Value {
        match value {
            Value::Number(number) => json!(number.as_f64()),
            Value::Array(values) => values.into_iter().map(plain).collect(),
            Value::Object(fields) => (fields.into_iter())
                .map(|(key, value)| (key, plain(value)))
                .collect(),
            other => other,
        }
    }
    let contract = include_str!("../../../../.github/harness/contract-omp.json");
    let contract: Value = serde_json::from_str(contract).unwrap();
    let facts: Vec<_> = (contract["facts"].as_array().unwrap().iter())
        .map(|fact| fact.as_str().unwrap())
        .collect();
    // What stands after a fact's beginning, up to where its JSON ends.
    let after = |beginning: String| -> Vec<Value> {
        (facts.iter())
            .filter_map(|fact| fact.strip_prefix(&beginning))
            .filter_map(|rest| {
                serde_json::Deserializer::from_str(rest)
                    .into_iter()
                    .next()?
                    .ok()
            })
            .collect()
    };
    let text = |text: &str| UiValue::Text { text: text.into() };
    let chosen = |at: u32| UiValue::Choices { selected: vec![at] };
    let cases = [
        (
            "a choice",
            [
                pick(&[("db", &[1], None)]),
                pick(&[("db", &[], Some("SQLite"))]),
            ],
        ),
        (
            "several kinds",
            [
                filled(vec![
                    ("name", text("orbit")),
                    ("workers", UiValue::Number { number: 3.0 }),
                    ("places", chosen(1)),
                    ("places__other", text("Garage")),
                    ("tests", UiValue::Boolean { value: true }),
                    ("region", chosen(0)),
                    ("notes", text("Keep it small.\nThanks.")),
                ]),
                filled(vec![
                    ("name", text("orbit")),
                    ("tests", UiValue::Boolean { value: false }),
                ]),
            ],
        ),
        (
            "a deck",
            [
                pick(&[("keep", &[0], None), ("ship", &[1], None)]),
                pick(&[("keep", &[2], None), ("ship", &[2], None)]),
            ],
        ),
        (
            "a plan",
            [
                pick(&[("value", &[0], None)]),
                pick(&[("value", &[1], None)]),
            ],
        ),
    ];
    let asked = (facts.iter()).filter(|fact| fact.starts_with("asks ("));
    assert_eq!(asked.count(), cases.len());
    for (name, answers) in cases {
        let mut params = after(format!("asks ({name}): ")).remove(0);
        params["sessionId"] = json!("s");
        let card = call("elicitation/create", params, false);
        let given: Vec<_> = (after(format!("hears ({name}) ")).into_iter())
            .map(plain)
            .collect();
        assert_eq!(given.len(), answers.len(), "{name}");
        for answer in answers {
            let mut sent = card.answer(&answer).unwrap();
            assert_eq!(sent["action"], "accept", "{name}");
            let content = plain(sent["content"].take());
            assert!(given.contains(&content), "{name}: {content}");
        }
    }
}
