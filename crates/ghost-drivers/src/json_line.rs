//! JSON as an agent, a bot or a page's script writes it.

use serde_json::Value;

/// Reads `line`. A program in JavaScript or Python that cuts a text inside an emoji writes the half
/// it keeps as an escape of its own (`\ud83d`), which no Rust string can hold: serde refuses the
/// whole line for it, and with the line a request that waits for its answer. Each such half is read
/// as U+FFFD, which is also what Node.js writes for it to a file.
pub fn read(line: &str) -> serde_json::Result<Value> {
    match serde_json::from_str(line) {
        Err(error) if error.is_syntax() => serde_json::from_slice(&mended(line)),
        other => other,
    }
}

/// `line` with `\ufffd` for each half of a pair (a high unit, then a low one) that stands alone.
fn mended(line: &str) -> Vec<u8> {
    let mut bytes = line.as_bytes().to_vec();
    let mut at = 0;
    while let Some(next) = bytes
        .get(at..)
        .and_then(|rest| rest.iter().position(|byte| *byte == b'\\'))
    {
        at += next;
        at += match (unit(&bytes, at), unit(&bytes, at + 6)) {
            (Some(0xD800..=0xDBFF), Some(0xDC00..=0xDFFF)) => 12,
            (Some(0xD800..=0xDFFF), _) => {
                bytes[at + 2..at + 6].copy_from_slice(b"fffd");
                6
            }
            // Any other escape, with the byte it escapes: `\\ud83d` is a backslash and a word.
            _ => 2,
        };
    }
    bytes
}

/// The UTF-16 unit that a `\uXXXX` at `at` stands for.
fn unit(bytes: &[u8], at: usize) -> Option<u16> {
    let digits = bytes.get(at..at + 6)?.strip_prefix(b"\\u")?;
    u16::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{claude, jsonrpc, pi};
    use serde_json::json;

    #[test]
    fn half_an_emoji_costs_that_half_and_not_the_line() {
        for (written, text) in [
            (r"cut \ud83d", "cut \u{fffd}"),
            (r"\uDE00 the rest", "\u{fffd} the rest"),
            // Python's sign for a byte in a file's name that is not UTF-8.
            (r"caf\udce9.txt", "caf\u{fffd}.txt"),
            (r"\ud83d\ud83d\ude00", "\u{fffd}\u{1f600}"),
            (r"\ude00\ud83d\n", "\u{fffd}\u{fffd}\n"),
            (r"\ud83d\\ude00", "\u{fffd}\\ude00"),
            // A whole one stays, and so does a text that only speaks of one.
            (r"\ud83d\ude00 \\ud83d \ud83d", "\u{1f600} \\ud83d \u{fffd}"),
        ] {
            assert_eq!(
                read(&format!(r#"{{"{written}":["{written}"]}}"#)).expect(written),
                json!({ text: [text] })
            );
        }
        // What is broken otherwise stays broken.
        for line in [
            "",
            r#"{"a":"\ud83d"#,
            r#"{"a":"\ud83d" "b"}"#,
            r#"{"a":"\ud83d\x"}"#,
            r#"{"a":"\u12"}"#,
            r#"{"a" \"#,
        ] {
            assert!(read(line).is_err(), "{line}");
        }
    }

    #[test]
    fn every_driver_reads_such_a_line() {
        let written = r#"{"command":"echo \ud83d"}"#;
        let input = json!({"command":"echo \u{fffd}"});
        assert_eq!(
            claude::wire::parse_line(&format!(
                r#"{{"type":"control_request","request_id":"p1","request":{{"subtype":"can_use_tool","input":{written}}}}}"#
            )),
            claude::wire::Incoming::Request {
                id: "p1".into(),
                request: json!({"subtype":"can_use_tool","input":input}),
            }
        );
        assert_eq!(
            jsonrpc::parse_line(&format!(
                r#"{{"id":7,"method":"session/request_permission","params":{written}}}"#
            )),
            [jsonrpc::Incoming::Request {
                id: json!(7),
                method: "session/request_permission".into(),
                params: input.clone(),
            }]
        );
        assert_eq!(
            pi::wire::parse_line(&format!(
                r#"{{"type":"tool_execution_start","args":{written}}}"#
            )),
            pi::wire::Incoming::Event(json!({"type":"tool_execution_start","args":input}))
        );
    }
}
