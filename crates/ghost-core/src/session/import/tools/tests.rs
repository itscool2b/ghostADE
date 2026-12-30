//! What OpenCode 1.19.4 and Hermes 0.22 print, from sessions made by hand, and commands that
//! misbehave.
use std::time::Instant;

use serde_json::json;

use super::*;
use crate::session::import::made_up::{EXPORT, answering, calls, hermes, lines, script};

fn tool(vendor: Vendor, program: PathBuf) -> Tool {
    Tool {
        agent: if vendor == Vendor::Hermes {
            "hermes"
        } else {
            "opencode"
        },
        vendor,
        cli: Cli {
            program,
            args: Vec::new(),
            env: ghost_process::process_env()
                .into_iter()
                .map(|(key, value)| (key.as_os_str().to_owned(), value))
                .collect(),
        },
    }
}

fn listed(tool: &Tool, folders: &[PathBuf]) -> Listed {
    tool.list(folders, &|_, id| id == "known", &|| false, &mut |_, _| {})
        .expect("not stopped")
        .expect("an answer")
}

#[test]
fn opencode_answers_for_all_its_sessions_at_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let rows = json!([
        {"id": "ses_1", "title": "Mend the parser", "directory": "/work/app",
         "created": 1_766_000_000_000_i64, "updated": 1_766_000_005_000_i64, "first": "why does an empty line fail"},
        {"id": "ses_2", "title": "New session - 2026-05-07T17:24:21.000Z", "directory": "/work/app",
         "created": 1_766_000_000_000_i64, "updated": 1_766_000_004_000_i64, "first": "\n  look at the tests\nand mend them"},
        {"id": "ses_3", "title": "Nobody spoke", "directory": "/work/app", "created": 1, "updated": 2, "first": null},
        {"id": "known", "title": "Ghost has it", "directory": "/work/app", "created": 1, "updated": 2, "first": "hello"},
        {"id": "../ses", "title": "No id of a session", "directory": "/work/app", "created": 1, "updated": 2, "first": "hello"},
    ]);
    let program = answering(
        dir.path(),
        &[("db", &serde_json::to_string_pretty(&rows).unwrap())],
    );
    let listed = listed(&tool(Vendor::OpenCode, program), &[]);
    let told: Vec<_> = listed
        .found
        .iter()
        .map(|one| {
            assert_eq!((one.agent, &one.source), ("opencode", &Source::Command));
            (
                one.session.as_str(),
                one.cwd.as_str(),
                one.title.as_deref(),
                one.first.as_str(),
                one.last_at,
            )
        })
        .collect();
    assert_eq!(
        told,
        [
            (
                "ses_1",
                "/work/app",
                Some("Mend the parser"),
                "why does an empty line fail",
                1_766_000_005_000
            ),
            (
                "ses_2",
                "/work/app",
                None,
                "look at the tests",
                1_766_000_004_000
            ),
        ]
    );
    assert_eq!(listed.known, 1);
    assert_eq!(calls(dir.path()).len(), 1);
}

/// A version without that command answers for the folder it is asked in, and in folders without a
/// repository always the same.
#[test]
fn an_opencode_that_cannot_is_asked_folder_by_folder() {
    let dir = tempfile::tempdir().expect("tempdir");
    let rows = json!([
        {"id": "ses_1", "title": "Mend the parser", "updated": 1_766_000_005_000_i64,
         "created": 1_766_000_000_000_i64, "projectId": "global", "directory": "/work/app"},
    ]);
    let program = answering(dir.path(), &[("session", &rows.to_string())]);
    let folders = [dir.path().to_owned(), std::env::temp_dir()];
    let listed = listed(&tool(Vendor::OpenCode, program), &folders);
    assert_eq!(listed.found.len(), 1);
    assert_eq!(listed.found[0].title.as_deref(), Some("Mend the parser"));
    assert_eq!(listed.found[0].first, "Mend the parser");
    assert_eq!(calls(dir.path()).len(), 3);
}

#[test]
fn an_agent_that_gives_no_answer_says_so() {
    let dir = tempfile::tempdir().expect("tempdir");
    let folders = [dir.path().to_owned()];
    for vendor in [Vendor::OpenCode, Vendor::Hermes] {
        for program in [answering(dir.path(), &[]), dir.path().join("missing")] {
            let mut tool = tool(vendor, program);
            let answer = tool.list(&folders, &|_, _| false, &|| false, &mut |_, _| {});
            assert!(matches!(answer, Some(Err(()))));
            tool.agent = "x";
            let mut told = Vec::new();
            tool.read(
                &HashSet::from(["s1".to_owned()]),
                &|| false,
                &mut |id, whole| {
                    told.push((id.to_owned(), whole.expect_err("nothing")));
                    true
                },
            );
            assert_eq!(told, [("s1".to_owned(), ChatImportReason::NoAnswer)]);
        }
    }
}

