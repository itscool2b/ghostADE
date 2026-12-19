//! Text-only imports. Read in memory, never unpack files, visit links, run scripts or use OCR.
//! Reject unsupported documents and excessive expansion instead of sending a partial attachment.
use super::{Cursor, MAX_TEXT, Read, SessionError, invalid};
use quick_xml::{Reader, events::Event};
use regex::bytes::Regex;

const MAX_EXPANDED: usize = 4 * 1024 * 1024;

fn large() -> SessionError {
    invalid("This document has too much content. Attach a shorter excerpt (up to 256 KiB of text).")
}

fn unreadable() -> SessionError {
    invalid("Ghost could not read this document. Export its text or paste the relevant pages.")
}

fn bounded(reader: impl Read, left: usize) -> Result<Vec<u8>, SessionError> {
    let mut bytes = Vec::new();
    reader
        .take(left as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| unreadable())?;
    if bytes.len() > left {
        return Err(large());
    }
    Ok(bytes)
}

pub(super) fn extract(extension: &str, bytes: &[u8]) -> Result<String, SessionError> {
    let text = if extension == "docx" {
        docx(bytes)?
    } else {
        pdf(bytes)?
    };
    if text.len() > MAX_TEXT {
        return Err(large());
    }
    if text.trim().is_empty() || text.contains('\0') {
        return Err(invalid(
            "No readable text found. Paste the text or attach screenshots of the pages.",
        ));
    }
    Ok(text.trim().to_owned())
}

fn docx(bytes: &[u8]) -> Result<String, SessionError> {
    // Limit archive directory entries before allowing the ZIP reader to index them.
    if bytes
        .windows(4)
        .filter(|w| *w == b"PK\x01\x02")
        .nth(4096)
        .is_some()
    {
        return Err(large());
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| unreadable())?;
    let file = archive
        .by_name("word/document.xml")
        .map_err(|_| unreadable())?;
    let xml = bounded(file, MAX_EXPANDED)?;
    let mut reader = Reader::from_str(std::str::from_utf8(&xml).map_err(|_| unreadable())?);
    let mut text = String::new();
    let mut depth = 0usize;
    let mut body = false;
    let mut in_text = false;
    loop {
        match reader.read_event().map_err(|_| unreadable())? {
            Event::DocType(_) => return Err(unreadable()),
            Event::Start(e) => {
                depth += 1;
                if depth > 128 {
                    return Err(large());
                }
                match e.local_name().as_ref() {
                    "body" => body = true,
                    "t" if body => in_text = true,
                    _ => {}
                }
            }
            Event::Text(chunk) if in_text => text.push_str(&chunk),
            Event::CData(chunk) if in_text => text.push_str(&chunk),
            Event::GeneralRef(reference) if in_text => {
                if let Some(ch) = reference.resolve_char_ref().map_err(|_| unreadable())? {
                    text.push(ch);
                } else {
                    text.push_str(
                        quick_xml::escape::resolve_predefined_entity(&reference)
                            .ok_or_else(unreadable)?,
                    );
                }
            }
            Event::Empty(e) if body => match e.local_name().as_ref() {
                "br" | "cr" => text.push('\n'),
                "tab" => text.push('\t'),
                _ => {}
            },
            Event::End(e) => {
                depth = depth.checked_sub(1).ok_or_else(unreadable)?;
                match e.local_name().as_ref() {
                    "body" => body = false,
                    "t" => in_text = false,
                    "p" if body => text.push('\n'),
                    _ => {}
                }
            }
            Event::Eof if depth == 0 => break,
            Event::Eof => return Err(unreadable()),
            _ => {}
        }
        if text.len() > MAX_TEXT {
            return Err(large());
        }
    }
    Ok(text)
}

fn pattern(source: &str) -> Result<Regex, SessionError> {
    Regex::new(source).map_err(|_| unreadable())
}

