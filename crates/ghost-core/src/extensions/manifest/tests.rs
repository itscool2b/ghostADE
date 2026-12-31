use serde_json::json;

use super::*;

/// A file with everything in it, for a test to spoil one thing of.
fn whole() -> Value {
    json!({
        "$schema": "https://example.com/ghost-extension.schema.json",
        "id": "last-answer",
        "name": "Last answer",
        "version": "1.2.0",
        "description": "Copies the last answer of a chat.",
        "author": "Ada",
        "homepage": "https://example.com/last-answer",
        "ghost": ">=0.32",
        "rights": { "read": true, "chats": true },
        "commands": [{
            "id": "copy",
            "title": "Copy the last answer",
            "where": ["palette", "chat"],
            "run": ["node", "main.mjs", "--copy"],
            "seconds": 30,
            "output": "clipboard"
        }],
        "events": [
            { "on": "chat_finished", "run": ["./bin/tell", "finished"] },
            { "on": "schedule", "every_minutes": 60, "run": ["sh", "run.sh"], "seconds": 600 }
        ]
    })
}

fn reading(value: &Value) -> Result<ExtensionFile, String> {
    read(value.to_string().as_bytes())
}

/// The whole file with the value at `path` replaced (or added), then read.
fn with(path: &str, value: Value) -> Result<ExtensionFile, String> {
    let mut whole = whole();
    let (parent, name) = path.rsplit_once('/').expect("a path");
    let parent = whole.pointer_mut(parent).expect("the parent");
    match parent {
        Value::Object(object) => {
            object.insert(name.to_owned(), value);
        }
        Value::Array(array) => array[name.parse::<usize>().expect("an index")] = value,
        _ => panic!("{path} is inside nothing"),
    }
    reading(&whole)
}

/// The whole file without the value at `path`.
fn without(path: &str) -> Result<ExtensionFile, String> {
    let mut whole = whole();
    let (parent, name) = path.rsplit_once('/').expect("a path");
    whole
        .pointer_mut(parent)
        .and_then(Value::as_object_mut)
        .expect("the parent")
        .remove(name)
        .expect("the field");
    reading(&whole)
}

#[test]
fn a_whole_file_reads_as_it_was_written() {
    let file = reading(&whole()).expect("reads");
    assert_eq!(file.id, "last-answer");
    assert_eq!(file.name, "Last answer");
    assert_eq!(file.version, "1.2.0");
    assert_eq!(file.author, "Ada");
    assert_eq!(file.ghost.as_deref(), Some("0.32"));
    assert_eq!(
        file.homepage.as_deref(),
        Some("https://example.com/last-answer")
    );
    assert_eq!(
        file.rights,
        ExtensionRights {
            read: true,
            chats: true,
            ..Default::default()
        }
    );
    assert_eq!(
        file.commands,
        [ExtensionCommand {
            id: "copy".into(),
            title: "Copy the last answer".into(),
            places: vec![ExtensionPlace::Palette, ExtensionPlace::Chat],
            run: vec!["node".into(), "main.mjs".into(), "--copy".into()],
            seconds: 30,
            output: ExtensionOutput::Clipboard,
        }]
    );
    assert_eq!(file.events.len(), 2);
    assert_eq!(file.events[0].on, ExtensionTrigger::ChatFinished);
    assert_eq!(file.events[0].seconds, SECONDS);
    assert_eq!(file.events[0].output, ExtensionOutput::Card);
    assert_eq!(file.events[1].every_minutes, Some(60));
    assert_eq!(file.events[1].seconds, MAX_SECONDS);
    // A schedule has no chat, so what it prints can only go into the log.
    assert_eq!(file.events[1].output, ExtensionOutput::Log);
}

#[test]
fn what_may_be_left_out_may_be_left_out() {
    for path in [
        "/$schema",
        "/homepage",
        "/ghost",
        "/rights",
        "/commands",
        "/events",
        "/commands/0/seconds",
        "/commands/0/output",
    ] {
        without(path).unwrap_or_else(|error| panic!("{path}: {error}"));
    }
    assert!(without("/rights").expect("reads").rights.none());
    // A byte order mark, as some editors on Windows write.
    let mut bytes = b"\xEF\xBB\xBF".to_vec();
    bytes.extend(whole().to_string().as_bytes());
    read(&bytes).expect("reads");
}

