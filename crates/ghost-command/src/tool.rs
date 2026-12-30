//! A tool as Ghost lists it, and a line's words read as its arguments.
//!
//! The list is the one bots are given (`ghost_door::tools`): a name, a description, and the
//! arguments with their types. A person types less than a bot sends, so a tool's main arguments
//! need no name ([`Tool::placed`]); every other is `--name value`. A tool this program was built
//! before is typed the same way: what it requires stands in order, the rest by name.

use serde_json::{Map, Value, json};

use crate::picture::Out;
use crate::words::{Wrong, shorten};

/// One of the running Ghost's tools.
#[derive(Debug, Clone, PartialEq)]
pub struct Tool {
    pub name: String,
    pub description: String,
    pub takes: Vec<Argument>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Argument {
    pub name: String,
    pub kind: Kind,
    pub description: String,
    /// The only values it takes, when it takes some of a few.
    pub choices: Vec<String>,
    pub required: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Text,
    Number,
    /// On by its name alone: `--full`, `--no-review`.
    Switch,
    /// Said once for each: `--files a --files b`.
    List,
    /// Anything else, as JSON.
    Other,
}

/// How the tools a person types most are placed: what stands after the word, in order. The first
/// line whose arguments the tool has is the one, so a Ghost that lists fewer is still understood.
/// The last takes every word that is left.
const PLACES: &[(&str, &[&[&str]])] = &[
    ("task", &[&["goal"]]),
    ("chats", &[&["query"]]),
    ("send", &[&["chat", "text"]]),
    ("stop", &[&["chat"]]),
    (
        "answer",
        &[&["chat", "words"], &["chat", "request", "option"]],
    ),
    ("changes", &[&["chat", "path"]]),
    ("memory", &[&["project"]]),
    ("new_project", &[&["path"]]),
];

/// Arguments that name a folder or a file on this computer, which a person types as it is from where
/// they are.
const PATHS: &[(&str, &str)] = &[("new_project", "path")];

/// Arguments that are one word, an id. Any other text that stands last takes every word that is
/// left, so a sentence needs no quotes.
const IDS: &[&str] = &["chat", "request", "id"];

impl Tool {
    /// A tool of the list, or nothing for an entry that is not one.
    pub fn of(entry: &Value) -> Option<Self> {
        let schema = &entry["inputSchema"];
        let required: Vec<&str> = schema["required"]
            .as_array()
            .map(|names| names.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        let takes = schema["properties"]
            .as_object()
            .map(|properties| {
                properties
                    .iter()
                    .map(|(name, argument)| Argument {
                        name: name.clone(),
                        kind: match argument["type"].as_str() {
                            Some("string") => Kind::Text,
                            Some("integer" | "number") => Kind::Number,
                            Some("boolean") => Kind::Switch,
                            Some("array") if argument["items"]["type"] == "string" => Kind::List,
                            _ => Kind::Other,
                        },
                        description: argument["description"]
                            .as_str()
                            .unwrap_or_default()
                            .to_owned(),
                        choices: argument["enum"]
                            .as_array()
                            .map(|values| {
                                values
                                    .iter()
                                    .filter_map(|value| value.as_str().map(str::to_owned))
                                    .collect()
                            })
                            .unwrap_or_default(),
                        required: required.contains(&name.as_str()),
                    })
                    .collect()
            })
            .unwrap_or_default();
        Some(Self {
            name: entry["name"].as_str()?.to_owned(),
            description: entry["description"].as_str().unwrap_or_default().to_owned(),
            takes,
        })
    }

    /// The whole list, in Ghost's order.
    pub fn list(tools: &Value) -> Vec<Self> {
        tools
            .as_array()
            .map(|tools| tools.iter().filter_map(Self::of).collect())
            .unwrap_or_default()
    }

    /// The word a person types for it.
    pub fn word(&self) -> String {
        self.name.replace('_', "-")
    }

    pub fn argument(&self, name: &str) -> Option<&Argument> {
        self.takes.iter().find(|argument| argument.name == name)
    }

    /// The arguments that stand after the word without their names, in order.
    pub fn placed(&self) -> Vec<&Argument> {
        let known = PLACES
            .iter()
            .find(|(tool, _)| *tool == self.name)
            .and_then(|(_, lines)| {
                lines.iter().find_map(|line| {
                    line.iter()
                        .map(|name| self.argument(name))
                        .collect::<Option<Vec<_>>>()
                })
            });
        known.unwrap_or_else(|| {
            self.takes
                .iter()
                .filter(|argument| argument.required && argument.kind != Kind::Switch)
                .collect()
        })
    }
}

/// How long a line waits for the work it is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wait {
    /// Until the turn is done or asks for something.
    UntilDone,
    /// At most this many seconds.
    Seconds(u64),
}

/// A line, read: what to ask of the tool, and what this program does with the answer.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Line {
    pub arguments: Map<String, Value>,
    pub json: bool,
    pub wait: Option<Wait>,
    /// The argument to be read from standard input (`-`).
    pub input: Option<String>,
    /// Where a picture in the answer goes (`--out`).
    pub out: Option<Out>,
}