/// A narrow PDF subset: direct page content references and plain or Flate-compressed streams.
/// Do not search arbitrary object text, attachments, image streams, forms or metadata for prose.
fn pdf(bytes: &[u8]) -> Result<String, SessionError> {
    if !bytes.starts_with(b"%PDF-") || !bytes.windows(5).any(|w| w == b"%%EOF") {
        return Err(unreadable());
    }
    if bytes.windows(8).any(|w| w == b"/Encrypt") {
        return Err(invalid(
            "This PDF is protected. Export an unlocked copy or paste its text.",
        ));
    }
    let object = pattern(r"(?-u)\b([0-9]{1,10})\s+0\s+obj\b")?;
    let end = pattern(r"(?-u)\bendobj\b")?;
    let page = pattern(r"(?-u)/Type\s*/Page\b")?;
    let contents = pattern(r"(?-u)/Contents\s*(\[[^\]]*\]|[0-9]+\s+0\s+R\b)")?;
    let reference = pattern(r"(?-u)([0-9]+)\s+0\s+R\b")?;
    let stream = pattern(r"(?-u)\bstream(?:\r\n?|\n)")?;
    let mut streams = std::collections::HashMap::new();
    let mut pages = Vec::new();
    let mut rest = bytes;
    let mut count = 0;
    while let Some(header) = object.captures(rest) {
        count += 1;
        if count > 16384 {
            return Err(large());
        }
        let body = &rest[header.get(0).ok_or_else(unreadable)?.end()..];
        let stop = end.find(body).ok_or_else(unreadable)?;
        rest = &body[stop.end()..];
        let body = &body[..stop.start()];
        if let Some(start) = stream.find(body) {
            let key = header.get(1).ok_or_else(unreadable)?.as_bytes();
            streams.insert(key, (&body[..start.start()], &body[start.end()..]));
        } else if page.is_match(body)
            && let Some(list) = contents.captures(body)
        {
            for entry in reference.captures_iter(list.get(1).ok_or_else(unreadable)?.as_bytes()) {
                if pages.len() >= 1024 {
                    return Err(large());
                }
                pages.push(entry.get(1).ok_or_else(unreadable)?.as_bytes());
            }
        }
    }
    let filter = pattern(r"(?-u)/Filter\s*(?:/FlateDecode\b|\[\s*/FlateDecode\s*\])")?;
    let tokens = pattern(
        r"(?-u)%[^\r\n]*|\((?:\\[\s\S]|[^()\\])*\)|<[0-9a-fA-F\s]+>|[^\s()<>\[\]%]+|[\[\]]",
    )?;
    let mut text = String::new();
    let mut left = MAX_EXPANDED;
    let mut input_left = bytes.len();
    for id in pages {
        let (dictionary, data) = streams.get(id).copied().ok_or_else(unreadable)?;
        input_left = input_left
            .checked_sub(dictionary.len() + data.len())
            .ok_or_else(large)?;
        let data = data
            .trim_ascii_end()
            .strip_suffix(b"endstream")
            .ok_or_else(unreadable)?;
        let block = if filter.is_match(dictionary) {
            bounded(flate2::read::ZlibDecoder::new(data), left)?
        } else if dictionary.windows(7).any(|s| s == b"/Filter") {
            return Err(unreadable());
        } else {
            bounded(data, left)?
        };
        left -= block.len();
        read_operators(&block, &tokens, &mut text)?;
    }
    Ok(text)
}

/// Only text-showing operators inside a text object contribute. Avoid guessing at custom glyph IDs.
fn read_operators(block: &[u8], tokens: &Regex, text: &mut String) -> Result<(), SessionError> {
    let mut active = false;
    let mut array = false;
    let mut pending = String::new();
    for token in tokens.find_iter(block).map(|m| m.as_bytes()) {
        match token {
            b"BT" => active = true,
            b"ET" => {
                active = false;
                text.push('\n');
            }
            _ if !active || token.starts_with(b"%") => continue,
            b"[" => array = true,
            b"]" => array = false,
            b"Tj" | b"TJ" | b"'" | b"\"" => {
                if matches!(token, b"'" | b"\"") {
                    text.push('\n');
                }
                text.push_str(&pending);
                pending.clear();
            }
            b"Td" | b"TD" | b"T*" | b"Tm" => {
                if !text.ends_with('\n') {
                    text.push('\n');
                }
            }
            [b'(', ..] | [b'<', ..] => {
                let bytes = pdf_string(token)?;
                if let Some(data) = bytes.strip_prefix(b"\xfe\xff") {
                    if !data.len().is_multiple_of(2) {
                        return Err(unreadable());
                    }
                    let units = data
                        .chunks_exact(2)
                        .map(|s| u16::from_be_bytes([s[0], s[1]]));
                    for ch in char::decode_utf16(units) {
                        pending.push(ch.map_err(|_| unreadable())?);
                    }
                } else {
                    let value = std::str::from_utf8(&bytes).map_err(|_| unreadable())?;
                    if value.chars().any(|c| c.is_control() && !c.is_whitespace()) {
                        return Err(unreadable());
                    }
                    pending.push_str(value);
                }
            }
            _ if array => {
                if std::str::from_utf8(token)
                    .ok()
                    .and_then(|s| s.parse::<f32>().ok())
                    .is_some_and(|n| n < -120.0)
                {
                    pending.push(' ');
                }
            }
            _ => pending.clear(),
        }
        if text.len() + pending.len() > MAX_TEXT {
            return Err(large());
        }
    }
    Ok(())
}

