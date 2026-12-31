//! The projected catalog and the rights at the computer must agree, including when a bot
//! calls the more powerful variant of a tool visible on a read-only link.
use super::*;

#[tokio::test]
async fn usage_and_checks_only_change_things_on_full_links_in_visible_projects() {
    let rig = Rig::new().await;
    let link = rig.bot("Muse", Rights::CHATS);
    let changes = [
        ("usage", json!({"chat":"c1","switch":"other"})),
        ("checks", json!({"chat":"c1","action":"run"})),
        (
            "checks",
            json!({"chat":"c1","action":"fix","run":"failing"}),
        ),
    ];
    for rights in [
        Rights {
            read_only: true,
            ..Rights::CHATS
        },
        Rights::CHATS,
    ] {
        rig.set(&link, rights, Some(&["p1"]), None);
        for tool in ["usage", "checks"] {
            rig.done(&link, tool, json!({"chat":"c1"})).await;
        }
        rig.app.reset(World::whole());
        for (tool, args) in &changes {
            rig.refused(&link, tool, args.clone()).await;
        }
        assert!(rig.app.did().is_empty());
    }
    rig.set(&link, Rights::FULL, Some(&["p1"]), None);
    for tool in ["usage", "checks"] {
        rig.refused(&link, tool, json!({"chat":"c2"})).await;
    }
    for (tool, args) in &changes {
        let mut hidden = args.clone();
        hidden["chat"] = json!("c2");
        rig.refused(&link, tool, hidden).await;
    }
    rig.refused(
        &link,
        "checks",
        json!({"chat":"c1","action":"run","command":"make"}),
    )
    .await;
    rig.refused(&link, "usage", json!({"chat":"c1","switch":""}))
        .await;
    assert!(rig.app.did().is_empty());
    for (tool, args) in changes {
        rig.done(&link, tool, args).await;
    }
}

#[tokio::test]
async fn only_a_visible_pending_plan_may_be_answered_once_and_never_on_the_bots_own_say_so() {
    let rig = Rig::new().await;
    let link = rig.bot("Muse", Rights::CHATS);
    rig.set(&link, Rights::CHATS, Some(&["p1"]), None);
    let read = json!({"chat":"c1"});
    let accept = json!({"chat":"c1","action":"accept","request":"r1"});
    let changes = json!({"chat":"c1","action":"changes","text":"Add unit tests.","request":"r1"});
    // This chat begins with an ordinary permission request and question.
    assert_eq!(
        rig.done(&link, "plan", read.clone()).await,
        "No current plan in this chat."
    );
    rig.refused(&link, "plan", accept.clone()).await;
    let propose = |id: &str, plan: &str| {
        rig.app.moves("c1", |room| {
            room.history.clear();
            room.adds(GhostEvent::PermissionRequested(PermissionRequest {
                request_id: id.into(),
                tool_call_id: None,
                title: "Private title".into(),
                kind: Some(ghost_protocol::ToolKind::SwitchMode),
                raw_input: Some(json!({"plan":plan,"other":"Private input"})),
                content: vec![],
                locations: vec![],
                truncated: None,
                options: vec![
                    PermissionOption {
                        option_id: "allow".into(),
                        kind: PermissionOptionKind::AllowOnce,
                        label: "Private option".into(),
                    },
                    PermissionOption {
                        option_id: "reject".into(),
                        kind: PermissionOptionKind::RejectOnce,
                        label: "Reject".into(),
                    },
                ],
            }));
        })
    };
    propose("r1", "Test it");
    let plan = rig.done(&link, "plan", read.clone()).await;
    assert_eq!(
        serde_json::from_str::<Value>(&plan).unwrap(),
        json!({"plan":"Test it","request":"r1","truncated":false})
    );
    rig.refused(&link, "plan", accept.clone()).await;
    assert!(rig.app.did().is_empty());
    rig.done(&link, "plan", changes.clone()).await;
    rig.done(
        &link,
        "plan",
        json!({"chat":"c1","action":"decline","request":"r1"}),
    )
    .await;
    rig.set(
        &link,
        Rights {
            approve: true,
            ..Rights::CHATS
        },
        Some(&["p1"]),
        None,
    );
    rig.refused(
        &link,
        "plan",
        json!({"chat":"c1","action":"accept","request":"old"}),
    )
    .await;
    rig.refused(&link, "plan", json!({"chat":"c2"})).await;
    rig.done(&link, "plan", accept.clone()).await;
    rig.done(&link, "plan", changes).await;
    assert!(rig.app.did().contains(&"permission c1 r1 allow".into()));
    propose(&format!("{BOT_REQUEST}0"), "Test it");
    assert_eq!(
        rig.done(&link, "plan", read.clone()).await,
        "No current plan in this chat."
    );
    propose("r1", &"💡".repeat(5_000));
    let cut = rig.done(&link, "plan", read).await;
    assert!(serde_json::from_str::<Value>(&cut).unwrap()["request"].is_null());
    rig.refused(&link, "plan", accept).await;
}