/// Reads a word's line as its tool's arguments.
pub fn read(tool: &Tool, rest: &[String]) -> Result<Line, Wrong> {
    let mut line = Line::default();
    let mut force = false;
    let mut said: Vec<String> = Vec::new();
    let mut rest = rest.iter();
    while let Some(word) = rest.next() {
        if word == "--" {
            said.extend(rest.by_ref().cloned());
            break;
        }
        // A lone dash is standard input, and words such as -1 are words.
        let Some(switch) = word.strip_prefix("--") else {
            if word.len() > 1
                && word.starts_with('-')
                && word[1..].starts_with(|first: char| first.is_ascii_alphabetic())
            {
                return Err(Wrong::new(format!(
                    "ghost {} takes names with two dashes, not {word}. Words that begin with a dash go after --.",
                    tool.word()
                )));
            }
            said.push(word.clone());
            continue;
        };
        let (name, value) = match switch.split_once('=') {
            Some((name, value)) => (name, Some(value.to_owned())),
            None => (switch, None),
        };
        match name {
            "json" => {
                line.json = true;
                continue;
            }
            "out" if tool.argument("out").is_none() => {
                line.out = Some(Out {
                    file: value
                        .or_else(|| rest.next().cloned())
                        .filter(|file| !file.is_empty())
                        .ok_or_else(|| Wrong::new("Say which file after --out."))?,
                    force: false,
                });
                continue;
            }
            "force" if tool.argument("force").is_none() => {
                force = true;
                continue;
            }
            // How long to wait is this program's own: it asks again until the work is done.
            "wait" if tool.name == "wait" || tool.argument("wait").is_some() => {
                line.wait = Some(match value {
                    None => Wait::UntilDone,
                    Some(value) => Wait::Seconds(number(&value).ok_or_else(|| {
                        Wrong::new("--wait takes a number of seconds: --wait=60")
                    })?),
                });
                continue;
            }
            _ => {}
        }
        let name = name.replace('-', "_");
        let (argument, on) = match tool.argument(&name) {
            Some(argument) => (argument, true),
            None => match name
                .strip_prefix("no_")
                .and_then(|name| tool.argument(name))
            {
                Some(argument) if argument.kind == Kind::Switch => (argument, false),
                _ => return Err(unknown(tool, word)),
            },
        };
        if argument.kind == Kind::Switch {
            let on = match value.as_deref() {
                None => on,
                Some("true" | "yes" | "on") => on,
                Some("false" | "no" | "off") => !on,
                Some(_) => {
                    return Err(Wrong::new(format!(
                        "--{} is on by itself; --no-{} turns it off.",
                        typed(&argument.name),
                        typed(&argument.name)
                    )));
                }
            };
            line.arguments.insert(argument.name.clone(), json!(on));
            continue;
        }
        let value = value
            .or_else(|| rest.next().cloned())
            .ok_or_else(|| Wrong::new(format!("Say what after --{}.", typed(&argument.name))))?;
        put(tool, &mut line, argument, value)?;
    }
    place(tool, &mut line, said)?;
    if force {
        match &mut line.out {
            Some(out) => out.force = true,
            None => return Err(unknown(tool, "--force")),
        }
    }
    // Nothing is required of a task, because one can also be taken off tonight's list; still, one
    // without a word is a slip.
    if tool.name == "task" && line.arguments.is_empty() && line.input.is_none() {
        return Err(Wrong::new(
            "Say what to do: ghost task \"fix the failing test\"",
        ));
    }
    if let Some(missing) = tool
        .takes
        .iter()
        .find(|argument| argument.required && !line.arguments.contains_key(&argument.name))
        .filter(|missing| line.input.as_deref() != Some(&missing.name))
    {
        return Err(Wrong::new(format!(
            "ghost {} needs {}. {}",
            tool.word(),
            what(missing),
            usage(tool)
        )));
    }
    Ok(line)
}

