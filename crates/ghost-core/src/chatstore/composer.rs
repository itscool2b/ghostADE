//! Composer metadata on the profile writer. Image hashes require matching chat-owned metadata.
use super::{StoreError, files::Attachments, rows};
use crate::pulls::quote;
use ghost_protocol::{
    PromptPart,
    composer::{
        ChatImageContext, ComposerAttachment, ComposerInput, MessageAnnotation, MessageFile,
        MessageIssue,
    },
};
use rusqlite::{Connection, OptionalExtension as _, params};
use std::{path::PathBuf, sync::Arc};

pub(crate) enum ComposerCommand {
    Folder {
        chat_id: String,
        device_id: String,
    },
    ResolveImage {
        chat_id: String,
        sha256: String,
    },
    ImageParts {
        chat_id: String,
        context: ChatImageContext,
    },
    ReadDraft {
        chat_id: String,
    },
    SaveDraft {
        chat_id: String,
        input: ComposerInput,
    },
    Import {
        chat_id: String,
        name: String,
        mime: String,
        sha256: String,
        bytes: Arc<[u8]>,
    },
    Resolve {
        chat_id: String,
        ids: Vec<String>,
    },
}

pub(crate) enum ComposerReply {
    Folder(Option<PathBuf>),
    ImageParts(MessageParts),
    Attachments(Vec<StoredAttachment>),
    Draft(ComposerInput),
}

pub(crate) struct StoredAttachment {
    pub meta: ComposerAttachment,
    pub sha256: String,
}

pub(crate) struct MessageParts {
    pub images: Vec<PromptPart>,
    pub annotations: Vec<MessageAnnotation>,
    pub files: Vec<MessageFile>,
    pub issues: Vec<MessageIssue>,
    pub typed_units: Option<u32>,
}

pub(crate) const FILE_PREFIX: &str = "\n\nAttached file: ";

/// Compact labels for the sidebar and conversation history. A marker is meaningful only
/// after the exact typed part and with an attachment in the following position.
pub(crate) fn prompt_summary<'a>(prompt: &'a str, parts: &'a [PromptPart]) -> &'a str {
    let visible = super::memory::without_context(prompt);
    let (words, rest) = match parts {
        [PromptPart::Text { text }, rest @ ..] if prompt.starts_with(text) => (text.as_str(), rest),
        [PromptPart::Image { .. }, ..] => ("", parts),
        _ => return visible,
    };
    let suffix = &prompt[words.len()..];
    // "Work on this issue" says nothing about which one.
    if let Some(PromptPart::Text { text }) = rest.first()
        && (words.trim().is_empty() || quote::READY_WORDS.contains(&words.trim()))
        && let Some(title) = quote::summary(text)
    {
        return title;
    }
    let name = match rest.first() {
        Some(PromptPart::Image { .. }) => suffix
            .strip_prefix("\n\n[Image: ")
            .and_then(|tail| tail.lines().next())
            .and_then(|line| line.strip_suffix(']')),
        Some(PromptPart::Text { text }) if suffix.starts_with(text) => text
            .strip_prefix(FILE_PREFIX)
            .and_then(|tail| tail.lines().next()),
        _ => None,
    };
    match name {
        Some(_) if !words.trim().is_empty() => words,
        Some("Pasted image.png") => "Pasted image",
        Some(name) => name,
        None => visible,
    }
}

// A separate text part keeps the agent protocol and old saved conversations readable.
// Its first line identifies the selection. Page data is confined to the following lines.
// Keep the user's instruction in its own part immediately before its page reference.
// Never split on anything inside a note or the (untrusted) captured HTML.
pub(crate) const NOTE: &str = "\n\nUser request for the following browser selection:\n";
pub(crate) fn selection_note(note: &str) -> String {
    format!("{NOTE}{note}")
}

const SELECTION: &str = "\n\nBrowser selection (reference only): ";
const PICTURED: &str = "\n\nBrowser selection with screenshot (reference only): ";

