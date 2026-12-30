//! The start of an asker: the agent of a side chat, which reads and changes nothing
//! (docs/side-chat.md).
//!
//! Every connection that can hold its agent to that has a lock of its own, made of the agent's own
//! switches, and every one is closed until proven: the agent must say of itself that it has the lock
//! and nothing more before anything it answers is taken in, and silence is a no. What the locks have
//! in common is here: which connections have one, what the start of an asker must never hold, and how
//! one that broke is stopped. A start that is not an asker's, or on a connection without a lock,
//! fails before a process exists, so a slip above this layer costs a question and never a file.

use crate::driver::{DriverError, DriverExit, SessionSetup};
use ghost_process::ShutdownPlan;
use ghost_protocol::mcp::McpTransport;
use ghost_protocol::{Autonomy, DriverKind, ErrorKind, ToolKind};
use serde_json::{Value, json};
use std::time::Duration;

/// Whether Ghost can hold this connection's agent to reading: only where its driver enforces a
/// lock (the table test below proves each). A new connection does not compile until somebody
/// decides.
pub fn can_ask(kind: DriverKind) -> bool {
    match kind {
        // The demo agent only tells stories. An asker of it leaves the ones with tools out.
        DriverKind::Claude | DriverKind::Codex | DriverKind::Mock | DriverKind::Pi => true,
        DriverKind::Acp | DriverKind::Headless => false,
    }
}

/// Whether it can be held to answering as well: an asker without any tool, not even one that
/// reads (docs/instructions.md, "Rules from your chats"). The same table proves each.
pub fn can_only_answer(kind: DriverKind) -> bool {
    match kind {
        DriverKind::Claude | DriverKind::Codex | DriverKind::Mock => true,
        DriverKind::Acp | DriverKind::Headless | DriverKind::Pi => false,
    }
}

/// The first thing every driver does with a start. One that is no asker's passes. An asker's is
/// looked through, and refused on a connection without a lock.
pub(crate) fn admit(kind: DriverKind, setup: &SessionSetup) -> Result<(), DriverExit> {
    let start = &setup.native_start;
    if !start.read_only {
        // Without tools and not an asker's: whoever asked for it would get an ordinary agent.
        return if start.no_tools {
            Err(DriverExit::StartFailed(error(
                "Only an asker starts without tools.",
            )))
        } else {
            Ok(())
        };
    }
    if !can_ask(kind) || (start.no_tools && !can_only_answer(kind)) {
        return Err(DriverExit::StartFailed(error(
            "This agent cannot be kept from changing files, so it may not answer in a side chat. Choose another agent for it.",
        )));
    }
    check(setup).map_err(DriverExit::StartFailed)
}

/// The program of Ghost's reading server, for an agent that reads with nothing else. Without it
/// there is no asker.
pub(crate) fn reader(agent: &str, setup: &SessionSetup) -> Result<Value, DriverError> {
    let server = setup
        .mcp_servers
        .iter()
        .find(|server| crate::mcp::managed_files(server));
    match server.map(|server| &server.definition.transport) {
        Some(McpTransport::Stdio { command, args }) => Ok(json!({"command":command,"args":args})),
        _ => Err(error(&format!(
            "Ghost's reading tools are missing, so {agent} could not read the project's files."
        ))),
    }
}

