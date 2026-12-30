//! Chats started without a folder: a person can just start a chat. Ghost makes each one an empty
//! folder of its own, in the place kept for them ([`SessionManager::set_loose_chats_folder`],
//! `~/Ghost` unless the person chose another), and holds the chat in a project nobody sees
//! (`chatstore/loose_chats.rs`). When it turns into real work it becomes a project where it
//! stands, or goes on in one.
//!
//! Ghost only ever adds the folder. No way out of here, deleting the chat included, touches what
//! is in it.

use std::io::ErrorKind;

use ghost_agents::agent_of;
use ghost_protocol::DriverKind;
use ghost_protocol::agents::AgentHost;
use ghost_protocol::start::StartChoices;
use ghost_protocol::workspace::{ChatMove, WorkspaceChat, WorkspaceFilter};

use super::stopping::StopScope;
use super::workspace::{bounded, missing, usable};
use super::*;
use crate::chatstore::conversation::{ConversationSnapshot, PendingContinuation};
use crate::chatstore::loose_chats::{AsRead, Command, PROJECT_GONE};
use crate::chatstore::organization::{OrganizationCommand, OrganizedChat};

/// The folder in the person's home that holds them, unless they chose another place.
const PLACE: &str = "Ghost";

/// Where to go when a folder could not be made: every refusal of the place ends with it.
const ELSEWHERE: &str = "choose another place in Settings, Chats";

/// Making a folder takes a moment. A drive or a share that has not answered by then will not.
const FOLDER_WAIT: Duration = Duration::from_secs(15);

/// The longest path of a chat's folder on Windows, where many programs stop at 260 characters:
/// what is left is for the files in it.
const LONGEST_FOLDER: usize = 200;

/// No vowels, so no words, and nothing that reads like another letter.
const LETTERS: &[u8] = b"bcdfghjkmnpqrstvwxz23456789";

/// What stands for files and changes in a folder the chat has only just come to.
const NOTHING_HERE: &str = "Nothing in this folder yet.";

/// The most the note about the new folder may take of a message.
const NOTE_BYTES: usize = 4096;

fn invalid(message: impl Into<String>) -> SessionError {
    SessionError::Organization(message.into())
}

/// Where chats without a folder keep their files when nobody chose: `~/Ghost`.
fn default_place() -> Option<PathBuf> {
    // A test that forgets to name a place must never leave folders in somebody's home.
    if cfg!(test) {
        return None;
    }
    dirs::home_dir().map(|home| home.join(PLACE))
}

/// A folder just made for a chat. Until a chat is in it, it goes again with this.
#[derive(Debug)]
struct Made {
    path: PathBuf,
    /// The place it is in, when that was made with it.
    place: Option<PathBuf>,
    keep: bool,
}

impl Drop for Made {
    fn drop(&mut self) {
        if self.keep {
            return;
        }
        // Only ever an empty folder: removing one that holds something fails.
        let _ = std::fs::remove_dir(&self.path);
        if let Some(place) = &self.place {
            let _ = std::fs::remove_dir(place);
        }
    }
}

/// The day on this computer's own calendar, `2026-12-30`.
fn today() -> String {
    // SQLite asks the system for the zone, on every platform alike.
    rusqlite::Connection::open_in_memory()
        .and_then(|conn| conn.query_row("SELECT date('now','localtime')", [], |row| row.get(0)))
        .unwrap_or_else(|_| "chat".into())
}

/// Four letters and digits.
fn four() -> io::Result<String> {
    let mut bytes = [0u8; 4];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(bytes
        .iter()
        .map(|byte| char::from(LETTERS[usize::from(*byte) % LETTERS.len()]))
        .collect())
}

