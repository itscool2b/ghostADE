//! The tools a link has, as whoever acts through it is told them: the relay's own list
//! (`apps/relay/src/tools.json`), kept to what the link's level and this copy of Ghost have, as the
//! relay keeps it. Which of them a call may use is checked in the core, whatever was listed.

use serde_json::Value;

/// Every tool with its marks: `full` (only for full control) and `since` (from that set on).
pub const TOOLS: &str = include_str!("../../../apps/relay/src/tools.json");

/// What a link may do, as far as listing its tools goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Level {
    /// Full control: every tool.
    pub full: bool,
    /// Reads only.
    pub read: bool,
    /// The set of tools the running Ghost answers.
    pub version: u32,
}

/// The list as a link of this level and set is shown it: a tool or an argument marked `full`
/// only for full control, one marked `since` only from that set on, only the tools that read for
/// a read-only link, and none of the marks.
pub fn listed(level: Level) -> Vec<Value> {
    listed_for(level, false)
}

/// Shipping is granted independently of full control.
pub fn listed_for(level: Level, ship: bool) -> Vec<Value> {
    let source = if level.version < 7 {
        include_str!("../../../apps/relay/src/tools-2-to-6.json")
    } else {
        TOOLS
    };
    let tools: Vec<Value> = serde_json::from_str(source).unwrap_or_default();
    let since = |value: &Value| {
        value
            .get("since")
            .and_then(Value::as_u64)
            .map_or(2, |since| u32::try_from(since).unwrap_or(u32::MAX))
    };
    let marked = |value: &Value| value.get("full").and_then(Value::as_bool) == Some(true);
    let has = |value: &Value| {
        (level.full || !marked(value))
            && (ship || value.get("ship").and_then(Value::as_bool) != Some(true))
            && since(value) <= level.version
    };
    tools
        .into_iter()
        .filter(|tool| has(tool))
        .filter(|tool| !level.read || tool["annotations"]["readOnlyHint"].as_bool() == Some(true))
        .map(|mut tool| {
            if let Some(object) = tool.as_object_mut() {
                object.remove("full");
                object.remove("ship");
                object.remove("since");
            }
            if let Some(properties) = tool["inputSchema"]["properties"].as_object_mut() {
                properties.retain(|_, argument| has(argument));
                for argument in properties.values_mut() {
                    if let Some(argument) = argument.as_object_mut() {
                        argument.remove("full");
                        argument.remove("ship");
                        argument.remove("since");
                    }
                }
            }
            tool
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(tools: &[Value]) -> Vec<&str> {
        tools
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect()
    }

    fn level(full: bool, read: bool, version: u32) -> Vec<Value> {
        listed(Level {
            full,
            read,
            version,
        })
    }

    /// What the relay lists to a link of the same level and set.
    #[test]
    fn a_link_is_listed_the_tools_its_level_and_set_have() {
        let chats = level(false, false, 6);
        assert_eq!(
            names(&chats),
            [
                "inbox", "chats", "projects", "read", "task", "send", "wait", "answer", "stop"
            ]
        );
        let full = level(true, false, 6);
        assert!(names(&full).contains(&"look") && names(&full).contains(&"set"));
        assert_eq!(
            names(&level(false, true, 6)),
            ["inbox", "chats", "projects", "read", "wait"]
        );
        assert!(
            !names(&level(true, false, 4)).contains(&"look"),
            "look is set 5"
        );
        let task = |tools: &[Value]| {
            tools
                .iter()
                .find(|tool| tool["name"] == "task")
                .and_then(|tool| tool["inputSchema"]["properties"].as_object())
                .map(|properties| properties.keys().cloned().collect::<Vec<_>>())
                .unwrap_or_default()
        };
        assert!(task(&chats).contains(&"when".to_owned()));
        assert!(
            !task(&level(false, false, 5)).contains(&"when".to_owned()),
            "when is set 6"
        );
        let send = full
            .iter()
            .find(|tool| tool["name"] == "send")
            .expect("send");
        assert!(send["inputSchema"]["properties"].get("access").is_some());
        let send = chats
            .iter()
            .find(|tool| tool["name"] == "send")
            .expect("send");
        assert!(
            send["inputSchema"]["properties"].get("access").is_none(),
            "full only"
        );
        for tool in full.iter().chain(&chats) {
            assert!(tool.get("full").is_none() && tool.get("since").is_none());
        }
    }
}
