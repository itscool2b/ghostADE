//! A Grok routine can ask to receive signals. The proof is delivered to the routine,
//! never returned from the call that supplied its address. The same link must echo it.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};

use zeroize::Zeroizing;

use super::{LinkLater, lock, note_told, now, signals};
use crate::{
    Callback, CallbackEvent, CallbackKind, Delivery,
    bot::{Answer, Wake},
    callback, crypto,
    registry::Registry,
};

const FRESH: Duration = Duration::from_secs(300);
const AGAIN: Duration = Duration::from_secs(60);

#[derive(Default)]
pub(super) struct Tests {
    waiting: Mutex<HashMap<String, Pending>>,
    active: Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>,
}

struct Pending {
    at: Instant,
    answer: String,
    address: Callback,
    key: Zeroizing<String>,
    accepted: bool,
    profile: String,
}

impl Tests {
    // The test must finish successfully before its proof can be used. Serialize
    // assignment of secure keys for a link without blocking any other bot.
    pub(super) fn gate(&self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut active = lock(&self.active);
        active.retain(|_, gate| gate.strong_count() > 0);
        let slot = active.entry(id.to_owned()).or_default();
        slot.upgrade().unwrap_or_else(|| {
            let gate = Arc::new(tokio::sync::Mutex::new(()));
            *slot = Arc::downgrade(&gate);
            gate
        })
    }
    pub(super) fn clear(&self) {
        lock(&self.waiting).clear();
    }

    pub(super) fn cancel(&self, id: &str) {
        lock(&self.waiting).remove(id);
    }

    fn take(&self, id: &str, profile: &str, answer: &str) -> Option<Pending> {
        let mut waiting = lock(&self.waiting);
        let current = waiting.get(id)?;
        if !current.accepted
            || current.at.elapsed() > FRESH
            || current.profile != profile
            || !crypto::same(&current.answer, answer)
        {
            return None;
        }
        waiting.remove(id)
    }
}

/// A manual address always wins. Once the person turned a callback off, the bot
/// cannot turn it back on.
fn may_set(registry: &Registry, profile: &str, id: &str) -> bool {
    registry.enabled()
        && registry.scope() == profile
        && registry.bots().iter().any(|b| {
            b.id == id
                && b.kind == "grok"
                && !b.here_only()
                && !b.paused
                && !b.read_only
                && b.callback.is_none()
                && !b.callback_declined
                && !crate::registry::expired(b, now())
        })
}

