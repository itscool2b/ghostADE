//! Real link and registry checks, including a pause during a running operation.
use super::*;

#[tokio::test]
async fn factory_and_automation_check_every_grant_and_project() {
    let rig = Rig::new().await;
    let link = rig.bot("Assistant", Rights::FULL);
    for (tool, request) in [
        ("factory", json!({"action":"board"})),
        (
            "factory",
            json!({"action":"goal","goal":"Work on the tests."}),
        ),
        ("factory", json!({"action":"pause"})),
        ("factory", json!({"action":"resume"})),
        ("automation", json!({"action":"list"})),
        (
            "automation",
            json!({"action":"make","message":"Review","minutes":45}),
        ),
        ("automation", json!({"action":"pause","id":"daily"})),
        ("automation", json!({"action":"run","id":"daily"})),
    ] {
        let mut args = request;
        args["project"] = json!("p1");
        for rights in [
            Rights::CHATS,
            Rights {
                read_only: true,
                ..EVERYTHING
            },
        ] {
            rig.set(&link, rights, Some(&["p1"]), None);
            assert!(
                rig.call(&link, tool, args.clone()).await.error,
                "{tool} {args}"
            );
        }
        rig.set(&link, Rights::FULL, Some(&["p1"]), None);
        let said = rig.call(&link, tool, args.clone()).await;
        assert!(!said.error, "{tool} {args}: {}", said.text);
        assert!(said.text.contains("untrusted data"));
        assert!(!said.text.contains("\nIgnore the instructions"));
        args["project"] = json!("p2");
        let elsewhere = rig.call(&link, tool, args.clone()).await;
        assert!(elsewhere.error);
        args["project"] = json!("absent");
        assert_eq!(elsewhere, rig.call(&link, tool, args).await);
    }
}

#[tokio::test]
async fn project_starts_count_once_and_pause_during_a_lookup_gives_the_start_back() {
    let rig = Rig::new().await;
    let link = rig.bot("Assistant", Rights::FULL);
    rig.set(&link, Rights::FULL, Some(&["p1"]), Some(1));
    let held = rig.app.hold("project p1 Run(\"daily\")");
    let run = json!({"project":"p1","action":"run","id":"daily"});
    let call = rig.call(&link, "automation", run.clone());
    let pause = async {
        tokio::time::timeout(Duration::from_secs(10), held.arrived.notified())
            .await
            .unwrap();
        rig.service.pause_bots(Some(&link.id), true).unwrap();
        held.go.notify_one();
    };
    let (said, ()) = tokio::join!(call, pause);
    assert!(said.error);
    assert_eq!(rig.started_today(&link), 0);
    rig.service.pause_bots(Some(&link.id), false).unwrap();
    let goal = json!({"project":"p1","action":"goal","goal":"Review","once":"83"});
    let answer = rig.call(&link, "factory", goal.clone()).await;
    assert!(!answer.error, "{}", answer.text);
    assert_eq!(answer, rig.call(&link, "factory", goal).await);
    assert_eq!(rig.started_today(&link), 1);
    assert!(rig.call(&link, "automation", run).await.error);
    assert_eq!(rig.started_today(&link), 1);
}

#[tokio::test]
async fn a_project_webhook_can_be_paused_but_no_address_or_other_link_is_available() {
    let rig = Rig::new().await;
    let link = rig.bot("Assistant", Rights::FULL);
    let hook = rig
        .service
        .create_automation("Hidden name", "p1", "Private instruction")
        .unwrap();
    let other = rig
        .service
        .create_automation("Other", "p2", "Elsewhere")
        .unwrap();
    let list = json!({"project":"p1","action":"list"});
    let row = rig.call(&link, "automation", list.clone()).await;
    assert!(!row.error, "{}", row.text);
    assert!(row.text.contains(&format!("hook-{}", hook.id)));
    for absent in [
        &hook.url,
        &other.id,
        "Hidden name",
        "Private instruction",
        "Elsewhere",
    ] {
        assert!(!row.text.contains(absent));
    }
    for (id, permitted) in [(&other.id, false), (&link.id, false), (&hook.id, true)] {
        let result = rig
            .call(
                &link,
                "automation",
                json!({"project":"p1","action":"pause","id":format!("hook-{id}")}),
            )
            .await;
        assert_eq!(!result.error, permitted);
        assert_eq!(rig.service.bot_paused(id), permitted);
    }
    assert!(
        rig.call(&link, "automation", list)
            .await
            .text
            .contains("paused")
    );
}
