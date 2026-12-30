use std::io::Write as _;

use ghost_protocol::added::Offer;
use serde_json::json;
use sha2::Digest as _;

use super::place::{Failed, Job, Placed, place};
use super::*;
use crate::registry::tests::server::Server;
use crate::registry::{From, Kind, Way};

#[test]
fn a_line_of_arguments_is_read_as_a_terminal_reads_it() {
    let read = |line: &str, windows| split_arguments(line, windows);
    let words = |words: &[&str]| Ok(words.iter().map(|word| (*word).to_owned()).collect());
    for windows in [true, false] {
        assert_eq!(read("", windows), words(&[]));
        assert_eq!(
            read("  acp   --stdio ", windows),
            words(&["acp", "--stdio"])
        );
        assert_eq!(
            read(
                r#"--name "two words" 'and these' --empty "" x"y z"w"#,
                windows
            ),
            words(&["--name", "two words", "and these", "--empty", "", "xy zw"])
        );
        // Nothing is replaced and nothing runs: no shell reads the line.
        assert_eq!(
            read("$HOME ~ * | > a;b && `c` $(d) %PATH%", windows),
            words(&[
                "$HOME", "~", "*", "|", ">", "a;b", "&&", "`c`", "$(d)", "%PATH%"
            ])
        );
        for open in [r#"--name "open"#, "--name 'open"] {
            assert!(read(open, windows).unwrap_err().contains("not closed"));
        }
        assert!(read("a\u{7}b", windows).is_err());
        assert!(read(&"a ".repeat(300), windows).is_err());
    }
    // A backslash is a part of a path on Windows, and there an apostrophe inside a word is one.
    assert_eq!(
        read(
            r#"--dir C:\Users\me\agents "C:\my agents\\" --say it's "a \"b\"""#,
            true
        ),
        words(&[
            "--dir",
            r"C:\Users\me\agents",
            r"C:\my agents\",
            "--say",
            "it's",
            r#"a "b""#
        ])
    );
    assert_eq!(
        read(r#"--dir a\ b "c\"d" 'e\f' "g\h""#, false),
        words(&["--dir", "a b", r#"c"d"#, r"e\f", r"g\h"])
    );
}

fn env(path: &Path, home: &Path) -> EnvMap {
    let mut env = EnvMap::new();
    env.insert(EnvKey::from("PATH"), path.as_os_str().to_owned());
    env.insert(EnvKey::from("PATHEXT"), ".COM;.EXE;.BAT;.CMD".into());
    for name in ["HOME", "USERPROFILE"] {
        env.insert(EnvKey::from(name), home.as_os_str().to_owned());
    }
    env
}

/// A file the system would start.
fn program(folder: &Path, name: &str) -> PathBuf {
    std::fs::create_dir_all(folder).unwrap();
    let file = folder.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    std::fs::write(&file, "a program").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    file
}

#[test]
fn a_command_of_ones_own_is_found_or_says_why_not() {
    let scratch = tempfile::tempdir().unwrap();
    let (bin, home) = (scratch.path().join("bin"), scratch.path().join("home"));
    let on_path = program(&bin, "mine");
    let at_home = program(&home.join("tools"), "mine");
    let env = env(&bin, &home);
    let find = |text: &str| find_own(text, &env);

    assert_eq!(find("mine"), Ok(on_path.clone()));
    let whole = on_path.display().to_string();
    for written in [whole.clone(), format!("\"{whole}\""), format!("  {whole} ")] {
        assert_eq!(find(&written), Ok(on_path.clone()), "{written}");
    }
    assert_eq!(
        find(&format!("~/tools/mine{}", std::env::consts::EXE_SUFFIX)),
        Ok(at_home)
    );
    for (written, said) in [
        ("other", "other was not found on your PATH."),
        ("./mine", "whole path"),
        ("tools/mine", "whole path"),
        (bin.to_str().unwrap(), "is a folder"),
        (&format!("{whole}.gone"), "There is no program at"),
    ] {
        let reason = find(written).unwrap_err();
        assert!(reason.contains(said), "{written}: {reason}");
    }
    // A script needs the program that runs it.
    let script = bin.join("agent.py");
    std::fs::write(&script, "print('hello')").unwrap();
    let reason = find(script.to_str().unwrap()).unwrap_err();
    assert!(reason.contains("the program that runs it"), "{reason}");

    let command = |program: &str, arguments: &str| {
        check_command(&OwnCommand {
            program: program.into(),
            arguments: arguments.into(),
        })
    };
    assert_eq!(command("mine", "acp"), Ok(vec!["acp".into()]));
    for (program, arguments) in [
        ("", "acp"),
        (" \"\" ", ""),
        ("a\nb", ""),
        ("mine", "\"open"),
    ] {
        assert!(
            command(program, arguments).is_err(),
            "{program:?} {arguments:?}"
        );
    }
}

#[test]
fn an_own_agents_id_is_its_name_and_nobody_elses() {
    let free = |_: &str| false;
    assert_eq!(own_id("My Agent", free), "own-my-agent");
    assert_eq!(own_id("  Größe: 2! ", free), "own-gr-e-2");
    assert_eq!(own_id("你好", free), "own-agent");
    assert_eq!(own_id("../../etc", free), "own-etc");
    assert!(own_id(&"long ".repeat(40), free).len() <= 46);
    assert_eq!(
        own_id("Mine", |id| id == "own-mine" || id == "own-mine-2"),
        "own-mine-3"
    );
    for name in ["My Agent", "你好", "../../etc", &"long ".repeat(40)] {
        assert!(registry::valid_id(&own_id(name, free)), "{name}");
    }
}

fn sources(server: &Server) -> Sources {
    Sources {
        web: Web::loopback().unwrap(),
        list: format!("{}/v1/latest/registry.json", server.address),
        npm: format!("{}/npm", server.address),
        python: format!("{}/pypi", server.address),
        platform: Platform::here(),
    }
}

fn nowhere() -> Sources {
    Sources {
        web: Web::loopback().unwrap(),
        list: "http://127.0.0.1:1/registry.json".into(),
        npm: "http://127.0.0.1:1".into(),
        python: "http://127.0.0.1:1".into(),
        platform: Platform::here(),
    }
}

fn listed(id: &str, version: &str, url: &str) -> Listed {
    Listed {
        id: id.into(),
        name: format!("The {id}"),
        version: version.into(),
        description: "Does things.".into(),
        maker: Some("Somebody".into()),
        license: Some("MIT".into()),
        license_url: None,
        website: None,
        repository: Some("https://github.com/somebody/something".into()),
        way: Ok(Way {
            from: From::Download {
                url: url.into(),
                sha256: "0".repeat(64),
                kind: Kind::Program,
                program: "tool".into(),
            },
            args: vec!["acp".into()],
            env: vec![("AGENT_MODE".into(), "acp".into())],
        }),
        origin: AgentOrigin::Download {
            host: "github.com".into(),
        },
    }
}

fn record(id: &str, version: &str) -> Record {
    let listed = listed(id, version, "https://github.com/somebody/something/tool");
    let way = listed.way.clone().unwrap();
    Record::listed(
        &listed,
        &way,
        Placed {
            program: Program {
                folder: version.into(),
                file: "tool".into(),
                node: false,
            },
            size: 9,
        },
        None,
        1_000,
    )
}

fn own(id: &str, name: &str, program: &str) -> Record {
    Record::own(
        OwnAgent {
            id: id.into(),
            name: name.into(),
            command: OwnCommand {
                program: program.into(),
                arguments: "acp --key hidden".into(),
            },
            variables: vec![SealedVariable {
                name: "MINE".into(),
                secret: true,
                nonce: vec![1],
                sealed: vec![2],
                updated_at: 3,
            }],
        },
        None,
        2_000,
    )
}

fn put(added: &Added, record: Record) {
    added
        .change(|held| {
            held.put(record);
            Ok(())
        })
        .unwrap();
}

fn ids(added: &Added) -> Vec<String> {
    added
        .records()
        .iter()
        .map(|record| record.id.clone())
        .collect()
}

#[tokio::test]
async fn the_file_keeps_what_it_holds_and_what_it_does_not_understand() {
    let data = tempfile::tempdir().unwrap();
    let folder = data.path().join("agents");
    let added = Added::open(folder.clone(), nowhere());
    assert!(ids(&added).is_empty() && added.trouble().is_none());
    put(&added, record("tool", "1.0.0"));
    put(&added, own("own-mine", "Mine", "mine"));

    // What a newer Ghost wrote beside a record, and an agent of a kind this one does not know.
    let file = folder.join("agents.json");
    let mut saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    saved["agents"][0]["colour"] = json!("blue");
    saved["agents"].as_array_mut().unwrap().insert(
        1,
        json!({"id": "strange", "name": "Strange", "origin": {"type": "container"}}),
    );
    std::fs::write(&file, saved.to_string()).unwrap();

    let again = Added::open(folder.clone(), nowhere());
    assert_eq!(ids(&again), ["tool", "own-mine"]);
    let tool = again.record("tool").unwrap();
    assert_eq!((tool.version.as_str(), tool.size), ("1.0.0", Some(9)));
    assert_eq!(tool.env, [("AGENT_MODE".to_owned(), "acp".to_owned())]);
    assert_eq!(again.record("own-mine").unwrap().variables.len(), 1);
    again
        .change(|held| held.edit("tool", |record| record.unattended = true))
        .unwrap();
    again.change(|held| held.take("own-mine")).unwrap();
    assert_eq!(
        again.change(|held| held.take("own-mine")).unwrap_err(),
        GONE
    );

    let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    assert_eq!(saved["agents"][0]["colour"], "blue");
    assert_eq!(saved["agents"][0]["unattended"], true);
    assert_eq!(saved["agents"][1]["origin"]["type"], "container");
    assert_eq!(saved["removed"], json!({"own-mine": "Mine"}));
    // One that comes back is no longer among the removed.
    put(&again, own("own-mine", "Mine", "mine"));
    assert!(again.removed().is_empty());
}

#[tokio::test]
async fn a_file_ghost_cannot_read_is_never_written_over() {
    for (what, bytes) in [
        ("damaged", br#"{"version":1,"agents":["#.to_vec()),
        (
            "newer",
            br#"{"version":2,"agents":[],"more":true}"#.to_vec(),
        ),
        ("something else", b"[]".to_vec()),
        (
            "too large",
            vec![b' '; usize::try_from(MAX_FILE).unwrap() + 1],
        ),
    ] {
        let data = tempfile::tempdir().unwrap();
        let file = data.path().join("agents.json");
        std::fs::write(&file, &bytes).unwrap();
        let home = data.path().join("installed/tool/1.0.0");
        std::fs::create_dir_all(&home).unwrap();
        let added = Added::open(data.path().to_owned(), nowhere());
        assert!(added.trouble().is_some(), "{what}");
        let refused = added
            .change(|held| {
                held.put(record("tool", "1.0.0"));
                Ok(())
            })
            .unwrap_err();
        assert!(refused.contains("stays as it is"), "{what}: {refused}");
        assert_eq!(std::fs::read(&file).unwrap(), bytes, "{what}");
        // Nothing is tidied away either: every program would seem to belong to nobody.
        added.set_strays_aside();
        assert!(home.exists(), "{what}");
    }
}

#[tokio::test]
async fn a_record_that_names_a_place_outside_is_never_used() {
    let data = tempfile::tempdir().unwrap();
    let good = serde_json::to_value(record("tool", "1.0.0")).unwrap();
    let with = |change: &dyn Fn(&mut Value)| {
        let mut entry = good.clone();
        change(&mut entry);
        entry
    };
    let bad = [
        with(&|e| e["id"] = json!("../tool")),
        with(&|e| e["id"] = json!("claude")),
        with(&|e| e["id"] = json!("CON")),
        with(&|e| e["program"]["folder"] = json!("..")),
        with(&|e| e["program"]["folder"] = json!("1.0/../..")),
        with(&|e| e["program"]["file"] = json!("../../other/tool")),
        with(&|e| e["program"]["file"] = json!("/bin/sh")),
        with(&|e| e["program"]["file"] = json!("C:\\Windows\\cmd.exe")),
        with(&|e| e["name"] = json!("two\nlines")),
        with(&|e| {
            e["program"].take();
        }),
        with(&|e| e["command"] = json!({"program": "sh", "arguments": ""})),
        with(&|e| e["origin"] = json!({"type": "command"})),
    ];
    let count = bad.len();
    let mut agents = bad.to_vec();
    agents.push(good);
    let file = data.path().join("agents.json");
    std::fs::write(&file, json!({"version": 1, "agents": agents}).to_string()).unwrap();
    let added = Added::open(data.path().to_owned(), nowhere());
    assert_eq!(ids(&added), ["tool"]);
    // They stay in the file: nothing is lost by a Ghost that does not understand it.
    put(&added, own("own-mine", "Mine", "mine"));
    let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    assert_eq!(saved["agents"].as_array().unwrap().len(), count + 2);
}

#[tokio::test]
async fn two_ghosts_change_one_file_in_turn() {
    let data = tempfile::tempdir().unwrap();
    let one = Added::open(data.path().to_owned(), nowhere());
    let two = Added::open(data.path().to_owned(), nowhere());
    std::thread::scope(|scope| {
        for (added, name) in [(&one, "a"), (&two, "b")] {
            scope.spawn(move || {
                for number in 0..10 {
                    let id = format!("own-{name}{number}");
                    // However slow this computer is: a change that did not get its turn says so,
                    // and one that did is never lost.
                    while let Err(error) = added.change(|held| {
                        held.put(own(&id, &id, "mine"));
                        Ok(())
                    }) {
                        assert_eq!(error, BUSY);
                    }
                }
            });
        }
    });
    let after = Added::open(data.path().to_owned(), nowhere());
    assert_eq!(after.records().len(), 20, "{:?}", ids(&after));
    // A start does not wait for the other Ghost: it leaves the tidying for another time.
    let stray = after.home("nobody");
    std::fs::create_dir_all(&stray).unwrap();
    let held = alone(&data.path().join(LOCK), Duration::ZERO).unwrap();
    after.set_strays_aside();
    assert!(stray.exists());
    drop(held);
    after.set_strays_aside();
    assert!(!stray.exists());
    // More than anybody has is refused before it is written.
    let error = after
        .change(|held| {
            for number in 0..MAX_AGENTS {
                held.put(own(&format!("own-c{number}"), "c", "mine"));
            }
            Ok(())
        })
        .unwrap_err();
    assert!(error.contains("at most"), "{error}");
    assert_eq!(after.records().len(), 20);
}

#[tokio::test]
async fn only_what_no_agent_needs_goes_at_the_next_start() {
    let data = tempfile::tempdir().unwrap();
    let added = Added::open(data.path().to_owned(), nowhere());
    let home = |path: &str| {
        let folder = data.path().join("installed").join(path);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("tool"), "a program").unwrap();
        folder
    };
    put(&added, record("tool", "2.0.0"));
    let kept = home("tool/2.0.0");
    let old = home("tool/1.0.0");
    let halfway = home("stopped/1.0.0");
    std::fs::write(data.path().join("installed/tool/2.1.0.download"), "half").unwrap();
    // An agent this Ghost does not understand keeps its folder.
    let file = data.path().join("agents.json");
    let mut saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    saved["agents"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "strange"}));
    std::fs::write(&file, saved.to_string()).unwrap();
    let strange = home("strange/1.0.0");

    added.set_strays_aside();
    assert!(kept.join("tool").is_file() && strange.join("tool").is_file());
    assert!(!old.exists() && !halfway.parent().unwrap().exists());
    assert_eq!(
        std::fs::read_dir(data.path().join("installed/tool"))
            .unwrap()
            .count(),
        1
    );
    // Set aside at once, deleted when there is time.
    let leftover = data.path().join("leftover");
    assert_eq!(std::fs::read_dir(&leftover).unwrap().count(), 3);
    added.delete_leftover();
    assert_eq!(std::fs::read_dir(&leftover).unwrap().count(), 0);

    added.set_home_aside("tool");
    assert!(!kept.exists());
    added.set_home_aside("tool");
}

#[tokio::test]
async fn an_entry_says_what_the_person_needs_and_no_value() {
    let data = tempfile::tempdir().unwrap();
    let added = Added::open(data.path().to_owned(), nowhere());
    let tool = record("tool", "1.0.0");
    assert_eq!(tool.label(), "tool acp");
    let entry = tool.entry(None);
    assert_eq!(entry.maker.as_deref(), Some("Somebody"));
    assert_eq!(
        entry.website.as_deref(),
        Some("https://github.com/somebody/something"),
        "where its code is, when it names no page"
    );
    assert_eq!((entry.size, entry.command), (Some(9), None));
    assert!(!entry.unattended);

    let mut mine = own("own-mine", "Mine", "mine");
    assert_eq!(mine.label(), "mine acp --key hidden");
    assert_eq!(mine.entry(None).variables, ["MINE"]);
    assert_eq!(mine.shown_version(), None);
    mine.answer = Some(AgentAnswer {
        version: Some("0.4.0".into()),
        ..AgentAnswer::default()
    });
    assert_eq!(mine.shown_version(), Some("0.4.0"));
    // Another command under the same name has told nothing yet, and keeps what the person chose.
    mine.unattended = true;
    let own_again = |program: &str| OwnAgent {
        id: "own-mine".into(),
        name: "Mine".into(),
        command: OwnCommand {
            program: program.into(),
            arguments: "acp --key hidden".into(),
        },
        variables: Vec::new(),
    };
    let same = Record::own(own_again("mine"), Some(&mine), 5_000);
    let other = Record::own(own_again("other"), Some(&mine), 5_000);
    assert!(same.answer.is_some() && other.answer.is_none());
    assert_eq!((other.unattended, other.added_at), (true, 2_000));
    drop(added);
}

#[test]
fn a_spec_is_made_once_for_each_thing_it_says() {
    let one = Arc::new(record("tool", "1.0.0"));
    let first = specs(&[], std::slice::from_ref(&one));
    let catalog = crate::catalog::catalog().len();
    assert_eq!(first.len(), catalog + 1, "Ghost's own first");
    let spec = first[catalog];
    assert_eq!(
        (spec.id, spec.agent, spec.name),
        ("tool", "tool", "The tool")
    );
    assert_eq!(spec.recipe, Recipe::Added);
    let newer = Arc::new(record("tool", "2.0.0"));
    assert!(std::ptr::eq(specs(&first, &[newer])[catalog], spec));
    let mut renamed = record("tool", "1.0.0");
    renamed.name = "Another".into();
    assert_eq!(specs(&first, &[Arc::new(renamed)])[catalog].name, "Another");
}

#[test]
fn a_newer_version_is_offered_from_the_same_place_only() {
    for (listed, installed, expected) in [
        ("1.0.1", "1.0.0", true),
        ("1.0.0", "1.0.1", false),
        ("1.0.0", "1.0.0", false),
        ("1.10.0", "1.9.0", true),
        ("2026.12.1", "2026.11.30", true),
        ("nightly-2", "nightly-1", true),
        ("1.0.0-rc.2", "1.0.0-rc.1", true),
    ] {
        assert_eq!(
            newer(listed, installed),
            expected,
            "{listed} after {installed}"
        );
    }
    let npm = |package: &str, version: &str| AgentOrigin::Npm {
        package: package.into(),
        version: version.into(),
    };
    let host = |host: &str| AgentOrigin::Download { host: host.into() };
    assert!(same_source(&npm("a", "1.0.0"), &npm("a", "2.0.0")));
    assert!(!same_source(&npm("a", "1.0.0"), &npm("b", "2.0.0")));
    assert!(same_source(&host("github.com"), &host("github.com")));
    assert!(!same_source(&host("github.com"), &host("evil.example")));
    assert!(!same_source(&host("github.com"), &npm("a", "1.0.0")));

    let mut of = listed("tool", "2.0.0", "https://github.com/x");
    let tool = record("tool", "1.0.0");
    assert!(next(&tool, &of).is_ok());
    of.origin = host("elsewhere.example");
    let reason = next(&tool, &of).unwrap_err();
    assert!(
        reason.starts_with("Version 2.0.0 is out and comes from another place"),
        "{reason}"
    );
    of.way = Err("Not made for Windows.".into());
    assert_eq!(
        next(&tool, &of).unwrap_err(),
        "Version 2.0.0 is out. Not made for Windows."
    );
}

fn sum(bytes: &[u8]) -> String {
    format!("{:x}", sha2::Sha256::digest(bytes))
}

fn zip(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, bytes) in files {
        zip.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

/// A `.tar.gz`; an entry without bytes is a link to the path behind the arrow.
fn tar_gz(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
        Vec::new(),
        flate2::Compression::fast(),
    ));
    for (name, bytes) in files {
        let mut header = tar::Header::new_gnu();
        header.set_mode(0o644);
        if let Some((name, target)) = name.split_once(" -> ") {
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            tar.append_link(&mut header, name, target).unwrap();
        } else {
            header.set_size(bytes.len() as u64);
            // Written by hand: the builder itself refuses a path that climbs.
            header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
            header.set_cksum();
            tar.append(&header, *bytes).unwrap();
        }
    }
    tar.into_inner().unwrap().finish().unwrap()
}

