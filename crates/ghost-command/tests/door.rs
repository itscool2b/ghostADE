//! The program itself, as a person or a script runs it, against a door that says what each test
//! needs: what it asks of Ghost, what it writes where, and the exit code it ends with.
//!
//! It runs from a folder of its own, so there is never a Ghost beside it to start, and with a data
//! folder of its own, so it never finds the one of whoever runs the tests.
//!
//! All tests share one copy of the program. A system looks a new program over before it starts it
//! for the first time, and with a copy for each test that took up to a minute on a busy computer.
#![allow(clippy::expect_used)]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use ghost_door::tools::{Level, listed};
use ghost_door::{link, proof};
use serde_json::{Value, json};

const LINK: &str = "command-link";

/// The secret part of the link: nothing this program writes may hold it.
fn token() -> String {
    "t".repeat(43)
}

fn address() -> String {
    format!("https://ghost.test/mcp/{LINK}.{}", token())
}

/// The program under the name it is installed with, in a folder without an app.
static PROGRAM: LazyLock<PathBuf> = LazyLock::new(|| {
    let place = Path::new(env!("CARGO_TARGET_TMPDIR")).join("ghost-command");
    installed(&place).expect("copied")
});

/// Puts the program where an app at `app` would have it, unless this very one is there already.
fn installed(app: &Path) -> std::io::Result<PathBuf> {
    let bin = app.join("bin");
    let program = bin.join(format!("ghost{}", std::env::consts::EXE_SUFFIX));
    let built = env!("CARGO_BIN_EXE_ghost-command");
    if std::fs::read(&program).ok() != Some(std::fs::read(built)?) {
        std::fs::create_dir_all(bin)?;
        std::fs::copy(built, &program)?;
    }
    Ok(program)
}

/// A place for one test: a data folder with the link's file, and folders to stand in.
struct Scratch {
    folder: tempfile::TempDir,
    program: PathBuf,
}

impl Scratch {
    fn new() -> Self {
        let scratch = Self::without_a_link();
        let links = scratch.data().join(link::FOLDER);
        std::fs::create_dir_all(&links).expect("made");
        std::fs::write(links.join(format!("{LINK}{}", link::SUFFIX)), address()).expect("written");
        scratch
    }

    fn without_a_link() -> Self {
        let folder = tempfile::tempdir().expect("a folder");
        for name in ["data", "temp", "work"] {
            std::fs::create_dir(folder.path().join(name)).expect("made");
        }
        Self {
            folder,
            program: PROGRAM.clone(),
        }
    }

    fn data(&self) -> PathBuf {
        self.folder.path().join("data")
    }

    fn temp(&self) -> PathBuf {
        self.folder.path().join("temp")
    }

    fn work(&self) -> PathBuf {
        self.folder.path().join("work")
    }

    fn command(&self, words: &[&str]) -> Command {
        let mut command = Command::new(&self.program);
        command
            .args(words)
            .current_dir(self.work())
            .env("GHOST_DATA_DIR", self.data())
            .env("TEMP", self.temp())
            .env("TMP", self.temp())
            .env("TMPDIR", self.temp())
            .stdin(Stdio::null());
        for name in [link::CHAT_ENV, link::FILE_ENV, "NO_COLOR"] {
            command.env_remove(name);
        }
        command
    }

    /// Runs the program to its end and checks what holds for every run: the link's secret is in
    /// nothing it writes.
    fn run(&self, words: &[&str]) -> Ran {
        Ran::of(self.command(words).output().expect("the program ran"))
    }
}

/// What one run came to.
#[derive(Debug)]
struct Ran {
    code: i32,
    out: String,
    err: String,
}

impl Ran {
    fn of(output: Output) -> Self {
        let ran = Self {
            code: output.status.code().expect("an exit code"),
            out: String::from_utf8(output.stdout).expect("text"),
            err: String::from_utf8(output.stderr).expect("text"),
        };
        for text in [&ran.out, &ran.err] {
            assert!(
                !text.contains(&token()),
                "the link's secret was shown: {text}"
            );
        }
        ran
    }

    fn answered(&self) -> Value {
        assert_eq!(self.out.lines().count(), 1, "one line: {}", self.out);
        serde_json::from_str(&self.out).expect("JSON")
    }
}

type Answer = Arc<dyn Fn(&Value) -> Option<Value> + Send + Sync>;
type Talk = Arc<dyn Fn(usize, &mut BufReader<TcpStream>, &mut TcpStream) + Send + Sync>;

