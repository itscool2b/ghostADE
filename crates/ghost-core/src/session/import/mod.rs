//! Old chats from the agents' own histories (docs/chat-import.md).
mod folders;
pub(super) mod homes;
mod job;
pub(super) mod lines;
pub(super) mod list;
mod make;
mod tools;

pub(crate) use job::Import;

#[cfg(test)]
pub(super) mod made_up;
#[cfg(test)]
mod tests;
