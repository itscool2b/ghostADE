use super::*;
use ghost_protocol::workspace::{ProjectChatCreate, ProjectCreate, ProjectInput, WorkspaceFilter};

struct ObserveFolders {
    inner: ScriptedDriver,
    seen: Arc<Mutex<Vec<PathBuf>>>,
}
impl AgentDriver for ObserveFolders {
    fn run(self: Box<Self>, ctx: DriverContext) -> BoxFuture<'static, DriverExit> {
        *lock(&self.seen) = ctx.setup.add_dirs.clone();
        Box::new(self.inner).run(ctx)
    }
}

#[tokio::test]
async fn additional_folders_reach_supported_driver_and_live_scope_stays_fixed_until_restart() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (inner, _) = ScriptedDriver::new(vec![
        ready_step("folders"),
        Step::Expect(CommandMatch::Shutdown),
    ]);
    let mut spec = ghost_agents::get("mock").unwrap().clone();
    spec.kind = ghost_protocol::DriverKind::Claude;
    let rig = rig_with_spec(
        Arc::new(OneDriver(Mutex::new(Some(Box::new(ObserveFolders {
            inner,
            seen: seen.clone(),
        }))))),
        WriterConfig::STANDARD,
        Knobs::STANDARD,
        spec,
    );
    let project = rig
        .manager
        .project_create(ProjectCreate {
            project: ProjectInput {
                name: "Folders".into(),
                color: None,
                default_agent: None,
                default_model: None,
            },
            folder: rig.folder.to_string_lossy().into_owned(),
        })
        .await
        .unwrap();
    let extra = rig._dir.path().join("extra with spaces");
    std::fs::create_dir(&extra).unwrap();
    rig.manager
        .project_add_folder(&project.id, &extra.to_string_lossy())
        .await
        .unwrap();
    let chat = rig
        .manager
        .chat_project_create(ProjectChatCreate {
            agent_id: "mock".into(),
            folder_id: project.folders[0].id.clone(),
            allow_busy_folder: false,
        })
        .await
        .unwrap();
    status(&rig, &chat.chat.id, SessionStatus::Ready).await;
    assert_eq!(*lock(&seen), vec![std::fs::canonicalize(&extra).unwrap()]);
    let before = rig
        .manager
        .chat_folder_context(&chat.chat.id)
        .await
        .unwrap();
    assert!(before.active && before.supports_additional);
    assert_eq!(before.additional.len(), 1);
    assert!(
        !rig.manager
            .shared()
            .live
            .reserve_folder(&super::super::live::normalize_path(extra.clone()))
    );
    assert!(
        !rig.manager
            .shared()
            .live
            .reserve_folder(&super::super::live::normalize_path(extra.join("child")))
    );
    let later = rig._dir.path().join("later");
    std::fs::create_dir(&later).unwrap();
    rig.manager
        .project_add_folder(&project.id, &later.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(
        rig.manager
            .chat_folder_context(&chat.chat.id)
            .await
            .unwrap(),
        before
    );
    rig.manager.stop(&chat.chat.id).await.unwrap();
    eventually("folder driver retired", || {
        !rig.manager.shared().live.contains(&chat.chat.id)
    })
    .await;
    let after = rig
        .manager
        .chat_folder_context(&chat.chat.id)
        .await
        .unwrap();
    assert!(!after.active);
    assert_eq!(after.additional.len(), 2);
    // Paths are exposed only by this transient read, never a new transcript event field.
    let attached = rig
        .manager
        .attach(&chat.chat.id, Arc::new(Sink::default()))
        .await
        .unwrap();
    assert!(
        !serde_json::to_string(&attached.snapshot.session)
            .unwrap()
            .contains("extra with spaces")
    );
    rig.manager.shutdown_all(Duration::from_secs(2)).await;
}

#[tokio::test]
async fn unsupported_driver_reports_extra_folders_without_forwarding_them() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (inner, _) = ScriptedDriver::new(vec![
        ready_step("primary-only"),
        Step::Expect(CommandMatch::Shutdown),
    ]);
    let rig = rig_with(
        Arc::new(OneDriver(Mutex::new(Some(Box::new(ObserveFolders {
            inner,
            seen: seen.clone(),
        }))))),
        WriterConfig::STANDARD,
        Knobs::STANDARD,
    );
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    status(&rig, &chat.id, SessionStatus::Ready).await;
    rig.manager.stop(&chat.id).await.unwrap();
    eventually("stopped", || !rig.manager.shared().live.contains(&chat.id)).await;
    let workspace = rig
        .manager
        .workspace_snapshot(WorkspaceFilter::default())
        .await
        .unwrap();
    let extra = rig._dir.path().join("extra");
    std::fs::create_dir(&extra).unwrap();
    rig.manager
        .project_add_folder(&workspace.projects[0].id, &extra.to_string_lossy())
        .await
        .unwrap();
    let context = rig.manager.chat_folder_context(&chat.id).await.unwrap();
    assert!(!context.supports_additional);
    assert!(context.additional.is_empty());
    assert!(
        context
            .notices
            .iter()
            .any(|notice| notice.contains("only the primary"))
    );
    assert!(lock(&seen).is_empty());
    rig.manager.shutdown_all(Duration::from_secs(2)).await;
}

