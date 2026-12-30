//! What a look finds, in a home made by hand.
use std::io::Write;

use serde_json::json;

use super::super::homes;
use super::super::made_up::{DAY, Home as Person, MINUTE, MORNING, Talk, lines, pack};
use super::*;

const CLAUDE: &str = "0b7f3a52-1c1d-4e0a-9f61-5a4d2b8c7e10";
const CODEX: &str = "019f2f0e-3f4b-7a60-8d0e-2b7f9a51c3d4";
const SAID: &[&str] = &[
    "why does an empty line fail\nand only the first",
    "The loop stops at it.",
    "mend it",
    "Mended.",
];

fn talk<'a>(id: &'a str, cwd: &'a Path) -> Talk<'a> {
    Talk {
        id,
        cwd,
        at: MORNING,
        said: SAID,
    }
}

fn look(person: &Person) -> Listed {
    look_knowing(person, &[])
}

fn look_knowing(person: &Person, known: &[&str]) -> Listed {
    list(
        &homes::own(&person.env()),
        &|_, id| known.contains(&id),
        &|| false,
        &mut |_, _| {},
    )
    .expect("not stopped")
}

/// One of each agent's sessions, in `folder`.
fn everybodys(person: &Person, folder: &Path) {
    person.claude(&talk(CLAUDE, folder));
    person.codex(&talk(CODEX, folder));
    person.codex_name(CODEX, "an earlier name");
    person.codex_name(CODEX, "Mend the parser");
    person.grok(&talk("g-1", folder), "Mend the parser");
    person.pi(".pi", &talk("p-1", folder));
    person.pi(".omp", &talk("o-1", folder));
    person.cursor(&talk("c-1", folder), "Mend the parser");
}

#[test]
fn every_agents_sessions_are_found_with_what_they_say_of_themselves() {
    let person = Person::new();
    let folder = person.path().join("work").join("app");
    everybodys(&person, &folder);
    let mut heard = Vec::new();
    let listed = list(
        &homes::own(&person.env()),
        &|_, _| false,
        &|| false,
        &mut |files, chats| heard.push((files, chats)),
    )
    .expect("not stopped");
    assert_eq!(
        (listed.known, listed.unreadable, listed.more),
        (0, 0, false)
    );
    assert_eq!(heard.last(), Some(&(6, 6)));
    let mut agents: Vec<&str> = listed.found.iter().map(|one| one.agent).collect();
    agents.sort_unstable();
    assert_eq!(agents, ["claude", "codex", "cursor", "grok", "omp", "pi"]);
    for one in &listed.found {
        let who = one.agent;
        assert_eq!(one.cwd, folder.to_string_lossy(), "{who}");
        assert_eq!(one.first, "why does an empty line fail", "{who}");
        assert_eq!(one.first_at, MORNING, "{who}");
        assert_eq!(one.last_at, MORNING + 3 * MINUTE, "{who}");
        let named = matches!(who, "codex" | "grok" | "cursor");
        let title = named.then_some("Mend the parser");
        assert_eq!(one.title.as_deref(), title, "{who}");
    }
}

#[test]
fn claudes_names_and_moves_are_read_from_a_files_end() {
    let person = Person::new();
    let (old, new) = (person.path().join("old"), person.path().join("new"));
    let row = |cwd: &Path, who: &str, text: &str| {
        json!({"type": who, "cwd": cwd, "timestamp": "2026-05-07T08:00:00.000Z",
               "message": {"role": who, "content": [{"type": "text", "text": text}]}})
    };
    // A long middle, which is never read: only its start and its end are.
    let mut rows = vec![
        row(&old, "user", "move this"),
        row(&old, "assistant", "Moved."),
    ];
    rows.extend((0..200).map(|_| row(&old, "assistant", &"x".repeat(1000))));
    rows.extend([
        json!({"type": "relocated", "relocatedCwd": new}),
        json!({"type": "ai-title", "aiTitle": "A name the agent made"}),
        json!({"type": "custom-title", "customTitle": "A name the person gave"}),
        json!({"type": "ai-title", "aiTitle": "A later name the agent made"}),
        row(&new, "user", "is it there"),
    ]);
    // Its file lies under the folder it went to, and only from there is it found again.
    person.claude_rows(CLAUDE, &new, &rows);
    let listed = look(&person);
    let [one] = listed.found.as_slice() else {
        panic!("one chat: {}", listed.found.len());
    };
    assert_eq!(one.title.as_deref(), Some("A name the person gave"));
    assert_eq!(one.first, "move this");
    assert_eq!(one.cwd, new.to_string_lossy());
}

