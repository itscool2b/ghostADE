//! Pi as an asker: the lock of a side chat (docs/side-chat.md).
//!
//! Pi starts with its four reading tools and nothing else of its own, the project's or the
//! person's: no extensions, MCP servers, skills or prompts, and a session it keeps nowhere. A tool
//! that is not on the list does not exist for the model. Ghost's control extension
//! (`ghost-control.ts`) is told that this session only reads. It blocks every other call, and a
//! path that leads out of the chat's folder, and it names the tools that are switched on.
//!
//! That report is the proof ([`fault`]): Pi does not become ready without it, and each later
//! question waits until Pi has named its tools again. A Pi copied from the chat would leave a file
//! among the person's own sessions, so it is told the conversation as text instead.

use serde_json::Value;

/// The tools an asker has.
const TOOLS: [&str; 4] = ["read", "grep", "find", "ls"];

/// How Pi is started for an asker, after `--mode rpc`.
pub(super) const LOCK: [&str; 8] = [
    "--no-session",
    "--tools",
    "read,grep,find,ls",
    "--no-mcp",
    "--no-extensions",
    "--no-prompt-templates",
    "--no-skills",
    // The project's own files for Pi are not taken in.
    "--no-approve",
];

/// What in a report of Ghost's control extension is not the lock.
pub(super) fn fault(report: &Value) -> Option<String> {
    if report["reads"] != true {
        return Some("it did not say that it only reads".into());
    }
    let Some(tools) = report["tools"].as_array().filter(|tools| !tools.is_empty()) else {
        return Some("it did not say which tools it has".into());
    };
    tools
        .iter()
        .map(|tool| tool.as_str().unwrap_or("without a name"))
        .find(|tool| !TOOLS.contains(tool))
        .map(|tool| format!("it has the tool {tool}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_report_must_name_the_reading_tools_and_no_other() {
        for held in [
            json!({"reads":true,"tools":["read","grep","find","ls"]}),
            json!({"reads":true,"tools":["read"]}),
        ] {
            assert_eq!(fault(&held), None, "{held}");
        }
        for (report, says) in [
            (json!({}), "only reads"),
            (json!({"reads":false,"tools":["read"]}), "only reads"),
            (json!({"reads":"true","tools":["read"]}), "only reads"),
            (json!({"reads":true}), "which tools"),
            (json!({"reads":true,"tools":null}), "which tools"),
            (json!({"reads":true,"tools":[]}), "which tools"),
            (json!({"reads":true,"tools":"read"}), "which tools"),
            (json!({"reads":true,"tools":["read","bash"]}), "bash"),
            (json!({"reads":true,"tools":["read",7]}), "without a name"),
        ] {
            let told = fault(&report).unwrap_or_default();
            assert!(told.contains(says), "{report}: {told}");
        }
        assert!(LOCK.contains(&TOOLS.join(",").as_str()));
    }
}