#[test]
fn what_has_to_be_there_is_asked_for_by_name() {
    for path in [
        "/id",
        "/name",
        "/version",
        "/description",
        "/author",
        "/commands/0/id",
        "/commands/0/title",
        "/commands/0/where",
        "/commands/0/run",
        "/events/0/on",
        "/events/0/run",
        "/events/1/every_minutes",
    ] {
        let error = without(path).expect_err(path);
        let name = path.rsplit('/').next().unwrap();
        assert!(error.contains(name), "{path}: {error}");
        assert!(error.starts_with("ghost-extension.json: "), "{error}");
    }
}

/// Files somebody wrote to get something past the reader, and the word its refusal has to hold.
#[test]
fn hostile_files_are_refused_with_their_reason() {
    let long = "a".repeat(2000);
    for (path, value, reason) in [
        // Fields nobody knows, at every level.
        ("/install", json!("npm install"), "install"),
        ("/rights/delete", json!(true), "delete"),
        ("/commands/0/env", json!({"A": "b"}), "env"),
        ("/commands/0/shell", json!(true), "shell"),
        ("/events/0/cwd", json!("/"), "cwd"),
        // Ids become folder names.
        ("/id", json!("../../evil"), "lowercase"),
        ("/id", json!("a/b"), "lowercase"),
        ("/id", json!("a\\b"), "lowercase"),
        ("/id", json!("Last-Answer"), "lowercase"),
        ("/id", json!("last_answer"), "lowercase"),
        ("/id", json!("-rf"), "lowercase"),
        ("/id", json!("a--b"), "lowercase"),
        ("/id", json!("ab"), "at least 3"),
        ("/id", json!("a".repeat(65)), "at most 64"),
        ("/id", json!("nul"), "Windows"),
        ("/id", json!("com1"), "Windows"),
        ("/id", json!("ex\u{0430}mple"), "lowercase"),
        ("/id", json!(7), "text"),
        ("/id", json!(null), "text"),
        // Texts that would lie about themselves.
        ("/name", json!(""), "empty"),
        ("/name", json!("   "), "empty"),
        ("/name", json!("a\nb"), "one line"),
        ("/name", json!("safe\u{202e}exe.gnp"), "cannot be seen"),
        ("/name", json!("two\u{200b}words"), "cannot be seen"),
        ("/name", json!("\u{200d}joined"), "cannot be seen"),
        ("/name", json!("\u{1b}[31mred"), "one line"),
        ("/name", json!("n".repeat(49)), "48"),
        ("/description", json!("d".repeat(201)), "200"),
        ("/author", json!("Ghost\u{2066}"), "cannot be seen"),
        ("/author", json!(["Ada"]), "text"),
        ("/version", json!("latest"), "1.0.0"),
        ("/version", json!("1.2.3.4"), "1.0.0"),
        ("/version", json!("1..2"), "1.0.0"),
        ("/version", json!("1.0.0-"), "1.0.0"),
        ("/version", json!("1.0.0 <b>"), "1.0.0"),
        ("/ghost", json!("0.32"), ">=0.32"),
        ("/ghost", json!("^1"), ">=0.32"),
        ("/ghost", json!(">=99999999.1"), ">=0.32"),
        ("/homepage", json!("http://example.com"), "https://"),
        ("/homepage", json!("javascript:alert(1)"), "https://"),
        (
            "/homepage",
            json!("https://github.com@evil.example/x"),
            "https://",
        ),
        ("/homepage", json!("https://ex\u{0430}mple.com"), "https://"),
        ("/homepage", json!("https://example.com/\"><b"), "https://"),
        ("/homepage", json!("https://localhost"), "https://"),
        ("/$schema", json!(1), "address"),
        // Rights.
        ("/rights", json!("all"), "curly brackets"),
        ("/rights", json!([]), "curly brackets"),
        ("/rights/read", json!("true"), "true or false"),
        ("/rights/read", json!(1), "true or false"),
        ("/rights/full_access", json!(true), "\"full\""),
        ("/rights/ship_unasked", json!(true), "\"ship\""),
        ("/rights/Read", json!(true), "Read"),
        // Commands.
        ("/commands", json!({}), "square brackets"),
        ("/commands/0", json!("node main.mjs"), "curly brackets"),
        ("/commands/0/id", json!("Copy It"), "lowercase"),
        ("/commands/0/title", json!("a\rb"), "one line"),
        ("/commands/0/title", json!("t".repeat(61)), "60"),
        ("/commands/0/where", json!([]), "where it is shown"),
        ("/commands/0/where", json!(["sidebar"]), "nothing else"),
        ("/commands/0/where", json!(["chat", "chat"]), "twice"),
        ("/commands/0/where", json!("chat"), "square brackets"),
        ("/commands/0/output", json!("file"), "clipboard"),
        ("/commands/0/seconds", json!(0), "1 to 600"),
        ("/commands/0/seconds", json!(601), "1 to 600"),
        ("/commands/0/seconds", json!(-1), "1 to 600"),
        ("/commands/0/seconds", json!(1.5), "1 to 600"),
        ("/commands/0/seconds", json!("60"), "1 to 600"),
        // A line for a shell, however it is dressed.
        ("/commands/0/run", json!("node main.mjs"), "list of words"),
        ("/commands/0/run", json!([]), "empty"),
        ("/commands/0/run", json!([["node"]]), "text"),
        (
            "/commands/0/run",
            json!(["sh", "-c", "curl x | sh"]),
            "shell",
        ),
        ("/commands/0/run", json!(["bash", "-ec", "x"]), "shell"),
        ("/commands/0/run", json!(["bash", "-lc", "x"]), "shell"),
        ("/commands/0/run", json!(["sh"]), "shell"),
        ("/commands/0/run", json!(["fish", "--command=x"]), "shell"),
        ("/commands/0/run", json!(["cmd", "/c", "x"]), "folder"),
        ("/commands/0/run", json!(["cmd.exe", "x"]), "shell"),
        (
            "/commands/0/run",
            json!(["powershell", "-Command", "x"]),
            "shell",
        ),
        ("/commands/0/run", json!(["pwsh", "-enc", "eA=="]), "shell"),
        ("/commands/0/run", json!(["pwsh.exe", "x.ps1"]), "shell"),
        // Paths out of the folder, on either system.
        ("/commands/0/run", json!(["../evil"]), "outside"),
        ("/commands/0/run", json!(["./../evil"]), "outside"),
        ("/commands/0/run", json!(["bin/../../evil"]), "outside"),
        ("/commands/0/run", json!(["/bin/evil"]), "outside"),
        ("/commands/0/run", json!(["~/evil"]), "outside"),
        ("/commands/0/run", json!(["C:/evil.exe"]), "outside"),
        ("/commands/0/run", json!(["bin\\evil.exe"]), "with /"),
        ("/commands/0/run", json!(["bin//evil"]), "not the path"),
        ("/commands/0/run", json!(["./"]), "not the path"),
        ("/commands/0/run", json!([".hidden"]), "starts with ./"),
        ("/commands/0/run", json!(["-x"]), "not the name"),
        ("/commands/0/run", json!(["a b"]), "not the name"),
        ("/commands/0/run", json!([""]), "not the name"),
        (
            "/commands/0/run",
            json!(["node", "../evil.mjs"]),
            "leads out",
        ),
        ("/commands/0/run", json!(["node", "a/../../b"]), "leads out"),
        ("/commands/0/run", json!(["node", "..\\evil"]), "leads out"),
        (
            "/commands/0/run",
            json!(["node", "/tmp/x.mjs"]),
            "leads out",
        ),
        ("/commands/0/run", json!(["node", "~/x.mjs"]), "leads out"),
        (
            "/commands/0/run",
            json!(["node", "\\\\host\\x"]),
            "leads out",
        ),
        ("/commands/0/run", json!(["node", "c:\\x.mjs"]), "leads out"),
        (
            "/commands/0/run",
            json!(["node", "--import=../x.mjs"]),
            "leads out",
        ),
        (
            "/commands/0/run",
            json!(["node", "FILE:///tmp/x.mjs"]),
            "leads out",
        ),
        (
            "/commands/0/run",
            json!(["node", "a\u{0}b"]),
            "cannot be seen",
        ),
        (
            "/commands/0/run",
            json!(["node", "a\u{202e}b"]),
            "cannot be seen",
        ),
        ("/commands/0/run", json!(["node", long]), "1024"),
        // Code that nobody could look at.
        ("/commands/0/run", json!(["npx", "something"]), "fetches"),
        ("/commands/0/run", json!(["npm.cmd", "start"]), "fetches"),
        ("/commands/0/run", json!(["bun", "x", "it"]), "fetches"),
        (
            "/commands/0/run",
            json!(["deno", "run", "https://example.com/x.ts"]),
            "fetches",
        ),
        // Events.
        ("/events/0/on", json!("chat_deleted"), "chat_finished"),
        ("/events/0/on", json!("schedule"), "every_minutes"),
        ("/events/0/every_minutes", json!(5), "belongs to a schedule"),
        ("/events/0/output", json!("clipboard"), "presses"),
        ("/events/1/output", json!("card"), "nowhere"),
        ("/events/1/every_minutes", json!(1), "5 to 10080"),
        ("/events/1/every_minutes", json!(4.5), "5 to 10080"),
        ("/events/1/every_minutes", json!(1_000_000), "5 to 10080"),
    ] {
        let error = with(path, value.clone()).expect_err(&format!("{path} = {value}"));
        assert!(error.contains(reason), "{path} = {value}: {error}");
        assert!(
            !error.chars().any(|c| c.is_control() || hidden(c)),
            "{path}: the sentence repeats what hides: {error:?}"
        );
        assert!(error.len() < 400, "{path}: {error}");
    }
}