#[test]
fn what_nobody_said_anything_in_is_no_chat() {
    let person = Person::new();
    let folder = person.path().join("app");
    let user = |content: &str| {
        json!({"type": "user", "cwd": folder, "timestamp": "2026-05-07T08:00:00.000Z",
               "message": {"role": "user", "content": content}})
    };
    let answer = json!({"type": "assistant", "cwd": folder, "message": {"role": "assistant",
        "content": [{"type": "text", "text": "Ready."}]}});
    let id = |last: u8| format!("0b7f3a52-1c1d-4e0a-9f61-5a4d2b8c7e{last:02}");
    // The word Claude Code warms its cache with, a command for the program, a helper's session, and
    // one that was opened and closed.
    person.claude_rows(&id(1), &folder, &[user("Warmup"), answer.clone()]);
    person.claude_rows(
        &id(2),
        &folder,
        &[user(
            "<command-name>/clear</command-name><command-args></command-args>",
        )],
    );
    let mut side = user("look at the tests");
    side["isSidechain"] = true.into();
    person.claude_rows(&id(3), &folder, &[side, answer.clone()]);
    person.claude_rows(&id(4), &folder, &[json!({"type": "mode", "mode": "plan"})]);
    person.claude_rows(
        "agent-7f3a52",
        &folder,
        &[user("look at the tests"), answer],
    );
    // Threads Codex began for itself, by either way it writes that down.
    person.codex_rows(
        &talk(CODEX, &folder),
        &json!({"source": {"subagent": "review"}}),
    );
    person.codex_rows(
        &talk("019f2f0e-0000-7a60-8d0e-2b7f9a51c3d4", &folder),
        &json!({"thread_source": "subagent"}),
    );
    // One nobody wrote anything in.
    person.pi(
        ".pi",
        &Talk {
            said: &[],
            ..talk("p-1", &folder)
        },
    );
    let listed = look(&person);
    assert_eq!(listed.found, []);
    assert_eq!((listed.known, listed.unreadable), (0, 0));
}

#[test]
fn what_ghost_has_or_started_is_left_out() {
    let person = Person::new();
    let folder = person.path().join("app");
    // Ghost names Claude Code's sessions itself, by the time.
    person.claude(&talk("019f2f0e-3f4b-7a60-8d0e-2b7f9a51c3d5", &folder));
    // Codex writes down who began a thread, under every name Ghost has had.
    for (n, name) in GHOST.into_iter().enumerate() {
        person.codex_rows(
            &talk(&format!("019f2f0e-000{n}-7a60-8d0e-2b7f9a51c3d4"), &folder),
            &json!({"originator": name}),
        );
    }
    // And whatever is a chat of Ghost's already.
    person.pi(".pi", &talk("p-1", &folder));
    let listed = look_knowing(&person, &["p-1"]);
    assert_eq!(listed.found, []);
    assert_eq!(listed.known, 6);
}

