//! A chat's agent and the person are told apart when a program calls Ghost at its door on this
//! computer (session/caller.rs): by the chat's name in what the agent starts, and by the process
//! that called.

use std::net::{SocketAddr, TcpListener, TcpStream};

use super::*;
use crate::agent_terminals::{AgentTerminals, ShellKind, StartSpec, quiet_env, shells};
use ghost_process::peer::Ends;

/// The chat's name in each start's environment.
type Marks = Arc<Mutex<Vec<Option<String>>>>;

struct Recording {
    inner: Arc<dyn DriverFactory>,
    marks: Marks,
}

struct RecordingDriver {
    inner: Box<dyn AgentDriver>,
    marks: Marks,
}

impl DriverFactory for Recording {
    fn create(&self, kind: ghost_protocol::DriverKind) -> Box<dyn AgentDriver> {
        Box::new(RecordingDriver {
            inner: self.inner.create(kind),
            marks: Arc::clone(&self.marks),
        })
    }
}

impl AgentDriver for RecordingDriver {
    fn run(self: Box<Self>, ctx: DriverContext) -> BoxFuture<'static, DriverExit> {
        let mark = ctx
            .setup
            .launch
            .set_env
            .iter()
            .find(|(name, _)| name == "GHOST_CHAT")
            .map(|(_, value)| value.to_string_lossy().into_owned());
        lock(&self.marks).push(mark);
        self.inner.run(ctx)
    }
}

#[tokio::test]
async fn every_agent_starts_with_its_own_chats_name() {
    let marks = Marks::default();
    let (first, _one) = ScriptedDriver::new(vec![ready_step("n1")]);
    let (second, _two) = ScriptedDriver::new(vec![ready_step("n2")]);
    let rig = rig_with(
        Arc::new(Recording {
            inner: ghost_drivers::testing::ScriptedDriverFactory::new(vec![first, second]),
            marks: Arc::clone(&marks),
        }),
        WriterConfig::STANDARD,
        Knobs::STANDARD,
    );
    let mut chats = Vec::new();
    for _ in 0..2 {
        let chat = rig
            .manager
            .create_chat("mock", &rig.folder)
            .await
            .expect("chat");
        status(&rig, &chat.id, SessionStatus::Ready).await;
        chats.push(Some(chat.id));
    }
    assert_eq!(*lock(&marks), chats);
}

fn accepted(listener: &TcpListener) -> (TcpStream, Ends) {
    let (stream, there) = listener.accept().expect("accept");
    let (SocketAddr::V4(here), SocketAddr::V4(there)) =
        (stream.local_addr().expect("address"), there)
    else {
        panic!("an IPv4 connection");
    };
    (stream, Ends { here, there })
}

/// A command Ghost runs for a chat's agent is that chat's, whatever its environment says; a
/// program of the person's is nobody's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_run_for_an_agent_is_its_chats_and_this_test_is_nobodys() {
    let rig = rig(Vec::new(), WriterConfig::STANDARD, Knobs::STANDARD);
    let env = Arc::new(ResolvedEnv {
        vars: ghost_process::process_env(),
        source: EnvSource::Fallback {
            reason: "test".into(),
        },
        warnings: Vec::new(),
        resolved_at_ms: 0,
    });
    let terminals = AgentTerminals::new(
        ghost_process::Spawner::new(
            ghost_process::LeftoverRegistry::disabled(),
            Handle::current(),
        ),
        Handle::current(),
    );
    rig.manager.set_agent_terminals(Some(terminals.clone()));
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind");
    let address = listener.local_addr().expect("address");
    let shell = shells(&env).into_iter().next().expect("a shell");
    let port = address.port();
    let command = match shell.kind {
        ShellKind::PowerShell => format!(
            "$held = New-Object Net.Sockets.TcpClient('127.0.0.1', {port}); Start-Sleep -Seconds 120"
        ),
        _ => format!("exec 3<>/dev/tcp/127.0.0.1/{port}; sleep 120"),
    };
    let terminal = terminals
        .start(StartSpec {
            check: None,
            masker: Default::default(),
            chat_id: "c7".into(),
            command,
            shell,
            folder: rig.folder.clone(),
            env,
            set_env: quiet_env(),
            guard: Box::new(()),
        })
        .await
        .expect("started");
    let taken = listener.try_clone().expect("clone");
    let (_theirs, ends) = tokio::time::timeout(
        Duration::from_secs(60),
        tokio::task::spawn_blocking(move || accepted(&taken)),
    )
    .await
    .expect("the command connects")
    .expect("join");
    assert_eq!(
        rig.manager.chat_of_caller(ends).await.expect("told"),
        Some("c7".into())
    );

    let _own = TcpStream::connect(address).expect("connect");
    let (_held, ends) = accepted(&listener);
    assert_eq!(rig.manager.chat_of_caller(ends).await.expect("told"), None);
    terminals.stop(&terminal);
}
