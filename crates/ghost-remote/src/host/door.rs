//! Local bot and command transport. A fresh challenge precedes each request.
use super::*;
use crate::{
    acp,
    backend::{Backend, BackendError},
    bot::{Caller, fence::Fence},
};
use ghost_door::proof;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncWriteExt, BufReader},
    net::tcp::{OwnedReadHalf, OwnedWriteHalf},
};
/// The most one request to the door may be: a call's arguments, as the relay takes them.
const DOOR_REQUEST_BYTES: u64 = ghost_door::client::UPLOAD_BYTES as u64;

/// The door on this computer: Ghost's bot tools for an assistant that runs here too (Hermes,
/// OpenClaw), through `ghost --ghost-bot-helper`, without the relay. It listens on loopback only, at a
/// port written to `door.json` beside `remote.json` (readable by its person's account only, and
/// removed when the service closes), with a key new each run. A connection is first challenged:
/// the door proves it holds the key ([`crypto::door_proof`]) before the helper sends a token, so
/// whatever else holds the port when Ghost is not running learns nothing. Then one request: a bot
/// link's address and a tool call, checked and answered exactly as the relay's are, subject to the link’s own rights. An automation's address is not taken here.
pub(super) async fn run(shared: Arc<Shared>) {
    let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await else {
        return;
    };
    let (Ok(address), Ok(key)) = (listener.local_addr(), crypto::random::<32>()) else {
        return;
    };
    let file = shared.config.path.with_file_name("door.json");
    let body = serde_json::json!({ "port": address.port(), "key": crypto::encode(&key) });
    if write_private(&file, body.to_string().as_bytes()).is_err() {
        return;
    }
    let key = Arc::new(key);
    let slots = Arc::new(tokio::sync::Semaphore::new(64));
    while !shared.closing.load(Ordering::Relaxed) {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((stream, peer)) = accepted else {
                    continue;
                };
                if !peer.ip().is_loopback() {
                    continue;
                }
                let Ok(slot)=slots.clone().try_acquire_owned() else { continue };
                let request=door_request(shared.clone(), key.clone(), stream);
                tokio::spawn(async move { let _slot=slot; request.await; });
            }
            () = tokio::time::sleep(Duration::from_secs(1)) => {}
        }
    }
    let _ = std::fs::remove_file(&file);
}

/// What the door is asked: a bot link's address (as Ghost shows it, or its last part), and either
/// `rights` (what the link may do, for listing its tools) or `call` with a tool and arguments.
#[derive(serde::Deserialize)]
struct DoorRequest {
    #[serde(default)]
    link: String,
    proof: Option<String>,
    chat: Option<String>,
    folder: Option<String>,
    cwd: Option<String>,
    agent: Option<String>,
    model: Option<String>,
    project: Option<String>,
    op: String,
    #[serde(default)]
    tool: String,
    #[serde(default)]
    args: serde_json::Value,
}

async fn door_request(shared: Arc<Shared>, key: Arc<[u8; 32]>, stream: tokio::net::TcpStream) {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    let (read, mut write) = stream.into_split();
    let mut reader = BufReader::new(read);
    let mut next = async |limit: u64| {
        let mut line = String::new();
        match tokio::time::timeout(
            Duration::from_secs(10),
            (&mut reader).take(limit).read_line(&mut line),
        )
        .await
        {
            Ok(Ok(read)) if read > 0 && line.ends_with('\n') => Some(line),
            _ => None,
        }
    };
    // First the challenge: the door proves it is this run's Ghost before anything secret is sent.
    let Some(hello) = next(2048).await else {
        return;
    };
    let challenge = serde_json::from_str::<serde_json::Value>(&hello)
        .ok()
        .filter(|hello| hello["op"] == "hello")
        .and_then(|hello| hello["challenge"].as_str().and_then(crypto::decode::<16>));
    let Some(challenge) = challenge else {
        return;
    };
    let Some(ours) = proof::random::<16>() else {
        return;
    };
    let proof = json!({ "proof": proof::door_proof(&key[..], &challenge), "challenge":proof::encode(&ours) });
    if write
        .write_all(format!("{proof}\n").as_bytes())
        .await
        .is_err()
    {
        return;
    }
    let Some(line) = next(DOOR_REQUEST_BYTES).await else {
        return;
    };
    let Ok(request) = serde_json::from_str::<DoorRequest>(&line) else {
        let _ = tell(&mut write, refused("Ghost could not read that request.")).await;
        return;
    };
    if !ghost_door::client::fits(line.len() - 1, &request.op, &request.tool, &request.args) {
        let _ = tell(&mut write, refused("This request is too large.")).await;
        return;
    }
    let proven = request
        .proof
        .as_deref()
        .is_some_and(|given| proof::asker_proven(&key[..], &ours, given));
    handle(shared, request, proven, reader, write).await;
}

