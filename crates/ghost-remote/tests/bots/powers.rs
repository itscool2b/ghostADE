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
