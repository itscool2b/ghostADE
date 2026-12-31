//! The help: one screen for all of it, and one for each word, made from what Ghost says the word
//! takes.

use crate::tool::{Kind, Tool, usage};

/// What each exit code says, for scripts.
pub const CODES: &str =
    "Exit codes: 0 done, 1 failed, 2 wrong words, 3 it needs you, 4 Ghost cannot be reached.";

/// The words a person meets first, in the order of a day's work. The rest are listed after them.
const WORDS: &[(&str, &str)] = &[
    ("ghost", "Open Ghost"),
    (
        "ghost .",
        "Open it on this folder (or: ghost open <folder>)",
    ),
    (
        "ghost task \"<words>\"",
        "Start work in this folder's project",
    ),
    ("ghost inbox", "What needs you, what works, what is done"),
    ("ghost chats", "The open chats, with their ids"),
    ("ghost read <chat>", "What a chat did last"),
    (
        "ghost wait <chat>",
        "Wait until it is done or asks for something",
    ),
    ("ghost send <chat> \"<words>\"", "Send it a message"),
    ("ghost answer <chat> \"<words>\"", "Answer what it asks"),
    ("ghost stop <chat>", "Stop what it is doing"),
    (
        "ghost acp",
        "Ghost as an agent, for editors and other programs",
    ),
];

/// The tools the screen above has already.
const SHOWN: &[&str] = &[
    "task", "inbox", "chats", "read", "wait", "send", "answer", "stop",
];

/// The whole help. `tools`: what the running Ghost lists, when it is there.
pub fn screen(tools: &[Tool]) -> String {
    let mut out = String::from(
        "Ghost in a terminal: words in, words out. It works with the Ghost on this computer.\n\n",
    );
    for (words, does) in WORDS {
        out.push_str(&format!("  {words:<32}{does}\n"));
    }
    let more: Vec<String> = tools
        .iter()
        .filter(|tool| !SHOWN.contains(&tool.name.as_str()))
        .map(Tool::word)
        .collect();
    if !more.is_empty() {
        out.push_str("\nAlso: ");
        let mut col = 6;
        for (i, word) in more.iter().enumerate() {
            if i != 0 {
                if col + word.len() + 3 > 80 {
                    out.push_str(",\n      ");
                    col = 6;
                } else {
                    out.push_str(", ");
                    col += 2;
                }
            }
            out.push_str(word);
            col += word.len();
        }
        out.push_str(".\n");
    }
    out.push_str(
        "\n  --wait   Wait for the work's result    --json   The answer as Ghost gives it\n",
    );
    out.push_str("  -        Read the words from standard input\n\n");
    out.push_str(
        "ghost help <word> says what else a word takes. In a script, look at the exit code.\n",
    );
    out.push_str(CODES);
    out
}

/// Everything one word takes.
pub fn word(tool: &Tool) -> String {
    let mut out = format!("{}\n\n{}\n", usage(tool), about(tool));
    let placed: Vec<&str> = tool
        .placed()
        .iter()
        .map(|argument| argument.name.as_str())
        .collect();
    let mut rows: Vec<(String, String)> = Vec::new();
    for argument in &tool.takes {
        let name = argument.name.replace('_', "-");
        // How long to wait is one switch here, whatever the tool calls it.
        if argument.name == "wait" {
            continue;
        }
        let shown = if placed.contains(&argument.name.as_str()) {
            format!("<{name}>")
        } else {
            match argument.kind {
                Kind::Switch => format!("--{name}"),
                Kind::Number => format!("--{name} <number>"),
                _ if !argument.choices.is_empty() => {
                    format!("--{name} {}", argument.choices.join("|"))
                }
                _ => format!("--{name} <{name}>"),
            }
        };
        rows.push((shown, argument.description.clone()));
    }
    if tool.name == "wait" || tool.argument("wait").is_some() {
        rows.push((
            "--wait[=<seconds>]".into(),
            if tool.name == "wait" {
                "Give up after so many seconds; the work goes on. Without it: until it is done.".into()
            } else {
                "Wait for the result, at most so many seconds when you say how many. The work goes on whatever happens to the terminal.".into()
            },
        ));
    }
    if tool.name == "look" {
        rows.push((
            "--out <file>".into(),
            "Where the picture goes. Without it: a new file that only you can read.".into(),
        ));
        rows.push((
            "--force".into(),
            "Replace the file named with --out when it is there.".into(),
        ));
    }
    rows.push((
        "--json".into(),
        "The answer as Ghost gives it, on one line.".into(),
    ));
    out.push('\n');
    for (name, says) in rows {
        out.push_str(&row(&name, &says));
    }
    out
}

