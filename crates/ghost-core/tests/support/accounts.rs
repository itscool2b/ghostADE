//! What the tests of accounts and usage limits share: an accounts store without the computer's
//! own, Claude Code as a scripted agent, and the turns a usage limit ends.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ghost_core::agent_accounts::{AgentAccountsStore, TokenVault};
use ghost_drivers::driver::{DriverError, DriverEvent, LoggedCommand, ReadyInfo, ResumeOutcome};
use ghost_drivers::testing::{CommandMatch, Step};
use ghost_protocol::{ErrorKind, LimitKind, LimitWindow, StopReason, UsageLimit};

use super::{Harness, Sink, launch, ready, ready_info};

/// A token as `claude setup-token` prints one, put together here so that nothing that looks for
/// tokens in the repository takes it for one.
pub fn token() -> String {
    format!(
        "sk-ant-oat01-{0}_-{0}-AA",
        "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
    )
}

#[derive(Default)]
pub struct Vault(pub Mutex<HashMap<String, String>>);

impl Vault {
    pub fn tokens(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl TokenVault for Vault {
    fn load(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self.tokens().get(account).cloned())
    }
    fn save(&self, account: &str, token: &str) -> Result<(), String> {
        self.tokens().insert(account.into(), token.into());
        Ok(())
    }
    fn remove(&self, account: &str) -> Result<(), String> {
        self.tokens().remove(account);
        Ok(())
    }
}

pub fn claude() -> ghost_agents::FixedAgent {
    let spec = ghost_agents::get("claude").expect("Claude Code").clone();
    ghost_agents::FixedAgent::new(spec, ready(), Some(launch()))
}

/// A reset far ahead, so a limit read back after a restart still applies.
pub const RESETS: i64 = 4_102_444_800_000;

pub fn limit() -> UsageLimit {
    UsageLimit {
        message: "You've hit your 5-hour limit · resets 5:30pm (America/New_York)".into(),
        resets_at: Some(RESETS),
        kind: None,
        model: None,
    }
}

/// A ready agent that resumed the session it was asked to: it holds the stopped prompt.
pub fn resumed(native: &str) -> DriverEvent {
    DriverEvent::Ready(ReadyInfo {
        resumed: ResumeOutcome::Resumed,
        ..ready_info(native)
    })
}

pub fn resumed_step(native: &str) -> Step {
    Step::Emit(resumed(native))
}

/// The limit turn: the prompt, the account's windows full, the agent's limit report, the turn
/// ended by the limit. The process stays.
pub fn limit_turn() -> Vec<Step> {
    vec![
        Step::Expect(CommandMatch::Prompt),
        Step::Emit(limits(100.0)),
        Step::Emit(DriverEvent::UsageLimit(limit())),
        limit_end(),
    ]
}

pub fn limit_end() -> Step {
    Step::EndTurn {
        stop_reason: StopReason::Error,
        usage: None,
        error: Some(DriverError {
            kind: ErrorKind::UsageLimit,
            message: limit().message,
            detail: None,
        }),
    }
}

/// A finished turn on the next account, which reports room.
pub fn done_turn() -> Vec<Step> {
    vec![
        Step::Expect(CommandMatch::Prompt),
        Step::Emit(limits(3.0)),
        Step::EndTurn {
            stop_reason: StopReason::EndTurn,
            usage: None,
            error: None,
        },
    ]
}

/// A driver's script: it starts, comes up with `ready`, then plays `turn`.
pub fn script(ready: Step, turn: Vec<Step>) -> Vec<Step> {
    let mut steps = vec![Step::Spawn(launch()), ready];
    steps.extend(turn);
    steps
}

/// Gives the harness an accounts store on `vault` and adds Work; returns Work's id.
pub async fn with_work(h: &Harness, vault: &Arc<Vault>) -> String {
    let shared: Arc<dyn TokenVault> = vault.clone();
    h.manager
        .set_agent_accounts(Some(Arc::new(AgentAccountsStore::open(
            &h.profile.dir,
            Ok(shared),
        ))));
    h.manager
        .add_agent_account("claude", "Work".into(), token())
        .await
        .expect("add")
        .accounts[0]
        .id
        .clone()
}

/// The snapshot once the usage limit holds the prompt.
pub async fn held(h: &Harness, chat: &str) -> ghost_protocol::session::ChatSnapshot {
    loop {
        let attach = h
            .manager
            .attach(chat, Sink::new("held"))
            .await
            .expect("attach");
        if attach.snapshot.queue.iter().any(|row| row.held) {
            return attach.snapshot;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
}

pub fn prompt_text(command: &LoggedCommand) -> String {
    match command {
        LoggedCommand::Prompt { parts, .. } => format!("{parts:?}"),
        other => panic!("not a prompt: {other:?}"),
    }
}

pub const CONTINUATION: &str = "Your usage limit stopped the last turn";

pub fn limits(used: f64) -> DriverEvent {
    DriverEvent::Event {
        turn: None,
        event: ghost_protocol::GhostEvent::LimitsUpdated {
            windows: vec![LimitWindow {
                label: "5 hours".into(),
                used_percent: used,
                resets_at: Some(RESETS),
                kind: LimitKind::Session,
                model: None,
                active: used >= 100.0,
                severity: if used >= 100.0 {
                    ghost_protocol::LimitSeverity::Critical
                } else {
                    ghost_protocol::LimitSeverity::Normal
                },
            }],
        },
    }
}
