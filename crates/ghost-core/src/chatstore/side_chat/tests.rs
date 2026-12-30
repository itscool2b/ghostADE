use ghost_protocol::composer::SteeringState;
use ghost_protocol::tasks::{BackgroundTask, TaskKind, TaskStatus};
use ghost_protocol::{
    PermissionDecision, PermissionRequest, PlanEntry, PlanStatus, ResolvedBy, StopReason,
    ToolContent, ToolKind, ToolStatus, ToolUpdate, UiQuestion, UiQuestionAnswer, UiQuestionOption,
};

use super::*;
use crate::chatstore::test_support::queries::watched;
use crate::chatstore::test_support::{TestDb, event_row};
use crate::side_chat::{Heard, RECORD_BYTES};

fn choice(agent: &str, model: Option<&str>) -> SideChoice {
    SideChoice {
        agent_id: agent.into(),
        model: model.map(str::to_owned),
        ..SideChoice::default()
    }
}

fn aside(db: &TestDb, id: &str, about: &str, now: i64) -> rusqlite::Result<ChatRecord> {
    let made = execute(
        db.conn(),
        "dev",
        now,
        Command::Create {
            id: id.into(),
            about: about.into(),
            choice: choice("mock", Some("small")),
        },
    )?;
    match made {
        Reply::Created(chat) => Ok(chat),
        _ => panic!("a chat"),
    }
}

fn list(db: &TestDb, about: &str) -> (Vec<SideChat>, Option<SideChoice>) {
    let command = Command::List {
        about: about.into(),
    };
    match execute(db.conn(), "dev", 9, command).unwrap() {
        Reply::List { chats, remembered } => (chats, remembered),
        _ => panic!("a list"),
    }
}

/// A chat of one turn, row by row.
struct Script<'a> {
    db: &'a TestDb,
    chat: String,
    turn: String,
    seq: u32,
}

impl<'a> Script<'a> {
    fn new(db: &'a TestDb, chat: &str) -> Script<'a> {
        Script {
            db,
            chat: chat.into(),
            turn: String::new(),
            seq: 0,
        }
    }

    fn begin(&mut self, ordinal: u32, question: &str) -> &mut Self {
        self.turn = format!("turn-{ordinal}");
        self.db.turn(&self.chat, &self.turn, ordinal, self.seq);
        let turn_id = self.turn.clone();
        self.add(GhostEvent::TurnStarted {
            turn_id: turn_id.clone(),
            prompt_id: None,
            origin: None,
        });
        self.add(GhostEvent::UserMessageDelta {
            message_id: format!("q{ordinal}"),
            text: question.into(),
        })
    }

    fn add(&mut self, event: GhostEvent) -> &mut Self {
        let turn = (!self.turn.is_empty()).then_some(self.turn.as_str());
        self.db
            .append(&self.chat, &[event_row(self.seq, turn, &event)]);
        self.seq += 1;
        self
    }

    fn say(&mut self, id: &str, text: &str) -> &mut Self {
        self.add(GhostEvent::MessageDelta {
            message_id: id.into(),
            text: text.into(),
        })
    }

    fn end(&mut self, status: &str) -> &mut Self {
        let turn_id = self.turn.clone();
        self.db
            .conn()
            .execute(
                "UPDATE turns SET status=?2 WHERE id=?1",
                params![turn_id, status],
            )
            .unwrap();
        self.add(GhostEvent::TurnEnded {
            turn_id,
            stop_reason: StopReason::EndTurn,
            usage: None,
            duration_ms: None,
            recovered: false,
        });
        self.turn.clear();
        self
    }
}

fn whole(db: &TestDb, chat: &str) -> Telling {
    read(
        db.conn(),
        &Read {
            chat_id: chat.into(),
            from: 0,
            budget: RECORD_BYTES,
            words_only: false,
        },
    )
    .unwrap()
}

fn text(telling: &Telling) -> String {
    crate::side_chat::record(&telling.turns, RECORD_BYTES, &str::to_owned).text
}

#[test]
fn a_side_chat_is_made_where_its_chat_is_and_belongs_to_it() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let one = aside(&db, "s1", &chat, 10).unwrap();
    let source = rows::chat(db.conn(), "dev", &chat).unwrap().unwrap();
    assert_eq!(
        (one.folder, one.folder_id, one.agent_id.as_str()),
        (source.folder, source.folder_id, "mock")
    );
    let marks = super::super::marks::read(db.conn(), "s1").unwrap();
    assert_eq!(marks.about.as_deref(), Some(chat.as_str()));
    assert_eq!(
        super::choice(db.conn(), "s1").unwrap(),
        Some(choice("mock", Some("small")))
    );
    assert_eq!(super::choice(db.conn(), &chat).unwrap(), None);

