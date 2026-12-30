//! The bot sees only the agent's defaults and opaque, chat-specific account
//! handles. Personal labels, account ids and tokens stay on the computer.

use ghost_core::session::{SessionError, SessionManager};
use ghost_protocol::workspace::WorkspaceFilter;

pub(super) async fn usage(
    chats: &SessionManager,
    chat: &str,
    switch: Option<String>,
) -> Result<String, SessionError> {
    let snapshot = chats
        .workspace_snapshot(WorkspaceFilter {
            include_archived: false,
            project_id: None,
        })
        .await?;
    let entry = snapshot
        .chats
        .iter()
        .find(|c| c.chat.id == chat)
        .ok_or_else(|| SessionError::OptionInvalid("Choose an open chat.".into()))?;
    let agent = &entry.chat.agent_id;
    let mut active = None;
    let mut available = Vec::new();
    let token =
        |id: &str| ghost_remote::crypto::hash(&format!("usage:{chat}:{id}"))[..16].to_owned();
    if agent == "claude-code"
        && let Ok(accounts) = chats.chat_claude_accounts(chat).await
        && accounts.unavailable.is_none()
    {
        active = accounts.active;
        available.push(None);
        available.extend(accounts.accounts.into_iter().map(|a| Some(a.id)));
    }
    if let Some(asked) = switch {
        let selected = available
            .into_iter()
            .find(|id| token(id.as_deref().unwrap_or("own")) == asked)
            .ok_or_else(|| {
                SessionError::OptionInvalid("Use a current handle from usage for this chat.".into())
            })?;
        chats.switch_chat_claude_account(chat, selected).await?;
        return Ok("Changed the saved account for this chat.".into());
    }
    let limits = chats.agent_usage(agent);
    let mut out = Vec::new();
    if available.is_empty() {
        available.extend(
            limits
                .accounts
                .iter()
                .map(|account| account.account_id.clone()),
        );
    }
    for (index, id) in available.iter().enumerate().take(32) {
        let mut line = format!("Account {}", index + 1);
        if agent == "claude-code" {
            line.push_str(&format!(" ({})", token(id.as_deref().unwrap_or("own"))));
            if active == *id {
                line.push_str(" current");
            }
        }
        let windows = limits
            .accounts
            .iter()
            .find(|a| a.account_id == *id)
            .map(|a| a.windows.as_slice())
            .unwrap_or_default();
        let mut names = Vec::new();
        for win in windows
            .iter()
            .filter(|w| w.used_percent.is_finite())
            .take(10)
        {
            let label: String = win
                .label
                .chars()
                .filter(|c| !c.is_control())
                .take(64)
                .collect();
            let reset = win
                .resets_at
                .map(|at| format!(", resets at {at} ms UTC"))
                .unwrap_or_default();
            names.push(format!(
                "{label} {:.0}% left{reset}",
                (100. - win.used_percent).clamp(0., 100.)
            ));
        }
        line.push_str(if names.is_empty() {
            ": limits not reported"
        } else {
            ": "
        });
        line.push_str(&names.join(" / "));
        out.push(line);
    }
    Ok(if out.is_empty() {
        "This agent has not reported any limits.".into()
    } else {
        out.join("\n")
    })
}