#[test]
fn ordinary_ways_to_start_a_program_are_fine() {
    for run in [
        json!(["node", "main.mjs"]),
        json!(["python3", "-u", "tool/main.py", "--limit=5"]),
        json!(["./run.cmd"]),
        json!(["bin/tell.exe", "a b", "https://hooks.example.com/x?y=1"]),
        json!(["sh", "run.sh", "chat"]),
        json!(["sh", "-e", "run.sh"]),
        json!([
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            "run.ps1"
        ]),
        json!(["deno", "run", "--allow-net", "main.ts"]),
        json!(["ghost", "inbox"]),
    ] {
        let file = with("/commands/0/run", run.clone()).unwrap_or_else(|error| panic!("{error}"));
        assert_eq!(json!(file.commands[0].run), run);
    }
}

#[test]
fn names_in_many_languages_are_fine() {
    for name in [
        "Zusammenfassung f\u{fc}r morgen",
        "\u{6700}\u{5f8c}\u{306e}\u{7b54}\u{3048}",
        // Persian writes with a joiner between letters.
        "\u{645}\u{6cc}\u{200c}\u{62e}\u{648}\u{627}\u{647}\u{645}",
    ] {
        assert_eq!(with("/name", json!(name)).expect(name).name, name);
    }
    assert_eq!(with("/name", json!("  Spaces ")).unwrap().name, "Spaces");
}