fn pdf_string(token: &[u8]) -> Result<Vec<u8>, SessionError> {
    let mut out = Vec::new();
    let inner = &token[1..token.len() - 1];
    if token[0] == b'<' {
        let mut digits = inner.iter().filter(|b| !b.is_ascii_whitespace());
        while let Some(&a) = digits.next() {
            let b = digits.next().copied().unwrap_or(b'0');
            let hex = |v: u8| (v as char).to_digit(16).ok_or_else(unreadable);
            out.push((hex(a)? * 16 + hex(b)?) as u8);
        }
    } else {
        let mut chars = inner.iter().copied().peekable();
        while let Some(ch) = chars.next() {
            if ch != b'\\' {
                out.push(ch);
                continue;
            }
            match chars.next().ok_or_else(unreadable)? {
                b'n' | b'r' => out.push(b'\n'),
                b't' => out.push(b'\t'),
                b'\n' => {}
                b'\r' => {
                    chars.next_if_eq(&b'\n');
                }
                d @ b'0'..=b'7' => {
                    let mut byte = d - b'0';
                    for _ in 0..2 {
                        if let Some(v) = chars.next_if(|v| matches!(v, b'0'..=b'7')) {
                            byte = (byte << 3) | (v - b'0');
                        }
                    }
                    out.push(byte);
                }
                d => out.push(d),
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    fn word(xml: &str) -> Vec<u8> {
        let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body) in [
            ("word/document.xml", xml),
            ("word/comments.xml", "private comment"),
        ] {
            archive
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            archive.write_all(body.as_bytes()).unwrap();
        }
        archive.finish().unwrap().into_inner()
    }

    #[test]
    fn docx_reads_only_paragraphs_and_rejects_entities_and_large_text() {
        let body = |s: &str| {
            word(&format!(
                "<w:document><w:body><w:p><w:t>{s}</w:t></w:p></w:body></w:document>"
            ))
        };
        assert_eq!(
            extract("docx", &body("A &amp; B</w:t><w:br/><w:t>&#65;")).unwrap(),
            "A & B\nA"
        );
        assert!(extract("docx", &body("&external;")).is_err());
        assert!(extract("docx", &body(&"a".repeat(MAX_TEXT + 1))).is_err());
        assert!(extract("docx", &body(&"a".repeat(MAX_EXPANDED))).is_err());
        assert!(extract("docx", b"bad").is_err());
    }

    fn page(data: &[u8], filter: &str) -> Vec<u8> {
        let mut pdf = format!(
            "%PDF-1.4\n1 0 obj <</Type/Page/Contents 2 0 R>> endobj\n2 0 obj <<{filter}>> stream\n"
        )
        .into_bytes();
        pdf.extend_from_slice(data);
        pdf.extend_from_slice(b"\nendstream\nendobj\n3 0 obj <<>> stream\nBT (unrelated) Tj ET\nendstream\nendobj\n%%EOF");
        pdf
    }

    #[test]
    fn reads_plain_and_flate_page_strings_only() {
        let words = br"BT (One \(day\)) Tj T* [(Hello) -250 <776F726C64>] TJ ET";
        let compressed = |bytes: &[u8]| {
            let mut writer =
                flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
            writer.write_all(bytes).unwrap();
            writer.finish().unwrap()
        };
        for pdf in [
            page(words, ""),
            page(&compressed(words), "/Filter/FlateDecode"),
        ] {
            assert_eq!(extract("pdf", &pdf).unwrap(), "One (day)\nHello world");
        }
        assert!(extract("pdf", &page(words, "/Encrypt")).is_err());
        assert!(extract("pdf", &page(b"q /Im0 Do Q", "")).is_err());
        assert!(
            extract(
                "pdf",
                &page(
                    &compressed(&vec![0; MAX_EXPANDED + 1]),
                    "/Filter/FlateDecode"
                )
            )
            .is_err()
        );
    }
}
