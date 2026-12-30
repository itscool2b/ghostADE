//! Headless host operations, shared by the Linux owner socket and isolated tests.

pub mod account;
pub mod unit;

use ghost_core::session::SessionManager;
use ghost_host::server::ServerBackend;
use ghost_protocol::{
    remote::{RemoteBotCardState, RemoteBotRights, RemoteLink},
    session::Availability,
    workspace::{ProjectCreate, ProjectInput},
};
use ghost_remote::{Config, Sent, Service, bot::Rights};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

pub type Result<T> = std::result::Result<T, &'static str>;
pub const VERSION: &str = include_str!("../../../VERSION");
pub const SITE: &str = "https://onghost.dev";

#[derive(Serialize, Deserialize)]
pub enum Command {
    Status,
    Agents,
    Add(PathBuf),
    Pair,
    Unpair(String),
    Link {
        name: String,
        read_only: bool,
        local: bool,
    },
    LinkCard(String),
    Approve {
        ask: String,
        read_only: bool,
    },
    Refuse(String),
    Unlink(String),
    SignIn {
        email: String,
        code: String,
    },
    SignOut,
}

pub fn command(words: &[String], interactive: bool) -> Result<Command> {
    let args: Vec<&str> = words.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["status"] => Ok(Command::Status),
        ["agents"] => Ok(Command::Agents),
        ["add", folder] if !folder.is_empty() => Ok(Command::Add(
            std::fs::canonicalize(folder).map_err(|_| "Choose a project folder that exists.")?,
        )),
        ["unpair", id] => Ok(Command::Unpair((*id).into())),
        ["unlink", id] => Ok(Command::Unlink((*id).into())),
        ["pair"] | ["bot", ..] | ["link", ..] | ["approve", ..] if !interactive => {
            Err("Use a private terminal. Ghost won't write a link to a pipe or file.")
        }
        ["pair"] => Ok(Command::Pair),
        ["bot" | "local-bot", name] | ["bot" | "local-bot", name, "--read-only"] => {
            Ok(Command::Link {
                local: args[0] == "local-bot",
                name: (*name).into(),
                read_only: args.len() == 3,
            })
        }
        ["link", kind] => Ok(Command::LinkCard((*kind).into())),
        ["approve", ask] | ["approve", ask, "--read-only"] => Ok(Command::Approve {
            ask: (*ask).into(),
            read_only: args.len() == 3,
        }),
        ["refuse", ask] => Ok(Command::Refuse((*ask).into())),
        ["sign-out"] => Ok(Command::SignOut),
        _ => Err("Run ghost serve --help to see the commands."),
    }
}

/// A white quiet zone, including on a dark terminal. Only written to the owner's TTY.
pub fn qr(url: &str) -> Result<String> {
    use qrcodegen::{QrCode, QrCodeEcc};
    let matrix = QrCode::encode_text(url, QrCodeEcc::Medium)
        .map_err(|_| "Could not draw the pairing code.")?;
    let mut text = String::new();
    for y in (-4..matrix.size() + 4).step_by(2) {
        text.push_str("\x1b[30;107m");
        for x in -4..matrix.size() + 4 {
            text.push(
                match (matrix.get_module(x, y), matrix.get_module(x, y + 1)) {
                    (true, true) => '█',
                    (true, false) => '▀',
                    (false, true) => '▄',
                    (false, false) => ' ',
                },
            );
        }
        text.push_str("\x1b[0m\n");
    }
    Ok(text)
}

fn origins() -> (String, String) {
    // Smoke tests use an isolated, local relay. Release builds never read an endpoint
    // from the environment. Even debug builds reject non-loopback destinations.
    #[cfg(debug_assertions)]
    if let Ok(raw) = std::env::var("GHOST_SERVE_TEST_PORT")
        && let Ok(port) = raw.parse::<u16>()
        && port != 0
    {
        return (
            format!("ws://127.0.0.1:{port}"),
            format!("https://127.0.0.1:{port}"),
        );
    }
    ("wss://onghost.dev".to_owned(), SITE.to_owned())
}

pub struct Host {
    pub service: Service,
    pub manager: SessionManager,
    pub data: PathBuf,
}

