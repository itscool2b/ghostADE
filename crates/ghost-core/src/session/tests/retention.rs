use super::*;
use crate::onboarding::GeneralPreferences;
use ghost_protocol::workspace::WorkspaceFilter;

#[tokio::test]
async fn retention_skips_subscribers_and_invalidates_closed_chat_history() {
    let rig = rig(vec![], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = rig
        .store
        .create_chat(NewChat {
            agent_host: Default::default(),
            agent_id: "mock".into(),
            folder: rig.folder.clone(),
            device_id: "device".into(),
            now: 1,
        })
        .await
        .unwrap()
        .id;
    let manager = &rig.manager;
    let subscription = manager
        .attach(&chat, Arc::new(Sink::default()))
        .await
        .unwrap();
    let preferences = || Some(GeneralPreferences::default());
    assert_eq!(
        manager
            .maintain_chats(preferences, Box::new(()))
            .await
            .unwrap(),
        0
    );
    manager.detach(&subscription.subscription_id);
    assert_eq!(
        manager
            .maintain_chats(preferences, Box::new(()))
            .await
            .unwrap(),
        1
    );
    assert!(manager.chats().await.unwrap().is_empty());
    let archived = manager
        .workspace_snapshot(WorkspaceFilter {
            include_archived: true,
            project_id: None,
        })
        .await
        .unwrap()
        .chats
        .pop()
        .unwrap();
    assert!(archived.archived && archived.auto_archived_at.is_some());
    assert!(
        manager
            .delete_archived_chat(chat.clone(), 1, Box::new(()))
            .await
            .is_err()
    );
    let at = archived.chat.updated_at;
    let subscription = manager
        .attach(&chat, Arc::new(Sink::default()))
        .await
        .unwrap();
    assert!(
        manager
            .delete_archived_chat(chat.clone(), at, Box::new(()))
            .await
            .is_err()
    );
    manager.detach(&subscription.subscription_id);
    manager
        .delete_archived_chat(chat.clone(), at, Box::new(()))
        .await
        .unwrap();
    assert!(
        manager
            .attach(&chat, Arc::new(Sink::default()))
            .await
            .is_err()
    );
    assert!(
        manager
            .workspace_snapshot(WorkspaceFilter {
                include_archived: true,
                project_id: None
            })
            .await
            .unwrap()
            .chats
            .is_empty()
    );
    assert!(rig.folder.is_dir());
    manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn retention_skips_changes_after_discovery_and_avoids_loading_idle_actors() {
    let rig = rig(vec![], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = rig
        .store
        .create_chat(NewChat {
            agent_host: Default::default(),
            agent_id: "mock".into(),
            folder: rig.folder.clone(),
            device_id: "device".into(),
            now: 1,
        })
        .await
        .unwrap()
        .id;
    let first = std::sync::atomic::AtomicBool::new(true);
    let disabled = move || {
        first
            .swap(false, Ordering::SeqCst)
            .then(GeneralPreferences::default)
    };
    let manager = &rig.manager;
    assert_eq!(
        manager
            .maintain_chats(disabled, Box::new(()))
            .await
            .unwrap(),
        0
    );
    assert_eq!(manager.chats().await.unwrap().len(), 1);
    assert_eq!(
        manager
            .maintain_chats(|| Some(GeneralPreferences::default()), Box::new(()))
            .await
            .unwrap(),
        1
    );
    assert!(manager.existing_actor(&chat).is_none());
    manager.shutdown_all(Duration::from_secs(5)).await;
}