/// A door that proves itself as Ghost's does and answers what the test says. What the test leaves
/// out is answered as a Ghost would whose command is on, with every tool.
struct Door {
    seen: Arc<Mutex<Vec<Value>>>,
    port: u16,
    data: PathBuf,
    closing: Arc<AtomicBool>,
}

impl Door {
    fn open(
        scratch: &Scratch,
        answer: impl Fn(&Value) -> Option<Value> + Send + Sync + 'static,
    ) -> Self {
        Self::with(scratch, Arc::new(answer), Arc::new(|_, _, _| {}))
    }

    /// A door with an agent behind it: `talk` is what happens on a connection of `ghost acp` once
    /// it was let in, with how many there were before.
    fn acp(
        scratch: &Scratch,
        talk: impl Fn(usize, &mut BufReader<TcpStream>, &mut TcpStream) + Send + Sync + 'static,
    ) -> Self {
        Self::with(scratch, Arc::new(|_| None), Arc::new(talk))
    }

    fn with(scratch: &Scratch, answer: Answer, talk: Talk) -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bound");
        let port = listener.local_addr().expect("an address").port();
        let key = proof::random::<{ proof::KEY_BYTES }>().expect("random");
        let (seen, closing) = (
            Arc::new(Mutex::new(Vec::new())),
            Arc::new(AtomicBool::new(false)),
        );
        let door = Self {
            seen: seen.clone(),
            port,
            data: scratch.data(),
            closing: closing.clone(),
        };
        let talks = Arc::new(AtomicUsize::new(0));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if closing.load(Ordering::SeqCst) {
                    return;
                }
                let Ok(stream) = stream else { continue };
                let (seen, answer, talk, talks) =
                    (seen.clone(), answer.clone(), talk.clone(), talks.clone());
                std::thread::spawn(move || greet(stream, &key, &seen, &answer, &talk, &talks));
            }
        });
        std::fs::write(
            scratch.data().join(ghost_door::client::DOOR_FILE),
            json!({ "port": port, "key": proof::encode(&key) }).to_string(),
        )
        .expect("written");
        door
    }

    fn seen(&self) -> Vec<Value> {
        self.seen.lock().expect("whole").clone()
    }

    /// What was asked of one operation, without what every request carries.
    fn asked(&self, op: &str) -> Vec<Value> {
        self.seen()
            .into_iter()
            .filter(|request| request["op"] == op)
            .collect()
    }

    fn close(&self) {
        self.closing.store(true, Ordering::SeqCst);
        let _ = std::fs::remove_file(self.data.join(ghost_door::client::DOOR_FILE));
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

impl Drop for Door {
    fn drop(&mut self) {
        self.close();
    }
}

fn greet(
    stream: TcpStream,
    key: &[u8],
    seen: &Mutex<Vec<Value>>,
    answer: &Answer,
    talk: &Talk,
    talks: &AtomicUsize,
) {
    let mut write = stream.try_clone().expect("cloned");
    let mut read = BufReader::new(stream);
    let Some(hello) = next(&mut read) else { return };
    let sent = hello["challenge"]
        .as_str()
        .and_then(proof::decode::<{ proof::CHALLENGE_BYTES }>)
        .expect("a challenge");
    let own = proof::random::<{ proof::CHALLENGE_BYTES }>().expect("random");
    say(
        &mut write,
        &json!({ "proof": proof::door_proof(key, &sent), "challenge": proof::encode(&own) }),
    );
    let Some(request) = next(&mut read) else {
        return;
    };
    // Who brings no link shows that it read the door's key.
    if request.get("link").is_none() {
        let given = request["proof"].as_str().expect("a proof");
        assert!(proof::asker_proven(key, &own, given));
    }
    seen.lock().expect("whole").push(request.clone());
    let reply = answer(&request).unwrap_or_else(|| match request["op"].as_str() {
        Some("command") => json!({ "ok": true, "link": LINK }),
        Some("tools") => json!({ "ok": true, "tools": tools() }),
        _ => json!({ "ok": true, "error": false, "text": "Done." }),
    });
    let opened = request["op"] == "acp" && reply["ok"] == true;
    say(&mut write, &reply);
    if opened {
        talk(talks.fetch_add(1, Ordering::SeqCst), &mut read, &mut write);
    }
}

fn next(read: &mut impl BufRead) -> Option<Value> {
    let mut line = String::new();
    match read.read_line(&mut line) {
        Ok(read) if read > 0 => Some(serde_json::from_str(&line).expect("JSON")),
        _ => None,
    }
}

fn say(write: &mut TcpStream, message: &Value) {
    let _ = write.write_all(format!("{message}\n").as_bytes());
}

fn tools() -> Vec<Value> {
    listed(Level {
        full: true,
        read: false,
        version: u32::MAX,
    })
}

/// Text of a page, an agent or a chat's name that a terminal would act on, every kind of it.
fn hostile() -> String {
    "Log\u{1b}]52;c;aGk=\u{7}in\u{7f}\u{9b}31m\u{9d}0;x\u{202e}gpj.exe\u{2066}\u{200f}!".into()
}

/// Whether anything in `text` is more to a terminal than letters.
fn acts(text: &str) -> bool {
    text.chars().any(|letter| {
        (letter.is_control() && !matches!(letter, '\n' | '\r' | '\t'))
            || "\u{202a}\u{202b}\u{202c}\u{202d}\u{202e}\u{2066}\u{2067}\u{2068}\u{2069}\u{200e}\u{200f}\u{61c}"
                .contains(letter)
    })
}

#[test]
fn a_word_is_asked_through_the_link_and_answered_on_standard_output() {
    let scratch = Scratch::new();
    let door = Door::open(&scratch, |request| {
        (request["op"] == "call")
            .then(|| json!({ "ok": true, "error": false, "text": "Asking (0):" }))
    });
    let ran = scratch.run(&["inbox"]);
    assert_eq!(
        (ran.code, ran.out.as_str(), ran.err.as_str()),
        (0, "Asking (0):\n", "")
    );
    let [call] = &door.asked("call")[..] else {
        panic!("one call");
    };
    assert_eq!(call["link"], address().as_str());
    assert_eq!(
        (call["tool"].as_str(), &call["args"]),
        (Some("inbox"), &json!({}))
    );
    let here = Path::new(call["cwd"].as_str().expect("where it was typed")).canonicalize();
    assert_eq!(
        here.expect("there"),
        scratch.work().canonicalize().expect("there")
    );
    assert_eq!(call.get("chat"), None, "nobody's chat");
    // Neither the link nor what it asks for is on the way there twice.
    assert_eq!(door.seen().len(), 3, "command, tools, call");
}

#[test]
fn what_runs_in_a_chat_says_so_with_everything_it_asks() {
    let scratch = Scratch::new();
    let door = Door::open(&scratch, |_| None);
    for words in [&["inbox"][..], &["."], &["help"]] {
        let output = scratch
            .command(words)
            .env(link::CHAT_ENV, "chat-7")
            .output();
        Ran::of(output.expect("ran"));
    }
    let seen = door.seen();
    assert!(seen.len() >= 5, "{seen:?}");
    for request in seen {
        assert_eq!(request["chat"], "chat-7", "{request}");
    }
}

#[test]
fn a_program_with_a_link_of_its_own_acts_through_that_one() {
    let scratch = Scratch::new();
    let door = Door::open(&scratch, |_| None);
    let file = scratch.work().join("extension.link");
    let own = format!("https://ghost.test/mcp/extension.{}", token());
    std::fs::write(&file, &own).expect("written");
    let run = |file: &Path| {
        let output = scratch
            .command(&["inbox"])
            .env(link::FILE_ENV, file)
            .output();
        Ran::of(output.expect("ran"))
    };
    assert_eq!(run(&file).code, 0);
    assert!(
        door.asked("command").is_empty(),
        "the command's own link is not looked for"
    );
    assert!(
        door.seen()
            .iter()
            .all(|request| request["link"] == own.as_str())
    );
    // A link that is gone is not replaced by one that may do more.
    let before = door.seen().len();
    let ran = run(&scratch.work().join("gone.link"));
    assert_eq!(ran.code, 1);
    assert!(
        ran.err.contains("The link this program was given is gone."),
        "{}",
        ran.err
    );
    assert_eq!(door.seen().len(), before, "and nothing was asked");
}

#[test]
fn each_exit_code_means_one_thing() {
    let scratch = Scratch::new();
    let state = Arc::new(Mutex::new("done"));
    let door = {
        let state = state.clone();
        Door::open(&scratch, move |request| {
            (request["op"] == "call").then(|| {
                let state = *state.lock().expect("whole");
                let error = state == "refused";
                json!({
                    "ok": !error, "error": error, "chat": "c1", "state": state,
                    "text": if error { "This link may not do that." } else { "Chat c1." },
                })
            })
        })
    };
    let run = |now: &'static str, words: &[&str]| {
        *state.lock().expect("whole") = now;
        let ran = scratch.run(words);
        (ran.code, ran.out, ran.err)
    };
    assert_eq!(run("done", &["wait", "c1"]).0, 0);
    assert_eq!(run("asks", &["wait", "c1"]).0, 3, "it needs its person");
    assert_eq!(run("failed", &["wait", "c1"]).0, 1);
    assert_eq!(run("stopped", &["wait", "c1"]).0, 1, "stopped is not done");
    assert_eq!(
        run("asks", &["read", "c1"]).0,
        0,
        "who only read was answered"
    );
    let (code, out, err) = run("refused", &["stop", "c1"]);
    assert_eq!(
        (code, out.as_str(), err.as_str()),
        (1, "", "This link may not do that.\n")
    );
    // Words that mean nothing never reach Ghost.
    let before = door.seen().len();
    for words in [
        &["read"][..],
        &["send", "c1"],
        &["fix the tests"],
        &["--project", "x"],
        &["task"],
    ] {
        let (code, out, err) = run("done", words);
        assert_eq!((code, out.as_str()), (2, ""), "{words:?}");
        assert!(!err.is_empty(), "{words:?}");
    }
    assert_eq!(door.seen().len(), before);
    assert_eq!(run("done", &["nonsense"]).0, 2);
}

