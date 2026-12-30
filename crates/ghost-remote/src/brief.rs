//! Daily summary for one bot. The overview is filtered by its project grants first,
//! then limited to chats the link follows. No messages, prompts or account names.

use std::collections::BTreeSet;

use ghost_protocol::SessionStatus;

use crate::{
    backend::{Backend, BackendError, LocalDay},
    registry::Listener,
    render,
};

const MINUTE: i64 = 60_000;
const DAY: i64 = 1440;
const START: i64 = 18 * 60;
const ROWS: usize = 20;

pub(crate) fn scheduled(day: LocalDay, hour: Option<u8>) -> bool {
    hour.is_some_and(|hour| hour < 24 && day.minute / 60 == u16::from(hour))
}

fn since(at: i64, day: Option<LocalDay>) -> i64 {
    let minute = day.map_or_else(
        || at.div_euclid(MINUTE).rem_euclid(DAY),
        |day| i64::from(day.minute),
    );
    at.saturating_sub(at.rem_euclid(MINUTE))
        .saturating_sub((DAY - START + minute) * MINUTE)
}

fn state(status: SessionStatus, needs: bool, changed: i64, since: i64) -> Option<usize> {
    match status {
        _ if needs || status == SessionStatus::AuthRequired => Some(0),
        _ if changed < since => None,
        SessionStatus::Failed => Some(1),
        SessionStatus::Ready | SessionStatus::Stopped => Some(2),
        _ => None,
    }
}

fn windows(account: &[(String, f64)]) -> Option<String> {
    let parts: Vec<_> = account
        .iter()
        .filter(|(_, used)| used.is_finite())
        .take(4)
        .map(|(name, used)| {
            let label: String = name.chars().filter(|c| !c.is_control()).take(32).collect();
            format!("{label} {:.0}% left", (100. - used).clamp(0., 100.))
        })
        .collect();
    (!parts.is_empty()).then(|| parts.join(", "))
}

/// The phone gets counts only. Titles, account limits and identifiers stay off
/// its lock screen even if the normal message would fit in one notification.
pub(crate) struct Daily {
    pub(crate) text: String,
    pub(crate) notification: String,
}

pub(crate) async fn build(
    backend: &dyn Backend,
    link: &Listener,
    at: i64,
) -> Result<Option<Daily>, BackendError> {
    if link.paused || link.expired || link.following.is_empty() {
        return Ok(None);
    }
    let overview = backend.overview().await?;
    let since = since(at, backend.local_day());
    let mut groups = [Vec::new(), Vec::new(), Vec::new()];
    let mut agents = BTreeSet::new();
    let mut quotas = Vec::new();
    for entry in &overview.chats {
        let chat = &entry.chat;
        if entry.archived || chat.snoozed.is_some() || !link.follows(&chat.id) {
            continue;
        }
        let Some(group) = state(chat.status, chat.needs_attention, chat.updated_at, since) else {
            continue;
        };
        groups[group].push(chat);
        if agents.len() < 8 && agents.insert(&chat.agent_id) {
            for (i, account) in backend
                .brief_usage(&chat.id, &chat.agent_id)
                .iter()
                .take(8)
                .enumerate()
            {
                if let Some(line) = windows(account) {
                    quotas.push(format!("{} #{}: {line}", chat.agent_name, i + 1));
                }
            }
        }
    }
    if groups.iter().all(Vec::is_empty) {
        return Ok(None);
    }
    let notification = format!(
        "{} waiting for you, {} failed, {} finished.",
        groups[0].len(),
        groups[1].len(),
        groups[2].len()
    );
    let mut out = String::from("Daily brief for chats you follow");
    for (label, mut rows) in [
        "Needs you",
        "Failed since yesterday evening",
        "Finished since yesterday evening",
    ]
    .into_iter()
    .zip(groups)
    {
        if rows.is_empty() {
            continue;
        }
        rows.sort_by_key(|chat| std::cmp::Reverse(chat.updated_at));
        out.push_str(&format!("\n{label} ({})", rows.len()));
        for chat in rows.iter().take(ROWS) {
            out.push_str(&format!("\n- {} {}", chat.id, render::title(chat)));
        }
        if rows.len() > ROWS {
            out.push_str(&format!("\n- {} more", rows.len() - ROWS));
        }
    }
    if !quotas.is_empty() {
        out.push_str("\nLast reported limits\n");
        out.push_str(&quotas.join("\n"));
    }
    Ok(Some(Daily {
        text: out,
        notification,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn summaries_follow_the_computers_day_even_across_calendar_boundaries() {
        for date in [20280229, 20280301, 20261231, 20270101] {
            for (minute, expected) in [
                (0, false),
                (479, false),
                (480, true),
                (539, true),
                (540, false),
                (1439, false),
            ] {
                let day = LocalDay { date, minute };
                let at = (3 * DAY + i64::from(minute)) * MINUTE + 43_000;
                assert_eq!(scheduled(day, Some(8)), expected);
                assert!(!scheduled(day, None));
                assert!(!scheduled(day, Some(24)));
                assert_eq!(since(at, Some(day)), (2 * DAY + START) * MINUTE);
            }
        }
    }
    #[test]
    fn a_summary_preserves_open_requests_and_omits_unfinished_and_stale_chats() {
        use SessionStatus::*;
        let cases = [
            (Running, false, 2, None),
            (Running, true, 0, Some(0)),
            (AuthRequired, false, 0, Some(0)),
            (Failed, false, 1, Some(1)),
            (Ready, false, 1, Some(2)),
            (Failed, false, 0, None),
            (Ready, false, 0, None),
        ];
        for (status, needs, changed, want) in cases {
            assert_eq!(state(status, needs, changed, 1), want);
        }
        assert_eq!(
            windows(&[
                ("Daily".into(), 101.),
                ("Week".into(), 42.),
                ("Other".into(), f64::NAN)
            ])
            .as_deref(),
            Some("Daily 0% left, Week 58% left")
        );
    }
}
