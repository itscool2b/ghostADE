//! Reads an extension's `ghost-extension.json`. The file is a stranger's: every part of it is checked
//! before anything of it is shown, kept or started, and what is refused is refused with a sentence
//! that says what to change.
//!
//! What the reader guarantees to everybody after it: an id that can name a folder on every system,
//! texts of one line that show what they are, programs named by a word from the PATH or by a path
//! inside the folder, arguments that lead nowhere outside it, never a line for a shell, and limits
//! on all of it.

use ghost_protocol::extensions::{
    ExtensionCommand, ExtensionEvent, ExtensionFile, ExtensionOutput, ExtensionPlace,
    ExtensionRights, ExtensionTrigger,
};
use serde::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Number, Value};

/// The file's name in an extension's folder.
pub(crate) const FILE: &str = "ghost-extension.json";

/// The longest such file.
pub(crate) const MAX_BYTES: usize = 64 * 1024;

const MAX_ID: usize = 64;
const MAX_NAME: usize = 48;
const MAX_VERSION: usize = 32;
const MAX_DESCRIPTION: usize = 200;
const MAX_AUTHOR: usize = 80;
const MAX_HOMEPAGE: usize = 300;
const MAX_TITLE: usize = 60;
const MAX_COMMANDS: usize = 12;
const MAX_EVENTS: usize = 8;
const MAX_WORDS: usize = 32;
const MAX_WORD: usize = 1024;

/// How long a program may take when its file does not say, and the most the file may say.
pub(crate) const SECONDS: u32 = 60;
pub(crate) const MAX_SECONDS: u32 = 600;

/// How often a schedule may run: from every five minutes to once a week.
const MINUTES: std::ops::RangeInclusive<u64> = 5..=7 * 24 * 60;

/// The rights a file can ask for, as it writes them.
const RIGHTS: [&str; 7] = [
    "read",
    "chats",
    "full",
    "approve",
    "full_access",
    "ship",
    "ship_unasked",
];

/// Reads the file, or says in one sentence what is wrong with it.
pub(crate) fn read(bytes: &[u8]) -> Result<ExtensionFile, String> {
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "{FILE} is longer than {} KB, which is more than Ghost reads.",
            MAX_BYTES / 1024
        ));
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes)
        .map_err(|_| format!("{FILE} is not plain text. Save it as UTF-8."))?;
    let Strict(value) = serde_json::from_str(text)
        .map_err(|error| format!("{FILE} cannot be read: {}.", plain(&error.to_string())))?;
    file(&value).map_err(|error| format!("{FILE}: {error}"))
}

