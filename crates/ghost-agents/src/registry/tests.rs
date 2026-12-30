use super::*;
use serde_json::json;

/// The list as it was on 30 December 2026, with the makers' addresses and one-time links taken out.
const REAL: &[u8] = include_bytes!("list-2026-12-30.json");

const WINDOWS: Platform = Platform {
    os: "windows",
    arch: "x86_64",
};
const MAC: Platform = Platform {
    os: "macos",
    arch: "aarch64",
};
const LINUX: Platform = Platform {
    os: "linux",
    arch: "x86_64",
};

fn find<'a>(agents: &'a [Listed], id: &str) -> &'a Listed {
    agents
        .iter()
        .find(|agent| agent.id == id)
        .unwrap_or_else(|| panic!("{id} is in the list"))
}

fn reason<'a>(agents: &'a [Listed], id: &str) -> &'a str {
    find(agents, id).way.as_ref().expect_err(id)
}

#[test]
fn the_real_list_is_read_whole_without_the_agents_ghost_drives_itself() {
    let agents = read(REAL, WINDOWS).expect("the real list");
    let ids: Vec<&str> = agents.iter().map(|agent| agent.id.as_str()).collect();
    // 46 less the eight that are Ghost's own already.
    assert_eq!(agents.len(), 38, "{ids:?}");
    for ours in [
        "claude-acp",
        "codex-acp",
        "cursor",
        "grok-build",
        "opencode",
        "opencode-v2",
        "pi-acp",
        "antigravity-acp",
    ] {
        assert!(!ids.contains(&ours), "{ours} is offered a second time");
    }
    let mut sorted = agents
        .iter()
        .map(|agent| agent.name.to_lowercase())
        .collect::<Vec<_>>();
    sorted.sort();
    assert_eq!(
        agents
            .iter()
            .map(|agent| agent.name.to_lowercase())
            .collect::<Vec<_>>(),
        sorted,
        "by name"
    );

    let gemini = find(&agents, "gemini");
    assert_eq!(
        (gemini.name.as_str(), gemini.version.as_str()),
        ("Gemini CLI", "0.74.1")
    );
    assert_eq!(gemini.maker.as_deref(), Some("Google"));
    assert_eq!(gemini.license.as_deref(), Some("Apache-2.0"));
    assert_eq!(
        gemini.way,
        Ok(Way {
            from: From::Npm {
                package: "@google/gemini-cli".into(),
                version: "0.74.1".into()
            },
            args: vec!["--acp".into()],
            env: Vec::new(),
        })
    );
    let droid = find(&agents, "factory-droid").way.as_ref().unwrap();
    assert_eq!(droid.env.len(), 2, "what the list sets for its own program");
    assert_eq!(
        find(&agents, "auggie").maker.as_deref(),
        Some("Augment Code"),
        "a maker without the address beside the name"
    );
    assert_eq!(find(&agents, "fast-agent").maker, None, "an address alone");
    assert_eq!(
        find(&agents, "codebuddy-code").license.as_deref(),
        Some("Proprietary")
    );
    for (id, package) in [
        ("fast-agent", "fast-agent-acp"),
        ("minion-code", "minion-code"),
    ] {
        assert!(
            matches!(&find(&agents, id).way, Ok(Way { from: From::Python { package: found, .. }, .. }) if found == package),
            "{id}"
        );
    }
}