/// Gives the words without a name to the arguments that need none.
fn place(tool: &Tool, line: &mut Line, said: Vec<String>) -> Result<(), Wrong> {
    // A message that begins a chat in a folder has no chat to name.
    let new_chat = tool.name == "send" && line.arguments.contains_key("folder");
    let places: Vec<&Argument> = tool
        .placed()
        .into_iter()
        .filter(|argument| !line.arguments.contains_key(&argument.name))
        .filter(|argument| !(new_chat && argument.name == "chat"))
        .collect();
    if said.is_empty() {
        return Ok(());
    }
    let Some(last) = places.len().checked_sub(1) else {
        return Err(Wrong::new(format!(
            "ghost {} takes nothing more here: \"{}\". {}",
            tool.word(),
            shorten(&said.join(" ")),
            usage(tool)
        )));
    };
    let mut said = said.into_iter();
    for (index, argument) in places.iter().enumerate() {
        let Some(first) = said.next() else { break };
        let sentence = argument.kind == Kind::Text && !IDS.contains(&argument.name.as_str());
        let value = if index == last && sentence {
            std::iter::once(first)
                .chain(said.by_ref())
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            first
        };
        put(tool, line, argument, value)?;
    }
    match said.next() {
        None => Ok(()),
        Some(extra) => Err(Wrong::new(format!(
            "ghost {} does not know what \"{}\" is. {}",
            tool.word(),
            shorten(&extra),
            usage(tool)
        ))),
    }
}

fn put(tool: &Tool, line: &mut Line, argument: &Argument, value: String) -> Result<(), Wrong> {
    let name = &argument.name;
    let value = match argument.kind {
        Kind::Text if value == "-" => {
            if line.input.replace(name.clone()).is_some() {
                return Err(Wrong::new(
                    "Only one part of a line can be read from standard input (-).",
                ));
            }
            return Ok(());
        }
        Kind::Text if argument.choices.is_empty() => {
            if PATHS.contains(&(tool.name.as_str(), name.as_str())) {
                json!(crate::folder::absolute(value.as_ref())?)
            } else {
                json!(value)
            }
        }
        Kind::Text => {
            let given = value.trim().to_ascii_lowercase().replace('-', "_");
            let choice = argument
                .choices
                .iter()
                .find(|choice| choice.to_ascii_lowercase() == given);
            json!(choice.ok_or_else(|| {
                Wrong::new(format!(
                    "--{} is one of {}, not \"{}\".",
                    typed(name),
                    argument.choices.join(", "),
                    shorten(&value)
                ))
            })?)
        }
        Kind::Number => json!(number(&value).ok_or_else(|| {
            Wrong::new(format!(
                "--{} takes a number, not \"{}\".",
                typed(name),
                shorten(&value)
            ))
        })?),
        Kind::List => {
            let list = line
                .arguments
                .entry(name.clone())
                .or_insert_with(|| json!([]));
            if let Some(list) = list.as_array_mut() {
                list.push(json!(value));
            }
            return Ok(());
        }
        Kind::Switch => json!(true),
        Kind::Other => serde_json::from_str(&value)
            .map_err(|_| Wrong::new(format!("--{} takes JSON.", typed(name))))?,
    };
    line.arguments.insert(name.clone(), value);
    Ok(())
}

