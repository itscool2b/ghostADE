//! What a permission would do, for whoever answers it away from the window: a bot, its
//! call-back, the phone's Inbox and its notifications. A request's title is its agent's own
//! words: Claude's says what a command is for ("Create an empty file"), codex-acp's says "Run
//! command". Nobody may allow what they were not shown, so the command stands beside every title
//! that does not hold it word for word, and where it is cut, words say how much more there is.
//! Without a command, a bot reads all that the request holds ([`rows`]), and the others say that
//! there is more ([`partial`]). The window has the same rule in
//! `apps/desktop/src/lib/chat/asked.ts`.

use ghost_protocol::{PermissionRequest, ToolContent};
use serde_json::Value;

use crate::render;

/// What a title says that is only the beginning of its command: Ghost's words, beside all of it.
pub const RUN_THIS: &str = "Run this command";
/// Said under a request that is not all there: it was cut to travel or to fit where it is read,
/// or its input is not shown there. It can be answered all the same.
pub const PARTIAL: &str = "This is not all of it: the rest is on the computer.";
/// A value longer than this is set out over several lines, as in the window.
const LINE: usize = 240;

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
        // Ghost's own terminal names the command it would type into; what it types is asked about.
        let typed = input.get("terminal").is_some() && input.get("text").is_some();
        let key = if typed { "text" } else { "command" };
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

/// All that a request without a command holds, by the names its agent gives it: each value of its
/// input, and what came along that the input does not say. Nothing where the title says every one
/// of them word for word: they are all of it, all after its first word ("Read a.txt"), or stand
/// between backticks in it.
pub fn rows(request: &PermissionRequest) -> Vec<(String, Command)> {
    if Command::of(request).is_some() {
        return Vec::new();
    }
    let row = |name: &str, text: &str, missing| {
        let text = seen(text);
        // A name is one line, whatever is in it.
        let name = seen(name).replace('\n', "<U+000A>");
        (name, Command { text, missing })
    };
    let raw = request.raw_input.as_ref().filter(|raw| !raw.is_null());
    let mut rows: Vec<_> = match (raw.and_then(start_of), raw) {
        (Some((start, missing)), _) => vec![row("input", start, missing)],
        (None, Some(Value::Object(input))) => input
            .iter()
            .filter(|(_, value)| !value.is_null())
            .map(|(name, value)| row(name, &written(value), 0))
            .collect(),
        (None, Some(raw)) => vec![row("input", &written(raw), 0)],
        (None, None) => Vec::new(),
    };
    for entry in &request.content {
        let (name, says, truncated) = match entry {
            ToolContent::Text { text, truncated } => ("note", text, truncated),
            ToolContent::Terminal {
                output, truncated, ..
            } => ("note", output, truncated),
            ToolContent::Diff {
                path,
                new_text,
                truncated,
                ..
            } => (path.as_str(), new_text, truncated),
        };
        let text = match entry {
            // One too long to travel comes without its texts.
            ToolContent::Diff {
                old_text,
                truncated: None,
                ..
            } => render::change(old_text.as_deref(), Some(says), usize::MAX),
            _ => says.clone(),
        };
        let missing = truncated.as_ref().map_or(0, |all| {
            usize::try_from(all.total_bytes)
                .unwrap_or(usize::MAX)
                .saturating_sub(text.len())
        });
        let says = seen(says.trim());
        let again = rows.iter().any(|(name, value)| {
            says == value.text.trim() || says == format!("{name}: {}", value.text)
        });
        if missing > 0 || !(again || text.trim().is_empty()) {
            rows.push(row(name, &text, missing));
        }
    }
    let title = flat(&seen(&request.title));
    let named = title.split_once(' ').map_or("", |(_, named)| named);
    let said = |text: &str| {
        let mut between = title.split('`').skip(1).step_by(2);
        text == title || text == named || between.any(|code| code == text)
    };
    if rows
        .iter()
        .all(|(_, row)| row.missing == 0 && said(&row.text))
    {
        rows.clear();
    }
    rows
}

/// Whether a request holds more than its title and its command say: it was cut to travel, or it
/// has [`rows`].
pub fn partial(request: &PermissionRequest) -> bool {
    request.truncated.is_some()
        || Command::of(request).is_some_and(|command| command.missing > 0)
        || !rows(request).is_empty()
}

