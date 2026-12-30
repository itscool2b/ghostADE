//! How a program on this computer finds the running Ghost and speaks with it.
//!
//! Ghost listens on loopback, at a port and with a key that are new each run and stand in
//! `door.json` in its data folder, readable by its person's account only. Whoever wants something
//! says which link it comes through (a bot's, or the `ghost` command's own), and Ghost checks that
//! link's rights on every call (`crates/ghost-remote`, "the door"). This crate holds what both ends
//! and every caller share, once:
//!
//! - [`place`]: which folder is Ghost's data folder;
//! - [`proof`]: how each end shows the other that it read the key;
//! - [`client`]: one request to the door and its answer, or a conversation;
//! - [`link`]: a link's file, which holds the address that works like a password;
//! - [`tools`]: the tools a link has, as it is told them.
//!
//! It has no runtime and few dependencies: the `ghost` command is a program of its own on Windows
//! and is started for every word a person types.

pub mod client;
pub mod link;
pub mod mcp;
pub mod place;
pub mod proof;
pub mod tools;

pub use client::{Door, Talk, Unreached};
