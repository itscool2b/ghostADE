//! User-facing project memory operations. All reads and changes use the profile writer.
use super::*;
use crate::chatstore::memory::{Command, Reply};
use ghost_protocol::memory::*;
fn failed(error: impl std::fmt::Display) -> SessionError {
    SessionError::OptionInvalid(error.to_string())
}
fn hide(masker: &crate::project_env::Masker, text: &mut String) {
    if let Some(safe) = masker.mask_for_reader(text) {
        *text = safe;
    }
}

/// A model only sees placeholders for protected values. It cannot safely change or
/// replace a document containing them. The owner can still edit the original locally.
fn may_replace(masker: &crate::project_env::Masker, text: &[&str]) -> Result<(), SessionError> {
    if text
        .iter()
        .any(|s| s.contains("<SECRET>") || masker.mask_for_reader(s).is_some())
    {
        return Err(failed(
            "This memory contains protected text. Edit it in Ghost.",
        ));
    }
    Ok(())
}
impl SessionManager {
    pub async fn bot_read_project_memory(
        &self,
        project: &str,
    ) -> Result<ProjectMemory, SessionError> {
        let mut memory = self.read_project_memory(project).await?;
        let masker = self.project_masker(project).await?;
        hide(&masker, &mut memory.markdown);
        for note in &mut memory.notes {
            hide(&masker, &mut note.name);
            hide(&masker, &mut note.description);
        }
        Ok(memory)
    }

    pub async fn bot_read_memory_note(
        &self,
        project: &str,
        name: &str,
    ) -> Result<MemoryNote, SessionError> {
        let mut note = self.read_memory_note(project, name).await?;
        let masker = self.project_masker(project).await?;
        hide(&masker, &mut note.name);
        hide(&masker, &mut note.description);
        hide(&masker, &mut note.markdown);
        Ok(note)
    }

    pub async fn read_project_memory(
        &self,
        project_id: &str,
    ) -> Result<ProjectMemory, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Read(project_id.into()))
            .await
            .map_err(failed)?
        {
            Reply::Memory(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    pub async fn save_project_memory(
        &self,
        input: SaveProjectMemory,
    ) -> Result<ProjectMemory, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Save(input))
            .await
            .map_err(failed)?
        {
            Reply::Memory(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    pub async fn propose_project_memory(
        &self,
        input: ProposeProjectMemory,
    ) -> Result<MemoryProposal, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Propose(input))
            .await
            .map_err(failed)?
        {
            Reply::Proposal(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    pub async fn accept_memory_proposal(
        &self,
        input: AcceptMemoryProposal,
    ) -> Result<ProjectMemory, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Accept(input))
            .await
            .map_err(failed)?
        {
            Reply::Memory(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    pub async fn reject_memory_proposal(
        &self,
        project_id: &str,
        proposal_id: &str,
    ) -> Result<Vec<MemoryProposal>, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Reject {
                project_id: project_id.into(),
                proposal_id: proposal_id.into(),
            })
            .await
            .map_err(failed)?
        {
            Reply::Proposals(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    pub async fn project_memory_history(
        &self,
        project_id: &str,
    ) -> Result<Vec<MemoryRevision>, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::History(project_id.into()))
            .await
            .map_err(failed)?
        {
            Reply::History(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    pub async fn project_memory_proposals(
        &self,
        project_id: &str,
    ) -> Result<Vec<MemoryProposal>, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Proposals(project_id.into()))
            .await
            .map_err(failed)?
        {
            Reply::Proposals(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    pub async fn export_project_memory(
        &self,
        project_id: &str,
    ) -> Result<ProjectMemoryBundle, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Export(project_id.into()))
            .await
            .map_err(failed)?
        {
            Reply::Bundle(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    pub async fn import_project_memory(
        &self,
        input: ImportProjectMemory,
    ) -> Result<ProjectMemory, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Import(input))
            .await
            .map_err(failed)?
        {
            Reply::Memory(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    /// One note of a project's memory, with its text.
    pub async fn read_memory_note(
        &self,
        project_id: &str,
        name: &str,
    ) -> Result<MemoryNote, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::ReadNote {
                project_id: project_id.into(),
                name: name.into(),
            })
            .await
            .map_err(failed)?
        {
            Reply::Note(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    /// The user's save of one note, from the revision they read.
    pub async fn save_memory_note(
        &self,
        input: SaveMemoryNote,
    ) -> Result<MemoryNote, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::SaveNote(input))
            .await
            .map_err(failed)?
        {
            Reply::Note(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    /// A linked assistant follows the same edit switch as the chat's own agent.
    pub async fn bot_save_memory_note(
        &self,
        input: SaveMemoryNote,
    ) -> Result<MemoryNote, SessionError> {
        let masker = self.project_masker(&input.project_id).await?;
        may_replace(&masker, &[&input.name, &input.description, &input.markdown])?;
        if input.expected_revision.is_some() {
            let current = self
                .read_memory_note(&input.project_id, &input.name)
                .await?;
            may_replace(
                &masker,
                &[&current.name, &current.description, &current.markdown],
            )?;
        }
        // Keep the caller's original expected_revision. The writer will reject any
        // change since that revision, including one between this read and the save.
        if !self.agent_memory_writes() {
            return Err(failed(
                "The owner has turned off edits to project memory. Tell them what you would have saved.",
            ));
        }
        match self
            .deps()
            .store
            .memory(Command::BotSaveNote(input))
            .await
            .map_err(failed)?
        {
            Reply::Note(note) => Ok(note),
            _ => Err(failed("Invalid memory reply.")),
        }
    }

    /// The user's removal of one note; answers the memory as it then stands.
    pub async fn delete_memory_note(
        &self,
        input: DeleteMemoryNote,
    ) -> Result<ProjectMemory, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::DeleteNote(input))
            .await
            .map_err(failed)?
        {
            Reply::Memory(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    /// Takes back a run of edits to the brief or to one note (`first` to `last`; the same
    /// revision for one edit), as the user's own save. Refused once the brief or the note has
    /// moved on from `last`.
    pub async fn undo_memory_edit(
        &self,
        project_id: &str,
        first: &str,
        last: &str,
    ) -> Result<ProjectMemory, SessionError> {
        match self
            .deps()
            .store
            .memory(Command::Undo {
                project_id: project_id.into(),
                first: first.into(),
                last: last.into(),
            })
            .await
            .map_err(failed)?
        {
            Reply::Memory(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
    /// A linked bot's save of the brief: saved as a bot's, so the window says so and offers to
    /// undo it, as it does for an agent's.
    pub async fn bot_save_project_memory(
        &self,
        input: SaveProjectMemory,
    ) -> Result<ProjectMemory, SessionError> {
        let current = self.read_project_memory(&input.project_id).await?;
        let masker = self.project_masker(&input.project_id).await?;
        may_replace(&masker, &[&current.markdown, &input.markdown])?;
        if !self.agent_memory_writes() {
            return Err(failed("The owner turned off edits to project memory."));
        }
        match self
            .deps()
            .store
            .memory(Command::BotSave(input))
            .await
            .map_err(failed)?
        {
            Reply::Memory(v) => Ok(v),
            _ => Err(failed("Invalid memory reply.")),
        }
    }
}
