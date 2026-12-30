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

/// How long the question after the list may take: which model the agent starts on. The list is worth
/// having without it, and a version that does not know the question may never answer.
const NAMES_MODEL: Duration = Duration::from_secs(2);

/// What an agent offers, read without a conversation.
#[derive(Debug)]
pub struct Offered {
    pub options: Vec<ConfigOption>,
    /// Whether the agent said which model it starts on when Ghost chooses none. Its list alone does
    /// not: the agent's own settings may choose another than the one marked there.
    pub names_model: bool,
}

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
) -> Option<Offered> {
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

/// The model Claude would run, which it names in its answer about the context (as a live chat reads
/// it, `claude::session`).
async fn claude_starts_on(io: &mut AgentIo) -> Option<String> {
    io.stdin
        .send(
            json!({
                "type": "control_request", "request_id": "context",
                "request": {"subtype":"get_context_usage","detail":"summary"}
            })
            .to_string(),
        )
        .ok()?;
    loop {
        match claude::wire::parse_line(&line(&mut io.stdout).await?) {
            claude::wire::Incoming::Response { id, response } if id == "context" => {
                let model = response["response"]["model"].as_str()?;
                return (!model.is_empty()).then(|| model.to_owned());
            }
            _ => continue,
        }
    }
}

async fn claude_models(io: &mut AgentIo) -> Option<Offered> {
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
                if models.is_empty()
                    || models
                        .iter()
                        .any(|m| m["value"].as_str().is_none_or(str::is_empty))
                {
                    return None;
                }
                let named = match init["model"].as_str() {
                    Some(model) => Some(model.to_owned()),
                    None => tokio::time::timeout(NAMES_MODEL, claude_starts_on(io))
                        .await
                        .ok()
                        .flatten(),
                };
                let current = named.as_deref().unwrap_or("default");
                let current = if models
                    .iter()
                    .any(|m| m["value"] == current || m["resolvedModel"] == current)
                {
                    current
                } else {
                    ""
                };
                return Some(Offered {
                    options: claude::translate::options(init, current, None),
                    names_model: named.is_some(),
                });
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

/// The model the person's own Codex configuration chooses: empty where it chooses none, and the one
/// Codex marks in its list is what it starts on.
async fn codex_starts_on(io: &mut AgentIo, rpc: &mut jsonrpc::RpcOut) -> Option<String> {
    let id = rpc
        .request("config/read", json!({"excludeOrigins":true}))
        .ok()?;
    let read = response(&mut io.stdout, id).await?;
    let config = read["config"].as_object()?;
    let model = config.get("model").and_then(Value::as_str);
    Some(model.unwrap_or_default().to_owned())
}

async fn codex_models(io: &mut AgentIo, version: &str) -> Option<Offered> {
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
    if models.is_empty() {
        return None;
    }
    let named = tokio::time::timeout(NAMES_MODEL, codex_starts_on(io, &mut rpc))
        .await
        .ok()
        .flatten();
    let current = named
        .as_deref()
        .filter(|model| !model.is_empty())
        .or_else(|| {
            let marked = models.iter().find(|model| model.is_default);
            marked.map(|model| model.model.as_str())
        });
    Some(Offered {
        options: codex::options::options(
            &models,
            current.unwrap_or_default(),
            codex::options::Chosen::default(),
        ),
        names_model: named.is_some(),
    })
}

async fn pi_models(io: &mut AgentIo) -> Option<Offered> {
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
    Some(Offered {
        options: metadata.options(),
        names_model: true,
    })
}

#[cfg(test)]
mod tests {
    use ghost_process::testing::{FakeAgentEnd, FakeLine, FakeSpawner};
    use ghost_process::{EnvMap, EnvSource, ProcessCwd};
    use ghost_protocol::session::ConfigKind;

    use super::*;

    /// Reads what `kind` offers from a program that `answers` each line it is sent, or says nothing.
    async fn offered(
        kind: DriverKind,
        answers: impl Fn(&Value) -> Option<Value> + Send + 'static,
    ) -> Option<Offered> {
        let (spawner, mut ends) = FakeSpawner::new();
        let agent = tokio::spawn(async move {
            let FakeAgentEnd {
                mut from_client,
                to_client,
                exit: _open,
                ..
            } = ends.recv().await.expect("a program");
            while let Some(line) = from_client.recv().await {
                let asked = serde_json::from_str(&line).expect("JSON");
                if let Some(answer) = answers(&asked) {
                    let _ = to_client.send(FakeLine::Line(answer.to_string()));
                }
            }
        });
        let launch = LaunchSpec {
            label: "fake".into(),
            program: "/bin/fake".into(),
            args: Vec::new(),
            cwd: ProcessCwd::ChatFolder,
            set_env: Vec::new(),
            daemons: Vec::new(),
            startup_timeout: Duration::from_secs(5),
        };
        let env = Arc::new(ResolvedEnv {
            vars: EnvMap::new(),
            source: EnvSource::Fallback {
                reason: "test".into(),
            },
            warnings: Vec::new(),
            resolved_at_ms: 0,
        });
        let begun = tokio::time::Instant::now();
        let read = read(kind, launch, env, spawner.as_ref(), "1").await;
        // All of it has ten seconds (`SessionManager::ensure_models`).
        assert!(begun.elapsed() < Duration::from_secs(5));
        agent.abort();
        read
    }

    /// The model shown as current, and whether the agent named it.
    fn starts_on(offered: Option<Offered>) -> (String, bool) {
        let offered = offered.expect("a list");
        let ConfigKind::Select { current, .. } = &offered.options[0].kind else {
            panic!("{:?}", offered.options)
        };
        (current.clone(), offered.names_model)
    }

    fn claude(context: Option<Value>) -> impl Fn(&Value) -> Option<Value> + Send + 'static {
        move |asked| {
            let id = &asked["request_id"];
            let answer = |response: Value| {
                let mut response = response;
                response["request_id"] = id.clone();
                json!({"type":"control_response","response":response})
            };
            match asked["request"]["subtype"].as_str()? {
                "initialize" => Some(answer(json!({"subtype":"success","response":{"models":[
                    {"value":"default","displayName":"Default","resolvedModel":"claude-opus"},
                    {"value":"opus","displayName":"Opus","resolvedModel":"claude-opus"},
                    {"value":"claude-fable","displayName":"Fable","resolvedModel":"claude-fable"},
                ]}}))),
                "get_context_usage" => context.clone().map(answer),
                other => panic!("{other}"),
            }
        }
    }

    /// Claude's list marks its own default. Which model it starts on, its settings may say.
    #[tokio::test(start_paused = true)]
    async fn claude_names_the_model_its_settings_choose() {
        let names = |model: &str| json!({"subtype":"success","response":{"model":model}});
        let refused = json!({"subtype":"error","error":"Unknown request"});
        for (context, current, named) in [
            (Some(names("claude-fable")), "claude-fable", true),
            // The one the list's default stands for is that default.
            (Some(names("claude-opus")), "default", true),
            // Versions that do not know the question refuse it, answer without a model, or say
            // nothing at all: the list is read all the same.
            (Some(refused), "default", false),
            (Some(names("")), "default", false),
            (None, "default", false),
        ] {
            let read = offered(DriverKind::Claude, claude(context.clone())).await;
            assert_eq!(starts_on(read), (current.into(), named), "{context:?}");
        }
    }

    fn codex(config: Option<Value>) -> impl Fn(&Value) -> Option<Value> + Send + 'static {
        move |asked| {
            let id = &asked["id"];
            let model = |model: &str, default: bool| {
                json!({
                    "id":model,"model":model,"displayName":model,"isDefault":default,
                    "defaultReasoningEffort":"high","supportedReasoningEfforts":[]
                })
            };
            match asked["method"].as_str()? {
                "initialize" => Some(json!({"id":id,"result":{"userAgent":"codex"}})),
                "initialized" => None,
                "model/list" => Some(json!({"id":id,"result":{
                    "data":[model("small", false), model("large", true)],"nextCursor":null
                }})),
                "config/read" => config.clone().map(|mut answer| {
                    answer["id"] = id.clone();
                    answer
                }),
                other => panic!("{other}"),
            }
        }
    }

    /// Codex marks its default in the list too, and its configuration may choose another.
    #[tokio::test(start_paused = true)]
    async fn codex_names_the_model_its_configuration_chooses() {
        let chooses = |model: Value| json!({"result":{"config":{"model":model}}});
        let refused = json!({"error":{"code":-32601,"message":"Unknown method"}});
        for (config, current, named) in [
            (Some(chooses(json!("small"))), "small", true),
            // One that is not in the list runs all the same (another provider's).
            (Some(chooses(json!("own"))), "own", true),
            (Some(chooses(Value::Null)), "large", true),
            (Some(refused), "large", false),
            (Some(json!({"result":{}})), "large", false),
            (None, "large", false),
        ] {
            let read = offered(DriverKind::Codex, codex(config.clone())).await;
            assert_eq!(starts_on(read), (current.into(), named), "{config:?}");
        }
    }
}
