//! Going on with a chat that was brought in from its agent's own records (docs/chat-import.md). It
//! starts as a new chat does, only that the agent is asked for the session it came from. Where that
//! cannot go on, the conversation so far goes along with the next message, as it does when a chat
//! moves to another agent, and the chat says so.
use super::*;
use crate::session::workspace_folders::LaunchFolders;
use ghost_drivers::terminal::TerminalAgent;

/// The turns a handoff is made of are the newest; what it holds is far less than these say.
const TURNS_TOLD: u32 = 200;

/// A chat that was brought in, until its agent went on with it.
pub(super) struct BroughtIn {
    /// The agent's session it came from.
    session: String,
    /// The conversation as the agent is told it if that session cannot go on: read by each start.
    handoff: String,
}

impl BroughtIn {
    pub(super) fn new(session: String) -> BroughtIn {
        BroughtIn {
            session,
            handoff: String::new(),
        }
    }

    pub(super) fn session(&self) -> String {
        self.session.clone()
    }
}

/// What a start's preparation found out for a chat that was brought in.
pub(super) struct Found {
    /// The agent no longer has the session.
    gone: bool,
    handoff: String,
}

/// Looks for the session where the agent keeps its own, and reads what was said.
pub(super) async fn look(
    context: &LaunchFolders,
    session: String,
    spec: &AgentSpec,
    launch: &LaunchSpec,
    env: &ResolvedEnv,
) -> Result<Found, StartFailure> {
    let home = TerminalAgent::of(spec.agent)
        .map(|agent| crate::session::import::homes::terminal_home(agent, launch, env));
    let gone = tokio::task::spawn_blocking(move || {
        home.is_some_and(|home| home.recorded(&session) == Some(false))
    })
    .await
    .unwrap_or(false);
    let turns = context
        .store
        .said(context.chat.id.clone(), TURNS_TOLD)
        .await
        .map_err(|error| StartFailure {
            kind: ErrorKind::Storage,
            message: format!("What was said in this chat could not be read. {error}"),
            folder: None,
        })?;
    let (handoff, _) = crate::conversation::handoff(
        &turns,
        None,
        &context.chat.folder.display().to_string(),
        "Not read. This conversation may be older than the files are now.",
        "Not read.",
    );
    Ok(Found { gone, handoff })
}

impl ChatActor {
    /// The session a start goes on in: the one the chat came from, if its agent still has it and
    /// `can` take it up. Otherwise the conversation goes along with the next message.
    pub(super) fn resume_brought(&mut self, found: Option<Found>, can: bool) -> Option<String> {
        let found = found?;
        let brought = self.brought.as_mut()?;
        brought.handoff = found.handoff;
        if can && !found.gone {
            return Some(brought.session());
        }
        self.hand_over_brought();
        None
    }

    /// The agent's terminal takes up the session the chat came from. The answer names it where it is
    /// the chat's from now on. An agent that keeps its terminal's sessions apart from Chat's has to
    /// be told the conversation when Chat goes on, so there only the terminal remembers it.
    pub(super) fn brought_to_terminal(
        &mut self,
        agent: TerminalAgent,
        spec: &AgentSpec,
        session: &str,
    ) -> Option<String> {
        if agent.shares_chat_sessions() {
            self.brought = None;
            self.replay_check = Some(ReplayCheck {
                native_session_id: session.to_owned(),
                turns: 1,
                last_reply_sha256: None,
            });
            return Some(session.to_owned());
        }
        let record = crate::chatstore::TerminalSessionRecord {
            connection: spec.id.to_owned(),
            session: session.to_owned(),
        };
        self.terminal_session = Some(record.clone());
        self.queue_op(Op::SaveTerminalSession {
            chat_id: self.chat_id.clone(),
            record: Some(record),
        });
        None
    }

    /// The agent is ready, in the session it was asked for or in another.
    pub(super) fn brought_ready(&mut self, resumed: &ResumeOutcome) {
        if self.starting_fresh || matches!(resumed, ResumeOutcome::Resumed | ResumeOutcome::Loaded)
        {
            self.brought = None;
        } else {
            self.hand_over_brought();
        }
    }

    /// Whether a start that failed goes again without the session the chat came from. Not where a
    /// new session would meet the same.
    pub(super) fn without_brought(&mut self, kind: ErrorKind) -> bool {
        let session = !self.starting_fresh
            && self.brought.as_ref().is_some_and(|b| !b.handoff.is_empty())
            && matches!(
                kind,
                ErrorKind::AgentError
                    | ErrorKind::AgentExited
                    | ErrorKind::ProtocolError
                    | ErrorKind::Internal
                    | ErrorKind::Other
            );
        if session {
            self.hand_over_brought();
        }
        session
    }

    fn hand_over_brought(&mut self) {
        let Some(brought) = self.brought.take() else {
            return;
        };
        // Kept until the next message, so the project's secrets are hidden in it too.
        let handoff = self
            .env
            .as_ref()
            .and_then(|env| env.masker.mask(&brought.handoff))
            .unwrap_or(brought.handoff);
        // What a terminal's turns left there is in it as well.
        self.continuation
            .get_or_insert_with(|| crate::chatstore::conversation::PendingContinuation {
                handoff: String::new(),
                force_fresh: false,
                resume_source: None,
                native_start: Default::default(),
                connection: None,
            })
            .handoff = handoff;
        self.push(
            GhostEvent::Notice {
                level: NoticeLevel::Info,
                message: format!(
                    "{} can't go on in the session this chat came from, so the next message takes the conversation so far along.",
                    self.agent_label()
                ),
            },
            None,
        );
    }
}
