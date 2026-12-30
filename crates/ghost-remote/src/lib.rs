//! Remote sessions: a paired browser or a linked bot reaching the chats on this desktop.
//!
//! The desktop keeps one outbound WebSocket to a relay and opens no port. A browser pairs once
//! with a link, then every message between it and the desktop is sealed end to end
//! ([`crypto`]); the relay forwards what it cannot read. A bot speaks MCP to the relay, which
//! turns each tool call into one request here ([`bot`]); it signs in at the relay, and the person says
//! yes to it here ([`card`]). Ghost for iPhone is told what needs it
//! through Apple, sealed here for the phone ([`push`]). See `docs/remote-sessions.md`.

mod acp;
pub mod backend;
pub mod books;
pub mod bot;
mod brief;
pub mod callback;
pub mod card;
pub mod command;
pub mod crypto;
pub mod host;
pub mod loose;
mod place;
pub mod plan;
pub mod push;
pub mod registry;
pub mod relay;
pub mod render;
pub mod signals;
pub mod webpush;
pub mod wire;

pub use backend::{
    Action, Asked, Backend, BackendError, BoxFuture, BranchChanges, ChatFacts, ChatOptions, Choice,
    Diff, Frames, ImagePreview, LocalDay, Outcome, PersonCard, Picture, PictureOf, PrChecks,
    PrNote, PreparedImage, PullRequest, Statuses, TaskChat,
};
pub use books::Books;
pub use callback::{Callback, CallbackEvent, CallbackKind, Delivery, Part, Sent};
pub use host::{Config, Service};
pub use registry::RegistryError;
pub use signals::Postbox;
pub use wire::{Look, Overview, RemoteAgent, THEME};