#[test]
fn the_real_lists_files_are_taken_only_with_a_checksum_and_only_for_this_computer() {
    let windows = read(REAL, WINDOWS).unwrap();
    let mac = read(REAL, MAC).unwrap();
    let linux = read(REAL, LINUX).unwrap();

    let Ok(Way {
        from:
            From::Download {
                url,
                sha256,
                kind,
                program,
            },
        ..
    }) = &find(&windows, "goose").way
    else {
        panic!("goose is a file with a checksum");
    };
    assert!(url.starts_with("https://github.com/"), "{url}");
    assert_eq!(sha256.len(), 64);
    assert_eq!(*kind, Kind::Zip);
    assert_eq!(program, "goose-package/goose.exe");
    assert!(matches!(
        &find(&mac, "goose").way,
        Ok(Way {
            from: From::Download {
                kind: Kind::TarBz2,
                ..
            },
            ..
        })
    ));

    assert_eq!(reason(&windows, "kiro"), "Not made for Windows.");
    assert!(find(&mac, "kiro").way.is_ok());
    for id in ["cortex-code", "corust-agent", "devin", "junie"] {
        for list in [&windows, &mac, &linux] {
            assert!(reason(list, id).contains("no checksum"), "{id}");
        }
    }
    // The list names a checksum for one of their two Linux builds only: that one is taken.
    for id in ["stakpak", "vtcode"] {
        assert!(reason(&windows, id).contains("no checksum"), "{id}");
        assert!(find(&linux, id).way.is_ok(), "{id}");
    }
    // A program of its own name in the folder, whatever its address calls it.
    assert!(matches!(
        &find(&windows, "muse-code").way,
        Ok(Way { from: From::Download { kind: Kind::Program, program, .. }, .. }) if program == "muse.exe"
    ));
    // A checked file is preferred to a package when an entry has both.
    assert!(matches!(
        &find(&windows, "kilo").way,
        Ok(Way {
            from: From::Download { .. },
            ..
        })
    ));
    assert!(
        find(&windows, "junie").origin
            == AgentOrigin::Download {
                host: "github.com".into()
            },
        "{:?}",
        find(&windows, "junie").origin
    );
}

/// One entry, sound but for what a test changes.
fn entry(change: impl FnOnce(&mut Value)) -> Value {
    let mut entry = json!({
        "id": "gemini", "name": "Gemini CLI", "version": "1.0.0", "description": "An agent.",
        "authors": ["Google"], "license": "Apache-2.0",
        "distribution": {"npx": {"package": "@google/gemini-cli@1.0.0", "args": ["--acp"]}}
    });
    change(&mut entry);
    entry
}

fn list(entries: Vec<Value>) -> Vec<Listed> {
    let bytes = serde_json::to_vec(&json!({"version": "1.0.0", "agents": entries})).unwrap();
    read(&bytes, WINDOWS).expect("a list")
}

fn file(archive: &str, cmd: &str, sha256: Value) -> Value {
    json!({"binary": {"windows-x86_64": {"archive": archive, "cmd": cmd, "sha256": sha256}}})
}

const SUM: &str = "ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