fn number(text: &str) -> Option<u64> {
    text.trim().parse().ok()
}

/// An argument's name as it is typed.
fn typed(name: &str) -> String {
    name.replace('_', "-")
}

/// An argument in a sentence: `a chat`, `the goal`.
fn what(argument: &Argument) -> String {
    match argument.name.as_str() {
        "chat" => "a chat's id (ghost chats lists them)".into(),
        "text" | "goal" | "words" => "words".into(),
        "path" => "a folder".into(),
        name => format!("--{}", typed(name)),
    }
}

fn unknown(tool: &Tool, word: &str) -> Wrong {
    let given = word.trim_start_matches('-');
    let given = given.split('=').next().unwrap_or(given);
    // Told on its own, because the word stands in the help and an older Ghost has no use for it.
    if tool.name == "send" && given == "now" {
        return Wrong::new(
            "This Ghost cannot put a message into work that is already running. Without --now it goes to the agent when its turn ends.",
        );
    }
    let near = nearest(
        given,
        tool.takes
            .iter()
            .map(|argument| typed(&argument.name))
            .chain(["json".to_owned()]),
    );
    Wrong::new(match near {
        Some(near) => format!(
            "ghost {} does not take --{given}. Did you mean --{near}?",
            tool.word()
        ),
        None => format!(
            "ghost {} does not take --{given}. ghost help {} says what it takes.",
            tool.word(),
            tool.word()
        ),
    })
}

/// How the tool is typed, in one line.
pub fn usage(tool: &Tool) -> String {
    let mut out = format!("ghost {}", tool.word());
    for argument in tool.placed() {
        let name = match argument.name.as_str() {
            "goal" | "text" | "words" => "\"<words>\"".to_owned(),
            "path" if tool.name == "new_project" => "<folder>".to_owned(),
            name => format!("<{}>", typed(name)),
        };
        if argument.required || matches!(argument.name.as_str(), "goal" | "chat") {
            out.push_str(&format!(" {name}"));
        } else {
            out.push_str(&format!(" [{name}]"));
        }
    }
    out
}

/// The one of `known` that is a slip of the fingers away from `given`.
pub fn nearest(given: &str, known: impl IntoIterator<Item = String>) -> Option<String> {
    let given = given.to_lowercase();
    let most = match given.chars().count() {
        0..=2 => 0,
        3..=5 => 1,
        _ => 2,
    };
    known
        .into_iter()
        .map(|word| (distance(&given, &word), word))
        .filter(|(far, _)| *far <= most)
        .min_by_key(|(far, _)| *far)
        .map(|(_, word)| word)
}