/// What a word is for, to a person: the tools' own descriptions speak to a bot.
fn about(tool: &Tool) -> String {
    match tool.name.as_str() {
        "task" => "Hands Ghost a piece of work in this folder's project: an agent plans it, builds it, runs the project's checks and commits, on a branch of its own where the folder is a repository. A second agent reviews it.",
        "inbox" => "What needs you across every chat: what asks for an answer, what is still working, and what finished in the last day.",
        "chats" => "The open chats, newest first, with the ids the other words take.",
        "projects" => "The projects with their folders, and the agents that are ready.",
        "read" => "What a chat did last: what was asked, the steps, the answer, and what it waits for.",
        "wait" => "Waits until a chat's agent is done or asks for something, then shows what came of it. Ctrl+C stops waiting, never the work.",
        "send" => "Sends a chat a message. The agent works on it at once, or when its turn ends.",
        "answer" => "Answers what a chat's agent asks: one of the choices it gives, or your own words. The ghost command may do this only when you allow it in Ghost.",
        "stop" => "Stops the turn a chat's agent is working on. The chat stays.",
        "look" => "Takes a picture of what a chat's browser tab or device shows, and puts it in a file.",
        _ => return tool.description.clone(),
    }
    .to_owned()
}

/// A name and what it means, wrapped under itself to fit a terminal of 80 columns.
fn row(name: &str, says: &str) -> String {
    const AT: usize = 26;
    const WIDE: usize = 78;
    let mut out = format!("  {name:<width$}", width = AT - 2);
    if name.chars().count() + 3 > AT && !says.is_empty() {
        out = format!("  {name}\n{}", " ".repeat(AT));
    }
    let mut column = AT;
    for word in says.split_whitespace() {
        let long = word.chars().count();
        if column > AT && column + 1 + long > WIDE {
            out.push('\n');
            out.push_str(&" ".repeat(AT));
            column = AT;
        }
        if column > AT {
            out.push(' ');
            column += 1;
        }
        out.push_str(word);
        column += long;
    }
    format!("{}\n", out.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_door::tools::{Level, listed};
    use serde_json::Value;

    fn tools() -> Vec<Tool> {
        Tool::list(&Value::Array(listed(Level {
            full: true,
            read: false,
            version: u32::MAX,
        })))
    }

    /// Fits a terminal of 80 by 25, whatever Ghost learned since.
    #[test]
    fn the_help_fits_a_screen() {
        for text in [screen(&[]), screen(&tools())] {
            assert!(
                text.lines().count() <= 24,
                "{}\n{text}",
                text.lines().count()
            );
            for line in text.lines() {
                assert!(line.chars().count() <= 100, "{line}");
            }
            for (words, _) in WORDS {
                assert!(text.contains(words), "{words}");
            }
            assert!(text.contains(CODES));
        }
        let all = screen(&tools());
        let more = all.split_once("Also: ").expect("additional commands").1;
        for tool in tools()
            .into_iter()
            .filter(|tool| !SHOWN.contains(&tool.name.as_str()))
        {
            assert!(more.contains(&tool.word()), "missing {}", tool.word());
        }
        assert!(!screen(&[]).contains("Also:"));
    }

    #[test]
    fn every_word_has_a_help_that_names_all_it_takes() {
        for tool in tools() {
            let text = word(&tool);
            assert!(text.starts_with(&usage(&tool)), "{text}");
            assert!(text.contains("--json"));
            for argument in tool.takes.iter().filter(|argument| argument.name != "wait") {
                let name = argument.name.replace('_', "-");
                assert!(
                    text.contains(&format!("--{name}")) || text.contains(&format!("<{name}>")),
                    "{}: {name}\n{text}",
                    tool.name
                );
            }
            for line in text.lines().filter(|line| line.starts_with("  ")) {
                assert!(line.chars().count() <= 80, "{line}");
            }
        }
    }

    #[test]
    fn a_word_says_how_it_is_typed() {
        let help = |name: &str| {
            tools()
                .iter()
                .find(|tool| tool.name == name)
                .map(word)
                .unwrap_or_default()
        };
        assert!(help("task").starts_with("ghost task \"<words>\"\n"));
        assert!(help("send").starts_with("ghost send <chat> \"<words>\"\n"));
        assert!(help("read").starts_with("ghost read <chat>\n"));
        assert!(help("new_project").starts_with("ghost new-project <folder>\n"));
        assert!(help("task").contains("--when now|tonight"));
        assert!(help("wait").contains("--seconds <number>"));
    }
}