struct Tried {
    result: Result<Placed, Failed>,
    steps: Vec<AddStep>,
    home: PathBuf,
    _data: tempfile::TempDir,
}

/// Puts one file in place from a server of this computer. `stop` ends it at that many bytes.
async fn fetch(path: &str, file: Vec<u8>, way: Way, stop: Option<u64>) -> Tried {
    let data = tempfile::tempdir().unwrap();
    let served = path.to_owned();
    let server = Server::start(move |asked| (asked == served).then(|| file.clone())).await;
    let way = match way.from {
        From::Download {
            sha256,
            kind,
            program,
            ..
        } => Way {
            from: From::Download {
                url: format!("{}{path}", server.address),
                sha256,
                kind,
                program,
            },
            ..way
        },
        _ => way,
    };
    let home = data.path().join("installed/tool");
    let sender = watch::Sender::new(false);
    let mut receiver = sender.subscribe();
    let steps = Mutex::new(Vec::new());
    let result = place(
        &Job {
            way: &way,
            home: home.clone(),
            version: "1.0.0".into(),
            web: &Web::loopback().unwrap(),
            env: Arc::new(ghost_process::ResolvedEnv {
                vars: EnvMap::new(),
                source: ghost_process::EnvSource::Fallback {
                    reason: "test".into(),
                },
                warnings: Vec::new(),
                resolved_at_ms: 0,
            }),
            registry: &ghost_process::LeftoverRegistry::disabled(),
        },
        &|step| {
            if let (AddStep::Downloading { received, .. }, Some(at)) = (&step, stop)
                && *received >= at
            {
                sender.send_replace(true);
            }
            lock(&steps).push(step);
        },
        &mut receiver,
    )
    .await;
    Tried {
        result,
        steps: steps.into_inner().unwrap(),
        home,
        _data: data,
    }
}

