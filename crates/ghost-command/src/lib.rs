//! `ghost` in a terminal.
//!
//! ```text
//! ghost task "fix the failing test"      work in this folder's project
//! ghost inbox                            what needs you
//! ghost .                                Ghost's window, on this folder
//! ghost acp                              Ghost as an agent for other programs
//! ```
//!
//! This is only a mouth and an ear. It reads the words ([`words`], [`tool`]), finds the running
//! Ghost ([`reach`]) and prints what it answers ([`say`]). What the words may do is decided in the
//! core, by the rights of the link they come through (`docs/command.md`, "Who may do what").
//!
//! On Windows it is a program of its own. On macOS and Linux the app's own program runs this
//! library for the same words, before anything of the app starts.

pub mod acp;
pub mod folder;
pub mod help;
pub mod reach;
pub mod say;
pub mod start;
pub mod system;
pub mod tool;
pub mod words;

use std::ffi::OsString;
use std::io::{IsTerminal, Read};
use std::time::{Duration, Instant};

use ghost_door::Unreached;
use serde_json::{Value, json};

use reach::{Place, Reached, Trouble, text_of};
use say::Say;
pub use start::App;
use start::Show;
use tool::{Line, Tool, Wait};
use words::Typed;

/// Exit codes, for scripts. They are said in the help and in `docs/command.md`.
pub mod exit {
    /// It is done.
    pub const DONE: i32 = 0;
    /// Ghost could not do it, may not, or it was not done in the time given.
    pub const FAILED: i32 = 1;
    /// The words were not understood; nothing was asked of Ghost.
    pub const WRONG: i32 = 2;
    /// The work waits for its person.
    pub const NEEDS_YOU: i32 = 3;
    /// Ghost is not there and did not start.
    pub const AWAY: i32 = 4;
}

/// This version of Ghost.
pub const VERSION: &str = include_str!("../../../VERSION").trim_ascii();

/// The longest text read from standard input, in bytes: more than Ghost takes in one message, so
/// a text that is too long is told so by Ghost and never cut.
const INPUT_BYTES: u64 = 200 * 1024;
/// How long one question waits for a chat, in seconds. A longer wait asks again: no call holds
/// Ghost's few places for calls for longer.
const ROUND: u64 = 45;
/// The same for somebody who watches, so what they see moves.
const ROUND_WATCHED: u64 = 10;
/// How long to stand back when Ghost has too many calls at once.
const CROWDED: Duration = Duration::from_secs(1);

/// Runs `ghost <words>` in this terminal and returns its exit code.
pub fn run(arguments: impl IntoIterator<Item = OsString>, app: App) -> i32 {
    let plain = |name: &str| std::env::var_os(name).is_some_and(|value| !value.is_empty());
    let dumb = std::env::var_os("TERM").is_some_and(|term| term == "dumb");
    let (out, err) = (std::io::stdout(), std::io::stderr());
    let colour = out.is_terminal() && !plain("NO_COLOR") && !dumb && system::shows_colour(false);
    let watched = err.is_terminal() && !dumb && system::shows_colour(true);
    let (mut out, mut err) = (out, err);
    let mut say = Say {
        out: &mut out,
        err: &mut err,
        colour,
        watched,
    };
    act(arguments, &Place::new(app), &mut std::io::stdin(), &mut say)
}

