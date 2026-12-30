//! Stateless MCP over the local helper. HTTP checks its mirrored headers in apps/relay/src/mcp.ts.
//! Discovery and the public skill need no access to a person's files.

use crate::tools::{Level, listed_for};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const MODERN: &str = "2026-07-28";
const VERSIONS: [&str; 5] = [
    MODERN,
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
];
const VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const CLIENT: &str = "io.modelcontextprotocol/clientCapabilities";
const SKILL: &str = include_str!("../../../apps/web/public/skill.md");
const URI: &str = "skill://ghost/SKILL.md";

fn skill() -> Value {
    let description = SKILL
        .lines()
        .find_map(|line| line.strip_prefix("description: "))
        .unwrap_or_default();
    use std::fmt::Write as _;
    let mut digest = String::from("sha256:");
    for byte in Sha256::digest(SKILL.as_bytes()) {
        let _ = write!(digest, "{byte:02x}");
    }
    json!({"uri":URI,"frontmatter":{"name":"ghost","description":description},
           "resources":[{"uri":URI,"digest":digest,"size":SKILL.len()}]})
}

/// Clients can probe with discovery or go straight to a versioned method.
pub fn modern(message: &Value) -> bool {
    message["method"] == "server/discover" || message["params"]["_meta"].get(VERSION).is_some()
}