#[test]
fn every_day_of_codex_counts_and_a_packed_thread_reads_like_any_other() {
    let person = Person::new();
    let folder = person.path().join("app");
    // More days than a new terminal's thread is looked for in.
    let ids: Vec<String> = (0..70)
        .map(|n| format!("019f2f0e-{n:04}-7a60-8d0e-2b7f9a51c3d4"))
        .collect();
    for (id, day) in ids.iter().zip(0..) {
        let path = person.codex(&Talk {
            at: MORNING - day * DAY,
            ..talk(id, &folder)
        });
        match day {
            // One stands there twice, packed and not: the plain one is the newer.
            0 => {
                let plain = std::fs::read(&path).expect("read");
                pack(&path);
                std::fs::write(&path, plain).expect("write");
            }
            day if day % 2 == 1 => drop(pack(&path)),
            _ => {}
        }
    }
    let listed = look(&person);
    assert_eq!(listed.found.len(), ids.len());
    for (id, day) in ids.iter().zip(0..) {
        let one = listed.found.iter().find(|one| one.session == *id);
        let one = one.expect("found");
        assert_eq!(one.first, "why does an empty line fail");
        assert_eq!(one.first_at, MORNING - day * DAY);
        let Source::File { path, .. } = &one.source else {
            panic!("a file");
        };
        assert_eq!(packed(path), day % 2 == 1);
        // A packed file says when it ended only by when it was written.
        assert!(one.last_at >= one.first_at);
    }
}

#[test]
fn damaged_files_cost_themselves_and_no_other() {
    let person = Person::new();
    let folder = person.path().join("app");
    let whole = person.claude(&talk(CLAUDE, &folder));
    let beside =
        |id: u8| whole.with_file_name(format!("0b7f3a52-1c1d-4e0a-9f61-5a4d2b8c7e{id:02}.jsonl"));
    // Nothing in it can be read.
    std::fs::write(beside(1), b"\xff\xfe\x00garbage\n{\"type\":\n").expect("write");
    // It is empty, or only empty lines.
    std::fs::write(beside(2), b"").expect("write");
    std::fs::write(beside(3), b"\n\n").expect("write");
    // Zeros where a crash cut it off, a line that breaks off, and half a letter.
    let mut bytes = std::fs::read(&whole).expect("read");
    bytes.extend_from_slice(&[0; 4096]);
    bytes.extend_from_slice(b"\n{\"type\":\"user\",\"message\":{\"content\":\"cut \xe2\x82");
    std::fs::write(beside(4), bytes).expect("write");
    // Packed, and its end is missing.
    let long = person.codex(&talk(CODEX, &folder));
    let mut file = std::fs::OpenOptions::new().append(true).open(&long);
    let file = file.as_mut().expect("open");
    for n in 0..20_000 {
        writeln!(
            file,
            "{}",
            json!({"type": "event_msg", "payload": {"n": n}})
        )
        .expect("write");
    }
    let packed = pack(&long);
    let bytes = std::fs::read(&packed).expect("read");
    std::fs::write(&packed, &bytes[..bytes.len() - 8]).expect("write");
    // Packed, they say, and it is not.
    let other = packed.with_file_name(
        "rollout-2026-05-07T08-00-01-019f2f0e-3f4b-7a60-8d0e-000000000000.jsonl.zst",
    );
    std::fs::write(other, "not packed").expect("write");

    let listed = look(&person);
    let mut found: Vec<&str> = listed
        .found
        .iter()
        .map(|one| one.session.as_str())
        .collect();
    found.sort_unstable();
    assert_eq!(
        found,
        [CODEX, CLAUDE, "0b7f3a52-1c1d-4e0a-9f61-5a4d2b8c7e04"]
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>()
    );
    assert_eq!(listed.unreadable, 2);
}

#[test]
fn the_first_words_are_found_behind_a_long_start_but_not_looked_for_forever() {
    let person = Person::new();
    let folder = person.path().join("app");
    let path = person.codex(&talk(CODEX, &folder));
    let text = std::fs::read_to_string(&path).expect("read");
    let (head, words) = text.split_once("</environment_context>").expect("both");
    let filled = |bytes: usize| format!("{head}{}</environment_context>{words}", "x".repeat(bytes));
    std::fs::write(&path, filled(2 << 20)).expect("write");
    assert_eq!(look(&person).found.len(), 1);
    std::fs::write(&path, filled(9 << 20)).expect("write");
    assert_eq!(look(&person).found.len(), 0);
}