/// [`run`], with everything it touches passed in.
pub fn act(
    arguments: impl IntoIterator<Item = OsString>,
    place: &Place,
    input: &mut dyn Read,
    say: &mut Say,
) -> i32 {
    let done = match words::read(arguments) {
        Err(wrong) => Err(wrong.into()),
        Ok(typed) => match typed {
            Typed::Window => show(place, None, false, say),
            Typed::Folder { folder, json } => folder::existing(folder.as_os_str())
                .map_err(Trouble::from)
                .and_then(|folder| show(place, Some(&folder), json, say)),
            Typed::Help(word) => explain(place, word, say),
            Typed::Version => {
                let own = if ghost_door::place::DEVELOPMENT_BUILD {
                    " (a development build)"
                } else {
                    ""
                };
                say.answer(&format!("Ghost {VERSION}{own}"));
                Ok(exit::DONE)
            }
            Typed::Serve => Err(Trouble::Wrong(SERVE.into())),
            Typed::Acp(how) => return acp::run(place, &how),
            Typed::Tool { word, rest } => tool(place, &word, &rest, input, say),
        },
    };
    done.unwrap_or_else(|trouble| {
        say.settle();
        let (code, text) = match trouble {
            Trouble::Wrong(text) => (exit::WRONG, text),
            Trouble::Failed(text) => (exit::FAILED, text),
            Trouble::Away(text) => (exit::AWAY, text),
        };
        say.aside(&text);
        code
    })
}

const SERVE: &str = "This is Ghost for a computer with a screen. Ghost for a server, without one, is a program of its own: https://onghost.dev/download";

/// Opens Ghost's window: the running Ghost shows it, or Ghost is started with it.
fn show(place: &Place, folder: Option<&str>, json: bool, say: &mut Say) -> Result<i32, Trouble> {
    system::let_ghost_forward();
    match place.show(folder) {
        Ok(answer) => {
            if json {
                say.json(&answer);
            }
            if answer["ok"] == true {
                return Ok(exit::DONE);
            }
            Err(Trouble::Failed(text_of(&answer)))
        }
        Err(Unreached::Closed | Unreached::Stranger) => {
            let show = folder.map_or(Show::Window, Show::Folder);
            place.app.start(show).map_err(|_| {
                Trouble::Away("Ghost did not start. Open it by hand, then try again.".into())
            })?;
            if json {
                say.json(&json!({ "ok": true, "started": true }));
            }
            Ok(exit::DONE)
        }
        Err(other) => Err(reach::away(other)),
    }
}

/// `ghost help`, and `ghost help <word>`. The running Ghost says what a word takes; without one,
/// what it was when this program was built. Help never starts Ghost.
fn explain(place: &Place, word: Option<String>, say: &mut Say) -> Result<i32, Trouble> {
    let running = place.look().ok().and_then(|ghost| ghost.tools().ok());
    let Some(word) = word else {
        say.answer(&help::screen(running.as_deref().unwrap_or_default()));
        return Ok(exit::DONE);
    };
    let text = match word.as_str() {
        "open" => "ghost open <folder>\n\nOpens Ghost's window with a new chat in that folder's project. Ghost asks before it makes a project of a folder it does not know. ghost . is the folder you are in.".to_owned(),
        "acp" => acp::HELP.to_owned(),
        "help" => help::screen(running.as_deref().unwrap_or_default()),
        "serve" => SERVE.to_owned(),
        _ => {
            let tools = running.unwrap_or_else(built_with);
            help::word(find(&tools, &word)?)
        }
    };
    say.answer(&text);
    Ok(exit::DONE)
}

/// The tools of this program's own version, all of them.
fn built_with() -> Vec<Tool> {
    Tool::list(&Value::Array(ghost_door::tools::listed(
        ghost_door::tools::Level {
            full: true,
            read: false,
            version: u32::MAX,
        },
    )))
}

fn find<'a>(tools: &'a [Tool], word: &str) -> Result<&'a Tool, Trouble> {
    if let Some(tool) = tools.iter().find(|tool| tool.name == word) {
        return Ok(tool);
    }
    let shown = word.replace('_', "-");
    // A word this link may not use is still a word.
    if built_with().iter().any(|tool| tool.name == word) {
        return Err(Trouble::Failed(format!(
            "The ghost command may not use {shown} here. What it may do is set in Ghost: Settings, Terminal."
        )));
    }
    let known = tools
        .iter()
        .map(Tool::word)
        .chain(words::OWN.map(str::to_owned));
    let mut text = format!("Ghost knows no word \"{}\".", words::shorten(&shown));
    if let Some(near) = tool::nearest(&shown, known) {
        text.push_str(&format!(" Did you mean {near}?"));
    } else if std::path::Path::new(word).is_dir() {
        text.push_str(&format!(" To open the folder: ghost open {word}"));
    } else {
        text.push_str(" ghost help lists them.");
    }
    Err(Trouble::Wrong(text))
}

