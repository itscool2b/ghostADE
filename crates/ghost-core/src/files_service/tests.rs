use super::*;
use std::collections::BTreeMap;
use std::fs;

struct Project {
    _temp: tempfile::TempDir,
    root: PathBuf,
    beside: PathBuf,
    files: Files,
}

fn project() -> Project {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    let beside = temp.path().join("beside");
    for (path, text) in [
        (root.join("src/main.rs"), "fn main() {\n    run();\n}\n"),
        (
            root.join("src/deep/run.rs"),
            "pub fn run() {}\r\n// Run it\r\n",
        ),
        (root.join("web/app.tsx"), "export const run = 1;\n"),
        (root.join("empty.txt"), ""),
        (root.join("node_modules/pkg/index.js"), "run()\n"),
        (root.join(".env"), "NAME=run\n"),
        (beside.join("notes.md"), "run away\n"),
    ] {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    fs::write(root.join("data.bin"), b"run\0\x01\x02").unwrap();
    fs::write(root.join("shot.png"), b"\x89PNG run").unwrap();
    let files = Files::new(std::slice::from_ref(&root));
    Project {
        _temp: temp,
        root,
        beside,
        files,
    }
}

fn call(files: &Files, tool: &str, args: Value) -> (String, bool) {
    let line = json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":tool,"arguments":args}});
    let reply = files.answer(&line.to_string()).unwrap();
    assert_eq!(reply["id"], 7);
    let result = &reply["result"];
    let text = result["content"][0]["text"].as_str().unwrap_or_default();
    (text.to_owned(), result["isError"] == true)
}

fn said(files: &Files, tool: &str, args: Value) -> String {
    let (text, failed) = call(files, tool, args);
    assert!(!failed, "{text}");
    text
}

fn refused(files: &Files, tool: &str, args: Value) -> String {
    let (text, failed) = call(files, tool, args.clone());
    assert!(failed, "{args}: {text}");
    text
}

#[test]
fn it_has_three_tools_and_all_of_them_read() {
    assert_eq!(tool_names(), ["read_file", "search_files", "list_files"]);
    for tool in tools().as_array().unwrap() {
        assert_eq!(tool["annotations"]["readOnlyHint"], true);
        assert_eq!(tool["annotations"]["openWorldHint"], false);
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }
    let project = project();
    for tool in ["write_file", "apply_patch", "shell", ""] {
        refused(
            &project.files,
            tool,
            json!({"path":"src/main.rs","content":"x"}),
        );
    }
}

#[test]
fn an_agent_is_told_the_folders_and_only_answers_what_it_asked() {
    let project = project();
    let more = Files::new(&[project.root.clone(), project.beside.clone()]);
    let hello = more
        .answer(r#"{"jsonrpc":"2.0","id":"a","method":"initialize","params":{}}"#)
        .unwrap();
    assert_eq!(hello["id"], "a");
    let told = hello["result"]["instructions"].as_str().unwrap();
    assert!(told.contains("changes nothing"));
    assert!(
        told.contains("project") && told.contains("beside"),
        "{told}"
    );
    assert_eq!(
        more.answer(r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#)
            .unwrap()["result"],
        json!({})
    );
    assert_eq!(
        more.answer(r#"{"jsonrpc":"2.0","id":3,"method":"resources/list"}"#)
            .unwrap()["error"]["code"],
        -32601
    );
    for quiet in [
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        "not json",
        "",
    ] {
        assert!(more.answer(quiet).is_none(), "{quiet}");
    }
    let gone = Files::new(&[project.root.join("gone")]);
    assert_eq!(refused(&gone, "list_files", json!({})), GONE);
    refused(&gone, "read_file", json!({"path":"src/main.rs"}));
}

#[test]
fn a_file_is_read_with_its_line_numbers_and_in_parts() {
    let project = project();
    let whole = "     1\tfn main() {\n     2\t    run();\n     3\t}\n";
    let full = project.root.join("src/main.rs");
    for path in [
        "src/main.rs",
        "./src/main.rs",
        "main.rs",
        full.to_str().unwrap(),
    ] {
        assert_eq!(
            said(&project.files, "read_file", json!({"path":path})),
            whole,
            "{path}"
        );
    }
    let part = said(
        &project.files,
        "read_file",
        json!({"path":"src/main.rs","offset":2,"limit":1}),
    );
    assert_eq!(
        part,
        "     2\t    run();\n\n(Lines 2 to 2 are here, and the file goes on. Read on with offset 3.)"
    );
    // Windows' line ends are not part of a line.
    assert!(!said(&project.files, "read_file", json!({"path":"run.rs"})).contains('\r'));
    for (path, offset, wanted) in [
        ("empty.txt", 1, "empty.txt is empty."),
        ("src/main.rs", 40, "src/main.rs has 3 lines."),
        ("data.bin", 1, "data.bin is not text (6 bytes)."),
    ] {
        assert_eq!(
            said(
                &project.files,
                "read_file",
                json!({"path":path,"offset":offset})
            ),
            wanted
        );
    }
    assert!(refused(&project.files, "read_file", json!({"path":"src"})).contains("list_files"));
    refused(&project.files, "read_file", json!({}));
}

/// An answer often names a file by the end of its path. That counts when only one file has it.
#[test]
fn a_file_is_found_by_the_end_of_its_path() {
    let project = project();
    let first = |path: &str| {
        let text = said(&project.files, "read_file", json!({"path":path}));
        text.lines().next().unwrap_or_default().to_owned()
    };
    for path in ["run.rs", "deep/run.rs", "src/deep/run.rs"] {
        assert_eq!(first(path), "     1\tpub fn run() {}", "{path}");
    }
    // It names another place, or no file at all.
    for path in ["./run.rs", "/run.rs", "src/run.rs", "n.rs", "deep"] {
        refused(&project.files, "read_file", json!({"path":path}));
    }
    // Two have it now.
    fs::write(project.root.join("web/run.rs"), "other").unwrap();
    refused(&project.files, "read_file", json!({"path":"run.rs"}));
    assert_eq!(first("web/run.rs"), "     1\tother");
    // What tools put there is not looked through.
    refused(&project.files, "read_file", json!({"path":"index.js"}));
}

#[test]
fn a_long_file_ends_an_answer_and_says_where_to_read_on() {
    let project = project();
    let line = "x".repeat(100);
    fs::write(
        project.root.join("long.txt"),
        format!("{line}\n").repeat(5_000),
    )
    .unwrap();
    fs::write(project.root.join("wide.txt"), "é".repeat(3_000_000)).unwrap();
    let text = said(&project.files, "read_file", json!({"path":"long.txt"}));
    assert!(text.len() < ANSWER_BYTES + 512, "{}", text.len());
    let next: u64 = text
        .rsplit_once("offset ")
        .and_then(|(_, rest)| rest.trim_end_matches(".)").parse().ok())
        .unwrap();
    let rest = said(
        &project.files,
        "read_file",
        json!({"path":"long.txt","offset":next}),
    );
    assert!(rest.trim_start().starts_with(&format!("{next}\t{line}")));
    let wide = said(&project.files, "read_file", json!({"path":"wide.txt"}));
    assert!(wide.contains("[cut]") && wide.len() < 8 * 1024);
}

#[test]
fn a_picture_is_shown_as_it_looks() {
    let project = project();
    let line = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_file","arguments":{"path":"shot.png"}}});
    let reply = project.files.answer(&line.to_string()).unwrap();
    let content = &reply["result"]["content"][0];
    assert_eq!(content["type"], "image");
    assert_eq!(content["mimeType"], "image/png");
    assert_eq!(content["data"], "iVBORyBydW4=");
    let large = File::create(project.root.join("large.png")).unwrap();
    large.set_len(PICTURE_BYTES + 1).unwrap();
    assert!(
        refused(&project.files, "read_file", json!({"path":"large.png"})).contains("too large")
    );
}

#[test]
fn a_search_names_every_line_and_leaves_out_what_tools_put_there() {
    let project = project();
    let found = said(&project.files, "search_files", json!({"pattern":"run"}));
    assert_eq!(
        found.lines().collect::<Vec<_>>(),
        [
            ".env:1: NAME=run",
            "src/main.rs:2: run();",
            "src/deep/run.rs:1: pub fn run() {}",
            "web/app.tsx:1: export const run = 1;",
        ]
    );
    for (args, wanted) in [
        (
            json!({"pattern":"run","glob":"*.rs"}),
            &["src/main.rs:2", "src/deep/run.rs:1"][..],
        ),
        (
            json!({"pattern":"RUN","ignore_case":true,"path":"src/deep"}),
            &["src/deep/run.rs:1", "src/deep/run.rs:2"],
        ),
        (
            json!({"pattern":"run","glob":"web/**/*.{ts,tsx}"}),
            &["web/app.tsx:1"],
        ),
        (
            json!({"pattern":"run","path":"src/main.rs"}),
            &["src/main.rs:2"],
        ),
        // Named, it is searched.
        (
            json!({"pattern":"run","path":"node_modules"}),
            &["node_modules/pkg/index.js:1"],
        ),
        (json!({"pattern":"^run"}), &[]),
    ] {
        let found = said(&project.files, "search_files", args.clone());
        let places: Vec<&str> = found
            .lines()
            .filter_map(|line| line.split_once(": ").map(|(place, _)| place))
            .collect();
        assert_eq!(places, wanted, "{args}");
    }
    assert_eq!(
        said(&project.files, "search_files", json!({"pattern":"nowhere"})),
        "Nothing found."
    );
    assert!(refused(&project.files, "search_files", json!({"pattern":"("})).contains("expression"));
    refused(&project.files, "search_files", json!({}));
    refused(
        &project.files,
        "search_files",
        json!({"pattern":"run","glob":"{a"}),
    );
}

#[test]
fn a_search_with_too_many_answers_says_so() {
    let project = project();
    fs::write(project.root.join("many.txt"), "needle\n".repeat(1_000)).unwrap();
    let found = said(&project.files, "search_files", json!({"pattern":"needle"}));
    assert_eq!(
        found
            .lines()
            .filter(|line| line.contains(": needle"))
            .count(),
        MATCHES
    );
    assert!(found.contains("There may be more"));
}

#[test]
fn a_folder_lists_what_it_holds() {
    let project = project();
    assert_eq!(
        said(&project.files, "list_files", json!({}))
            .lines()
            .collect::<Vec<_>>(),
        [
            "node_modules/",
            "src/",
            "web/",
            ".env",
            "data.bin",
            "empty.txt",
            "shot.png"
        ]
    );
    assert_eq!(
        said(&project.files, "list_files", json!({"path":"src"})),
        "deep/\nmain.rs"
    );
    assert_eq!(
        said(&project.files, "list_files", json!({"glob":"**/*.rs"})),
        "src/main.rs\nsrc/deep/run.rs"
    );
    assert_eq!(
        said(
            &project.files,
            "list_files",
            json!({"path":".","glob":"*.zig"})
        ),
        "Nothing there."
    );
    assert!(
        refused(&project.files, "list_files", json!({"path":"src/main.rs"})).contains("read_file")
    );
}

/// Everything outside of the folder is out of reach, however it is asked for. That another computer
/// is not even asked is `place`'s own test.
#[test]
fn nothing_outside_the_folder_is_ever_read() {
    let project = project();
    let secret = project.beside.join("notes.md");
    let mut ways = vec![
        "../beside/notes.md".to_owned(),
        "src/../../beside/notes.md".to_owned(),
        secret.to_string_lossy().into_owned(),
        "/etc/passwd".to_owned(),
        "~/.ssh/id_rsa".to_owned(),
        "C:\\Windows\\win.ini".to_owned(),
        "C:win.ini".to_owned(),
        r"\\192.0.2.1\share\x".to_owned(),
        "//192.0.2.1/share/x".to_owned(),
        r"\\?\UNC\192.0.2.1\share\x".to_owned(),
        r"\\.\UNC\192.0.2.1\share\x".to_owned(),
        r"\??\UNC\192.0.2.1\share\x".to_owned(),
        "file://192.0.2.1/share/x".to_owned(),
        // Names that Windows reads as something other than a file of that name.
        "NUL".to_owned(),
        "src/CON".to_owned(),
        "src/main.rs:hidden".to_owned(),
        "src/main.rs::$DATA".to_owned(),
        "src/main.rs.".to_owned(),
        "@src/main.rs".to_owned(),
        "src/main.rs\0".to_owned(),
        // The folder's name begins like it.
        format!("{}-more/x", project.root.display()),
    ];
    // A link that leads out of the folder, for a file and for a folder.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&project.beside, project.root.join("linked")).unwrap();
        std::os::unix::fs::symlink(&secret, project.root.join("link.md")).unwrap();
        ways.push("link.md".into());
    }
    #[cfg(windows)]
    {
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(project.root.join("linked"))
            .arg(&project.beside)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(made.success());
    }
    ways.push("linked/notes.md".into());
    ways.push("linked".into());
    for way in &ways {
        for (tool, args) in [
            ("read_file", json!({"path":way})),
            ("list_files", json!({"path":way})),
            ("search_files", json!({"pattern":"away","path":way})),
        ] {
            let told = refused(&project.files, tool, args);
            assert!(!told.contains("run away"), "{tool} {way}: {told}");
        }
    }
    // And no walk goes through it.
    let found = said(&project.files, "search_files", json!({"pattern":"away"}));
    assert_eq!(found, "Nothing found.");
    let listed = said(&project.files, "list_files", json!({"glob":"*.md"}));
    assert_eq!(listed, "Nothing there.");
}

/// A glob only picks from what a walk found below the folder. One that means to climb out finds
/// nothing there, and the agent is told why.
#[test]
fn a_glob_never_climbs_out_of_the_folder() {
    let project = project();
    for glob in [
        "../**",
        "src/../../beside/*.md",
        "..",
        "/etc/*",
        "//192.0.2.1/share/*",
        "./../beside/*",
    ] {
        for (tool, args) in [
            ("list_files", json!({"glob":glob})),
            ("list_files", json!({"glob":glob,"path":"src"})),
            ("search_files", json!({"pattern":"away","glob":glob})),
        ] {
            assert_eq!(refused(&project.files, tool, args), CLIMBS, "{glob}");
        }
    }
    // Two dots inside a name are a name.
    fs::write(project.root.join("a..b.md"), "x").unwrap();
    let listed = said(&project.files, "list_files", json!({"glob":"a..*"}));
    assert_eq!(listed, "a..b.md");
    // How Windows writes a full path is only a name elsewhere.
    for glob in [
        r"C:\Windows\*",
        "C:*",
        r"..\beside\*",
        r"\\192.0.2.1\share\*",
    ] {
        let climbs = like(&json!({"glob":glob})).is_err();
        assert_eq!(climbs, cfg!(windows), "{glob}");
    }
    assert!(like(&json!({"glob":r"src\**\*.rs"})).is_ok());
}

/// A link that stays in the folder is a way like any other.
#[cfg(unix)]
#[test]
fn a_link_inside_the_folder_leads_to_its_file() {
    let project = project();
    std::os::unix::fs::symlink("src/main.rs", project.root.join("start.rs")).unwrap();
    assert!(said(&project.files, "read_file", json!({"path":"start.rs"})).contains("fn main"));
}

#[test]
fn another_folder_of_the_chat_is_named_in_full() {
    let project = project();
    let files = Files::new(&[project.root.clone(), project.beside.clone()]);
    let notes = project.beside.join("notes.md");
    assert!(
        said(&files, "read_file", json!({"path":notes.to_str().unwrap()})).contains("run away")
    );
    let found = said(
        &files,
        "search_files",
        json!({"pattern":"away","path":project.beside.to_str().unwrap()}),
    );
    let place = found.split(":1: ").next().unwrap();
    assert!(place.ends_with("beside/notes.md"), "{found}");
    // As it was named, it can be read.
    assert!(said(&files, "read_file", json!({"path":place})).contains("run away"));
}

fn everything(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut all = BTreeMap::new();
    let mut open = vec![root.to_path_buf()];
    while let Some(folder) = open.pop() {
        for entry in fs::read_dir(folder).unwrap().flatten() {
            if entry.file_type().unwrap().is_dir() {
                open.push(entry.path());
            } else {
                all.insert(entry.path(), fs::read(entry.path()).unwrap());
            }
        }
    }
    all
}

#[test]
fn nothing_it_is_asked_for_changes_a_file() {
    let project = project();
    let before = everything(&project.root);
    for tool in [
        "read_file",
        "search_files",
        "list_files",
        "write_file",
        "delete_file",
    ] {
        for args in [
            json!({"path":"src/main.rs","content":"gone","pattern":".","glob":"*"}),
            json!({"path":"new.rs","content":"new","pattern":"."}),
            json!({"path":"","pattern":".","text":"x"}),
        ] {
            call(&project.files, tool, args);
        }
    }
    assert_eq!(everything(&project.root), before);
}

#[test]
fn the_server_names_this_program_and_the_folders_and_carries_no_secret() {
    let server = server(&["/work".into(), "/also".into()]).unwrap();
    assert!(ghost_drivers::mcp::managed_files(&server));
    let McpTransport::Stdio { command, args } = &server.definition.transport else {
        panic!("it is a program");
    };
    assert_eq!(Path::new(command), crate::paths::helper_program().unwrap());
    assert_eq!(args, &["--ghost-files-helper", "--mcp", "/work", "/also"]);
    assert_eq!(server.credentials, McpCredentials::default());
}
