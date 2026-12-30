//! What becomes of a session once it is read.
use serde_json::json;

use super::super::made_up::{Home, MINUTE, MORNING, Talk};
use super::*;
use crate::chatstore::import::Place;
use crate::session::terminal_import::Cli;

const NOW: Millis = MORNING + 100 * MINUTE;

fn turn(prompt: &str, started_at: Millis, ended_at: Millis) -> ImportedTurn {
    ImportedTurn {
        prompt: prompt.into(),
        answer: "done".into(),
        started_at,
        ended_at,
        edits: Vec::new(),
    }
}

fn chat(session: &str, source: Source) -> Chat {
    let folder = Path::new("/work/app").to_owned();
    Chat {
        found: Found {
            agent: "claude",
            session: session.into(),
            cwd: "/work/app".into(),
            title: None,
            first: "mend it".into(),
            first_at: MORNING,
            last_at: MORNING + 9 * MINUTE,
            source,
        },
        place: Place {
            folder: folder.clone(),
            project: folder,
        },
        worktree: None,
    }
}

fn file(session: &str, path: impl Into<std::path::PathBuf>) -> Chat {
    chat(
        session,
        Source::File {
            vendor: Vendor::Claude,
            path: path.into(),
        },
    )
}

fn making() -> Making {
    Making {
        redactor: Arc::new(Redactor::standard()),
        names: [("claude", "Claude Code".to_owned())].into(),
        visit: "visit".into(),
        at: NOW,
    }
}

fn times(turns: &[ImportedTurn]) -> Vec<(Millis, Millis)> {
    turns.iter().map(|t| (t.started_at, t.ended_at)).collect()
}

/// Minutes after the morning, for a session found as `chat` says.
fn told(turns: &mut [ImportedTurn]) -> Vec<(Millis, Millis)> {
    tell_times(turns, &chat("a", Source::Command).found, NOW);
    times(turns)
        .into_iter()
        .map(|(start, end)| ((start - MORNING) / MINUTE, (end - MORNING) / MINUTE))
        .collect()
}

#[test]
fn a_turn_keeps_its_own_time_in_the_order_things_were_said() {
    let at = |minutes: Millis| MORNING + minutes * MINUTE;
    // In order, as nearly every session is.
    let mut turns = [turn("one", at(1), at(2)), turn("two", at(4), at(5))];
    assert_eq!(told(&mut turns), [(1, 2), (4, 5)]);
    // A prompt typed while the agent worked was typed before the answer ahead of it ended, one has
    // no time, and one is from a clock that ran ahead.
    let mut turns = [
        turn("one", at(1), at(6)),
        turn("two", at(4), at(5)),
        turn("three", 0, 0),
        turn("four", at(500), at(501)),
    ];
    assert_eq!(told(&mut turns), [(1, 6), (6, 6), (6, 6), (100, 100)]);
}

#[test]
fn a_session_that_names_no_times_has_only_its_beginning_and_its_end() {
    let mut turns = [turn("one", 0, 0), turn("two", 0, 0), turn("three", 0, 0)];
    turns[1].edits = vec![(0, 3)];
    // Nothing says how long the last one took, so nothing is made up.
    assert_eq!(told(&mut turns), [(0, 0), (0, 0), (9, 9)]);
    assert_eq!(turns[1].edits, [(MORNING, 3)]);
}

#[test]
fn an_edit_counts_when_it_was_made_and_never_later_than_now() {
    let mut turns = [turn("one", MORNING, MORNING + MINUTE)];
    turns[0].edits = vec![(MORNING + 5, 1), (0, 2), (NOW + DAYS, 3)];
    told(&mut turns);
    assert_eq!(turns[0].edits, [(MORNING + 5, 1), (MORNING, 2), (NOW, 3)]);
}

const DAYS: Millis = super::super::made_up::DAY;

#[test]
fn grok_builds_times_stand_beside_its_words() {
    let home = Home::new();
    let folder = home.path().join("app");
    let path = home.grok(
        &Talk {
            id: "g-1",
            cwd: &folder,
            at: MORNING,
            said: &["one", "a", "two", "b"],
        },
        "Mend it",
    );
    let read = || {
        let mut read = lines::whole(Vendor::Grok, &path, &|| false)
            .expect("read")
            .expect("not stopped");
        assert_eq!(times(&read.turns), [(0, 0), (0, 0)]);
        grok_times(&path, &mut read.turns);
        times(&read.turns)
    };
    let at = |minutes: Millis| MORNING + minutes * MINUTE;
    assert_eq!(read(), [(at(0), at(1)), (at(2), at(3))]);
    // One turn more than was said: whose times are they?
    let events = path.with_file_name("events.jsonl");
    let mut text = std::fs::read_to_string(&events).expect("read");
    text.push_str("{\"type\":\"turn_started\",\"ts\":\"2026-05-07T09:00:00Z\"}\n");
    std::fs::write(&events, text).expect("write");
    assert_eq!(read(), [(0, 0), (0, 0)]);
    std::fs::remove_file(&events).expect("remove");
    assert_eq!(read(), [(0, 0), (0, 0)]);
}