    // One about a side chat, or about a chat that is not there, is not made.
    assert!(aside(&db, "s2", "s1", 11).is_err());
    assert!(aside(&db, "s2", "nobody", 11).is_err());
    db.conn()
        .execute("UPDATE chats SET deleted=1 WHERE id=?1", [&chat])
        .unwrap();
    assert!(aside(&db, "s2", &chat, 11).is_err());
}

#[test]
fn the_menu_lists_a_chat_s_own_side_chats_and_who_answers_in_each() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let other = db.chat("/work");
    aside(&db, "s1", &chat, 10).unwrap();
    aside(&db, "s2", &chat, 11).unwrap();
    aside(&db, "s3", &other, 12).unwrap();
    assert_eq!(list(&db, &chat).1, None);

    // The one asked last comes first.
    rows::touch_chat(db.conn(), "s1", 50).unwrap();
    let luna = choice("codex", Some("luna"));
    execute(
        db.conn(),
        "dev",
        51,
        Command::Choose {
            id: "s2".into(),
            choice: luna.clone(),
        },
    )
    .unwrap();
    execute(db.conn(), "dev", 52, Command::Remember(luna.clone())).unwrap();
    let (chats, remembered) = list(&db, &chat);
    let shown: Vec<(&str, &SideChoice)> = chats
        .iter()
        .map(|side| (side.chat_id.as_str(), &side.choice))
        .collect();
    let small = choice("mock", Some("small"));
    assert_eq!(shown, [("s1", &small), ("s2", &luna)]);
    assert_eq!(remembered, Some(luna));
    assert_eq!(
        rows::chat(db.conn(), "dev", "s2").unwrap().unwrap().agent_id,
        "codex",
        "the chat's own agent follows"
    );
    assert_eq!(of(db.conn(), &chat).unwrap().len(), 2);

    // What another device remembers is its own, and an ordinary chat chooses nobody.
    let elsewhere = Command::List {
        about: chat.clone(),
    };
    let Reply::List { remembered, .. } = execute(db.conn(), "else", 53, elsewhere).unwrap() else {
        panic!("a list")
    };
    assert_eq!(remembered, None);
    let ordinary = Command::Choose {
        id: chat,
        choice: small,
    };
    assert!(execute(db.conn(), "dev", 54, ordinary).is_err());
}

#[test]
fn a_turn_under_way_is_told_with_what_still_runs_and_what_it_waits_for() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let mut script = Script::new(&db, &chat);
    script.begin(1, "Fix the crash").say("a", "Fixed").say("a", " it.");
    script.end("completed").begin(2, "Now the tests");
    script
        .say("b", "Running them.")
        .add(GhostEvent::ToolCall(ToolCall {
            kind: ToolKind::Execute,
            title: "npm test".into(),
            status: ToolStatus::InProgress,
            raw_input: Some(serde_json::json!({"command": "npm test"})),
            ..default_tool("c1")
        }))
        .add(GhostEvent::ToolUpdate(ToolUpdate {
            tool_call_id: "c1".into(),
            content: Some(vec![ToolContent::Text {
                text: "a page of output".into(),
                truncated: None,
            }]),
            ..ToolUpdate::default()
        }))
        .add(GhostEvent::PermissionRequested(PermissionRequest {
            request_id: "p1".into(),
            tool_call_id: None,
            title: "Bash".into(),
            kind: Some(ToolKind::Execute),
            raw_input: Some(serde_json::json!({"command": "rm -r build"})),
            content: Vec::new(),
            locations: Vec::new(),
            options: Vec::new(),
            truncated: None,
        }));
    let telling = whole(&db, &chat);
    assert!(!telling.left_out);
    assert!(telling.turns[1].is_running());
    let told = text(&telling);
    assert!(told.contains("The person:\nFix the crash\n\nmock:\nFixed it.\n"), "{told}");
    assert!(told.contains("- ran `npm test`: still running\n"), "{told}");
    assert!(told.contains("- waits for the person: may it run `rm -r build`?"));
    assert!(!told.contains("a page of output"), "what a command printed stays out");

    // Once it is answered it waits no more.
    script.add(GhostEvent::PermissionResolved {
        request_id: "p1".into(),
        decision: PermissionDecision::Cancelled,
        by: ResolvedBy::User,
    });
    assert!(!text(&whole(&db, &chat)).contains("waits for the person"));
}