#[tokio::test]
async fn a_saved_prompt_stays_in_its_chosen_project_and_a_loose_task_needs_unrestricted_projects() {
    let rig = Rig::new().await;
    let link = rig.bot("Muse", Rights::CHATS);
    let filled =
        json!({"project":"Shop","prompt":"Review","values":{"thing":"the cart"},"once":"cart"});
    let loose = json!({"no_folder":true,"goal":"Explain access"});
    rig.set(&link, Rights::CHATS, Some(&["p1"]), None);
    for args in [
        loose.clone(),
        json!({"no_folder":true,"project":"Shop","goal":"Mix"}),
        json!({"project":"p2","prompt":"Review","values":{"thing":"hidden"}}),
        json!({"project":"p1","goal":"Another","prompt":"Review"}),
    ] {
        rig.refused(&link, "task", args).await;
    }
    assert!(rig.app.did().is_empty());
    rig.done(&link, "task", filled.clone()).await;
    rig.done(&link, "task", filled).await;
    assert_eq!(rig.app.sent().len(), 1);
    assert!(rig.app.sent()[0].1.contains("Review the cart"));
    assert!(rig.app.did().contains(&"prompt p1".into()));
    rig.set(&link, Rights::CHATS, None, None);
    rig.done(&link, "task", loose).await;
    assert!(rig.app.did().contains(&"create loose".into()));
}

#[tokio::test]
async fn files_are_inline_scoped_counted_and_never_silently_dropped() {
    let rig = Rig::new().await;
    let link = rig.bot("Muse", Rights::CHATS);
    let file = json!({"name":"note.txt","type":"text/plain","base64":"SGVsbG8="});
    let mut send = json!({"chat":"c1","text":"Review","wait":0,"files":[file.clone()]});
    rig.set(
        &link,
        Rights {
            read_only: true,
            ..Rights::CHATS
        },
        None,
        None,
    );
    rig.refused(&link, "send", send.clone()).await;
    rig.set(&link, Rights::CHATS, Some(&["p1"]), Some(1));
    send["chat"] = json!("c2");
    rig.refused(&link, "send", send.clone()).await;
    send["chat"] = json!("c1");
    for (key, value) in [
        ("name", "../bad"),
        ("base64", "https://example.invalid"),
        ("type", "image/png"),
        ("url", "file:///secret"),
    ] {
        let mut bad = send.clone();
        bad["files"][0][key] = json!(value);
        rig.refused(&link, "send", bad).await;
    }
    let mut steer = send.clone();
    steer["now"] = json!(true);
    rig.refused(&link, "send", steer).await;
    assert!(rig.app.did().is_empty());
    send["once"] = json!("upload");
    rig.done(&link, "send", send.clone()).await;
    rig.done(&link, "send", send.clone()).await;
    send["once"] = json!("again");
    rig.refused(&link, "send", send).await;
    assert_eq!(rig.app.sent().len(), 1);
    assert_eq!(
        rig.app.did().iter().filter(|s| *s == "upload c1").count(),
        1
    );
    assert!(rig.app.reached().contains(&"attached c1".into()));
}