/// How a call of a tool of Ghost's reading server reads in the chat. `None` for any other tool.
pub(crate) fn reading(tool: &str, input: Option<&Value>) -> Option<(ToolKind, String)> {
    let said = |key: &str| {
        let said = input?[key].as_str()?.trim();
        (!said.is_empty()).then(|| said.chars().take(120).collect::<String>())
    };
    let name = |path: String| {
        let end = path.trim_end_matches(['/', '\\']);
        end.rsplit(['/', '\\']).next().unwrap_or(end).to_owned()
    };
    let (kind, words) = match tool {
        "read_file" => (
            ToolKind::Read,
            said("path").map(|path| format!("Read {}", name(path))),
        ),
        "search_files" => (
            ToolKind::Search,
            said("pattern").map(|pattern| format!("Search for {pattern}")),
        ),
        "list_files" => (
            ToolKind::Search,
            said("glob")
                .map(|glob| format!("Find {glob}"))
                .or_else(|| said("path").map(|path| format!("List {}", name(path)))),
        ),
        _ => return None,
    };
    let plain = match tool {
        "read_file" => "Read a file",
        "search_files" => "Search the files",
        _ => "List the folder",
    };
    Some((kind, words.unwrap_or_else(|| plain.into())))
}

/// What an asker is told when what its agent says of itself is not the lock.
pub(crate) fn broken(agent: &str, fault: &str) -> DriverError {
    DriverError {
        kind: ErrorKind::AgentError,
        message: format!(
            "{agent} did not keep to reading: {fault}. Ghost stopped it. Ask again, and if this comes back, update {agent} or choose another agent."
        ),
        detail: None,
    }
}

/// How such an agent is stopped: at once. The usual stop leaves it five seconds.
pub(crate) const STOP_NOW: ShutdownPlan = ShutdownPlan {
    stdin_eof_grace: Duration::ZERO,
    sigterm_grace: Duration::ZERO,
    kill_confirm: Duration::from_secs(2),
};

/// What an asker is refused while it runs: another access level, a workflow, a rewind.
pub(crate) const READS_ONLY: &str = "A side chat can read and nothing else.";

fn error(message: &str) -> DriverError {
    DriverError {
        kind: ErrorKind::ProtocolError,
        message: message.into(),
        detail: None,
    }
}

