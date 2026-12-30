//! The agent terminal's calls (docs/agent-terminal.md): what each `ghost_terminal` tool does for a
//! chat's agent, and the switch and registry the app gives the manager.
//!
//! Every command is asked about first through the chat's actor ([`ChatMsg::TerminalApproval`]),
//! which answers from the chat's access as it answers the agent's own requests, or shows the
//! person a card. Each command then gets the project's variables as they are at that moment, so
//! a variable added mid-chat reaches the next command without restarting anything.

use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::Value;

use super::actor::ChatMsg;
use super::{SessionManager, lock};
use crate::agent_terminals::{
    self, AgentTerminals, MAX_COMMAND, MAX_INPUT, Shell, ShellKind, StartSpec, Terminal, Waited,
};
use crate::project_env::{ChatEnv, Masker};
use crate::terminal_service::TerminalToolReply;

/// The longest any call waits on a command: agents give up on a tool after a minute (Codex).
const MAX_WAIT_S: f64 = 50.0;

fn text_arg(arguments: &Value, name: &str) -> Option<String> {
    arguments
        .get(name)
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// A number of seconds, within 0 and [`MAX_WAIT_S`].
fn seconds_arg(arguments: &Value, name: &str, default: f64) -> Duration {
    let seconds = arguments
        .get(name)
        .and_then(Value::as_f64)
        .filter(|seconds| seconds.is_finite())
        .unwrap_or(default)
        .clamp(0.0, MAX_WAIT_S);
    Duration::from_secs_f64(seconds)
}

/// A command on one line, cut for a card's title.
fn one_line(command: &str) -> String {
    let line = command.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > 120 {
        format!("{}...", line.chars().take(117).collect::<String>())
    } else {
        line
    }
}

/// The title of the card that asks to run a command. The command's own backticks are written
/// `\``, as Claude's adapter writes them, so a reader can tell where the command ends.
fn run_title(command: &str) -> String {
    format!("Run `{}`", one_line(command).replace('`', "\\`"))
}

/// The title of the card that asks to type into a command that runs. It names that command
/// without backticks: what stands between them is what would be done.
fn type_title(terminal: &str, command: &str) -> String {
    format!("Type into terminal {terminal} ({})", one_line(command))
}

/// What a command printed since the agent last read it, as the agent reads it: plain, with the
/// project's secrets hidden, and cut. The secrets are those the command was started with and those
/// of `now`, so what the project's variables come to later never shows one.
fn new_output(terminal: &Terminal, now: &Masker) -> String {
    let (bytes, skipped) = terminal.take_for_agent();
    let text = agent_terminals::agent_text(&bytes, &now.keeping(terminal.masker()));
    let mut shown = String::new();
    if skipped > 0 {
        shown.push_str(&format!(
            "[{skipped} bytes of earlier output were dropped before you read them]\n"
        ));
    }
    if text.trim().is_empty() {
        shown.push_str("(no new output)");
    } else {
        shown.push_str(text.trim_end_matches('\n'));
    }
    shown
}

/// The first line of an answer about `terminal`, after a wait that ended as `waited`.
fn state_line(terminal: &Terminal, waited: Waited, waited_for: Option<&str>, run: bool) -> String {
    let info = terminal.info();
    let name = &info.name;
    if !info.running {
        return if info.stopped {
            format!("Terminal {name} was stopped.")
        } else {
            match info.exit_code {
                Some(code) => format!("Terminal {name} ended with exit code {code}."),
                None => format!("Terminal {name} ended."),
            }
        };
    }
    match (waited, waited_for) {
        (Waited::Found, Some(needle)) => format!("Terminal {name} runs, and \"{needle}\" showed."),
        (Waited::TimedOut, Some(needle)) => format!(
            "Terminal {name} runs; \"{needle}\" has not shown yet. Read on with terminal_read."
        ),
        _ if run => format!(
            "Terminal {name} still runs. Read on with terminal_read, or stop it with terminal_stop."
        ),
        _ => format!("Terminal {name} runs."),
    }
}

impl SessionManager {
    /// Gives the manager the app's agent terminals. Without them (tests, the CLI) the tools say
    /// they are unavailable.
    pub fn set_agent_terminals(&self, terminals: Option<AgentTerminals>) {
        if terminals.is_some() {
            // Their calls reach a chat's actor through the manager, held weakly and only from
            // here: before, nothing shares the manager's state (tests set its services in place).
            let _ = self
                .shared()
                .manager
                .set(std::sync::Arc::downgrade(&self.inner));
        }
        *lock(&self.shared().agent_terminals) = terminals;
    }

    pub fn agent_terminals(&self) -> Option<AgentTerminals> {
        self.shared().agent_terminals()
    }

    /// The agent terminal's switch (Customize > Plugins > Terminal). Sessions started while it is
    /// on get its tools; a running session's tools answer that it is off once it is.
    /// Settings > Terminal. Turning it off stops every command agents run through it, as turning
    /// Game off stops the games.
    pub fn set_terminal_tools(&self, enabled: bool) {
        let was = self.shared().terminal_tools.swap(enabled, Ordering::AcqRel);
        if was
            && !enabled
            && let Some(terminals) = self.agent_terminals()
        {
            terminals.stop_running();
        }
    }

    pub fn terminal_tools(&self) -> bool {
        self.shared().terminal_tools.load(Ordering::Acquire)
    }

    /// One `ghost_terminal` call from the agent of `chat_id`, whose session started in `folder`.
    pub(crate) async fn agent_terminal_call(
        &self,
        chat_id: &str,
        folder: &Path,
        tool: &str,
        arguments: Value,
    ) -> TerminalToolReply {
        let Some(terminals) = self.agent_terminals() else {
            return TerminalToolReply::failed(
                "The agent terminal is not available in this build of Ghost. Use your own shell.",
            );
        };
        let result = match tool {
            "terminal_run" => {
                self.terminal_command(&terminals, chat_id, folder, &arguments, false)
                    .await
            }
            "terminal_start" => {
                self.terminal_command(&terminals, chat_id, folder, &arguments, true)
                    .await
            }
            "terminal_read" => self.terminal_read(&terminals, chat_id, &arguments).await,
            "terminal_write" => self.terminal_write(&terminals, chat_id, &arguments).await,
            "terminal_stop" => self.terminal_stop(&terminals, chat_id, &arguments).await,
            "terminal_list" => Ok(terminal_list(&terminals, chat_id)),
            "terminal_env" => Ok(self.terminal_env(chat_id, folder).await),
            other => Err(format!("{other} is not one of Ghost's terminal tools.")),
        };
        match result {
            Ok(text) => TerminalToolReply::ok(text),
            Err(text) => TerminalToolReply::failed(text),
        }
    }

    /// Asks through the chat's actor whether its agent may do what `title` says.
    async fn terminal_allowed(
        &self,
        chat_id: &str,
        title: String,
        input: Value,
    ) -> Result<(), String> {
        let allowed = self
            .ask(chat_id, |reply| ChatMsg::TerminalApproval {
                title: title.clone(),
                input: input.clone(),
                reply,
            })
            .await
            .map_err(|error| error.to_string())?;
        if allowed {
            Ok(())
        } else {
            Err("The person did not allow this, so nothing ran. If it is needed, ask them in the chat; do not run it another way.".into())
        }
    }

    /// The project's variables for one command, read now. A project whose variables cannot be
    /// opened runs the command without them, and the agent is told why.
    async fn command_env(&self, chat_id: &str) -> (ChatEnv, Option<String>) {
        match self.chat_command_env(chat_id).await {
            Ok(env) => (env, None),
            Err(error) => (
                ChatEnv::default(),
                Some(format!(
                    "The project's variables could not be read, so this command ran without them: {error}"
                )),
            ),
        }
    }

    /// `terminal_run` and `terminal_start`.
    async fn terminal_command(
        &self,
        terminals: &AgentTerminals,
        chat_id: &str,
        folder: &Path,
        arguments: &Value,
        start: bool,
    ) -> Result<String, String> {
        let command = text_arg(arguments, "command")
            .filter(|command| !command.trim().is_empty())
            .ok_or("Give the command to run.")?;
        if command.len() > MAX_COMMAND {
            return Err("A command is at most 16 KB.".into());
        }
        let env = self.deps().env.get().await;
        let shell = pick_shell(agent_terminals::shells(&env), text_arg(arguments, "shell"))?;
        // Hidden before it is cut to a title: the card would hide only a whole secret.
        let (project, _) = self.command_env(chat_id).await;
        let shown = Masker::new(&project).mask(&command);
        let title = run_title(shown.as_deref().unwrap_or(&command));
        let input = serde_json::json!({
            "command": command,
            "shell": shell.label,
            "folder": agent_terminals::shown_folder(folder),
        });
        self.terminal_allowed(chat_id, title, input).await?;
        let (project, unread) = self.command_env(chat_id).await;
        let guard = self.hold_folder(folder).map_err(|_| {
            "This chat's folder is being changed (a worktree removed, moved or restored, or changes reverted), or Ghost is pausing new work for an update. Nothing ran; try again in a minute."
                .to_owned()
        })?;
        let mut set_env = agent_terminals::quiet_env();
        set_env.extend(self.worktree_port_env(chat_id, folder, false).await);
        if shell.kind == ShellKind::Wsl {
            let names: Vec<String> = project.names().into_keys().collect();
            set_env.extend(agent_terminals::wsl_env(&env, &names));
        }
        set_env.extend(project.command_vars());
        super::caller::mark(&mut set_env, &env, chat_id);
        let terminal = terminals
            .start(StartSpec {
                chat_id: chat_id.to_owned(),
                command,
                check: None,
                shell,
                folder: folder.to_path_buf(),
                env,
                set_env,
                masker: Masker::new(&project),
                guard,
            })
            .await
            .map_err(|error| error.to_string())?;
        let (wait, needle) = if start {
            (
                seconds_arg(arguments, "wait_s", 10.0),
                text_arg(arguments, "wait_for"),
            )
        } else {
            (seconds_arg(arguments, "timeout_s", MAX_WAIT_S), None)
        };
        let waited = terminal
            .wait(needle.as_deref(), tokio::time::Instant::now() + wait)
            .await;
        let mut answer = state_line(&terminal, waited, needle.as_deref(), !start);
        if let Some(unread) = unread {
            answer.push('\n');
            answer.push_str(&unread);
        }
        answer.push('\n');
        answer.push_str(&new_output(&terminal, &Masker::default()));
        Ok(answer)
    }

    /// [`new_output`] with the project's secrets as they are now, where they can be read; those
    /// the command was started with are hidden whether they can or not.
    async fn unread_output(&self, chat_id: &str, terminal: &Terminal) -> String {
        let (project, _) = self.command_env(chat_id).await;
        new_output(terminal, &Masker::new(&project))
    }

    async fn terminal_read(
        &self,
        terminals: &AgentTerminals,
        chat_id: &str,
        arguments: &Value,
    ) -> Result<String, String> {
        let name = text_arg(arguments, "terminal").ok_or("Name the terminal, like t1.")?;
        let terminal = terminals
            .named(chat_id, &name)
            .map_err(|error| error.to_string())?;
        let needle = text_arg(arguments, "wait_for").filter(|needle| !needle.is_empty());
        let wait = seconds_arg(
            arguments,
            "wait_s",
            if needle.is_some() { 30.0 } else { 0.0 },
        );
        let waited = terminal
            .wait(needle.as_deref(), tokio::time::Instant::now() + wait)
            .await;
        let mut answer = state_line(&terminal, waited, needle.as_deref(), false);
        answer.push('\n');
        answer.push_str(&self.unread_output(chat_id, &terminal).await);
        Ok(answer)
    }

    async fn terminal_write(
        &self,
        terminals: &AgentTerminals,
        chat_id: &str,
        arguments: &Value,
    ) -> Result<String, String> {
        let name = text_arg(arguments, "terminal").ok_or("Name the terminal, like t1.")?;
        let text = text_arg(arguments, "text").ok_or("Give the text to type.")?;
        let enter = arguments
            .get("enter")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let terminal = terminals
            .named(chat_id, &name)
            .map_err(|error| error.to_string())?;
        let mut bytes = text.clone().into_bytes();
        if enter {
            bytes.push(b'\n');
        }
        if bytes.len() > MAX_INPUT {
            return Err("Input is at most 16 KB per write.".into());
        }
        let info = terminal.info();
        if !info.running {
            return Err(format!("Terminal {name} has ended, so it takes no input."));
        }
        let running = terminal.masker().mask(&info.command);
        let title = type_title(&info.name, running.as_deref().unwrap_or(&info.command));
        let input = serde_json::json!({
            "terminal": info.name,
            "command": info.command,
            "text": text,
        });
        self.terminal_allowed(chat_id, title, input).await?;
        terminals
            .write(&terminal, bytes)
            .map_err(|error| error.to_string())?;
        // A moment for the command to answer what it was told.
        let waited = terminal
            .wait(None, tokio::time::Instant::now() + Duration::from_secs(2))
            .await;
        let mut answer = state_line(&terminal, waited, None, false);
        answer.push('\n');
        answer.push_str(&self.unread_output(chat_id, &terminal).await);
        Ok(answer)
    }

    async fn terminal_stop(
        &self,
        terminals: &AgentTerminals,
        chat_id: &str,
        arguments: &Value,
    ) -> Result<String, String> {
        let name = text_arg(arguments, "terminal").ok_or("Name the terminal, like t1.")?;
        let terminal = terminals
            .named(chat_id, &name)
            .map_err(|error| error.to_string())?;
        if terminal.info().running {
            terminals.stop(&terminal);
            terminal
                .wait(None, tokio::time::Instant::now() + Duration::from_secs(5))
                .await;
        }
        let mut answer = state_line(&terminal, Waited::Ended, None, false);
        answer.push('\n');
        answer.push_str(&self.unread_output(chat_id, &terminal).await);
        Ok(answer)
    }

    async fn terminal_env(&self, chat_id: &str, folder: &Path) -> String {
        let env = self.deps().env.get().await;
        let shells = agent_terminals::shells(&env);
        let mut lines = vec![format!(
            "Commands run in {}.",
            agent_terminals::shown_folder(folder)
        )];
        lines.push(if shells.is_empty() {
            "This computer has no shell the agent terminal can use.".to_owned()
        } else {
            format!(
                "Shells: {} (the default first).",
                shells
                    .iter()
                    .map(|shell| format!("{} ({})", shell.label, shell.kind.name()))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        });
        let (project, unread) = self.command_env(chat_id).await;
        if let Some(unread) = unread {
            lines.push(unread);
        } else if project.project_id.is_none() {
            lines.push("This chat is in no project, so it has no project variables.".into());
        } else {
            let names = project.names();
            if names.is_empty() {
                lines.push("The project has no variables.".into());
            } else {
                lines.push(format!(
                    "The project's variables, set in every command: {}.",
                    names
                        .iter()
                        .map(|(name, secret)| if *secret {
                            format!("{name} (secret)")
                        } else {
                            name.clone()
                        })
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
        }
        lines.join("\n")
    }
}

/// The shell an agent asked for, or this computer's default.
pub(super) fn pick_shell(shells: Vec<Shell>, wanted: Option<String>) -> Result<Shell, String> {
    let names = || {
        shells
            .iter()
            .map(|shell| shell.kind.name())
            .collect::<Vec<_>>()
            .join(", ")
    };
    match wanted.filter(|wanted| !wanted.trim().is_empty()) {
        None => shells
            .first()
            .cloned()
            .ok_or_else(|| "This computer has no shell Ghost can run commands in.".to_owned()),
        Some(wanted) => {
            let kind = ShellKind::parse(&wanted).ok_or_else(|| {
                format!(
                    "{wanted} is not a shell the agent terminal runs. This computer has: {}.",
                    names()
                )
            })?;
            shells
                .iter()
                .find(|shell| shell.kind == kind)
                .cloned()
                .ok_or_else(|| {
                    format!(
                        "This computer has no {} for the agent terminal. It has: {}.",
                        kind.name(),
                        names()
                    )
                })
        }
    }
}

/// The agent's own: the project's checks are the person's, and it hears of them from Ghost.
fn terminal_list(terminals: &AgentTerminals, chat_id: &str) -> String {
    let mut listed = terminals.list(chat_id);
    listed.retain(|info| !info.check);
    if listed.is_empty() {
        return "This chat has no terminals yet.".into();
    }
    listed
        .iter()
        .map(|info| {
            let state = if info.running {
                "runs".to_owned()
            } else if info.stopped {
                "stopped".to_owned()
            } else {
                match info.exit_code {
                    Some(code) => format!("ended, exit code {code}"),
                    None => "ended".to_owned(),
                }
            };
            format!(
                "{}: {} ({state}, {})",
                info.name,
                one_line(&info.command),
                info.shell
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn shell(kind: ShellKind, label: &str) -> Shell {
        Shell {
            kind,
            label: label.into(),
            program: PathBuf::from(label),
            distro: None,
        }
    }

    #[test]
    fn the_default_shell_is_the_first_and_others_are_named() {
        let shells = vec![
            shell(ShellKind::Bash, "Git Bash"),
            shell(ShellKind::PowerShell, "PowerShell"),
        ];
        assert_eq!(pick_shell(shells.clone(), None).unwrap().label, "Git Bash");
        assert_eq!(
            pick_shell(shells.clone(), Some("pwsh".into()))
                .unwrap()
                .label,
            "PowerShell"
        );
        let missing = pick_shell(shells.clone(), Some("wsl".into())).unwrap_err();
        assert!(missing.contains("no wsl"), "{missing}");
        assert!(missing.contains("bash, powershell"), "{missing}");
        assert!(pick_shell(shells, Some("fish".into())).is_err());
        assert!(pick_shell(Vec::new(), None).is_err());
    }

    #[test]
    fn a_card_shows_a_command_on_one_short_line() {
        assert_eq!(one_line("npm   run\n  build"), "npm run build");
        let long = "x".repeat(300);
        assert_eq!(one_line(&long).chars().count(), 120);
    }

    #[test]
    fn a_card_marks_the_backticks_that_are_the_commands_own() {
        assert_eq!(run_title("npm run build"), "Run `npm run build`");
        assert_eq!(
            run_title("rm -rf /tmp/`whoami`/cache"),
            "Run `rm -rf /tmp/\\`whoami\\`/cache`"
        );
        // A long one is cut before it is marked: no backtick loses its mark.
        assert_eq!(
            run_title(&"`".repeat(300)),
            format!("Run `{}...`", "\\`".repeat(117))
        );
    }

    #[test]
    fn typing_names_the_command_it_types_into_without_backticks() {
        assert_eq!(
            type_title("t1", "npm run dev"),
            "Type into terminal t1 (npm run dev)"
        );
        assert_eq!(
            type_title("t2", "tail -f `ls -t | head -1`"),
            "Type into terminal t2 (tail -f `ls -t | head -1`)"
        );
    }

    #[tokio::test]
    async fn a_command_keeps_hiding_the_secrets_it_was_started_with() {
        let vars = ghost_process::process_env();
        let env = std::sync::Arc::new(ghost_process::ResolvedEnv {
            vars,
            source: ghost_process::EnvSource::Fallback {
                reason: "test".into(),
            },
            warnings: Vec::new(),
            resolved_at_ms: 0,
        });
        let shell = agent_terminals::shells(&env).remove(0);
        let value = ["started", "with", "this", "one"].join("-");
        let given = ChatEnv::new(
            None,
            vec![crate::project_env::OpenVar {
                name: "TOKEN".into(),
                secret: true,
                value: Some(value.clone().into()),
                updated_at: 0,
            }],
        );
        let rt = tokio::runtime::Handle::current();
        let spawner =
            ghost_process::Spawner::new(ghost_process::LeftoverRegistry::disabled(), rt.clone());
        let folder = tempfile::tempdir().expect("a folder");
        let terminal = AgentTerminals::new(spawner, rt)
            .start(StartSpec {
                chat_id: "chat".into(),
                check: None,
                command: format!("echo {value}"),
                shell,
                folder: folder.path().to_path_buf(),
                env,
                set_env: agent_terminals::quiet_env(),
                masker: Masker::new(&given),
                guard: Box::new(()),
            })
            .await
            .expect("a command");
        let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
        assert_eq!(terminal.wait(None, deadline).await, Waited::Ended);
        // The project's variables could not be read again since, or the secret is gone there.
        assert_eq!(new_output(&terminal, &Masker::default()), "[secret TOKEN]");
    }

    #[test]
    fn waits_stay_within_what_agents_allow() {
        let arguments = serde_json::json!({ "timeout_s": 900, "wait_s": -3, "nan": "x" });
        assert_eq!(
            seconds_arg(&arguments, "timeout_s", 1.0),
            Duration::from_secs(50)
        );
        assert_eq!(seconds_arg(&arguments, "wait_s", 1.0), Duration::ZERO);
        assert_eq!(seconds_arg(&arguments, "nan", 7.0), Duration::from_secs(7));
    }
}
