//! Extensions as the session layer holds them (docs/extensions.md): the service the app gives it,
//! the experiment's switch, and what the chats tell it. No chat waits for an extension, and no
//! extension holds up closing: their programs end when the chats do.

use std::sync::Arc;

use ghost_protocol::{GhostEvent, PromptOrigin, session::ChatStatusUpdate};

use super::{SessionManager, Shared, SinkGone, StatusSink, lock};
use crate::extensions::Extensions;

/// What the list of chats is told, the extensions are told too.
struct Listener(Extensions);

impl StatusSink for Listener {
    fn send(&self, update: &ChatStatusUpdate) -> Result<(), SinkGone> {
        self.0
            .chat_stands(&update.chat_id, update.status, update.needs_attention);
        Ok(())
    }

    fn owner(&self) -> &str {
        "extensions"
    }
}

impl Shared {
    pub(crate) fn extensions(&self) -> Option<Extensions> {
        lock(&self.extensions).clone()
    }

    /// Tells the extensions that a turn began or ended in a chat.
    pub(super) fn tell_extensions(&self, chat_id: &str, event: &GhostEvent) {
        let (GhostEvent::TurnStarted { .. } | GhostEvent::TurnEnded { .. }) = event else {
            return;
        };
        let Some(extensions) = self.extensions() else {
            return;
        };
        match event {
            GhostEvent::TurnStarted { origin, sender, .. } => {
                // Ghost goes on with what the last turn began, so it is still the doing of whoever
                // began that.
                let more = matches!(
                    origin,
                    Some(
                        PromptOrigin::Continuation
                            | PromptOrigin::Check
                            | PromptOrigin::PullRequest
                    )
                );
                extensions.turn_began(chat_id, sender.as_ref().map(|s| s.id.as_str()), more);
            }
            GhostEvent::TurnEnded { stop_reason, .. } => {
                extensions.turn_ended(chat_id, *stop_reason);
            }
            _ => {}
        }
    }
}

impl SessionManager {
    /// Gives the manager the profile's extensions. Without them (tests, the CLI) there are none.
    pub fn set_extensions(&self, extensions: Extensions) {
        let shared = Arc::downgrade(self.shared());
        extensions.gate(move || {
            shared
                .upgrade()
                .is_none_or(|shared| shared.may_begin().is_err())
        });
        self.status_subscribe(Arc::new(Listener(extensions.clone())));
        *lock(&self.shared().extensions) = Some(extensions);
    }

    pub fn extensions(&self) -> Option<Extensions> {
        self.shared().extensions()
    }

    /// The experiment's switch (Settings > Experiments). Off ends every program of an extension
    /// before this returns.
    pub fn set_extensions_on(&self, on: bool) {
        if let Some(extensions) = self.extensions() {
            extensions.switch(on);
        }
    }
}
