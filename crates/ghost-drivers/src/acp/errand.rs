//! An ACP agent without a chat: started once to say what it is and what it can do, or to sign in
//! the way it offers. It runs in a folder with nothing in it, opens no session, and nothing is
//! sent to a model.
//!
//! The program is somebody else's, and so is every word it answers: those are cut to one plain
//! line and shown, never followed.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ghost_process::{
    AgentIo, LaunchSpec, ProcessSpawner, ProtocolLog, ResolvedEnv, STDERR_TAIL_BYTES, ShutdownPlan,
    SpawnSpec, StdoutItem,
};
use ghost_protocol::Millis;
use ghost_protocol::added::{AgentAnswer, AgentSignIn, SignInKind, plain_line};
use serde_json::Value;

use super::requests::{self, methods};
use super::wire::{AuthMethodKind, InitializeReply};
use crate::jsonrpc::{Incoming, RpcError, RpcOut, codes, parse_line};

/// How long a person has for a sign-in, which is usually a page in the browser.
pub const SIGN_IN: Duration = Duration::from_secs(10 * 60);

/// The longest line an answer may be: what an agent says about itself is a few kilobytes.
const MAX_LINE: usize = 1024 * 1024;

/// The most sign-in methods that are kept.
const MAX_METHODS: usize = 16;

/// What the agent is started for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Errand<'a> {
    /// `initialize`, and nothing else.
    Ask,
    /// `initialize`, then `authenticate` with the method of this id.
    SignIn(&'a str),
}

/// Why it came to nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    /// A sentence for the person.
    pub message: String,
    /// The end of what the program wrote to its error output. Not redacted.
    pub detail: Option<String>,
}

/// Starts the agent for `errand` in `folder` and ends it again, with everything it started. A
/// caller that stops waiting ends it too.
pub async fn run(
    errand: Errand<'_>,
    launch: LaunchSpec,
    folder: PathBuf,
    env: Arc<ResolvedEnv>,
    spawner: &dyn ProcessSpawner,
    version: &str,
) -> Result<InitializeReply, Refused> {
    let patience = launch.startup_timeout;
    let spec = SpawnSpec {
        launch,
        folder,
        env,
        max_line_bytes: MAX_LINE,
    };
    let mut process = spawner
        .spawn(spec, ProtocolLog::disabled())
        .await
        .map_err(|error| Refused {
            message: format!("It could not be started: {error}."),
            detail: None,
        })?;
    let result = talk(errand, &mut process.io, patience, version).await;
    if result.is_err() {
        // What it wrote last is on its way still.
        let _ = tokio::time::timeout(Duration::from_millis(500), process.control.exited()).await;
    }
    // One that signed in may still be writing its sign-in down.
    process
        .control
        .shutdown(ShutdownPlan {
            stdin_eof_grace: Duration::from_secs(match errand {
                Errand::Ask => 2,
                Errand::SignIn(_) => 5,
            }),
            ..ShutdownPlan::FORCE
        })
        .await;
    result.map_err(|message| Refused {
        message,
        detail: Some(process.control.stderr_tail(STDERR_TAIL_BYTES))
            .filter(|tail| !tail.trim().is_empty()),
    })
}

