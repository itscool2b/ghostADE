//! Local ownership of the service. The control socket is inside a private directory. Both ends
//! verify the other process's effective uid. Only the remote service speaks to the relay.

use ghost_host::headless::{EnvChoice, Headless, HeadlessConfig, Roots};
use ghost_serve::{Command, Host, Result, VERSION, account, command, qr, unit};
use rustix::process::geteuid;
use std::{
    env, fs,
    io::{self, IsTerminal, Write},
    os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    signal::unix::{SignalKind, signal},
    time::timeout,
};

const PRIVATE: &str = "Use a private, user-owned ~/.local/share/ghost-serve folder with mode 0700.";
const AWAY: &str = "No Ghost server is reachable. Start ghost serve or its user service first.";
const LOCAL: &str = "The local server could not complete the request.";
const MISSING: &str = "Use a private terminal to sign in.";

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
pub async fn run(mut words: Vec<String>) -> Result<()> {
    let root = words.first().is_some_and(|w| w == "--allow-root");
    if root {
        words.remove(0);
    }
    if geteuid().is_root() && !root {
        return Err("Run Ghost as your ordinary Linux user. Only --allow-root permits root.");
    }
    let _ = rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o077));
    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or(PRIVATE)?;
    let data = home.join(".local/share/ghost-serve");
    private(&data)?;
    if words
        .first()
        .is_some_and(|word| word == "--ghost-bot-helper")
    {
        ghost_host::bot_helper::run(Some(data));
        return Ok(());
    }
    if words == ["update"] {
        if let Some(version) = crate::update::install(&home).await? {
            println!("Installed Ghost {version}. Restart the server when its work is done.");
        } else {
            println!("Ghost {} is up to date.", VERSION.trim());
        }
        return Ok(());
    }
    let auto = words == ["--auto-update"] || words == ["--install", "--auto-update"];
    if auto && geteuid().is_root() {
        return Err("Updates require a regular Linux user.");
    }
    if (words.len() == 1 && matches!(words[0].as_str(), "--install" | "--uninstall"))
        || words == ["--install", "--auto-update"]
    {
        if geteuid().is_root() {
            return Err("Install the user service as your ordinary Linux user.");
        }
        let exe = env::current_exe().map_err(|_| "Could not find the Ghost executable.")?;
        let remove = words[0] == "--uninstall";
        let path = home.join(".config/systemd/user/ghost.service");
        if remove && data.join("control.sock").exists() {
            return Err("First run systemctl --user disable --now ghost.service.");
        }
        unit::write(
            &path,
            exe.to_str().ok_or("Use a UTF-8 path to the executable.")?,
            remove,
            auto,
        )?;
        if remove {
            println!(
                "Removed the user unit. Run systemctl --user daemon-reload. Your profile is unchanged."
            );
        } else {
            println!(
                "Installed the user unit. Run systemctl --user daemon-reload and systemctl --user enable --now ghost.service. To keep it running after logout, run loginctl enable-linger."
            );
        }
        return Ok(());
    }
    if words.is_empty() || auto {
        return serve(&data, auto.then_some(&home)).await;
    }
    let socket = data.join("control.sock");
    let request = if words == ["sign-in"] {
        client(&socket, Command::Status).await?;
        login().await?
    } else {
        command(&words, io::stdout().is_terminal())?
    };
    let pair = matches!(request, Command::Pair);
    let reply = client(&socket, request).await?;
    if pair {
        println!(
            "Open this single-use link on your own device.\n{}",
            qr(&reply)?
        );
    }
    println!("{reply}");
    Ok(())
}

fn private(path: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
        .map_err(|_| PRIVATE)?;
    let metadata = path.symlink_metadata().map_err(|_| PRIVATE)?;
    if !metadata.is_dir()
        || metadata.mode() & 0o077 != 0
        || metadata.uid() != geteuid().as_raw()
        || path.canonicalize().map_err(|_| PRIVATE)? != path
    {
        return Err(PRIVATE);
    }
    Ok(())
}

async fn login() -> Result<Command> {
    if !(io::stdin().is_terminal() && io::stderr().is_terminal() && io::stdout().is_terminal()) {
        return Err(MISSING);
    }
    eprint!("Email address ");
    io::stderr().flush().map_err(|_| MISSING)?;
    let mut email = String::new();
    io::stdin().read_line(&mut email).map_err(|_| MISSING)?;
    let email = email.trim().to_owned();
    account::start(&email).await?;
    let output = tokio::process::Command::new("/usr/bin/systemd-ask-password")
        .args(["--timeout=120", "--echo=no", "Six-digit code from Ghost"])
        .stdin(Stdio::inherit())
        .stderr(Stdio::inherit())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|_| "Use systemd-ask-password to enter the code privately.")?;
    if !output.status.success() {
        return Err("Sign-in was cancelled.");
    }
    let code = String::from_utf8(output.stdout)
        .map_err(|_| MISSING)?
        .trim()
        .to_owned();
    Ok(Command::SignIn { email, code })
}

fn owner(stream: &UnixStream) -> bool {
    stream
        .peer_cred()
        .is_ok_and(|cred| cred.uid() == geteuid().as_raw())
}