fn way(kind: Kind, program: &str, sha256: String) -> Way {
    Way {
        from: From::Download {
            url: String::new(),
            sha256,
            kind,
            program: program.into(),
        },
        args: Vec::new(),
        env: Vec::new(),
    }
}

#[tokio::test]
async fn a_file_that_matches_its_checksum_is_unpacked_into_its_own_folder() {
    let program: &[u8] = b"a program";
    for (path, kind, file, named) in [
        (
            "/tool.zip",
            Kind::Zip,
            zip(&[
                ("tool-1/bin/tool", program),
                ("tool-1/README.md", b"read me"),
            ]),
            "tool-1/bin/tool",
        ),
        (
            "/tool.tar.gz",
            Kind::TarGz,
            tar_gz(&[("./bin/tool", program), ("bin/read.me", b"read me")]),
            "bin/tool",
        ),
        ("/tool", Kind::Program, program.to_vec(), "tool"),
    ] {
        let whole = file.len() as u64;
        let tried = fetch(path, file.clone(), way(kind, named, sum(&file)), None).await;
        let placed = tried.result.unwrap();
        assert_eq!(
            placed.program,
            Program {
                folder: "1.0.0".into(),
                file: named.into(),
                node: false,
            },
            "{path}"
        );
        let there = tried.home.join("1.0.0").join(named);
        assert_eq!(std::fs::read(&there).unwrap(), program, "{path}");
        assert_eq!(
            placed.size,
            if kind == Kind::Program { 9 } else { 16 },
            "{path}"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&there).unwrap().permissions().mode();
            assert_eq!(mode & 0o111, 0o100, "{path}: only for its owner");
        }
        // The packed file is gone, and the steps were said.
        assert_eq!(std::fs::read_dir(&tried.home).unwrap().count(), 1, "{path}");
        assert_eq!(
            tried.steps.first(),
            Some(&AddStep::Downloading {
                received: 0,
                total: None
            })
        );
        assert!(tried.steps.contains(&AddStep::Downloading {
            received: whole,
            total: Some(whole)
        }));
        assert_eq!(tried.steps.last(), Some(&AddStep::Installing));
    }
}