#[tokio::test]
async fn a_number_stays_spent_when_the_caller_grants_or_destination_change() {
    let rig = Rig::new().await;
    let link = rig.bot("Muse", Rights::FULL);
    rig.set(&link, Rights::FULL, None, None);
    let ask = json!({"chat":"c1","question":"confidential","once":"ask"});
    let first = rig.done(&link, "ask", ask.clone()).await;
    assert!(first.contains("confidential"), "{first}");
    assert_eq!(first, rig.done(&link, "ask", ask.clone()).await);
    let marked = rig
        .ask(json!({
            "link":format!("{}.{}",link.id,link.token),"op":"call",
            "chat":"c3","tool":"ask","args":ask.clone(),
        }))
        .await;
    assert_eq!(marked["error"], true, "{marked}");
    assert!(!marked["text"].as_str().unwrap().contains("confidential"));
    rig.set(&link, Rights::CHATS, None, None);
    assert!(
        !rig.refused(&link, "ask", ask.clone())
            .await
            .contains("confidential")
    );
    rig.set(&link, Rights::FULL, Some(&["p2"]), None);
    assert!(
        !rig.refused(&link, "ask", ask.clone())
            .await
            .contains("confidential")
    );
    rig.set(&link, Rights::FULL, None, None);
    let rig = rig.again().await;
    assert_eq!(first, rig.done(&link, "ask", ask.clone()).await);
    rig.app.moves("c1", |room| {
        room.entry.project_id = "p2".to_owned();
        room.entry.folder_id = Some("f2".to_owned());
    });
    assert!(
        !rig.refused(&link, "ask", ask)
            .await
            .contains("confidential")
    );
    assert_eq!(rig.started_today(&link), 1);
    // A new chat is not in the original arguments. Its home also binds its answer.
    let send = json!({"folder":"f1","text":"test","wait":0,"once":"new"});
    rig.done(&link, "send", send.clone()).await;
    let id = rig.app.sent().last().unwrap().0.clone();
    rig.app.moves(&id, |room| {
        room.entry.project_id = "p2".to_owned();
        room.entry.folder_id = Some("f2".to_owned());
    });
    assert!(!rig.refused(&link, "send", send).await.contains(&id));
    assert_eq!(rig.app.sent().len(), 1);
}

#[tokio::test]
async fn checks_reads_take_no_number_and_retrying_an_action_still_needs_full_control() {
    let rig = Rig::new().await;
    let link = rig.bot("Muse", Rights::FULL);
    let run = json!({"chat":"c1","action":"run","once":"check"});
    rig.refused(
        &link,
        "checks",
        json!({"chat":"c1","action":"list","once":"read"}),
    )
    .await;
    rig.done(&link, "checks", run.clone()).await;
    rig.done(&link, "checks", run.clone()).await;
    rig.set(&link, Rights::CHATS, None, None);
    assert!(
        rig.refused(&link, "checks", run)
            .await
            .contains("full control")
    );
    assert_eq!(
        rig.app
            .did()
            .iter()
            .filter(|step| *step == "control c1")
            .count(),
        1
    );
}

#[tokio::test]
async fn a_waiting_retry_cannot_take_an_answer_out_of_a_project_it_lost() {
    let rig = Rig::new().await;
    let link = rig.bot("Muse", Rights::CHATS);
    let held = rig.app.hold("control c1");
    let ask = || {
        rig.call(
            &link,
            "ask",
            json!({"chat":"c1","question":"confidential","once":"wait"}),
        )
    };
    let lose = async {
        held.arrived.notified().await;
        tokio::time::sleep(Duration::from_millis(60)).await;
        rig.set(&link, Rights::CHATS, Some(&["p2"]), None);
        held.go.notify_one();
    };
    let (first, second, ()) = tokio::join!(ask(), ask(), lose);
    for response in [first, second] {
        assert!(
            response.error && !response.text.contains("confidential"),
            "{response:?}"
        );
    }
    assert_eq!(
        rig.app
            .did()
            .iter()
            .filter(|step| *step == "control c1")
            .count(),
        1
    );
}

#[tokio::test]
async fn renewing_a_link_does_not_reissue_an_old_answer_or_start_it_again() {
    let rig = Rig::new().await;
    let mut link = rig.bot("Muse", Rights::CHATS);
    let ask = json!({"chat":"c1","question":"confidential","once":"ask"});
    rig.done(&link, "ask", ask.clone()).await;
    let renewed = rig
        .service
        .renew_bot(&link.id)
        .expect("renewed")
        .expect("link");
    link.token = renewed.url.rsplit_once('.').unwrap().1.to_owned();
    assert!(
        !rig.refused(&link, "ask", ask)
            .await
            .contains("confidential")
    );
    assert_eq!(
        rig.app
            .did()
            .iter()
            .filter(|step| *step == "control c1")
            .count(),
        1
    );
}
