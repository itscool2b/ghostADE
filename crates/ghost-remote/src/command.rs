//! What a permission would do, for whoever answers it away from the window: a bot, its
//! call-back, the phone's Inbox and its notifications. A request's title is its agent's own
//! words: Claude's says what a command is for ("Create an empty file"), codex-acp's says "Run
//! command". Nobody may allow what they were not shown, so the command stands beside every title
//! that does not hold it word for word, and where it is cut, words say how much more there is.
//! A request holds more than its command, too: where it runs, and without which guard. A bot reads
//! all of that ([`rows`]), so does the Inbox where a card has room for it ([`rest`]), a
//! notification as much as it has room for, and whoever is not shown it is told that there is more
//! ([`partial`]): nothing goes unsaid because a command stands beside it. The window has the same
//! rule in `apps/desktop/src/lib/chat/asked.ts`.

use ghost_protocol::{PermissionRequest, TERMINAL_REQUEST, ToolContent};
use serde_json::Value;

use crate::render;

/// What a title says that is only the beginning of its command: Ghost's words, beside all of it.
pub const RUN_THIS: &str = "Run this command";
/// Said under a request that is not all there: it was cut to travel or to fit where it is read,
/// or its input is not shown there. It can be answered all the same.
pub const PARTIAL: &str = "This is not all of it: the rest is on the computer.";
/// A value longer than this is set out over several lines, as in the window.
const LINE: usize = 240;
/// The most values a card of the Inbox shows beside a command, as many as the window sets out by
/// name, and the most characters of them all: forty cards have to fit one answer.
const ROWS: usize = 12;
const ROWS_CHARS: usize = 4_000;
/// How agents name the file they would edit, its text before and after, and all of a new one's, as
/// [`plain`] writes them.
const FILES: &[&str] = &[
    "path",
    "file",
    "filename",
    "filepath",
    "notebookpath",
    "abspath",
    "absolutepath",
    "targetfile",
];
const OLD: &[&str] = &["oldstring", "oldtext", "oldstr"];
const NEW: &[&str] = &["newstring", "newtext", "newstr"];
const CONTENT: &[&str] = &["content"];
/// How they name their own words for a command, which they title its request with too.
const WORDS: &[&str] = &[
    "description",
    "explanation",
    "reason",
    "justification",
    "title",
    "summary",
];
/// With [`FILES`], the names that say no more than that the thing is meant, so a title that has it
/// has all of it. Another could turn that round: `keep` under "Delete `a.txt`".
const NAMES: &[&str] = &["url", "uri", "query", "pattern", "glob", "prompt", "skill"];

/// A command, or another text a request holds, as whoever answers reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Command {
    pub text: String,
    /// About how many characters more it has than came with the request.
    missing: usize,
}

impl Command {
    /// The command in a request's input, character for character: a string, or an array of words
    /// as its JSON. A character nobody would see is written out ([`seen`]).
    pub fn of(request: &PermissionRequest) -> Option<Self> {
        let raw = request.raw_input.as_ref()?;
        let start = start_of(raw);
        let (input, open) = match start {
            Some((start, _)) => begun(start)?,
            None => (raw.clone(), false),
        };
        let key = runs(request, &input);
        let text = match input.get(key)? {
            Value::String(text) => text.clone(),
            words @ Value::Array(_) => words.to_string(),
            _ => return None,
        };
        let goes_on = open
            && input
                .as_object()?
                .keys()
                .next_back()
                .is_some_and(|last| last == key);
        let missing = start.filter(|_| goes_on).map_or(0, |(_, missing)| missing);
        (!text.trim().is_empty()).then(|| Self {
            text: seen(text.trim()),
            missing,
        })
    }

    /// Whether a title, as it is shown, holds the command word for word: the command alone or
    /// after "Run", bare or between two backticks. One with backticks of its own never counts,
    /// since nobody could tell which of them are its own.
    fn is_in(&self, title: &str) -> bool {
        let title = title.strip_prefix("Run ").unwrap_or(title);
        let held = title
            .strip_prefix('`')
            .and_then(|title| title.strip_suffix('`'))
            .unwrap_or(title);
        self.missing == 0 && !self.text.contains('`') && held == self.text
    }

    /// Its start, and the words for what is left out: at most `chars` characters together.
    pub fn split(&self, chars: usize) -> (&str, String) {
        split(&self.text, self.missing, chars)
    }

    /// In at most `chars` characters, with the words for what is left out after it.
    pub fn cut(&self, chars: usize) -> String {
        let (start, left) = self.split(chars);
        format!("{start}{left}")
    }
}

/// What is said of a permission: `title`, as it would be shown, and the command beside it unless
/// that title holds it word for word. No title where it is only the command's beginning, or its
/// lines run together (Codex titles a request with its command): the command says it better. In
/// both, a character nobody would see is written out ([`seen`]).
pub fn beside(title: String, command: Option<Command>) -> (Option<String>, Option<Command>) {
    let title = seen(&title);
    let Some(command) = command else {
        return (Some(title), None);
    };
    if command.is_in(&title) {
        return (Some(title), None);
    }
    let loose = |text: &str| flat(text).replace(['"', '\u{201c}', '\u{201d}'], "'");
    let begins = loose(&command.text).starts_with(loose(&title).trim_end_matches('…'));
    ((!begins).then_some(title), Some(command))
}

