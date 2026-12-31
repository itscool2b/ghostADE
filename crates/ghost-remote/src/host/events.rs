//! MCP Events webhook delivery. A subscription lives in memory for at most
//! one hour. Each delivery uses the same project fence as a fresh poll.
//! The receiver must belong to the proven sign-in site and echo a signed
//! challenge before it can receive any activity.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, atomic::Ordering},
    time::Duration,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use tokio::sync::watch;
use zeroize::Zeroizing;

use super::{LinkLater, Shared, lock, now, signals};
use crate::{
    bot::{Answer, Poll, Subscription, fence::Fence},
    callback::{self, EventPost},
    crypto,
    registry::Registry,
};

const HOUR: i64 = 3_600_000;
const MINUTE: i64 = 60_000;

#[derive(Default)]
pub(super) struct Subscriptions(Mutex<Ledger>);
#[derive(Default)]
struct Ledger {
    // Changes while a challenge is out invalidate its reply.
    epoch: u64,
    active: HashMap<String, Live>,
    probes: HashMap<String, i64>,
}
struct Live {
    url_hash: String,
    id: String,
    cursor: i64,
    until: i64,
    // Dropping the sender ends delivery, including a request in progress.
    _stop: watch::Sender<()>,
}

impl Subscriptions {
    pub(super) fn stop(&self, bot: Option<&str>) {
        let mut book = lock(&self.0);
        book.epoch = book.epoch.wrapping_add(1);
        if let Some(id) = bot {
            book.active.remove(id);
        } else {
            book.active.clear();
        }
    }
    pub(super) fn active(&self, bot: &str) -> bool {
        lock(&self.0)
            .active
            .get(bot)
            .is_some_and(|item| item.until > now())
    }
}

fn on_site(site: &str, address: &str) -> bool {
    let Ok(url) = url::Url::parse(address) else {
        return false;
    };
    url.scheme() == "https"
        && url.port().is_none()
        && url.domain() == Some(site)
        && !site.is_empty()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

fn allowed(registry: &Registry, profile: &str, bot: &str, url: &str) -> bool {
    registry.enabled()
        && registry.scope() == profile
        && registry.bots().iter().any(|b| {
            b.id == bot
                && !b.here_only()
                && !b.paused
                && !b.read_only
                && b.callback.is_none()
                && !b.callback_declined
                && !crate::registry::expired(b, now())
                && b.client
                    .as_ref()
                    .is_some_and(|client| client.proven && on_site(&client.site, url))
        })
}

fn key(secret: &str) -> Option<Zeroizing<Vec<u8>>> {
    if secret.len() > 94 {
        return None;
    }
    let bytes = Zeroizing::new(STANDARD.decode(secret.strip_prefix("whsec_")?).ok()?);
    (24..=64).contains(&bytes.len()).then_some(bytes)
}

fn nonce() -> Result<String, &'static str> {
    crypto::random::<24>()
        .map(|b| crypto::encode(&b))
        .map_err(|_| "unavailable")
}

pub(super) async fn change(link: &LinkLater, request: Subscription) -> Answer {
    match subscribe(link, request).await {
        Ok(reply) => Answer::ok(reply.to_string()),
        Err(why) => Answer::failed(why),
    }
}