#[tokio::test]
async fn whatever_is_wrong_with_a_file_nothing_of_it_stays() {
    let program: &[u8] = b"a program";
    let zipped = zip(&[("tool", program)]);
    let climbs = tar_gz(&[("tool", program), ("../../outside", b"x")]);
    let leads_out = tar_gz(&[("tool -> ../../../outside", b"")]);
    let folder = zip(&[("tool/inside", program)]);
    for (what, kind, file, sha256, named, said) in [
        (
            "another file than the one the list names",
            Kind::Zip,
            zipped.clone(),
            "0".repeat(64),
            "tool",
            "does not match the checksum",
        ),
        (
            "a path that climbs out",
            Kind::TarGz,
            climbs.clone(),
            sum(&climbs),
            "tool",
            "Nothing was added.",
        ),
        (
            "a link that leads out",
            Kind::TarGz,
            leads_out.clone(),
            sum(&leads_out),
            "tool",
            "Nothing was added.",
        ),
        (
            "no program of that name",
            Kind::Zip,
            zipped.clone(),
            sum(&zipped),
            "other",
            "does not hold the program",
        ),
        (
            "a folder where the program should be",
            Kind::Zip,
            folder.clone(),
            sum(&folder),
            "tool",
            "does not hold the program",
        ),
        (
            "not an archive at all",
            Kind::Zip,
            program.to_vec(),
            sum(program),
            "tool",
            "Nothing was added.",
        ),
    ] {
        let tried = fetch("/tool", file, way(kind, named, sha256), None).await;
        let Err(Failed::Because(reason)) = tried.result else {
            panic!("{what}: {:?}", tried.result);
        };
        assert!(reason.contains(said), "{what}: {reason}");
        assert_eq!(
            std::fs::read_dir(&tried.home).unwrap().count(),
            0,
            "{what}: its folder is empty again"
        );
        let outside = tried.home.parent().unwrap().parent().unwrap();
        assert!(!outside.join("outside").exists(), "{what}");
        assert!(!tried.home.join("outside").exists(), "{what}");
    }
    // A file that is not there.
    let tried = fetch(
        "/elsewhere",
        Vec::new(),
        way(Kind::Zip, "tool", sum(b"")),
        None,
    )
    .await;
    assert!(matches!(tried.result, Err(Failed::Because(_))));
}

