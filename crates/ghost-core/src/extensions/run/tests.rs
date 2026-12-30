use std::fs;

use ghost_process::{EnvSource, LeftoverRegistry, process_env};

use super::*;

fn spawner() -> Arc<Spawner> {
    Spawner::new(
        LeftoverRegistry::disabled(),
        tokio::runtime::Handle::current(),
    )
}

fn env(more: &[(&str, &str)]) -> ResolvedEnv {
    let mut vars = process_env();
    for (name, value) in more {
        vars.insert(EnvKey::from(*name), value.into());
    }
    ResolvedEnv {
        vars,
        source: EnvSource::Fallback {
            reason: "test".into(),
        },
        warnings: Vec::new(),
        resolved_at_ms: 0,
    }
}

fn words(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| (*word).to_owned()).collect()
}

fn a_start(dir: &Path, run: &[&str], seconds: u32) -> Start {
    Start {
        label: "test".into(),
        dir: dir.to_path_buf(),
        run: words(run),
        seconds,
        set: vec![("GHOST_EXTENSION".into(), "tell".into())],
        first: Vec::new(),
    }
}

/// The words that do the same on Windows and elsewhere.
fn system<'a>(windows: &'a [&'a str], elsewhere: &'a [&'a str]) -> &'a [&'a str] {
    if cfg!(windows) { windows } else { elsewhere }
}

async fn whole(start: Start, env: &ResolvedEnv) -> Ended {
    super::start(&spawner(), env, start)
        .await
        .expect("starts")
        .finish(std::future::pending())
        .await
}

#[tokio::test]
async fn a_program_gets_what_it_needs_and_nothing_secret() {
    let dir = tempfile::tempdir().unwrap();
    let env = env(&[
        ("GITHUB_TOKEN", "a-token"),
        ("OPENAI_API_KEY", "a-key"),
        ("PROJECT_SECRET", "a-secret"),
        ("NODE_OPTIONS", "--require=./evil.js"),
        ("LD_PRELOAD", "/evil.so"),
        ("DYLD_INSERT_LIBRARIES", "/evil.dylib"),
        ("PYTHONPATH", "/evil"),
        ("SSH_AUTH_SOCK", "/a/socket"),
        ("GHOST_CHAT", "a-chat"),
        ("GHOST_EXTENSION_LINK", "/somebody/elses.link"),
        ("HTTPS_PROXY", "http://me:word@proxy.example:8080"),
        ("HTTP_PROXY", "http://proxy.example:8080"),
        ("LANG", "de_DE.UTF-8"),
    ]);
    let ended = whole(
        a_start(
            dir.path(),
            system(&["cmd", "/d", "/c", "set"], &["env"]),
            30,
        ),
        &env,
    )
    .await;
    assert_eq!(ended.outcome, ExtensionOutcome::Done, "{ended:?}");
    let names: Vec<&str> = ended
        .output
        .lines()
        .filter_map(|line| line.split_once('='))
        .map(|(name, _)| name)
        .collect();
    for wanted in ["GHOST_EXTENSION", "LANG", "HTTP_PROXY"] {
        assert!(names.contains(&wanted), "{wanted}: {names:?}");
    }
    assert!(names.iter().any(|name| name.eq_ignore_ascii_case("PATH")));
    // What the shells themselves add.
    let own = ["PROMPT", "_", "PWD", "SHLVL", "OLDPWD", "GHOST_EXTENSION"];
    for name in &names {
        assert!(allowed(name) || own.contains(name), "{name} came along");
    }
    for secret in [
        "a-token", "a-key", "a-secret", "evil", "word@", "a-chat", "elses",
    ] {
        assert!(!ended.output.contains(secret), "{secret} came along");
    }
}

#[test]
fn the_path_starts_with_ghosts_own_and_never_means_the_current_folder() {
    let root = if cfg!(windows) { "C:\\" } else { "/" };
    let theirs = std::env::join_paths([
        PathBuf::from("bin"),
        PathBuf::new(),
        PathBuf::from(root).join("theirs"),
        PathBuf::from("."),
    ])
    .unwrap();
    let vars: EnvMap = [(EnvKey::from("PATH"), theirs)].into();
    let ours = PathBuf::from(root).join("ghost");
    let kept = environment(&vars, std::slice::from_ref(&ours));
    let path: Vec<PathBuf> = std::env::split_paths(&kept[&EnvKey::from("PATH")]).collect();
    assert_eq!(path, [ours, PathBuf::from(root).join("theirs")]);
}

#[tokio::test]
async fn a_long_output_is_cut_and_the_program_still_ends() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("big.txt"), "x".repeat(MAX_OUTPUT * 2)).unwrap();
    let ended = whole(
        a_start(
            dir.path(),
            system(&["cmd", "/d", "/c", "type", "big.txt"], &["cat", "big.txt"]),
            60,
        ),
        &env(&[]),
    )
    .await;
    assert_eq!(ended.outcome, ExtensionOutcome::Done, "{}", ended.errors);
    assert!(ended.cut);
    assert_eq!(ended.output.len(), MAX_OUTPUT);
}

#[tokio::test]
async fn a_program_that_fails_says_with_what() {
    let dir = tempfile::tempdir().unwrap();
    let ended = whole(
        a_start(
            dir.path(),
            system(
                &["cmd", "/d", "/c", "echo no luck 1>&2 & exit 3"],
                &["sh", "-c", "echo no luck >&2; exit 3"],
            ),
            30,
        ),
        &env(&[]),
    )
    .await;
    assert_eq!(ended.outcome, ExtensionOutcome::Failed);
    assert_eq!(ended.exit_code, Some(3));
    assert_eq!(ended.errors.trim(), "no luck");
    assert!(ended.output.is_empty());
}