#[test]
fn what_a_person_is_asked_is_told_with_their_answer_and_a_form_without_it() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let ask = |id: &str, prompt: UiPrompt| {
        GhostEvent::UiRequest(UiRequest {
            request_id: id.into(),
            prompt,
        })
    };
    let answer = |id: &str, answer: Option<UiAnswer>| GhostEvent::UiResolved {
        request_id: id.into(),
        answer,
        by: ResolvedBy::User,
    };
    let option = |label: &str| UiQuestionOption {
        label: label.into(),
        description: String::new(),
    };
    let mut script = Script::new(&db, &chat);
    script
        .begin(1, "Go")
        .add(ask(
            "u1",
            UiPrompt::Questions {
                message: String::new(),
                questions: vec![UiQuestion {
                    id: "which".into(),
                    header: "Which".into(),
                    question: "Which way?".into(),
                    options: vec![option("Left"), option("Right")],
                    multi_select: false,
                    allow_free_text: true,
                }],
            },
        ));
    assert!(text(&whole(&db, &chat)).contains("- waits for the person: Which way? (Left / Right)"));
    script
        .add(answer(
            "u1",
            Some(UiAnswer::Questions {
                answers: vec![UiQuestionAnswer {
                    question_id: "which".into(),
                    selected: vec![1],
                    text: Some("slowly".into()),
                }],
            }),
        ))
        .add(ask(
            "u2",
            UiPrompt::Form {
                message: "Sign in".into(),
                source: None,
                fields: Vec::new(),
            },
        ))
        .add(answer(
            "u2",
            Some(UiAnswer::Form {
                accept: true,
                values: Vec::new(),
            }),
        ))
        .add(ask(
            "u3",
            UiPrompt::Confirm {
                message: "Sure?".into(),
            },
        ))
        .add(answer("u3", None));
    let told = text(&whole(&db, &chat));
    assert!(
        told.contains("- asked the person: Which way? (Left / Right)\n  Which way?: Right, slowly\n"),
        "{told}"
    );
    assert!(told.contains("- asked the person: Sign in\n  it was filled in and sent\n"));
    assert!(told.contains("- asked the person: Sure?\n  it was not answered\n"));
}

#[test]
fn only_what_reached_the_agent_counts_as_said_and_the_last_plan_stands() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let step = |content: &str, status: PlanStatus| PlanEntry {
        content: content.into(),
        status,
        priority: None,
    };
    let sent = |id: &str, state: SteeringState| GhostEvent::SteeringStatus {
        message_id: id.into(),
        state,
        detail: None,
    };
    let words = |id: &str, text: &str| GhostEvent::UserMessageDelta {
        message_id: id.into(),
        text: text.into(),
    };
    let mut script = Script::new(&db, &chat);
    script
        .begin(1, "Go")
        .add(GhostEvent::PlanUpdated {
            entries: vec![step("Look", PlanStatus::InProgress)],
        })
        .add(words("s1", "Also the docs"))
        .add(sent("s1", SteeringState::Pending))
        .add(sent("s1", SteeringState::Accepted))
        .add(words("s2", "Never arrived"))
        .add(sent("s2", SteeringState::Rejected))
        .add(words("project.check.s3", "The check failed"))
        .add(sent("project.check.s3", SteeringState::Accepted))
        .say("a", "On it")
        .add(GhostEvent::PlanUpdated {
            entries: vec![
                step("Look", PlanStatus::Completed),
                step("Mend", PlanStatus::InProgress),
            ],
        });
    let told = text(&whole(&db, &chat));
    assert!(told.contains("The person:\nAlso the docs"), "{told}");
    assert!(told.contains("Ghost, with what the project's check found:\nThe check failed"));
    assert!(!told.contains("Never arrived"));
    assert_eq!(told.matches("its list of steps now").count(), 1);
    assert!(told.find("On it").unwrap() < told.find("[now] Mend").unwrap());
}