/// How many letters have to change to make one word the other.
fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, from) in a.chars().enumerate() {
        let mut before = row[0];
        row[0] = i + 1;
        for (j, to) in b.iter().enumerate() {
            let changed = before + usize::from(from != *to);
            before = row[j + 1];
            row[j + 1] = changed.min(before + 1).min(row[j] + 1);
        }
    }
    row[b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_door::tools::{Level, listed};

    /// The tools of a link with full control, as this copy of Ghost lists them.
    fn tools() -> Vec<Tool> {
        Tool::list(&Value::Array(listed(Level {
            full: true,
            read: false,
            version: u32::MAX,
        })))
    }

    fn tool(name: &str) -> Tool {
        tools()
            .into_iter()
            .find(|tool| tool.name == name)
            .unwrap_or_else(|| panic!("no tool {name}"))
    }

    fn line(name: &str, words: &[&str]) -> Result<Line, Wrong> {
        let words: Vec<String> = words.iter().map(|word| (*word).to_owned()).collect();
        read(&tool(name), &words)
    }

    fn arguments(name: &str, words: &[&str]) -> Value {
        Value::Object(
            line(name, words)
                .unwrap_or_else(|Wrong(text)| panic!("{name} {words:?}: {text}"))
                .arguments,
        )
    }

    #[test]
    fn words_go_where_they_belong() {
        for (word, words, expected) in [
            ("inbox", &[][..], json!({})),
            ("chats", &[], json!({})),
            ("chats", &["login"], json!({ "query": "login" })),
            (
                "chats",
                &["the", "login", "page"],
                json!({ "query": "the login page" }),
            ),
            ("chats", &["--page", "2"], json!({ "page": 2 })),
            ("read", &["c1"], json!({ "chat": "c1" })),
            (
                "read",
                &["c1", "--turns=3", "--full"],
                json!({ "turns": 3, "full": true, "chat": "c1" }),
            ),
            (
                "task",
                &["fix the login", "--project", "Web", "--agent=codex"],
                json!({ "project": "Web", "agent": "codex", "goal": "fix the login" }),
            ),
            (
                "task",
                &["fix", "the", "login", "--no-review"],
                json!({ "review": false, "goal": "fix the login" }),
            ),
            (
                "task",
                &["later", "--when", "tonight"],
                json!({ "when": "tonight", "goal": "later" }),
            ),
            ("task", &["--cancel", "q1"], json!({ "cancel": "q1" })),
            (
                "send",
                &["c1", "use", "the", "old", "one"],
                json!({ "chat": "c1", "text": "use the old one" }),
            ),
            (
                "send",
                &["--folder", "f1", "begin here"],
                json!({ "folder": "f1", "text": "begin here" }),
            ),
            (
                "send",
                &["c1", "go", "--access", "auto-edit"],
                json!({ "access": "auto_edit", "chat": "c1", "text": "go" }),
            ),
            (
                "send",
                &["c1", "--", "--json", "-x"],
                json!({ "chat": "c1", "text": "--json -x" }),
            ),
            (
                "send",
                &["c1", "x", "--now"],
                json!({"chat":"c1","text":"x","now":true}),
            ),
            ("stop", &["c1"], json!({ "chat": "c1" })),
            ("stop", &["--all"], json!({ "all": true })),
            (
                "set",
                &["c1", "--archived", "--title", "Done"],
                json!({ "archived": true, "title": "Done", "chat": "c1" }),
            ),
            (
                "changes",
                &["c1", "src/main.rs"],
                json!({ "chat": "c1", "path": "src/main.rs" }),
            ),
        ] {
            assert_eq!(arguments(word, words), expected, "{word} {words:?}");
        }
    }

    #[test]
    fn a_named_argument_leaves_its_place_to_the_next() {
        assert_eq!(
            arguments("send", &["--chat", "c1", "hello", "there"]),
            json!({ "chat": "c1", "text": "hello there" })
        );
    }

    #[test]
    fn an_older_host_cannot_take_send_now() {
        let mut send = tool("send");
        send.takes.retain(|a| a.name != "now");
        let wrong = read(
            &send,
            &["c1".to_owned(), "x".to_owned(), "--now".to_owned()],
        )
        .unwrap_err();
        assert!(wrong.0.contains("already running"));
    }

    #[test]
    fn what_a_tool_does_not_take_says_what_it_takes() {
        for (word, words, says) in [
            ("inbox", &["now"][..], "takes nothing more here"),
            ("task", &[], "Say what to do"),
            ("task", &["--json"], "Say what to do"),
            ("read", &[], "needs a chat's id"),
            ("send", &["c1"], "needs words"),
            ("read", &["c1", "c2"], "does not know what \"c2\" is"),
            ("wait", &["c1", "please"], "does not know what"),
            ("read", &["c1", "--trns", "2"], "Did you mean --turns?"),
            ("read", &["c1", "--colour", "red"], "ghost help read"),
            ("read", &["c1", "--turns", "many"], "takes a number"),
            ("read", &["c1", "--turns"], "Say what after --turns"),
            ("task", &["x", "--when", "soon"], "one of now, tonight"),
            ("task", &["x", "-p", "web"], "two dashes"),
            ("send", &["-", "-"], "Only one part"),
            ("look", &["c1", "--force"], "does not take --force"),
            ("look", &["c1", "--out"], "Say which file"),
            ("look", &["c1", "--out="], "Say which file"),
            ("chats", &["x", "--wait"], "does not take --wait"),
            ("task", &["x", "--wait=long"], "number of seconds"),
        ] {
            let Err(Wrong(text)) = line(word, words) else {
                panic!("{word} {words:?} was taken");
            };
            assert!(text.contains(says), "{word} {words:?}: {text}");
        }
    }

    #[test]
    fn what_this_program_does_itself_is_not_sent_along() {
        let read = line("task", &["x", "--wait", "--json"]).expect("read");
        assert_eq!(read.wait, Some(Wait::UntilDone));
        assert!(read.json);
        assert_eq!(Value::Object(read.arguments), json!({ "goal": "x" }));
        assert_eq!(
            line("send", &["c1", "x", "--wait=30"]).expect("read").wait,
            Some(Wait::Seconds(30))
        );
        assert_eq!(
            line("wait", &["c1", "--wait=30"]).expect("read").wait,
            Some(Wait::Seconds(30))
        );
        let read = line("look", &["c1", "--out", "page.jpg"]).expect("read");
        let to = |file: &str, force: bool| {
            Some(Out {
                file: file.into(),
                force,
            })
        };
        assert_eq!(read.out, to("page.jpg", false));
        let read = line("look", &["c1", "--force", "--out=page.jpg"]).expect("read");
        assert_eq!(read.out, to("page.jpg", true));
        // Waiting takes no value of its own, so the words after it stay words.
        let read = line("task", &["--wait", "fix it"]).expect("read");
        assert_eq!(Value::Object(read.arguments), json!({ "goal": "fix it" }));
    }

    #[test]
    fn a_dash_is_standard_input() {
        let read = line("task", &["-"]).expect("read");
        assert_eq!(read.input.as_deref(), Some("goal"));
        assert!(read.arguments.is_empty());
        let read = line("send", &["c1", "-"]).expect("read");
        assert_eq!(read.input.as_deref(), Some("text"), "a required one too");
        let read = line("send", &["c1", "--text", "-"]).expect("read");
        assert_eq!(read.input.as_deref(), Some("text"));
        assert_eq!(
            arguments("task", &["a", "-", "b"]),
            json!({ "goal": "a - b" }),
            "a dash among words is a word"
        );
    }

    /// A tool Ghost learns after this program was built: its required arguments in order, the rest
    /// by name, lists and switches as they are typed.
    #[test]
    fn a_tool_nobody_wrote_down_here_is_typed_by_its_own_description() {
        let find = Tool::of(&json!({
            "name": "find_text",
            "description": "Search.",
            "inputSchema": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string" },
                    "in": { "type": "string", "enum": ["chats", "code"] },
                    "files": { "type": "array", "items": { "type": "string" } },
                    "range": { "type": "object" },
                },
            },
        }))
        .expect("a tool");
        assert_eq!(find.word(), "find-text");
        let words = |words: &[&str]| {
            let words: Vec<String> = words.iter().map(|word| (*word).to_owned()).collect();
            read(&find, &words).map(|line| Value::Object(line.arguments))
        };
        assert_eq!(
            words(&[
                "old", "name", "--in", "code", "--files", "a", "--files", "b"
            ]),
            Ok(json!({ "in": "code", "files": ["a", "b"], "query": "old name" }))
        );
        assert_eq!(
            words(&["x", "--range", r#"{"from":1}"#]),
            Ok(json!({ "range": { "from": 1 }, "query": "x" }))
        );
        assert!(words(&["x", "--range", "one"]).is_err());
        assert_eq!(usage(&find), "ghost find-text <query>");
    }

    #[test]
    fn a_slip_of_the_fingers_is_recognised_and_another_word_is_not() {
        let known = || ["inbox", "chats", "read", "task"].map(str::to_owned);
        assert_eq!(nearest("inbx", known()).as_deref(), Some("inbox"));
        assert_eq!(nearest("Taks", known()), None, "two letters of four");
        assert_eq!(nearest("tasks", known()).as_deref(), Some("task"));
        assert_eq!(nearest("deploy", known()), None);
        assert_eq!(nearest("re", known()), None);
    }
}