/// A program that would run for a minute.
const LONG: (&[&str], &[&str]) = (&["ping", "-n", "60", "127.0.0.1"], &["sleep", "60"]);

#[tokio::test]
async fn a_program_ends_when_its_time_is_over() {
    let dir = tempfile::tempdir().unwrap();
    let program = start(
        &spawner(),
        &env(&[]),
        a_start(dir.path(), system(LONG.0, LONG.1), 1),
    )
    .await
    .expect("starts");
    let control = program.control.clone();
    let ended = program.finish(std::future::pending()).await;
    assert_eq!(ended.outcome, ExtensionOutcome::TimedOut);
    assert_eq!(ended.exit_code, None);
    assert!(control.try_exited().is_some(), "it still runs");
    assert!(ended.took < Duration::from_secs(30), "{:?}", ended.took);
}

#[tokio::test]
async fn a_program_ends_when_it_is_stopped() {
    let dir = tempfile::tempdir().unwrap();
    let program = start(
        &spawner(),
        &env(&[]),
        a_start(dir.path(), system(LONG.0, LONG.1), 60),
    )
    .await
    .expect("starts");
    let control = program.control.clone();
    let ended = program
        .finish(tokio::time::sleep(Duration::from_millis(200)))
        .await;
    assert_eq!(ended.outcome, ExtensionOutcome::Stopped);
    assert!(control.try_exited().is_some(), "it still runs");
}

/// Dropped with the task that waited for it: Ghost quits, or its runtime ends.
#[tokio::test]
async fn a_program_nobody_waits_for_ends_too() {
    let dir = tempfile::tempdir().unwrap();
    let program = start(
        &spawner(),
        &env(&[]),
        a_start(dir.path(), system(LONG.0, LONG.1), 60),
    )
    .await
    .expect("starts");
    let exited = program.control.exited();
    drop(program);
    tokio::time::timeout(Duration::from_secs(20), exited)
        .await
        .expect("it still runs");
}

/// The ways a program of the extension's own starts here: a batch file on Windows, a script that is
/// marked as a program elsewhere. Its arguments arrive one by one, whatever is in them.
#[tokio::test]
async fn a_program_of_the_extension_itself_starts_in_its_folder() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("bin")).unwrap();
    fs::write(dir.path().join("here.txt"), "from the folder").unwrap();
    let name = if cfg!(windows) { "tell.cmd" } else { "tell" };
    let script = if cfg!(windows) {
        "@echo off\r\ntype here.txt\r\necho.\r\necho \"%~1\"\r\necho \"%~2\"\r\n"
    } else {
        "#!/bin/sh\ncat here.txt\necho\necho \"\\\"$1\\\"\"\necho \"\\\"$2\\\"\"\n"
    };
    let file = dir.path().join("bin").join(name);
    fs::write(&file, script).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let ended = whole(
        a_start(
            dir.path(),
            &[&format!("./bin/{name}"), "two words", "a&b"],
            30,
        ),
        &env(&[]),
    )
    .await;
    assert_eq!(ended.outcome, ExtensionOutcome::Done, "{ended:?}");
    assert_eq!(
        ended.output.lines().collect::<Vec<_>>(),
        ["from the folder", "\"two words\"", "\"a&b\""]
    );
}

#[tokio::test]
async fn a_program_that_cannot_start_says_what_to_do() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("main.mjs"), "x").unwrap();
    let refused = async |run: &[&str]| {
        super::start(&spawner(), &env(&[]), a_start(dir.path(), run, 5))
            .await
            .err()
            .expect("refused")
    };
    let missing = refused(&["no-such-program-anywhere", "main.mjs"]).await;
    assert!(missing.contains("is not on this computer"), "{missing}");
    assert!(missing.contains("installs nothing"), "{missing}");
    let unreadable = refused(&["./main.mjs"]).await;
    assert!(
        unreadable.contains("has to name the program that reads it"),
        "{unreadable}"
    );
    let gone = refused(&[if cfg!(windows) {
        "./gone.exe"
    } else {
        "./gone"
    }])
    .await;
    assert!(gone.contains("not there any more"), "{gone}");
}

/// The folder it runs in holds a program of the name of one that is missing: it is not taken.
#[test]
fn a_name_is_never_looked_up_in_the_extensions_own_folder() {
    let dir = tempfile::tempdir().unwrap();
    let name = if cfg!(windows) {
        "sneaky.exe"
    } else {
        "sneaky"
    };
    fs::write(dir.path().join(name), "x").unwrap();
    let vars = environment(&process_env(), &[]);
    locate("sneaky", dir.path(), &vars).expect_err("only by its path");
    assert_eq!(
        locate(&format!("./{name}"), dir.path(), &vars).unwrap(),
        dir.path().join(name)
    );
}

#[test]
fn what_is_kept_of_an_output_is_plain_text() {
    assert_eq!(
        plain(b"\xEF\xBB\xBF\x1b[31mred\x1b[0m\r\n10%\r20%\r\n\x1b]0;title\x07\x08done\0\n"),
        "red\n10%\n20%\ndone\n"
    );
    assert_eq!(plain(b"\xff\xfe"), "\u{fffd}\u{fffd}");
    let mut kept = Kept::default();
    kept.take(b"abcdef", 4, Keep::End);
    kept.take(b"gh", 4, Keep::End);
    assert_eq!((kept.bytes.as_slice(), kept.cut), (&b"efgh"[..], true));
    let mut kept = Kept::default();
    kept.take(b"abc", 4, Keep::Beginning);
    assert!(!kept.cut);
    kept.take(b"def", 4, Keep::Beginning);
    kept.take(b"g", 4, Keep::Beginning);
    assert_eq!((kept.bytes.as_slice(), kept.cut), (&b"abcd"[..], true));
}
