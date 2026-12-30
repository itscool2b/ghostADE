//! Other computers running Ghost that this one can open: the rows the window's sidebar and
//! Settings draw (`docs/remote-sessions.md`, "From another computer"). Reaching them is the app's
//! work (`computers/`); nothing here opens a connection or holds a key.

use super::actor::storage_error;
use super::{SessionError, SessionManager};
use crate::chatstore::computers::{Command, Reply};
use ghost_protocol::Millis;

pub use crate::chatstore::computers::{MAX_COMPUTERS, SavedComputer, computer_name, one_line};

fn unexpected() -> SessionError {
    SessionError::Internal("the other computers answered out of turn".into())
}

impl SessionManager {
    async fn ask_computers(&self, command: Command) -> Result<Reply, SessionError> {
        self.deps()
            .store
            .computers(command)
            .await
            .map_err(|error| storage_error(&error))
    }

    /// Every other computer, in the sidebar's order.
    pub async fn computers(&self) -> Result<Vec<SavedComputer>, SessionError> {
        match self.ask_computers(Command::List).await? {
            Reply::Computers(computers) => Ok(computers),
            _ => Err(unexpected()),
        }
    }

    /// Keeps a computer whose page has just paired. One that is kept already is answered as it is,
    /// under its own id.
    pub async fn add_computer(
        &self,
        id: &str,
        tag: &str,
        name: &str,
        now: Millis,
    ) -> Result<SavedComputer, SessionError> {
        let command = Command::Add {
            id: id.to_owned(),
            tag: tag.to_owned(),
            name: name.to_owned(),
            now,
        };
        match self.ask_computers(command).await? {
            Reply::Added(computer) => Ok(computer),
            Reply::Refused(why) => Err(SessionError::OptionInvalid(why)),
            _ => Err(unexpected()),
        }
    }

    /// A computer answered at `at`, calling itself `name`. False when it is not kept any more.
    pub async fn computer_seen(
        &self,
        id: &str,
        name: &str,
        at: Millis,
    ) -> Result<bool, SessionError> {
        let command = Command::Seen {
            id: id.to_owned(),
            name: name.to_owned(),
            at,
        };
        match self.ask_computers(command).await? {
            Reply::Changed(changed) => Ok(changed),
            _ => Err(unexpected()),
        }
    }

    /// Takes a computer off the list. False when it was not on it.
    pub async fn remove_computer(&self, id: &str) -> Result<bool, SessionError> {
        match self.ask_computers(Command::Remove(id.to_owned())).await? {
            Reply::Changed(changed) => Ok(changed),
            _ => Err(unexpected()),
        }
    }
}
