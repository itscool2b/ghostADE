//! What a program may do is what its link may do, whatever method it comes with: one table over
//! all there are, and then each way a link can stand. The fence around the app is the real one.

use super::*;
use crate::bot::{NO_APPROVAL, NOT_ALLOWED, READ_ONLY};

const READS: Rights = Rights {
    read_only: true,
    ..Rights::CHATS
};

/// What each thing a program can say takes of its link; none: it says and changes nothing of the
/// app. A method without a line fails the test below: whoever adds one decides it here.
const WHAT_IT_TAKES: &[(&str, Option<Needs>)] = &[
    ("initialize", None),
    // There is nothing to sign in to.
    ("authenticate", None),
    ("session/new", Some(Needs::Chats)),
    ("session/list", Some(Needs::Reading)),
    ("session/load", Some(Needs::Reading)),
    ("session/resume", Some(Needs::Reading)),
    ("session/prompt", Some(Needs::Chats)),
    ("session/set_config_option", Some(Needs::Full)),
    ("session/set_title", Some(Needs::Full)),
    // Letting go of a chat takes nothing. What that stops is asked as any stop is.
    ("session/close", None),
    ("session/cancel", Some(Needs::Chats)),
    ("$/cancel_request", Some(Needs::Chats)),
];

fn params(method: &str) -> Value {
    let chat = "c1";
    match method {
        "initialize" => json!({ "protocolVersion": 1 }),
        "authenticate" => json!({ "methodId": "x" }),
        "session/new" => json!({ "cwd": folder("/web"), "mcpServers": [] }),
        "session/list" => json!({}),
        "session/prompt" => {
            json!({ "sessionId": chat, "prompt": [{ "type": "text", "text": "Go" }] })
        }
        "session/set_config_option" => {
            json!({ "sessionId": chat, "configId": "model", "value": "large" })
        }
        "session/set_title" => json!({ "sessionId": chat, "title": "New" }),
        _ => json!({ "sessionId": chat, "cwd": folder("/web"), "mcpServers": [] }),
    }
}

/// What reached the app beside a look at a chat.
fn done(app: &App) -> Vec<String> {
    let mut calls = app.calls();
    calls.retain(|call| !call.starts_with("attach "));
    calls
}

fn sees(rights: Rights, projects: &[&str]) -> Stands {
    Stands {
        projects: Some(projects.iter().map(|id| (*id).to_owned()).collect()),
        ..sees_all(rights)
    }
}