#[tokio::test]
async fn isolated_folder_context_excludes_the_original_checkout_and_keeps_other_projects() {
    use ghost_protocol::git::{IsolationInput, WorktreeDestination};
    let (driver, _) = ScriptedDriver::new(vec![
        ready_step("isolation-folders"),
        Step::Expect(CommandMatch::Shutdown),
    ]);
    let mut rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    super::worktree_guards::enable_worktree_fixture(&mut rig).await;
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    status(&rig, &chat.id, SessionStatus::Ready).await;
    rig.manager.stop(&chat.id).await.unwrap();
    eventually("isolated source stopped", || {
        !rig.manager.shared().live.contains(&chat.id)
    })
    .await;
    let workspace = rig
        .manager
        .workspace_snapshot(WorkspaceFilter::default())
        .await
        .unwrap();
    let other = rig._dir.path().join("other-project");
    std::fs::create_dir(&other).unwrap();
    rig.manager
        .project_add_folder(&workspace.projects[0].id, &other.to_string_lossy())
        .await
        .unwrap();
    let preview = rig
        .manager
        .isolation_preview(
            &chat.id,
            IsolationInput {
                slug: "folder-scope".into(),
                bring_changes: false,
            },
        )
        .await
        .unwrap();
    let created = rig
        .manager
        .isolation_apply(&chat.id, &preview.token)
        .await
        .unwrap();
    let move_review = rig
        .manager
        .worktree_relocation_preview(
            &chat.id,
            &created.worktree.id,
            WorktreeDestination::Isolated,
        )
        .await
        .unwrap();
    rig.manager
        .worktree_relocation_apply(&chat.id, &move_review.token)
        .await
        .unwrap();
    let load = rig.store.load_chat(&chat.id).await.unwrap();
    let scope = super::super::workspace_folders::resolve(
        super::super::workspace_folders::LaunchFolders {
            chat: load.chat,
            store: rig.store.clone(),
            worktrees: rig.manager.deps().worktrees.clone(),
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(
        scope.additional,
        vec![std::fs::canonicalize(&other).unwrap().to_string_lossy()]
    );
    assert!(
        scope
            .notices
            .iter()
            .any(|notice| notice.contains("original checkout"))
    );
    assert!(!scope.active);
    rig.manager.shutdown_all(Duration::from_secs(2)).await;
}

#[tokio::test]
async fn repo_scope_is_per_chat_rejects_overlaps_and_limits_git_to_selected_folders() {
    use super::worktree_guards::enable_worktree_fixture;
    let mut rig = rig(
        vec![
            ScriptedDriver::new(vec![
                ready_step("scoped"),
                Step::Expect(CommandMatch::Shutdown),
                Step::Exit(DriverExit::Closed),
            ])
            .0,
        ],
        WriterConfig::STANDARD,
        Knobs::STANDARD,
    );
    let main = rig.folder.clone();
    let other = rig._dir.path().join("service");
    let third = rig._dir.path().join("docs");
    let nested = other.join("nested");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::create_dir_all(&third).unwrap();
    rig.folder = other.clone();
    enable_worktree_fixture(&mut rig).await;
    for (key, value) in [
        ("user.name", "Fixture"),
        ("user.email", "fixture@localhost"),
        ("commit.gpgSign", "false"),
    ] {
        super::project_tools::fixture_git(&other, &["config", key, value]).await;
    }
    rig.folder = main.clone();
    enable_worktree_fixture(&mut rig).await;
    let project = rig
        .manager
        .project_create(ProjectCreate {
            project: ProjectInput {
                name: "Folders".into(),
                color: None,
                default_agent: None,
                default_model: None,
            },
            folder: main.to_string_lossy().into_owned(),
        })
        .await
        .unwrap();
    let first = project.folders[0].id.clone();
    let second = rig
        .manager
        .project_add_folder(&project.id, &other.to_string_lossy())
        .await
        .unwrap()
        .id;
    let third = rig
        .manager
        .project_add_folder(&project.id, &third.to_string_lossy())
        .await
        .unwrap()
        .id;
    let nested = rig
        .manager
        .project_add_folder(&project.id, &nested.to_string_lossy())
        .await
        .unwrap()
        .id;
    let request = ProjectChatCreate {
        folder_id: first.clone(),
        agent_id: "mock".into(),
        allow_busy_folder: false,
    };
    for invalid in [
        vec![first],
        vec![second.clone(), second.clone()],
        vec![second.clone(), nested],
        vec!["missing".into()],
    ] {
        assert!(
            rig.manager
                .repos_create(request.clone(), Default::default(), invalid)
                .await
                .is_err()
        );
    }
    let chat = rig
        .manager
        .repos_create(request, Default::default(), vec![second.clone()])
        .await
        .unwrap()
        .chat;
    status(&rig, &chat.id, SessionStatus::Ready).await;
    let folders = rig.manager.repo_folders(&chat.id).await.unwrap();
    assert!(folders.explicit);
    assert_eq!(folders.selected, std::slice::from_ref(&second));
    assert!(rig.manager.repo_inspect(&chat.id, &third).await.is_err());
    std::fs::write(other.join("task.txt"), "Implement endpoint.\n").unwrap();
    let snapshot = rig.manager.repo_inspect(&chat.id, &second).await.unwrap();
    assert_eq!(snapshot.files.len(), 1);
    let preview = rig
        .manager
        .repo_commit_preview(
            &chat.id,
            &second,
            ghost_protocol::git::CommitInput {
                paths: vec!["task.txt".into()],
                message: "Implement endpoint".into(),
            },
        )
        .await
        .unwrap();
    rig.manager.repo_select(&chat.id, vec![]).await.unwrap();
    assert!(
        rig.manager
            .repo_commit_apply(chat.id.clone(), second.clone(), preview.token)
            .await
            .is_err()
    );
    assert!(rig.manager.repo_inspect(&chat.id, &second).await.is_err());
    rig.manager
        .repo_select(&chat.id, vec![second.clone(), third])
        .await
        .unwrap();
    let preview = rig
        .manager
        .repo_commit_preview(
            &chat.id,
            &second,
            ghost_protocol::git::CommitInput {
                paths: vec!["task.txt".into()],
                message: "Implement endpoint".into(),
            },
        )
        .await
        .unwrap();
    rig.manager
        .repo_commit_apply(chat.id.clone(), second.clone(), preview.token)
        .await
        .unwrap();
    assert!(
        rig.manager
            .repo_inspect(&chat.id, &second)
            .await
            .unwrap()
            .files
            .is_empty()
    );
    assert!(
        rig.manager
            .git_workspace(&chat.id)
            .await
            .unwrap()
            .files
            .is_empty()
    );
    rig.manager.shutdown_all(Duration::from_secs(2)).await;
}

#[tokio::test]
async fn selected_repo_scope_cannot_expand_when_a_project_gets_more_folders() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (inner, _) = ScriptedDriver::new(vec![
        ready_step("scoped-reader"),
        Step::Expect(CommandMatch::Shutdown),
        Step::Exit(DriverExit::Closed),
    ]);
    let mut spec = ghost_agents::get("mock").unwrap().clone();
    spec.kind = ghost_protocol::DriverKind::Claude;
    let rig = rig_with_spec(
        Arc::new(OneDriver(Mutex::new(Some(Box::new(ObserveFolders {
            inner,
            seen: seen.clone(),
        }))))),
        WriterConfig::STANDARD,
        Knobs::STANDARD,
        spec,
    );
    let project = rig
        .manager
        .project_create(ProjectCreate {
            project: ProjectInput {
                name: "Scoped folders".into(),
                color: None,
                default_agent: None,
                default_model: None,
            },
            folder: rig.folder.to_string_lossy().into_owned(),
        })
        .await
        .unwrap();
    let mut ids = Vec::new();
    for name in ["first", "second"] {
        let place = rig._dir.path().join(name);
        std::fs::create_dir(&place).unwrap();
        ids.push(
            rig.manager
                .project_add_folder(&project.id, &place.to_string_lossy())
                .await
                .unwrap()
                .id,
        );
    }
    let request = ProjectChatCreate {
        folder_id: project.folders[0].id.clone(),
        agent_id: "mock".into(),
        allow_busy_folder: false,
    };
    let chat = rig
        .manager
        .repos_create(request, Default::default(), vec![ids[0].clone()])
        .await
        .unwrap()
        .chat;
    status(&rig, &chat.id, SessionStatus::Ready).await;
    assert_eq!(
        *lock(&seen),
        vec![rig._dir.path().join("first").canonicalize().unwrap()]
    );
    rig.manager.repo_select(&chat.id, vec![]).await.unwrap();
    assert_eq!(
        rig.manager
            .chat_folder_context(&chat.id)
            .await
            .unwrap()
            .additional
            .len(),
        1
    );
    rig.manager.stop(&chat.id).await.unwrap();
    eventually("stopped", || !rig.manager.shared().live.contains(&chat.id)).await;
    let later = rig._dir.path().join("later");
    std::fs::create_dir(&later).unwrap();
    rig.manager
        .project_add_folder(&project.id, &later.to_string_lossy())
        .await
        .unwrap();
    assert!(
        rig.manager
            .chat_folder_context(&chat.id)
            .await
            .unwrap()
            .additional
            .is_empty()
    );
    rig.manager.shutdown_all(Duration::from_secs(2)).await;
}