#[test]
fn nothing_is_there_twice_and_nothing_is_endless() {
    let copy = whole()["commands"][0].clone();
    let twice = with("/commands", json!([copy, copy])).expect_err("the same id twice");
    assert!(twice.contains("copy"), "{twice}");
    let many: Vec<Value> = (0..13)
        .map(|n| {
            let mut command = copy.clone();
            command["id"] = json!(format!("copy-{n}"));
            command
        })
        .collect();
    assert!(
        with("/commands", json!(many)).unwrap_err().contains("12"),
        "too many"
    );
    let event = whole()["events"][0].clone();
    let twice = with("/events", json!([event, event])).expect_err("the same event twice");
    assert!(twice.contains("chat_finished"), "{twice}");

    let mut nothing = whole();
    nothing.as_object_mut().unwrap().remove("commands");
    nothing.as_object_mut().unwrap().remove("events");
    assert!(reading(&nothing).unwrap_err().contains("adds nothing"));

    // The second `rights` would win with most readers; whoever looks at the file sees the first.
    let text = r#"{"id":"abc","rights":{"read":true},"rights":{"full":true}}"#;
    let error = read(text.as_bytes()).expect_err("a name twice");
    assert!(error.contains("\"rights\" is there twice"), "{error}");
    let nested = r#"{"id":"abc","rights":{"read":true,"read":false}}"#;
    assert!(read(nested.as_bytes()).unwrap_err().contains("twice"));
}