/// Everything the making of `chosen` says, with a word for each chat that is ready.
fn made(chosen: &[Chat], tools: &[Tool]) -> Vec<Result<(String, bool), ChatImportReason>> {
    let mut told = Vec::new();
    making().all(chosen, tools, &|| false, &mut |made| {
        told.push(made.map(|ready| (format!("{:?}", ready.chat), ready.partly)));
        true
    });
    told
}

#[test]
fn what_somebody_pasted_is_not_copied_a_second_time() {
    let home = Home::new();
    // Made here, so that no scanner takes it for a real one.
    let secret = format!("ghp_{}", "a1B2".repeat(9));
    let said = [format!("use {secret}"), format!("I used {secret}")];
    let said: Vec<&str> = said.iter().map(String::as_str).collect();
    let path = home.claude(&Talk {
        id: "a",
        cwd: Path::new("/work/app"),
        at: MORNING,
        said: &said,
    });
    let mut chat = file("a", path);
    chat.found.title = Some(format!("About {secret}"));
    let told = made(&[chat], &[]);
    let [Ok((chat, false))] = told.as_slice() else {
        panic!("one whole chat");
    };
    assert!(chat.contains("I used "), "the words are there");
    assert!(!chat.contains(&secret), "the token is not");
}

#[test]
fn every_chosen_chat_is_answered_for() {
    let home = Home::new();
    let cwd = Path::new("/work/app");
    let user = |text: &str| json!({"type": "user", "message": {"content": text}});
    let whole = home.claude_rows("whole", cwd, &[user("mend it")]);
    let empty = home.claude_rows("empty", cwd, &[json!({"type": "mode"})]);
    let damaged = whole.with_file_name("damaged.jsonl");
    std::fs::write(&damaged, "garbage\nand more\n").expect("write");
    let partly = whole.with_file_name("partly.jsonl");
    std::fs::write(&partly, format!("{}\ngarbage\n", user("mend it"))).expect("write");
    // A folder where the file was.
    let folder = whole.with_file_name("folder.jsonl");
    std::fs::create_dir(&folder).expect("folder");
    let chosen = [
        file("whole", whole.clone()),
        chat("asked", Source::Command),
        file("gone", whole.with_file_name("gone.jsonl")),
        file("empty", empty),
        file("damaged", damaged),
        file("partly", partly),
        file("folder", folder),
    ];
    let told: Vec<Result<bool, ChatImportReason>> = made(&chosen, &[])
        .into_iter()
        .map(|made| made.map(|(_, partly)| partly))
        .collect();
    assert_eq!(
        told,
        [
            Ok(false),
            Err(ChatImportReason::Gone),
            Err(ChatImportReason::Empty),
            Err(ChatImportReason::Unreadable),
            Ok(true),
            Err(ChatImportReason::Unreadable),
            // The agent is no longer here to be asked: it comes last.
            Err(ChatImportReason::NoAnswer),
        ]
    );
    let told = made(&chosen[..1], &[]);
    let said =
        "Brought in from Claude Code. The steps between the messages stay in its own history.";
    assert!(told[0].as_ref().is_ok_and(|(chat, _)| chat.contains(said)));
    assert!(
        told[0]
            .as_ref()
            .is_ok_and(|(chat, _)| !chat.contains("damaged or too long"))
    );
    let told = made(&chosen[5..6], &[]);
    assert!(
        told[0]
            .as_ref()
            .is_ok_and(|(chat, _)| chat.contains("damaged or too long"))
    );
}

#[test]
fn it_ends_when_somebody_stops_it_or_has_enough() {
    let home = Home::new();
    let cwd = Path::new("/work/app");
    let row = json!({"type": "user", "message": {"content": "mend it"}});
    let chosen: Vec<Chat> = (0..4)
        .map(|n| {
            file(
                &format!("{n}"),
                home.claude_rows(&format!("{n}"), cwd, std::slice::from_ref(&row)),
            )
        })
        .chain([chat("asked", Source::Command)])
        .collect();
    let missing = Tool {
        agent: "claude",
        vendor: Vendor::Hermes,
        cli: Cli {
            program: home.path().join("missing"),
            args: Vec::new(),
            env: Vec::new(),
        },
    };
    let tools = [missing];
    let told = std::cell::Cell::new(0);
    let all = |stop: u32, enough: u32| {
        told.set(0);
        making().all(&chosen, &tools, &|| told.get() == stop, &mut |_| {
            told.set(told.get() + 1);
            told.get() < enough
        });
        told.get()
    };
    assert_eq!(all(9, 2), 2);
    assert_eq!(all(3, 9), 3);
    // Without either, the one that has to be asked for is answered for as well.
    assert_eq!(all(9, 9), 5);
}