impl Host {
    pub fn open(manager: SessionManager, profile: &str, data: &Path) -> Result<Self> {
        if profile.is_empty() {
            return Err("Open a server profile first.");
        }
        let host_name = "Ghost server".to_owned();
        let (relay, site) = origins();
        let backend = Arc::new(ServerBackend::new(
            manager.clone(),
            profile.into(),
            host_name.clone(),
        ));
        let service = Service::start(
            Config {
                path: data.join("remote.json"),
                relay,
                site,
                host_name,
                profile: profile.to_owned(),
                backend,
                changed: Arc::new(|| {}),
                deliver: Arc::new(|_| {
                    Box::pin(async { Sent::refused("This server doesn't send callbacks.") })
                }),
            },
            &tokio::runtime::Handle::current(),
        )
        .map_err(|_| "The server's remote registry could not be opened.")?;
        Ok(Self {
            service,
            manager,
            data: data.into(),
        })
    }

    pub async fn answer(&self, command: Command) -> Result<String> {
        match command {
            Command::Status => {
                let s = self.service.status();
                let link = match s.link {
                    RemoteLink::Online => "online",
                    RemoteLink::Connecting => "connecting",
                    RemoteLink::Offline { .. } => "offline",
                    RemoteLink::Off => "off",
                };
                let mut lines = vec![
                    format!("Ghost {} is running. Relay {link}.", VERSION.trim()),
                    format!(
                        "{} paired devices, {} linked bots.",
                        s.devices.len(),
                        s.bots.len()
                    ),
                ];
                if s.plan.as_ref().is_some_and(|p| p.required && !p.signed_in) {
                    lines.push("Run ghost serve sign-in to use the relay.".into());
                }
                if s.plan.as_ref().is_some_and(|p| p.no_room) {
                    lines.push("The relay could not reserve a place for this server.".into());
                }
                if let Some(card) = s.card
                    && let RemoteBotCardState::Asked { ask } = card.state
                {
                    lines.push(format!(
                        "{} requested access. Site {} ({}). Compare number {}. Request {}.",
                        safe(&ask.client.name),
                        safe(&ask.client.site),
                        if ask.client.proven {
                            "verified"
                        } else {
                            "unverified"
                        },
                        safe(&ask.number),
                        safe(&ask.id)
                    ));
                }
                for d in s.devices {
                    lines.push(format!("Device  {}  {}", d.id, safe(&d.name)));
                }
                for b in s.bots {
                    lines.push(format!("Bot     {}  {}", b.id, safe(&b.name)));
                }
                Ok(lines.join("\n"))
            }
            Command::LinkCard(kind) => {
                self.service
                    .open_bot_card(&kind)
                    .map_err(|_| "Ghost could not open a bot sign-in.")?;
                for _ in 0..110 {
                    if let Some(card) = self.service.status().card {
                        match card.state {
                            RemoteBotCardState::Waiting | RemoteBotCardState::Asked { .. } => {
                                return Ok(format!(
                                    "Add Ghost as an MCP server using {} and sign in. Then run ghost serve status to compare the numbers before approving.",
                                    card.address
                                ));
                            }
                            RemoteBotCardState::Opening => {}
                            _ => break,
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
                self.service.close_bot_card();
                Err("Could not reach the relay to open a sign-in. Check ghost serve status.")
            }
            Command::Approve { ask, read_only } => {
                self.service
                    .approve_bot(
                        &ask,
                        &RemoteBotRights {
                            read_only,
                            ..Default::default()
                        },
                        None,
                    )
                    .map_err(|_| "The request is no longer open.")?;
                Ok("Approved this bot for chats.".into())
            }
            Command::Refuse(ask) => {
                self.service
                    .refuse_bot(&ask, std::time::Duration::from_secs(2))
                    .await
                    .map_err(|_| "Could not decline this request.")?;
                Ok("Declined the request.".into())
            }
            Command::Agents => {
                let mut lines = vec![];
                for a in self.manager.agents(false).await {
                    if a.added.is_some() {
                        continue;
                    }
                    let ready = matches!(a.availability, Availability::Ready { .. });
                    let hint = match a.id.as_str() {
                        "codex" => "codex login",
                        "claude" | "claude-code" => "claude auth login",
                        _ => "Use the agent's own sign-in command.",
                    };
                    lines.push(format!(
                        "{}  {}  {hint}",
                        safe(&a.name),
                        if ready { "ready" } else { "unavailable" }
                    ));
                }
                Ok(lines.join("\n"))
            }
            Command::Add(folder) => {
                let folder = project_folder(&folder, &self.data)?;
                let name = folder
                    .file_name()
                    .and_then(|p| p.to_str())
                    .ok_or("Name the project folder first.")?;
                let input = ProjectCreate {
                    project: ProjectInput {
                        name: name.to_owned(),
                        default_agent: None,
                        default_model: None,
                        color: None,
                    },
                    folder: folder
                        .to_str()
                        .ok_or("Choose a folder with a UTF-8 name.")?
                        .into(),
                };
                self.manager.project_create(input).await.map_err(
                    |_| "This project could not be added. Check the folder and existing projects.",
                )?;
                Ok(format!(
                    "Added {}. New chats will ask for permission.",
                    safe(name)
                ))
            }
            Command::Pair => Ok(self
                .service
                .pair()
                .map_err(|_| "Could not open a pairing link.")?
                .url),
            Command::Unpair(id) => {
                self.service
                    .remove_device(&id)
                    .map_err(|_| "Could not remove the paired device.")?;
                Ok("Removed the device.".into())
            }
            Command::Link {
                name,
                read_only,
                local,
            } => {
                if name.trim().is_empty() || name.len() > 80 || name.chars().any(char::is_control) {
                    return Err("Choose a short name for the bot.");
                }
                let link = self
                    .service
                    .create_bot(
                        &name,
                        Rights {
                            read_only,
                            ..Rights::CHATS
                        },
                    )
                    .map_err(|_| "Could not create the bot link.")?;
                if !local {
                    return Ok(link.url);
                }
                match ghost_host::bot_link_file::keep(&self.data, &link.id, &link.url) {
                    Ok(path) => Ok(path.to_string_lossy().into_owned()),
                    Err(_) => {
                        let _ = self.service.remove_bot(&link.id);
                        Err("The bot's private link file could not be saved.")
                    }
                }
            }
            Command::Unlink(id) => {
                self.service
                    .remove_bot(&id)
                    .map_err(|_| "Could not remove the bot link.")?;
                ghost_host::bot_link_file::forget(&self.data, &id);
                Ok("Removed the bot link.".into())
            }
            Command::SignIn { email, code } => self.sign_in(&email, &code).await,
            Command::SignOut => self.sign_out().await,
        }
    }
}

fn safe(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(100).collect()
}

fn project_folder(folder: &Path, data: &Path) -> Result<PathBuf> {
    let invalid = "Choose an existing project outside the server's private folder.";
    let path = std::fs::canonicalize(folder).map_err(|_| invalid)?;
    let private = std::fs::canonicalize(data).map_err(|_| invalid)?;
    if !folder.is_absolute()
        || !path.is_dir()
        || path.parent().is_none()
        || path.starts_with(&private)
        || private.starts_with(&path)
    {
        return Err(invalid);
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(args: &[&str], tty: bool) -> Result<Command> {
        command(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>(), tty)
    }
    #[test]
    fn secrets_never_go_to_a_pipe_or_come_from_arguments() {
        assert!(parse(&["pair"], false).is_err());
        assert!(parse(&["approve", "id"], false).is_err());
        assert!(qr("https://example.invalid/").unwrap().contains("█"));
        assert!(parse(&["bot", "assistant"], false).is_err());
        assert!(parse(&["sign-in", "email", "code"], true).is_err());
        assert!(matches!(
            parse(&["bot", "assistant", "--read-only"], true),
            Ok(Command::Link {
                read_only: true,
                ..
            })
        ));
        assert!(parse(&["bot", "assistant", "--full"], true).is_err());
    }
    #[test]
    fn server_data_and_its_ancestors_are_not_projects() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("private");
        let child = data.join("profiles");
        let project = temp.path().join("project");
        std::fs::create_dir_all(&child).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        for p in [temp.path(), &data, &child] {
            assert!(project_folder(p, &data).is_err());
        }
        assert!(project_folder(&project, &data).is_ok());
        assert_eq!(safe("hi\n\u{1b}[2J"), "hi[2J");
    }
}