fn file(value: &Value) -> Result<ExtensionFile, String> {
    let top = Part::new(
        value,
        "",
        &[
            "$schema",
            "id",
            "name",
            "version",
            "description",
            "author",
            "homepage",
            "ghost",
            "rights",
            "commands",
            "events",
        ],
    )?;
    if let Some(schema) = top.object.get("$schema")
        && !schema.as_str().is_some_and(|text| text.len() <= MAX_WORD)
    {
        return Err("\"$schema\" has to be an address.".into());
    }
    let id = top.text("id")?;
    if id.len() < 3 {
        return Err("\"id\" has to be at least 3 characters.".into());
    }
    slug(id, "\"id\"", MAX_ID)?;
    let version = top.text("version")?;
    if !version_like(version) {
        return Err("\"version\" has to look like 1.0.0.".into());
    }
    let homepage = match top.object.get("homepage") {
        None => None,
        Some(_) => Some(address(top.text("homepage")?)?),
    };
    let ghost = match top.object.get("ghost") {
        None => None,
        Some(_) => {
            let text = top.text("ghost")?;
            let oldest = text
                .strip_prefix(">=")
                .map(str::trim)
                .filter(|oldest| numbers(oldest).is_some())
                .ok_or(
                    "\"ghost\" has to say the oldest Ghost it works with, such as \">=0.32\".",
                )?;
            Some(oldest.to_owned())
        }
    };
    let rights = match top.object.get("rights") {
        None => ExtensionRights::default(),
        Some(value) => rights(value)?,
    };
    let mut commands = Vec::new();
    for (index, value) in top.list("commands", MAX_COMMANDS)?.iter().enumerate() {
        let command = command(value, index + 1)?;
        if commands
            .iter()
            .any(|other: &ExtensionCommand| other.id == command.id)
        {
            return Err(format!(
                "Two commands have the id \"{}\". Give each its own.",
                command.id
            ));
        }
        commands.push(command);
    }
    let mut events = Vec::new();
    for (index, value) in top.list("events", MAX_EVENTS)?.iter().enumerate() {
        let event = event(value, index + 1)?;
        if events
            .iter()
            .any(|other: &ExtensionEvent| other.on == event.on)
        {
            return Err(format!(
                "\"{}\" is there twice under \"events\". One program can do both.",
                event.on.word()
            ));
        }
        events.push(event);
    }
    if commands.is_empty() && events.is_empty() {
        return Err(
            "It adds nothing yet. An extension needs at least one entry under \"commands\" or \"events\"."
                .into(),
        );
    }
    Ok(ExtensionFile {
        id: id.to_owned(),
        name: line(top.text("name")?, "\"name\"", MAX_NAME)?,
        version: version.to_owned(),
        description: line(top.text("description")?, "\"description\"", MAX_DESCRIPTION)?,
        author: line(top.text("author")?, "\"author\"", MAX_AUTHOR)?,
        homepage,
        ghost,
        rights,
        commands,
        events,
    })
}

fn command(value: &Value, number: usize) -> Result<ExtensionCommand, String> {
    let at = format!("Command {number}: ");
    let part = Part::new(
        value,
        &at,
        &["id", "title", "where", "run", "seconds", "output"],
    )?;
    let id = part.text("id")?;
    slug(id, &format!("{at}\"id\""), MAX_ID)?;
    let mut places = Vec::new();
    for place in part.list("where", 2)? {
        let place = match place.as_str() {
            Some("palette") => ExtensionPlace::Palette,
            Some("chat") => ExtensionPlace::Chat,
            _ => {
                return Err(format!(
                    "{at}\"where\" can hold \"palette\" and \"chat\", nothing else."
                ));
            }
        };
        if places.contains(&place) {
            return Err(format!("{at}\"where\" names the same place twice."));
        }
        places.push(place);
    }
    if places.is_empty() {
        return Err(format!(
            "{at}\"where\" has to say where it is shown: \"palette\", \"chat\" or both."
        ));
    }
    let for_a_chat = places.contains(&ExtensionPlace::Chat);
    let output = match part.object.get("output") {
        None if for_a_chat => ExtensionOutput::Card,
        None => ExtensionOutput::Log,
        Some(value) => match value.as_str() {
            Some("card") if for_a_chat => ExtensionOutput::Card,
            Some("card") => {
                return Err(format!(
                    "{at}Only a command with \"chat\" in its \"where\" runs for a chat, so this one has nowhere to put a card. Use \"clipboard\" or \"log\"."
                ));
            }
            Some("clipboard") => ExtensionOutput::Clipboard,
            Some("log") => ExtensionOutput::Log,
            _ => {
                return Err(format!(
                    "{at}\"output\" can be \"card\", \"clipboard\" or \"log\"."
                ));
            }
        },
    };
    Ok(ExtensionCommand {
        id: id.to_owned(),
        title: line(part.text("title")?, &format!("{at}\"title\""), MAX_TITLE)?,
        places,
        run: run(&part)?,
        seconds: seconds(&part)?,
        output,
    })
}