#[tokio::test(start_paused = true)]
async fn every_method_asks_the_link() {
    let every: Vec<&str> = REQUESTS.iter().chain(&TOLD).copied().collect();
    for method in &every {
        let lines = WHAT_IT_TAKES.iter().filter(|(name, _)| name == method);
        assert_eq!(
            lines.count(),
            1,
            "say in WHAT_IT_TAKES what {method} takes of a link"
        );
    }
    assert_eq!(WHAT_IT_TAKES.len(), every.len());

    let links = [
        ("reads", Ok(sees_all(READS))),
        ("chats", Ok(sees_all(Rights::CHATS))),
        ("full", Ok(sees_all(PLAIN))),
        ("sees another project", Ok(sees(PLAIN, &["api"]))),
        ("paused", Err(paused())),
    ];
    for (method, takes) in WHAT_IT_TAKES {
        for (name, stands) in &links {
            let case = format!("{method}, {name}");
            let app = App::with(
                &[("web", &folder("/web")), ("api", &folder("/api"))],
                &[("c1", &folder("/web"))],
            );
            app.kept().options = Some(options("ask"));
            let mut program = Program::ready(&app, PLAIN).await;
            // What stops something needs something to stop: a turn the program asked for while it
            // still could.
            let stops = TOLD.contains(method);
            let mut prompt = 0;
            if stops {
                prompt = program.prompt("c1", "Work").await;
                program.settle().await;
                app.begins("c1", "t1", "p1", "Work");
                program.settle().await;
            }
            app.calls();
            // Nobody hears of the change, so that nothing but the step itself can stop it.
            program.link.quietly(stands.clone());
            let may = takes.is_none_or(|needs| {
                (stands.as_ref()).is_ok_and(|now| {
                    needs.met_by(now.rights) && (now.sees("web") || *method == "session/list")
                })
            });
            if stops {
                let mut params = params(method);
                params["requestId"] = json!(prompt);
                program.tell(method, params).await;
                program.settle().await;
                let expected: &[&str] = if may { &["interrupt c1"] } else { &[] };
                assert_eq!(done(&app), expected, "{case}");
                continue;
            }
            let id = program.request(method, params(method)).await;
            program.settle().await;
            let calls = done(&app);
            let changes = matches!(
                *method,
                "session/new"
                    | "session/prompt"
                    | "session/set_config_option"
                    | "session/set_title"
            );
            assert_eq!(!calls.is_empty(), may && changes, "{case}: {calls:?}");
            if *method == "session/prompt" && may {
                assert!(program.answers.is_empty(), "{case}");
                continue;
            }
            let answer = program.answer(id).await;
            let code = answer.as_ref().err().map(|error| error["code"].clone());
            let expected = match (*method, may) {
                ("authenticate", _) => Some(json!(-32602)),
                (_, true) => None,
                // What it does not see is not there.
                (_, false) if stands.is_ok() && *name == "sees another project" => match *method {
                    "session/new" => Some(json!(403)),
                    _ => Some(json!(-32002)),
                },
                _ => Some(json!(403)),
            };
            assert_eq!(code, expected, "{case}: {answer:?}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_link_that_only_reads_follows_a_chat_and_nothing_else() {
    let app = web();
    app.kept().options = Some(options("ask"));
    app.begins("c1", "t0", "p0", "Hello");
    app.happens("c1", GhostEvent::PermissionRequested(wants("r1")));
    let mut program = Program::ready(&app, READS).await;
    let opened = program.ask("session/load", params("session/load")).await;
    let opened = opened.expect("it may read");
    assert!(opened["configOptions"].is_null(), "{opened}");
    assert_eq!(
        program.told(2).await,
        [
            pair("user_message_chunk", "Hello"),
            agent_says("\n\nWaiting for an answer in Ghost: Run npm test\n\n"),
        ]
    );
    for method in ["session/new", "session/prompt", "session/set_title"] {
        let refused = program.ask(method, params(method)).await;
        assert_eq!(
            refused.expect_err("refused")["message"],
            READ_ONLY,
            "{method}"
        );
    }
    // A folder of no project does not become one for it, and it is told the same.
    let elsewhere = json!({ "cwd": folder("/other"), "mcpServers": [] });
    let refused = program.ask("session/new", elsewhere).await;
    assert_eq!(refused.expect_err("refused")["message"], READ_ONLY);
    program.settle().await;
    assert_eq!(done(&app), Vec::<String>::new());
    assert!(program.questions.is_empty());
    assert_eq!(program.link.started(), 0);
    // What it tried is on its page.
    let tried: Vec<bool> = (program.link.notes().iter())
        .map(|note| note.ends_with(" (refused)"))
        .collect();
    assert_eq!(tried, [true; 4]);
}

#[tokio::test(start_paused = true)]
async fn a_link_with_the_chat_tools_works_in_chats_and_changes_none() {
    let app = web();
    app.kept().options = Some(options("full_auto"));
    let mut program = Program::ready(&app, Rights::CHATS).await;
    let made = program.ask("session/new", params("session/new")).await;
    let made = made.expect("a chat");
    assert!(made["configOptions"].is_null(), "{made}");
    let chat = made["sessionId"].as_str().expect("an id").to_owned();
    // Its project lets chats do everything: this one is held to asking all the same.
    assert_eq!(
        done(&app),
        ["create f-web -".to_owned(), format!("access {chat} ask")]
    );
    program.prompt(&chat, "Work").await;
    program.settle().await;
    assert_eq!(done(&app), [format!("send {chat}: Work")]);
    assert_eq!(
        program.link.started(),
        1,
        "the chat and its message are one"
    );
    for (method, chat) in [
        ("session/set_title", chat.as_str()),
        ("session/set_config_option", chat.as_str()),
        ("session/set_config_option", "c1"),
    ] {
        let mut params = params(method);
        params["sessionId"] = json!(chat);
        let refused = program.ask(method, params).await;
        assert_eq!(
            refused.expect_err("refused")["message"],
            NOT_ALLOWED,
            "{method} {chat}"
        );
    }
    assert_eq!(done(&app), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn full_control_without_approving_loosens_nothing_and_answers_nothing() {
    let app = web();
    app.kept().options = Some(options("auto_edit"));
    let mut program = Program::ready(&app, PLAIN).await;
    let opened = program
        .ask("session/resume", params("session/resume"))
        .await
        .expect("open");
    // What the person set is shown, and can be lowered. Setting it again would be allowing it.
    let access = &opened["configOptions"][0];
    assert_eq!(
        (&access["id"], &access["currentValue"]),
        (&json!("access"), &json!("auto_edit"))
    );
    let set = |value: &str| json!({ "sessionId": "c1", "configId": "access", "value": value });
    for value in ["auto_edit", "full_auto"] {
        let refused = program.ask("session/set_config_option", set(value)).await;
        let refused = refused.expect_err("refused");
        assert_eq!(
            (&refused["code"], &refused["message"]),
            (&json!(403), &json!(NO_APPROVAL)),
            "{value}"
        );
    }
    assert_eq!(done(&app), Vec::<String>::new());
    program
        .ask("session/set_config_option", set("ask"))
        .await
        .expect("lowered");
    assert_eq!(done(&app), ["access c1 ask"]);
    // It is not asked what the agent asks, and what it answers all the same is nothing.
    app.happens("c1", GhostEvent::PermissionRequested(wants("r1")));
    program.settle().await;
    assert!(program.questions.is_empty());
    for id in ["r1".to_owned(), format!("{}-1", "ghost")] {
        let yes = json!({ "outcome": { "outcome": "selected", "optionId": "yes" } });
        let answer = json!({ "jsonrpc": "2.0", "id": id, "result": yes });
        program.say(&answer.to_string()).await;
    }
    program.settle().await;
    assert_eq!(done(&app), Vec::<String>::new());
}

/// The right goes while the program asks its person, and the answer is here before anybody heard.
#[tokio::test(start_paused = true)]
async fn an_answer_that_comes_after_the_right_went_is_refused() {
    let app = web();
    let mut program = Program::ready(&app, APPROVES).await;
    program.prompt("c1", "Test").await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "Test");
    app.happens("c1", GhostEvent::PermissionRequested(wants("r1")));
    let question = program.question().await;
    app.calls();
    program.link.notes();
    program.link.quietly(Ok(sees_all(PLAIN)));
    let yes = json!({ "outcome": { "outcome": "selected", "optionId": "yes" } });
    program.reply(&question, yes.clone()).await;
    assert_eq!(
        program.told(1).await,
        [agent_says(
            "\n\nWaiting for an answer in Ghost: Run npm test\n\n"
        )]
    );
    assert_eq!(app.calls(), Vec::<String>::new());
    let tried = json!({ "chat": "c1", "request": "r1", "option": "yes" });
    assert_eq!(
        program.link.notes(),
        [format!("answer {tried} c1 (refused)")]
    );
    // The right comes back before anybody answered: the program is asked again, and may.
    program.link.may(APPROVES);
    let again = program.question().await;
    assert_ne!(again["id"], question["id"]);
    // A second answer to the first question is none to this one.
    program.reply(&question, yes.clone()).await;
    program.settle().await;
    assert_eq!(app.calls(), Vec::<String>::new());
    program.reply(&again, yes).await;
    program.settle().await;
    assert_eq!(app.calls(), ["permission c1 r1 yes"]);
}

#[tokio::test(start_paused = true)]
async fn what_a_bot_asked_its_person_is_nobody_elses_to_allow() {
    let app = web();
    let mut program = Program::ready(&app, APPROVES).await;
    program
        .ask("session/resume", params("session/resume"))
        .await
        .expect("open");
    let id = format!("{}7", ghost_protocol::BOT_REQUEST);
    app.happens("c1", GhostEvent::PermissionRequested(wants(&id)));
    assert_eq!(program.told(1).await.len(), 1);
    assert!(program.questions.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_link_sees_the_chats_of_its_projects_only() {
    let app = App::with(
        &[("web", &folder("/web")), ("api", &folder("/api"))],
        &[("c1", &folder("/web"))],
    );
    app.add_to("api", "c2", &folder("/api"));
    app.stands("c1", |info| info.status = SessionStatus::Ready);
    let mut program = Program::ready(&app, APPROVES).await;
    program.link.stand(Ok(sees(APPROVES, &["web"])));
    let listed = program.ask("session/list", json!({})).await;
    let listed = listed.expect("a list")["sessions"].clone();
    assert_eq!(listed.as_array().map(Vec::len), Some(1), "{listed}");
    app.calls();
    for method in [
        "session/load",
        "session/resume",
        "session/prompt",
        "session/set_config_option",
        "session/set_title",
    ] {
        let mut params = params(method);
        params["sessionId"] = json!("c2");
        let unknown = program.ask(method, params).await.expect_err("not there");
        assert_eq!(unknown["code"], -32002, "{method}: {unknown}");
        assert_eq!(unknown["data"], json!({ "sessionId": "c2" }));
    }
    // Its own folder is another project's, which it may not work in, nor make a second one of.
    let refused = program
        .ask(
            "session/new",
            json!({ "cwd": folder("/api"), "mcpServers": [] }),
        )
        .await;
    assert_eq!(refused.expect_err("refused")["code"], 403);
    assert_eq!(app.calls(), Vec::<String>::new());

    // A chat it sees is followed as any, while it rests too.
    program
        .ask("session/resume", params("session/resume"))
        .await
        .expect("open");
    tokio::time::sleep(Duration::from_secs(400)).await;
    program.settle().await;
    assert_eq!(app.followed(), Vec::<String>::new());
    app.begins("c1", "t1", "theirs", "Later");
    let running = ChatStatusUpdate {
        chat_id: "c1".into(),
        snoozed: None,
        goes_on_at: None,
        status: SessionStatus::Running,
        needs_attention: false,
        title: None,
        updated_at: 0,
    };
    let watchers: Vec<Statuses> = app.kept().statuses.values().cloned().collect();
    assert!(!watchers.is_empty() && watchers.iter().all(|statuses| statuses(&running)));
    program.settle().await;
    app.happens("c1", says("On it."));
    assert_eq!(
        program.told(2).await,
        [pair("user_message_chunk", "Later"), agent_says("On it.")]
    );
    // The person puts it into the other project: from the next turn on it is not there either.
    app.kept().chats[0]["project_id"] = json!("api");
    app.begins("c1", "t2", "theirs", "Something private");
    app.happens("c1", says("Private too."));
    program.settle().await;
    assert!(program.updates.is_empty(), "{:?}", program.updates);
    assert_eq!(app.followed(), Vec::<String>::new());
}

/// An agent that works in a chat starts `ghost acp` itself: no way around its own chat.
#[tokio::test(start_paused = true)]
async fn a_chats_own_agent_gets_no_further_than_its_chat() {
    let app = web();
    for (id, access) in [
        ("same", "auto_edit"),
        ("more", "full_auto"),
        ("less", "ask"),
    ] {
        app.add(id, &folder("/web"));
        app.kept().access.insert(id.into(), access.into());
    }
    app.kept().access.insert("c1".into(), "auto_edit".into());
    app.kept().options = Some(options("ask"));
    let from = |held: bool| Stands {
        within: Some(Within {
            chat: "c1".into(),
            held,
        }),
        ..sees_all(Rights {
            full_access: true,
            ..APPROVES
        })
    };
    for held in [true, false] {
        let mut program = Program::ready(&app, PLAIN).await;
        program.link.stand(Ok(from(held)));
        program
            .ask("session/resume", params("session/resume"))
            .await
            .expect("it may read what it said");
        // What its own chat asks is not put to it.
        app.happens("c1", GhostEvent::PermissionRequested(wants("r1")));
        assert_eq!(program.told(1).await.len(), 1);
        assert!(program.questions.is_empty());
        // Nor does it change what its chat may do, in either direction.
        for value in ["full_auto", "ask"] {
            let set = json!({ "sessionId": "c1", "configId": "access", "value": value });
            let refused = program.ask("session/set_config_option", set).await;
            assert_eq!(refused.expect_err("its own")["code"], 403);
        }
        app.happens(
            "c1",
            GhostEvent::PermissionResolved {
                request_id: "r1".into(),
                decision: PermissionDecision::Cancelled,
                by: ResolvedBy::User,
            },
        );
        app.calls();
        for (chat, may) in [
            ("c1", false),
            ("same", true),
            ("more", false),
            ("less", true),
        ] {
            let prompt = program.prompt(chat, "Do it").await;
            program.settle().await;
            let sent = done(&app) == [format!("send {chat}: Do it")];
            assert_eq!(sent, may || !held, "{chat}, held: {held}");
            if !sent {
                let refused = program.answer(prompt).await.expect_err("refused");
                assert_eq!(refused["code"], 403, "{refused}");
            }
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_chat_and_its_first_message_are_one_start() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let (used, unused) = (program.new_session().await, program.new_session().await);
    assert_eq!(program.link.started(), 2);
    program.prompt(&used, "Work").await;
    program.settle().await;
    assert_eq!(program.link.started(), 2);
    program.prompt(&used, "More").await;
    program.settle().await;
    assert_eq!(program.link.started(), 3);
    // Nobody said anything in the other: it was none, and its chat is put away. That is Ghost's
    // own tidying, and happens when the link is paused meanwhile too.
    app.calls();
    program.link.stand(Err(paused()));
    program.settle().await;
    assert_eq!(app.calls(), [format!("archive {unused}")]);
    assert_eq!(program.link.started(), 2);
    // A chat the person wrote in meanwhile is theirs, whatever the program did.
    program.link.may(PLAIN);
    let theirs = program.new_session().await;
    app.begins(&theirs, "t9", "theirs", "Mine");
    app.calls();
    program.ends().await;
    assert_eq!(app.calls(), Vec::<String>::new());
}
