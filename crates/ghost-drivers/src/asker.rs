//! The start of an asker: the agent of a side chat, which reads and changes nothing
//! (docs/side-chat.md).
//!
//! Every connection that can hold its agent to that has a lock of its own, made of the agent's own
//! switches: Claude Code's (`claude::asker`), Codex' (`codex::asker`) and Pi's (`pi::asker`). What
//! they have in common is here: which connections have a lock, and what the start of an asker must
//! never hold. A start that holds it anyway fails before a process exists, and a connection
//! without a lock refuses an asker, so a slip above this layer costs a question and never a file.

use crate::driver::{DriverError, DriverExit, SessionSetup};
use ghost_protocol::{Autonomy, DriverKind, ErrorKind};

/// Whether Ghost can hold this connection's agent to reading. The demo agent has no tools at all.
pub fn can_ask(kind: DriverKind) -> bool {
    matches!(
        kind,
        DriverKind::Claude | DriverKind::Codex | DriverKind::Pi | DriverKind::Mock
    )
}

/// What a connection without a lock answers an asker's start with, before a process exists.
pub(crate) fn refused(setup: &SessionSetup) -> Option<DriverExit> {
    setup.native_start.read_only.then(|| {
        DriverExit::StartFailed(error(
            "This agent cannot be kept from changing files, so it may not answer in a side chat. Choose Claude Code, Codex or Pi.",
        ))
    })
}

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
pub(crate) fn check(setup: &SessionSetup) -> Result<(), DriverError> {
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

    #[tokio::test(start_paused = true)]
    async fn only_connections_with_a_lock_may_answer() {
        for kind in [
            DriverKind::Claude,
            DriverKind::Codex,
            DriverKind::Pi,
            DriverKind::Mock,
        ] {
            assert!(can_ask(kind), "{kind:?}");
        }
        for (kind, dialect) in [
            (DriverKind::Acp, "generic"),
            (DriverKind::Headless, "grok-stream"),
        ] {
            assert!(!can_ask(kind), "{kind:?}");
            let (_tx, commands) = mpsc::unbounded_channel();
            let (events, _rx) = event_channel();
            let mut setup = asker();
            setup.dialect = dialect.into();
            let exit = StandardDriverFactory
                .create(kind)
                .run(DriverContext {
                    commands,
                    events,
                    spawner: Arc::new(NoProcess),
                    setup,
                })
                .await;
            let DriverExit::StartFailed(error) = exit else {
                panic!("{kind:?}: {exit:?}");
            };
            assert!(error.message.contains("may not answer"), "{kind:?}");
        }
    }
}
