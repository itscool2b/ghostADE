//! Claude Code as an asker: the lock of a side chat (docs/side-chat.md).
//!
//! It is made of Claude Code's own switches. `--restricted` (since 2.1.248, below Ghost's floor)
//! takes out every tool that runs something or goes online, keeps the reading ones inside the
//! chat's folders, and ignores the settings files, and with them their hooks and permission rules.
//! `--tools` names the only three that are left. `--strict-mcp-config` keeps every MCP server out,
//! `--disable-slash-commands` every skill and command, and in `dontAsk` nothing is asked: what is
//! not allowed is refused. The session is not saved, so an asker leaves nothing in Claude Code's
//! own list, and it keeps no memories.
//!
//! That is what it is asked for. What counts is what it says ([`Lock`]): before every answer Claude
//! Code names the tools, the servers and the mode the session has (`system/init`), and until that
//! names the lock and nothing more, nothing of an answer is taken in. A Claude Code that reads one of
//! these words differently one day, or says nothing, is stopped instead.
//!
//! An asker that only answers (`NativeStartOptions::no_tools`) has the same lock without the three
//! tools: it is asked for none and must name none.

use ghost_process::LaunchSpec;
use serde_json::Value;

/// The tools an asker has. They read.
pub(super) const TOOLS: [&str; 3] = ["Read", "Grep", "Glob"];
/// The permission mode it runs in: whatever is not allowed is refused without a question.
pub(super) const MODE: &str = "dontAsk";

/// The tools this asker may name.
fn tools(no_tools: bool) -> &'static [&'static str] {
    if no_tools { &[] } else { &TOOLS }
}

/// The arguments and variables that make this start an asker's.
pub(super) fn lock(launch: &mut LaunchSpec, no_tools: bool) {
    launch.args.extend([
        "--permission-mode".into(),
        MODE.into(),
        "--restricted".into(),
        format!("--tools={}", tools(no_tools).join(",")).into(),
        "--strict-mcp-config".into(),
        "--disable-slash-commands".into(),
        "--no-session-persistence".into(),
    ]);
    const NO_MEMORY: &str = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";
    launch.set_env.retain(|(key, _)| key != NO_MEMORY);
    launch.set_env.push((NO_MEMORY.into(), "1".into()));
}

/// What to do with something Claude Code says.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Said {
    Take,
    /// Nothing Ghost knows, before the lock was proven: not looked at.
    Leave,
    /// The lock does not hold, or it answered without saying that it does.
    Stop(String),
}

/// What the session has proven of its lock, for the question in hand. It is closed at the start and
/// after every result, and only a good `system/init` opens it.
#[derive(Debug, Default)]
pub(super) struct Lock {
    open: bool,
    no_tools: bool,
}

impl Lock {
    pub(super) fn of(no_tools: bool) -> Lock {
        Lock {
            open: false,
            no_tools,
        }
    }

    pub(super) fn says(&mut self, frame: &Value) -> Said {
        if !frame["parent_tool_use_id"].is_null() {
            return Said::Stop("it started another agent".into());
        }
        match frame["type"].as_str() {
            Some("system") => match fault(frame, tools(self.no_tools)) {
                Some(fault) => return Said::Stop(fault),
                None if frame["subtype"] == "init" => self.open = true,
                None => {}
            },
            // Nothing of an answer is in these.
            Some("command_lifecycle" | "rate_limit_event" | "auth_status" | "keep_alive") => {}
            Some(
                "assistant" | "user" | "stream_event" | "result" | "tool_progress"
                | "tool_use_summary",
            ) if !self.open => {
                return Said::Stop("it answered without saying which tools it has".into());
            }
            _ if !self.open => return Said::Leave,
            Some("result") => self.open = false,
            _ => {}
        }
        Said::Take
    }
}

/// What a permission mode says against the lock. Nothing changes the mode it was started in.
pub(super) fn mode_fault(mode: &str) -> Option<String> {
    (mode != MODE).then(|| format!("it runs in the mode {mode}"))
}

