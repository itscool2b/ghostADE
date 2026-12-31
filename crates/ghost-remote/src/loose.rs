//! Chats without a folder, for those who are not at the computer. There each is in a project of
//! its own that nobody sees, and [`Backend::overview`](crate::Backend::overview) names none of
//! those. A paired page or phone files every chat under a project and starts new ones in a
//! project's folder, so it is given one more, called Chats, that holds them all: one of any age
//! lists them and starts them without knowing what they are. A bot's tools see each as a chat in
//! no project.

use ghost_protocol::{
    session::FolderState,
    workspace::{FolderKind, ProjectFolder, ProjectSummary, WorkspaceChat},
};

use crate::wire::Overview;

/// The id of that project, and of its one folder. No id Ghost makes reads like it, and nobody
/// calls a project this.
pub const CHATS: &str = "ghost:chats";

/// Why they have no brief.
pub(crate) const NO_BRIEF: &str = "These chats are in no project, so they share no brief. On the computer, make one a project first.";

pub(crate) fn is_chats(id: &str) -> bool {
    id == CHATS
}

/// A chat as a page or a phone files it.
pub(crate) fn filed(mut chat: WorkspaceChat) -> WorkspaceChat {
    if chat.marks.loose {
        chat.project_id = CHATS.into();
        chat.folder_id = Some(CHATS.into());
    }
    chat
}

/// The overview as a page or a phone reads it. Chats comes last, so that a new chat starts in a
/// project where there is one, and is there before the first chat is: that is how one starts.
pub(crate) fn seen(mut overview: Overview) -> Overview {
    overview.chats = overview.chats.into_iter().map(filed).collect();
    overview.projects.push(ProjectSummary {
        id: CHATS.into(),
        name: "Chats".into(),
        color: None,
        default_agent: None,
        default_model: None,
        folders: vec![ProjectFolder {
            id: CHATS.into(),
            project_id: CHATS.into(),
            display_name: "No folder".into(),
            path: None,
            folder_state: FolderState::Ok,
            unavailable_reason: None,
            kind: FolderKind::Local,
            git_remote_url: None,
            git_default_branch: None,
            worktree_of: None,
        }],
        created_at: 0,
        updated_at: 0,
        loose: true,
    });
    overview
}