/// Validate metadata and list only the tools the same link may call. The host checks again
/// on dispatch, including changes that happened between discovery and the call.
pub fn answer(
    message: &Value,
    level: Level,
    ship: bool,
    instructions: &str,
    call: impl FnOnce(&str, Value) -> Value,
) -> Value {
    let id = &message["id"];
    let params = &message["params"];
    let meta = &params["_meta"];
    let error = |code: i32, text: &str| json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":text}});
    if message["jsonrpc"] != "2.0"
        || !(id.is_string() || id.is_number())
        || !message["method"].is_string()
    {
        return error(-32600, "Invalid request");
    }
    if meta[VERSION] != MODERN {
        let mut reply = error(-32022, "Unsupported protocol version");
        reply["error"]["data"] =
            json!({"requested":meta[VERSION].as_str().unwrap_or_default(),"supported":VERSIONS});
        return reply;
    }
    if !meta[CLIENT].is_object() {
        return error(-32602, "Missing client capabilities");
    }
    let method = message["method"].as_str().unwrap_or_default();
    let mut extensions = json!({"io.modelcontextprotocol/skills":{}});
    if level.version >= 7 {
        extensions["io.modelcontextprotocol/events"] = json!({});
    }
    let mut result = match method {
        "server/discover" => json!({
            "supportedVersions":VERSIONS,
            "capabilities":{"tools":{},"resources":{},"extensions":extensions},
            "instructions":instructions,
        }),
        "tools/list" => json!({"tools":listed_for(level,ship)}),
        "tools/call" => {
            let Some(name) = params["name"].as_str().filter(|name| {
                listed_for(level, ship)
                    .iter()
                    .any(|tool| tool["name"] == *name)
            }) else {
                return error(-32602, "Unknown tool");
            };
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if !args.is_object() {
                return error(-32602, "Tool arguments must be an object");
            }
            call(name, args)
        }
        "events/list" if level.version >= 7 => json!({"events":[{
            "name":"activity","description":"Updates about work followed by this link.",
            "delivery":["poll"],
            "inputSchema":{"type":"object","properties":{},"additionalProperties":false},
            "payloadSchema":{"type":"object","properties":{
                "kind":{"type":"string"},"chat":{"type":["string","null"]},
                "summary":{"type":"string"},"url":{"type":["string","null"]}
            }}
        }]}),
        "events/poll" if level.version >= 7 => {
            if params["name"] != "activity"
                || params
                    .get("arguments")
                    .is_some_and(|args| args != &json!({}))
                || (!params["cursor"].is_null()
                    && !params["cursor"]
                        .as_str()
                        .is_some_and(|s| s.parse::<u64>().is_ok()))
                || params
                    .get("maxEvents")
                    .is_some_and(|n| n.as_u64().is_none_or(|n| n == 0))
                || params.get("maxAgeMs").is_some_and(|n| n.as_u64().is_none())
            {
                return error(-32602, "Invalid poll parameters");
            }
            let output = call(
                "inbox",
                json!({"events":{
                    "cursor":params["cursor"],"maxEvents":params["maxEvents"],"maxAgeMs":params["maxAgeMs"]
                }}),
            );
            let text = output["content"][0]["text"]
                .as_str()
                .unwrap_or("Ghost could not read activity.");
            if output["isError"] == true {
                return error(-32603, text);
            }
            let Some(page) = serde_json::from_str::<Value>(text)
                .ok()
                .filter(|p| p["events"].is_array() && p["cursor"].is_string())
            else {
                return error(-32603, "Ghost could not read activity.");
            };
            page
        }
        "resources/list" => {
            json!({"resources":[{"uri":URI,"name":"Ghost","mimeType":"text/markdown"}]})
        }
        "resources/templates/list" => json!({"resourceTemplates":[]}),
        "resources/read" if params["uri"] == URI => {
            json!({"contents":[{"uri":URI,"mimeType":"text/markdown","text":SKILL}]})
        }
        "skills/list" => json!({"skills":[skill()]}),
        "skills/get" if params["uri"] == URI => json!({"skill":skill()}),
        "resources/read" | "skills/get" => return error(-32602, "Unknown resource"),
        _ => return error(-32601, "Method not found"),
    };
    if !matches!(method, "tools/call" | "events/poll") {
        result["cacheScope"] = json!("private");
        result["ttlMs"] = json!(0);
    }
    result["resultType"] = json!("complete");
    result["_meta"] = json!({"io.modelcontextprotocol/serverInfo":{"name":"ghost","title":"Ghost ADE","version":"2.0.0"}});
    json!({"jsonrpc":"2.0","id":id,"result":result})
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(method: &str) -> Value {
        json!({"jsonrpc":"2.0","id":5,"method":method,"params":{"_meta":{(VERSION):MODERN,(CLIENT):{}}}})
    }
    fn read(message: &Value) -> Value {
        answer(
            message,
            Level {
                version: 7,
                full: true,
                read: true,
            },
            true,
            "Reads only",
            |_, _| panic!("not a permitted call"),
        )
    }
    #[test]
    fn discovery_and_skill_have_matching_bytes_and_private_metadata() {
        assert!(!modern(&json!({"method":"initialize"})));
        let discovery = request("server/discover");
        assert!(modern(&discovery));
        let greeting = read(&discovery);
        assert_eq!(greeting["result"]["supportedVersions"][0], MODERN);
        assert_eq!(greeting["result"]["cacheScope"], "private");
        let mut message = request("skills/get");
        message["params"]["uri"] = json!(URI);
        let skill = read(&message);
        assert_eq!(
            skill["result"]["skill"]["resources"][0]["size"],
            SKILL.len()
        );
        assert_eq!(
            skill["result"]["skill"]["resources"][0]["digest"]
                .as_str()
                .expect("hash")
                .len(),
            71
        );
        message["method"] = json!("resources/read");
        assert_eq!(read(&message)["result"]["contents"][0]["text"], SKILL);
        message["params"]["uri"] = json!("file:///unrelated");
        assert_eq!(read(&message)["error"]["code"], -32602);
    }
    #[test]
    fn metadata_and_the_current_rights_are_checked_on_every_call() {
        let mut message = request("tools/call");
        message["params"]["name"] = json!("ship");
        assert_eq!(read(&message)["error"]["code"], -32602);
        message["params"]["name"] = json!("read");
        message["params"]["_meta"][CLIENT] = Value::Null;
        assert_eq!(read(&message)["error"]["code"], -32602);
        message["params"]["_meta"][VERSION] = json!("2099-01-01");
        assert_eq!(read(&message)["error"]["code"], -32022);
    }
}