/// A word that is one of Ghost's tools.
fn tool(
    place: &Place,
    word: &str,
    rest: &[String],
    input: &mut dyn Read,
    say: &mut Say,
) -> Result<i32, Trouble> {
    // What nobody could mean is said before Ghost is started for it.
    let built = built_with();
    if let Some(known) = built.iter().find(|tool| tool.name == word)
        && let Err(wrong) = tool::read(known, rest)
        && !newer(known, rest)
    {
        return Err(wrong.into());
    }
    let ghost = place.reach(|text| say.aside(text))?;
    let tools = ghost.tools()?;
    let tool = find(&tools, word)?;
    let mut line = tool::read(tool, rest)?;
    if let Some(name) = line.input.take() {
        line.arguments.insert(name, json!(typed_in(input)?));
    }
    call(&ghost, tool, line, say)
}

/// Whether only the running Ghost can say if a line is right: it names something this program's own
/// list does not have, or answers a request, whose choices the chat knows.
fn newer(known: &Tool, rest: &[String]) -> bool {
    let named = |name: &str| known.argument(&name.replace('-', "_")).is_some();
    known.name == "answer"
        || rest
            .iter()
            .take_while(|word| *word != "--")
            .filter_map(|word| word.strip_prefix("--"))
            .map(|word| word.split('=').next().unwrap_or(word))
            .any(|name| !named(name) && !matches!(name, "json" | "wait" | "out" | "now"))
}

/// The text on standard input, all of it.
fn typed_in(input: &mut dyn Read) -> Result<String, Trouble> {
    let mut bytes = Vec::new();
    input
        .take(INPUT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| Trouble::Wrong(format!("Standard input could not be read: {error}")))?;
    if bytes.len() as u64 > INPUT_BYTES {
        return Err(reach::away(Unreached::TooLarge));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| Trouble::Wrong("Standard input is not text (UTF-8).".into()))?;
    // PowerShell puts a mark before the first letter.
    let text = text.trim_start_matches('\u{feff}').trim_end();
    if text.is_empty() {
        return Err(Trouble::Wrong("Standard input held no words.".into()));
    }
    Ok(text.to_owned())
}