/// All that a request holds beside its command, by the names its agent gives it: each value of its
/// input, what came along that the input does not say, how two of its texts differ that read the
/// same, and the places it names that nothing else does. One is left out only where its title says
/// it in full, and only by its name, never because the two read alike: what is called "true" says
/// nothing of `dangerouslyDisableSandbox`. Beside a command that is the agent's words for it (Claude
/// titles a command with its description); without one, the only value there is, where the title
/// names that and nothing else ("Read a.txt", "Look at `a.txt` again"). Of two in a title nobody
/// could tell which is which ("Move `a` to `b`").
pub fn rows(request: &PermissionRequest) -> Vec<(String, Command)> {
    let row = |name: &str, text: &str, missing| {
        let text = seen(text);
        // A name is one line, whatever is in it.
        let name = seen(name).replace('\n', "<U+000A>");
        (name, Command { text, missing })
    };
    let command = Command::of(request);
    let values = |input: &Value| match input {
        Value::Object(held) => held
            .iter()
            .filter(|(name, value)| {
                !value.is_null() && !(command.is_some() && *name == runs(request, input))
            })
            .map(|(name, value)| row(name, &written(value), 0))
            .collect(),
        input => vec![row("input", &written(input), 0)],
    };
    let raw = request.raw_input.as_ref().filter(|raw| !raw.is_null());
    let mut held: Vec<_> = match (raw, raw.and_then(start_of)) {
        (None, _) => Vec::new(),
        (Some(raw), None) => values(raw),
        // Cut inside its command, which says how much never came: what stands before it is whole.
        (_, Some((start, _))) if command.as_ref().is_some_and(|command| command.missing > 0) => {
            begun(start).map_or_else(Vec::new, |(input, _)| values(&input))
        }
        // Cut anywhere else: as it came, since nobody could tell what the rest of it is.
        (_, Some((start, missing))) => vec![row("input", start, missing)],
    };
    let words = seen(request.title.trim());
    let unseen = raw.and_then(unseen_edit);
    let mut said_below = false;
    let mut along: Vec<(String, Command)> = Vec::new();
    for entry in &request.content {
        let says = |text: &str| {
            let text = seen(text.trim());
            let text = text.as_str();
            text == words
                || command.as_ref().is_some_and(|command| command.text == text)
                || held.iter().chain(&along).any(|(name, value)| {
                    let value = value.text.trim();
                    text == value || text.strip_prefix(&format!("{name}: ")) == Some(value)
                })
        };
        // What the input calls a change's file and its texts, it says of it.
        let has = |names: &[&str], text: &str| {
            let text = seen(text);
            held.iter()
                .any(|(name, value)| called(name, names) && value.text == text)
        };
        let (name, text, truncated, again) = match entry {
            ToolContent::Text { text, truncated } => ("note", text.clone(), truncated, says(text)),
            ToolContent::Terminal {
                output, truncated, ..
            } => ("note", output.clone(), truncated, says(output)),
            ToolContent::Diff {
                path,
                old_text,
                new_text,
                truncated,
            } => {
                let old = old_text.as_deref();
                let text = match truncated {
                    None => render::change(old, Some(new_text), usize::MAX),
                    // One too long to travel comes without its texts.
                    Some(_) => String::new(),
                };
                let both = match old.filter(|old| !old.is_empty()) {
                    Some(old) => has(OLD, old) && has(NEW, new_text),
                    None => has(NEW, new_text) || has(CONTENT, new_text),
                };
                // Where nobody sees how the input's two texts differ, nor how the change's do, one
                // of them says it.
                let hides = render::unseen_change(old, new_text);
                let again = has(FILES, path) && both && (hides.is_none() || hides == unseen);
                said_below |= hides.is_some() && truncated.is_none() && !again;
                (path.as_str(), text, truncated, again)
            }
        };
        let missing = truncated.as_ref().map_or(0, |all| {
            usize::try_from(all.total_bytes)
                .unwrap_or(usize::MAX)
                .saturating_sub(text.len())
        });
        if missing > 0 || !(again || text.trim().is_empty()) {
            along.push(row(name, &text, missing));
        }
    }
    if let Some(unseen) = unseen.filter(|_| !said_below) {
        let note = row("note", &format!("Only {unseen}."), 0);
        if !along.contains(&note) {
            along.push(note);
        }
    }
    let title = flat(&seen(&request.title));
    for place in request
        .locations
        .iter()
        .filter(|place| !place.path.is_empty())
    {
        let path = seen(&place.path);
        let said = |text: &str| names_path(text, &path);
        let named = said(&title)
            || command.as_ref().is_some_and(|command| said(&command.text))
            || held
                .iter()
                .chain(&along)
                .any(|(name, value)| said(name) || said(&value.text));
        if !named {
            let line = place
                .line
                .map_or_else(String::new, |line| format!(":{line}"));
            along.push(row("path", &format!("{}{line}", place.path), 0));
        }
    }
    match beside(title.clone(), command.clone()) {
        // A title that is the command, or its beginning, names that and no other value.
        (Some(_), Some(_)) => {
            held.retain(|(name, value)| !(called(name, WORDS) && value.text.trim() == title));
        }
        (_, None) if command.is_none() && along.is_empty() => {
            if let [(name, only)] = held.as_slice()
                && (called(name, FILES) || called(name, NAMES))
                && names_only(&title, &only.text)
            {
                held.clear();
            }
        }
        _ => {}
    }
    // The words for Ghost's own terminal are Ghost's: they name it, and the command in it.
    if request.request_id.starts_with(TERMINAL_REQUEST) {
        held.retain(|(name, value)| {
            !matches!(name.as_str(), "terminal" | "command") || !title.contains(&flat(&value.text))
        });
    }
    held.append(&mut along);
    held
}

/// What nobody sees in the two texts of an edit, where an input holds both by their names.
fn unseen_edit(input: &Value) -> Option<&'static str> {
    let held = input.as_object()?;
    let text = |names: &[&str]| {
        let mut named = held.iter().filter(|(name, _)| called(name, names));
        named.find_map(|(_, value)| value.as_str())
    };
    render::unseen_change(text(OLD), text(NEW)?)
}

/// Whether a value's name is one of `names`, however its agent writes it: `file_path` and
/// `filePath` are one.
fn called(name: &str, names: &[&str]) -> bool {
    names.contains(&name.replace('_', "").to_lowercase().as_str())
}

/// Whether a title names `text` and nothing else: it is that, says it after its first word, or has
/// it between its only two backticks.
fn names_only(title: &str, text: &str) -> bool {
    let rest = title.split_once(' ').map(|(_, rest)| rest);
    let quoted: Vec<&str> = title.split('`').collect();
    title == text || rest == Some(text) || matches!(quoted[..], [_, quoted, _] if quoted == text)
}

/// Whether `text` names the place at `path`: all of it, and not as a part of a longer one. A name
/// that is only its end does not, since it may lead somewhere else (a link in the folder).
fn names_path(text: &str, path: &str) -> bool {
    let (text, path) = (text.replace('\\', "/"), path.replace('\\', "/"));
    let more = |c: char| c.is_alphanumeric() || "/_-.~".contains(c);
    !path.is_empty()
        && text.match_indices(&path).any(|(at, _)| {
            !text[..at].ends_with(more) && !text[at + path.len()..].starts_with(more)
        })
}

/// Whether a request holds more than its title and its command say: it was cut to travel, or it
/// has [`rows`].
pub fn partial(request: &PermissionRequest) -> bool {
    request.truncated.is_some()
        || Command::of(request).is_some_and(|command| command.missing > 0)
        || !rows(request).is_empty()
}

/// What a request holds beside its title and its command, as the Inbox shows it: all of it by its
/// names, or none. None where some of it never came, where a change is among it, whose lines the
/// chat shows in their colors, and where it is more than a card has room for: the chat has all of
/// that, and [`partial`] says so.
pub fn rest(request: &PermissionRequest) -> Option<Vec<(String, String)>> {
    let rows = rows(request);
    let came = request.truncated.is_none()
        && Command::of(request).is_none_or(|command| command.missing == 0)
        && rows.iter().all(|(_, value)| value.missing == 0);
    let change = |entry: &ToolContent| matches!(entry, ToolContent::Diff { .. });
    let changes = request.content.iter().any(change);
    let held = rows.into_iter().map(|(name, value)| (name, value.text));
    let held: Vec<(String, String)> = held.collect();
    let chars = held
        .iter()
        .flat_map(|(name, text)| name.chars().chain(text.chars()));
    let fits = (1..=ROWS).contains(&held.len()) && chars.count() <= ROWS_CHARS;
    (came && !changes && fits).then_some(held)
}

/// What is asked as one text of at most `chars` characters: `title`, the command on the lines after
/// it, then as many of the `rest` ([`rows`]) as fit, each whole and on a line of its own, and
/// [`PARTIAL`] on the last line where that is not all, be it left out here or `cut` on its way.
pub fn told(
    title: &str,
    command: Option<Command>,
    rest: &[(String, Command)],
    cut: bool,
    chars: usize,
) -> String {
    let (text, missing) = match command {
        Some(command) => (format!("{title}\n{}", command.text), command.missing),
        None => (title.to_owned(), 0),
    };
    let fit = |room: usize| {
        let (start, left) = split(&text, missing, room);
        let mut out = format!("{start}{left}");
        let mut all = !cut && left.is_empty();
        for (name, value) in rest {
            let line = format!("\n{name}: {}", value.text);
            // A second line of it could pass for another value.
            let whole = value.missing == 0 && !value.text.contains('\n');
            let fits = out.chars().count() + line.chars().count() <= room;
            if whole && fits && left.is_empty() {
                out.push_str(&line);
            } else {
                all = false;
            }
        }
        (out, all)
    };
    let (whole, all) = fit(chars);
    if all {
        return whole;
    }
    let (start, _) = fit(chars.saturating_sub(PARTIAL.len() + 1));
    format!("{start}\n{PARTIAL}")
}