async fn client(path: &Path, request: Command) -> Result<String> {
    timeout(Duration::from_secs(60), async {
        let mut socket = UnixStream::connect(path).await.map_err(|_| AWAY)?;
        if !owner(&socket) {
            return Err(PRIVATE);
        }
        let request = serde_json::to_vec(&request).map_err(|_| LOCAL)?;
        socket.write_all(&request).await.map_err(|_| LOCAL)?;
        socket.shutdown().await.map_err(|_| LOCAL)?;
        let mut reply = Vec::new();
        socket
            .take(128 * 1024)
            .read_to_end(&mut reply)
            .await
            .map_err(|_| LOCAL)?;
        let (ok, text): (bool, String) = serde_json::from_slice(&reply).map_err(|_| LOCAL)?;
        if !ok {
            eprintln!("{text}");
            return Err(LOCAL);
        }
        Ok(text)
    })
    .await
    .map_err(|_| LOCAL)?
}

async fn request(host: &Host, mut connection: UnixStream) -> Result<()> {
    if !owner(&connection) {
        return Err(PRIVATE);
    }
    let mut buffer = vec![];
    let bytes = timeout(
        Duration::from_secs(3),
        (&mut connection).take(8193).read_to_end(&mut buffer),
    )
    .await
    .map_err(|_| LOCAL)?
    .map_err(|_| LOCAL)?;
    if bytes > 8192 {
        return Err(LOCAL);
    }
    let request = serde_json::from_slice(&buffer).map_err(|_| LOCAL)?;
    let reply = match host.answer(request).await {
        Ok(text) => (true, text),
        Err(reason) => (false, reason.to_owned()),
    };
    let body = serde_json::to_vec(&reply).map_err(|_| LOCAL)?;
    timeout(Duration::from_secs(3), connection.write_all(&body))
        .await
        .map_err(|_| LOCAL)?
        .map_err(|_| LOCAL)
}

async fn serve(data: &Path, updates: Option<&Path>) -> Result<()> {
    let mut term = signal(SignalKind::terminate()).map_err(|_| LOCAL)?;
    let mut interrupt = signal(SignalKind::interrupt()).map_err(|_| LOCAL)?;
    let session = Headless::start(HeadlessConfig {
        roots: Roots {
            machine: data.into(),
            profile: data.into(),
        },
        env: EnvChoice::LoginShell,
        set_env: vec![],
        app_version: VERSION.trim().into(),
        checkpoints: true,
    })
    .await
    .map_err(|_| "Could not open the profile. Check whether another Ghost server is running.")?;
    let result=async {
        let profile=session.profile_dir.file_name().and_then(|p|p.to_str()).ok_or(PRIVATE)?;
        let host=Host::open(session.manager.clone(),profile,data)?;
        let socket=data.join("control.sock");
        let work=async {
            if let Ok(meta)=socket.symlink_metadata(){
                if !meta.file_type().is_socket()||meta.uid()!=geteuid().as_raw(){return Err(PRIVATE);}
                fs::remove_file(&socket).map_err(|_|LOCAL)?;
            }
            let listener=UnixListener::bind(&socket).map_err(|_|"Could not open the private control socket.")?;
            host.manager.set_loose_chats_folder(Some(session.profile_dir.join("chats")));
            host.manager.run_schedules();
            host.service.set_enabled(true).map_err(|_|"Could not enable remote access.")?;
            eprintln!("Ghost server is running. Use ghost serve status in another terminal.");
            eprintln!("The remote registry stays in your private server folder. Sign-in uses Secret Service when available and a private file otherwise.");
            // Ending the server also drops the update check. It never restarts a busy server.
            let checks = async {
                if let Some(home) = updates {
                    crate::update::periodic(home).await;
                }
                std::future::pending::<()>().await
            };
            tokio::select!{
                _=checks=>unreachable!(),
                _=term.recv()=>Ok(()),
                _=interrupt.recv()=>Ok(()),
                result=listen(&host,&listener)=>result,
            }
        }.await;
        host.service.shutdown();
        if socket.symlink_metadata().is_ok_and(|m|m.file_type().is_socket()&&m.uid()==geteuid().as_raw()){
            let _=fs::remove_file(&socket);
        }
        work
    }.await;
    let ended = session.shutdown().await;
    if !ended.saved {
        return Err("Ghost stopped, but the profile did not finish saving.");
    }
    result
}

async fn listen(host: &Host, listener: &UnixListener) -> Result<()> {
    let mut refresh = tokio::time::interval(Duration::from_secs(30 * 60));
    refresh.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _=refresh.tick()=>{
                if let Err(reason)=host.refresh().await{eprintln!("{reason}");}
            }
            connection=listener.accept()=>{
                let (socket,_)=connection.map_err(|_|LOCAL)?;
                let _=timeout(Duration::from_secs(55),request(host,socket)).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_dir_rejects_symlinks_and_public_permissions() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let t = tempfile::tempdir().unwrap();
        let path = t.path().join("server");
        private(&path).unwrap();
        let link = t.path().join("link");
        symlink(&path, &link).unwrap();
        assert!(private(&link).is_err());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(private(&path).is_err());
    }
}