/// Writes `bytes` to `file` so that only this account can read it (on Unix: mode 0600; on
/// Windows the file is in the account's own app data folder).
fn write_private(file: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let _ = std::fs::remove_file(file);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    std::io::Write::write_all(&mut options.open(file)?, bytes)
}

fn refused(text: &str) -> Value {
    json!({"ok":false,"error":true,"text":text})
}
async fn tell(write: &mut OwnedWriteHalf, value: Value) -> bool {
    matches!(
        tokio::time::timeout(
            Duration::from_secs(10),
            write.write_all(format!("{value}\n").as_bytes())
        )
        .await,
        Ok(Ok(()))
    )
}

struct Connection {
    shared: Arc<Shared>,
    bot: String,
    backend: Arc<dyn Backend>,
    scope: String,
    came: bots::Came,
}
impl acp::Link for Connection {
    fn app(&self) -> Arc<Fence> {
        bots::fence_for(
            &self.shared,
            &self.backend,
            &self.scope,
            &self.bot,
            true,
            self.came.clone(),
        )
    }
    fn moved(&self) -> tokio::sync::watch::Receiver<u64> {
        self.shared.bots.follow()
    }
    fn note(&self, tool: &str, args: &Value, chat: Option<&str>, failed: Option<&BackendError>) {
        let mut answer = failed.map_or_else(
            || bot::Answer::ok(""),
            |e| bot::Answer::failed_for(e.code, ""),
        );
        answer.chat = chat.map(str::to_owned);
        let mut registry = lock(&self.shared.registry);
        if registry.scope() != self.scope
            || !self
                .came
                .token
                .as_ref()
                .is_some_and(|t| registry.holds(&self.bot, t, now()))
        {
            return;
        }
        registry.used(&self.bot, now(), answer.error);
        drop(registry);
        bots::note(&self.shared, &self.backend, &self.bot, tool, args, &answer);
    }
}

fn connect(
    shared: &Arc<Shared>,
    bot: &str,
    token: &str,
    from: Caller,
    calling: bool,
    profile: &str,
) -> Result<(Arc<Connection>, bot::Rights, bool), Value> {
    let registry = lock(&shared.registry);
    if registry.scope() != profile {
        return Err(refused("The open workspace changed. Try again."));
    }
    if registry.hook_of(bot).is_some() {
        return Err(refused("An automation's address cannot be used here."));
    }
    let Some(hash) = command::proven(&registry, bot, token) else {
        return Err(refused(bots::REMOVED));
    };
    let own = registry.program_link(bot);
    // A tool goes through answer_call, where a refused call is logged too. Typed commands
    // can complete locally, so they still check here.
    if (!calling || own)
        && let Some(held) = bots::held(&registry.standing(bot), own)
    {
        return Err(refused(&held.text));
    }
    let reach = command::reach(&registry, bot, &from, registry.bot_rights(bot))
        .map_err(|e| refused(&e.message))?;
    let scope = registry.scope().to_owned();
    drop(registry);
    let backend = shared.config.backend.clone().bound(&scope);
    Ok((
        Arc::new(Connection {
            shared: shared.clone(),
            bot: bot.into(),
            backend,
            scope,
            came: bots::Came {
                from,
                token: Some(hash),
            },
        }),
        reach.rights,
        own,
    ))
}

fn plain(shared: &Shared, req: &DoorRequest, from: &Caller, proven: bool, profile: &str) -> Value {
    if !proven {
        return refused("This request needs the key of the running Ghost.");
    }
    let registry = lock(&shared.registry);
    if registry.scope() != profile {
        return refused("The open workspace changed. Try again.");
    }
    if req.op == "command" {
        return match command::link(&registry, from) {
            Ok(link) => json!({"ok":true,"link":link}),
            Err((why, text)) => json!({"ok":false,"why":why,"error":true,"text":text}),
        };
    }
    if let Err(reason) = command::may_show(&registry, from) {
        return refused(reason);
    }
    let scope = registry.scope().to_owned();
    drop(registry);
    match shared
        .config
        .backend
        .clone()
        .bound(&scope)
        .command_open(req.folder.clone())
    {
        Ok(()) => json!({"ok":true}),
        Err(error) => refused(&error.message),
    }
}