/// What is asked as one text of at most `chars` characters: `title`, the command on the lines
/// after it, and [`PARTIAL`] on the last where that is not all, be it cut here or `partial`.
pub fn told(title: &str, command: Option<Command>, partial: bool, chars: usize) -> String {
    let (text, missing) = match command {
        Some(command) => (format!("{title}\n{}", command.text), command.missing),
        None => (title.to_owned(), 0),
    };
    if !partial && split(&text, missing, chars).1.is_empty() {
        return text;
    }
    let (start, left) = split(&text, missing, chars.saturating_sub(PARTIAL.len() + 1));
    format!("{start}{left}\n{PARTIAL}")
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
fn grouped(number: usize) -> String {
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

/// An input over the event budget travels as its beginning (`shrink_raw` in ghost-core's
/// normalize.rs): that, and how many bytes never came. It has these three names alone: with
/// another beside them it is its agent's own input, and nothing of it may hide behind them.
fn start_of(raw: &Value) -> Option<(&str, usize)> {
    let raw = raw.as_object().filter(|raw| raw.len() == 3)?;
    raw.get("_auracode_truncated")?;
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
fn seen(text: &str) -> String {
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
    use ghost_protocol::{PermissionOption, PermissionOptionKind, ToolKind};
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

    /// The title and the command beside it, as they are shown.
    fn shown(title: &str, input: Value) -> (Option<String>, Option<String>) {
        let (title, command) = beside(title.into(), Command::of(&request(title, input)));
        (title, command.map(|command| command.cut(usize::MAX)))
    }

    /// What a request without a command holds, a line for each name and its value.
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
        // A command stands beside its title by itself, and nothing has nothing to say.
        let command = json!({ "command": "ls", "cwd": "/w" });
        for none in [command, json!({}), json!({ "a": null }), Value::Null] {
            assert!(holds("Go on", none.clone()).is_empty(), "{none}");
        }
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
        let find = json!({ "pattern": "**/*.ts", "path": "src" });
        assert!(holds("Find `src` `**/*.ts`", find).is_empty());

        for (title, input) in [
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
        // What the input says is not read twice: a change's new text (Claude), a field that is
        // sent as a sentence too (Codex), a plan.
        let edit = json!({ "file_path": "/w/a.txt", "old_string": "b", "new_string": "c\n" });
        assert_eq!(
            with(edit, vec![diff(Some("b"), "c\n")]),
            ["file_path: /w/a.txt", "old_string: b", "new_string: c\n"]
        );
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

    #[test]
    fn a_command_is_read_from_its_requests_input() {
        let claude = json!({ "command": "touch a.txt && ls\n", "description": "Create a file" });
        assert_eq!(of(claude).as_deref(), Some("touch a.txt && ls"));
        let words = json!({ "command": ["bash", "-lc", "echo \"a  b\""], "cwd": "/work" });
        assert_eq!(
            of(words).as_deref(),
            Some(r#"["bash","-lc","echo \"a  b\""]"#)
        );
        // What Ghost's terminal would type is what is asked about, not the command that runs.
        let typed = json!({ "terminal": "t1", "command": "npm run dev", "text": "rm -rf ~" });
        assert_eq!(of(typed).as_deref(), Some("rm -rf ~"));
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
        let short = told("Write a file", Some(whole), true, 150);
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
        assert!(of(begins(&typed, 512)).expect("text").starts_with("aaaa"));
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
        // A request that took its input from the call it names (render.rs) is not marked as cut:
        // its command says it.
        assert!(partial(&request("Write a file", begins(&input, 512))));
        assert!(!partial(&request("Run the tests", begins(&env, 512))));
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
        let whole = told("Do it", command(&fits[..394]), false, 400);
        assert_eq!(whole, format!("Do it\n{}", &fits[..394]));
        let cut = told("Do it", command(&fits), false, 400);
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
            told("Write a.txt", None, true, 400),
            format!("Write a.txt\n{PARTIAL}")
        );
        assert_eq!(told("Write a.txt", None, false, 400), "Write a.txt");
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
