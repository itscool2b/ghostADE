//! Codex as an asker: the lock of a side chat (docs/side-chat.md).
//!
//! Codex' read-only sandbox alone is not a lock. On Windows its ordinary kind let a command delete
//! files that every account may delete, and reach servers on this computer. So an asker has no
//! shell at all: whatever in Codex runs something, goes online, starts other agents or brings tools
//! along is switched off for its thread ([`OFF`]), and so is every MCP server of the person's own.
//! Files come from Ghost's reading server (`mcp::managed_files`).
//!
//! One writing tool cannot be switched off. The sandbox stops what `apply_patch` would write, but
//! before that the tool reads the file it means to change, wherever it lies: that tells whether a
//! line stands in a file far outside the folder, and on Windows a name on a share makes this
//! computer sign in there. So an asker's thread also has no environment, which is the place where
//! Codex' own tools work ([`nowhere`]). Without one the tool is refused before it looks at anything.
//! The sandbox and the refusal of every approval stay on behind that.
//!
//! That is what Codex is asked for. What counts is what it answers ([`Proof`]). Before the first
//! question its thread must report the policies, the shell and everything beside it as off, no
//! environment, and every other server as disabled. Before each later one it reports its environment
//! and its servers again, because a Codex that reloads them takes in what the person has added since;
//! it also says so when it happens ([`joined`]). What it leaves out counts as not locked.
//!
//! An asker that only answers (`NativeStartOptions::no_tools`) has the same lock without Ghost's
//! reading server, and must not name one.

use crate::mcp::FILES;
use serde_json::{Value, json};

/// What is switched off. A name that a Codex does not know does nothing there.
const OFF: [&str; 30] = [
    SHELL,
    SHELL_FORM,
    "view_image",
    "js_repl",
    "js_repl_tools_only",
    "apps",
    "enable_mcp_apps",
    "plugins",
    "remote_plugin",
    "plugin_hooks",
    "hooks",
    "memories",
    "multi_agent",
    "multi_agent_v2",
    "enable_fanout",
    "goals",
    "image_generation",
    "tool_suggest",
    "standalone_web_search",
    "browser_use",
    "browser_use_external",
    "in_app_browser",
    "computer_use",
    "skill_mcp_dependency_install",
    "in_app_local_automation",
    "code_mode",
    "code_mode_host",
    "sleep_tool",
    "request_permissions_tool",
    "exec_permission_approvals",
];
/// The one that must be named as off.
const SHELL: &str = "shell_tool";
/// Only the form of the shell. Codex reports it as on whatever it is asked for, and without the
/// shell it is nothing.
const SHELL_FORM: &str = "unified_exec";
/// Pages of one list, at most. Both are short.
const PAGES: u8 = 20;

/// The names of the servers a Codex has of its own, from its answer to `config/read`.
pub(super) fn own_servers(answer: &Value) -> Result<Vec<String>, String> {
    let config = answer["config"].as_object();
    match config.map(|config| config.get("mcp_servers").unwrap_or(&Value::Null)) {
        Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Object(servers)) => Ok(servers.keys().cloned().collect()),
        _ => Err("it did not say which MCP servers it has".into()),
    }
}

/// The settings of an asker's thread, over everything the person's own files say. `reader` is
/// Ghost's reading server as Codex takes it, for an asker that reads.
pub(super) fn config(own: &[String], reader: Option<&Value>) -> Value {
    let mut servers: serde_json::Map<String, Value> = own
        .iter()
        .map(|name| (name.clone(), json!({"enabled": false})))
        .collect();
    if let Some(mut reader) = reader.cloned() {
        // Its tools only read, so they need no approval, and none is given here anyway. Without it
        // there is no asker: the thread does not open.
        reader["required"] = json!(true);
        reader["default_tools_approval_mode"] = json!("approve");
        servers.insert(FILES.into(), reader);
    }
    json!({
        "web_search": "disabled",
        "notify": [],
        "agents": {"enabled": false},
        "mcp_servers": servers,
        "features": OFF.iter().map(|name| (*name, false)).collect::<Value>(),
    })
}

/// No environment, for its thread and for every turn. A turn that names the folder and leaves this
/// out would get the folder's own again.
pub(super) fn nowhere() -> Value {
    json!([])
}

