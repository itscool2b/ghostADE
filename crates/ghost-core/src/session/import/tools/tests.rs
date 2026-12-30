//! What OpenCode 1.19.4 and Hermes 0.22 print, from sessions made by hand, and commands that
//! misbehave.
use std::time::Instant;

use serde_json::json;

use super::*;

/// A command that answers by its first word: with the text of `<word>.txt` beside it, and fails
/// when there is none. Each call is written down.
pub(in crate::session) fn answering(dir: &Path, answers: &[(&str, &str)]) -> PathBuf {
    for (word, text) in answers {
        std::fs::write(dir.join(format!("{word}.txt")), text).expect("answer");
    }
    script(
        dir,
        "@echo off\r\necho %~1 %~2>>\"%~dp0calls\"\r\nif not exist \"%~dp0%~1.txt\" exit /b 1\r\ntype \"%~dp0%~1.txt\"\r\n",
        "#!/bin/sh\nhere=$(dirname \"$0\")\necho \"$1 $2\" >> \"$here/calls\"\ncat \"$here/$1.txt\"\n",
    )
}

pub(in crate::session) fn script(dir: &Path, windows: &str, unix: &str) -> PathBuf {
    let program = dir.join(if cfg!(windows) { "agent.cmd" } else { "agent" });
    std::fs::write(&program, if cfg!(windows) { windows } else { unix }).expect("script");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).expect("mode");
    }
    program
}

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
            env: ghost_process::process_env()
                .into_iter()
                .map(|(key, value)| (key.as_os_str().to_owned(), value))
                .collect(),
        },
    }
}

fn calls(dir: &Path) -> Vec<String> {
    std::fs::read_to_string(dir.join("calls"))
        .unwrap_or_default()
        .lines()
        .map(|line| line.trim().to_owned())
        .collect()
}

fn listed(tool: &Tool, folders: &[PathBuf]) -> Listed {
    tool.list(folders, &|_, id| id == "known", &mut |_, _| true)
        .expect("not stopped")
        .expect("an answer")
}

/// What `opencode export` printed for a session of two messages.
const EXPORT: &str = r#"{
  "info": {
    "id": "ses_4b1c00001ffeAbCdEfGhIjKlMn",
    "slug": "quiet-harbor",
    "projectID": "global",
    "directory": "/work/app",
    "path": "work/app",
    "title": "Mend the parser",
    "version": "1.19.4",
    "time": { "created": 1766000000000, "updated": 1766000005000 }
  },
  "messages": [
    {
      "info": {
        "role": "user",
        "time": { "created": 1766000000000 },
        "agent": "build",
        "model": { "providerID": "none", "modelID": "none" },
        "id": "msg_b4e300001001AbCdEfGhIjKlMn",
        "sessionID": "ses_4b1c00001ffeAbCdEfGhIjKlMn"
      },
      "parts": [
        { "type": "text", "text": "why does an empty line fail", "id": "prt_1", "messageID": "msg_b4e300001001AbCdEfGhIjKlMn" }
      ]
    },
    {
      "info": {
        "role": "assistant",
        "time": { "created": 1766000001000, "completed": 1766000004000 },
        "parentID": "msg_b4e300001001AbCdEfGhIjKlMn",
        "modelID": "none",
        "providerID": "none",
        "finish": "stop",
        "id": "msg_b4e300001002AbCdEfGhIjKlMn"
      },
      "parts": [
        { "type": "text", "text": "Because the loop stops at it.", "id": "prt_2", "messageID": "msg_b4e300001002AbCdEfGhIjKlMn" }
      ]
    }
  ]
}
"#;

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
            let answer = tool.list(&folders, &|_, _| false, &mut |_, _| true);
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

fn hermes(id: &str, change: &Value) -> Value {
    let mut session = json!({
        "id": id, "source": "cli", "title": "Mend the parser", "cwd": "/work/app", "chat_id": null,
        "hidden": 0, "started_at": 1_766_000_000.25, "last_activity_at": 1_766_000_009.5,
        "messages": [
            {"role": "user", "content": "why does an empty line fail", "timestamp": 1_766_000_000.5, "active": 1, "compacted": 0},
            {"role": "assistant", "content": "The loop stops at it.", "timestamp": 1_766_000_004.0, "active": 1, "compacted": 0},
        ],
    });
    for (key, value) in change.as_object().into_iter().flatten() {
        session[key] = value.clone();
    }
    session
}

fn printed(sessions: &[Value]) -> String {
    sessions
        .iter()
        .map(|session| format!("{session}\n"))
        .collect()
}

#[test]
fn hermes_says_what_a_person_said_about_a_folder() {
    let dir = tempfile::tempdir().expect("tempdir");
    let only = |rows: Value| json!({"messages": rows});
    let mut text = printed(&[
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
    let text = printed(&[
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
    let long = Duration::from_secs(60);
    let mut lines = Vec::new();
    let started = Instant::now();
    let ended = cli.lines(
        folder,
        &[],
        Duration::from_millis(1500),
        &|| false,
        &mut |line| {
            lines.push(line.map(str::to_owned));
            true
        },
    );
    assert!(!ended);
    assert_eq!(lines, [Some("one".to_owned())]);
    // The person stops it.
    assert!(!cli.lines(
        folder,
        &[],
        long,
        &|| started.elapsed() > Duration::from_secs(2),
        &mut |_| true
    ));
    // Whoever reads has enough.
    assert!(cli.lines(folder, &[], long, &|| false, &mut |_| false));
    assert!(started.elapsed() < long);
}