fn event(value: &Value, number: usize) -> Result<ExtensionEvent, String> {
    let at = format!("Event {number}: ");
    let part = Part::new(
        value,
        &at,
        &["on", "every_minutes", "run", "seconds", "output"],
    )?;
    let on = match part.text("on")? {
        "chat_finished" => ExtensionTrigger::ChatFinished,
        "chat_asks" => ExtensionTrigger::ChatAsks,
        "chat_failed" => ExtensionTrigger::ChatFailed,
        "checks_failed" => ExtensionTrigger::ChecksFailed,
        "schedule" => ExtensionTrigger::Schedule,
        other => {
            return Err(format!(
                "{at}Ghost does not know the event \"{}\". There are chat_finished, chat_asks, chat_failed, checks_failed and schedule.",
                shown(other)
            ));
        }
    };
    let scheduled = on == ExtensionTrigger::Schedule;
    let every_minutes = match part.object.get("every_minutes") {
        Some(_) if !scheduled => {
            return Err(format!("{at}\"every_minutes\" belongs to a schedule."));
        }
        None if scheduled => {
            return Err(format!(
                "{at}A schedule needs \"every_minutes\", from {} to {}.",
                MINUTES.start(),
                MINUTES.end()
            ));
        }
        None => None,
        Some(value) => Some(
            value
                .as_u64()
                .filter(|minutes| MINUTES.contains(minutes))
                .and_then(|minutes| u32::try_from(minutes).ok())
                .ok_or_else(|| {
                    format!(
                        "{at}\"every_minutes\" has to be a whole number from {} to {}.",
                        MINUTES.start(),
                        MINUTES.end()
                    )
                })?,
        ),
    };
    let output = match part.object.get("output") {
        // A schedule has no chat to put a card under.
        None if scheduled => ExtensionOutput::Log,
        None => ExtensionOutput::Card,
        Some(value) => match value.as_str() {
            Some("log") => ExtensionOutput::Log,
            Some("card") if !scheduled => ExtensionOutput::Card,
            Some("card") => {
                return Err(format!(
                    "{at}A schedule runs for no chat, so it has nowhere to put a card. Use \"log\"."
                ));
            }
            Some("clipboard") => {
                return Err(format!(
                    "{at}Only a command the person presses may write to the clipboard."
                ));
            }
            _ => return Err(format!("{at}\"output\" can be \"card\" or \"log\".")),
        },
    };
    Ok(ExtensionEvent {
        on,
        every_minutes,
        run: run(&part)?,
        seconds: seconds(&part)?,
        output,
    })
}

fn rights(value: &Value) -> Result<ExtensionRights, String> {
    let part = Part::new(value, "\"rights\": ", &RIGHTS)?;
    let flag = |name: &str| match part.object.get(name) {
        None => Ok(false),
        Some(Value::Bool(flag)) => Ok(*flag),
        Some(_) => Err(format!(
            "\"rights\": \"{name}\" has to be true or false, without quotes."
        )),
    };
    let rights = ExtensionRights {
        read: flag("read")?,
        chats: flag("chats")?,
        full: flag("full")?,
        approve: flag("approve")?,
        full_access: flag("full_access")?,
        ship: flag("ship")?,
        ship_unasked: flag("ship_unasked")?,
    };
    if rights.full_access && !rights.full {
        return Err("\"rights\": \"full_access\" needs \"full\" as well.".into());
    }
    if rights.full_access && !rights.approve {
        return Err("\"rights\": \"full_access\" also needs \"approve\".".into());
    }
    if rights.ship_unasked && !rights.ship {
        return Err("\"rights\": \"ship_unasked\" needs \"ship\" as well.".into());
    }
    Ok(rights.whole())
}

/// One object of the file, whose fields are all known.
struct Part<'a> {
    object: &'a Map<String, Value>,
    /// Where it is, said before every sentence about it; empty for the whole file.
    at: String,
}