#[tokio::test]
async fn a_person_can_stop_a_download_and_nothing_stays() {
    let file = vec![7u8; 6 * 1024 * 1024];
    let tried = fetch(
        "/tool",
        file.clone(),
        way(Kind::Program, "tool", sum(&file)),
        Some(256 * 1024),
    )
    .await;
    assert_eq!(tried.result, Err(Failed::Stopped));
    assert_eq!(std::fs::read_dir(&tried.home).unwrap().count(), 0);
}

#[test]
fn a_packages_program_is_the_one_npx_would_run() {
    let scratch = tempfile::tempdir().unwrap();
    let mut number = 0;
    let mut chosen = |bin: Value, files: &[(&str, &str)], package: &str, windows: bool| {
        number += 1;
        let folder = scratch.path().join(number.to_string());
        let root = folder.join("node_modules").join(package);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("package.json"),
            json!({"name": package, "version": "1.2.3", "bin": bin}).to_string(),
        )
        .unwrap();
        for (name, text) in files {
            let file = root.join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        place::npm_program(&folder, package, "1.2.3", windows)
    };
    let script = "#!/usr/bin/env node\n";
    assert_eq!(
        chosen(json!("./cli.js"), &[("cli.js", "")], "tool", true),
        Ok(("node_modules/tool/cli.js".into(), true))
    );
    // Two names for one program; the one named as the package; a script without an ending.
    assert_eq!(
        chosen(
            json!({"a": "dist/x.mjs", "b": "dist/x.mjs"}),
            &[("dist/x.mjs", "")],
            "@maker/tool",
            true
        ),
        Ok(("node_modules/@maker/tool/dist/x.mjs".into(), true))
    );
    assert_eq!(
        chosen(
            json!({"helper": "helper.js", "tool": "bin/tool"}),
            &[("helper.js", ""), ("bin/tool", script)],
            "@maker/tool",
            true
        ),
        Ok(("node_modules/@maker/tool/bin/tool".into(), true))
    );
    assert_eq!(
        chosen(json!("tool.exe"), &[("tool.exe", "MZ")], "tool", true),
        Ok(("node_modules/tool/tool.exe".into(), false))
    );
    assert_eq!(
        chosen(json!("tool"), &[("tool", "#!/bin/sh\n")], "tool", false),
        Ok(("node_modules/tool/tool".into(), false))
    );
    for (what, bin, files, windows) in [
        (
            "two programs of other names",
            json!({"a": "a.js", "b": "b.js"}),
            &[("a.js", ""), ("b.js", "")][..],
            true,
        ),
        ("none", Value::Null, &[], true),
        ("one outside", json!("../../../outside.js"), &[], true),
        ("one that is missing", json!("gone.js"), &[], true),
        (
            "a shell script on Windows",
            json!("tool"),
            &[("tool", "#!/bin/sh\n")],
            true,
        ),
    ] {
        assert!(chosen(bin, files, "tool", windows).is_err(), "{what}");
    }
    // npm put another version there than the one that was asked for.
    let folder = scratch.path().join("1");
    let other = place::npm_program(&folder, "tool", "1.2.4", true).unwrap_err();
    assert!(other.contains("1.2.3"), "{other}");
    assert!(place::npm_program(&folder, "tool", "1.2.3+build.5", true).is_ok());
}