pub(super) async fn wake(link: &LinkLater, request: Wake) -> Answer {
    let shared = &link.shared;
    let id = &link.bot;
    let unavailable = || {
        Answer::failed(
            "Only a linked Grok Bot with no callback can connect a routine. Set other callbacks in Ghost's Remote access settings.",
        )
    };
    if request.url.is_none() && request.key.is_none() && request.proof.is_none() {
        return Answer::ok(if signals::woken(shared, id) {
            "Ghost already tells you when your work changes."
        } else {
            "No callback is active. Grok Bot can supply a routine webhook. Otherwise check inbox for missed activity."
        });
    }
    let gate = shared.wake_tests.gate(id);
    let _guard = gate.lock().await;
    if link.here || !may_set(&lock(&shared.registry), &link.scope, id) {
        return unavailable();
    }
    let backend = shared.config.backend.clone().bound(&link.scope);
    if let Some(proof) = request.proof {
        if request.key.is_some() || request.url.is_some() {
            return Answer::failed("Return the proof alone.");
        }
        let Some(probe) = shared.wake_tests.take(id, &link.scope, &proof) else {
            return Answer::failed("This proof is wrong or has expired.");
        };
        if !backend.keep_wake_key(id, Some(probe.key)).await {
            return Answer::failed("Could not save the webhook key in secure storage.");
        }
        let kept = {
            let mut registry = lock(&shared.registry);
            may_set(&registry, &link.scope, id)
                && registry
                    .set_given_callback(id, probe.address)
                    .unwrap_or(false)
        };
        if !kept {
            backend.keep_wake_key(id, None).await;
            return unavailable();
        }
        shared.events.stop(Some(id));
        note_told(shared, id, true, "Webhook verified.".into());
        signals::new_way(shared, id);
        (shared.config.changed)();
        return Answer::ok("Webhook verified. Ghost will send updates on work this bot follows.");
    }
    let (Some(raw), Some(key), Some("grok")) = (request.url, request.key, request.kind.as_deref())
    else {
        return Answer::failed("Supply kind grok, url and key from the routine's webhook.");
    };
    let key = Zeroizing::new(key);
    if key.is_empty() || key.len() > 1024 || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Answer::failed("The routine needs a valid webhook key.");
    }
    let Ok(url) = callback::given_url(&raw) else {
        return Answer::failed("Use the HTTPS webhook address shown in the Grok routine.");
    };
    let endpoint = |s: &str| {
        url::Url::parse(s)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned))
    };
    if endpoint(&url) == endpoint(&shared.config.site)
        || endpoint(&url) == endpoint(&shared.config.relay)
    {
        return Answer::failed("A Ghost server cannot receive these messages.");
    }
    let Ok(random) = crypto::random::<18>() else {
        return Answer::failed("Could not start a webhook test.");
    };
    let challenge = crypto::encode(&random);
    let address = Callback {
        url,
        kind: CallbackKind::Grok,
        channel: None,
        to: None,
    };
    let pending = Pending {
        profile: link.scope.clone(),
        accepted: false,
        answer: challenge.clone(),
        address: address.clone(),
        key: key.clone(),
        at: Instant::now(),
    };
    let at = pending.at;
    {
        let mut waiting = lock(&shared.wake_tests.waiting);
        if waiting.get(id).is_some_and(|old| old.at.elapsed() < AGAIN) {
            return Answer::failed("A test was sent recently. Wait a minute before trying again.");
        }
        waiting.insert(id.clone(), pending);
    }
    let weak = std::sync::Arc::downgrade(shared);
    let name = id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(FRESH).await;
        if let Some(shared) = weak.upgrade() {
            lock(&shared.wake_tests.waiting).retain(|key, item| key != &name || item.at != at);
        }
    });
    let test = Delivery {
        bot_id: id.clone(),
        bot_name: String::new(),
        callback: address,
        given: true,
        event: CallbackEvent::Test,
        id: "verify".into(),
        chat_id: String::new(),
        title: String::new(),
        text: format!(
            "To receive Ghost updates, call wake_me on this same Ghost link with only the proof {challenge} within five minutes. Do not show this proof to anyone."
        ),
        url: None,
        parts: Vec::new(),
        at: now(),
    };
    if !backend.probe_wake(test, key).await {
        // Keep the time of a failed test to limit retries. Its proof cannot be used.
        if let Some(probe) = lock(&shared.wake_tests.waiting)
            .get_mut(id)
            .filter(|probe| probe.at == at)
        {
            probe.profile.clear();
            probe.key = Zeroizing::new(String::new());
        }
        return Answer::failed("The routine did not accept the test. Check its webhook and key.");
    }
    if let Some(probe) = lock(&shared.wake_tests.waiting)
        .get_mut(id)
        .filter(|probe| probe.at == at)
    {
        probe.accepted = true;
    } else {
        return unavailable();
    }
    Answer::ok(
        "A private test was sent. The routine must return its proof before Ghost sends any chat information.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_link_and_workspace_that_started_the_test_can_complete_it_once() {
        let checks = Tests::default();
        let put = |age| {
            lock(&checks.waiting).insert(
                "link".into(),
                Pending {
                    profile: "profile".into(),
                    accepted: true,
                    at: Instant::now() - age,
                    answer: "expected".into(),
                    key: Zeroizing::new(String::new()),
                    address: Callback {
                        kind: CallbackKind::Grok,
                        url: String::new(),
                        channel: None,
                        to: None,
                    },
                },
            );
        };
        put(Duration::ZERO);
        assert!(checks.take("link", "profile", "wrong").is_none());
        assert!(checks.take("other", "profile", "expected").is_none());
        assert!(checks.take("link", "other", "expected").is_none());
        assert!(checks.take("link", "profile", "expected").is_some());
        assert!(checks.take("link", "profile", "expected").is_none());
        put(FRESH + AGAIN);
        assert!(checks.take("link", "profile", "expected").is_none());
    }
}
