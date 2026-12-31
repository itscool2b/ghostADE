//! Linux lifecycle and refusal coverage using a disposable home and a loopback-only relay.
#![cfg(all(target_os = "linux", debug_assertions))]

use std::{
    fs,
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

use rustix::process::{Pid, Signal, geteuid, kill_process};

fn invoke(home: &Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_ghost-serve"));
    cmd.env_clear()
        .env("HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .env("SHELL", "/bin/sh")
        .env("GHOST_SERVE_TEST_PORT", "1")
        .arg("serve");
    if geteuid().is_root() {
        cmd.arg("--allow-root");
    }
    cmd
}

#[test]
fn updates_require_an_installed_copy_and_a_local_choice() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let refused = invoke(h).arg("update").output().unwrap();
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("installer"));
    let unit = h.join(".config/systemd/user/ghost.service");
    let mut enable = invoke(h);
    enable.args(["--install", "--auto-update"]);
    if geteuid().is_root() {
        assert!(!enable.output().unwrap().status.success());
        return;
    }
    assert!(enable.output().unwrap().status.success());
    assert!(
        fs::read_to_string(&unit)
            .unwrap()
            .contains("serve --auto-update")
    );
    assert!(
        invoke(h)
            .arg("--uninstall")
            .output()
            .unwrap()
            .status
            .success()
    );
    assert!(!unit.exists());
}

struct Server(Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn wait(mut check: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(30);
    while !check() {
        assert!(Instant::now() < until, "server did not settle");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn an_isolated_service_runs_once_per_owner_refuses_a_piped_key_and_stops_cleanly() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    let project = home.join("project");
    fs::create_dir(&project).unwrap();
    let root = home.join(".local/share/ghost-serve");
    let socket = root.join("control.sock");
    for signal in [Signal::TERM, Signal::INT] {
        let mut server = Server(
            invoke(home)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .spawn()
                .unwrap(),
        );
        wait(|| socket.exists());
        let status = invoke(home).arg("status").output().unwrap();
        assert!(status.status.success());
        assert!(String::from_utf8_lossy(&status.stdout).contains("0 paired devices"));
        assert!(!invoke(home).output().unwrap().status.success());
        let blocked = invoke(home).arg("pair").output().unwrap();
        assert!(!blocked.status.success());
        assert!(blocked.stdout.is_empty());
        assert!(
            !invoke(home)
                .arg("add")
                .arg(home)
                .output()
                .unwrap()
                .status
                .success()
        );
        if signal == Signal::TERM {
            assert!(
                invoke(home)
                    .arg("add")
                    .arg(&project)
                    .output()
                    .unwrap()
                    .status
                    .success()
            );
        }
        kill_process(Pid::from_child(&server.0), signal).unwrap();
        wait(|| server.0.try_wait().unwrap().is_some());
        assert!(server.0.wait().unwrap().success());
        assert!(!socket.exists());
        assert!(root.join("profiles/local/aura.db").is_file());
    }
}

/// No relay or account participates in this check. Requests go through the same executable,
/// private link and loopback channel a local assistant uses.
#[test]
fn local_mcp_reads_and_refuses_changes_until_the_owner_revokes_access() {
    use serde_json::{Value, json};
    use std::{
        io::{BufRead, BufReader, Write},
        os::unix::fs::PermissionsExt,
        sync::mpsc,
    };

    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    let _server = Server(
        invoke(home)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let root = home.join(".local/share/ghost-serve");
    wait(|| root.join("door.json").is_file() && root.join("control.sock").exists());
    let made = invoke(home)
        .args(["local-bot", "assistant", "--read-only"])
        .output()
        .unwrap();
    assert!(made.status.success());
    let path = Path::new(std::str::from_utf8(&made.stdout).unwrap().trim());
    assert!(path.starts_with(home.join(".local/share/ghost-serve/links")));
    assert_eq!(
        fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o600
    );

    let mut helper = Server(
        invoke(home)
            .args(["--ghost-bot-helper", "--link-file"])
            .arg(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut input = helper.0.stdin.take().unwrap();
    let output = helper.0.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut id = 0;
    let mut ask = |method: &str, mut params: Value| {
        id += 1;
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {}
        });
        let message = json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params});
        writeln!(input, "{message}").unwrap();
        let line = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        let answer: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(answer["id"], id);
        answer
    };
    let discovery = ask("server/discover", json!({}));
    assert!(
        discovery["result"]["supportedVersions"]
            .as_array()
            .unwrap()
            .contains(&json!("2026-07-28"))
    );
    let listing = ask("tools/list", json!({}));
    let tools = listing["result"]["tools"].as_array().unwrap();
    assert!(tools.iter().any(|tool| tool["name"] == "inbox"));
    assert!(!tools.iter().any(|tool| tool["name"] == "send"));

    let skills = ask("skills/list", json!({}));
    let skill = &skills["result"]["skills"][0];
    let requested = json!({"uri":skill["uri"]});
    let details = ask("skills/get", requested.clone());
    assert_eq!(details["result"]["skill"]["uri"], skill["uri"]);
    let body = ask("resources/read", requested);
    let text = body["result"]["contents"][0]["text"].as_str().unwrap();
    assert_eq!(
        text.len(),
        skill["resources"][0]["size"].as_u64().unwrap() as usize
    );
    let inbox = json!({"name":"inbox","arguments":{}});
    assert_eq!(ask("tools/call", inbox.clone())["result"]["isError"], false);
    assert_eq!(
        ask("tools/call", json!({"name":"send","arguments":{}}))["error"]["code"],
        -32602
    );
    assert!(
        invoke(home)
            .arg("unlink")
            .arg(path.file_stem().unwrap())
            .output()
            .unwrap()
            .status
            .success()
    );
    assert!(!path.exists());
    assert_eq!(ask("tools/call", inbox)["error"]["code"], -32603);
}