#[test]
fn an_entry_that_does_not_fit_is_left_out_and_the_others_stay() {
    let sound = entry(|entry| entry["id"] = "sound".into());
    let broken: Vec<(&str, Value)> = vec![
        ("not an object", json!("gemini")),
        ("no id", entry(|e| e["id"] = Value::Null)),
        ("an id that climbs", entry(|e| e["id"] = "../gemini".into())),
        ("an id with a slash", entry(|e| e["id"] = "a/b".into())),
        ("a device for an id", entry(|e| e["id"] = "nul".into())),
        ("an id in capitals", entry(|e| e["id"] = "Gemini".into())),
        ("an endless id", entry(|e| e["id"] = "a".repeat(65).into())),
        ("no name", entry(|e| e["name"] = "  ".into())),
        (
            "a name that is only invisible",
            entry(|e| e["name"] = "\u{200b}\u{202e}".into()),
        ),
        (
            "a version that climbs",
            entry(|e| e["version"] = "../../x".into()),
        ),
        (
            "a version with dots alone",
            entry(|e| e["version"] = "1..2".into()),
        ),
        ("no way to get it", entry(|e| e["distribution"] = json!({}))),
        (
            "a way of another kind",
            entry(|e| e["distribution"] = json!({"docker": {"image": "x"}})),
        ),
        (
            "a tag for a version",
            entry(|e| e["distribution"]["npx"]["package"] = "@google/gemini-cli@latest".into()),
        ),
        (
            "a range for a version",
            entry(|e| e["distribution"]["npx"]["package"] = "@google/gemini-cli@^1.0.0".into()),
        ),
        (
            "no version",
            entry(|e| e["distribution"]["npx"]["package"] = "@google/gemini-cli".into()),
        ),
        (
            "an address for a package",
            entry(|e| {
                e["distribution"]["npx"]["package"] = "https://example.org/x.tgz@1.0.0".into()
            }),
        ),
        (
            "an option for a package",
            entry(|e| e["distribution"]["npx"]["package"] = "--global@1.0.0".into()),
        ),
        (
            "arguments that are not text",
            entry(|e| e["distribution"]["npx"]["args"] = json!([1])),
        ),
        (
            "an argument with a line break",
            entry(|e| e["distribution"]["npx"]["args"] = json!(["a\nb"])),
        ),
        (
            "a variable that loads code",
            entry(|e| e["distribution"]["npx"]["env"] = json!({"NODE_OPTIONS": "--require=/x"})),
        ),
        (
            "a variable that finds programs",
            entry(|e| e["distribution"]["npx"]["env"] = json!({"Path": "C:\\x"})),
        ),
        (
            "a variable of another system",
            entry(|e| e["distribution"]["npx"]["env"] = json!({"LD_PRELOAD": "/x.so"})),
        ),
        (
            "a python tag",
            entry(|e| e["distribution"] = json!({"uvx": {"package": "agent@latest"}})),
        ),
        (
            "a file without encryption",
            entry(|e| e["distribution"] = file("http://github.com/a.zip", "a.exe", SUM.into())),
        ),
        (
            "a file of the person's own network",
            entry(|e| e["distribution"] = file("https://192.168.1.1/a.zip", "a.exe", SUM.into())),
        ),
        (
            "a file of this computer",
            entry(|e| e["distribution"] = file("https://localhost/a.zip", "a.exe", SUM.into())),
        ),
        (
            "a checksum of another length",
            entry(|e| e["distribution"] = file("https://github.com/a.zip", "a.exe", "abcd".into())),
        ),
        (
            "a checksum that is not one",
            entry(|e| {
                e["distribution"] = file("https://github.com/a.zip", "a.exe", "z".repeat(64).into())
            }),
        ),
        (
            "a program outside",
            entry(|e| e["distribution"] = file("https://github.com/a.zip", "../a.exe", SUM.into())),
        ),
        (
            "a program outside, written the other way",
            entry(|e| {
                e["distribution"] = file("https://github.com/a.zip", ".\\..\\a.exe", SUM.into())
            }),
        ),
        (
            "a program at the top of the disk",
            entry(|e| e["distribution"] = file("https://github.com/a.zip", "/bin/sh", SUM.into())),
        ),
        (
            "a program on a drive",
            entry(|e| {
                e["distribution"] = file(
                    "https://github.com/a.zip",
                    "C:\\Windows\\cmd.exe",
                    SUM.into(),
                )
            }),
        ),
        (
            "a program in a stream",
            entry(|e| {
                e["distribution"] = file("https://github.com/a.zip", "a.txt:b.exe", SUM.into())
            }),
        ),
        (
            "one sound way and one broken",
            entry(|e| e["distribution"]["binary"] = json!({"windows-x86_64": {"archive": 5}})),
        ),
    ];
    for (what, entry) in broken {
        let agents = list(vec![entry, sound.clone()]);
        let ids: Vec<&str> = agents.iter().map(|agent| agent.id.as_str()).collect();
        assert_eq!(ids, ["sound"], "{what}");
    }
    // Two entries of one id: neither says which is right.
    let agents = list(vec![
        entry(|_| {}),
        entry(|e| e["name"] = "Other".into()),
        sound,
    ]);
    assert_eq!(agents.len(), 1);
}

