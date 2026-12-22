//! The native model queries that work without opening a conversation. No prompt, project
//! directory, session id, Ghost tools or protocol log. ACP only reports options on a real
//! session: never create a throwaway conversation in someone's history to populate a menu.

use std::sync::Arc;
use std::time::Duration;

use ghost_process::{
    AgentIo, LaunchSpec, LineSource, ProcessSpawner, ProtocolLog, ResolvedEnv, ShutdownPlan,
    SpawnSpec, StdoutItem,
};
use ghost_protocol::DriverKind;
use ghost_protocol::session::ConfigOption;
use serde_json::{Value, json};

use crate::{claude, codex, jsonrpc, pi};

fn flags(kind: DriverKind) -> Option<&'static [&'static str]> {
    match kind {
        DriverKind::Claude => Some(&[
            "--safe-mode",
            "--strict-mcp-config",
            "--no-session-persistence",
        ]),
        DriverKind::Codex => Some(&[]),
        DriverKind::Pi => Some(&[
            "--mode",
            "rpc",
            "--no-session",
            "--no-tools",
            "--no-extensions",
            "--no-skills",
        ]),
        DriverKind::Acp | DriverKind::Headless | DriverKind::Mock => None,
    }
}

pub fn supported(kind: DriverKind) -> bool {
    flags(kind).is_some()
}

/// Only the same public options the live driver would show leave this call. Failure to read a
/// complete list never substitutes a synthetic "current model" for a real list.
pub async fn read(
    kind: DriverKind,
    mut launch: LaunchSpec,
    env: Arc<ResolvedEnv>,
    spawner: &dyn ProcessSpawner,
    version: &str,
) -> Option<Vec<ConfigOption>> {
    launch
        .args
        .extend(flags(kind)?.iter().copied().map(std::ffi::OsString::from));
    let dir = tempfile::tempdir().ok()?;
    let spec = SpawnSpec {
        launch,
        folder: dir.path().to_owned(),
        env,
        max_line_bytes: 4 * 1024 * 1024,
    };
    // ProcessControl owns the tree even on a timeout or cancellation.
    let mut process = spawner.spawn(spec, ProtocolLog::disabled()).await.ok()?;
    let result = match kind {
        DriverKind::Claude => claude_models(&mut process.io).await,
        DriverKind::Codex => codex_models(&mut process.io, version).await,
        DriverKind::Pi => pi_models(&mut process.io).await,
        _ => None,
    };
    process
        .control
        .shutdown(ShutdownPlan {
            stdin_eof_grace: Duration::from_millis(300),
            ..ShutdownPlan::FORCE
        })
        .await;
    result
}

async fn line(stdout: &mut LineSource) -> Option<String> {
    match stdout.next().await? {
        StdoutItem::Line(line) => Some(line),
        StdoutItem::Oversized { .. } => None,
    }
}

async fn claude_models(io: &mut AgentIo) -> Option<Vec<ConfigOption>> {
    io.stdin
        .send(
            json!({
                "type": "control_request", "request_id": "models",
                "request": {"subtype":"initialize","hooks":null}
            })
            .to_string(),
        )
        .ok()?;
    loop {
        match claude::wire::parse_line(&line(&mut io.stdout).await?) {
            claude::wire::Incoming::Event(_) => continue,
            claude::wire::Incoming::Response { id, response }
                if id == "models" && response["subtype"] == "success" =>
            {
                let init = &response["response"];
                let models = init["models"].as_array()?;
                let current = init["model"].as_str().unwrap_or("default");
                let current = if models
                    .iter()
                    .any(|m| m["value"] == current || m["resolvedModel"] == current)
                {
                    current
                } else {
                    ""
                };
                if models.is_empty()
                    || models
                        .iter()
                        .any(|m| m["value"].as_str().is_none_or(str::is_empty))
                {
                    return None;
                }
                return Some(claude::translate::options(init, current, None));
            }
            _ => return None,
        }
    }
}

async fn response(stdout: &mut LineSource, request: i64) -> Option<Value> {
    loop {
        for message in jsonrpc::parse_line(&line(stdout).await?) {
            match message {
                jsonrpc::Incoming::Notification { .. } => continue,
                jsonrpc::Incoming::Response { id, result } if id == request => return result.ok(),
                _ => return None,
            }
        }
    }
}

async fn codex_models(io: &mut AgentIo, version: &str) -> Option<Vec<ConfigOption>> {
    let mut rpc = jsonrpc::RpcOut::new(io.stdin.clone(), false);
    let init = rpc
        .request(
            "initialize",
            json!({
                "clientInfo":{"name":"ghost","title":"Ghost ADE","version":version},
                "capabilities":{"experimentalApi":true}
            }),
        )
        .ok()?;
    let hello: codex::wire::InitializeResponse =
        serde_json::from_value(response(&mut io.stdout, init).await?).ok()?;
    if hello.user_agent.is_empty() {
        return None;
    }
    rpc.notify("initialized", json!({})).ok()?;
    let mut params = json!({"includeHidden":false});
    let mut models = Vec::new();
    let mut cursors = Default::default();
    loop {
        let id = rpc.request("model/list", params.clone()).ok()?;
        let page: codex::wire::ModelListResponse =
            serde_json::from_value(response(&mut io.stdout, id).await?).ok()?;
        let Some(next) = page.append(&mut models, &mut cursors).ok()? else {
            break;
        };
        params["cursor"] = json!(next);
    }
    let default = models
        .iter()
        .find(|model| model.is_default)
        .map_or("", |model| model.model.as_str());
    (!models.is_empty()).then(|| codex::options::options(&models, default, None))
}

async fn pi_models(io: &mut AgentIo) -> Option<Vec<ConfigOption>> {
    let mut metadata = pi::metadata::Metadata::default();
    for query in [
        "get_state",
        "get_available_models",
        "get_available_thinking_levels",
    ] {
        io.stdin
            .send(json!({"id": query, "type": query}).to_string())
            .ok()?;
        let data = loop {
            match pi::wire::parse_line(&line(&mut io.stdout).await?) {
                pi::wire::Incoming::Event(_) => continue,
                pi::wire::Incoming::Response {
                    id,
                    command,
                    success: true,
                    data,
                    ..
                } if id == query && command == query => break data,
                _ => return None,
            }
        };
        match query {
            "get_state" => metadata.state(&data),
            "get_available_models" => {
                if !metadata.models(&data) || metadata.models.is_empty() {
                    return None;
                }
            }
            _ => {
                metadata.levels(&data);
            }
        }
    }
    metadata.model.as_ref()?;
    Some(metadata.options())
}
