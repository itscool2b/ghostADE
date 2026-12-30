//! A chat that was started without a folder goes on in the folder of a project.
use super::*;

impl ChatActor {
    /// The chat works where `load` says from now on, with its agent's own session or with what was
    /// said so far as text. Its access, its model and everything else chosen in it stay.
    pub(super) fn took_move(&mut self, load: ChatLoad) {
        let from = std::mem::replace(&mut self.chat.folder, load.chat.folder);
        self.chat.folder_id = load.chat.folder_id;
        self.agent_session = load.agent_session;
        self.continuation = load.continuation;
        self.remote_history = load.remote_history;
        self.terminal_session = load.terminal_session;
        self.replay_check = load.replay_check.filter(|_| {
            !self
                .continuation
                .as_ref()
                .is_some_and(|value| value.force_fresh)
        });
        self.folder_state = FolderState::Ok;
        // A chat in which nothing was said has made no files to look for.
        if self
            .continuation
            .as_ref()
            .is_some_and(|value| !value.handoff.is_empty())
        {
            self.push(
                GhostEvent::Notice {
                    level: NoticeLevel::Info,
                    message: format!(
                        "This chat works in {} from now on. The files it made so far are still in {}.",
                        self.chat.folder.display(),
                        from.display()
                    ),
                },
                None,
            );
            self.flush();
        }
    }
}