async fn talk(
    errand: Errand<'_>,
    io: &mut AgentIo,
    patience: Duration,
    version: &str,
) -> Result<InitializeReply, String> {
    let mut rpc = RpcOut::new(io.stdin.clone(), true);
    let mut strange = false;
    let answer = request(
        io,
        &mut rpc,
        (methods::INITIALIZE, requests::initialize(version)),
        patience,
        &mut strange,
    )
    .await;
    let answer = match answer {
        Ok(answer) => answer,
        Err(Silence::Refused(error)) => {
            return Err(match plain_line(&error.message, 300) {
                Some(said) => format!("It refused to start: {said}"),
                None => "It refused to start and did not say why.".into(),
            });
        }
        // It printed something, only not this protocol: help, or its own screen.
        Err(_) if strange => {
            return Err("It answered, but not in the Agent Client Protocol. Many agents need an argument for that, such as acp or --acp.".into());
        }
        Err(Silence::Ended) => return Err("It ended before it answered.".into()),
        Err(Silence::Late) => {
            return Err(format!(
                "It did not answer within {} seconds.",
                patience.as_secs()
            ));
        }
    };
    let reply = InitializeReply::parse(&answer);
    if !reply.speaks_version_1() {
        return Err(match reply.protocol_version {
            Some(_) => format!(
                "It speaks version {} of the Agent Client Protocol. Ghost speaks version 1.",
                plain_line(&reply.version_text(), 20).unwrap_or_default()
            ),
            None => "It did not say which version of the Agent Client Protocol it speaks.".into(),
        });
    }
    let Errand::SignIn(method) = errand else {
        return Ok(reply);
    };
    if !reply
        .auth_methods
        .iter()
        .any(|offered| offered.id == method && offered.kind == AuthMethodKind::Agent)
    {
        return Err("It does not offer this way to sign in any more.".into());
    }
    match request(
        io,
        &mut rpc,
        (methods::AUTHENTICATE, requests::authenticate(method)),
        SIGN_IN,
        &mut strange,
    )
    .await
    {
        Ok(_) => Ok(reply),
        Err(Silence::Refused(error)) => Err(match plain_line(&error.message, 300) {
            Some(said) => format!("The sign-in did not work: {said}"),
            None => "The sign-in did not work, and it did not say why.".into(),
        }),
        Err(Silence::Ended) => Err("It ended before the sign-in was done.".into()),
        Err(Silence::Late) => Err(format!(
            "The sign-in was not finished within {} minutes.",
            SIGN_IN.as_secs() / 60
        )),
    }
}

/// Why a request got no result.
enum Silence {
    Refused(RpcError),
    Ended,
    Late,
}

/// Sends one request and waits for its answer. What the agent asks meanwhile is refused: there is
/// no chat to answer from. `strange` turns true at a line that is no message.
async fn request(
    io: &mut AgentIo,
    rpc: &mut RpcOut,
    (method, params): (&str, Value),
    patience: Duration,
    strange: &mut bool,
) -> Result<Value, Silence> {
    let sent = rpc.request(method, params).map_err(|_| Silence::Ended)?;
    let answered = async {
        while let Some(item) = io.stdout.next().await {
            let StdoutItem::Line(line) = item else {
                *strange = true;
                continue;
            };
            if line.trim().is_empty() {
                continue;
            }
            for message in parse_line(&line) {
                match message {
                    Incoming::Response { id, result } if id == sent => {
                        return result.map_err(Silence::Refused);
                    }
                    Incoming::Request { id, .. } => {
                        // A failed write means it is gone, which the next line says.
                        let _ = rpc.respond_error(
                            &id,
                            codes::METHOD_NOT_FOUND,
                            "There is no chat to ask in.",
                        );
                    }
                    Incoming::Invalid { .. } => *strange = true,
                    Incoming::Response { .. } | Incoming::Notification { .. } => {}
                }
            }
        }
        Err(Silence::Ended)
    };
    match tokio::time::timeout(patience, answered).await {
        Ok(result) => result,
        Err(_) => Err(Silence::Late),
    }
}

/// What the agent said, for the window and the file of added agents: every word cut to a line.
pub fn answer(reply: &InitializeReply, at: Millis) -> AgentAnswer {
    let word = |text: &Option<String>, max| text.as_deref().and_then(|text| plain_line(text, max));
    AgentAnswer {
        name: word(&reply.agent_title, 60).or_else(|| word(&reply.agent_name, 60)),
        version: word(&reply.agent_version, 40),
        images: reply.image,
        resumes: reply.load_session || reply.resume,
        sign_in: reply
            .auth_methods
            .iter()
            .filter(|method| !method.id.is_empty() && method.id.len() <= 200)
            .take(MAX_METHODS)
            .map(|method| AgentSignIn {
                id: method.id.clone(),
                name: plain_line(&method.name, 60).unwrap_or_else(|| "Sign in".into()),
                description: word(&method.description, 200),
                kind: match &method.kind {
                    AuthMethodKind::Agent => SignInKind::Agent,
                    AuthMethodKind::Terminal => SignInKind::Terminal,
                    AuthMethodKind::Variables(names) => SignInKind::Variables {
                        names: names.clone(),
                    },
                    AuthMethodKind::Other(_) => SignInKind::Unknown,
                },
            })
            .collect(),
        at,
    }
}