impl<'a> Part<'a> {
    fn new(value: &'a Value, at: &str, known: &[&str]) -> Result<Part<'a>, String> {
        let Value::Object(object) = value else {
            return Err(format!(
                "{at}It has to be a list of names and values in curly brackets."
            ));
        };
        if let Some(unknown) = object.keys().find(|name| !known.contains(&name.as_str())) {
            return Err(format!(
                "{at}Ghost does not know \"{}\". Take it out, or check how it is spelled.",
                shown(unknown)
            ));
        }
        Ok(Part {
            object,
            at: at.to_owned(),
        })
    }

    /// A text that has to be there.
    fn text(&self, name: &str) -> Result<&'a str, String> {
        match self.object.get(name) {
            None => Err(format!("{}\"{name}\" is missing.", self.at)),
            Some(Value::String(text)) => Ok(text),
            Some(_) => Err(format!("{}\"{name}\" has to be a text.", self.at)),
        }
    }

    /// A list that may be left out.
    fn list(&self, name: &str, most: usize) -> Result<&'a [Value], String> {
        match self.object.get(name) {
            None => Ok(&[]),
            Some(Value::Array(values)) if values.len() <= most => Ok(values),
            Some(Value::Array(_)) => Err(format!(
                "{}\"{name}\" holds more than {most} entries.",
                self.at
            )),
            Some(_) => Err(format!(
                "{}\"{name}\" has to be a list in square brackets.",
                self.at
            )),
        }
    }
}

fn seconds(part: &Part) -> Result<u32, String> {
    match part.object.get("seconds") {
        None => Ok(SECONDS),
        Some(value) => value
            .as_u64()
            .and_then(|seconds| u32::try_from(seconds).ok())
            .filter(|seconds| (1..=MAX_SECONDS).contains(seconds))
            .ok_or_else(|| {
                format!(
                    "{}\"seconds\" has to be a whole number from 1 to {MAX_SECONDS}.",
                    part.at
                )
            }),
    }
}

/// The program and its arguments.
fn run(part: &Part) -> Result<Vec<String>, String> {
    let at = &part.at;
    let example = "such as [\"node\", \"main.mjs\"]";
    match part.object.get("run") {
        None => return Err(format!("{at}\"run\" is missing.")),
        Some(Value::String(_)) => {
            return Err(format!(
                "{at}\"run\" has to be a list of words, {example}. Ghost never passes a line to a shell."
            ));
        }
        Some(Value::Array(_)) => {}
        Some(_) => return Err(format!("{at}\"run\" has to be a list of words, {example}.")),
    }
    let mut words = Vec::new();
    for value in part.list("run", MAX_WORDS)? {
        let Some(word) = value.as_str() else {
            return Err(format!(
                "{at}Every entry of \"run\" has to be a text, {example}."
            ));
        };
        if word.len() > MAX_WORD {
            return Err(format!(
                "{at}An entry of \"run\" is longer than {MAX_WORD} characters."
            ));
        }
        if word.chars().any(|c| c.is_control() || hidden(c)) {
            return Err(format!(
                "{at}An entry of \"run\" holds characters that cannot be seen."
            ));
        }
        words.push(word.to_owned());
    }
    let Some((program, arguments)) = words.split_first() else {
        return Err(format!("{at}\"run\" is empty. Name a program, {example}."));
    };
    program_word(program).map_err(|error| format!("{at}{error}"))?;
    for argument in arguments {
        if leads_out(argument) {
            return Err(format!(
                "{at}\"{}\" leads out of the extension's folder. Everything it runs has to be inside.",
                shown(argument)
            ));
        }
    }
    honest(program, arguments).map_err(|error| format!("{at}{error}"))?;
    Ok(words)
}

/// The program itself: a word that is looked up on the PATH, or a path inside the folder, which has
/// a `/` in it.
fn program_word(program: &str) -> Result<(), String> {
    if program.contains('\\') {
        return Err(
            "Write the path of the program with /, so that it works on every system.".into(),
        );
    }
    if leads_out(program) {
        return Err(format!(
            "The program \"{}\" is outside the extension's folder. Name one from the PATH, or one inside the folder.",
            shown(program)
        ));
    }
    if program.contains('/') {
        return match inside(program) {
            Some(_) => Ok(()),
            None => Err(format!("\"{}\" is not the path of a file.", shown(program))),
        };
    }
    let plain = !program.is_empty()
        && !program.starts_with(['-', '.'])
        && program
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._+-".contains(&byte));
    if plain {
        Ok(())
    } else {
        Err(format!(
            "\"{}\" is not the name of a program. A file of the extension starts with ./",
            shown(program)
        ))
    }
}

