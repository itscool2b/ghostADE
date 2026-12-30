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