#[cfg(test)]
mod tests {
    use ghost_process::testing::{FakeAgentEnd, FakeLine, FakeSpawner};
    use ghost_process::{EnvMap, EnvSource, ProcessCwd};
    use serde_json::json;

    use super::*;

    fn launch() -> LaunchSpec {
        LaunchSpec {
            label: "tool".into(),
            program: "/opt/tool".into(),
            args: vec!["acp".into()],
            cwd: ProcessCwd::ChatFolder,
            set_env: Vec::new(),
            daemons: Vec::new(),
            startup_timeout: Duration::from_secs(60),
        }
    }

    /// Runs `errand` against a program that answers each line with what `answers` makes of it.
    async fn with(
        errand: Errand<'_>,
        mut answers: impl FnMut(&Value) -> Vec<String> + Send + 'static,
    ) -> (Result<InitializeReply, Refused>, Vec<Value>) {
        let (spawner, mut ends) = FakeSpawner::new();
        let agent = tokio::spawn(async move {
            let FakeAgentEnd {
                mut from_client,
                to_client,
                exit: _open,
                ..
            } = ends.recv().await.expect("a program");
            let mut heard = Vec::new();
            while let Some(line) = from_client.recv().await {
                let line: Value = serde_json::from_str(&line).expect("JSON");
                for answer in answers(&line) {
                    let _ = to_client.send(FakeLine::Line(answer));
                }
                heard.push(line);
            }
            heard
        });
        let env = Arc::new(ResolvedEnv {
            vars: EnvMap::new(),
            source: EnvSource::Fallback {
                reason: "test".into(),
            },
            warnings: Vec::new(),
            resolved_at_ms: 0,
        });
        let result = run(errand, launch(), "/empty".into(), env, &*spawner, "9.9.9").await;
        drop(spawner);
        (result, agent.await.expect("the program ends"))
    }

    fn reply(asked: &Value, result: Value) -> Vec<String> {
        vec![json!({"jsonrpc": "2.0", "id": asked["id"], "result": result}).to_string()]
    }

    fn refuse(asked: &Value, message: &str) -> Vec<String> {
        vec![
            json!({"jsonrpc": "2.0", "id": asked["id"], "error": {"code": -32603, "message": message}})
                .to_string(),
        ]
    }

    fn hello() -> Value {
        json!({
            "protocolVersion": 1,
            "agentCapabilities": {"loadSession": true, "promptCapabilities": {"image": true}},
            "agentInfo": {"name": "tool", "title": "The \u{202e}tool", "version": "1.2.3"},
            "authMethods": [
                {"id": "browser", "name": "Log in", "description": "Opens\na page"},
                {"id": "tui", "name": "Terminal", "type": "terminal", "args": ["login"]},
            ],
        })
    }

    #[tokio::test(start_paused = true)]
    async fn asking_sends_initialize_and_nothing_else() {
        let (said, heard) = with(Errand::Ask, |asked| {
            let mut lines = vec![
                "Welcome!".to_owned(),
                json!({"jsonrpc": "2.0", "id": "mine", "method": "fs/read_text_file", "params": {}})
                    .to_string(),
                json!({"jsonrpc": "2.0", "method": "session/update", "params": {}}).to_string(),
            ];
            if asked["method"] == "initialize" {
                lines.extend(reply(asked, hello()));
                lines
            } else {
                Vec::new()
            }
        })
        .await;
        let said = answer(&said.expect("it answered"), 7);
        assert_eq!(said.name.as_deref(), Some("The tool"));
        assert_eq!(said.version.as_deref(), Some("1.2.3"));
        assert!(said.images && said.resumes && said.at == 7);
        assert_eq!(said.sign_in.len(), 2);
        assert_eq!(said.sign_in[0].description.as_deref(), Some("Opens a page"));
        assert_eq!(heard.len(), 2, "{heard:?}");
        assert_eq!(heard[0]["params"], requests::initialize("9.9.9"));
        // What it asked for is refused: there is no chat.
        assert_eq!(heard[1]["id"], "mine");
        assert_eq!(heard[1]["error"]["code"], -32601);
    }