/// Makes a new folder named after `day` in `place`, and `place` itself if only that is missing.
/// Never one that is there already: `name` is asked again until the folder is new.
fn make(place: &Path, day: &str, mut name: impl FnMut() -> io::Result<String>) -> io::Result<Made> {
    // A folder further up that is gone (a drive that is not connected, a folder with another name
    // now) is not made anew: the files would be somewhere nobody looks.
    let new = match std::fs::create_dir(place) {
        Ok(()) => Some(place.to_path_buf()),
        // Asked for on its own, because systems differ in what they say first about a folder that
        // is there: some name its parent, which may not be written.
        Err(_) if place.is_dir() => None,
        Err(_) if place.exists() => return Err(ErrorKind::NotADirectory.into()),
        Err(error) => return Err(error),
    };
    let mut made = Made {
        path: PathBuf::new(),
        place: new,
        keep: false,
    };
    for _ in 0..64 {
        let path = place.join(format!("{day}-{}", name()?));
        if cfg!(windows) && path.as_os_str().len() > LONGEST_FOLDER {
            return Err(ErrorKind::InvalidFilename.into());
        }
        match std::fs::create_dir(&path) {
            Ok(()) => {
                made.path = path;
                // As every folder is stored and compared: links resolved, in the plain spelling.
                if let Ok(real) = std::fs::canonicalize(&made.path) {
                    made.path = crate::fsutil::plain_path(&real);
                }
                return Ok(made);
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists && place.is_dir() => {}
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::other("every name was taken"))
}

/// Why no folder could be made in `place`, and what to do.
fn trouble(place: &Path, error: &io::Error) -> SessionError {
    let place = place.display();
    invalid(match error.kind() {
        ErrorKind::PermissionDenied if cfg!(target_os = "macos") => format!(
            "Ghost may not write in {place}, where chats without a folder keep their files. Allow it in System Settings, Privacy & Security, Files and Folders, or {ELSEWHERE}."
        ),
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => format!(
            "Ghost may not write in {place}, where chats without a folder keep their files. Allow it there, or {ELSEWHERE}."
        ),
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => format!(
            "The disk is full, so this chat got no folder in {place}. Free some space, or {ELSEWHERE}."
        ),
        ErrorKind::NotFound => format!(
            "{place} is not there, so this chat has nowhere to keep its files. Connect its drive, or {ELSEWHERE}."
        ),
        ErrorKind::NotADirectory => format!(
            "{place} is a file, so this chat cannot get a folder in it. Move the file, or {ELSEWHERE}."
        ),
        ErrorKind::InvalidFilename => {
            format!("The path of {place} is too long for the folder of a chat. Please {ELSEWHERE}.")
        }
        ErrorKind::TimedOut => format!(
            "{place} did not answer, so this chat got no folder. Check that its drive or share is connected, or {ELSEWHERE}."
        ),
        _ => format!("This chat got no folder in {place}: {error}. Try again, or {ELSEWHERE}."),
    })
}

/// Tells the agent where it works from now on, in front of everything else its next prompt
/// carries. An agent that goes on with its own session would otherwise name the folder it knew.
fn note(from: &str, to: &str) -> Result<String, SessionError> {
    let note = format!(
        "Working folder changes from {from} to {to}.\nWork in {to} from now on. The files made so far are still in {from}.\n\n"
    );
    if note.len() > NOTE_BYTES {
        return Err(invalid(
            "The path of one of the two folders is too long to tell the agent about it.",
        ));
    }
    Ok(note)
}

impl SessionManager {
    /// Where chats started without a folder get theirs from now on; `None`: `~/Ghost`. Folders
    /// made before stay where they are.
    pub fn set_loose_chats_folder(&self, folder: Option<PathBuf>) {
        *lock(&self.shared().loose_chats_folder) = folder;
    }

    /// A chat with nothing chosen but its agent: a folder of its own, the hidden project that
    /// holds it, and its agent starting. All of it, or none.
    pub async fn chat_loose_create(&self, agent_id: &str) -> Result<WorkspaceChat, SessionError> {
        self.create_loose_chat(agent_id, true).await
    }

    /// [`chat_loose_create`](Self::chat_loose_create), starting the agent or not: what sends the
    /// first message by itself sets the chat's access, model and the rest before it starts.
    pub async fn create_loose_chat(
        &self,
        agent_id: &str,
        start: bool,
    ) -> Result<WorkspaceChat, SessionError> {
        self.chat_loose_create_with(agent_id, start.then(StartChoices::default))
            .await
    }

    /// The window supplies the choices made before the first message, even without a project.
    pub async fn chat_loose_create_with(
        &self,
        agent_id: &str,
        start: Option<StartChoices>,
    ) -> Result<WorkspaceChat, SessionError> {
        if let Some(choices) = &start {
            actor::check_choices(choices)?;
        }
        bounded(agent_id, "Agent ID", 128)?;
        if self.deps().detector.agent(agent_id).is_none() {
            return Err(SessionError::UnknownAgent(agent_id.to_owned()));
        }
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        let place = lock(&self.shared().loose_chats_folder)
            .clone()
            .or_else(default_place)
            .ok_or_else(|| {
                invalid(format!(
                    "Ghost does not know this computer's home folder, so this chat has nowhere to keep its files. Please {ELSEWHERE}."
                ))
            })?;
        let mut made = self.make_folder(place, FOLDER_WAIT).await?;
        let _organization = self
            .shared()
            .organization
            .scoped(vec![made.path.clone()])
            .await;
        let chat_id = crate::ids::new_id();
        // Once the chat is on its way to the database it is saved, whoever stopped waiting for it.
        made.keep = true;
        let created = self
            .organization(OrganizationCommand::Loose(Command::Create {
                id: chat_id.clone(),
                project_id: crate::ids::new_id(),
                folder: made.path.clone(),
                agent_id: agent_of(agent_id).to_owned(),
            }))
            .await;
        // Nothing of a chat that was not saved stays behind.
        made.keep = created.is_ok();
        let organization = created?;
        if let Some(choices) = start {
            self.begin_chat(&chat_id, choices).await;
        }
        self.workspace_view(organization)
            .await
            .chats
            .into_iter()
            .find(|chat| chat.chat.id == chat_id)
            .ok_or_else(missing)
    }

    async fn make_folder(&self, place: PathBuf, wait: Duration) -> Result<Made, SessionError> {
        let shared = Arc::clone(self.shared());
        let shown = place.clone();
        let making = self.deps().rt.spawn_blocking(move || {
            shared.slow_disk(&place);
            make(&place, &today(), four)
        });
        // A folder made after this stopped waiting is dropped with the answer nobody takes.
        match tokio::time::timeout(wait, making).await {
            Ok(Ok(made)) => made.map_err(|error| trouble(&shown, &error)),
            Ok(Err(_)) => Err(SessionError::Internal(
                "Making the chat's folder stopped unexpectedly.".into(),
            )),
            Err(_) => Err(trouble(&shown, &ErrorKind::TimedOut.into())),
        }
    }

    /// Whether the chat is one without a folder; an error when there is no such chat.
    pub async fn is_loose_chat(&self, chat_id: &str) -> Result<bool, SessionError> {
        Ok(self.listed_chat(chat_id).await?.marks.loose)
    }

    async fn listed_chat(&self, chat_id: &str) -> Result<OrganizedChat, SessionError> {
        bounded(chat_id, "Chat ID", 128)?;
        self.organization(OrganizationCommand::Snapshot(WorkspaceFilter {
            include_archived: true,
            project_id: None,
        }))
        .await?
        .chats
        .into_iter()
        .find(|entry| entry.chat.id == chat_id)
        .ok_or_else(missing)
    }

    /// Whether the project is one a person sees.
    async fn project_is_listed(&self, project_id: &str) -> Result<bool, SessionError> {
        Ok(self
            .organization(OrganizationCommand::Snapshot(WorkspaceFilter {
                include_archived: false,
                project_id: Some(project_id.to_owned()),
            }))
            .await?
            .projects
            .iter()
            .any(|project| project.id == project_id && !project.loose))
    }

    async fn loose_only(&self, chat_id: &str) -> Result<OrganizedChat, SessionError> {
        let chat = self.listed_chat(chat_id).await?;
        if chat.marks.loose {
            Ok(chat)
        } else {
            Err(invalid("This chat is in a project already."))
        }
    }

    /// Makes the hidden project of a chat without a folder one like any other, called `name`. The
    /// folder, the chat and its agent stay as they are, also in the middle of a turn.
    pub async fn chat_make_project(
        &self,
        chat_id: &str,
        name: &str,
    ) -> Result<WorkspaceChat, SessionError> {
        bounded(name, "Project name", 256)?;
        self.loose_only(chat_id).await?;
        let folder = self.chat_record(chat_id).await?.folder;
        let identity = self.portable_folder_identity(&folder).await;
        let chat = self
            .organize_chat(
                chat_id,
                OrganizationCommand::Loose(Command::MakeProject {
                    chat_id: chat_id.to_owned(),
                    name: name.trim().to_owned(),
                    identity,
                }),
            )
            .await?;
        self.tell_siblings(&chat).await;
        Ok(chat)
    }

    /// The project's other chats (a fork stays with the chat it came from) read again what they
    /// are. One that is busy with a change of its own reads it when it is opened next.
    async fn tell_siblings(&self, chat: &WorkspaceChat) {
        let filter = WorkspaceFilter {
            include_archived: true,
            project_id: Some(chat.project_id.clone()),
        };
        let Ok(organization) = self
            .organization(OrganizationCommand::Snapshot(filter.clone()))
            .await
        else {
            return;
        };
        for entry in organization.chats {
            let id = entry.chat.id;
            if id != chat.chat.id && self.existing_actor(&id).is_some() {
                let _ = self
                    .ask(&id, |reply| ChatMsg::Organize {
                        command: OrganizationCommand::Snapshot(filter.clone()),
                        reply,
                    })
                    .await;
            }
        }
    }

    /// Moves a chat without a folder into a folder of a project, where it goes on with everything
    /// it remembers. Its files stay where they are, and its agent is told where. An agent that is
    /// idle stops for it; one that works keeps the chat where it is.
    pub(super) async fn move_loose_chat(
        &self,
        chat_id: &str,
        request: ChatMove,
    ) -> Result<WorkspaceChat, SessionError> {
        let folder_id = request
            .folder_id
            .ok_or_else(|| invalid("Choose which folder of the project this chat goes on in."))?;
        let read = (self.clone(), chat_id.to_owned(), folder_id.clone());
        let (_organization, preview) = self
            .hold_folders(move || {
                let (manager, chat_id, folder_id) = read.clone();
                Box::pin(async move {
                    let from = manager
                        .chat_record(&chat_id)
                        .await
                        .map_err(|_| missing())?
                        .folder;
                    let preview = manager.chat_create_preview(&folder_id).await?;
                    let to = PathBuf::from(usable(&preview.folder)?);
                    Ok((vec![from, to], preview))
                })
            })
            .await?;
        // Everything that can be wrong with the destination is said before the agent stops for it.
        if preview.folder.project_id != request.project_id {
            return Err(invalid(
                "The folder does not belong to the destination project.",
            ));
        }
        if !self.project_is_listed(&request.project_id).await? {
            return Err(invalid(PROJECT_GONE));
        }
        if !request.allow_busy_folder && preview.busy_chats.iter().any(|chat| chat.id != chat_id) {
            return Err(invalid(
                "This folder has an active chat. Review the busy-folder warning before continuing.",
            ));
        }
        self.stop_first(chat_id, "move").await?;
        let to = PathBuf::from(usable(&preview.folder)?);
        let (as_read, carried) = self.carried_to(chat_id, &to).await?;
        let moved = self
            .organize_chat(
                chat_id,
                OrganizationCommand::Loose(Command::Move {
                    chat_id: chat_id.to_owned(),
                    project_id: request.project_id,
                    folder_id,
                    as_read,
                    carried,
                }),
            )
            .await?;
        // The project's variables from now on, as for any chat that changes projects.
        self.chat_env_changed(chat_id).await;
        Ok(moved)
    }

    /// Deletes a chat without a folder, archived or not, and with it the hidden project that held
    /// it. An agent that only idles stops for it. The chat's files stay where they are.
    pub async fn delete_loose_chat(
        &self,
        chat_id: &str,
        lifetime: Box<dyn Send + Sync>,
    ) -> Result<(), SessionError> {
        let before = self.loose_only(chat_id).await?;
        self.stop_first(chat_id, "delete").await?;
        if before.pinned {
            self.chat_pin(chat_id, false).await?;
        }
        let archived = self.chat_archive(chat_id, true).await?;
        let deleted = self
            .delete_archived_chat(chat_id.to_owned(), archived.chat.updated_at, lifetime)
            .await;
        if deleted.is_err() {
            // Something still needs it, so it stands where it stood.
            if !before.archived {
                let _ = self.chat_archive(chat_id, false).await;
            }
            if before.pinned {
                let _ = self.chat_pin(chat_id, true).await;
            }
        }
        deleted
    }

    /// Stops an agent that only idles, or says why the person cannot `then` do it now.
    async fn stop_first(&self, chat_id: &str, then: &str) -> Result<(), SessionError> {
        let why = |doing| match doing {
            live::Doing::Waiting => Some(format!(
                "It waits for your answer. Answer it, then {then} it."
            )),
            live::Doing::Terminal => Some(format!(
                "It is open in its agent's terminal. Close the terminal, then {then} it."
            )),
            live::Doing::Working => Some(format!(
                "It is working, or left something running. Wait until it is done, or stop it, then {then} it."
            )),
            live::Doing::Idle => None,
        };
        let doing = |live: &LiveAgents| live.doing(chat_id).and_then(why);
        if let Some(why) = doing(&self.shared().live) {
            return Err(invalid(why));
        }
        let report = self
            .stop_unless_working(StopScope::Chats(vec![chat_id.to_owned()]))
            .await;
        if !report.kept.is_empty() {
            return Err(invalid(doing(&self.shared().live).unwrap_or_else(|| {
                format!("It went on meanwhile. Wait until it is done, then {then} it.")
            })));
        }
        if !report.stopping.is_empty() {
            return Err(invalid(
                "Its agent is still stopping. Try again in a moment.",
            ));
        }
        Ok(())
    }

    /// What goes along to `to`: how the agent goes on there, and what its next prompt says first.
    /// Claude Code and Codex go on with their own session, which they take up from any folder;
    /// every other agent starts anew with the conversation as text, as for a switch of agents.
    async fn carried_to(
        &self,
        chat_id: &str,
        to: &Path,
    ) -> Result<(AsRead, Option<PendingContinuation>), SessionError> {
        let mut snapshot = self
            .conversation_snapshot(chat_id, None, None, true)
            .await?;
        self.hide_secrets(&mut snapshot);
        let as_read = AsRead {
            updated_at: snapshot.chat.updated_at,
            last_turn: snapshot.latest_ordinal,
        };
        let pending = snapshot.pending.take();
        if pending
            .as_ref()
            .is_some_and(|value| value.native_start.fork || value.resume_source.is_some())
        {
            return Err(invalid(
                "This fork has not started yet. Send its first message, then move it.",
            ));
        }
        let own_session = self.keeps_session(&snapshot)
            && !pending.as_ref().is_some_and(|value| value.force_fresh);
        let from = snapshot.chat.folder.display().to_string();
        let to = to.display().to_string();
        if snapshot.turns.is_empty() {
            // Nothing was said here yet, so the agent just starts there. Only a fork has something
            // to tell: what was said before it, which its first message carries.
            let before = pending.map(|value| value.handoff).unwrap_or_default();
            let handoff = if before.is_empty() {
                before
            } else {
                format!("{}{before}", note(&from, &to)?)
            };
            let tells = !handoff.is_empty() || snapshot.target_session.is_some();
            return Ok((
                as_read,
                tells.then(|| PendingContinuation {
                    handoff,
                    force_fresh: true,
                    ..Default::default()
                }),
            ));
        }
        let (since, files, stat) = match (&pending, own_session) {
            // The agent knows all of it.
            (None, true) => (
                Some(snapshot.latest_ordinal),
                NOTHING_HERE.to_owned(),
                NOTHING_HERE.to_owned(),
            ),
            // Another agent wrote the last turns; this one knows what came before them.
            (Some(_), true) => (
                snapshot.target_last_turn,
                NOTHING_HERE.to_owned(),
                NOTHING_HERE.to_owned(),
            ),
            (_, false) => {
                let (files, stat) = self.work_so_far(chat_id, &snapshot.chat).await;
                (
                    None,
                    format!("In {from}:\n{files}"),
                    format!("In {from}:\n{stat}"),
                )
            }
        };
        let (said, _) = crate::conversation::handoff(&snapshot.turns, since, &to, &files, &stat);
        Ok((
            as_read,
            Some(PendingContinuation {
                handoff: format!("{}{said}", note(&from, &to)?),
                force_fresh: !own_session,
                ..Default::default()
            }),
        ))
    }

    /// Whether the agent takes its own session along to another folder.
    fn keeps_session(&self, snapshot: &ConversationSnapshot) -> bool {
        !snapshot.remote_history
            && snapshot.target_session.as_ref().is_some_and(|session| {
                matches!(session.host, AgentHost::Native)
                    && session.host == snapshot.chat.agent_host
                    && session.cwd == snapshot.chat.folder
                    && session.native_session_id.is_some()
                    && session
                        .capabilities
                        .as_ref()
                        .is_some_and(|capabilities| capabilities.resume)
                    && self
                        .deps()
                        .detector
                        .spec(&session.agent_id)
                        .is_some_and(|spec| {
                            matches!(spec.kind, DriverKind::Claude | DriverKind::Codex)
                        })
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names<'a>(names: &'a [&'a str]) -> impl FnMut() -> io::Result<String> + 'a {
        let mut names = names.iter();
        move || Ok((*names.next().expect("asked for more names than there are")).to_owned())
    }

    #[test]
    fn the_name_is_the_day_and_four_letters_or_digits_that_make_no_word() {
        let day = today();
        assert_eq!(day.len(), 10, "{day}");
        assert!(
            day.bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'-'),
            "{day}"
        );
        for _ in 0..200 {
            let name = four().unwrap();
            assert_eq!(name.len(), 4);
            assert!(name.bytes().all(|byte| LETTERS.contains(&byte)), "{name}");
        }
        assert!(LETTERS.iter().all(|letter| !b"aeiouy".contains(letter)));
    }

    #[test]
    fn a_folder_that_is_there_is_never_used_again() {
        let home = tempfile::tempdir().unwrap();
        let place = home.path().join("Ghost");
        let mut first = make(&place, "2026-12-30", names(&["bbbb"])).unwrap();
        first.keep = true;
        std::fs::write(first.path.join("notes.md"), "mine").unwrap();
        let mut second = make(&place, "2026-12-30", names(&["bbbb", "cccc"])).unwrap();
        second.keep = true;
        assert!(second.path.ends_with("2026-12-30-cccc"));
        assert_eq!(std::fs::read_dir(&second.path).unwrap().count(), 0);
        assert_eq!(
            std::fs::read_to_string(first.path.join("notes.md")).unwrap(),
            "mine"
        );
        // Not even when every name is taken.
        let mut taken = make(&place, "2026-12-30", || Ok("bbbb".into()));
        assert!(taken.is_err(), "{taken:?}");
        taken = make(&place, "2026-12-30", names(&["dddd"]));
        assert!(taken.is_ok());
    }

    #[test]
    fn a_folder_no_chat_came_to_goes_again_and_one_with_a_file_stays() {
        let home = tempfile::tempdir().unwrap();
        let place = home.path().join("Ghost");
        drop(make(&place, "day", names(&["bbbb"])).unwrap());
        assert!(
            !place.exists(),
            "neither the folder nor the place made for it"
        );
        std::fs::create_dir(&place).unwrap();
        drop(make(&place, "day", names(&["bbbb"])).unwrap());
        assert!(place.is_dir(), "the place was there before");
        assert_eq!(std::fs::read_dir(&place).unwrap().count(), 0);
        let made = make(&place, "day", names(&["bbbb"])).unwrap();
        let path = made.path.clone();
        std::fs::write(path.join("something.txt"), "x").unwrap();
        drop(made);
        assert!(path.join("something.txt").is_file());
    }

    #[test]
    fn a_place_that_cannot_hold_a_folder_is_told_in_words() {
        let home = tempfile::tempdir().unwrap();
        let said = |place: &Path| {
            let error = make(place, "day", names(&["bbbb"])).expect_err("a place that cannot");
            trouble(place, &error).to_string()
        };
        // The drive is not connected, or a folder on the way has another name now.
        let gone = home.path().join("gone").join("Ghost");
        assert!(said(&gone).contains("is not there"), "{}", said(&gone));
        assert!(!home.path().join("gone").exists());
        let file = home.path().join("file");
        std::fs::write(&file, "x").unwrap();
        assert!(said(&file).contains("is a file"), "{}", said(&file));
        for (kind, words) in [
            (ErrorKind::PermissionDenied, "may not write"),
            (ErrorKind::ReadOnlyFilesystem, "may not write"),
            (ErrorKind::StorageFull, "The disk is full"),
            (ErrorKind::QuotaExceeded, "The disk is full"),
            (ErrorKind::InvalidFilename, "too long"),
            (ErrorKind::TimedOut, "did not answer"),
            (ErrorKind::Other, "got no folder"),
        ] {
            let said = trouble(&file, &kind.into()).to_string();
            assert!(said.contains(words), "{kind:?}: {said}");
            assert!(said.contains("Settings, Chats"), "{kind:?}: {said}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_path_with_no_room_left_for_files_is_refused() {
        let home = tempfile::tempdir().unwrap();
        let mut place = home.path().to_path_buf();
        while place.as_os_str().len() < LONGEST_FOLDER - 8 {
            place.push("a".repeat(20.min(LONGEST_FOLDER - 8 - place.as_os_str().len()).max(1)));
        }
        std::fs::create_dir_all(&place).unwrap();
        let error = make(&place, "2026-12-30", names(&["bbbb"])).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::InvalidFilename);
        assert_eq!(std::fs::read_dir(&place).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_place_that_is_read_only_is_told_in_words() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let place = home.path().join("Ghost");
        std::fs::create_dir(&place).unwrap();
        std::fs::set_permissions(&place, std::fs::Permissions::from_mode(0o555)).unwrap();
        let made = make(&place, "day", names(&["bbbb"]));
        std::fs::set_permissions(&place, std::fs::Permissions::from_mode(0o755)).unwrap();
        // Root writes everywhere.
        if let Err(error) = made {
            assert!(
                trouble(&place, &error)
                    .to_string()
                    .contains("may not write")
            );
        }
    }
}
