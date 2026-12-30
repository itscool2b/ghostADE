//! What was typed, before anything is asked of Ghost: which word it is, and what stands with it.
//!
//! What a word takes is not known here. It stands in the list of tools the running Ghost gives
//! ([`crate::tool`]), so a tool Ghost learns is a word without a change to this program.

use std::ffi::OsString;
use std::path::PathBuf;

/// One line typed after `ghost`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Typed {
    /// `ghost`: the window.
    Window,
    /// `ghost .`, `ghost open <folder>`, `ghost ../web`: the window, on that folder.
    Folder { folder: PathBuf, json: bool },
    /// `ghost acp`: Ghost as an agent, on standard input and output.
    Acp(Acp),
    /// `ghost help`, `ghost help task`, `ghost task --help`.
    Help(Option<String>),
    /// `ghost --version`.
    Version,
    /// `ghost serve`: another program, for a computer without a screen.
    Serve,
    /// Any other word: a tool of Ghost's, or nothing it knows.
    Tool { word: String, rest: Vec<String> },
}

/// What `ghost acp` was started with: how the chats it makes begin.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Acp {
    pub agent: Option<String>,
    pub model: Option<String>,
    pub project: Option<String>,
}

/// Words Ghost cannot act on, and what would work instead: a sentence for whoever typed them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wrong(pub String);

impl Wrong {
    pub fn new(text: impl Into<String>) -> Self {
        Self(text.into())
    }
}

/// The words this program answers itself. No tool of Ghost's may take one of them.
pub const OWN: [&str; 4] = ["open", "acp", "help", "serve"];

/// Whether `argument`, the first after the program's name, is one of the command's words rather
/// than one of the app's own switches (`--background`). On Linux and macOS the app's program is the
/// command too, and this decides which of the two was started.
pub fn is_word(argument: &std::ffi::OsStr) -> bool {
    match argument.to_str() {
        Some(text) => {
            matches!(text, "--help" | "-h" | "--version" | "-V" | "--json")
                || !(text.is_empty() || text.starts_with('-'))
        }
        // A folder whose name is not text.
        None => !argument.as_encoded_bytes().starts_with(b"-"),
    }
}

/// Reads what stands after the program's name.
pub fn read(arguments: impl IntoIterator<Item = OsString>) -> Result<Typed, Wrong> {
    let mut json = false;
    let mut arguments = arguments.into_iter();
    let first = loop {
        let Some(argument) = arguments.next() else {
            return if json {
                Err(Wrong::new("Say what to ask, such as: ghost inbox --json"))
            } else {
                Ok(Typed::Window)
            };
        };
        match argument.to_str() {
            Some("--json") => json = true,
            Some("--help" | "-h") => return Ok(Typed::Help(None)),
            Some("--version" | "-V") => return Ok(Typed::Version),
            Some(switch) if switch.starts_with('-') && switch.len() > 1 => {
                return Err(Wrong::new(format!(
                    "The word comes first: ghost task \"...\" {switch}. ghost help lists the words."
                )));
            }
            _ => break argument,
        }
    };
    let rest: Vec<OsString> = arguments.collect();
    let Some(word) = first.to_str().map(str::to_owned) else {
        return folder(first, rest, json);
    };
    // Help comes before anything the word would do.
    if asks_help(&rest) {
        return Ok(Typed::Help((word != "help").then_some(word)));
    }
    match word.as_str() {
        "help" => {
            let mut words = texts(rest)?.into_iter();
            Ok(Typed::Help(words.next().map(|word| tool_name(&word))))
        }
        "serve" => Ok(Typed::Serve),
        "acp" => acp(texts(rest)?),
        "open" => {
            let mut rest = rest.into_iter();
            let mut chosen = None;
            for argument in rest.by_ref() {
                if argument == "--json" {
                    json = true;
                } else if chosen.is_none() {
                    chosen = Some(argument);
                } else {
                    return Err(one_folder());
                }
            }
            match chosen {
                Some(chosen) => folder(chosen, Vec::new(), json),
                None => Err(Wrong::new("Say which folder: ghost open <folder>")),
            }
        }
        word if is_path(word) => folder(first, rest, json),
        word if word.contains(char::is_whitespace) => Err(Wrong::new(format!(
            "To hand Ghost work, say task first: ghost task \"{}\"",
            shorten(word)
        ))),
        word => {
            let mut rest = texts(rest)?;
            if json {
                rest.insert(0, "--json".into());
            }
            Ok(Typed::Tool {
                word: tool_name(word),
                rest,
            })
        }
    }
}