async fn handle(
    shared: Arc<Shared>,
    req: DoorRequest,
    proven: bool,
    reader: BufReader<OwnedReadHalf>,
    mut write: OwnedWriteHalf,
) {
    use crate::acp::Link;
    // A marker can only narrow a caller's rights. Never take an unmarked local
    // socket for proof that the person, rather than an agent, made the request.
    use std::net::SocketAddr::V4;
    let scope = lock(&shared.registry).scope().to_owned();
    let backend = shared.config.backend.clone().bound(&scope);
    let from = match (write.local_addr(), write.peer_addr()) {
        (Ok(V4(local)), Ok(V4(peer))) => backend.command_caller(local, peer).await,
        _ => Caller::Unknown,
    }
    .marked(req.chat.clone());
    if matches!(req.op.as_str(), "open" | "command") {
        tell(&mut write, plain(&shared, &req, &from, proven, &scope)).await;
        return;
    }
    let reference = req.link.trim().rsplit('/').next().unwrap_or_default();
    let Some((bot, token)) = reference.split_once('.') else {
        tell(
            &mut write,
            refused(
                "That is not a bot link's address. Copy it from Ghost in Settings, Remote access.",
            ),
        )
        .await;
        return;
    };
    let (link, rights, command) =
        match connect(&shared, bot, token, from.clone(), req.op == "call", &scope) {
            Ok(link) => link,
            Err(error) => {
                tell(&mut write, error).await;
                return;
            }
        };
    match req.op.as_str() {
        "rights" => {
            tell(&mut write,json!({"ok":true,"full":rights.full && !rights.read_only,"read":rights.read_only,"ship":rights.ship && !rights.read_only,"v":bot::TOOLS_VERSION})).await;
        }
        "tools" => {
            tell(&mut write, json!({"ok":true,"tools":typed::tools(rights)})).await;
        }
        "acp" => {
            let Some(_place) = Running::take(&shared.programs, 8) else {
                tell(
                    &mut write,
                    refused("Too many programs are connected. Close one and try again."),
                )
                .await;
                return;
            };
            let start = acp::Start {
                cwd: req.cwd,
                agent: req.agent,
                model: req.model,
                project: req.project,
            };
            if tell(&mut write, json!({"ok":true})).await {
                acp::serve(reader, write, link, start).await;
            }
        }
        "call" => {
            let Some(rid) = proof::random::<12>() else {
                tell(
                    &mut write,
                    refused("The system's random source is unavailable."),
                )
                .await;
                return;
            };
            let args = if command && bot::allowed(&req.tool, rights) {
                match typed::complete(&link.app(), &req.tool, req.args.clone(), req.cwd.as_deref())
                    .await
                {
                    Ok(typed::Words::Call(args)) => args,
                    Ok(typed::Words::Said(answer)) | Err(answer) => {
                        bots::note(&shared, &link.backend, bot, &req.tool, &req.args, &answer);
                        tell(&mut write, as_json(&link, answer, true).await).await;
                        return;
                    }
                }
            } else {
                req.args
            };
            let call = BotCall {
                rid: format!("door-{}", proof::encode(&rid)),
                bot: bot.to_owned(),
                token: token.to_owned(),
                tool: req.tool,
                args,
                here: true,
                from,
            };
            let (answer, attending) = answer_call(&shared, call, false).await;
            let taken = tell(&mut write, as_json(&link, answer, command).await).await;
            if let Some(attending) = attending {
                attending.handed_over(taken).await;
            }
        }
        _ => {
            tell(&mut write, refused("No such request.")).await;
        }
    }
}

async fn as_json(link: &Connection, answer: bot::Answer, command: bool) -> Value {
    use crate::acp::Link;
    let mut result =
        json!({"ok":!answer.error,"error":answer.error,"text":answer.text,"image":answer.image});
    if command {
        let chat = answer.chat.as_deref();
        result["text"] = json!(typed::said(&answer.text, chat));
        result["why"] = json!(answer.why);
        result["chat"] = json!(chat);
        if let Some(chat) = chat
            && !answer.error
        {
            result["state"] = json!(typed::state(&link.app(), chat).await);
        }
    }
    result
}
