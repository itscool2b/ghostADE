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
//! What the session then says it loaded ([`fault`]) must be that and nothing more. A Claude Code
//! that reads one of these words differently one day is stopped before its first answer.

use ghost_process::LaunchSpec;
use serde_json::Value;

/// The tools an asker has. They read.
pub(super) const TOOLS: [&str; 3] = ["Read", "Grep", "Glob"];
/// The permission mode it runs in: whatever is not allowed is refused without a question.
pub(super) const MODE: &str = "dontAsk";

/// The arguments and variables that make this start an asker's.
pub(super) fn lock(launch: &mut LaunchSpec) {
    launch.args.extend([
        "--permission-mode".into(),
        MODE.into(),
        "--restricted".into(),
        format!("--tools={}", TOOLS.join(",")).into(),
        "--strict-mcp-config".into(),
        "--disable-slash-commands".into(),
        "--no-session-persistence".into(),
    ]);
    const NO_MEMORY: &str = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";
    launch.set_env.retain(|(key, _)| key != NO_MEMORY);
    launch.set_env.push((NO_MEMORY.into(), "1".into()));
}

/// Whether a permission mode refuses what is not allowed, or asks and is refused by Ghost.
fn refuses(mode: &str) -> bool {
    matches!(mode, MODE | "default" | "manual")
}

/// What in a session's own `system/init` or `system/status` is not the lock, or `None` when it
/// holds. Only `init` names the tools, so only there a missing list is a fault.
pub(super) fn fault(frame: &Value) -> Option<String> {
    let mode = frame["permissionMode"].as_str();
    if let Some(mode) = mode.filter(|mode| !refuses(mode)) {
        return Some(format!("it runs in the mode {mode}"));
    }
    if frame["subtype"] != "init" {
        return None;
    }
    if mode.is_none() {
        return Some("it did not say which mode it runs in".into());
    }
    let init = frame;
    let Some(tools) = init["tools"].as_array() else {
        return Some("it did not say which tools it has".into());
    };
    if let Some(tool) = tools
        .iter()
        .find(|tool| !tool.as_str().is_some_and(|name| TOOLS.contains(&name)))
    {
        return Some(format!(
            "it has the tool {}",
            tool.as_str().unwrap_or("without a name")
        ));
    }
    if let Some(server) = init["mcp_servers"]
        .as_array()
        .and_then(|servers| servers.first())
    {
        return Some(format!(
            "it loaded the MCP server {}",
            server["name"].as_str().unwrap_or("without a name")
        ));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_reading_tools_without_servers_in_a_mode_that_refuses_is_the_lock() {
        // As Claude Code 2.1.358 says it, in its own order.
        let held =
            json!({"tools":["Glob","Grep","Read"],"mcp_servers":[],"permissionMode":"dontAsk"});
        let less = json!({"tools":["Read"],"permissionMode":"default"});
        for mut init in [held, less] {
            init["subtype"] = json!("init");
            assert_eq!(fault(&init), None, "{init}");
        }
        // A status names no tools, and a mode only when it changed.
        assert_eq!(fault(&json!({"subtype":"status"})), None);
        assert_eq!(
            fault(&json!({"subtype":"status","permissionMode":"dontAsk"})),
            None
        );
        let loose = json!({"subtype":"status","permissionMode":"acceptEdits"});
        assert!(fault(&loose).unwrap().contains("acceptEdits"));
        for (mut broken, says) in [
            (
                json!({"tools":["Read","Write"],"permissionMode":"dontAsk"}),
                "the tool Write",
            ),
            (
                json!({"tools":["Read","Bash"],"permissionMode":"dontAsk"}),
                "the tool Bash",
            ),
            (
                json!({"tools":["Read","mcp__own__put"],"permissionMode":"dontAsk"}),
                "mcp__own__put",
            ),
            (
                json!({"tools":["Read",7],"permissionMode":"dontAsk"}),
                "without a name",
            ),
            (json!({"permissionMode":"dontAsk"}), "which tools"),
            (
                json!({"tools":["Read"],"mcp_servers":[{"name":"own","status":"connected"}],"permissionMode":"dontAsk"}),
                "the MCP server own",
            ),
            (
                json!({"tools":["Read"],"permissionMode":"acceptEdits"}),
                "acceptEdits",
            ),
            (
                json!({"tools":["Read"],"permissionMode":"bypassPermissions"}),
                "bypassPermissions",
            ),
            (json!({"tools":["Read"]}), "which mode"),
        ] {
            broken["subtype"] = json!("init");
            let said = fault(&broken).unwrap_or_default();
            assert!(said.contains(says), "{broken}: {said}");
        }
    }
}
