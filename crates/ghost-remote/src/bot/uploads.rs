//! Linked assistants send bytes. Never resolve a URL, a local path or an attachment id
//! supplied by the caller. The computer checks the file contents again with the composer.
use super::Answer;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;

const TOTAL: usize = 1024 * 1024;
const LARGE: &str = "Attach at most eight files totalling 1 MiB or less.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct File {
    name: String,
    #[serde(rename = "type")]
    mime: String,
    base64: String,
}

fn readable(name: &str) -> bool {
    !matches!(name.trim(), "" | "." | "..")
        && name.trim() == name
        && name.len() <= 255
        && !name
            .chars()
            .any(|c| c.is_control() || r#"/\:*?"<>|"#.contains(c))
}

fn content_type(mime: &str, bytes: &[u8]) -> bool {
    let mime = mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if mime.is_empty() || mime.len() > 127 || mime.chars().any(char::is_control) {
        return false;
    }
    match mime.as_str() {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => {
            bytes.starts_with(b"PK\x03\x04")
        }
        "application/octet-stream" => true,
        "application/json" | "application/xml" | "application/javascript" => {
            std::str::from_utf8(bytes).is_ok()
        }
        other => {
            other.starts_with("text/") && other.len() > 5 && std::str::from_utf8(bytes).is_ok()
        }
    }
}

pub(super) type Upload = (String, Vec<u8>);

pub(super) fn decode(files: Vec<File>) -> Result<Vec<Upload>, Answer> {
    if files.len() > 8 {
        return Err(Answer::failed(LARGE));
    }
    let mut left = TOTAL;
    let mut result = Vec::with_capacity(files.len());
    for File { name, mime, base64 } in files {
        if !readable(&name) {
            return Err(Answer::failed("Give a file name without a path."));
        }
        if base64.len() > left.div_ceil(3) * 4 {
            return Err(Answer::failed(LARGE));
        }
        let bytes = STANDARD
            .decode(base64)
            .map_err(|_| Answer::failed("Give base64 file contents, never an address."))?;
        left = left
            .checked_sub(bytes.len())
            .ok_or_else(|| Answer::failed(LARGE))?;
        if bytes.is_empty() || !content_type(&mime, &bytes) {
            return Err(Answer::failed(
                "Use a PNG, JPEG, WebP, GIF, PDF, DOCX or UTF-8 text file with its correct type.",
            ));
        }
        result.push((name, bytes));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn size_is_counted_after_decoding_including_every_file_and_the_last_byte() {
        let file = |n: usize| File {
            name: "a.bin".into(),
            mime: "application/octet-stream".into(),
            base64: STANDARD.encode(vec![7; n]),
        };
        assert!(decode(vec![file(TOTAL)]).is_ok());
        assert!(decode(vec![file(TOTAL + 1)]).is_err());
        assert!(decode(vec![file(1), file(TOTAL)]).is_err());
        assert!(decode((0..9).map(|_| file(1)).collect()).is_err());
        assert!(!content_type("image/png", b"not a picture"));
        assert!(!content_type("text/plain", b"\xff"));
        for bad in ["", "../a", r"..\a", "C:a", "a\n", "/tmp/file"] {
            assert!(!readable(bad));
        }
    }
}
