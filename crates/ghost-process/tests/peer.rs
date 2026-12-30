//! Who is at the other end of a connection, against the real OS: a program an agent started is
//! told from one it did not, also when the program's own parent is gone.

#[cfg(test)]
mod common;

use std::net::{SocketAddr, TcpListener, TcpStream};
use std::time::Duration;

use common::{Reaper, launch, read_pids, spec};
use ghost_process::peer::{Ends, caller};
use ghost_process::{
    LeftoverRegistry, ProcessControl, ProcessSpawner, ProtocolLog, SpawnedProcess, Spawner,
};
use tokio::runtime::Handle;

#[cfg(test)]
async fn started(args: &[&str], folder: &std::path::Path) -> SpawnedProcess {
    Spawner::new(LeftoverRegistry::disabled(), Handle::current())
        .spawn(spec(launch(args), folder), ProtocolLog::disabled())
        .await
        .expect("spawn")
}

#[cfg(test)]
async fn accepted(listener: &TcpListener) -> (TcpStream, Ends) {
    let listener = listener.try_clone().expect("clone");
    let (stream, there) = tokio::time::timeout(
        Duration::from_secs(30),
        tokio::task::spawn_blocking(move || listener.accept()),
    )
    .await
    .expect("a connection in time")
    .expect("join")
    .expect("accept");
    let (SocketAddr::V4(here), SocketAddr::V4(there)) =
        (stream.local_addr().expect("address"), there)
    else {
        panic!("an IPv4 connection");
    };
    (stream, Ends { here, there })
}

#[cfg(test)]
async fn of(ends: Ends, trees: &[&ProcessControl]) -> std::io::Result<Option<usize>> {
    let trees: Vec<ProcessControl> = trees.iter().map(|tree| (*tree).clone()).collect();
    tokio::task::spawn_blocking(move || caller(ends, &trees))
        .await
        .expect("join")
}

#[tokio::test]
async fn a_program_an_agent_started_is_told_from_one_it_did_not() {
    let folder = tempfile::tempdir().expect("tempdir");
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind");
    let port = listener.local_addr().expect("address").port().to_string();
    let mut reaper = Reaper::new();

    let idle = started(&["hang"], folder.path()).await;
    reaper.hold(idle.control.pid());
    let agent = started(&["connect", &port], folder.path()).await;
    reaper.hold(agent.control.pid());
    let (_held, ends) = accepted(&listener).await;
    assert_eq!(
        of(ends, &[&idle.control, &agent.control])
            .await
            .expect("told"),
        Some(1),
        "the second agent called"
    );
    assert_eq!(
        of(ends, &[&idle.control]).await.expect("told"),
        None,
        "an agent that did not call is not taken for the caller"
    );

    // The person's own program: this test.
    let own = TcpStream::connect(listener.local_addr().expect("address")).expect("connect");
    let (_held, ends) = accepted(&listener).await;
    assert_eq!(
        of(ends, &[&idle.control, &agent.control])
            .await
            .expect("told"),
        None
    );
    // One that is gone cannot be told, and that is said instead of a guess.
    drop(own);
    drop(_held);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(of(ends, &[&agent.control]).await.is_err());
    // Without an agent there is nobody to take it for.
    assert_eq!(of(ends, &[]).await.expect("told"), None);
}

/// The program's own parent may be gone by the time it calls (`cmd /c start`, a shell that ended).
#[tokio::test]
async fn a_program_whose_parent_is_gone_is_still_its_agents() {
    let folder = tempfile::tempdir().expect("tempdir");
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind");
    let port = listener.local_addr().expect("address").port().to_string();
    let pidfile = folder.path().join("orphan.pid");
    let mut reaper = Reaper::new();
    let agent = started(
        &["connect", &port, &pidfile.to_string_lossy()],
        folder.path(),
    )
    .await;
    reaper.hold(agent.control.pid());
    let (_held, ends) = accepted(&listener).await;
    let pids = read_pids(&pidfile).await;
    reaper.hold(pids[0]);
    common::wait_gone(pids[1], common::GONE_WITHIN).await;
    assert_eq!(of(ends, &[&agent.control]).await.expect("told"), Some(0));
}