#[test]
fn a_session_without_a_folder_is_left_out() {
    let person = Person::new();
    person.claude_rows(
        CLAUDE,
        Path::new("app"),
        &[json!({"type": "user", "message": {"role": "user", "content": "where am I"}})],
    );
    assert_eq!(look(&person).found, []);
}

#[test]
fn a_look_can_be_stopped() {
    let person = Person::new();
    let folder = person.path().join("app");
    for n in 0..40 {
        person.pi(".pi", &talk(&format!("p-{n}"), &folder));
    }
    let homes = homes::own(&person.env());
    // Before the first file, and in the middle.
    assert!(list(&homes, &|_, _| false, &|| true, &mut |_, _| {}).is_none());
    let seen = std::cell::Cell::new(0);
    let listed = list(
        &homes,
        &|_, _| false,
        &|| seen.get() >= 16,
        &mut |files, _| seen.set(files),
    );
    assert!(listed.is_none());
    assert_eq!(seen.get(), 16);
}

#[test]
fn names_are_one_line_and_short() {
    assert_eq!(first_words("\n  \n mend it \nplease"), "mend it");
    assert_eq!(first_words(&"a".repeat(500)).chars().count(), NAME_CHARS);
    assert_eq!(first_words(" \n "), "");
}

/// How long a look over thousands of sessions takes, and what it holds.
/// `cargo test -p ghost-core --lib session::import -- --ignored --nocapture thousands`
#[test]
#[ignore = "writes a gigabyte and measures"]
fn thousands_of_sessions_in_numbers() {
    let person = Person::new();
    let middle = json!({"type": "assistant", "message": {"role": "assistant", "content":
        [{"type": "tool_use", "name": "Read", "input": {"text": "x".repeat(4000)}}]}});
    let middle = lines(&vec![middle; 40]);
    for n in 0..6000 {
        let folder = person.path().join(format!("work/{}", n % 200));
        let at = MORNING - n * MINUTE;
        let id = format!("0b7f3a52-1c1d-4e0a-9f61-5a4d{n:08}");
        let path = match n % 3 {
            0 => person.pi(
                ".pi",
                &Talk {
                    at,
                    ..talk(&id, &folder)
                },
            ),
            1 => person.codex(&Talk {
                at,
                ..talk(&id, &folder)
            }),
            _ => person.claude(&Talk {
                at,
                ..talk(&id, &folder)
            }),
        };
        let mut file = std::fs::OpenOptions::new().append(true).open(path);
        let file = file.as_mut().expect("open");
        file.write_all(middle.as_bytes()).expect("write");
    }
    let before = held();
    let started = std::time::Instant::now();
    drop(look(&person));
    println!("the first look took {:?}", started.elapsed());
    let started = std::time::Instant::now();
    let listed = look(&person);
    let took = started.elapsed();
    println!(
        "{} chats of 6000 sessions with {} MiB in {took:?}; {} MiB held before, {} MiB with what was found",
        listed.found.len(),
        6000 * middle.len() / (1 << 20),
        before,
        held(),
    );
    assert_eq!(listed.found.len(), 6000);
}

/// Memory this process holds, in MiB.
fn held() -> u64 {
    if cfg!(windows) {
        let id = format!("PID eq {}", std::process::id());
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &id, "/FO", "CSV", "/NH"])
            .output()
            .expect("tasklist");
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let last = text.rsplit("\",\"").next().unwrap_or_default().to_owned();
        let digits: String = last.chars().filter(char::is_ascii_digit).collect();
        digits.parse::<u64>().unwrap_or(0) / 1024
    } else {
        let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        let line = status.lines().find_map(|line| line.strip_prefix("VmRSS:"));
        let kib = line.and_then(|line| line.trim().split(' ').next()?.parse::<u64>().ok());
        kib.unwrap_or(0) / 1024
    }
}