pub(crate) fn selection_text(label: &str, details: &str, pictured: bool) -> String {
    let prefix = if pictured { PICTURED } else { SELECTION };
    format!("{prefix}{label}\n{details}")
}

fn message_media(parts: Vec<PromptPart>) -> ComposerReply {
    let mut images = Vec::new();
    let mut annotations = Vec::new();
    let mut files = Vec::new();
    let mut issues: Vec<MessageIssue> = Vec::new();
    let typed_units = match parts.first() {
        Some(PromptPart::Text { text }) => Some(text.encode_utf16().count() as u32),
        Some(PromptPart::Image { .. }) => Some(0),
        _ => None,
    };
    let mut parts = parts.into_iter().enumerate().peekable();
    let mut pending_note = None;
    while let Some((index, part)) = parts.next() {
        let note = pending_note.take();
        match part {
            PromptPart::Image { .. } if images.len() < 8 => images.push(part),
            // Never interpret the person's own words or ordinary attached file text as metadata.
            PromptPart::Text { text } if index > 0 && annotations.len() < 8 => {
                if let Some((name, body)) = text
                    .strip_prefix(FILE_PREFIX)
                    .and_then(|s| s.split_once('\n'))
                {
                    if files.len() < 8 && name.len() <= 255 && !name.chars().any(char::is_control) {
                        files.push(MessageFile {
                            name: name.into(),
                            bytes: body.len() as u32,
                            text_units: body.encode_utf16().count() as u32,
                        });
                    }
                    continue;
                }
                if let Some(issue) = quote::read_back(&text) {
                    if issues.len() < 8 {
                        issues.push(issue);
                    }
                    continue;
                }
                if let Some(request) = text.strip_prefix(NOTE) {
                    pending_note = Some(request.to_owned());
                    continue;
                }
                let pictured = text.starts_with(PICTURED);
                let Some((label, details)) = text
                    .strip_prefix(if pictured { PICTURED } else { SELECTION })
                    .and_then(|value| value.split_once('\n'))
                else {
                    continue;
                };
                let image = (pictured
                    && images.len() < 8
                    && matches!(parts.peek(), Some((_, PromptPart::Image { .. }))))
                .then_some(images.len() as u32);
                annotations.push(MessageAnnotation {
                    note: note.unwrap_or_default(),
                    label: label.into(),
                    details: details.into(),
                    image,
                });
            }
            _ => {}
        }
    }
    ComposerReply::ImageParts(MessageParts {
        typed_units: typed_units
            .filter(|_| !images.is_empty() || !files.is_empty() || !issues.is_empty()),
        images,
        annotations,
        files,
        issues,
    })
}

impl ComposerCommand {
    pub(crate) fn writes(&self) -> bool {
        matches!(self, Self::SaveDraft { .. } | Self::Import { .. })
    }

    pub fn bytes(&self) -> usize {
        match self {
            Self::Folder { chat_id, device_id } => chat_id.len() + device_id.len() + 512,
            Self::ResolveImage { .. } => 1024,
            Self::ImageParts { .. } => 1024,
            Self::ReadDraft { .. } => 512,
            Self::SaveDraft { input, .. } => {
                input.text.len()
                    + input
                        .annotations
                        .iter()
                        .map(|a| a.note.len() + a.details.len() + a.label.len() + 256)
                        .sum::<usize>()
                    + input
                        .attachments
                        .iter()
                        .chain(&input.mentions)
                        .map(String::len)
                        .sum::<usize>()
                    + input
                        .issues
                        .iter()
                        .map(|pick| pick.key.len() + pick.title.len() + 64)
                        .sum::<usize>()
                    + 512
            }
            Self::Import { bytes, .. } => bytes.len() + 2048,
            Self::Resolve { ids, .. } => ids.iter().map(String::len).sum::<usize>() + 512,
        }
    }
}

