//! `ghost acp`: Ghost as an agent for any program that speaks the Agent Client Protocol, on
//! standard input and output.
//!
//! The agent itself is in the core (`crates/ghost-remote/src/acp`), where the chats and the link's
//! rights are. This is the pipe to it: each line the program writes goes to Ghost's door as it is,
//! and each line Ghost writes comes out here. What it adds is that a program may keep it open for
//! days while Ghost comes and goes: a Ghost that closed, or was replaced by its update, is found
//! again at the next line, introduced once more, and whatever was still being asked of the one
//! that is gone is answered with why.
//!
//! What goes wrong is said to the program, and on standard error for its log or for whoever started
//! this in a terminal: without the characters a terminal acts on, as everything else
//! ([`crate::say`]).

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};

use crate::exit;
use crate::reach::{Place, Trouble, text_of};
use crate::say::{clean, written};
use crate::words::Acp;

pub const HELP: &str = "ghost acp [--agent <id>] [--model <model>] [--project <name>]

Ghost as an agent over the Agent Client Protocol, on standard input and output. An
editor or another program starts it as it starts any agent, and every session it opens
is a chat in Ghost, in the project of the folder it names. You see the chat in Ghost
while it works, and can go on with it there.

  --agent <id>            The agent of new chats. Without it: the project's own.
  --model <model>         Their model, by a value the agent offers.
  --project <name>        One project for every session, whatever folder it names.

What it may do is what the ghost command may do: Settings, Terminal, in Ghost.";

/// The longest line either end may write, in bytes: a message with a picture in it.
const LINE: usize = 8 * 1024 * 1024;
/// How long the last answers are waited for once the program has nothing more to say.
const LAST: Duration = Duration::from_secs(10);

/// JSON-RPC's own codes.
const PARSE_ERROR: i64 = -32700;
const INTERNAL_ERROR: i64 = -32603;

/// What the id of this pipe's own introduction begins with. A program's own ids are numbers or its
/// own texts; one that begins like this would be answered twice, so nothing does.
const AGAIN: &str = "ghost-command:";

pub fn run(place: &Place, how: &Acp) -> i32 {
    carry(
        place,
        how,
        &mut BufReader::new(std::io::stdin()),
        Box::new(std::io::stdout()),
        &mut std::io::stderr(),
    )
}

/// What both ends share.
struct Shared {
    state: Mutex<State>,
    /// Something was answered, or Ghost went away.
    moved: Condvar,
}

struct State {
    out: Box<dyn Write + Send>,
    /// The program's requests that Ghost has not answered, by their id as it is written.
    asked: BTreeMap<String, Value>,
    /// Which connection is the one in use; a reader of an earlier one has nothing to say.
    turn: u64,
    ghost: Option<TcpStream>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl State {
    fn write(&mut self, line: &str) {
        let _ = self.out.write_all(written(line).as_bytes());
        let _ = self.out.write_all(b"\n");
        let _ = self.out.flush();
    }

    fn refuse(&mut self, id: &Value, code: i64, message: &str) {
        let answer = json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message },
        });
        self.write(&answer.to_string());
    }

    /// Ghost is gone: whatever was asked of it is answered with why.
    fn gone(&mut self, why: &str) {
        if let Some(ghost) = self.ghost.take() {
            let _ = ghost.shutdown(Shutdown::Both);
        }
        for (_, id) in std::mem::take(&mut self.asked) {
            self.refuse(&id, INTERNAL_ERROR, why);
        }
    }
}

/// Carries lines both ways until the program has nothing more to say.
fn carry(
    place: &Place,
    how: &Acp,
    input: &mut dyn BufRead,
    out: Box<dyn Write + Send>,
    err: &mut dyn Write,
) -> i32 {
    let shared = Arc::new(Shared {
        state: Mutex::new(State {
            out,
            asked: BTreeMap::new(),
            turn: 0,
            ghost: None,
        }),
        moved: Condvar::new(),
    });
    // How the program introduced itself, to say it again to the next Ghost.
    let mut introduction: Option<Value> = None;
    let mut reached = false;
    loop {
        let line = match line(input) {
            Ok(Some(line)) => line,
            Ok(None) => break,
            Err(TooLong) => {
                shared.lock().refuse(
                    &Value::Null,
                    PARSE_ERROR,
                    "This message is larger than Ghost takes (8 MB).",
                );
                continue;
            }
        };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            shared
                .lock()
                .refuse(&Value::Null, PARSE_ERROR, "This is not JSON.");
            continue;
        };
        let request = message.get("method").is_some();
        let id = message.get("id").filter(|_| request).cloned();
        let introduces = request && message["method"] == "initialize";
        let connected = shared.lock().ghost.is_some();
        if !connected {
            // An answer to a question of a Ghost that is gone is nothing to the next one.
            if !request {
                continue;
            }
            let again = introduction.as_ref().filter(|_| !introduces);
            match connect(place, how, again, &shared, err) {
                Ok(()) => reached = true,
                Err(why) => {
                    // The program shows its person what an answer says; its log has it as well.
                    aside(err, &why);
                    if let Some(id) = &id {
                        shared.lock().refuse(id, INTERNAL_ERROR, &why);
                    }
                    continue;
                }
            }
        }
        if introduces {
            introduction = Some(message);
        }
        let mut state = shared.lock();
        if let Some(id) = id {
            state.asked.insert(id.to_string(), id);
        }
        let sent = state.ghost.as_mut().is_some_and(|ghost| send(ghost, &line));
        if !sent {
            state.gone(CLOSED);
        }
    }
    // The program closed its end. What it asked last is still answered; the work goes on in Ghost.
    let state = shared.lock();
    if let Some(ghost) = &state.ghost {
        let _ = ghost.shutdown(Shutdown::Write);
    }
    let _ = shared
        .moved
        .wait_timeout_while(state, LAST, |state| !state.asked.is_empty());
    if reached { exit::DONE } else { exit::AWAY }
}