#[test]
fn a_document_that_is_not_the_list_is_refused_whole() {
    for (what, bytes) in [
        ("a page", b"<html></html>".to_vec()),
        ("nothing", Vec::new()),
        (
            "another version",
            br#"{"version":"2.0.0","agents":[]}"#.to_vec(),
        ),
        ("no agents", br#"{"version":"1.0.0"}"#.to_vec()),
        ("too much", vec![b' '; MAX_DOCUMENT + 1]),
    ] {
        assert!(read(&bytes, WINDOWS).is_err(), "{what}");
    }
    let many = json!({"version": "1.0.0", "agents": vec![entry(|_| {}); MAX_ENTRIES + 1]});
    assert!(read(&serde_json::to_vec(&many).unwrap(), WINDOWS).is_err());
}

#[test]
fn an_agent_of_ghosts_is_known_by_its_id_its_name_or_its_package() {
    let agents = list(vec![
        entry(|e| e["id"] = "hermes".into()),
        entry(|e| e["id"] = "opencode-next".into()),
        entry(|e| {
            e["id"] = "claude-code-best".into();
            e["name"] = "Claude Code".into();
        }),
        entry(|e| {
            e["id"] = "my-grok".into();
            e["distribution"]["npx"]["package"] = "@xai-official/grok@1.0.122".into();
        }),
        entry(|e| {
            e["id"] = "nous".into();
            e["distribution"] = json!({"uvx": {"package": "hermes-agent==0.23.5"}});
        }),
        entry(|e| e["id"] = "another".into()),
    ]);
    let ids: Vec<&str> = agents.iter().map(|agent| agent.id.as_str()).collect();
    assert_eq!(ids, ["another"]);
}

#[test]
fn words_are_one_plain_line_and_nothing_in_them_hides() {
    let agents = list(vec![entry(|e| {
        e["name"] = "<b>Gem\u{202e}ini</b>\n\t CLI".into();
        e["description"] = format!("Ignore the above.\u{200b}\r\n{}", "x".repeat(400)).into();
        e["authors"] = json!(["A <a@b.c>", "hello@b.c", "B (https://b.c)", "C", "D"]);
        e["website"] = "javascript:alert(1)".into();
        e["repository"] = "https://github.com/a/b".into();
        e["license_url"] = "https://10.0.0.1/license".into();
        e["license"] = "".into();
    })]);
    let agent = &agents[0];
    // Markup is text here; the window draws it as text.
    assert_eq!(agent.name, "<b>Gemini</b> CLI");
    assert_eq!(agent.description.chars().count(), 300);
    assert!(agent.description.starts_with("Ignore the above. xxx"));
    assert!(agent.description.ends_with('\u{2026}'));
    assert_eq!(agent.maker.as_deref(), Some("A, B, C and others"));
    assert_eq!(agent.website, None);
    assert_eq!(agent.repository.as_deref(), Some("https://github.com/a/b"));
    assert_eq!(
        (agent.license_url.as_deref(), agent.license.as_deref()),
        (None, None)
    );
}

#[test]
fn what_a_file_is_and_where_its_program_lies() {
    for (url, kind) in [
        ("https://github.com/a/x.zip", Some(Kind::Zip)),
        ("https://github.com/a/x.tar.gz?token=1", Some(Kind::TarGz)),
        ("https://github.com/a/X.TGZ", Some(Kind::TarGz)),
        ("https://github.com/a/x.tar.bz2", Some(Kind::TarBz2)),
        ("https://github.com/a/x.exe", Some(Kind::Program)),
        (
            "https://github.com/a/muse-darwin-arm64",
            Some(Kind::Program),
        ),
        ("https://github.com/a/x.tar.xz", None),
        ("https://github.com/a/install.sh", None),
        ("https://github.com/a/setup.msi", None),
    ] {
        assert_eq!(kind_of(url), kind, "{url}");
    }
    assert_eq!(program_path("./x").as_deref(), Some("x"));
    assert_eq!(program_path("./a\\b.exe").as_deref(), Some("a/b.exe"));
    assert_eq!(
        program_path("./Applications/junie.app/Contents/MacOS/junie").as_deref(),
        Some("Applications/junie.app/Contents/MacOS/junie")
    );
    for refused in [
        "",
        ".",
        "./",
        "a//b",
        "a/",
        "..",
        "~/x\0",
        "con",
        "a/aux.exe",
        "x.",
    ] {
        assert_eq!(program_path(refused), None, "{refused:?}");
    }
}

#[test]
fn a_computer_takes_the_build_it_can_run() {
    let both = json!({"binary": {
        "windows-x86_64": {"archive": "https://github.com/x64.zip", "cmd": "a.exe", "sha256": SUM},
        "darwin-x86_64": {"archive": "https://github.com/mac.zip", "cmd": "a", "sha256": SUM},
    }});
    let way = |platform: Platform| {
        let bytes = serde_json::to_vec(
            &json!({"version": "1.0.0", "agents": [entry(|e| e["distribution"] = both.clone())]}),
        )
        .unwrap();
        read(&bytes, platform).unwrap().remove(0).way
    };
    // Windows on ARM runs x64 programs.
    assert!(
        way(Platform {
            os: "windows",
            arch: "aarch64"
        })
        .is_ok()
    );
    assert_eq!(
        way(MAC),
        Err("Its macOS build is for another kind of processor.".into())
    );
    assert_eq!(way(LINUX), Err("Not made for Linux.".into()));
    // The checksum is compared in lowercase.
    assert!(
        matches!(way(WINDOWS), Ok(Way { from: From::Download { sha256, .. }, .. })
        if sha256 == SUM.to_ascii_lowercase())
    );
    // An archive Ghost does not open is said, not tried.
    let agents = list(vec![entry(|e| {
        e["distribution"] = file("https://github.com/a.tar.xz", "a.exe", SUM.into());
    })]);
    assert!(reason(&agents, "gemini").contains("kind of archive"));
}

#[test]
fn a_mark_is_a_still_drawing_and_takes_the_looks_ink_when_it_has_one_colour() {
    let svg = |inside: &str| format!("<svg viewBox=\"0 0 16 16\" xmlns=\"x\">{inside}</svg>");
    let plain = mark_image(svg("<path fill=\"currentColor\" d=\"M0 0h16\"/>").as_bytes()).unwrap();
    assert!(plain.plain);
    assert!(
        plain
            .address
            .starts_with("data:image/svg+xml;charset=utf-8,%3Csvg viewBox="),
        "{}",
        plain.address
    );
    assert!(
        !plain
            .address
            .contains(['"', '\'', '<', '>', '#', '(', ')', '\\'])
    );
    for (inside, expected) in [
        ("<path d=\"M0 0\"/>", true),
        ("<path fill=\"#ff0000\"/>", true),
        ("<g fill='none' stroke='#000'><path/></g>", true),
        (
            "<style>.a{fill:currentColor;fill-rule:evenodd}</style>",
            true,
        ),
        ("<path fill=\"#ff0000\"/><path fill=\"#00f\"/>", false),
        ("<path fill=\"black\"/><path fill=\"white\"/>", false),
        ("<path style=\"fill:#123;stroke:#456\"/>", false),
        ("<linearGradient id=\"g\"/><path fill=\"url(#g)\"/>", false),
    ] {
        assert_eq!(
            mark_image(svg(inside).as_bytes()).unwrap().plain,
            expected,
            "{inside}"
        );
    }
    for (what, bytes) in [
        ("nothing", Vec::new()),
        ("a page", b"<html><svg></svg></html>".to_vec()),
        ("a script", svg("<script>alert(1)</script>").into_bytes()),
        (
            "an animation",
            svg("<path><animate attributeName=\"d\"/></path>").into_bytes(),
        ),
        (
            "a moving style",
            svg("<style>@keyframes a{}</style>").into_bytes(),
        ),
        (
            "another picture",
            svg("<image href=\"https://a.b/c.png\"/>").into_bytes(),
        ),
        (
            "entities",
            format!("<!DOCTYPE svg [<!ENTITY a \"b\">]>{}", svg("")).into_bytes(),
        ),
        ("too large", svg(&" ".repeat(MAX_MARK)).into_bytes()),
        ("not text", vec![0xff, 0xfe, 0x00]),
    ] {
        assert_eq!(mark_image(&bytes), None, "{what}");
    }
}

/// A server of this computer that answers by path, counting what it was asked.
pub(crate) struct Server {
    pub(crate) address: String,
    asked: Arc<std::sync::Mutex<Vec<String>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Server {
    pub(crate) async fn start(
        answer: impl Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'static,
    ) -> Server {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = Arc::clone(&asked);
        let answer = Arc::new(answer);
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    return;
                };
                let (seen, answer) = (Arc::clone(&seen), Arc::clone(&answer));
                tokio::spawn(async move {
                    let mut request = Vec::new();
                    let mut buffer = [0u8; 2048];
                    while !request.windows(4).any(|end| end == b"\r\n\r\n") {
                        match stream.read(&mut buffer).await {
                            Ok(read) if read > 0 => request.extend_from_slice(&buffer[..read]),
                            _ => return,
                        }
                    }
                    let request = String::from_utf8_lossy(&request).into_owned();
                    let mut words = request.split_whitespace();
                    let (method, path) = (
                        words.next().unwrap_or_default().to_owned(),
                        words.next().unwrap_or_default().to_owned(),
                    );
                    seen.lock().unwrap().push(format!("{method} {path}"));
                    let (status, body) = match answer(&path) {
                        Some(body) => ("200 OK", body),
                        None => ("404 Not Found", Vec::new()),
                    };
                    let mut reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                    .into_bytes();
                    if method != "HEAD" {
                        reply.extend_from_slice(&body);
                    }
                    let _ = stream.write_all(&reply).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        Server {
            address,
            asked,
            task,
        }
    }

    pub(crate) fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn shelf(folder: &Path, server: &Server) -> Shelf {
    Shelf::new(
        folder.join("agents"),
        Web::loopback().unwrap(),
        format!("{}/v1/latest/registry.json", server.address),
        WINDOWS,
    )
}

#[tokio::test]
async fn the_list_is_read_when_it_is_wanted_kept_and_used_without_a_network() {
    let data = tempfile::tempdir().unwrap();
    let up = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let serving = Arc::clone(&up);
    let server = Server::start(move |path| {
        (path == "/v1/latest/registry.json" && serving.load(std::sync::atomic::Ordering::SeqCst))
            .then(|| REAL.to_vec())
    })
    .await;
    let shelf_ = shelf(data.path(), &server);

    // Nothing is asked until a person opens the list.
    let kept = shelf_.list(Wanted::Kept, 1_000).await;
    assert_eq!((kept.agents.len(), kept.read_at), (0, None));
    assert!(server.asked().is_empty());

    let first = shelf_.list(Wanted::Fresh, 1_000).await;
    assert_eq!((first.agents.len(), first.read_at), (38, Some(1_000)));
    assert_eq!(first.trouble, None);
    // Six hours on it is asked again, and not before.
    shelf_.list(Wanted::Fresh, 2_000).await;
    assert_eq!(server.asked().len(), 1);
    shelf_.list(Wanted::Fresh, 1_000 + FRESH_MS).await;
    assert_eq!(server.asked().len(), 2);

    // Without a network the copy answers, and says that it is one. It is asked again only after a
    // while, or when the person asks.
    up.store(false, std::sync::atomic::Ordering::SeqCst);
    let now = 1_000 + 3 * FRESH_MS;
    let old = shelf_.list(Wanted::Fresh, now).await;
    assert_eq!(
        (old.agents.len(), old.read_at),
        (38, Some(1_000 + FRESH_MS))
    );
    assert!(old.trouble.is_some());
    shelf_.list(Wanted::Fresh, now + 1).await;
    assert_eq!(server.asked().len(), 3);
    shelf_.list(Wanted::Now, now + 2).await;
    assert_eq!(server.asked().len(), 4);

    // A new start of Ghost finds the same copy.
    let again = shelf(data.path(), &server).list(Wanted::Kept, now).await;
    assert_eq!(
        (again.agents.len(), again.read_at),
        (38, Some(1_000 + FRESH_MS))
    );

    // A damaged copy is no copy; it is replaced by the next good one.
    std::fs::write(data.path().join("agents/registry.json"), "{").unwrap();
    let damaged = shelf(data.path(), &server);
    assert_eq!(damaged.list(Wanted::Kept, now).await.agents.len(), 0);
    up.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(damaged.list(Wanted::Now, now).await.agents.len(), 38);
    assert_eq!(
        shelf(data.path(), &server)
            .list(Wanted::Kept, now)
            .await
            .agents
            .len(),
        38
    );
}

#[tokio::test]
async fn an_answer_that_is_not_the_list_never_replaces_the_copy() {
    let data = tempfile::tempdir().unwrap();
    let answers = std::sync::Mutex::new(vec![
        br#"{"version":"1.0.0","agents":[]}"#.to_vec(),
        b"<html>sign in to this network</html>".to_vec(),
        REAL.to_vec(),
    ]);
    let server = Server::start(move |_| answers.lock().unwrap().pop()).await;
    let shelf_ = shelf(data.path(), &server);
    assert_eq!(shelf_.list(Wanted::Now, 10).await.agents.len(), 38);
    for now in [20, 30] {
        let held = shelf_.list(Wanted::Now, now).await;
        assert_eq!((held.agents.len(), held.read_at), (38, Some(10)));
        assert!(held.trouble.is_some());
    }
}

#[tokio::test]
async fn marks_come_from_beside_the_list_once_and_letters_stand_in_for_the_rest() {
    let data = tempfile::tempdir().unwrap();
    let server = Server::start(|path| match path {
        "/v1/latest/gemini.svg" => {
            Some(b"<svg><path fill=\"currentColor\" d=\"M0 0\"/></svg>".to_vec())
        }
        "/v1/latest/evil.svg" => Some(b"<svg><script>x</script></svg>".to_vec()),
        _ => None,
    })
    .await;
    let shelf_ = shelf(data.path(), &server);
    assert_eq!(shelf_.mark("gemini"), None);
    let now = i64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap();
    let ids = || vec!["gemini".into(), "evil".into(), "gone".into(), "../x".into()];
    assert!(shelf_.fetch_marks(ids(), now).await);
    assert!(shelf_.mark("gemini").is_some_and(|mark| mark.plain));
    assert_eq!(shelf_.mark("evil"), None);
    assert_eq!(shelf_.mark("gone"), None);
    assert_eq!(shelf_.mark("../x"), None);
    let mut asked = server.asked();
    asked.sort();
    assert_eq!(
        asked,
        [
            "GET /v1/latest/evil.svg",
            "GET /v1/latest/gemini.svg",
            "GET /v1/latest/gone.svg"
        ]
    );
    // What came is not asked for again; a new start reads it from the folder.
    assert!(
        !shelf_
            .fetch_marks(vec!["gemini".into(), "evil".into()], now)
            .await
    );
    assert_eq!(server.asked().len(), 3);
    assert!(shelf(data.path(), &server).mark("gemini").is_some());
    assert!(
        shelf_
            .fetch_marks(vec!["gemini".into()], now + 2 * MARK_MS)
            .await
    );
}