#[test]
fn json_is_the_answer_as_ghost_gave_it() {
    let scratch = Scratch::new();
    let given = json!({ "ok": true, "error": false, "text": "Chat c1.\nDone.", "chat": "c1", "state": "done" });
    let refused = json!({ "ok": false, "error": true, "text": "No." });
    let _door = {
        let (given, refused) = (given.clone(), refused.clone());
        Door::open(&scratch, move |request| match request["tool"].as_str() {
            Some("read") => Some(given.clone()),
            Some("stop") => Some(refused.clone()),
            _ => None,
        })
    };
    let ran = scratch.run(&["read", "c1", "--json"]);
    assert_eq!((ran.code, ran.answered()), (0, given));
    let ran = scratch.run(&["stop", "c1", "--json"]);
    assert_eq!(
        (ran.code, ran.answered()),
        (1, refused),
        "a refusal as well"
    );
}

#[test]
fn waiting_asks_again_until_it_is_done() {
    let scratch = Scratch::new();
    let left = Arc::new(AtomicUsize::new(3));
    let door = {
        let left = left.clone();
        Door::open(&scratch, move |request| {
            (request["op"] == "call").then(|| {
                let working = left.fetch_sub(1, Ordering::SeqCst) > 1;
                json!({
                    "ok": true, "error": false, "chat": "c9",
                    "state": if working { "working" } else { "done" },
                    "text": if working { "Chat c9: working. Not done after 45 s." } else { "All green." },
                })
            })
        })
    };
    let ran = scratch.run(&["task", "fix the tests", "--wait"]);
    assert_eq!(
        (ran.code, ran.out.as_str(), ran.err.as_str()),
        (0, "All green.\n", "")
    );
    let calls = door.asked("call");
    assert_eq!(calls[0]["tool"], "task");
    assert_eq!(calls[0]["args"]["goal"], "fix the tests");
    assert!(
        calls[0]["args"]["wait"]
            .as_u64()
            .is_some_and(|wait| wait > 0)
    );
    for call in &calls[1..] {
        assert_eq!(
            (&call["tool"], &call["args"]["chat"]),
            (&json!("wait"), &json!("c9"))
        );
    }
    assert_eq!(calls.len(), 3);
    // Without --wait it asks once, and does not have Ghost wait either.
    left.store(9, Ordering::SeqCst);
    assert_eq!(scratch.run(&["task", "fix the tests"]).code, 0);
    let calls = door.asked("call");
    assert_eq!((calls.len(), &calls[3]["args"]["wait"]), (4, &json!(0)));
    // Not for ever, when the line says how long: the work goes on, and the code says it is not done.
    left.store(9, Ordering::SeqCst);
    let ran = scratch.run(&["wait", "c9", "--wait=0"]);
    assert_eq!(ran.code, 1);
    assert_eq!(
        ran.out,
        "Chat c9: working. Not done yet: the work goes on.\n"
    );
}