#[test]
fn an_opencode_session_is_read_whole() {
    let dir = tempfile::tempdir().expect("tempdir");
    let program = answering(dir.path(), &[("export", EXPORT)]);
    let mut read = Vec::new();
    tool(Vendor::OpenCode, program).read(
        &HashSet::from(["ses_1".to_owned()]),
        &|| false,
        &mut |id, whole| {
            read.push((id.to_owned(), whole.expect("read")));
            true
        },
    );
    assert_eq!(read.len(), 1);
    let turns = &read[0].1.turns;
    assert_eq!(turns.len(), 1);
    assert_eq!(
        (
            turns[0].prompt.as_str(),
            turns[0].answer.as_str(),
            turns[0].started_at,
            turns[0].ended_at
        ),
        (
            "why does an empty line fail",
            "Because the loop stops at it.",
            1_766_000_000_000,
            1_766_000_004_000
        )
    );
    assert_eq!(calls(dir.path()), ["export ses_1"]);
}

#[test]
fn hermes_says_what_a_person_said_about_a_folder() {
    let dir = tempfile::tempdir().expect("tempdir");
    let only = |rows: Value| json!({"messages": rows});
    let mut text = lines(&[
        hermes("20260101_a", &json!({})),
        hermes("known", &json!({})),
        // Its own helpers and schedules, a messenger's chat, and what the person hid.
        hermes("helper", &json!({"source": "subagent"})),
        hermes("schedule", &json!({"source": "cron"})),
        hermes(
            "messenger",
            &json!({"source": "telegram", "chat_id": "123"}),
        ),
        hermes("hidden", &json!({"hidden": 1})),
        // No folder, and nothing a person said.
        hermes("nowhere", &json!({"cwd": null})),
        hermes("empty", &only(json!([]))),
        hermes(
            "to itself",
            &only(json!([
                {"role": "user", "content": "A process ended.", "display_kind": "process_complete", "timestamp": 1},
                {"role": "user", "content": "Taken back", "active": 0, "compacted": 0, "timestamp": 2},
                {"role": "user", "content": "A summary", "_compressed_summary": true, "timestamp": 3},
                {"role": "assistant", "content": "Hello", "timestamp": 4},
            ])),
        ),
        hermes(
            "20260102_b",
            &json!({"title": null, "last_activity_at": null}),
        ),
    ]);
    text.push_str("{\"id\": \"broken off");
    let program = answering(dir.path(), &[("sessions", &text)]);
    let listed = listed(&tool(Vendor::Hermes, program), &[]);
    let told: Vec<_> = listed
        .found
        .iter()
        .map(|one| {
            (
                one.session.as_str(),
                one.title.as_deref(),
                one.first.as_str(),
                one.first_at,
                one.last_at,
            )
        })
        .collect();
    let first = "why does an empty line fail";
    assert_eq!(
        told,
        [
            (
                "20260101_a",
                Some("Mend the parser"),
                first,
                1_766_000_000_250,
                1_766_000_009_500
            ),
            (
                "20260102_b",
                None,
                first,
                1_766_000_000_250,
                1_766_000_004_000
            ),
        ]
    );
    assert_eq!((listed.known, listed.unreadable), (1, 1));
}

#[test]
fn hermes_is_asked_once_for_all_that_was_chosen() {
    let dir = tempfile::tempdir().expect("tempdir");
    let text = lines(&[
        hermes("a", &json!({})),
        hermes("b", &json!({"messages": []})),
        hermes("c", &json!({})),
    ]);
    let program = answering(dir.path(), &[("sessions", &text)]);
    let chosen: HashSet<String> = ["a", "b", "gone"].map(str::to_owned).into();
    let mut told = Vec::new();
    tool(Vendor::Hermes, program).read(&chosen, &|| false, &mut |id, whole| {
        told.push((id.to_owned(), whole.map(|read| read.turns.len())));
        true
    });
    assert_eq!(
        told,
        [
            ("a".to_owned(), Ok(1)),
            ("b".to_owned(), Err(ChatImportReason::Empty)),
            ("gone".to_owned(), Err(ChatImportReason::Gone)),
        ]
    );
    assert_eq!(calls(dir.path()), ["sessions export"]);
}

/// A command that never ends is ended: when it says nothing for too long, and when the person stops.
#[test]
fn a_silent_command_is_ended() {
    let dir = tempfile::tempdir().expect("tempdir");
    // Without a program of its own that waits: it would go on alone.
    let program = script(
        dir.path(),
        "@echo off\r\necho one\r\n:again\r\ngoto again\r\n",
        "#!/bin/sh\necho one\nwhile :; do :; done\n",
    );
    let cli = tool(Vendor::Hermes, program).cli;
    let folder = dir.path();
    let (short, long) = (Duration::from_millis(1500), Duration::from_secs(120));
    let started = Instant::now();
    assert!(!cli.lines(folder, &[], short, &|| false, &mut |_| true));
    assert!(started.elapsed() > short);
    // The person stops it.
    let asked = Instant::now();
    let stop = || asked.elapsed() > Duration::from_millis(200);
    assert!(!cli.lines(folder, &[], long, &stop, &mut |_| true));
    // Whoever reads has enough.
    let mut said = None;
    assert!(cli.lines(folder, &[], long, &|| false, &mut |line| {
        said = line.map(str::to_owned);
        false
    }));
    assert_eq!(said.as_deref(), Some("one"));
    assert!(started.elapsed() < long);
}