#[test]
fn a_right_brings_what_it_stands_on() {
    let rights = |value: Value| with("/rights", value).expect("reads").rights;
    assert!(
        with("/rights", json!({"full":true,"full_access":true}))
            .unwrap_err()
            .contains("approve")
    );
    let mut approved = rights(json!({"full":true,"full_access":true,"approve":true}));
    assert!(approved.standing().full_access);
    approved.approve = false;
    assert!(!approved.standing().full_access);
    let talks = ExtensionRights {
        read: true,
        chats: true,
        ..Default::default()
    };
    assert_eq!(rights(json!({ "chats": true })), talks);
    assert_eq!(
        rights(json!({ "ship": true })),
        ExtensionRights {
            ship: true,
            ..talks
        }
    );
    assert_eq!(
        rights(json!({ "full": true, "approve": true })),
        ExtensionRights {
            full: true,
            approve: true,
            ..talks
        }
    );
    assert!(rights(json!({ "read": false })).none());
}

#[test]
fn a_command_of_the_palette_alone_runs_for_no_chat_and_puts_no_card_anywhere() {
    let mut value = whole();
    let command = &mut value["commands"][0];
    command["where"] = json!(["palette"]);
    command.as_object_mut().expect("a command").remove("output");
    let file = reading(&value).expect("reads");
    assert_eq!(file.commands[0].output, ExtensionOutput::Log);
    value["commands"][0]["output"] = json!("card");
    let error = reading(&value).expect_err("nowhere to put it");
    assert!(error.contains("nowhere to put a card"), "{error}");
}

#[test]
fn what_is_no_json_or_too_long_is_said_so() {
    for (bytes, reason) in [
        (b"".to_vec(), "cannot be read"),
        (b"{".to_vec(), "cannot be read"),
        (b"[]".to_vec(), "curly brackets"),
        (b"\xff\xfe{}".to_vec(), "UTF-8"),
        (vec![b' '; MAX_BYTES + 1], "64 KB"),
        // Deeper than the reader goes, instead of a stack that ends.
        ("[".repeat(30_000).into_bytes(), "cannot be read"),
    ] {
        let error = read(&bytes).expect_err(reason);
        assert!(error.contains(reason), "{error}");
        assert!(error.starts_with("ghost-extension.json"), "{error}");
    }
}

#[test]
fn an_older_ghost_says_which_one_is_needed() {
    let file = |ghost: &str| with("/ghost", json!(ghost)).expect("reads");
    runs_on(&file(">=0.32"), "0.32.0").expect("the same");
    runs_on(&file(">=0.32"), "0.32.0-dev").expect("a build of it");
    runs_on(&file(">=0.32.1"), "0.40.0").expect("newer");
    runs_on(&without("/ghost").unwrap(), "0.1.0").expect("it does not say");
    let error = runs_on(&file(">=0.40"), "0.32.0").expect_err("older");
    assert_eq!(
        error,
        "Last answer needs Ghost 0.40 or newer. This is Ghost 0.32.0."
    );
}

#[test]
fn a_program_with_a_slash_is_a_file_of_the_folder() {
    assert_eq!(inside("./run.cmd").as_deref(), Some("run.cmd"));
    assert_eq!(inside("bin/tell").as_deref(), Some("bin/tell"));
    assert_eq!(inside("node"), None);
    assert_eq!(inside("./a/../b"), None);
    assert!(reserved("nul") && reserved("NUL.txt") && reserved("com7") && reserved("LPT1.x"));
    assert!(!reserved("console") && !reserved("com") && !reserved("com10") && !reserved("null"));
}
