//! What the command writes. Its answers go to standard output and nothing else does; what a person
//! reads along the way goes to standard error, so `ghost read c1 > notes.md` holds the answer only.
//!
//! What agents, pages and repositories wrote is in those answers, in the names of chats and projects,
//! and in what goes wrong. A terminal acts on some of the characters it is sent (it moves, hides
//! text, writes to the clipboard), so none of them gets through: left out of words ([`clean`]), and
//! written as JSON's own escapes in JSON ([`written`]), where they still mean the same to a program.
//! Whatever this program writes to a terminal goes through one of the two.

use std::io::Write;

/// `text` without the characters a terminal acts on. Line breaks and tabs stay.
pub fn clean(text: &str) -> String {
    text.chars().filter(|letter| !acts(*letter)).collect()
}

/// JSON, as this program writes it: every character a terminal acts on as an escape. A JSON reader
/// gets the same text, and a terminal that shows the line does nothing with it. `serde_json` escapes
/// only what JSON itself forbids, which ends below U+0020.
pub fn written(json: &str) -> std::borrow::Cow<'_, str> {
    if !json.contains(acts) {
        return json.into();
    }
    let mut out = String::with_capacity(json.len() + 16);
    for letter in json.chars() {
        // Such a character can only stand inside a string: JSON has none of its own.
        if acts(letter) {
            for unit in letter.encode_utf16(&mut [0; 2]) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        } else {
            out.push(letter);
        }
    }
    out.into()
}

/// Whether a terminal acts on a character: it is a control character, or it turns the direction of
/// what follows, which shows a command as another. DEL and the second set of control characters are
/// of the first kind as well: U+009B begins a command as ESC and `[` do, and U+009D one that can
/// write to the clipboard.
fn acts(letter: char) -> bool {
    let turns = matches!(
        letter,
        '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}' | '\u{061c}'
    );
    turns || (letter.is_control() && !matches!(letter, '\n' | '\t'))
}

/// The two ends of the command, and whether they show colour.
pub struct Say<'a> {
    pub out: &'a mut dyn Write,
    pub err: &'a mut dyn Write,
    /// Standard output is a terminal that shows colour.
    pub colour: bool,
    /// Standard error is a terminal: somebody watches.
    pub watched: bool,
}

impl Say<'_> {
    /// An answer, for reading. With colour its headings stand out.
    pub fn answer(&mut self, text: &str) {
        let text = clean(text);
        let text = text.trim_end();
        if self.colour {
            for line in text.lines() {
                let _ = if heading(line) {
                    writeln!(self.out, "\x1b[1m{line}\x1b[0m")
                } else {
                    writeln!(self.out, "{line}")
                };
            }
        } else {
            let _ = writeln!(self.out, "{text}");
        }
        let _ = self.out.flush();
    }

    /// An answer as Ghost gave it (`--json`), on one line.
    pub fn json(&mut self, answer: &serde_json::Value) {
        let _ = writeln!(self.out, "{}", written(&answer.to_string()));
        let _ = self.out.flush();
    }

    /// Something said along the way, or why it did not work.
    pub fn aside(&mut self, text: &str) {
        let _ = writeln!(self.err, "{}", clean(text).trim_end());
        let _ = self.err.flush();
    }

    /// How far the work is, on one line that the next one replaces. Only for somebody who
    /// watches; [`Say::settle`] takes it away.
    pub fn progress(&mut self, text: &str) {
        if !self.watched {
            return;
        }
        let line = clean(text);
        let line = line.lines().next().unwrap_or_default();
        let short: String = line.chars().take(LINE).collect();
        let _ = write!(self.err, "\r\x1b[K{short}");
        let _ = self.err.flush();
    }

    pub fn settle(&mut self) {
        if self.watched {
            let _ = write!(self.err, "\r\x1b[K");
            let _ = self.err.flush();
        }
    }
}

/// The most of a line of progress: one that wraps cannot be replaced.
const LINE: usize = 76;

