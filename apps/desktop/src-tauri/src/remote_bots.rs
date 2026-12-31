//! Desktop error mapping for shared remote bot operations.

use std::sync::Arc;

use ghost_core::session::{SessionError, SessionManager};
use ghost_remote::{BackendError, Books};

pub use ghost_host::bots::{ask, control, find_code, send};

fn failed(error: SessionError) -> BackendError {
    crate::remote::failed(error.into())
}

pub fn books(chats: &SessionManager) -> Arc<dyn Books> {
    ghost_host::bots::books(chats, failed)
}

pub fn postbox(chats: &SessionManager) -> Arc<dyn ghost_remote::Postbox> {
    ghost_host::bots::postbox(chats, failed)
}

#[cfg(test)]
mod tests;
