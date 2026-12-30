use super::*;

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
    rig.done(&link, "memory", save.clone()).await;
    rig.done(&link, "memory", read).await;
    rig.service.pause_bots(Some(&link.id), true).expect("saved");
    rig.refused(&link, "memory", save).await;
    rig.quits().await;
}