#[test]
fn a_helper_s_report_and_an_error_are_told_and_so_is_who_worked() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let task = |status: TaskStatus, summary: Option<&str>| {
        GhostEvent::TaskUpdated(BackgroundTask {
            task_id: "h".into(),
            kind: TaskKind::Agent,
            title: "Map the code".into(),
            agent_type: None,
            tool_call_id: None,
            parent_task_id: None,
            backgrounded: true,
            status,
            activity: Some("Reading a.rs".into()),
            tool_uses: None,
            tokens: None,
            duration_ms: None,
            started_at: None,
            ended_at: None,
            prompt: None,
            summary: summary.map(str::to_owned),
            summary_truncated: None,
        })
    };
    let mut script = Script::new(&db, &chat);
    script.begin(1, "Go").add(task(TaskStatus::Running, None));
    assert!(
        text(&whole(&db, &chat))
            .contains("- a helper agent, \"Map the code\": still running\n  Reading a.rs\n")
    );
    script
        .add(task(TaskStatus::Completed, Some("Three modules.")))
        .add(GhostEvent::Error {
            kind: ghost_protocol::ErrorKind::AgentError,
            message: "The connection broke".into(),
            detail: None,
            recoverable: true,
        })
        .end("failed");
    let told = text(&whole(&db, &chat));
    assert!(told.starts_with("Turn 1 (mock, failed)"), "{told}");
    assert!(told.contains("- a helper agent, \"Map the code\": finished\n  Three modules.\n"));
    assert!(told.contains("- went wrong: The connection broke"));
}

#[test]
fn a_long_chat_is_read_from_its_end_and_says_what_stayed_out() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let mut script = Script::new(&db, &chat);
    for n in 1..=30 {
        script
            .begin(n, &format!("Question {n}"))
            .say(&format!("a{n}"), &"x".repeat(1000))
            .end("completed");
    }
    let some = Read {
        chat_id: chat.clone(),
        from: 0,
        budget: 5000,
        words_only: false,
    };
    let telling = read(db.conn(), &some).unwrap();
    assert!(telling.left_out);
    assert_eq!(telling.turns.last().unwrap().ordinal, 30);
    assert!(telling.turns.len() < 8, "{}", telling.turns.len());
    let all = whole(&db, &chat);
    assert!(!all.left_out && all.turns.len() == 30);
    // From a turn on, and the words alone.
    let later = read(
        db.conn(),
        &Read {
            from: 29,
            words_only: true,
            budget: RECORD_BYTES,
            ..some
        },
    )
    .unwrap();
    assert_eq!(later.turns.len(), 2);
    assert_eq!(later.turns[0].items.len(), 2);
}

#[test]
fn a_turn_with_too_many_rows_keeps_its_question_and_its_end() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let mut script = Script::new(&db, &chat);
    script.begin(1, "The question");
    let turn = script.turn.clone();
    let rows: Vec<_> = (0..45_000u32)
        .map(|n| {
            event_row(
                script.seq + n,
                Some(&turn),
                &GhostEvent::MessageDelta {
                    message_id: format!("m{}", n / 10),
                    text: format!("{n} "),
                },
            )
        })
        .collect();
    db.append(&chat, &rows);
    let telling = whole(&db, &chat);
    let turn = &telling.turns[0];
    assert!(turn.cut);
    assert!(
        matches!(&turn.items[0].what, Told::Asked { text, .. } if text == "The question"),
        "{:?}",
        turn.items[0]
    );
    assert!(turn.answer().unwrap().ends_with("44999 "));
}