/// A line that names what follows it: `Asking (2):`, `Working (1):`.
fn heading(line: &str) -> bool {
    line.ends_with("):") && line.starts_with(|first: char| first.is_alphabetic()) && line.len() < 60
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(colour: bool, watched: bool, act: impl FnOnce(&mut Say)) -> (String, String) {
        let (mut out, mut err) = (Vec::new(), Vec::new());
        act(&mut Say {
            out: &mut out,
            err: &mut err,
            colour,
            watched,
        });
        (
            String::from_utf8(out).expect("text"),
            String::from_utf8(err).expect("text"),
        )
    }

    #[test]
    fn nothing_a_terminal_acts_on_gets_through() {
        // A title that would write to the clipboard, one that hides, and one that turns around.
        let hostile = "a\x1b]52;c;aGk=\x07b\x1b[8mhidden\x1b[0m\u{9b}31m\u{202e}txt.exe\r\n\tend";
        assert_eq!(clean(hostile), "a]52;c;aGk=b[8mhidden[0m31mtxt.exe\n\tend");
        let (out, err) = said(true, true, |say| {
            say.answer(hostile);
            say.aside(hostile);
        });
        assert!(!out.contains('\x1b') && !err.contains('\x1b'));
        let (_, err) = said(false, true, |say| say.progress("far\x1b[2Jaway\nmore"));
        assert_eq!(err, "\r\x1b[Kfar[2Jaway", "only this program's own");
    }

    /// Every character that is left out of words is an escape in JSON, and means the same there.
    #[test]
    fn json_shows_a_terminal_nothing_to_act_on_and_means_the_same() {
        let hostile: String = [
            '\u{7f}', '\u{9b}', '\u{9d}', '\u{202e}', '\u{2066}', '\u{1b}', '\u{200f}', '\u{61c}',
        ]
        .into_iter()
        .flat_map(|letter| ['a', letter])
        .collect();
        let answer = serde_json::json!({
            "text": format!("line one\n\tline two {hostile}"),
            hostile.clone(): [hostile.clone(), "plain: é, 漢, 👻"],
        });
        let (out, _) = said(true, true, |say| say.json(&answer));
        let line = out.strip_suffix('\n').expect("one line");
        assert!(!line.contains(acts), "{line:?}");
        assert!(!line.contains('\n') && !line.contains('\t'), "{line:?}");
        for escape in [
            "\\u007f", "\\u009b", "\\u009d", "\\u202e", "\\u2066", "\\u200f", "\\u061c",
        ] {
            assert!(line.contains(escape), "{escape} in {line}");
        }
        assert!(line.contains("é, 漢, 👻"), "what nothing acts on stays");
        let read: serde_json::Value = serde_json::from_str(line).expect("JSON");
        assert_eq!(read, answer);
        // What is left out of words and what is escaped are one rule.
        for letter in (0..=0x10ffff).filter_map(char::from_u32) {
            let kept = clean(&letter.to_string()).chars().next() == Some(letter);
            assert_eq!(kept, !acts(letter), "{letter:?}");
        }
        assert!(matches!(
            written(r#"{"text":"plain"}"#),
            std::borrow::Cow::Borrowed(_)
        ));
    }

    #[test]
    fn colour_is_for_headings_and_only_where_it_shows() {
        let text = "Asking (1):\nc1 \"Login\"\n  It asks (once): run it\n";
        assert_eq!(
            said(false, false, |say| say.answer(text)).0,
            "Asking (1):\nc1 \"Login\"\n  It asks (once): run it\n"
        );
        assert_eq!(
            said(true, false, |say| say.answer(text)).0,
            "\x1b[1mAsking (1):\x1b[0m\nc1 \"Login\"\n  It asks (once): run it\n"
        );
    }

    #[test]
    fn nobody_is_told_how_far_it_is_who_does_not_watch() {
        let (out, err) = said(true, false, |say| {
            say.progress("Working");
            say.settle();
        });
        assert_eq!((out.as_str(), err.as_str()), ("", ""));
        let (_, err) = said(true, true, |say| {
            say.progress(&"x".repeat(200));
            say.settle();
        });
        assert_eq!(err, format!("\r\x1b[K{}\r\x1b[K", "x".repeat(LINE)));
    }
}