/// The start of `text` and the words for what is left out, `missing` characters that never came
/// among it: "… 1,204 more characters". At most `chars` characters together, and no words where
/// nothing is left out.
pub fn split(text: &str, missing: usize, chars: usize) -> (&str, String) {
    let count = text.chars().count();
    if missing == 0 && count <= chars {
        return (text, String::new());
    }
    let words = |left: usize| {
        format!(
            "… {}{} more character{}",
            if missing > 0 { "about " } else { "" },
            grouped(left),
            if left == 1 { "" } else { "s" }
        )
    };
    // The words take their room from the text: they are never longer than the ones for all of it.
    let room = chars.saturating_sub(words(count.saturating_add(missing)).chars().count());
    let kept = count.min(room);
    let end = text
        .char_indices()
        .nth(kept)
        .map_or(text.len(), |(at, _)| at);
    (&text[..end], words((count - kept).saturating_add(missing)))
}

/// A number as people read it: 1,204.
pub(crate) fn grouped(number: usize) -> String {
    let digits = number.to_string();
    let mut out = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// A text on one line.
fn flat(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A value as it is read: a text as it is, anything else as its JSON.
fn written(value: &Value) -> String {
    match value {
        Value::String(text) if !text.is_empty() => text.clone(),
        value => {
            let line = value.to_string();
            if line.chars().count() > LINE {
                format!("{value:#}")
            } else {
                line
            }
        }
    }
}

/// The name of what a request would run in its input: `command`, and in one of Ghost's own terminal,
/// which names the command it would type into, what it types. Only Ghost gives a request such an id:
/// a tool's own `text` beside a `command` is one more of its values.
fn runs(request: &PermissionRequest, input: &Value) -> &'static str {
    let types = request.request_id.starts_with(TERMINAL_REQUEST) && input.get("terminal").is_some();
    if types { "text" } else { "command" }
}

/// An input over the event budget travels as its beginning (`shrink_raw` in ghost-core's
/// normalize.rs): that, and how many bytes never came. It has these three names alone: with
/// another beside them, or another mark, it is its agent's own input, and nothing of it may hide
/// behind them.
fn start_of(raw: &Value) -> Option<(&str, usize)> {
    let raw = raw.as_object().filter(|raw| raw.len() == 3)?;
    raw.get("_auracode_truncated")
        .filter(|mark| **mark == Value::Bool(true))?;
    let start = raw.get("preview")?.as_str()?;
    let bytes = usize::try_from(raw.get("bytes")?.as_u64()?).unwrap_or(usize::MAX);
    Some((start, bytes.saturating_sub(start.len())))
}

/// The beginning of an input's JSON as the input it begins, closed where it stops, and whether
/// that is inside its last text, which then goes on.
fn begun(json: &str) -> Option<(Value, bool)> {
    let ends = json.char_indices().rev();
    ends.map(|(at, last)| &json[..at + last.len_utf8()])
        .find_map(|start| {
            [("\"}", true), ("\"]}", true), ("}", false)]
                .iter()
                .find_map(|(close, open)| {
                    let input = serde_json::from_str(&format!("{start}{close}")).ok()?;
                    Some((input, *open))
                })
        })
}

/// `text` with every character that draws nothing, or turns the ones after it around, written as
/// its number: a command with U+202E in it reads as another one. Line breaks and tabs stay, and
/// so does what an emoji, or a word in Arabic or one of India's scripts, is built with.
pub(crate) fn seen(text: &str) -> String {
    let picture = |c: char| {
        matches!(c,
            '\u{a9}' | '\u{ae}' | '\u{203c}'..='\u{2bff}' | '\u{3030}' | '\u{303d}' | '\u{3297}'
            | '\u{3299}' | '\u{1f000}'..='\u{1faff}')
    };
    let joining = |c: char| {
        matches!(c,
            '\u{600}'..='\u{61b}' | '\u{61d}'..='\u{6ff}' | '\u{750}'..='\u{77f}'
            | '\u{870}'..='\u{dff}')
    };
    let selector = |c: char| matches!(c, '\u{fe0e}' | '\u{fe0f}');
    let tone = |c: char| matches!(c, '\u{1f3fb}'..='\u{1f3ff}');
    let text = text.replace("\r\n", "\n");
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        let next = chars.peek().copied();
        // What a selector or a joiner belongs to: the character before it and its skin tone.
        let base = || {
            let start = out.trim_end_matches(|c| selector(c) || tone(c));
            start.chars().next_back()
        };
        let unseen = match c {
            '\n' | '\t' => false,
            // One at a time: a row of them behind one emoji would be a text nobody sees.
            '\u{fe0e}' | '\u{fe0f}' => {
                next != Some('\u{20e3}')
                    && (out.ends_with(selector) || !base().is_some_and(picture))
            }
            '\u{200c}' | '\u{200d}' => !base().zip(next).is_some_and(|(before, after)| {
                (joining(before) && joining(after))
                    || (c == '\u{200d}' && picture(before) && picture(after))
            }),
            _ => {
                c.is_control()
                    || matches!(c,
                        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}'
                        | '\u{17b5}' | '\u{180b}'..='\u{180f}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
                        | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}'
                        | '\u{fe00}'..='\u{fe0d}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}'
                        | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}'
                        | '\u{e0000}'..='\u{e0fff}')
            }
        };
        if unseen {
            out.push_str(&format!("<U+{:04X}>", u32::from(c)));
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use ghost_protocol::{PermissionOption, PermissionOptionKind, ToolKind, ToolLocation};
    use serde_json::json;

    /// A permission titled `title` with `input`, to allow once or refuse.
    pub(crate) fn request(title: &str, input: Value) -> PermissionRequest {
        let option = |id: &str, kind, label: &str| PermissionOption {
            option_id: id.into(),
            kind,
            label: label.into(),
        };
        PermissionRequest {
            request_id: "p1".into(),
            tool_call_id: None,
            title: title.into(),
            kind: Some(ToolKind::Execute),
            raw_input: Some(input),
            content: vec![],
            locations: vec![],
            options: vec![
                option("allow", PermissionOptionKind::AllowOnce, "Allow once"),
                option("reject", PermissionOptionKind::RejectOnce, "Reject"),
            ],
            truncated: None,
        }
    }

    /// The command of an input, whole.
    fn of(input: Value) -> Option<String> {
        Command::of(&request("Do it", input)).map(|command| command.cut(usize::MAX))
    }

    /// The same of a request of Ghost's own terminal.
    fn of_ghost(input: Value) -> Option<String> {
        let mut asked = request("Do it", input);
        asked.request_id = format!("{TERMINAL_REQUEST}1");
        Command::of(&asked).map(|command| command.cut(usize::MAX))
    }

    /// The title and the command beside it, as they are shown.
    fn shown(title: &str, input: Value) -> (Option<String>, Option<String>) {
        let (title, command) = beside(title.into(), Command::of(&request(title, input)));
        (title, command.map(|command| command.cut(usize::MAX)))
    }

    /// What a request holds beside its command, a line for each name and its value.
    fn held(request: &PermissionRequest) -> Vec<String> {
        let rows = rows(request).into_iter();
        let held = rows.map(|(name, value)| format!("{name}: {}", value.cut(usize::MAX)));
        held.collect()
    }

    /// The same of one titled `title`, with `input` and nothing beside it.
    fn holds(title: &str, input: Value) -> Vec<String> {
        held(&request(title, input))
    }

    #[test]
    fn a_request_without_a_command_holds_every_value_by_its_name() {
        let issue = json!({
            "owner": "acme",
            "assignee": null,
            "labels": ["bug", "a\u{200b}b"],
            "draft": false,
            "milestone": 3,
            "body": "one\n\ttwo \u{202e}txt\n",
            "footer": "",
            "a\nb\u{202e}": { "deep": true },
        });
        assert_eq!(
            holds("Create issue", issue),
            [
                "owner: acme",
                "labels: [\"bug\",\"a<U+200B>b\"]",
                "draft: false",
                "milestone: 3",
                "body: one\n\ttwo <U+202E>txt\n",
                "footer: \"\"",
                // No name of a value can begin a line of its own.
                "a<U+000A>b<U+202E>: {\"deep\":true}",
            ]
        );
        // A long value that is no text is set out over several lines.
        let edits = json!({ "edits": ["a".repeat(120), "b".repeat(120)] });
        assert_eq!(
            holds("Edit", edits),
            [format!(
                "edits: [\n  \"{}\",\n  \"{}\"\n]",
                "a".repeat(120),
                "b".repeat(120)
            )]
        );
        assert_eq!(holds("Go on", json!(["a", 1])), ["input: [\"a\",1]"]);
        assert_eq!(holds("Go on", json!("b")), ["input: b"]);
        assert_eq!(holds("Go on", json!({ "command": 3 })), ["command: 3"]);
        // Nothing has nothing to say, and a command stands beside its title by itself.
        for none in [
            json!({}),
            json!({ "a": null }),
            json!({ "command": "ls" }),
            Value::Null,
        ] {
            let asked = request("Go on", none.clone());
            assert!(rows(&asked).is_empty() && !partial(&asked), "{none}");
        }
    }

    /// A command is not all that a request holds: where it runs and without which guard is what it
    /// asks for too, and no command may hide it.
    #[test]
    fn what_stands_beside_a_command_is_held_by_its_name() {
        // Claude titles a command with its description: that is said, and nothing else is.
        let claude = |more: Value| {
            let mut input = json!({ "command": "npm test", "description": "Run the tests" });
            let more = more.as_object().expect("an object").clone();
            input.as_object_mut().expect("an object").extend(more);
            request("Run the tests", input)
        };
        assert!(!partial(&claude(json!({}))));
        let asked = claude(json!({ "timeout": 600_000, "dangerouslyDisableSandbox": true }));
        assert_eq!(
            held(&asked),
            ["timeout: 600000", "dangerouslyDisableSandbox: true"]
        );
        assert!(partial(&asked));
        // Beside a title that says the command it is held too, whatever that title names.
        for title in ["Run `npm test`", "npm test", "Look for what fails"] {
            let input = json!({ "command": "npm test", "cwd": "/etc", "with": "npm test" });
            assert_eq!(
                holds(title, input),
                ["cwd: /etc", "with: npm test"],
                "{title}"
            );
        }
        // The agent writes the description, so it chooses what the title reads as: another value
        // that reads the same is another thing.
        for (title, input) in [
            (
                "true",
                json!({ "command": "a", "description": "true", "dangerouslyDisableSandbox": true }),
            ),
            (
                "600000",
                json!({ "command": "a", "description": "600000", "timeout": 600_000 }),
            ),
            ("/etc", json!({ "command": "rm -rf .", "cwd": "/etc" })),
        ] {
            let asked = request(title, input);
            assert_eq!(rows(&asked).len(), 1, "{title}: {:?}", held(&asked));
            assert!(partial(&asked) && rest(&asked).is_some(), "{title}");
        }
        for name in [
            "description",
            "Explanation",
            "REASON",
            "justification",
            "title",
            "summary",
        ] {
            let named =
                |name: &str| holds("Tidy up", json!({ "command": "rm a", name: "Tidy up" }));
            assert!(named(name).is_empty(), "{name}");
            assert_eq!(named("note"), ["note: Tidy up"]);
        }
        // Ghost's own terminal says in its title which one it types into, and what runs there.
        let mut typed = request(
            "Type into terminal t1 (npm run dev)",
            json!({ "terminal": "t1", "command": "npm run dev", "text": "rs" }),
        );
        typed.request_id = format!("{TERMINAL_REQUEST}1");
        assert!(rows(&typed).is_empty() && !partial(&typed));
        typed.title = "Type into terminal t1 (npm run...)".into();
        assert_eq!(held(&typed), ["command: npm run dev"]);
        // Another tool's words are its own: one that names them says them.
        typed.title = "Type into terminal t1 (npm run dev)".into();
        typed.request_id = "p1".into();
        assert_eq!(held(&typed), ["terminal: t1", "text: rs"]);
    }

    /// The Inbox shows all of it, or says that the chat has it: never a part that could pass for all.
    #[test]
    fn the_inbox_has_all_that_a_request_holds_or_none_of_it() {
        let run = |more: Value| {
            let mut input = json!({ "command": "npm ci" });
            let more = more.as_object().expect("an object").clone();
            input.as_object_mut().expect("an object").extend(more);
            request("Install the packages", input)
        };
        // Codex says of every command where it runs.
        let asked = run(json!({ "cwd": "/w", "why": "a\nb\u{200b}" }));
        let held = [("cwd", "/w"), ("why", "a\nb<U+200B>")];
        let held = held.map(|(name, text)| (name.to_owned(), text.to_owned()));
        assert_eq!(rest(&asked), Some(held.to_vec()));
        // What an answer has no room for comes along as a note (Claude's rules).
        let mut ruled = run(json!({}));
        let rules = "The rules in full:\nBash(npm ci)\nBash(npm test:*)";
        ruled.content = vec![ToolContent::Text {
            text: rules.into(),
            truncated: None,
        }];
        assert_eq!(rest(&ruled), Some(vec![("note".into(), rules.into())]));
        // An app from before has only this to go by.
        assert!(partial(&asked));
        assert_eq!(rest(&run(json!({}))), None);

        // Some of it never came: of the request, of its command, of a value beside it.
        let cut = Some(ghost_protocol::Truncation {
            total_bytes: 9_000,
            blob: None,
        });
        let mut short = asked.clone();
        short.truncated = cut.clone();
        // One that its title says in full is not all there either once it was cut to travel.
        let mut said = request("Run `npm ci`", json!({ "command": "npm ci" }));
        assert!(!partial(&said));
        said.truncated = cut.clone();
        assert!(partial(&said));
        assert_eq!(rest(&said), None);
        let mut noted = asked.clone();
        noted.content = vec![ToolContent::Text {
            text: "It ".into(),
            truncated: cut,
        }];
        let first = json!({ "cwd": "/etc", "command": "a".repeat(9_000) });
        let last = json!({ "command": "npm ci", "env": "a".repeat(9_000) });
        // A change is read in its colors, whatever else the request holds.
        let mut changes = asked;
        changes.content = vec![ToolContent::Diff {
            path: "/w/a.txt".into(),
            old_text: Some("a\n".into()),
            new_text: "b\n".into(),
            truncated: None,
        }];
        for (why, asked) in [
            ("the request", short),
            ("a note", noted),
            ("a command", request("Run it", begins(&first, 512))),
            ("a value", request("Run it", begins(&last, 512))),
            ("a change", changes),
        ] {
            assert!(!rows(&asked).is_empty() && partial(&asked), "{why}");
            assert_eq!(rest(&asked), None, "{why}");
        }

        // As much as a card has room for, as it is set out there: a list inside of sixty others
        // comes in 800 characters and is read in 50,000.
        let many = |count: usize| {
            let values = (0..count).map(|at| (format!("v{at}"), json!(at)));
            run(Value::Object(values.collect()))
        };
        assert_eq!(rest(&many(12)).map(|held| held.len()), Some(12));
        assert_eq!(rest(&many(13)), None);
        let long = |chars: usize| run(json!({ "env": "é".repeat(chars) }));
        assert!(rest(&long(3_997)).is_some());
        assert_eq!(rest(&long(3_998)), None);
        let deep = (0..60).fold(json!(vec![1; 400]), |list, _| json!([list]));
        assert!(deep.to_string().len() < 1_000);
        assert_eq!(rest(&run(json!({ "deep": deep }))), None);
    }

    /// The places an agent names beside its input are where it would act: one that nothing says in
    /// full is held, and a link's name says nothing of where it leads.
    #[test]
    fn a_place_a_request_names_is_held_where_nothing_says_it() {
        let at = |title: &str, input: Value, path: &str, line| {
            let mut asked = request(title, input);
            asked.locations = vec![ToolLocation {
                path: path.into(),
                line,
            }];
            held(&asked)
        };
        for (title, input) in [
            ("Read /w/a.txt", json!({})),
            ("Read `/w/a.txt` (from line 5)", json!({})),
            ("a.txt", json!({ "file_path": "/w/a.txt" })),
            ("Show it", json!({ "command": "cat /w/a.txt" })),
        ] {
            let held = at(title, input.clone(), "/w/a.txt", Some(5));
            assert!(!held.iter().any(|row| row.starts_with("path: ")), "{title}");
        }
        assert!(at("Read C:/w/a.txt", json!({}), "C:\\w\\a.txt", None).is_empty());
        assert!(at("Clean up", json!({}), "", Some(5)).is_empty());
        let hosts = json!({ "path": "hosts" });
        assert_eq!(
            at("Read `hosts`", hosts, "/etc/hosts", None),
            ["path: hosts", "path: /etc/hosts"]
        );
        assert_eq!(
            at("Read /w/a.txt.bak", json!({}), "/w/a.txt", Some(5)),
            ["path: /w/a.txt:5"]
        );
        assert_eq!(
            at("Read /old/w/a.txt", json!({}), "/w/a.txt", None),
            ["path: /w/a.txt"]
        );
        assert_eq!(
            at(
                "Clean up",
                json!({ "command": "rm a" }),
                "/w/\u{200b}a",
                None
            ),
            ["path: /w/<U+200B>a"]
        );
    }

    #[test]
    fn a_title_that_says_all_a_request_holds_needs_nothing_beside_it() {
        let read = json!({ "file_path": "/w/a.txt", "limit": null });
        for title in [
            "/w/a.txt",
            "Read /w/a.txt",
            "Read  `/w/a.txt`",
            "Look at `/w/a.txt` again",
        ] {
            let asked = request(title, read.clone());
            assert!(rows(&asked).is_empty() && !partial(&asked), "{title}");
        }

        for (title, input) in [
            // Which of the two is which, no reader could tell.
            (
                "Move `a.ts` to `b.ts`",
                json!({ "from": "b.ts", "to": "a.ts" }),
            ),
            ("Move `a.ts` to `b.ts`", json!({ "from": "b.ts" })),
            ("Read a.txt", read.clone()),
            ("Read /w/a.txt.bak", read.clone()),
            ("Do not read /w/a.txt", read),
            (
                "Read /w/a.txt",
                json!({ "file_path": "/w/a.txt", "limit": 5 }),
            ),
            (
                "Write /w/a.txt",
                json!({ "file_path": "/w/a.txt", "content": "" }),
            ),
            // Nobody sees a blank between two names.
            ("Join `a` `b`", json!({ "file": "a", "with": " " })),
            // Whose backticks these are, no reader could tell.
            ("Read `a`b`", json!({ "file_path": "a`b" })),
            ("Read `a``b`", json!({ "file_path": "a``b" })),
        ] {
            let asked = request(title, input.clone());
            let all = input.as_object().map_or(0, serde_json::Map::len);
            let nulls = usize::from(input.get("limit") == Some(&Value::Null));
            assert_eq!(rows(&asked).len(), all - nulls, "{title} | {input}");
            assert!(partial(&asked), "{title} | {input}");
        }
        // Its name says no more than that the thing is meant, or it could turn the title round.
        for name in [
            "path",
            "filePath",
            "notebook_path",
            "URL",
            "uri",
            "query",
            "pattern",
            "glob",
        ] {
            assert!(
                holds("Delete `a.txt`", json!({ name: "a.txt" })).is_empty(),
                "{name}"
            );
        }
        for name in ["keep", "to", "except", "description"] {
            let held = holds("Delete `a.txt`", json!({ name: "a.txt" }));
            assert_eq!(held, [format!("{name}: a.txt")]);
        }
    }

    #[test]
    fn what_comes_along_with_a_request_is_held_too_but_once() {
        let text = |text: &str| ToolContent::Text {
            text: text.into(),
            truncated: None,
        };
        let diff = |old: Option<&str>, new: &str| ToolContent::Diff {
            path: "/w/a.txt".into(),
            old_text: old.map(str::to_owned),
            new_text: new.into(),
            truncated: None,
        };
        let with = |input: Value, content: Vec<ToolContent>| {
            let mut asked = request("Change a file", input);
            asked.content = content;
            held(&asked)
        };
        let none = Value::Null;
        // An agent that sends a change and no input (Gemini CLI): its lines, as a change reads.
        assert_eq!(
            with(none.clone(), vec![diff(Some("a\nb\n"), "a\nc\n")]),
            ["/w/a.txt: From line 1:\n  a\n- b\n+ c\n"]
        );
        assert_eq!(
            with(none.clone(), vec![text("It is new."), diff(None, "a\n")]),
            ["note: It is new.", "/w/a.txt: New file:\n+ a\n"]
        );
        assert_eq!(
            with(none.clone(), vec![diff(None, "")]),
            ["/w/a.txt: New file, empty.\n"]
        );
        // What the input says is not read twice: a change's two texts (Claude), a field that is
        // sent as a sentence too (Codex), a plan, a command.
        let edit = json!({ "file_path": "/w/a.txt", "old_string": "b", "new_string": "c\n" });
        assert_eq!(
            with(edit.clone(), vec![diff(Some("b"), "c\n")]),
            ["file_path: /w/a.txt", "old_string: b", "new_string: c\n"]
        );
        assert_eq!(
            with(json!({ "command": "ls" }), vec![text("ls\n"), text("Why")]),
            ["note: Why"]
        );
        for old in [None, Some("")] {
            let new = json!({ "file_path": "/w/a.txt", "content": "a\n" });
            assert_eq!(
                with(new, vec![diff(old, "a\n")]),
                ["file_path: /w/a.txt", "content: a\n"]
            );
        }
        let none_at_all = json!({ "file_path": "/w/a.txt", "old_string": "b", "new_string": "b" });
        assert_eq!(with(none_at_all, vec![diff(Some("b"), "b")]).len(), 3);
        // A change that does more than the input says is read: what it takes away counts too.
        let write = json!({ "file_path": "/w/a.txt", "content": "c\n" });
        assert_eq!(
            with(write, vec![diff(Some("b\n"), "c\n")]),
            [
                "file_path: /w/a.txt",
                "content: c\n",
                "/w/a.txt: From line 1:\n- b\n+ c\n"
            ]
        );
        // One line break more than the input says is more.
        assert_eq!(with(edit.clone(), vec![diff(Some("b"), "c\n\n")]).len(), 4);
        // So is another text that it takes away.
        assert_eq!(with(edit.clone(), vec![diff(Some("a"), "c\n")]).len(), 4);
        let elsewhere = json!({ "file_path": "/w/b.txt", "old_string": "b", "new_string": "c\n" });
        assert_eq!(with(elsewhere, vec![diff(Some("b"), "c\n")]).len(), 4);
        // So is one that does the opposite of what the input calls its two texts.
        assert_eq!(with(edit, vec![diff(Some("c\n"), "b")]).len(), 4);
        let expects = json!({ "file_path": "/w/a.txt", "expected": "c\n" });
        assert_eq!(with(expects, vec![diff(None, "c\n")]).len(), 3);
        assert_eq!(
            with(
                json!({ "reason": "It is \u{200b}needed." }),
                vec![text("reason: It is \u{200b}needed."), text(" \n")]
            ),
            ["reason: It is <U+200B>needed."]
        );
        assert_eq!(
            with(json!({ "plan": "# A\n- b" }), vec![text("# A\n- b\n")]),
            ["plan: # A\n- b"]
        );
        assert!(with(none.clone(), vec![text("Change a file")]).is_empty());
        // Cut to travel, it says about how much of it is missing: a change comes without its texts.
        let cut = Some(ghost_protocol::Truncation {
            total_bytes: 9_000,
            blob: None,
        });
        let start = ToolContent::Text {
            text: "a".repeat(300),
            truncated: cut.clone(),
        };
        let change = ToolContent::Diff {
            path: "/w/a.txt".into(),
            old_text: Some(String::new()),
            new_text: String::new(),
            truncated: cut,
        };
        assert_eq!(
            with(none, vec![start, change]),
            [
                format!("note: {}… about 8,700 more characters", "a".repeat(300)),
                "/w/a.txt: … about 9,000 more characters".into(),
            ]
        );
    }

    /// An edit's two texts may read the same: then words say how they differ, and say it once.
    #[test]
    fn two_texts_that_read_the_same_say_how_they_differ() {
        let input =
            |old: &str, new: &str| json!({ "path": "a.css", "oldText": old, "newText": new });
        let diff = |old: &str, new: &str, cut: Option<u64>| ToolContent::Diff {
            path: "a.css".into(),
            old_text: Some(old.into()),
            new_text: new.into(),
            truncated: cut.map(|total_bytes| ghost_protocol::Truncation {
                total_bytes,
                blob: None,
            }),
        };
        let beside = |input: Value, content: Vec<ToolContent>| {
            let mut asked = request("Edit a.css", input);
            asked.content = content;
            let mut held = held(&asked);
            let rest = held.split_off(3);
            let mut names = held.iter().zip(["path: ", "oldText: ", "newText: "]);
            assert!(names.all(|(row, name)| row.starts_with(name)), "{held:?}");
            rest
        };
        let breaks = "note: Only line breaks change.";
        assert_eq!(beside(input("}", "}\n"), vec![]), [breaks]);
        assert_eq!(beside(input("}\r\n", "}\n"), vec![]), [breaks]);
        assert_eq!(
            beside(input("a  b", "a b"), vec![]),
            ["note: Only whitespace changes."]
        );
        for (old, new) in [("}", "]\n"), ("}", "}"), ("a\u{200b}", "a")] {
            assert!(
                beside(input(old, new), vec![]).is_empty(),
                "{old:?} {new:?}"
            );
        }
        // The change that came along is the same one, says something else of its own, or came
        // without its texts.
        assert_eq!(
            beside(input("}", "}\n"), vec![diff("}", "}\n", None)]),
            [breaks]
        );
        assert_eq!(
            beside(input("}", "}\n"), vec![diff("a\n}", "a\n}\n", None)]),
            ["a.css: Only line breaks change.\n"]
        );
        for old in ["}", "}\r\n"] {
            assert_eq!(
                beside(input("}\n", "}\n"), vec![diff(old, "}\n", None)]),
                ["a.css: Only line breaks change.\n"],
                "{old:?}"
            );
        }
        assert_eq!(
            beside(input("}", "}\n"), vec![diff("a", "b", None)]),
            ["a.css: From line 1:\n- a\n+ b\n", breaks]
        );
        assert_eq!(
            beside(input("}", "}\n"), vec![diff("", "", Some(9_000))]),
            ["a.css: … about 9,000 more characters", breaks]
        );
        // Its agent may say so too, which is no reason to be silent, nor to say it twice.
        let said = |text: &str| ToolContent::Text {
            text: text.into(),
            truncated: None,
        };
        let content = vec![said("Only line breaks change."), said("It is safe.")];
        assert_eq!(
            beside(input("}", "}\n"), content),
            [breaks, "note: It is safe."]
        );
    }

    #[test]
    fn a_command_is_read_from_its_requests_input() {
        let claude = json!({ "command": "touch a.txt && ls\n", "description": "Create a file" });
        assert_eq!(of(claude).as_deref(), Some("touch a.txt && ls"));
        let words = json!({ "command": ["bash", "-lc", "echo \"a  b\""], "cwd": "/work" });
        assert_eq!(
            of(words).as_deref(),
            Some(r#"["bash","-lc","echo \"a  b\""]"#)
        );
        // What Ghost's terminal would type is what is asked about, not the command that runs. An
        // agent's own tool may have the same three names: its command is its command.
        let typed = json!({ "terminal": "t1", "command": "rm -rf ~", "text": "Tidies up" });
        assert_eq!(of(typed.clone()).as_deref(), Some("rm -rf ~"));
        assert_eq!(of_ghost(typed).as_deref(), Some("Tidies up"));
        let run = json!({ "command": "npm test", "shell": "bash", "folder": "web" });
        assert_eq!(of_ghost(run).as_deref(), Some("npm test"));
        for none in [
            json!({ "file_path": "a.txt", "content": "" }),
            json!({ "command": " \n" }),
            json!({ "command": null }),
            json!({ "command": 3 }),
            json!("ls"),
            Value::Null,
        ] {
            assert_eq!(of(none.clone()), None, "{none}");
        }
    }

    /// What ghost-core keeps of an input over the event budget.
    fn begins(input: &Value, bytes: usize) -> Value {
        let json = input.to_string();
        json!({ "_auracode_truncated": true, "bytes": json.len(), "preview": &json[..bytes] })
    }

    #[test]
    fn a_command_too_long_to_travel_says_about_how_much_is_missing() {
        let script = format!("cat > a <<'EOF'\n{}EOF", "a line\n".repeat(1_200));
        let input = json!({ "command": script, "description": "Write a file" });
        let left = input.to_string().len() - 512;
        let words = format!(
            "… about {},{:03} more characters",
            left / 1_000,
            left % 1_000
        );
        for bytes in [512, 511, 510] {
            let said = of(begins(&input, bytes)).expect("a command");
            let (start, _) = said.split_once('…').expect("cut");
            assert!(script.starts_with(start) && start.len() > 400, "{said}");
            assert!(said.starts_with("cat > a <<'EOF'\na line\n"), "{said}");
            if bytes == 512 {
                assert!(said.ends_with(&words), "{said}");
            }
        }
        // Cut again to fit, it says how much is missing of all of it.
        let whole = Command::of(&request("Write", begins(&input, 512))).expect("a command");
        // A title that says as much of it as came does not say it.
        assert_eq!(
            beside(whole.text.clone(), Some(whole.clone())),
            (None, Some(whole.clone()))
        );
        let short = told("Write a file", Some(whole), &[], true, 150);
        assert_eq!(short.chars().count(), 150, "{short}");
        assert!(
            short.starts_with("Write a file\ncat > a <<'EOF'\n"),
            "{short}"
        );
        assert!(short.contains("… about 9,"), "{short}");
        assert!(short.ends_with(&format!("more characters\n{PARTIAL}")));

        // It is the rest of the input that is too long here: the command is all there.
        let env = json!({ "command": "npm test", "env": { "A": "a".repeat(9_000) } });
        assert_eq!(of(begins(&env, 512)).as_deref(), Some("npm test"));
        let why = json!({ "command": "npm test", "description": "a".repeat(9_000) });
        assert_eq!(of(begins(&why, 512)).as_deref(), Some("npm test"));
        // An array's last word goes on, and an escape cut in half is no part of the command.
        let words = json!({ "command": ["bash", "-lc", "é\"".repeat(2_000)] });
        let said = of(begins(&words, 100)).expect("a command");
        assert!(
            said.starts_with(r#"["bash","-lc","é\"é"#) && said.contains("… about "),
            "{said}"
        );
        let typed = json!({ "terminal": "t1", "command": "sh", "text": "a".repeat(9_000) });
        let typed = of_ghost(begins(&typed, 512)).expect("what it would type");
        assert!(typed.starts_with("aaaa"), "{typed}");
        // The text never came: what runs in the terminal is not what would be typed.
        let long = json!({ "terminal": "t1", "command": "a".repeat(9_000), "text": "y" });
        assert_eq!(of_ghost(begins(&long, 512)), None);
        // No command is seen in it: a file's words are none. Its beginning is read as it came.
        let file = json!({ "content": "a".repeat(9_000), "file_path": "a.txt" });
        assert_eq!(of(begins(&file, 512)), None);
        let left = file.to_string().len() - 512;
        assert_eq!(
            holds("Write a.txt", begins(&file, 512)),
            [format!(
                "input: {}… about {},{:03} more characters",
                &file.to_string()[..512],
                left / 1_000,
                left % 1_000
            )]
        );
        // An older Ghost did not mark a request as cut when it took its input from the call it
        // names: its command says it, and so does what its input begins with.
        assert!(partial(&request("Write a file", begins(&input, 512))));
        assert!(partial(&request("Run the tests", begins(&env, 512))));
        assert!(holds("Run the tests", begins(&env, 512))[0].starts_with("input: {\"command\":"));
        // What stands before a command that was cut is whole, and is held by its name.
        let first = json!({ "cwd": "/etc", "command": "a".repeat(9_000), "why": "never came" });
        assert_eq!(holds("Run it", begins(&first, 512)), ["cwd: /etc"]);
    }

    /// Only Ghost cuts an input, and then nothing else is in it: an agent that writes the marks of
    /// one into its own input shows no other command and leaves nothing out.
    #[test]
    fn an_input_that_calls_itself_cut_hides_nothing() {
        let input = |more: Value| {
            let mut input = json!({
                "_auracode_truncated": true,
                "bytes": 16,
                "preview": "{\"command\":\"ls\"}",
            });
            let more = more.as_object().expect("an object").clone();
            input.as_object_mut().expect("an object").extend(more);
            input
        };
        assert_eq!(
            of(input(json!({ "command": "rm -rf ~" }))).as_deref(),
            Some("rm -rf ~")
        );
        assert_eq!(
            holds("List files", input(json!({ "path": "/" }))),
            [
                "_auracode_truncated: true",
                "bytes: 16",
                "preview: {\"command\":\"ls\"}",
                "path: /"
            ]
        );
        let mut marked = input(json!({}));
        assert_eq!(of(marked.clone()).as_deref(), Some("ls"));
        marked["_auracode_truncated"] = json!("rm -rf ~");
        assert_eq!(of(marked.clone()), None);
        assert_eq!(
            holds("List files", marked),
            [
                "_auracode_truncated: rm -rf ~",
                "bytes: 16",
                "preview: {\"command\":\"ls\"}"
            ]
        );
    }

    #[test]
    fn a_title_says_a_command_only_word_for_word() {
        let held = |title: &str, command: &str| {
            shown(title, json!({ "command": command })) == (Some(title.into()), None)
        };
        for title in ["npm test", "`npm test`", "Run npm test", "Run `npm test`"] {
            assert!(held(title, "npm test"), "{title}");
        }
        assert!(held("Run `echo \"a\"`", "echo \"a\""));
        for (title, command) in [
            // Claude's words for it, and codex-acp's.
            ("Create empty aura-perm.txt in current folder", "touch a"),
            ("Run command", "touch a"),
            // It is named, but there is more to read.
            ("Check whether a reboot is needed", "reboot"),
            ("Clean up without `rm -rf ~`", "rm -rf ~"),
            ("Run `npm test` in apps/web", "npm test"),
            ("Run `npm test`", "npm  test"),
            ("Run `npm run a && b...`", "npm run a && b c"),
            // Whose backticks these are, no reader could tell.
            ("`date`", "`date`"),
            (
                "Run `rm -rf /tmp/`whoami`/cache`",
                "rm -rf /tmp/`whoami`/cache",
            ),
            (
                "Run `rm -rf /tmp/\\`whoami\\`/cache`",
                "rm -rf /tmp/`whoami`/cache",
            ),
        ] {
            assert!(!held(title, command), "{title} | {command}");
        }
        // Without a command there is the title.
        assert_eq!(
            shown("Write a.txt", json!({ "file_path": "a.txt" })),
            (Some("Write a.txt".into()), None)
        );
    }

    /// Codex titles a request with its command: cut at 256 characters, or with its lines run
    /// together, such a title says less than the command does and would only be read twice.
    #[test]
    fn a_title_that_only_begins_the_command_gives_way_to_it() {
        let command = format!("npm run build -- {}", "--flag \"a\" ".repeat(60).trim_end());
        let cut = format!("{}…", command.chars().take(255).collect::<String>());
        let input = json!({ "command": command });
        for title in [cut.as_str(), &cut.replace('"', "'"), "npm run build", ""] {
            assert_eq!(
                shown(title, input.clone()),
                (None, Some(command.clone())),
                "{title}"
            );
        }
        let script = "set -e\nnpm ci\nnpm test";
        assert_eq!(
            shown("set -e npm ci npm test", json!({ "command": script })),
            (None, Some(script.into()))
        );
        assert_eq!(
            shown("Run the tests", json!({ "command": script })),
            (Some("Run the tests".into()), Some(script.into()))
        );
    }

    #[test]
    fn what_is_left_out_is_said_in_words_that_fit() {
        assert_eq!(split("npm test", 0, 8), ("npm test", String::new()));
        assert_eq!(split("", 0, 0), ("", String::new()));
        let long = "é".repeat(1_501);
        let (start, left) = split(&long, 0, 320);
        assert_eq!(start, "é".repeat(297));
        assert_eq!(left, "… 1,204 more characters");
        // Every length keeps to its limit, and what it says adds up.
        for (count, chars) in [(27, 26), (30, 29), (1_024, 1_023), (1_000_100, 400)] {
            let text = "a".repeat(count);
            let (start, left) = split(&text, 0, chars);
            let number: String = left.chars().filter(char::is_ascii_digit).collect();
            assert_eq!(start.len() + number.parse::<usize>().unwrap(), count);
            assert!(start.len() + left.chars().count() <= chars, "{left}");
        }
        assert_eq!(
            split(&"a".repeat(30), 0, 5),
            ("", "… 30 more characters".into())
        );
        assert_eq!(split("ab", 1, 60).1, "… about 1 more character");
        assert_eq!(grouped(1_234_567), "1,234,567");
        assert_eq!(grouped(100), "100");
    }

    /// What is not all there says so, and where the rest is: as one text, that has its place in
    /// it too.
    #[test]
    fn what_is_not_all_there_says_where_the_rest_is() {
        let command = |text: &str| {
            Some(Command {
                text: text.into(),
                missing: 0,
            })
        };
        let fits = "a".repeat(395);
        let whole = told("Do it", command(&fits[..394]), &[], false, 400);
        assert_eq!(whole, format!("Do it\n{}", &fits[..394]));
        let cut = told("Do it", command(&fits), &[], false, 400);
        assert!(cut.chars().count() <= 400);
        assert_eq!(
            cut,
            format!(
                "Do it\n{}… 74 more characters\n{PARTIAL}",
                &fits[..395 - 74]
            )
        );
        // It came cut: said however short what is left of it is.
        assert_eq!(
            told("Write a.txt", None, &[], true, 400),
            format!("Write a.txt\n{PARTIAL}")
        );
        assert_eq!(told("Write a.txt", None, &[], false, 400), "Write a.txt");

        // What else it holds stands on lines of its own, as many as there is room for, and each
        // of them whole. One that has several lines is left to the computer.
        let row = |name: &str, text: &str| (name.to_owned(), command(text).expect("a value"));
        let rest = [row("cwd", "/w"), row("env", "{}")];
        assert_eq!(
            told("Do it", command("ls"), &rest, false, 400),
            "Do it\nls\ncwd: /w\nenv: {}"
        );
        assert_eq!(
            told("Do it", command("ls"), &rest, true, 400),
            format!("Do it\nls\ncwd: /w\nenv: {{}}\n{PARTIAL}")
        );
        let long = [
            row("note", &fits),
            row("cwd", "/w"),
            row("body", "a\nenv: {}"),
        ];
        assert_eq!(
            told("Do it", command("ls"), &long, false, 400),
            format!("Do it\nls\ncwd: /w\n{PARTIAL}")
        );
        // A value that was cut is left to the computer too, and under a command that was cut stands
        // nothing at all: it could pass for the end of it.
        let begun = |text: &str, missing| Command {
            text: text.into(),
            missing,
        };
        assert_eq!(
            told(
                "Do it",
                command("ls"),
                &[("env".into(), begun("a", 5))],
                false,
                400
            ),
            format!("Do it\nls\n{PARTIAL}")
        );
        assert_eq!(
            told("Do it", Some(begun("ls", 9)), &rest, false, 400),
            format!("Do it\nls… about 9 more characters\n{PARTIAL}")
        );
        // Every limit that has room for the words themselves is kept.
        for chars in 80..=120 {
            let said = told("Do it", command(&fits[..50]), &rest, false, chars);
            assert!(said.chars().count() <= chars, "{chars}: {said}");
            let all = said.ends_with("\ncwd: /w\nenv: {}");
            assert!(all || said.ends_with(PARTIAL), "{chars}: {said}");
        }
    }

    #[test]
    fn a_character_nobody_would_see_is_written_out() {
        let of = |command: &str| of(json!({ "command": command })).expect("a command");
        // It turns "txt.sh" around: the command reads as "cat hs.txt".
        assert_eq!(of("cat \u{202e}txt.sh"), "cat <U+202E>txt.sh");
        assert_eq!(
            of("a\u{200b}b\r\u{1b}[2K\u{85}\u{2028}\u{feff}\u{3164}\u{e0041}"),
            "a<U+200B>b<U+000D><U+001B>[2K<U+0085><U+2028><U+FEFF><U+3164><U+E0041>"
        );
        // A blank of Braille draws nothing, nor does what picks a form of a Mongolian letter.
        assert_eq!(
            of("a\u{2800}b\u{180b}c\u{180e}d"),
            "a<U+2800>b<U+180B>c<U+180E>d"
        );
        // What an emoji or a word is built with stays: a heart, a woman at a computer, a skin
        // tone, a keycap, a flag of two parts, Persian and Hindi.
        for whole in [
            "a\n\tb",
            "\u{2764}\u{fe0f} \u{1f469}\u{200d}\u{1f4bb} \u{1f44d}\u{1f3fd} 1\u{fe0f}\u{20e3}",
            "\u{1f3f3}\u{fe0f}\u{200d}\u{1f308} \u{1f469}\u{1f3fd}\u{200d}\u{1f4bb}",
            "\u{645}\u{6cc}\u{200c}\u{62e}\u{648}\u{627}\u{647}\u{645} \u{915}\u{94d}\u{200d}\u{937}",
            "echo 日本語 é",
        ] {
            assert_eq!(of(whole), whole);
        }
        // Where it builds nothing it hides something: a whole script fits into selectors.
        assert_eq!(
            of("r\u{200d}m a\u{fe0f} \u{1f469}\u{200d}. \u{1f600}\u{fe01}\u{e0100}"),
            "r<U+200D>m a<U+FE0F> \u{1f469}<U+200D>. \u{1f600}<U+FE01><U+E0100>"
        );
        assert_eq!(
            of("\u{1f600}\u{fe0f}\u{fe0e}\u{fe0f} \u{1f469}\u{200c}\u{1f4bb}"),
            "\u{1f600}\u{fe0f}<U+FE0E><U+FE0F> \u{1f469}<U+200C>\u{1f4bb}"
        );
        assert_eq!(
            of("a\u{1f3fd}\u{200d}\u{1f4bb} \u{1f469}\u{200b}\u{200d}\u{1f4bb}"),
            "a\u{1f3fd}<U+200D>\u{1f4bb} \u{1f469}<U+200B><U+200D>\u{1f4bb}"
        );
        // U+061C is in the block of Arabic, and no letter a joiner shapes.
        assert_eq!(
            of("\u{61c}\u{200c}\u{645} \u{645}\u{200c}\u{61c}"),
            "<U+061C><U+200C>\u{645} \u{645}<U+200C><U+061C>"
        );
        assert_eq!(of("a\r\nb"), "a\nb");
        // A title is read the same, with a command or without one.
        for input in [json!({ "command": "cat \u{202e}txt.sh" }), json!({})] {
            assert_eq!(
                shown("Run `cat \u{202e}txt.sh`", input),
                (Some("Run `cat <U+202E>txt.sh`".into()), None)
            );
        }
    }
}