/// Whether `--help` stands among a word's own switches, not among the words of a message: what
/// follows `--` is said, never read.
fn asks_help(rest: &[OsString]) -> bool {
    rest.iter()
        .take_while(|argument| *argument != "--")
        .any(|argument| argument == "--help" || argument == "-h")
}

/// `new-project` and `new_project` are one word.
fn tool_name(word: &str) -> String {
    word.replace('-', "_")
}

/// A folder rather than a word: `.`, `..`, `./web`, `~/web`, `C:\web`, `/srv/web`.
fn is_path(word: &str) -> bool {
    matches!(word, "." | ".." | "~")
        || word.contains('/')
        || word.contains('\\')
        || matches!(word.as_bytes(), [drive, b':', ..] if drive.is_ascii_alphabetic())
}

fn folder(first: OsString, rest: Vec<OsString>, mut json: bool) -> Result<Typed, Wrong> {
    for argument in rest {
        if argument == "--json" {
            json = true;
        } else {
            return Err(one_folder());
        }
    }
    Ok(Typed::Folder {
        folder: first.into(),
        json,
    })
}

fn one_folder() -> Wrong {
    Wrong::new(
        "Ghost opens one folder at a time. A name with a space in it goes in quotes: ghost open \"My project\"",
    )
}

fn texts(arguments: Vec<OsString>) -> Result<Vec<String>, Wrong> {
    arguments
        .into_iter()
        .map(|argument| {
            argument.into_string().map_err(|argument| {
                Wrong::new(format!(
                    "Ghost takes text, and this is not: {}",
                    argument.to_string_lossy()
                ))
            })
        })
        .collect()
}

fn acp(arguments: Vec<String>) -> Result<Typed, Wrong> {
    let mut acp = Acp::default();
    let mut arguments = arguments.into_iter();
    while let Some(argument) = arguments.next() {
        let (name, value) = match argument.split_once('=') {
            Some((name, value)) => (name.to_owned(), Some(value.to_owned())),
            None => (argument, None),
        };
        let place = match name.as_str() {
            "--agent" => &mut acp.agent,
            "--model" => &mut acp.model,
            "--project" => &mut acp.project,
            _ => {
                return Err(Wrong::new(format!(
                    "ghost acp takes --agent, --model and --project, not {name}."
                )));
            }
        };
        let value = value.or_else(|| arguments.next()).unwrap_or_default();
        if value.trim().is_empty() {
            return Err(Wrong::new(format!("Say which after {name}.")));
        }
        *place = Some(value);
    }
    Ok(Typed::Acp(acp))
}

