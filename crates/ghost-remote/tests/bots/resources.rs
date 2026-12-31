use super::*;

#[tokio::test]
async fn look_actions_are_scoped_to_an_open_chat_and_require_full_control() {
    let rig = Rig::new().await;
    let link = rig.bot("Grok", Rights::FULL);
    for action in [
        json!({"chat":"c1","action":"open","value":"/one"}),
        json!({"chat":"c1","action":"click","x":210,"y":170}),
        json!({"chat":"c1","action":"scroll","x":0,"y":400}),
        json!({"chat":"c1","action":"type","value":"new page"}),
        json!({"chat":"c1","action":"press","value":"Enter"}),
        json!({"chat":"c1","of":"device","action":"tap","x":6,"y":22}),
        json!({"chat":"c1","of":"device","action":"type","value":"sample"}),
    ] {
        rig.done(&link, "look", action.clone()).await;
        let mut outside = action.clone();
        outside["chat"] = json!("c2");
        rig.refused(&link, "look", outside).await;
        rig.set(&link, Rights::CHATS, Some(&["p1"]), None);
        rig.refused(&link, "look", action).await;
        rig.set(&link, Rights::FULL, Some(&["p1"]), None);
    }
    rig.quits().await;
}

#[tokio::test]
async fn run_and_move_use_only_the_scoped_chat_and_project() {
    let rig = Rig::new().await;
    let link = rig.bot("Grok", Rights::FULL);
    rig.set(&link, Rights::FULL, Some(&["p1"]), Some(1));
    rig.done(&link, "run", json!({"chat":"c1"})).await;
    rig.refused(&link, "run", json!({"chat":"c1","command":"other"}))
        .await;
    rig.refused(&link, "run", json!({"chat":"c2","action":"start"}))
        .await;
    rig.refused(
        &link,
        "set",
        json!({"chat":"c1","project":"p2","folder":"f2"}),
    )
    .await;
    rig.refused(
        &link,
        "set",
        json!({"chat":"c1","project":"p1","folder":"f2"}),
    )
    .await;
    rig.refused(&link, "set", json!({"chat":"c1","project":"p1"}))
        .await;
    rig.refused(
        &link,
        "set",
        json!({"chat":"c1","project":"p1","folder":"f1","title":"x"}),
    )
    .await;
    rig.done(
        &link,
        "set",
        json!({"chat":"c1","project":"p1","folder":"f1"}),
    )
    .await;
    assert_eq!(rig.started_today(&link), 0);
    let args = json!({"chat":"c1","action":"start","once":1});
    rig.done(&link, "run", args.clone()).await;
    rig.done(&link, "run", args).await;
    assert_eq!(rig.started_today(&link), 1);
    rig.refused(&link, "run", json!({"chat":"c1","action":"start","once":2}))
        .await;
    rig.done(&link, "run", json!({"chat":"c1","action":"stop"}))
        .await;
    rig.done(&link, "run", json!({"chat":"c1","action":"status"}))
        .await;
    assert_eq!(rig.started_today(&link), 1);
    rig.quits().await;
}

#[tokio::test]
async fn notes_obey_the_project_grant_and_pause() {
    let rig = Rig::new().await;
    let link = rig.bot("Grok", Rights::CHATS);
    let read = json!({"project":"p1","note":"setup"});
    let save = json!({"project":"p1","note":"setup","revision":"new","markdown":"Run tests.","description":"Before shipping"});
    rig.refused(&link, "memory", read.clone()).await;
    rig.refused(&link, "memory", save.clone()).await;
    rig.set(&link, Rights::FULL, Some(&["p1"]), None);
    rig.done(&link, "memory", json!({"project":"p1","list":true}))
        .await;
    rig.refused(&link, "memory", json!({"project":"p2","note":"setup"}))
        .await;
    rig.refused(&link, "memory", json!({"project":"p1","markdown":" "}))
        .await;
    rig.refused(
        &link,
        "write_memory",
        json!({"project_id":"p1","markdown":""}),
    )
    .await;
    rig.done(&link, "memory", save.clone()).await;
    rig.done(&link, "memory", read).await;
    rig.service.pause_bots(Some(&link.id), true).expect("saved");
    rig.refused(&link, "memory", save).await;
    rig.quits().await;
}