async fn subscribe(link: &LinkLater, request: Subscription) -> Result<Value, &'static str> {
    let shared = &link.shared;
    let bot = &link.bot;
    let profile = &link.scope;
    let url = callback::check_url(&request.url).map_err(|_| "invalid")?;
    if link.here || link.command || !allowed(&lock(&shared.registry), profile, bot, &url) {
        return Err("unavailable");
    }
    let url_hash = crypto::hash(&url);
    let gate = shared.wake_tests.gate(bot);
    let _guard = gate.lock().await;
    if request.remove {
        let mut book = lock(&shared.events.0);
        if !book
            .active
            .get(bot)
            .is_some_and(|item| item.url_hash == url_hash && item.until > now())
        {
            return Err("missing");
        }
        book.active.remove(bot);
        return Ok(json!({}));
    }
    let secret = Zeroizing::new(request.secret.ok_or("invalid")?);
    let key = key(&secret).ok_or("invalid")?;
    if request.ttl_ms == Some(0) || request.max_age_ms.is_some_and(|age| age < 0) {
        return Err("invalid");
    }
    let ttl = i64::try_from(request.ttl_ms.unwrap_or(1_800_000))
        .unwrap_or(HOUR)
        .clamp(MINUTE, HOUR);
    let backend = shared.config.backend.clone().bound(profile);
    let store = signals::boxes(shared, &backend, profile).map_err(|_| "unavailable")?;
    let mut cursor = match request.cursor {
        Some(raw) => raw
            .parse::<i64>()
            .ok()
            .filter(|id| *id >= 0)
            .ok_or("invalid")?,
        None => store.cursor(bot).await.map_err(|_| "unavailable")?,
    };
    let (epoch, id) = {
        let mut book = lock(&shared.events.0);
        let at = now();
        book.probes
            .retain(|_, last| at.saturating_sub(*last) < 10_000);
        if book.probes.contains_key(bot) {
            return Err("busy");
        }
        let id = match book.active.get(bot).filter(|it| it.until > at) {
            Some(item) if item.url_hash == url_hash => {
                cursor = cursor.max(item.cursor);
                item.id.clone()
            }
            Some(_) => return Err("busy"),
            None => nonce()?,
        };
        book.probes.insert(bot.clone(), at);
        (book.epoch, id)
    };
    let challenge = nonce()?;
    let test = EventPost {
        url: url.clone(),
        key: key.clone(),
        subscription: id.clone(),
        id: format!("msg_verification_{}", nonce()?),
        body: json!({"type":"verification","challenge":challenge}).to_string(),
        challenge: Some(challenge),
    };
    tokio::time::timeout(Duration::from_secs(15), backend.post_event(test))
        .await
        .map_err(|_| "timeout")??;
    let until = now().saturating_add(ttl);
    let timestamp = OffsetDateTime::from_unix_timestamp_nanos(i128::from(until) * 1_000_000)
        .ok()
        .and_then(|at| at.format(&Rfc3339).ok())
        .ok_or("unavailable")?;
    let (stop, mut cancelled) = watch::channel(());
    {
        let registry = lock(&shared.registry);
        if shared.closing.load(Ordering::Relaxed) || !allowed(&registry, profile, bot, &url) {
            return Err("unavailable");
        }
        let mut book = lock(&shared.events.0);
        if book.epoch != epoch {
            return Err("unavailable");
        }
        if let Some(old) = book.active.get(bot) {
            cursor = cursor.max(old.cursor);
        }
        book.active.insert(
            bot.clone(),
            Live {
                id: id.clone(),
                until,
                cursor,
                url_hash,
                _stop: stop,
            },
        );
    }
    let reply =
        json!({"id":id,"refreshBefore":timestamp,"cursor":cursor.to_string(),"truncated":false});
    let mut stream = Stream {
        shared: shared.clone(),
        bot: bot.clone(),
        profile: profile.clone(),
        fence: link.link.clone(),
        key,
        url,
        id,
        until,
        cursor,
        max_age_ms: request.max_age_ms,
    };
    tokio::spawn(async move {
        tokio::select! {
            biased;
            _=cancelled.changed()=>return,
            _=tokio::time::sleep(Duration::from_millis(ttl.unsigned_abs()))=>{},
            ()=stream.deliver()=>{},
        }
        let mut book = lock(&stream.shared.events.0);
        if book
            .active
            .get(&stream.bot)
            .is_some_and(|live| live.id == stream.id && live.until == stream.until)
        {
            book.active.remove(&stream.bot);
        }
    });
    Ok(reply)
}

struct Stream {
    shared: Arc<Shared>,
    bot: String,
    profile: String,
    fence: Arc<Fence>,
    url: String,
    key: Zeroizing<Vec<u8>>,
    id: String,
    until: i64,
    cursor: i64,
    max_age_ms: Option<i64>,
}