#[test]
fn merging_a_finished_turn_makes_nothing_in_it_new() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let mut script = Script::new(&db, &chat);
    script.begin(1, "Go").say("a", "One ").say("b", "Two");
    let mut heard = Heard::default();
    assert_eq!(heard.news(whole(&db, &chat).turns).len(), 1);
    script.say("a", "more").say("b", "").end("completed");
    // What the store keeps of it: one row for each text, where its first one stood.
    db.conn()
        .execute("DELETE FROM events WHERE kind='message_delta'", [])
        .unwrap();
    for (seq, id, words) in [(2, "a", "One more"), (3, "b", "Two")] {
        db.append(
            &chat,
            &[event_row(
                seq,
                Some("turn-1"),
                &GhostEvent::MessageDelta {
                    message_id: id.into(),
                    text: words.into(),
                },
            )],
        );
    }
    let news = heard.news(whole(&db, &chat).turns);
    assert_eq!(news.len(), 1);
    assert_eq!(
        news[0].items,
        [ToldItem {
            key: "a".into(),
            what: Told::Said("One more".into())
        }],
        "the text that grew after the last question, and not the one that did not"
    );
}

#[test]
fn ghost_s_own_words_around_a_prompt_are_not_the_person_s() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let mut script = Script::new(&db, &chat);
    script.begin(
        1,
        "A handoff\nMend it\n\nProject memory (Aura reference context, revision 3)\nUse this as project background.\nSecret plan",
    );
    db.conn()
        .execute(
            "UPDATE turns SET continuation_prefix='A handoff\n' WHERE chat_id=?1",
            [&chat],
        )
        .unwrap();
    assert!(text(&whole(&db, &chat)).contains("The person:\nMend it\n\n"));
}

#[test]
fn a_copy_begins_from_a_session_that_holds_all_of_the_chat() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    assert_eq!(origin(db.conn(), &chat).unwrap(), None);
    let session = |id: &str, native: &str, at: i64| AgentSessionRow {
        capabilities: None,
        host: Default::default(),
        id: id.into(),
        chat_id: chat.clone(),
        agent_id: "mock".into(),
        native_session_id: Some(native.into()),
        model: None,
        effort: None,
        autonomy: Default::default(),
        config_json: None,
        controls_json: None,
        cwd: "/work".into(),
        created_at: at,
        updated_at: at,
    };
    rows::insert_agent_session(db.conn(), "dev", &session("a", "native-1", 1)).unwrap();
    let mut script = Script::new(&db, &chat);
    script.begin(1, "One").end("completed");
    let ran_in = |turn: &str, session: &str| {
        db.conn()
            .execute(
                "UPDATE turns SET agent_session_id=?2 WHERE id=?1",
                [turn, session],
            )
            .unwrap();
    };
    ran_in("turn-1", "a");
    script.add(GhostEvent::UsageUpdated(UsageInfo {
        context_used: Some(1234),
        context_size: Some(200_000),
        cost: None,
    }));
    let from = origin(db.conn(), &chat).unwrap().unwrap();
    assert!(from.whole);
    assert_eq!(from.usage.unwrap().context_used, Some(1234));

    // The same session after a restart of its agent is the same conversation...
    rows::insert_agent_session(db.conn(), "dev", &session("b", "native-1", 2)).unwrap();
    script.begin(2, "Two").end("completed");
    ran_in("turn-2", "b");
    assert!(origin(db.conn(), &chat).unwrap().unwrap().whole);
    // ...and another one holds only its own part.
    rows::insert_agent_session(db.conn(), "dev", &session("c", "native-2", 3)).unwrap();
    script.begin(3, "Three").end("completed");
    ran_in("turn-3", "c");
    assert!(!origin(db.conn(), &chat).unwrap().unwrap().whole);
    assert_eq!(last_ended(db.conn(), &chat).unwrap(), Some(3));
    assert_eq!(ordinal_of(db.conn(), &chat, "turn-2").unwrap(), Some(2));
    assert_eq!(ordinal_of(db.conn(), "another", "turn-2").unwrap(), None);
}

/// None of it walks over all messages: a chat's stretch is found by its index.
#[test]
fn reading_a_chat_costs_what_the_chat_holds() {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let other = db.chat("/else");
    let mut script = Script::new(&db, &other);
    script.begin(1, "Long");
    for n in 0..500 {
        script.say(&format!("m{n}"), "words");
    }
    let mut script = Script::new(&db, &chat);
    script.turn.clear();
    db.turn(&chat, "mine", 1, 0);
    script.say("a", "Short");
    let (telling, did) = watched(db.conn(), || whole(&db, &chat));
    assert_eq!(telling.turns.len(), 1);
    for (sql, did) in did {
        assert_eq!(did.scanned, 0, "{sql}");
        assert!(did.steps < 400, "{sql}: {} steps", did.steps);
    }
}