#[test]
fn a_python_packages_program_has_its_name_or_is_the_only_one() {
    let scratch = tempfile::tempdir().unwrap();
    let bin = scratch.path().join("bin");
    let ending = std::env::consts::EXE_SUFFIX;
    let chosen = |package: &str| place::python_program(scratch.path(), package, cfg!(windows));
    assert!(chosen("tool").is_err());
    program(&bin, "agent");
    assert_eq!(chosen("tool"), Ok((format!("bin/agent{ending}"), false)));
    program(&bin, "tool");
    assert_eq!(chosen("tool"), Ok((format!("bin/tool{ending}"), false)));
    assert!(
        chosen("other").is_err(),
        "two programs, and neither has its name"
    );
}

#[tokio::test]
async fn an_offer_is_open_added_or_closed_with_a_reason() {
    use crate::detect::offered;
    let data = tempfile::tempdir().unwrap();
    let server = Server::start(|_| None).await;
    let added = Added::open(data.path().to_owned(), sources(&server));
    let mut of = listed("tool", "1.0.0", "https://github.com/x");
    assert_eq!(offered(&added, &of, false).offer, Offer::Open);
    of.way = Err("Not made for Windows.".into());
    assert!(
        matches!(offered(&added, &of, true).offer, Offer::Closed { reason } if reason == "Not made for Windows.")
    );
    of.way = Ok(Way {
        from: From::Python {
            package: "tool".into(),
            version: "1.0.0".into(),
        },
        args: Vec::new(),
        env: Vec::new(),
    });
    assert!(
        matches!(offered(&added, &of, false).offer, Offer::Closed { reason } if reason.contains("uv"))
    );
    assert_eq!(offered(&added, &of, true).offer, Offer::Open);
    put(&added, record("tool", "1.0.0"));
    assert_eq!(offered(&added, &of, false).offer, Offer::Added);
}