impl Stream {
    fn active(&self) -> bool {
        !self.shared.closing.load(Ordering::Relaxed)
            && now() < self.until
            && allowed(
                &lock(&self.shared.registry),
                &self.profile,
                &self.bot,
                &self.url,
            )
    }
    async fn deliver(&mut self) {
        let backend = self.shared.config.backend.clone().bound(&self.profile);
        let mut news = self.shared.signals.news.subscribe();
        let mut failures = 0u32;
        while self.active() {
            // Read one at a time. On each retry the computer checks the chat again,
            // so a move or a permission change cannot expose an old snapshot.
            let next = Poll {
                cursor: Some(self.cursor.to_string()),
                max_events: Some(1),
                max_age_ms: self.max_age_ms,
            };
            let Ok(answer) =
                signals::poll(&self.shared, &self.profile, &self.bot, &self.fence, next).await
            else {
                break;
            };
            let Ok(page) = serde_json::from_str::<Value>(&answer.text) else {
                break;
            };
            let Some(cursor) = page["cursor"].as_str().and_then(|v| v.parse::<i64>().ok()) else {
                break;
            };
            if let Some(mut event) = page["events"].get(0).cloned() {
                if !self.active() {
                    break;
                }
                event["cursor"] = json!(self.cursor.to_string());
                let post = EventPost {
                    subscription: self.id.clone(),
                    id: format!("msg_{}_{cursor}", self.id),
                    url: self.url.clone(),
                    key: self.key.clone(),
                    body: event.to_string(),
                    challenge: None,
                };
                if backend.post_event(post).await.is_err() {
                    failures += 1;
                    if failures >= 6 {
                        super::note_told(
                            &self.shared,
                            &self.bot,
                            false,
                            "Delivery stopped. Renew the subscription to try again.".into(),
                        );
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(1 << failures)).await;
                    continue;
                }
                failures = 0;
                if let Ok(store) = signals::boxes(&self.shared, &backend, &self.profile) {
                    let _ = store.take(&self.bot, vec![cursor], now(), "told").await;
                }
                super::note_told(&self.shared, &self.bot, true, "Activity delivered.".into());
                // Limit the rate at which a recovered connection drains its backlog.
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            self.cursor = cursor;
            if let Some(live) = lock(&self.shared.events.0).active.get_mut(&self.bot) {
                if live.id != self.id || live.until != self.until {
                    break;
                }
                live.cursor = cursor;
            } else {
                break;
            }
            if page["hasMore"] == true {
                continue;
            }
            tokio::select! {
                result=news.recv()=>if matches!(result,Err(tokio::sync::broadcast::error::RecvError::Closed)){break;},
                _=tokio::time::sleep(Duration::from_secs(60))=>{},
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_verified_host_is_exact_and_only_accepts_secure_webhook_keys() {
        assert!(on_site(
            "assistant.example",
            "https://assistant.example/path"
        ));
        for url in [
            "http://assistant.example/",
            "https://assistant.example:1234/path",
            "https://user@assistant.example/path",
            "https://assistant.example.evil.invalid/",
            "https://assistant.example/#fragment",
            "https://127.0.0.1/",
        ] {
            assert!(!on_site("assistant.example", url));
        }
        for n in [0, 16, 23, 24, 32, 64, 65] {
            let s = format!("whsec_{}", STANDARD.encode(vec![0; n]));
            assert_eq!(key(&s).is_some(), (24..=64).contains(&n));
        }
        assert!(key("whsec_bad!").is_none());
    }

    #[tokio::test]
    async fn a_pause_cancels_only_this_links_pending_request() {
        let subscriptions = Subscriptions::default();
        let mut waiting = Vec::new();
        for id in ["one", "two"] {
            let (stop, rx) = watch::channel(());
            lock(&subscriptions.0).active.insert(
                id.into(),
                Live {
                    url_hash: "hash".into(),
                    id: id.into(),
                    cursor: 0,
                    until: now() + HOUR,
                    _stop: stop,
                },
            );
            waiting.push(rx);
        }
        subscriptions.stop(Some("one"));
        assert!(waiting[0].has_changed().is_err());
        assert!(waiting[1].has_changed().is_ok());
        subscriptions.stop(None);
        assert!(waiting[1].has_changed().is_err());
    }
}