/// Something for the log of the program that started this.
fn aside(err: &mut dyn Write, text: &str) {
    let _ = writeln!(err, "{}", clean(text).trim_end());
    let _ = err.flush();
}

const CLOSED: &str =
    "Ghost closed while this ran. The chat is kept: open it again with session/load.";

fn send(ghost: &mut TcpStream, line: &str) -> bool {
    ghost
        .write_all(line.trim_end().as_bytes())
        .and_then(|()| ghost.write_all(b"\n"))
        .is_ok()
}

/// Finds Ghost, starting it when it is closed, and opens a conversation with its agent. `again`:
/// how the program introduced itself to the Ghost before this one.
fn connect(
    place: &Place,
    how: &Acp,
    again: Option<&Value>,
    shared: &Arc<Shared>,
    err: &mut dyn Write,
) -> Result<(), String> {
    let words = |trouble: Trouble| match trouble {
        Trouble::Wrong(text) | Trouble::Failed(text) | Trouble::Away(text) => text,
    };
    let ghost = place.reach(|text| aside(err, text)).map_err(words)?;
    let request = ghost.request(json!({
        "op": "acp",
        "agent": how.agent,
        "model": how.model,
        "project": how.project,
    }));
    let away = |error| words(crate::reach::away(error));
    let (answer, conversation) = ghost
        .door
        .knock()
        .and_then(|talk| talk.begin(&request, Duration::from_secs(20)))
        .map_err(away)?;
    if answer["ok"] != true {
        return Err(text_of(&answer));
    }
    let mut write = conversation.write;
    let mut state = shared.lock();
    state.turn += 1;
    let turn = state.turn;
    let introduced = again.map(|introduction| {
        let id = format!("{AGAIN}{turn}");
        let mut message = introduction.clone();
        message["id"] = json!(id);
        if !send(&mut write, &message.to_string()) {
            return Err(CLOSED.to_owned());
        }
        Ok(id)
    });
    let introduced = introduced.transpose()?;
    state.ghost = Some(write);
    drop(state);
    let shared = Arc::clone(shared);
    std::thread::spawn(move || listen(conversation.read, turn, introduced, &shared));
    Ok(())
}

/// Brings what Ghost says to the program, until Ghost is gone.
fn listen(mut read: impl BufRead, turn: u64, introduced: Option<String>, shared: &Shared) {
    while let Ok(Some(line)) = line(&mut read) {
        let line = line.trim_end();
        if line.is_empty() {
            continue;
        }
        let message: Value = serde_json::from_str(line).unwrap_or(Value::Null);
        let answers = message.get("method").is_none();
        let id = message.get("id");
        // Ghost answering this pipe, not the program.
        if answers && introduced.is_some() && id.and_then(Value::as_str) == introduced.as_deref() {
            continue;
        }
        let mut state = shared.lock();
        if state.turn != turn {
            return;
        }
        state.write(line);
        if answers && let Some(id) = id {
            state.asked.remove(&id.to_string());
            shared.moved.notify_all();
        }
    }
    let mut state = shared.lock();
    if state.turn == turn {
        state.gone(CLOSED);
        shared.moved.notify_all();
    }
}

struct TooLong;

/// The next line, or nothing at the end. One that is too long is read to its end and dropped.
fn line(from: &mut (impl BufRead + ?Sized)) -> Result<Option<String>, TooLong> {
    let mut bytes = Vec::new();
    let read = from
        .take(LINE as u64 + 1)
        .read_until(b'\n', &mut bytes)
        .unwrap_or(0);
    if read == 0 {
        return Ok(None);
    }
    if bytes.len() > LINE && bytes.last() != Some(&b'\n') {
        loop {
            bytes.clear();
            let read = from
                .take(LINE as u64)
                .read_until(b'\n', &mut bytes)
                .unwrap_or(0);
            if read == 0 || bytes.last() == Some(&b'\n') {
                return Err(TooLong);
            }
        }
    }
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}