/// Why this start is not an asker's, if it asks for anything an asker must not have.
fn check(setup: &SessionSetup) -> Result<(), DriverError> {
    let start = &setup.native_start;
    if setup.autonomy != Autonomy::Ask
        || setup.desired.contains_key(crate::controls::ACCESS)
        || setup.desired.contains_key(crate::controls::WORKFLOW)
    {
        return Err(error("A side chat has no access level and no workflow."));
    }
    // The chat it asks about is copied, never continued: an asker that opened that very session
    // would write its questions into it.
    if setup.resume.is_some() && !start.fork {
        return Err(error("A side chat never continues the chat it asks about."));
    }
    if start.resume_at.is_some() || start.file_checkpointing {
        return Err(error("A side chat keeps no checkpoints."));
    }
    if setup
        .mcp_servers
        .iter()
        .any(|server| !crate::mcp::managed_files(server))
    {
        return Err(error("A side chat starts without any other tools."));
    }
    let more =
        !setup.mcp_servers.is_empty() || !setup.add_dirs.is_empty() || setup.resume.is_some();
    if start.no_tools && more {
        return Err(error(
            "An agent that only answers starts with nothing but the question.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver::{
        AgentSpawner, DriverContext, DriverFactory, NativeStartOptions, event_channel,
    };
    use crate::factory::StandardDriverFactory;
    use futures::future::BoxFuture;
    use ghost_process::{SpawnError, SpawnSpec, SpawnedProcess};
    use ghost_protocol::session::ConfigValue;
    use std::sync::Arc;
    use tokio::sync::mpsc;

    /// For a start that must fail before there is a process.
    struct NoProcess;

    impl AgentSpawner for NoProcess {
        fn spawn(&self, _: SpawnSpec) -> BoxFuture<'static, Result<SpawnedProcess, SpawnError>> {
            panic!("a process was started")
        }
    }

    fn asker() -> SessionSetup {
        let mut setup = crate::claude::test_setup();
        setup.native_start = NativeStartOptions {
            read_only: true,
            ..Default::default()
        };
        setup
    }

    #[test]
    fn a_call_of_the_reader_says_what_it_looks_at() {
        for (tool, input, kind, says) in [
            (
                "read_file",
                json!({"path":"src/deep/main.rs"}),
                ToolKind::Read,
                "Read main.rs",
            ),
            (
                "read_file",
                json!({"path":r"C:\work\src\"}),
                ToolKind::Read,
                "Read src",
            ),
            ("read_file", json!({}), ToolKind::Read, "Read a file"),
            (
                "search_files",
                json!({"pattern":"fn run","path":"src"}),
                ToolKind::Search,
                "Search for fn run",
            ),
            (
                "search_files",
                json!({"pattern":7}),
                ToolKind::Search,
                "Search the files",
            ),
            (
                "list_files",
                json!({"glob":"**/*.rs","path":"src"}),
                ToolKind::Search,
                "Find **/*.rs",
            ),
            (
                "list_files",
                json!({"path":"src/deep"}),
                ToolKind::Search,
                "List deep",
            ),
            (
                "list_files",
                json!({"path":" "}),
                ToolKind::Search,
                "List the folder",
            ),
        ] {
            let read = reading(tool, Some(&input)).unwrap();
            assert_eq!(read, (kind, says.to_owned()), "{tool} {input}");
        }
        assert_eq!(reading("read_file", None).unwrap().1, "Read a file");
        let long = json!({"pattern":"x".repeat(5_000)});
        assert!(reading("search_files", Some(&long)).unwrap().1.len() < 200);
        for other in ["read", "bash", "write_file", ""] {
            assert!(reading(other, Some(&json!({"path":"a"}))).is_none());
        }
    }

    #[test]
    fn an_asker_starts_with_nothing_but_its_reading() {
        assert!(check(&asker()).is_ok());
        let mut forked = asker();
        forked.resume = Some("019a0000-0000-7000-8000-000000000009".into());
        forked.native_start.fork = true;
        assert!(check(&forked).is_ok());
        let mut reads = asker();
        reads.mcp_servers = vec![crate::mcp::tests::files()];
        assert!(check(&reads).is_ok());
    }

    #[test]
    fn whatever_an_asker_must_not_have_fails_its_start() {
        type Slip = fn(&mut SessionSetup);
        let slips: [(&str, Slip); 9] = [
            ("full access", |s| s.autonomy = Autonomy::FullAuto),
            ("edits", |s| s.autonomy = Autonomy::AutoEdit),
            ("an access choice", |s| {
                s.desired.insert(
                    crate::controls::ACCESS.into(),
                    ConfigValue::Choice {
                        value: "acceptEdits".into(),
                    },
                );
            }),
            ("a workflow", |s| {
                s.desired.insert(
                    crate::controls::WORKFLOW.into(),
                    ConfigValue::Choice {
                        value: "execute".into(),
                    },
                );
            }),
            ("the chat's own session", |s| {
                s.resume = Some("019a0000-0000-7000-8000-000000000009".into());
            }),
            ("an earlier point", |s| {
                s.resume = Some("019a0000-0000-7000-8000-000000000009".into());
                s.native_start.fork = true;
                s.native_start.resume_at = Some("019a0000-0000-7000-8000-000000000008".into());
            }),
            ("checkpoints", |s| s.native_start.file_checkpointing = true),
            ("another server", |s| {
                s.mcp_servers = vec![crate::mcp::tests::server()];
            }),
            ("another server beside its own", |s| {
                s.mcp_servers = vec![crate::mcp::tests::files(), crate::mcp::tests::server()];
            }),
        ];
        for (name, slip) in slips {
            let mut setup = asker();
            slip(&mut setup);
            assert!(check(&setup).is_err(), "{name}");
        }
    }

    /// Every connection there is. A new one does not compile here either.
    const EVERY: [DriverKind; 6] = {
        use DriverKind::{Acp, Claude, Codex, Headless, Mock, Pi};
        match Acp {
            Acp | Claude | Codex | Headless | Mock | Pi => [Acp, Claude, Codex, Headless, Mock, Pi],
        }
    };

    async fn started(kind: DriverKind, setup: SessionSetup) -> DriverExit {
        let (_tx, commands) = mpsc::unbounded_channel();
        let (events, _rx) = event_channel();
        StandardDriverFactory
            .create(kind)
            .run(DriverContext {
                commands,
                events,
                spawner: Arc::new(NoProcess),
                setup,
            })
            .await
    }

    /// An asker that only answers has less than one that reads, and nobody else starts without
    /// tools: an agent somebody took for one would have all of its own.
    #[tokio::test(start_paused = true)]
    async fn without_tools_an_asker_has_nothing_but_the_question_and_nobody_else_starts() {
        let mut bare = asker();
        bare.native_start.no_tools = true;
        assert!(check(&bare).is_ok());
        type Slip = fn(&mut SessionSetup);
        let slips: [(&str, Slip); 5] = [
            ("not an asker's", |s| s.native_start.read_only = false),
            ("the reading server", |s| {
                s.mcp_servers = vec![crate::mcp::tests::files()];
            }),
            ("a folder", |s| s.add_dirs = vec!["/also".into()]),
            ("a chat's copy", |s| {
                s.resume = Some("019a0000-0000-7000-8000-000000000009".into());
                s.native_start.fork = true;
            }),
            ("full access", |s| s.autonomy = Autonomy::FullAuto),
        ];
        for kind in EVERY {
            for (name, slip) in slips {
                let mut setup = bare.clone();
                if kind == DriverKind::Headless {
                    setup.dialect = "grok-stream".into();
                }
                slip(&mut setup);
                let exit = started(kind, setup).await;
                assert!(
                    matches!(exit, DriverExit::StartFailed(_)),
                    "{kind:?}, {name}: {exit:?}"
                );
            }
            if can_only_answer(kind) {
                match kind {
                    DriverKind::Claude => crate::claude::a_tool_is_a_no().await,
                    DriverKind::Codex => crate::codex::a_tool_is_a_no().await,
                    // What it plays has no tools for any asker.
                    DriverKind::Mock => {}
                    kind => panic!("{kind:?} may answer, and nothing here proves its lock"),
                }
                continue;
            }
            let mut setup = bare.clone();
            if kind == DriverKind::Headless {
                setup.dialect = "grok-stream".into();
            }
            let exit = started(kind, setup).await;
            assert!(matches!(exit, DriverExit::StartFailed(_)), "{kind:?}");
        }
    }

    /// The rule for every connection: started as an asker's it is proven to hold the lock, or it
    /// refuses before a process exists. Nothing in between.
    #[tokio::test(start_paused = true)]
    async fn every_connection_holds_the_lock_or_refuses() {
        for kind in EVERY {
            if can_ask(kind) {
                match kind {
                    DriverKind::Claude => crate::claude::silence_is_a_no().await,
                    DriverKind::Codex => crate::codex::silence_is_a_no().await,
                    DriverKind::Pi => crate::pi::silence_is_a_no().await,
                    DriverKind::Mock => crate::mock_driver::an_asker_only_talks().await,
                    kind => panic!("{kind:?} may answer, and nothing here proves its lock"),
                }
                // Whatever its lock, it is never started with more than an asker may have.
                let mut loose = asker();
                loose.autonomy = Autonomy::FullAuto;
                assert!(
                    matches!(started(kind, loose).await, DriverExit::StartFailed(_)),
                    "{kind:?}"
                );
                continue;
            }
            let mut setup = asker();
            if kind == DriverKind::Headless {
                setup.dialect = "grok-stream".into();
            }
            let exit = started(kind, setup).await;
            let DriverExit::StartFailed(error) = exit else {
                panic!("{kind:?}: {exit:?}");
            };
            assert!(error.message.contains("may not answer"), "{kind:?}");
        }
    }
}
