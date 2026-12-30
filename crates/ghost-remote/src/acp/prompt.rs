//! A program's prompt as a message of a chat: its words, the files it points at by their paths, what
//! it copied into the prompt, and its pictures.

use ghost_door::proof;
use serde_json::Value;

/// The longest message, in bytes, with everything a program copied into it.
const MAX_TEXT: usize = 512 * 1024;
/// As many pictures as the window's message box takes.
const MAX_IMAGES: usize = 10;

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Message {
    pub text: String,
    pub images: Vec<Image>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Image {
    pub bytes: Vec<u8>,
    pub name: String,
    pub mime: String,
}

/// Reads `session/prompt`'s blocks, or says what is wrong with them. A block that cannot be passed
/// on is said and never left out: the agent would answer to something else than was asked.
pub(super) fn read(blocks: &Value) -> Result<Message, String> {
    let blocks = blocks
        .as_array()
        .ok_or("A prompt is a list of content blocks.")?;
    let mut message = Message::default();
    // What was copied into the prompt goes behind the words, each piece under where it is from.
    let mut copied = String::new();
    for block in blocks {
        match block["type"].as_str() {
            Some("text") => {
                let text = block["text"].as_str().ok_or("A text block has no text.")?;
                message.text.push_str(text);
            }
            Some("resource_link") => {
                let uri = block["uri"].as_str().ok_or("A link has no address.")?;
                let place = place(uri);
                let label = ["title", "name"]
                    .iter()
                    .find_map(|key| block[key].as_str().filter(|name| !name.is_empty()));
                message.text.push_str(&match label {
                    Some(label) if label != place => format!("[{label}]({place})"),
                    _ => place,
                });
            }
            Some("resource") => {
                let resource = &block["resource"];
                let from = place(resource["uri"].as_str().unwrap_or("Attached"));
                let text = resource["text"].as_str().ok_or_else(|| {
                    format!("{from} is not text. Ghost takes text and pictures in a prompt.")
                })?;
                let fence = fence(text);
                copied.push_str(&format!("\n\n{from}:\n{fence}\n{text}\n{fence}"));
            }
            Some("image") => message.images.push(image(block, message.images.len() + 1)?),
            Some(other) => {
                return Err(format!(
                    "Ghost takes text, files and pictures in a prompt, not {other}."
                ));
            }
            None => return Err("A content block has no type.".into()),
        }
    }
    message.text.push_str(&copied);
    message.text = message.text.trim().to_owned();
    if message.text.is_empty() && message.images.is_empty() {
        return Err("The prompt is empty.".into());
    }
    if message.text.len() > MAX_TEXT {
        return Err(
            "The prompt is too long. Name the files instead of copying them into it.".into(),
        );
    }
    if message.images.len() > MAX_IMAGES {
        return Err(format!("A prompt takes at most {MAX_IMAGES} pictures."));
    }
    Ok(message)
}

fn image(block: &Value, number: usize) -> Result<Image, String> {
    let mime = block["mimeType"].as_str().unwrap_or_default();
    let ending = match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => return Err("Ghost takes PNG, JPEG, WebP and GIF pictures.".into()),
    };
    let bytes = block["data"]
        .as_str()
        .and_then(proof::decode_picture)
        .filter(|bytes| !bytes.is_empty())
        .ok_or("A picture could not be read.")?;
    Ok(Image {
        bytes,
        name: format!("picture-{number}.{ending}"),
        mime: mime.to_owned(),
    })
}

/// A file on this computer by its path, as agents name files; any other address as it is.
fn place(uri: &str) -> String {
    let file = url::Url::parse(uri)
        .ok()
        .filter(|url| url.scheme() == "file")
        .and_then(|url| url.to_file_path().ok());
    match file {
        Some(path) => path.to_string_lossy().into_owned(),
        None => uri.to_owned(),
    }
}

/// A line that ends no code block inside `text`.
fn fence(text: &str) -> String {
    let mut longest = 0;
    let mut run = 0;
    for letter in text.chars() {
        run = if letter == '`' { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    "`".repeat(longest.max(2) + 1)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn text(blocks: Value) -> String {
        read(&blocks).expect("read").text
    }

    #[test]
    fn words_and_files_stay_where_they_were_said() {
        let file = if cfg!(windows) {
            ("file:///C:/web/src/a%20b.rs", "C:\\web\\src\\a b.rs")
        } else {
            ("file:///web/src/a%20b.rs", "/web/src/a b.rs")
        };
        let said = text(json!([
            { "type": "text", "text": "Look at " },
            { "type": "resource_link", "name": "a b.rs", "uri": file.0 },
            { "type": "text", "text": " and fix it." },
        ]));
        assert_eq!(said, format!("Look at [a b.rs]({}) and fix it.", file.1));
        assert_eq!(
            text(json!([{ "type": "resource_link", "uri": "https://ghost.test/x" }])),
            "https://ghost.test/x"
        );
    }

    #[test]
    fn what_was_copied_in_is_kept_apart_from_the_words() {
        let said = text(json!([
            { "type": "resource", "resource": { "uri": "zed:///selection", "text": "a\n```\nb" } },
            { "type": "text", "text": "Why?" },
        ]));
        assert_eq!(said, "Why?\n\nzed:///selection:\n````\na\n```\nb\n````");
    }

    #[test]
    fn pictures_come_along_by_their_kind() {
        let message = read(&json!([
            { "type": "text", "text": "This page" },
            { "type": "image", "mimeType": "image/png", "data": "aGk=" },
            { "type": "image", "mimeType": "image/jpeg", "data": "aGk=" },
        ]))
        .expect("read");
        let names: Vec<&str> = message.images.iter().map(|one| one.name.as_str()).collect();
        assert_eq!(names, ["picture-1.png", "picture-2.jpg"]);
        assert_eq!(message.images[0].bytes, b"hi");
        assert!(
            read(&json!([{ "type": "image", "mimeType": "image/png", "data": "aGk=" }])).is_ok()
        );
    }

    #[test]
    fn what_cannot_be_passed_on_is_said() {
        for (blocks, why) in [
            (json!("hello"), "list"),
            (json!([]), "empty"),
            (json!([{ "type": "text", "text": "  \n" }]), "empty"),
            (json!([{ "type": "text" }]), "no text"),
            (json!([{ "text": "x" }]), "no type"),
            (
                json!([{ "type": "audio", "mimeType": "audio/wav", "data": "aGk=" }]),
                "not audio",
            ),
            (
                json!([{ "type": "image", "mimeType": "image/svg+xml", "data": "aGk=" }]),
                "PNG",
            ),
            (
                json!([{ "type": "image", "mimeType": "image/png", "data": "no!" }]),
                "could not be read",
            ),
            (
                json!([{ "type": "resource", "resource": { "uri": "x.pdf", "blob": "aGk=" } }]),
                "x.pdf is not text",
            ),
            (
                json!([{ "type": "text", "text": "x".repeat(MAX_TEXT + 1) }]),
                "too long",
            ),
        ] {
            let said = read(&blocks).expect_err("refused");
            assert!(said.contains(why), "{said}");
        }
    }
}