/// Asks the tool, waits when the line says so, and shows what came of it.
fn call(ghost: &Reached, tool: &Tool, mut line: Line, say: &mut Say) -> Result<i32, Trouble> {
    let waits = tool.name == "wait";
    // A tool that can wait does so for as long as the line says, and not at all unless it says.
    let mut limit = match line.wait {
        Some(Wait::Seconds(seconds)) => Some(Duration::from_secs(seconds)),
        _ => None,
    };
    if waits && let Some(seconds) = line.arguments.remove("seconds") {
        limit = seconds.as_u64().map(Duration::from_secs);
    }
    let began = Instant::now();
    let left = |limit: Option<Duration>| limit.map(|limit| limit.saturating_sub(began.elapsed()));
    let asked = tool.argument("wait").is_some();
    if asked {
        let first = match line.wait {
            None => 0,
            Some(_) => round(left(limit), say.watched),
        };
        line.arguments.insert("wait".into(), json!(first));
    }
    if waits {
        line.arguments.insert(
            "seconds".into(),
            json!(round(left(limit), say.watched).max(1)),
        );
    }
    let chat = line.arguments.get("chat").cloned();
    if waits || line.wait.is_some() {
        say.progress("Waiting. Ctrl+C stops waiting, not the work.");
    }
    let mut answer = ask(ghost, &tool.name, Value::Object(line.arguments), waits)?;
    // Until it is done or asks for something, or the time is over.
    while (waits || line.wait.is_some())
        && answer["error"] != true
        && answer["state"] == "working"
        && left(limit).is_none_or(|left| !left.is_zero())
    {
        say.progress(&so_far(&answer));
        let Some(chat) = answer["chat"]
            .as_str()
            .map(|id| json!(id))
            .or_else(|| chat.clone())
        else {
            break;
        };
        let seconds = round(left(limit), say.watched).max(1);
        answer = ask(
            ghost,
            "wait",
            json!({ "chat": chat, "seconds": seconds }),
            true,
        )?;
    }
    say.settle();
    let picture = answer["image"]["data"].as_str().map(str::to_owned);
    if line.json {
        say.json(&answer);
    } else if answer["error"] == true {
        return Err(Trouble::Failed(text_of(&answer)));
    } else if answer["state"] == "working" && (waits || line.wait.is_some()) {
        say.answer(&format!(
            "{} Not done yet: the work goes on.",
            so_far(&answer)
        ));
    } else {
        say.answer(&text_of(&answer));
        if let Some(picture) = picture {
            say.answer(&keep(&picture, line.out.as_deref(), chat.as_ref())?);
        }
    }
    if answer["error"] == true {
        return Ok(exit::FAILED);
    }
    // Only who waited is told by the exit code how the work ended.
    Ok(match answer["state"].as_str() {
        Some("asks") if waits || line.wait.is_some() => exit::NEEDS_YOU,
        Some("failed" | "stopped" | "working") if waits || line.wait.is_some() => exit::FAILED,
        _ => exit::DONE,
    })
}

/// One call. When Ghost has too many at once it did nothing yet, so this stands back and asks
/// again: for a wait as long as it takes, for anything else a while.
fn ask(ghost: &Reached, tool: &str, arguments: Value, patient: bool) -> Result<Value, Trouble> {
    let until = Instant::now() + CROWDED * 30;
    loop {
        let answer = ghost.call(tool, arguments.clone())?;
        if answer["why"] != "busy" || !(patient || Instant::now() < until) {
            return Ok(answer);
        }
        std::thread::sleep(CROWDED);
    }
}

/// How long the next question waits, in seconds.
fn round(left: Option<Duration>, watched: bool) -> u64 {
    let most = if watched { ROUND_WATCHED } else { ROUND };
    left.map_or(most, |left| {
        let left = left.as_secs() + u64::from(left.subsec_nanos() > 0);
        left.min(most)
    })
}

/// How far the work is, from a wait that ran out: its first line, without what it tells a bot to
/// do next.
fn so_far(answer: &Value) -> String {
    let text = text_of(answer);
    let line = text.lines().next().unwrap_or_default();
    line.split(" Not done after ")
        .next()
        .unwrap_or(line)
        .to_owned()
}

/// Puts a picture in the answer into a file, and says where.
fn keep(picture: &str, out: Option<&str>, chat: Option<&Value>) -> Result<String, Trouble> {
    let bytes = ghost_door::proof::decode_picture(picture)
        .ok_or_else(|| Trouble::Failed("The picture could not be read.".into()))?;
    let file = match out {
        Some(out) => std::path::PathBuf::from(folder::absolute(out.as_ref())?),
        None => {
            // A chat's id names the file only when it can name one.
            let name = chat
                .and_then(Value::as_str)
                .filter(|id| ghost_door::link::word(id))
                .unwrap_or("chat");
            std::env::temp_dir().join(format!("ghost-{name}.jpg"))
        }
    };
    std::fs::write(&file, bytes).map_err(|error| {
        Trouble::Failed(format!(
            "The picture could not be saved to {}: {error}",
            file.display()
        ))
    })?;
    Ok(format!("The picture: {}", file.display()))
}