/// The start of a longer text, for a sentence that repeats it.
pub fn shorten(text: &str) -> String {
    const MOST: usize = 60;
    let line = text.lines().next().unwrap_or_default();
    if line.chars().count() <= MOST && line == text {
        return line.to_owned();
    }
    let start: String = line.chars().take(MOST).collect();
    format!("{}...", start.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn typed(line: &[&str]) -> Result<Typed, Wrong> {
        read(line.iter().map(OsString::from))
    }

    fn tool(word: &str, rest: &[&str]) -> Result<Typed, Wrong> {
        Ok(Typed::Tool {
            word: word.into(),
            rest: rest.iter().map(|word| (*word).to_owned()).collect(),
        })
    }

    fn opens(folder: &str) -> Result<Typed, Wrong> {
        Ok(Typed::Folder {
            folder: folder.into(),
            json: false,
        })
    }

    #[test]
    fn every_line_is_read_as_what_it_says() {
        let help = |word: Option<&str>| Ok(Typed::Help(word.map(str::to_owned)));
        for (line, expected) in [
            (&[][..], Ok(Typed::Window)),
            (&["."], opens(".")),
            (&[".."], opens("..")),
            (&["../web"], opens("../web")),
            (&[r"C:\code\web"], opens(r"C:\code\web")),
            (&["C:"], opens("C:")),
            (&["~/code"], opens("~/code")),
            (&["open", "web"], opens("web")),
            (&["open", "."], opens(".")),
            (&["help"], help(None)),
            (&["--help"], help(None)),
            (&["-h"], help(None)),
            (&["help", "task"], help(Some("task"))),
            (&["help", "new-project"], help(Some("new_project"))),
            (&["task", "--help"], help(Some("task"))),
            (&["task", "fix it", "-h"], help(Some("task"))),
            (&["--version"], Ok(Typed::Version)),
            (&["-V"], Ok(Typed::Version)),
            (&["serve"], Ok(Typed::Serve)),
            (&["serve", "pair"], Ok(Typed::Serve)),
            (&["inbox"], tool("inbox", &[])),
            (&["inbox", "--json"], tool("inbox", &["--json"])),
            (&["--json", "inbox"], tool("inbox", &["--json"])),
            (
                &["task", "fix it", "--project", "web"],
                tool("task", &["fix it", "--project", "web"]),
            ),
            (&["new-project", "."], tool("new_project", &["."])),
            (&["acp"], Ok(Typed::Acp(Acp::default()))),
        ] {
            assert_eq!(typed(line), expected, "{line:?}");
        }
    }

    #[test]
    fn help_among_the_words_of_a_message_is_a_message() {
        assert_eq!(
            typed(&["send", "c1", "--", "--help"]),
            tool("send", &["c1", "--", "--help"])
        );
    }

    #[test]
    fn what_cannot_be_read_says_what_would_work() {
        for (line, says) in [
            (
                &["--project", "web", "task", "x"][..],
                "The word comes first",
            ),
            (&["--json"], "ghost inbox --json"),
            (&["open"], "Say which folder"),
            (&["open", "my", "project"], "in quotes"),
            (&[".", "extra"], "in quotes"),
            (&["fix the tests"], "ghost task \"fix the tests\""),
            (
                &["acp", "--colour", "red"],
                "--agent, --model and --project",
            ),
            (&["acp", "--agent"], "Say which after --agent"),
            (&["acp", "--agent="], "Say which after --agent"),
        ] {
            let Err(Wrong(text)) = typed(line) else {
                panic!("{line:?} was read");
            };
            assert!(text.contains(says), "{line:?}: {text}");
        }
    }

    #[test]
    fn acp_takes_how_its_chats_begin() {
        assert_eq!(
            typed(&[
                "acp",
                "--agent",
                "codex",
                "--model=small",
                "--project",
                "Web"
            ]),
            Ok(Typed::Acp(Acp {
                agent: Some("codex".into()),
                model: Some("small".into()),
                project: Some("Web".into()),
            }))
        );
    }

    #[test]
    fn the_apps_own_switches_are_not_words() {
        let word = |text: &str| is_word(std::ffi::OsStr::new(text));
        for text in [
            ".",
            "inbox",
            "task",
            "open",
            "--help",
            "-h",
            "--version",
            "-V",
            "--json",
        ] {
            assert!(word(text), "{text}");
        }
        for text in [
            "",
            "--background",
            "--quit-for-uninstall",
            "-psn_0_12345",
            "-",
        ] {
            assert!(!word(text), "{text}");
        }
    }

    #[test]
    fn a_long_text_is_repeated_by_its_start() {
        assert_eq!(shorten("short"), "short");
        assert_eq!(shorten("first line\nsecond"), "first line...");
        assert_eq!(shorten(&"a".repeat(80)), format!("{}...", "a".repeat(60)));
    }
}