    #[tokio::test(start_paused = true)]
    async fn whatever_does_not_speak_the_protocol_is_told_apart() {
        let says = async |answers: fn(&Value) -> Vec<String>| {
            with(Errand::Ask, answers).await.0.unwrap_err().message
        };
        let late = says(|_| Vec::new()).await;
        assert_eq!(late, "It did not answer within 60 seconds.");
        let help = says(|_| vec!["Usage: tool [command]".into()]).await;
        assert!(help.contains("such as acp or --acp"), "{help}");
        let refused = says(|asked| refuse(asked, "config\nbroken")).await;
        assert_eq!(refused, "It refused to start: config broken");
        let newer = says(|asked| reply(asked, json!({"protocolVersion": 2}))).await;
        assert!(newer.contains("speaks version 2 of"), "{newer}");
        let nothing = says(|asked| reply(asked, json!({}))).await;
        assert!(nothing.contains("did not say which version"), "{nothing}");
    }

    #[tokio::test(start_paused = true)]
    async fn an_agent_that_ends_says_so_with_its_last_words() {
        let (spawner, mut ends) = FakeSpawner::new();
        let agent = tokio::spawn(async move {
            let mut end = ends.recv().await.expect("a program");
            end.from_client.recv().await;
            // Dropped: its output ends and it is gone.
        });
        let env = Arc::new(ResolvedEnv {
            vars: EnvMap::new(),
            source: EnvSource::Fallback {
                reason: "test".into(),
            },
            warnings: Vec::new(),
            resolved_at_ms: 0,
        });
        let refused = run(Errand::Ask, launch(), "/empty".into(), env, &*spawner, "1")
            .await
            .unwrap_err();
        assert_eq!(refused.message, "It ended before it answered.");
        agent.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_sign_in_is_the_agents_own_and_only_one_it_offers() {
        let (signed_in, heard) = with(Errand::SignIn("browser"), |asked| {
            match asked["method"].as_str() {
                Some("initialize") => reply(asked, hello()),
                Some("authenticate") => reply(asked, json!({})),
                _ => Vec::new(),
            }
        })
        .await;
        assert!(signed_in.is_ok());
        assert_eq!(heard.len(), 2);
        assert_eq!(heard[1]["params"], json!({"methodId": "browser"}));

        // A terminal method, or one it never named, is not sent.
        for method in ["tui", "other"] {
            let (refused, heard) =
                with(Errand::SignIn(method), |asked| reply(asked, hello())).await;
            assert!(refused.unwrap_err().message.contains("does not offer"));
            assert_eq!(heard.len(), 1);
        }

        let (refused, _) = with(Errand::SignIn("browser"), |asked| {
            if asked["method"] == "initialize" {
                reply(asked, hello())
            } else {
                refuse(asked, "the page was closed")
            }
        })
        .await;
        assert_eq!(
            refused.unwrap_err().message,
            "The sign-in did not work: the page was closed"
        );
        let (late, _) = with(Errand::SignIn("browser"), |asked| {
            if asked["method"] == "initialize" {
                reply(asked, hello())
            } else {
                Vec::new()
            }
        })
        .await;
        assert!(late.unwrap_err().message.contains("within 10 minutes"));
    }

    #[test]
    fn an_answer_is_cut_to_size() {
        let methods: Vec<Value> = (0..40)
            .map(|number| json!({"id": format!("m{number}"), "name": "x".repeat(500)}))
            .chain([json!({"id": "y".repeat(500), "name": "long id"})])
            .collect();
        let reply = InitializeReply::parse(&json!({
            "protocolVersion": 1, "authMethods": methods,
            "agentInfo": {"name": "n".repeat(500), "version": "v".repeat(500)},
        }));
        let said = answer(&reply, 0);
        assert_eq!(said.sign_in.len(), MAX_METHODS);
        assert_eq!(said.sign_in[0].name.chars().count(), 60);
        assert_eq!(said.name.unwrap().chars().count(), 60);
        assert_eq!(said.version.unwrap().chars().count(), 40);
    }
}