/// The path inside the folder that `program` names, when it names one and not a word of the PATH:
/// its parts joined with `/`, without a leading `./`.
pub(crate) fn inside(program: &str) -> Option<String> {
    if !program.contains('/') {
        return None;
    }
    let path = program.strip_prefix("./").unwrap_or(program);
    let whole = !path.is_empty()
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..");
    whole.then(|| path.to_owned())
}

/// Whether an argument names a place outside the folder: a path from the root, from the home folder,
/// from a drive, a `file:` address, or one that goes up. `--name=value` is judged by its value too.
fn leads_out(word: &str) -> bool {
    let value = word.split_once('=').map(|(_, value)| value);
    [Some(word), value].into_iter().flatten().any(|text| {
        let bytes = text.as_bytes();
        text.starts_with(['/', '\\', '~'])
            || (bytes.len() >= 3
                && bytes[0].is_ascii_alphabetic()
                && bytes[1] == b':'
                && matches!(bytes[2], b'/' | b'\\'))
            || text
                .get(..5)
                .is_some_and(|start| start.eq_ignore_ascii_case("file:"))
            || text.split(['/', '\\']).any(|part| part == "..")
    })
}

/// Refuses the two ways to hide what runs: a line for a shell, and a program that fetches the code
/// when it starts. Whoever adds an extension says yes to its files; what runs has to be in them.
fn honest(program: &str, arguments: &[String]) -> Result<(), String> {
    let name = program.rsplit('/').next().unwrap_or(program);
    let name = name.to_ascii_lowercase();
    let name = [".exe", ".cmd", ".bat", ".com"]
        .iter()
        .find_map(|end| name.strip_suffix(end))
        .unwrap_or(&name);
    let first = arguments.first().map(String::as_str).unwrap_or_default();
    match name {
        "cmd" | "command" => {
            return Err(
                "\"run\" names a program, never a line for a shell. Name the file itself, such as ./run.cmd."
                    .into(),
            );
        }
        "sh" | "bash" | "dash" | "zsh" | "ksh" | "ash" | "fish" => {
            // `-c`, also among other letters (`-ec`), is what makes the next word a line.
            let line = arguments.iter().any(|argument| {
                argument == "--command"
                    || argument.starts_with("--command=")
                    || argument
                        .strip_prefix('-')
                        .is_some_and(|letters| !letters.starts_with('-') && letters.contains('c'))
            });
            if line || first.is_empty() {
                return Err(shell_line());
            }
        }
        "powershell" | "pwsh" => {
            let file = arguments
                .iter()
                .any(|argument| argument.eq_ignore_ascii_case("-file"));
            let line = arguments.iter().any(|argument| {
                let option = argument.to_ascii_lowercase();
                // PowerShell takes any beginning of an option's name.
                option.starts_with("-c") || option.starts_with("-e") && !option.starts_with("-ex")
            });
            if line || !file {
                return Err(shell_line());
            }
        }
        "npx" | "bunx" | "pnpx" | "uvx" | "pipx" | "npm" | "pnpm" | "yarn" | "corepack" | "pip"
        | "pip3" => return Err(fetches(name)),
        "bun" if matches!(first, "x" | "install" | "i" | "add") => return Err(fetches("bun")),
        "uv" if matches!(first, "tool" | "pip" | "add" | "sync") => return Err(fetches("uv")),
        "deno" | "go" | "cargo" => {
            let away = arguments.iter().any(|argument| {
                let argument = argument.to_ascii_lowercase();
                ["http:", "https:", "npm:", "jsr:"]
                    .iter()
                    .any(|scheme| argument.starts_with(scheme))
                    || matches!(argument.as_str(), "install" | "get")
            });
            if away {
                return Err(fetches(name));
            }
        }
        _ => {}
    }
    Ok(())
}

