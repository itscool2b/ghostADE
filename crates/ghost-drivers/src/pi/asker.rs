//! Pi as an asker: the lock of a side chat (docs/side-chat.md).
//!
//! Pi starts with no tool of its own and nothing else of the project's or the person's: no
//! extensions, MCP servers, skills or prompts, and a session it keeps nowhere. What it reads with
//! is Ghost's reading server (`mcp::managed_files`), which Ghost's control extension
//! (`ghost-control.ts`) offers as three tools. Pi's own reading tools are not used: they try a
//! name in several spellings and follow links, so what was checked would not be what they open. A
//! tool that is not on the list does not exist for the model. The extension blocks every other
//! call all the same, and it names the tools that are switched on.
//!
//! That report is the proof ([`fault`]): Pi does not become ready without it, and each later
//! question waits until Pi has named its tools again. A Pi copied from the chat would leave a file
//! among the person's own sessions, so it is told the conversation as text instead.

use serde_json::Value;

/// The tools an asker has: those of Ghost's reading server.
const TOOLS: [&str; 3] = ["read_file", "search_files", "list_files"];

/// How Pi is started for an asker, after `--mode rpc`.
pub(super) const LOCK: [&str; 8] = [
    "--no-session",
    "--tools",
    "read_file,search_files,list_files",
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
    let Some(tools) = report["tools"].as_array() else {
        return Some("it did not say which tools it has".into());
    };
    if tools.is_empty() {
        return Some("it has nothing to read with".into());
    }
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
            json!({"reads":true,"tools":["read_file","search_files","list_files"]}),
            json!({"reads":true,"tools":["read_file"]}),
        ] {
            assert_eq!(fault(&held), None, "{held}");
        }
        for (report, says) in [
            (json!({}), "only reads"),
            (json!({"reads":false,"tools":["read_file"]}), "only reads"),
            (json!({"reads":"true","tools":["read_file"]}), "only reads"),
            (json!({"reads":true}), "which tools"),
            (json!({"reads":true,"tools":null}), "which tools"),
            (json!({"reads":true,"tools":"read_file"}), "which tools"),
            (json!({"reads":true,"tools":[]}), "nothing to read"),
            (json!({"reads":true,"tools":["read_file","bash"]}), "bash"),
            // Pi's own reading tools read a name in more ways than one.
            (
                json!({"reads":true,"tools":["read_file","read"]}),
                "tool read",
            ),
            (
                json!({"reads":true,"tools":["read_file",7]}),
                "without a name",
            ),
        ] {
            let told = fault(&report).unwrap_or_default();
            assert!(told.contains(says), "{report}: {told}");
        }
        assert!(LOCK.contains(&TOOLS.join(",").as_str()));
    }
}
