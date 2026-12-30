//! Operations on existing resources. The target is always an id in the bound profile.
//! In particular there is no command, file path or terminal id for a caller to supply.

use super::{Answer, arguments};
use crate::backend::Backend;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Run {
    #[default]
    Status,
    Start,
    Stop,
}

pub enum Notes {
    List,
    Read(String),
    Save {
        name: String,
        description: String,
        revision: Option<String>,
        markdown: String,
    },
}

pub enum Page {
    Open(String),
    Click(i32, i32),
    Type(String),
    Press(String),
    Scroll(i32, i32),
}

pub enum Device {
    Tap(i32, i32),
    Type(String),
}

pub enum Resource {
    Page(Page),
    Device(Device),
    Run(Run),
    Move { project: String, folder: String },
    Notes(Notes),
}

impl Resource {
    pub(super) fn acts(&self) -> bool {
        !matches!(
            self,
            Self::Run(Run::Status) | Self::Notes(Notes::List | Notes::Read(_))
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    chat: String,
    #[serde(default)]
    action: Run,
}

pub(super) async fn run(backend: &Arc<dyn Backend>, args: &Value) -> Result<Answer, Answer> {
    let Request { chat, action } = arguments(args)?;
    super::find(&backend.overview().await?, &chat)?;
    let done = backend
        .bot_resource(&chat, Resource::Run(action), None)
        .await?;
    Ok(Answer::ok(done).about(&chat, action != Run::Status))
}

pub(super) async fn move_to(backend: &Arc<dyn Backend>, args: &Value) -> Result<Answer, Answer> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Move {
        chat: String,
        project: String,
        folder: String,
    }
    let Move {
        chat,
        project,
        folder,
    } = arguments(args).map_err(|_| {
        Answer::failed("Move a chat with just chat, project and folder. Use the ids from projects.")
    })?;
    super::find(&backend.overview().await?, &chat)?;
    let done = backend
        .bot_resource(&chat, Resource::Move { project, folder }, None)
        .await?;
    Ok(Answer::ok(done).about(&chat, true))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Memory {
    project: String,
    #[serde(default)]
    list: bool,
    note: Option<String>,
    markdown: Option<String>,
    description: Option<String>,
    revision: Option<String>,
}

fn note_request(args: &Value) -> Result<(String, Notes), Answer> {
    let Memory {
        project,
        list,
        note,
        markdown,
        description,
        revision,
    } = arguments(args)?;
    let note = match (list, note, markdown, description, revision) {
        (true, None, None, None, None) => Notes::List,
        (false, Some(name), None, None, None) if !name.trim().is_empty() => Notes::Read(name),
        (false, Some(name), Some(markdown), Some(description), Some(revision))
            if !name.trim().is_empty()
                && !markdown.trim().is_empty()
                && !description.trim().is_empty()
                && !revision.trim().is_empty() =>
        {
            if markdown.len() > 16 * 1024 || description.chars().count() > 120 {
                return Err(Answer::failed(
                    "A note holds 16 KiB and its description has at most 120 characters.",
                ));
            }
            Notes::Save {
                name,
                markdown,
                description,
                revision: (revision != "new").then_some(revision),
            }
        }
        _ => {
            return Err(Answer::failed(
                "Use list true, note by name, or note with description, markdown and its revision. Use revision new to add a note.",
            ));
        }
    };
    Ok((project, note))
}

pub(super) async fn notes(backend: &Arc<dyn Backend>, args: &Value) -> Result<Answer, Answer> {
    let (project, note) = note_request(args)?;
    let done = backend
        .bot_resource(&project, Resource::Notes(note), None)
        .await?;
    Ok(Answer::ok(done))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_saved_run_takes_no_command_or_terminal() {
        assert_eq!(
            arguments::<Request>(&json!({"chat":"c"})).unwrap().action,
            Run::Status
        );
        for bad in [
            json!({"chat":"c","command":"cmd"}),
            json!({"chat":"c","action":"stop","terminal":"t1"}),
            json!({"chat":"c","action":"spawn"}),
        ] {
            assert!(arguments::<Request>(&bad).is_err());
        }
    }

    #[test]
    fn listing_never_writes_and_every_note_save_compares_a_revision() {
        let mut add = json!({"project":"p","note":"setup","description":"Before building","markdown":"Use the lockfile."});
        assert!(note_request(&add).is_err());
        add["revision"] = json!("new");
        assert!(matches!(
            note_request(&add),
            Ok((_, Notes::Save { revision: None, .. }))
        ));
        add["revision"] = json!("r1");
        assert!(matches!(note_request(&add),Ok((_,Notes::Save{revision:Some(r),..})) if r=="r1"));
        add["list"] = json!(true);
        assert!(note_request(&add).is_err());
        add["list"] = json!(false);
        add["markdown"] = json!(" ");
        assert!(note_request(&add).is_err());
        assert!(note_request(&json!({"project":"p","note":"n","delete":true})).is_err());
    }
}