fn shell_line() -> String {
    "\"run\" names a program, never a line for a shell. Put the line into a file, and run that file, such as [\"sh\", \"run.sh\"] or [\"powershell\", \"-File\", \"run.ps1\"]."
        .into()
}

fn fetches(program: &str) -> String {
    format!(
        "{program} fetches code when it starts, so nobody could look at it first. Put the code into the extension's folder and run it from there."
    )
}

/// A name that can be a folder on every system: lowercase letters, digits and single hyphens
/// between them.
fn slug(text: &str, what: &str, most: usize) -> Result<(), String> {
    let shape = !text.is_empty()
        && text.len() <= most
        && !text.starts_with('-')
        && !text.ends_with('-')
        && !text.contains("--")
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    if !shape {
        return Err(format!(
            "{what} can hold lowercase letters, digits and hyphens between them, at most {most}, such as copy-last-answer."
        ));
    }
    if reserved(text) {
        return Err(format!(
            "{what} cannot be \"{text}\", which Windows keeps for itself."
        ));
    }
    Ok(())
}

/// The names Windows keeps for devices, whatever follows them after a dot.
pub(crate) fn reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    let stem = stem.to_ascii_lowercase();
    matches!(
        stem.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) || (stem.starts_with("com") || stem.starts_with("lpt"))
        && stem.chars().nth(3).is_some_and(|digit| {
            digit.is_ascii_digit() || matches!(digit, '\u{b9}' | '\u{b2}' | '\u{b3}')
        })
        && stem.chars().count() == 4
}

/// One line that shows what it is: no breaks, nothing invisible, nothing that turns the reading
/// direction around.
fn line(text: &str, what: &str, most: usize) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(format!("{what} is empty."));
    }
    if text.chars().count() > most {
        return Err(format!("{what} is longer than {most} characters."));
    }
    if text.chars().any(char::is_control) {
        return Err(format!("{what} has to be one line."));
    }
    if text.chars().any(hidden) || text.starts_with(joiner) || text.ends_with(joiner) {
        return Err(format!("{what} holds characters that cannot be seen."));
    }
    Ok(text.to_owned())
}

/// Characters that join letters or colour a picture character. Some languages write with them, so
/// they are fine inside a text.
fn joiner(c: char) -> bool {
    matches!(c, '\u{200c}' | '\u{200d}')
}

/// Characters that show nothing or change how those around them are shown.
pub(crate) fn hidden(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
        | '\u{180b}'..='\u{180f}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
        | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}' | '\u{feff}'
        | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' | '\u{1d173}'..='\u{1d17a}'
        | '\u{e0000}'..='\u{e0fff}')
}

/// An address the person can open: `https`, a host in plain letters, no sign-in inside it.
fn address(text: &str) -> Result<String, String> {
    let refused = "\"homepage\" has to be an https:// address.";
    let rest = text.strip_prefix("https://").ok_or(refused)?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let fine = text.len() <= MAX_HOMEPAGE
        && text.bytes().all(|byte| byte.is_ascii_graphic())
        && !text.contains(['"', '<', '>', '\\', '`', '{', '}', '|', '^'])
        && host.contains('.')
        && !host.starts_with(['.', '-'])
        && !host.ends_with(['.', '-'])
        && !host.contains("..")
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte));
    if fine {
        Ok(text.to_owned())
    } else {
        Err(refused.into())
    }
}

/// `1`, `1.2`, `1.2.3`, and any of them with `-beta.1` behind it.
fn version_like(text: &str) -> bool {
    let (number, label) = match text.split_once('-') {
        Some((number, label)) => (number, Some(label)),
        None => (text, None),
    };
    text.len() <= MAX_VERSION
        && numbers(number).is_some()
        && label.is_none_or(|label| {
            !label.is_empty()
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte))
        })
}

