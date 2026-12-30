//! Whose program called Ghost at its door on this computer: one a chat's agent runs, or the
//! person's own.
//!
//! What a chat's agent may do through a link, `ghost` in a terminal above all, is less than what
//! the person may (docs/command.md, "Who may do what"). Two signs tell them apart. The agent and
//! every command Ghost runs for it carry the chat's id in their environment ([`mark`]), which the
//! `ghost` command sends along. And the door asks the system which process called, and this looks
//! whether that process runs under a chat's agent ([`SessionManager::chat_of_caller`]). A terminal
//! the person opened beside a chat is theirs: it carries no mark and stands under no agent.

use std::ffi::OsString;

use ghost_door::link::CHAT_ENV;
use ghost_process::peer::{self, Ends};
use ghost_process::{EnvKey, ProcessControl, ResolvedEnv};

use super::SessionManager;

/// Names `chat` in what an agent, or a command run for it, starts with. On Windows WSL is told to
/// pass the name on, into it and back out: it passes only what `WSLENV` names.
pub(super) fn mark(set_env: &mut Vec<(OsString, OsString)>, env: &ResolvedEnv, chat: &str) {
    let is = |name: &OsString, other: &str| EnvKey::from(name.as_os_str()) == EnvKey::from(other);
    set_env.retain(|(name, _)| !is(name, CHAT_ENV));
    set_env.push((CHAT_ENV.into(), chat.into()));
    if cfg!(windows) {
        const PASSED: &str = "WSLENV";
        let before = set_env
            .iter()
            .position(|(name, _)| is(name, PASSED))
            .map(|index| set_env.remove(index).1)
            .or_else(|| env.vars.get(&EnvKey::from(PASSED)).cloned())
            .unwrap_or_default();
        let before = before.to_string_lossy();
        let kept = before
            .split(':')
            .filter(|entry| !entry.is_empty() && entry.split('/').next() != Some(CHAT_ENV));
        let passed: Vec<&str> = kept.chain([CHAT_ENV]).collect();
        set_env.push((PASSED.into(), passed.join(":").into()));
    }
}

impl SessionManager {
    /// The chat whose agent the program at the other end of `ends` runs under: the agent itself,
    /// what it started, and what Ghost runs for it in a chat's agent terminal. `None`: no agent's.
    /// An error: the system does not say who called, so it may be either.
    pub async fn chat_of_caller(&self, ends: Ends) -> std::io::Result<Option<String>> {
        let (chats, trees) = self.agent_trees();
        let found = tokio::task::spawn_blocking(move || peer::caller(ends, &trees))
            .await
            .map_err(std::io::Error::other)??;
        Ok(found.and_then(|index| chats.into_iter().nth(index)))
    }

    /// Every process Ghost started for a chat's agent, with its chat.
    fn agent_trees(&self) -> (Vec<String>, Vec<ProcessControl>) {
        let agents = self.agent_processes().into_iter().flat_map(|chat| {
            let id = chat.chat_id;
            chat.processes
                .into_iter()
                .map(move |process| (id.clone(), process))
        });
        let commands = self
            .agent_terminals()
            .map(|terminals| terminals.processes())
            .unwrap_or_default();
        agents.chain(commands).unzip()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(vars: &[(&str, &str)]) -> ResolvedEnv {
        ResolvedEnv {
            vars: vars
                .iter()
                .map(|(name, value)| (EnvKey::from(*name), OsString::from(*value)))
                .collect(),
            source: ghost_process::EnvSource::Fallback {
                reason: "test".into(),
            },
            warnings: Vec::new(),
            resolved_at_ms: 0,
        }
    }

    fn value(set_env: &[(OsString, OsString)], name: &str) -> Vec<String> {
        set_env
            .iter()
            .filter(|(set, _)| set == name)
            .map(|(_, value)| value.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn what_an_agent_starts_carries_its_chat_and_no_other() {
        let mut set = vec![
            ("API_URL".into(), "x".into()),
            (CHAT_ENV.into(), "somebody-else".into()),
        ];
        mark(&mut set, &env(&[]), "c1");
        assert_eq!(value(&set, CHAT_ENV), ["c1"]);
        assert_eq!(value(&set, "API_URL"), ["x"]);
    }

    /// Through WSL and back the name must not get lost, or an agent there would pass for the
    /// person. What the person passes stays, once.
    #[cfg(windows)]
    #[test]
    fn wsl_passes_the_chat_on_beside_what_it_passed_before() {
        let mut set = Vec::new();
        mark(&mut set, &env(&[]), "c1");
        assert_eq!(value(&set, "WSLENV"), [CHAT_ENV]);

        let theirs = env(&[("WSLENV", "GOPATH/l:USERPROFILE/up")]);
        let mut set = Vec::new();
        mark(&mut set, &theirs, "c1");
        let passed = format!("GOPATH/l:USERPROFILE/up:{CHAT_ENV}");
        assert_eq!(value(&set, "WSLENV"), [passed.as_str()]);
        mark(&mut set, &theirs, "c2");
        assert_eq!(value(&set, "WSLENV"), [passed.as_str()], "not twice");

        // An agent terminal in WSL passes the project's variables too.
        let mut set = vec![("WSLENV".into(), "GOPATH/l:API_URL".into())];
        mark(&mut set, &theirs, "c1");
        assert_eq!(
            value(&set, "WSLENV"),
            [format!("GOPATH/l:API_URL:{CHAT_ENV}")]
        );
    }
}