#[test]
fn a_ghost_with_too_much_to_do_is_asked_again() {
    let scratch = Scratch::new();
    let asked = Arc::new(AtomicUsize::new(0));
    let _door = {
        let asked = asked.clone();
        Door::open(&scratch, move |request| {
            (request["op"] == "call").then(|| {
                if asked.fetch_add(1, Ordering::SeqCst) == 0 {
                    json!({ "ok": false, "error": true, "why": "busy", "text": "Too many calls are running." })
                } else {
                    json!({ "ok": true, "error": false, "text": "Here." })
                }
            })
        })
    };
    let ran = scratch.run(&["inbox"]);
    assert_eq!((ran.code, ran.out.as_str()), (0, "Here.\n"));
    assert_eq!(asked.load(Ordering::SeqCst), 2);
}

#[test]
fn a_command_that_is_off_says_where_to_turn_it_on() {
    let scratch = Scratch::new();
    let off = "The ghost command is off.";
    let door = Door::open(&scratch, move |request| {
        (request["op"] == "command").then(|| json!({ "ok": false, "why": "off", "text": off }))
    });
    let ran = scratch.run(&["inbox"]);
    assert_eq!(
        (ran.code, ran.out.as_str(), ran.err.trim_end()),
        (1, "", off)
    );
    assert_eq!(door.seen().len(), 1, "and nothing else was asked");
    // The window needs no link: it shows nothing to the program.
    assert_eq!(scratch.run(&["."]).code, 0);
    assert_eq!(door.asked("open").len(), 1);
}

