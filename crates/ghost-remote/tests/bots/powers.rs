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