/// A copy has an environment until `thread/settings/update` takes it away. A Codex that does not know
/// how reports it in the proof, and then there is no copy.
pub(super) fn unplaced(thread: Option<&str>) -> Value {
    json!({"threadId":thread,"environments":nowhere()})
}

/// The policies of its thread and of every turn: nothing is asked, nothing is written, and nothing
/// goes online.
pub(super) fn policies() -> (&'static str, &'static str, Value) {
    (
        "never",
        "read-only",
        json!({"type":"readOnly","networkAccess":false}),
    )
}

/// What in the answer to `thread/start` or `thread/fork` is not the lock. `source` is the thread
/// that was copied.
pub(super) fn thread_fault(answer: &Value, source: Option<&str>) -> Option<String> {
    let named = |value: &Value| match value.as_str() {
        Some(name) => name.to_owned(),
        None => "unknown".to_owned(),
    };
    let (approval, _, sandbox) = policies();
    if answer["approvalPolicy"] != approval {
        return Some(format!(
            "its approval policy is {}",
            named(&answer["approvalPolicy"])
        ));
    }
    if answer["sandbox"]["type"] != sandbox["type"] {
        return Some(format!(
            "its sandbox is {}",
            named(&answer["sandbox"]["type"])
        ));
    }
    if answer["sandbox"]["networkAccess"] != false {
        return Some("its sandbox may go online".into());
    }
    if answer["thread"]["ephemeral"] != true {
        return Some("it would save this conversation among your own".into());
    }
    if source.is_some() && answer["thread"]["id"].as_str() == source {
        return Some("it opened the chat itself and not a copy".into());
    }
    None
}

/// The server a thread takes in while it runs, when that is not Ghost's own: from
/// `mcpServer/startupStatus/updated`.
pub(super) fn joined(params: &Value) -> Option<String> {
    let name = params["name"].as_str().unwrap_or("without a name");
    let gone = matches!(params["status"].as_str(), Some("failed" | "cancelled"));
    (name != FILES && !gone).then(|| server(name))
}

fn server(name: &str) -> String {
    format!("it has the MCP server {name}")
}

/// The answer to whatever Codex asks for: no, and the turn goes on without it. `None` for a request
/// Ghost does not know.
pub(super) fn refusal(method: &str, params: &Value) -> Option<Value> {
    match method {
        "mcpServer/elicitation/request" => Some(json!({"action":"cancel","content":null})),
        "item/tool/requestUserInput" => Some(json!({"answers":{}})),
        _ => super::requests::approval(method, params, String::new()).map(|(asked, _)| {
            asked
                .permission_answer("decline")
                .unwrap_or_else(|| asked.cancel())
        }),
    }
}

/// What an asker's thread has proven for the question in hand.
#[derive(Debug, Default)]
pub(super) struct Proof {
    features: Page,
    servers: Page,
    shell: bool,
    reader: bool,
    nowhere: bool,
    /// It has no reading server and must name none.
    no_tools: bool,
}

#[derive(Debug, Default)]
struct Page {
    seen: u8,
    done: bool,
}

/// Where a list goes on, or that it is complete.
type More = Result<Option<String>, String>;

impl Page {
    fn turn(&mut self, answer: &Value) -> More {
        self.seen += 1;
        match &answer["nextCursor"] {
            Value::Null => {
                self.done = true;
                Ok(None)
            }
            Value::String(cursor) if self.seen < PAGES => Ok(Some(cursor.clone())),
            _ => Err("its answer about itself has no end".into()),
        }
    }
}

impl Proof {
    pub(super) fn of(no_tools: bool) -> Proof {
        Proof {
            no_tools,
            ..Default::default()
        }
    }

    /// Whether a question may go to it.
    pub(super) fn holds(&self) -> bool {
        self.features.done
            && self.shell
            && self.nowhere
            && self.servers.done
            && (self.reader || self.no_tools)
    }

    /// The next question needs its environment and its servers named again. The features of a thread
    /// do not change.
    pub(super) fn spend(&mut self) {
        self.servers = Page::default();
        self.reader = false;
        self.nowhere = false;
    }