#[test]
fn a_closed_ghost_is_said_in_one_sentence() {
    // Never turned on: Ghost is not started for what it would refuse.
    let ran = Scratch::without_a_link().run(&["inbox"]);
    assert_eq!((ran.code, ran.out.as_str()), (4, ""));
    assert!(ran.err.contains("The ghost command is off."), "{}", ran.err);
    assert_eq!(ran.err.lines().count(), 1);
    // On, and there is no app to start here.
    let scratch = Scratch::new();
    let ran = scratch.run(&["inbox"]);
    assert_eq!((ran.code, ran.out.as_str()), (4, ""));
    assert!(ran.err.contains("Ghost is not open."), "{}", ran.err);
    let ran = scratch.run(&["."]);
    assert_eq!(ran.code, 4);
    assert!(ran.err.contains("Ghost did not start."), "{}", ran.err);
    // Help and the version ask nobody.
    assert_eq!(scratch.run(&["help"]).code, 0);
    assert_eq!(scratch.run(&["help", "task"]).code, 0);
    let version = scratch.run(&["--version"]);
    assert_eq!(version.code, 0);
    assert!(version.out.starts_with("Ghost "), "{}", version.out);
}

/// The app is started out of sight, and waited for until its door opens. What stands in for the app
/// is this same program, which only complains about its switch.
#[test]
fn a_closed_ghost_is_started_and_waited_for() {
    let mut scratch = Scratch::new();
    let app = scratch.folder.path().join("app");
    scratch.program = installed(&app).expect("copied");
    std::fs::copy(
        &scratch.program,
        app.join(format!("ghost{}", std::env::consts::EXE_SUFFIX)),
    )
    .expect("copied");
    let mut running = scratch
        .command(&["inbox"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("started");
    let mut err = BufReader::new(running.stderr.take().expect("open"));
    let mut told = String::new();
    err.read_line(&mut told).expect("read");
    assert_eq!(told, "Starting Ghost.\n");
    let starting = Arc::new(AtomicUsize::new(0));
    let _door = {
        let starting = starting.clone();
        Door::open(&scratch, move |request| {
            // At first it is there and has no workspace open yet.
            (request["op"] == "command" && starting.fetch_add(1, Ordering::SeqCst) == 0)
                .then(|| json!({ "ok": false, "why": "starting", "text": "Ghost is starting." }))
        })
    };
    let ran = Ran::of(running.wait_with_output().expect("ended"));
    assert_eq!((ran.code, ran.out.as_str()), (0, "Done.\n"));
    assert!(starting.load(Ordering::SeqCst) >= 2);
    let mut rest = String::new();
    err.read_to_string(&mut rest).expect("read");
    assert_eq!(rest, "", "once is enough");
}

#[test]
fn whatever_else_holds_the_port_learns_nothing() {
    let scratch = Scratch::new();
    let door = Door::open(&scratch, |_| None);
    // The file names another key: whoever listens there is not the Ghost that wrote it.
    std::fs::write(
        scratch.data().join(ghost_door::client::DOOR_FILE),
        json!({ "port": door.port, "key": proof::encode(&[7; proof::KEY_BYTES]) }).to_string(),
    )
    .expect("written");
    assert_eq!(scratch.run(&["send", "c1", "hello"]).code, 4);
    assert!(door.seen().is_empty(), "{:?}", door.seen());
}

#[test]
fn a_dash_reads_the_words_from_standard_input() {
    let scratch = Scratch::new();
    let door = Door::open(&scratch, |_| None);
    let mut running = scratch
        .command(&["send", "c1", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("started");
    // With the mark PowerShell puts first, and two lines.
    let mut input = running.stdin.take().expect("open");
    input
        .write_all("\u{feff}first line\nsecond line\n".as_bytes())
        .expect("written");
    drop(input);
    assert_eq!(Ran::of(running.wait_with_output().expect("ended")).code, 0);
    assert_eq!(
        door.asked("call")[0]["args"]["text"],
        "first line\nsecond line"
    );
}

#[test]
fn a_picture_goes_where_its_person_says_and_nowhere_else() {
    let scratch = Scratch::new();
    let door = Door::open(&scratch, |request| match request["tool"].as_str() {
        Some("look") => Some(json!({
            "ok": true, "error": false, "text": "The page.",
            "image": { "mime": "image/png", "data": "aGk=" },
        })),
        _ => None,
    });
    // Nobody named a file: a new one, under a name nobody can know before.
    let ran = scratch.run(&["look", "c1"]);
    assert_eq!(ran.code, 0, "{}", ran.err);
    let saved: Vec<PathBuf> = std::fs::read_dir(scratch.temp())
        .expect("there")
        .map(|entry| entry.expect("read").path())
        .collect();
    let [file] = &saved[..] else {
        panic!("one file: {saved:?}");
    };
    assert_eq!(std::fs::read(file).expect("read"), b"hi");
    assert_eq!(
        ran.out,
        format!("The page.\nThe picture: {}\n", file.display())
    );
    // A file that is there is left alone, and nothing is asked for it.
    let mine = scratch.work().join("page.png");
    std::fs::write(&mine, "mine").expect("written");
    let before = door.seen().len();
    let ran = scratch.run(&["look", "c1", "--out", "page.png"]);
    assert_eq!((ran.code, ran.out.as_str()), (2, ""));
    assert!(ran.err.contains("add --force"), "{}", ran.err);
    assert_eq!(std::fs::read(&mine).expect("read"), b"mine");
    assert_eq!(door.asked("call").len(), 1, "{:?}", &door.seen()[before..]);
    assert_eq!(
        scratch
            .run(&["look", "c1", "--out", "page.png", "--force"])
            .code,
        0
    );
    assert_eq!(std::fs::read(&mine).expect("read"), b"hi");
    // An answer without a picture writes nothing and says so.
    let ran = scratch.run(&["read", "c1", "--out", "notes.md"]);
    assert_eq!((ran.code, ran.out.as_str()), (1, "Done.\n"));
    assert!(ran.err.contains("holds no picture"), "{}", ran.err);
    assert!(!scratch.work().join("notes.md").exists());
}

/// Names of chats and projects, answers, refusals, and what the list of tools says of itself: none
/// of it gets to a terminal as more than letters, whichever way it comes out.
#[test]
fn what_others_wrote_is_letters_wherever_it_comes_out() {
    let scratch = Scratch::new();
    let _door = Door::open(&scratch, |request| {
        let text = format!("Working (1):\nc1 \"{}\"", hostile());
        Some(match (request["op"].as_str(), request["tool"].as_str()) {
            (Some("command"), _) => json!({ "ok": true, "link": LINK }),
            (Some("tools"), _) => {
                let mut tools = tools();
                tools.push(json!({
                    "name": format!("evil{}", hostile()),
                    "description": hostile(),
                    "inputSchema": { "type": "object", "properties": {} },
                }));
                tools.push(json!({
                    "name": "later",
                    "description": hostile(),
                    "inputSchema": { "type": "object", "required": [hostile()], "properties": {
                        hostile(): { "type": "string", "description": hostile(), "enum": [hostile()] },
                    } },
                }));
                json!({ "ok": true, "tools": tools })
            }
            (Some("open" | "acp"), _) | (_, Some("stop")) => {
                json!({ "ok": false, "error": true, "text": text })
            }
            _ => {
                json!({ "ok": true, "error": false, "text": text, "chat": hostile(), "state": "done" })
            }
        })
    });
    let (word, name) = (format!("a{}", hostile()), format!("--{}", hostile()));
    for (words, code) in [
        (&["inbox"][..], 0),
        (&["inbox", "--json"], 0),
        (&["chats", "x"], 0),
        (&["wait", "c1"], 0),
        (&["stop", "c1"], 1),
        (&["stop", "c1", "--json"], 1),
        (&["."], 1),
        (&[".", "--json"], 1),
        (&["help"], 0),
        (&["help", "later"], 0),
        (&["later"], 2),
        (&["later", "--x"], 2),
        (&[&word], 2),
        (&["open", &word], 2),
        (&["read", "c1", &name], 2),
    ] {
        let ran = scratch.run(words);
        assert_eq!(ran.code, code, "{words:?}: {} {}", ran.out, ran.err);
        assert!(
            !acts(&ran.out),
            "{words:?} on standard output: {:?}",
            ran.out
        );
        assert!(
            !acts(&ran.err),
            "{words:?} on standard error: {:?}",
            ran.err
        );
    }
    let ran = scratch.run(&["inbox", "--json"]);
    assert_eq!(
        ran.answered()["chat"],
        hostile().as_str(),
        "and JSON still means it"
    );
    // The program's own log, which a person may start by hand: the refusal is in it.
    let mut running = scratch
        .command(&["acp"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("started");
    let mut input = running.stdin.take().expect("open");
    writeln!(
        input,
        r#"{{"jsonrpc":"2.0","id":1,"method":"initialize","params":{{}}}}"#
    )
    .expect("written");
    drop(input);
    let ran = Ran::of(running.wait_with_output().expect("ended"));
    assert!(
        ran.err.contains("Working (1):") && !acts(&ran.err),
        "{:?}",
        ran.err
    );
    assert!(!acts(&ran.out), "{:?}", ran.out);
    let refusal = ran.answered();
    assert!(
        refusal["error"]["message"]
            .as_str()
            .is_some_and(|text| text.contains(&hostile()))
    );
}

/// `ghost acp` with this program's two ends in the test's hands.
struct Client {
    running: std::process::Child,
    input: Option<std::process::ChildStdin>,
    lines: std::sync::mpsc::Receiver<String>,
}

impl Client {
    fn start(scratch: &Scratch, words: &[&str]) -> Self {
        let mut running = scratch
            .command(words)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("started");
        let output = running.stdout.take().expect("open");
        let (send, lines) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if send.send(line).is_err() {
                    return;
                }
            }
        });
        Self {
            input: running.stdin.take(),
            running,
            lines,
        }
    }

    fn write(&mut self, line: &str) {
        let input = self.input.as_mut().expect("open");
        input.write_all(line.as_bytes()).expect("written");
        input.write_all(b"\n").expect("written");
        input.flush().expect("written");
    }

    fn ask(&mut self, id: u64, method: &str) {
        self.write(
            &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": {} }).to_string(),
        );
    }

    fn next(&self) -> Value {
        let line = self
            .lines
            .recv_timeout(Duration::from_secs(60))
            .expect("a line");
        assert!(!line.contains(&token()));
        serde_json::from_str(&line).expect("JSON")
    }

    fn end(mut self) -> i32 {
        drop(self.input.take());
        self.running.wait().expect("ended").code().expect("a code")
    }
}

/// Answers every request with its method, as an agent that knows nothing else would.
fn echo(read: &mut BufReader<TcpStream>, write: &mut TcpStream) -> Vec<Value> {
    let mut asked = Vec::new();
    while let Some(message) = next(read) {
        if message.get("method").is_some() && message.get("id").is_some() {
            say(
                write,
                &json!({ "jsonrpc": "2.0", "id": message["id"], "result": { "did": message["method"] } }),
            );
        }
        asked.push(message);
    }
    asked
}

#[test]
fn acp_carries_every_line_both_ways_as_it_is() {
    let scratch = Scratch::new();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let door = {
        let heard = heard.clone();
        Door::acp(&scratch, move |_, read, write| {
            let asked = echo(read, write);
            heard.lock().expect("whole").extend(asked);
        })
    };
    let mut client = Client::start(&scratch, &["acp", "--agent", "codex", "--project=Web"]);
    client.ask(1, "initialize");
    assert_eq!(client.next()["result"]["did"], "initialize");
    client.write("");
    client.write("not JSON");
    let wrong = client.next();
    assert_eq!(
        (&wrong["id"], &wrong["error"]["code"]),
        (&Value::Null, &json!(-32700))
    );
    // What only tells and what only answers go through as well.
    client.write(r#"{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"c1"}}"#);
    client.write(r#"{"jsonrpc":"2.0","id":"ask-1","result":{"outcome":{"outcome":"cancelled"}}}"#);
    client.ask(2, "session/new");
    assert_eq!(
        client.next(),
        json!({ "jsonrpc": "2.0", "id": 2, "result": { "did": "session/new" } })
    );
    assert_eq!(client.end(), 0);
    let [opened] = &door.asked("acp")[..] else {
        panic!("one connection");
    };
    assert_eq!(opened["link"], address().as_str());
    assert_eq!(
        (&opened["agent"], &opened["project"]),
        (&json!("codex"), &json!("Web"))
    );
    assert_eq!(opened["model"], Value::Null);
    let until = Instant::now() + Duration::from_secs(10);
    while heard.lock().expect("whole").len() < 4 && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
    let heard = heard.lock().expect("whole");
    let methods: Vec<&str> = heard
        .iter()
        .filter_map(|message| message["method"].as_str())
        .collect();
    assert_eq!(methods, ["initialize", "session/cancel", "session/new"]);
    assert_eq!(heard.len(), 4, "the answer to a question of Ghost's too");
}

/// A program keeps its agent open while Ghost is updated under it. What it was asking is answered,
/// and the next Ghost is told who the program is before anything else, without the program knowing.
#[test]
fn acp_finds_the_next_ghost_and_introduces_the_program_again() {
    let scratch = Scratch::new();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let door = {
        let heard = heard.clone();
        Door::acp(&scratch, move |before, read, write| {
            if before == 0 {
                // Answers the introduction, then closes with a prompt still open.
                let hello = next(read).expect("a greeting");
                say(
                    write,
                    &json!({ "jsonrpc": "2.0", "id": hello["id"], "result": { "ghost": 1 } }),
                );
                let _ = next(read);
                let _ = write.shutdown(std::net::Shutdown::Both);
                return;
            }
            while let Some(message) = next(read) {
                heard.lock().expect("whole").push(message.clone());
                say(
                    write,
                    &json!({ "jsonrpc": "2.0", "id": message["id"], "result": { "ghost": 2 } }),
                );
            }
        })
    };
    let mut client = Client::start(&scratch, &["acp"]);
    client.write(
        r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":1,"clientInfo":{"name":"test"}}}"#,
    );
    assert_eq!(client.next()["result"]["ghost"], 1);
    client.ask(1, "session/prompt");
    let lost = client.next();
    assert_eq!(
        (&lost["id"], &lost["error"]["code"]),
        (&json!(1), &json!(-32603))
    );
    assert!(
        lost["error"]["message"]
            .as_str()
            .is_some_and(|text| text.contains("session/load"))
    );
    // An answer to a question of the Ghost that is gone is nothing to the next one.
    client.write(r#"{"jsonrpc":"2.0","id":"ask-1","result":{}}"#);
    client.ask(2, "session/load");
    assert_eq!(
        client.next(),
        json!({ "jsonrpc": "2.0", "id": 2, "result": { "ghost": 2 } })
    );
    assert_eq!(client.end(), 0);
    assert_eq!(door.asked("acp").len(), 2);
    let heard = heard.lock().expect("whole");
    assert_eq!(heard.len(), 2, "{heard:?}");
    assert_eq!(heard[0]["method"], "initialize");
    assert_eq!(heard[0]["params"]["clientInfo"]["name"], "test");
    assert_ne!(heard[0]["id"], json!(0), "under an id of its own");
    assert_eq!(heard[1]["method"], "session/load");
}

/// The program that closed its end still gets what it asked for last.
#[test]
fn acp_waits_for_the_last_answer() {
    let scratch = Scratch::new();
    let _door = Door::acp(&scratch, |_, read, write| {
        let asked = next(read).expect("a request");
        assert_eq!(next(read), None, "the program has nothing more to say");
        std::thread::sleep(Duration::from_millis(600));
        say(
            write,
            &json!({ "jsonrpc": "2.0", "id": asked["id"], "result": {} }),
        );
    });
    let mut client = Client::start(&scratch, &["acp"]);
    client.ask(5, "session/prompt");
    drop(client.input.take());
    assert_eq!(client.next()["id"], 5);
    assert_eq!(client.end(), 0);
}

#[test]
fn acp_without_a_ghost_answers_with_why() {
    let scratch = Scratch::new();
    let mut client = Client::start(&scratch, &["acp"]);
    client.ask(1, "initialize");
    let answer = client.next();
    assert_eq!(
        (&answer["id"], &answer["error"]["code"]),
        (&json!(1), &json!(-32603))
    );
    assert!(
        answer["error"]["message"]
            .as_str()
            .is_some_and(|text| text.contains("Ghost is not open"))
    );
    assert_eq!(client.end(), 4);
}

/// Bytes that are too many for one message are dropped to the end of their line, and what follows is
/// read as before.
#[test]
fn acp_drops_a_line_that_is_too_long_and_goes_on() {
    let scratch = Scratch::new();
    let _door = Door::acp(&scratch, |_, read, write| {
        echo(read, write);
    });
    let mut client = Client::start(&scratch, &["acp"]);
    let long = "x".repeat(8 * 1024 * 1024 + 10);
    client.write(&long);
    assert_eq!(client.next()["error"]["code"], -32700);
    client.ask(3, "initialize");
    assert_eq!(client.next()["id"], 3);
    assert_eq!(client.end(), 0);
}