/// What in a session's own `system/init` or `system/status` is not the lock, or `None` when it
/// holds: only tools of `may`, no server, and the mode. What it leaves out counts as not locked. A status names
/// the mode only when it changed.
fn fault(frame: &Value, may: &[&str]) -> Option<String> {
    let mode = frame["permissionMode"].as_str();
    if let Some(fault) = mode.and_then(mode_fault) {
        return Some(fault);
    }
    if frame["subtype"] != "init" {
        return None;
    }
    if mode.is_none() {
        return Some("it did not say which mode it runs in".into());
    }
    let named = |list: &[Value], known: &[&str]| {
        list.iter()
            .map(|entry| entry.as_str().or_else(|| entry["name"].as_str()))
            .find(|name| !name.is_some_and(|name| known.contains(&name)))
            .map(|name| name.unwrap_or("without a name").to_owned())
    };
    let Some(tools) = frame["tools"].as_array() else {
        return Some("it did not say which tools it has".into());
    };
    if let Some(tool) = named(tools, may) {
        return Some(format!("it has the tool {tool}"));
    }
    let Some(servers) = frame["mcp_servers"].as_array() else {
        return Some("it did not say which servers it loaded".into());
    };
    named(servers, &[]).map(|server| format!("it loaded the MCP server {server}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// As Claude Code 2.1.358 says it, in its own order.
    fn init() -> Value {
        json!({"type":"system","subtype":"init","tools":["Glob","Grep","Read"],"mcp_servers":[],"permissionMode":"dontAsk"})
    }

    fn stopped(lock: &mut Lock, frame: &Value) -> String {
        match lock.says(frame) {
            Said::Stop(fault) => fault,
            said => panic!("{frame}: {said:?}"),
        }
    }

    #[test]
    fn only_the_whole_lock_opens_it() {
        let mut fewer = init();
        fewer["tools"] = json!(["Read"]);
        for good in [init(), fewer] {
            let mut lock = Lock::default();
            assert_eq!(lock.says(&good), Said::Take, "{good}");
            assert!(lock.open);
        }
        for (key, value, says) in [
            ("tools", json!(["Read", "Write"]), "the tool Write"),
            ("tools", json!(["Read", "Bash"]), "the tool Bash"),
            ("tools", json!(["Read", "mcp__own__put"]), "mcp__own__put"),
            ("tools", json!(["Read", 7]), "without a name"),
            ("tools", Value::Null, "which tools"),
            ("tools", json!("Read"), "which tools"),
            (
                "mcp_servers",
                json!([{"name":"own","status":"connected"}]),
                "the MCP server own",
            ),
            (
                "mcp_servers",
                json!([{"name":"own","status":"disabled"}]),
                "the MCP server own",
            ),
            ("mcp_servers", json!([{}]), "without a name"),
            ("mcp_servers", Value::Null, "which servers"),
            ("permissionMode", json!("acceptEdits"), "acceptEdits"),
            (
                "permissionMode",
                json!("bypassPermissions"),
                "bypassPermissions",
            ),
            ("permissionMode", json!("default"), "the mode default"),
            (
                "permissionMode",
                json!("a mode of tomorrow"),
                "a mode of tomorrow",
            ),
            ("permissionMode", Value::Null, "which mode"),
        ] {
            let mut frame = init();
            frame[key] = value;
            let mut lock = Lock::default();
            let fault = stopped(&mut lock, &frame);
            assert!(fault.contains(says), "{frame}: {fault}");
            assert!(!lock.open, "{frame}");
        }
    }

    #[test]
    fn nothing_of_an_answer_is_taken_before_the_lock_is_proven_for_it() {
        let answers = [
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"x"}]}}),
            json!({"type":"stream_event","event":{"type":"message_start"}}),
            json!({"type":"user","message":{"content":[{"type":"tool_result"}]}}),
            json!({"type":"result","subtype":"success"}),
            json!({"type":"tool_progress","tool_name":"Bash"}),
        ];
        for answer in &answers {
            let mut lock = Lock::default();
            // What Claude Code says before it: none of these stands for the proof.
            for before in [
                json!({"type":"system","subtype":"session_state_changed","state":"running"}),
                json!({"type":"command_lifecycle","state":"started"}),
                json!({"type":"system","subtype":"status","permissionMode":"dontAsk"}),
                json!({"type":"rate_limit_event"}),
            ] {
                assert_eq!(lock.says(&before), Said::Take, "{before}");
            }
            assert!(
                stopped(&mut lock, answer).contains("without saying"),
                "{answer}"
            );
            let mut lock = Lock::default();
            assert_eq!(lock.says(&init()), Said::Take);
            assert_eq!(lock.says(answer), Said::Take, "{answer}");
        }
        // A result ends the question, and the next one needs the proof again.
        let mut lock = Lock::default();
        lock.says(&init());
        lock.says(&answers[3]);
        assert!(stopped(&mut lock, &answers[0]).contains("without saying"));
        // What Ghost does not know is not looked at before the proof.
        let news = json!({"type":"something_new","text":"x"});
        assert_eq!(Lock::default().says(&news), Said::Leave);
    }

    #[test]
    fn a_lock_that_opens_up_later_is_stopped() {
        for (frame, says) in [
            (
                json!({"type":"system","subtype":"status","permissionMode":"acceptEdits"}),
                "acceptEdits",
            ),
            (
                json!({"type":"system","subtype":"init","tools":["Read","Edit"],"mcp_servers":[],"permissionMode":"dontAsk"}),
                "the tool Edit",
            ),
            (
                json!({"type":"assistant","parent_tool_use_id":"toolu_1"}),
                "another agent",
            ),
        ] {
            let mut lock = Lock::default();
            lock.says(&init());
            assert!(stopped(&mut lock, &frame).contains(says), "{frame}");
        }
    }
}