    pub(super) fn place_request(thread: Option<&str>) -> Value {
        json!({"threadId":thread,"includeTurns":false})
    }

    /// Takes in the answer to `thread/read` about this thread.
    pub(super) fn place(&mut self, answer: &Value) -> Result<(), String> {
        match answer["thread"]["environments"].as_array() {
            Some(none) if none.is_empty() => {
                self.nowhere = true;
                Ok(())
            }
            Some(_) => Err("its own tools still reach this computer's files".into()),
            None => Err("it did not say whether its own tools reach this computer's files".into()),
        }
    }

    pub(super) fn feature_request(thread: Option<&str>, cursor: Option<&str>) -> Value {
        json!({"threadId":thread,"names":OFF,"cursor":cursor})
    }

    pub(super) fn server_request(thread: Option<&str>, cursor: Option<&str>) -> Value {
        json!({"threadId":thread,"detail":"toolsAndAuthOnly","cursor":cursor})
    }

    /// Takes in a page of `experimentalFeature/list`, asked for this thread.
    pub(super) fn features(&mut self, answer: &Value) -> More {
        let Some(rows) = answer["data"].as_array() else {
            return Err("it did not say what is switched off".into());
        };
        for row in rows {
            // An older Codex names every feature it has.
            let Some(name) = row["name"].as_str().filter(|name| OFF.contains(name)) else {
                continue;
            };
            if name == SHELL_FORM {
                continue;
            }
            if row["enabled"] != false {
                return Err(format!("its {name} is still on"));
            }
            self.shell |= name == SHELL;
        }
        let more = self.features.turn(answer)?;
        if more.is_none() && !self.shell {
            return Err("it did not say that its shell is off".into());
        }
        Ok(more)
    }