/// One to three numbers with dots between them; missing ones are zero.
fn numbers(text: &str) -> Option<[u32; 3]> {
    let mut read = [0; 3];
    for (count, part) in text.split('.').enumerate() {
        let digits = !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
        *read.get_mut(count)? = part.parse().ok().filter(|_| digits && part.len() <= 6)?;
    }
    Some(read)
}

/// Every program the file starts, with its arguments.
pub(crate) fn runs(file: &ExtensionFile) -> impl Iterator<Item = &Vec<String>> {
    let commands = file.commands.iter().map(|command| &command.run);
    commands.chain(file.events.iter().map(|event| &event.run))
}

/// Whether this Ghost is new enough for the file.
pub(crate) fn runs_on(file: &ExtensionFile, ghost: &str) -> Result<(), String> {
    let Some(oldest) = &file.ghost else {
        return Ok(());
    };
    // A build of its own (`0.32.0-dev`) counts as the version it is a build of.
    let running = ghost.split(['-', '+']).next().unwrap_or(ghost);
    match (numbers(oldest), numbers(running)) {
        (Some(oldest), Some(running)) if running >= oldest => Ok(()),
        _ => Err(format!(
            "{} needs Ghost {oldest} or newer. This is Ghost {running}.",
            file.name
        )),
    }
}

/// A word of the file as an error quotes it: short, and nothing in it that hides.
fn shown(text: &str) -> String {
    let mut short: String = text
        .chars()
        .map(|c| match c.is_control() || hidden(c) || joiner(c) {
            true => '\u{fffd}',
            false => c,
        })
        .take(60)
        .collect();
    if text.chars().count() > 60 {
        short.push_str("...");
    }
    short
}

/// What the JSON reader says, without what a stranger's file could put into it.
fn plain(error: &str) -> String {
    let mut text = shown_long(error);
    while text.ends_with('.') {
        text.pop();
    }
    text
}

fn shown_long(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control() && !hidden(*c))
        .take(200)
        .collect()
}

/// A JSON value in which no object names anything twice: most readers would quietly take the last
/// one, and a person who looks at the file would believe the first.
struct Strict(Value);

impl<'de> Deserialize<'de> for Strict {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Strict, D::Error> {
        deserializer.deserialize_any(StrictVisitor).map(Strict)
    }
}

struct StrictVisitor;

impl<'de> Visitor<'de> for StrictVisitor {
    type Value = Value;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a value")
    }

    fn visit_bool<E>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_i64<E>(self, value: i64) -> Result<Value, E> {
        Ok(Value::Number(value.into()))
    }

    fn visit_u64<E>(self, value: u64) -> Result<Value, E> {
        Ok(Value::Number(value.into()))
    }

    fn visit_f64<E>(self, value: f64) -> Result<Value, E> {
        Ok(Number::from_f64(value).map_or(Value::Null, Value::Number))
    }

    fn visit_str<E>(self, value: &str) -> Result<Value, E> {
        Ok(Value::String(value.to_owned()))
    }

    fn visit_string<E>(self, value: String) -> Result<Value, E> {
        Ok(Value::String(value))
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut sequence: A) -> Result<Value, A::Error> {
        let mut values = Vec::new();
        while let Some(Strict(value)) = sequence.next_element()? {
            values.push(value);
        }
        Ok(Value::Array(values))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Value, A::Error> {
        let mut object = Map::new();
        while let Some(name) = entries.next_key::<String>()? {
            let Strict(value) = entries.next_value()?;
            if object.contains_key(&name) {
                return Err(de::Error::custom(format!(
                    "\"{}\" is there twice",
                    shown(&name)
                )));
            }
            object.insert(name, value);
        }
        Ok(Value::Object(object))
    }
}

#[cfg(test)]
mod tests;