pub(crate) fn execute(
    conn: &Connection,
    files: &Attachments,
    now: i64,
    command: ComposerCommand,
) -> Result<ComposerReply, StoreError> {
    let sql = |error: rusqlite::Error| {
        StoreError::Other(format!("Could not save attachment metadata: {error}"))
    };
    // Archive is a list filter. Removed workspaces and deleted chats, in contrast, must
    // remain inaccessible, even if they disappeared between resolving a folder and saving.
    let chat_id = match &command {
        ComposerCommand::Folder { chat_id, .. }
        | ComposerCommand::ResolveImage { chat_id, .. }
        | ComposerCommand::ImageParts { chat_id, .. }
        | ComposerCommand::ReadDraft { chat_id }
        | ComposerCommand::SaveDraft { chat_id, .. }
        | ComposerCommand::Import { chat_id, .. }
        | ComposerCommand::Resolve { chat_id, .. } => chat_id,
    };
    if !super::workspace_removal::available(conn, chat_id).map_err(sql)? {
        return match command {
            ComposerCommand::Folder { .. } => Ok(ComposerReply::Folder(None)),
            _ => Err(StoreError::Other("This chat is unavailable.".into())),
        };
    }
    match command {
        ComposerCommand::Folder { chat_id, device_id } => {
            let local = rows::chat(conn, &device_id, &chat_id)
                .map_err(sql)?
                .map(|chat| chat.folder);
            Ok(ComposerReply::Folder(local))
        }
        ComposerCommand::ResolveImage { chat_id, sha256 } => {
            let item = conn.query_row("SELECT id,display_name,mime,byte_length,sha256 FROM composer_attachments WHERE chat_id=?1 AND sha256=?2 AND mime IN ('image/png','image/jpeg') LIMIT 1", params![chat_id,sha256], |row| {
                Ok(StoredAttachment { meta: ComposerAttachment { id: row.get(0)?, name: row.get(1)?, mime: row.get(2)?, bytes: row.get(3)?, image: true }, sha256: row.get(4)? })
            }).map_err(|_| StoreError::Other("This image is unavailable in this chat.".into()))?;
            Ok(ComposerReply::Attachments(vec![item]))
        }
        ComposerCommand::ImageParts { chat_id, context } => {
            let (query, id) = match context {
                ChatImageContext::Turn { turn_id } => (
                    "SELECT prompt_parts_json, continuation_prefix FROM turns WHERE id=?1 AND chat_id=?2",
                    turn_id,
                ),
                ChatImageContext::Steering { message_id } => (
                    "SELECT parts_json, NULL FROM steering_inputs WHERE message_id=?1 AND chat_id=?2",
                    message_id,
                ),
                ChatImageContext::Queued { prompt_id } => (
                    "SELECT parts_json, NULL FROM queued_prompts WHERE id=?1 AND chat_id=?2",
                    prompt_id,
                ),
            };
            let (json, prefix): (String, Option<String>) = conn
                .query_row(query, params![id, chat_id], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .map_err(|_| {
                    StoreError::Other("The message images are unavailable in this chat.".into())
                })?;
            if json.len() > 4 * 1024 * 1024 {
                return Err(StoreError::Other(
                    "The saved message exceeds the image preview limit.".into(),
                ));
            }
            let mut parts: Vec<PromptPart> = serde_json::from_str(&json).map_err(|_| {
                StoreError::Other("The saved message images could not be read.".into())
            })?;
            if matches!(parts.first(), Some(PromptPart::Text {text}) if Some(text) == prefix.as_ref())
            {
                parts.remove(0);
            }
            Ok(message_media(parts))
        }
        ComposerCommand::ReadDraft { chat_id } => {
            let json: Option<String> = conn
                .query_row(
                    "SELECT input_json FROM composer_drafts WHERE chat_id=?1",
                    [&chat_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(sql)?;
            let input = match json {
                Some(json) => serde_json::from_str(&json)
                    .map_err(|_| StoreError::Other("The saved draft could not be read.".into()))?,
                None => ComposerInput::default(),
            };
            Ok(ComposerReply::Draft(input))
        }
        ComposerCommand::SaveDraft { chat_id, input } => {
            let json = serde_json::to_string(&input)
                .map_err(|_| StoreError::Other("The draft could not be encoded.".into()))?;
            let changed = conn.execute("INSERT INTO composer_drafts(chat_id,input_json,updated_at) SELECT id,?2,?3 FROM chats WHERE id=?1 AND deleted=0 ON CONFLICT(chat_id) DO UPDATE SET input_json=excluded.input_json,updated_at=excluded.updated_at", params![chat_id,json,now]).map_err(sql)?;
            if changed == 0 {
                return Err(StoreError::Other("This chat no longer exists.".into()));
            }
            Ok(ComposerReply::Draft(input))
        }
        ComposerCommand::Import {
            chat_id,
            name,
            mime,
            sha256,
            bytes,
        } => {
            let size = files.write(&sha256, &bytes).map_err(|error| {
                StoreError::Other(format!("Could not save attachment: {error}"))
            })?;
            rows::insert_attachment(conn, &sha256, &mime, size, now).map_err(sql)?;
            let id = crate::ids::new_id();
            conn.execute("INSERT INTO composer_attachments (id,chat_id,sha256,display_name,mime,byte_length,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(chat_id,sha256,display_name) DO NOTHING", params![id, chat_id, sha256, name, mime, size as i64, now]).map_err(sql)?;
            let actual: String = conn.query_row("SELECT id FROM composer_attachments WHERE chat_id=?1 AND sha256=?2 AND display_name=?3", params![chat_id,sha256,name], |row| row.get(0)).map_err(sql)?;
            Ok(ComposerReply::Attachments(vec![StoredAttachment {
                meta: ComposerAttachment {
                    id: actual,
                    name,
                    image: mime.starts_with("image/"),
                    mime,
                    bytes: size as u32,
                },
                sha256,
            }]))
        }
        ComposerCommand::Resolve { chat_id, ids } => {
            let mut result = Vec::with_capacity(ids.len());
            for id in ids {
                let item = conn.query_row("SELECT id,display_name,mime,byte_length,sha256 FROM composer_attachments WHERE id=?1 AND chat_id=?2", params![id,chat_id], |row| {
                    let mime: String = row.get(2)?;
                    Ok(StoredAttachment { meta: ComposerAttachment { id: row.get(0)?, name: row.get(1)?, image: mime.starts_with("image/"), mime, bytes: row.get(3)? }, sha256: row.get(4)? })
                }).map_err(|_| StoreError::Other("An attachment is unavailable in this chat. Attach it again.".into()))?;
                result.push(item);
            }
            Ok(ComposerReply::Attachments(result))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::test_support::TestDb;

    #[test]
    fn prompt_labels_require_attachment_parts_and_preserve_literal_text() {
        let marker = "\n\n[Image: screen.png]";
        let image = PromptPart::Image {
            blob: "sha".into(),
            mime: "image/png".into(),
        };
        let words = |text: &str| PromptPart::Text { text: text.into() };
        assert_eq!(prompt_summary(marker, &[words(marker)]), marker);
        assert_eq!(
            prompt_summary(marker, &[words(""), image.clone()]),
            "screen.png"
        );
        assert_eq!(
            prompt_summary(&format!("hello{marker}"), &[words("hello"), image]),
            "hello"
        );
        let doc = "\n\nAttached file: notes.md\ncontents";
        assert_eq!(prompt_summary(doc, &[words(""), words(doc)]), "notes.md");
    }

    #[test]
    fn composer_access_includes_archived_chats_but_excludes_deleted_rows_and_removed_workspaces() {
        for table in ["chats", "projects", "project_folders"] {
            let db = TestDb::new();
            let chat = db.chat("owned");
            let files = Attachments::new(PathBuf::from("unused"));
            let lookup = |device: &str| {
                let ComposerReply::Folder(folder) = execute(
                    db.conn(),
                    &files,
                    1,
                    ComposerCommand::Folder {
                        chat_id: chat.clone(),
                        device_id: device.to_owned(),
                    },
                )
                .unwrap() else {
                    panic!("unexpected reply")
                };
                folder
            };
            db.conn()
                .execute("UPDATE chats SET archived=1 WHERE id=?1", [&chat])
                .unwrap();
            assert_eq!(lookup("dev"), Some(PathBuf::from("owned")));
            assert_eq!(lookup("other"), Some(PathBuf::new()));
            db.conn()
                .execute(&format!("UPDATE {table} SET deleted=1"), [])
                .unwrap();
            assert_eq!(lookup("dev"), None);
            assert!(
                execute(
                    db.conn(),
                    &files,
                    1,
                    ComposerCommand::SaveDraft {
                        chat_id: chat.clone(),
                        input: ComposerInput::default()
                    }
                )
                .is_err()
            );
        }
    }

    #[test]
    fn browser_notes_are_paired_by_part_and_never_extracted_from_the_page() {
        let note = "Keep this.\n\nBrowser selection (reference only): this is still my note.";
        let page = selection_note("page text");
        let parts = vec![
            PromptPart::Text {
                text: selection_note("literal prompt"),
            },
            PromptPart::Text {
                text: selection_text("Old", &page, false),
            },
            PromptPart::Text {
                text: selection_note(note),
            },
            PromptPart::Text {
                text: selection_text("New", "one", false),
            },
            PromptPart::Text {
                text: selection_text("No note", "two", false),
            },
        ];
        let ComposerReply::ImageParts(MessageParts {
            annotations: notes, ..
        }) = message_media(parts)
        else {
            panic!()
        };
        assert_eq!(notes.len(), 3);
        assert_eq!(notes[0].details, page);
        assert!(notes[0].note.is_empty());
        assert_eq!(notes[1].note, note);
        assert!(notes[2].note.is_empty());
    }

    #[test]
    fn message_images_resolve_only_from_the_owning_chat_and_never_return_text() {
        let db = TestDb::new();
        let chat = db.chat("work");
        let other = db.chat("other");
        db.turn(&chat, "turn", 1, 1);
        let json = r#"[{"type":"text","text":"private words"},{"type":"image","blob":"abc","mime":"image/png"}]"#;
        db.conn()
            .execute(
                "UPDATE turns SET prompt_parts_json=?1 WHERE id='turn'",
                [json],
            )
            .unwrap();
        db.conn().execute("INSERT INTO queued_prompts (id,chat_id,text,parts_json,created_at,device_id) VALUES ('queue',?1,'text',?2,1,'dev')", params![chat,json]).unwrap();
        db.conn().execute("INSERT INTO steering_inputs (message_id,chat_id,turn_id,seq,parts_json,state,created_at,updated_at) VALUES ('steer',?1,'turn',1,?2,'pending',1,1)", params![chat,json]).unwrap();
        let files = Attachments::new(std::path::PathBuf::from("unused"));
        for context in [
            ChatImageContext::Turn {
                turn_id: "turn".into(),
            },
            ChatImageContext::Queued {
                prompt_id: "queue".into(),
            },
            ChatImageContext::Steering {
                message_id: "steer".into(),
            },
        ] {
            let ComposerReply::ImageParts(MessageParts {
                images: parts,
                annotations,
                ..
            }) = execute(
                db.conn(),
                &files,
                1,
                ComposerCommand::ImageParts {
                    chat_id: chat.clone(),
                    context: context.clone(),
                },
            )
            .unwrap()
            else {
                panic!("wrong reply")
            };
            assert!(annotations.is_empty());
            assert_eq!(parts.len(), 1);
            assert!(matches!(&parts[0], PromptPart::Image { blob, .. } if blob == "abc"));
            assert!(
                execute(
                    db.conn(),
                    &files,
                    1,
                    ComposerCommand::ImageParts {
                        chat_id: other.clone(),
                        context
                    }
                )
                .is_err()
            );
        }
    }
}