    /// Takes in a page of `mcpServerStatus/list`, asked for this thread.
    pub(super) fn servers(&mut self, answer: &Value) -> More {
        let Some(rows) = answer["data"].as_array() else {
            return Err("it did not say which MCP servers it runs".into());
        };
        for row in rows {
            let name = row["name"].as_str().unwrap_or("without a name");
            let state = row["runtimeStatus"].as_str();
            let tools = row["tools"].as_object().map(serde_json::Map::len);
            if name == FILES && !self.no_tools {
                if state != Some("connected") || !tools.is_some_and(|count| count > 0) {
                    return Err("Ghost's reading tools did not start in it".into());
                }
                self.reader = true;
            } else if state != Some("disabled") || tools != Some(0) {
                return Err(server(name));
            }
        }
        let more = self.servers.turn(answer)?;
        if more.is_none() && !self.reader && !self.no_tools {
            return Err("Ghost's reading tools did not start in it".into());
        }
        Ok(more)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn its_own_servers_are_known_or_it_does_not_open() {
        assert_eq!(
            own_servers(&json!({"config":{"mcp_servers":{"docs":{},"my.own":{}}}})).unwrap(),
            ["docs", "my.own"]
        );
        for none in [json!({"config":{}}), json!({"config":{"mcp_servers":null}})] {
            assert!(own_servers(&none).unwrap().is_empty());
        }
        for silent in [
            json!({}),
            json!({"config":null}),
            json!({"config":{"mcp_servers":["docs"]}}),
        ] {
            assert!(own_servers(&silent).is_err(), "{silent}");
        }
    }

    #[test]
    fn the_settings_leave_reading_and_nothing_else() {
        let reader = json!({"command":"/bin/ghost","args":["--ghost-files-helper"],"enabled":true});
        let own = ["docs".into(), "my.own".into()];
        let bare = self::config(&own, None);
        let config = config(&own, Some(&reader));
        // Without the reader it is the same lock.
        let mut without = config.clone();
        without["mcp_servers"]
            .as_object_mut()
            .unwrap()
            .remove("ghost_files");
        assert_eq!(bare, without);
        assert_eq!(config["web_search"], "disabled");
        assert_eq!(config["notify"], json!([]));
        assert_eq!(config["agents"], json!({"enabled":false}));
        assert_eq!(
            config["mcp_servers"],
            json!({
                "docs": {"enabled":false},
                "my.own": {"enabled":false},
                "ghost_files": {"command":"/bin/ghost","args":["--ghost-files-helper"],"enabled":true,
                    "required":true,"default_tools_approval_mode":"approve"},
            })
        );
        let features = config["features"].as_object().unwrap();
        assert_eq!(features.len(), OFF.len());
        assert!(features.values().all(|on| *on == false));
        for name in [
            "shell_tool",
            "hooks",
            "apps",
            "plugins",
            "multi_agent",
            "js_repl",
        ] {
            assert!(features.contains_key(name), "{name}");
        }
    }

    #[test]
    fn a_thread_must_say_every_policy_of_the_lock() {
        // As Codex 0.162.1 and 0.180.0 answer.
        let held = json!({"thread":{"id":"copy","ephemeral":true},"approvalPolicy":"never",
            "sandbox":{"type":"readOnly","networkAccess":false}});
        assert_eq!(thread_fault(&held, Some("source")), None);
        assert_eq!(thread_fault(&held, None), None);
        assert!(
            thread_fault(&held, Some("copy"))
                .unwrap()
                .contains("not a copy")
        );
        for (path, value, says) in [
            ("/approvalPolicy", json!("on-request"), "on-request"),
            ("/approvalPolicy", Value::Null, "unknown"),
            ("/sandbox/type", json!("workspaceWrite"), "workspaceWrite"),
            ("/sandbox/type", Value::Null, "unknown"),
            ("/sandbox", Value::Null, "unknown"),
            ("/sandbox/networkAccess", json!(true), "online"),
            ("/sandbox/networkAccess", Value::Null, "online"),
            ("/thread/ephemeral", json!(false), "save"),
            ("/thread/ephemeral", Value::Null, "save"),
        ] {
            let mut answer = held.clone();
            *answer.pointer_mut(path).unwrap() = value;
            let fault = thread_fault(&answer, Some("source")).unwrap_or_default();
            assert!(fault.contains(says), "{answer}: {fault}");
        }
    }

    fn features() -> Value {
        json!({"data":[
            {"name":"shell_tool","enabled":false},{"name":"hooks","enabled":false},
            // Codex says this one is on whatever it is asked for.
            {"name":"unified_exec","enabled":true},
            // An older one names the rest as well.
            {"name":"sqlite","enabled":true},
        ],"nextCursor":null})
    }
    fn servers() -> Value {
        json!({"data":[
            {"name":"ghost_files","runtimeStatus":"connected","tools":{"read_file":{}}},
            {"name":"docs","runtimeStatus":"disabled","tools":{}},
        ],"nextCursor":null})
    }

    fn place() -> Value {
        json!({"thread":{"id":"copy","environments":[]}})
    }

    #[test]
    fn the_proof_needs_every_answer_and_two_of_them_again_for_each_question() {
        for missing in 0..3 {
            let mut proof = Proof::default();
            for (at, answered) in [
                |proof: &mut Proof| proof.features(&features()).map(drop),
                |proof: &mut Proof| proof.servers(&servers()).map(drop),
                |proof: &mut Proof| proof.place(&place()),
            ]
            .into_iter()
            .enumerate()
            {
                if at != missing {
                    assert_eq!(answered(&mut proof), Ok(()));
                }
                assert!(!proof.holds(), "{missing} {at}");
            }
        }
        let mut proof = Proof::default();
        assert_eq!(proof.features(&features()), Ok(None));
        for _ in 0..2 {
            assert_eq!(proof.servers(&servers()), Ok(None));
            assert_eq!(proof.place(&place()), Ok(()));
            assert!(proof.holds());
            proof.spend();
            assert!(!proof.holds());
        }
        assert_eq!(proof.servers(&servers()), Ok(None));
        assert!(!proof.holds());
        proof.spend();
        assert_eq!(proof.place(&place()), Ok(()));
        assert!(!proof.holds());
    }

    #[test]
    fn an_environment_or_none_mentioned_is_a_no() {
        for (environments, says) in [
            (
                json!([{"environmentId":"local","cwd":"/work","runtimeWorkspaceRoots":["/work"]}]),
                "still reach",
            ),
            (json!([null]), "still reach"),
            // Codex' own word for not saying it.
            (Value::Null, "did not say"),
            (json!({}), "did not say"),
            (json!("none"), "did not say"),
        ] {
            let mut proof = Proof::default();
            let answer = json!({"thread":{"id":"copy","environments":environments}});
            let fault = proof.place(&answer).unwrap_err();
            assert!(fault.contains(says), "{answer}: {fault}");
            assert!(!proof.nowhere);
        }
        for silent in [json!({}), json!({"thread":{"id":"copy"}}), Value::Null] {
            assert!(Proof::default().place(&silent).is_err(), "{silent}");
        }
    }

    #[test]
    fn a_feature_that_stays_on_or_a_shell_nobody_mentions_is_a_no() {
        for (data, says) in [
            (json!([{"name":"shell_tool","enabled":true}]), "shell_tool"),
            (json!([{"name":"shell_tool"}]), "shell_tool"),
            (
                json!([{"name":"shell_tool","enabled":false},{"name":"apps","enabled":true}]),
                "apps",
            ),
            (json!([{"name":"hooks","enabled":false}]), "shell is off"),
            (json!([]), "shell is off"),
            (Value::Null, "switched off"),
        ] {
            let mut proof = Proof::default();
            let answer = json!({"data":data,"nextCursor":null});
            let fault = proof.features(&answer).unwrap_err();
            assert!(fault.contains(says), "{answer}: {fault}");
            assert!(!proof.holds());
        }
    }

    #[test]
    fn any_other_server_that_is_not_disabled_is_a_no() {
        let reader =
            json!({"name":"ghost_files","runtimeStatus":"connected","tools":{"read_file":{}}});
        for (data, says) in [
            (
                json!([reader, {"name":"own","runtimeStatus":"connected","tools":{"put":{}}}]),
                "own",
            ),
            (
                json!([reader, {"name":"own","runtimeStatus":"starting","tools":{}}]),
                "own",
            ),
            // Added since: Codex knows it and does not say how it stands with this thread.
            (
                json!([reader, {"name":"own","runtimeStatus":null,"tools":{"put":{}}}]),
                "own",
            ),
            (
                json!([reader, {"name":"own","runtimeStatus":"disabled","tools":{"put":{}}}]),
                "own",
            ),
            (json!([reader, {"name":"own"}]), "own"),
            (json!([reader, {}]), "without a name"),
            (json!([]), "reading tools"),
            (
                json!([{"name":"ghost_files","runtimeStatus":"failed","tools":{}}]),
                "reading tools",
            ),
            (
                json!([{"name":"ghost_files","runtimeStatus":"connected","tools":{}}]),
                "reading tools",
            ),
            (Value::Null, "which MCP servers"),
        ] {
            let mut proof = Proof::default();
            let answer = json!({"data":data,"nextCursor":null});
            let fault = proof.servers(&answer).unwrap_err();
            assert!(fault.contains(says), "{answer}: {fault}");
            assert!(!proof.holds());
        }
    }

    #[test]
    fn a_list_is_read_to_its_end_and_not_forever() {
        let mut proof = Proof::default();
        let mut first = features();
        first["nextCursor"] = json!("2");
        assert_eq!(proof.features(&first), Ok(Some("2".into())));
        assert!(!proof.features.done);
        let late = json!({"data":[{"name":"plugins","enabled":true}],"nextCursor":null});
        assert!(proof.features(&late).unwrap_err().contains("plugins"));
        let mut proof = Proof::default();
        let end = (0..200).find_map(|_| proof.features(&first).err());
        assert!(end.unwrap().contains("no end"));
        let mut odd = servers();
        odd["nextCursor"] = json!(7);
        assert!(Proof::default().servers(&odd).is_err());
    }

    #[test]
    fn a_server_that_joins_while_it_runs_is_noticed() {
        assert_eq!(
            joined(&json!({"name":"ghost_files","status":"ready"})),
            None
        );
        assert_eq!(joined(&json!({"name":"own","status":"cancelled"})), None);
        for state in [json!("starting"), json!("ready"), json!("new"), Value::Null] {
            let told = joined(&json!({"name":"own","status":state})).unwrap();
            assert!(told.contains("own"), "{state}");
        }
        assert!(joined(&json!({"status":"ready"})).is_some());
    }
}
