//! What the command writes. Its answers go to standard output and nothing else does; what a person
//! reads along the way goes to standard error, so `ghost read c1 > notes.md` holds the answer only.
//!
//! What agents, pages and repositories wrote is in those answers. A terminal acts on some of the
//! characters it is sent (it moves, hides text, writes to the clipboard), so none of them gets
//! through ([`clean`]).

use std::io::Write;

/// `text` without the characters a terminal acts on. Line breaks and tabs stay.
pub fn clean(text: &str) -> String {
    text.chars()
        .filter(|letter| matches!(letter, '\n' | '\t') || !(letter.is_control() || turns(*letter)))
        .collect()
}

/// Whether a character turns the direction of what follows, which shows a command as another.
fn turns(letter: char) -> bool {
    matches!(
        letter,
        '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}' | '\u{061c}'
    )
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
        let _ = writeln!(self.out, "{answer}");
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
