//! Where each agent keeps its own sessions on this computer.
use std::ffi::OsString;
use std::path::PathBuf;

use ghost_drivers::terminal::TerminalAgent;
use ghost_process::{LaunchSpec, ResolvedEnv};

use super::list::Home;

/// Where an agent keeps its sessions: its config folder or home (an added account's
/// `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR`, else under the person's home).
pub(in crate::session) struct TerminalHome {
    pub vendor: crate::session::terminal_import::Vendor,
    pub base: PathBuf,
}

impl TerminalHome {
    /// The session's file, when the agent keeps one and has written it.
    pub fn session_file(&self, id: &str) -> Option<PathBuf> {
        use crate::session::terminal_import::{
            Vendor, antigravity_conversation, claude_session, codex_session, cursor_transcript,
            grok_session, pi_session,
        };
        match self.vendor {
            Vendor::Claude => claude_session(&self.base, id),
            Vendor::Codex => codex_session(&self.base, id),
            Vendor::Grok => grok_session(&self.base, id),
            Vendor::Pi => pi_session(&self.base, id),
            Vendor::Cursor => cursor_transcript(&self.base, id),
            Vendor::Antigravity => antigravity_conversation(&self.base, id),
            Vendor::Hermes | Vendor::OpenCode => None,
        }
    }

    /// Whether the agent wrote the session down, where its record can be looked for here (its
    /// session files); `None` where it cannot (a database, an undocumented store).
    pub fn recorded(&self, id: &str) -> Option<bool> {
        use crate::session::terminal_import::Vendor;
        match self.vendor {
            Vendor::Hermes | Vendor::OpenCode => None,
            _ => Some(self.session_file(id).is_some()),
        }
    }
}

pub(in crate::session) fn terminal_home(
    agent: TerminalAgent,
    launch: &LaunchSpec,
    env: &ResolvedEnv,
) -> TerminalHome {
    home(agent, &launch.set_env, env)
}

/// Every agent whose sessions are files here, where the person's own sign-in keeps them.
pub(in crate::session) fn own(env: &ResolvedEnv) -> Vec<Home> {
    ["claude", "codex", "grok", "pi", "omp", "cursor"]
        .into_iter()
        .filter_map(|agent| {
            let TerminalHome { vendor, base } = home(TerminalAgent::of(agent)?, &[], env);
            Some(Home {
                agent,
                vendor,
                base,
            })
        })
        .collect()
}

fn home(agent: TerminalAgent, set_env: &[(OsString, OsString)], env: &ResolvedEnv) -> TerminalHome {
    use crate::session::terminal_import::Vendor;
    let variable = |name: &str| -> Option<PathBuf> {
        set_env
            .iter()
            .rev()
            .find(|(key, _)| {
                ghost_process::EnvKey::new(key.clone()) == ghost_process::EnvKey::from(name)
            })
            .map(|(_, value)| PathBuf::from(value))
            .or_else(|| {
                env.vars
                    .get(&ghost_process::EnvKey::from(name))
                    .map(PathBuf::from)
            })
            .filter(|path| path.is_absolute())
    };
    let home = variable(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .or_else(|| variable("HOME"))
        .unwrap_or_default();
    let (vendor, base) = match agent {
        TerminalAgent::Claude => (
            Vendor::Claude,
            variable("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.join(".claude")),
        ),
        TerminalAgent::Codex => (
            Vendor::Codex,
            variable("CODEX_HOME").unwrap_or_else(|| home.join(".codex")),
        ),
        TerminalAgent::Grok => (
            Vendor::Grok,
            variable("GROK_HOME").unwrap_or_else(|| home.join(".grok")),
        ),
        TerminalAgent::Pi => (
            Vendor::Pi,
            variable("PI_CODING_AGENT_DIR").unwrap_or_else(|| home.join(".pi").join("agent")),
        ),
        TerminalAgent::OhMyPi => (Vendor::Pi, home.join(".omp").join("agent")),
        TerminalAgent::Hermes => (Vendor::Hermes, home),
        TerminalAgent::OpenCode => (Vendor::OpenCode, home),
        TerminalAgent::Antigravity => (
            Vendor::Antigravity,
            home.join(".gemini").join("antigravity-cli"),
        ),
        TerminalAgent::Cursor => (Vendor::Cursor, home),
    };
    TerminalHome { vendor, base }
}

/// The environment an agent's own command runs with when its sessions are read through it: the
/// chat's, and the connection's own variables (an added account's), as the agent's Chat start
/// gets them.
pub(in crate::session) fn cli_env(
    launch: &LaunchSpec,
    env: &ResolvedEnv,
) -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
    let mut vars: std::collections::BTreeMap<ghost_process::EnvKey, std::ffi::OsString> = env
        .vars
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    for (key, value) in &launch.set_env {
        vars.insert(ghost_process::EnvKey::new(key.clone()), value.clone());
    }
    vars.into_iter()
        .map(|(key, value)| (key.as_os_str().to_owned(), value))
        .collect()
}
