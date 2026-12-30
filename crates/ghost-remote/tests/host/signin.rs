//! Signing a bot in, as the running service does it: against a relay the test drives, with paired
//! devices, notifications, the door on this computer and a second start. What is decided, and in
//! which order things may come, is tested beside the card itself (`src/card/tests.rs`).

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use ghost_protocol::remote::{
    RemoteBotCard, RemoteBotCardState, RemoteBotQuestion, RemoteBotQuestionState, RemoteBotRights,
    RemoteStatus,
};
use ghost_remote::card::No;

use super::*;

/// What a relay that signs bots in says as soon as it took the desktop's socket.
const SIGNS: &str = r#"f{"push":1,"card":1}"#;

/// A relay that signs bots in, with what it heard on the way to what a test waits for.
struct Desk {
    relay: Relay,
    seen: Vec<String>,
}

/// A program that asks, as the relay hands it on.
struct Asking {
    id: String,
    key: [u8; 32],
}

impl Desk {
    /// The relay the computer comes to, which says that it signs bots in, and is told how things
    /// stand.
    async fn meet(rig: &Rig) -> (Self, Value) {
        loop {
            let mut relay = Relay::accept(&rig.listener).await;
            relay.send(SIGNS).await;
            // The run before a restart may have come too, and gone.
            let there = tokio::time::timeout(Duration::from_secs(5), relay.socket.next())
                .await
                .expect("it says something");
            let Some(Ok(Message::Text(first))) = there else {
                continue;
            };
            assert!(first.as_str().starts_with("l["), "{first}");
            let mut desk = Self {
                relay,
                seen: Vec::new(),
            };
            let state = desk.state().await;
            return (desk, state);
        }
    }

    /// The next message for `browser`. What is said to others meanwhile is kept in `seen`.
    async fn message(&mut self, browser: &mut Browser) -> Value {
        loop {
            let frame = self.relay.next().await;
            if frame.starts_with(&format!("m{} ", browser.cid)) {
                return browser.open(&frame);
            }
            self.seen.push(frame);
        }
    }

    /// Sends a request from `browser` and returns its reply; events that come first are set aside.
    async fn request(&mut self, browser: &mut Browser, body: Value) -> Value {
        let id = browser.send(&mut self.relay, body).await;
        loop {
            let message = self.message(browser).await;
            if message["re"] == json!(id) {
                return message;
            }
            browser.events.push(message);
        }
    }

    async fn event(&mut self, browser: &mut Browser) -> Value {
        if browser.events.is_empty() {
            self.message(browser).await
        } else {
            browser.events.remove(0)
        }
    }

    async fn says(&mut self, word: Value) {
        self.relay.send(format!("q{word}")).await;
    }

    /// The next thing said about signing bots in that has the part `part`; everything before it is
    /// kept in `seen`, and it too.
    async fn hears(&mut self, part: &str) -> Value {
        loop {
            let frame = self.relay.next().await;
            self.seen.push(frame.clone());
            if let Some(body) = frame.strip_prefix('q') {
                let said: Value = serde_json::from_str(body).expect("json");
                if let Some(found) = said.get(part) {
                    return found.clone();
                }
            }
        }
    }

    /// How things stand, by the computer's word, worked through and said back.
    async fn state(&mut self) -> Value {
        let state = self.hears("state").await;
        self.says(json!({ "heard": state["n"] })).await;
        state
    }

    /// Opens a card for `kind` whose address the relay takes. Its code.
    async fn card(&mut self, rig: &Rig, kind: &str) -> String {
        rig.service.open_bot_card(kind).expect("a card");
        let code = loop {
            if let Some(code) = self.state().await["card"]["code"].as_str() {
                break code.to_owned();
            }
        };
        self.says(json!({ "card": { "code": code, "ok": true } }))
            .await;
        until(rig, |card| card.state == RemoteBotCardState::Waiting).await;
        code
    }

    /// A program asks at the address `code`.
    async fn ask(&mut self, rig: &Rig, code: &str, name: &str, site: &str) -> Asking {
        let asking = Asking {
            id: crypto::encode(&crypto::random::<12>().expect("random")),
            key: crypto::random().expect("random"),
        };
        self.says(json!({ "ask": {
            "id": asking.id, "at": format!("c:{code}"), "code": code, "number": "48", "name": name,
            "site": site, "proven": !site.is_empty(), "by_code": false,
            "key": crypto::encode(&asking.key), "ms": 120_000,
        }}))
        .await;
        until(
            rig,
            |card| matches!(&card.state, RemoteBotCardState::Asked { ask } if ask.id == asking.id),
        )
        .await;
        asking
    }

    /// The relay took the answer to `ask`.
    async fn took(&mut self, ask: &str, yes: bool) {
        self.says(json!({ "taken": { "ask": ask, "ok": true, "yes": yes } }))
            .await;
    }

    /// A bot calls a tool with its link's own token. What it hears.
    async fn call(&mut self, bot: &str, token: &str) -> Value {
        let rid = crypto::encode(&crypto::random::<6>().expect("random"));
        self.relay
            .send(format!(
                "b{}",
                json!({ "rid": rid, "bot": bot, "token": token, "tool": "chats", "args": {} })
            ))
            .await;
        loop {
            let frame = self.relay.next().await;
            self.seen.push(frame.clone());
            if let Some(body) = frame.strip_prefix('b') {
                let answer: Value = serde_json::from_str(body).expect("json");
                assert_eq!(answer["rid"], json!(rid));
                return answer;
            }
        }
    }
}

/// What the sealed answer holds: the link's token, for this computer and this link only.
fn unsealed(rig: &Rig, asking: &Asking, answer: &Value) -> String {
    let whole = base64_url(answer["sealed"].as_str().expect("sealed"));
    let (nonce, sealed) = whole.split_at(12);
    let nonce: [u8; 12] = nonce.try_into().expect("a nonce");
    let bot = answer["bot"].as_str().expect("a link");
    let open = |about: String| {
        Aes256Gcm::new_from_slice(&asking.key)
            .expect("key")
            .decrypt(
                &Nonce::<aes_gcm::aes::cipher::typenum::U12>::from(nonce),
                Payload {
                    msg: sealed,
                    aad: about.as_bytes(),
                },
            )
    };
    assert!(open(format!("ghost sign-in v1 link {} other", host_id(rig))).is_err());
    let token = open(format!("ghost sign-in v1 link {} {bot}", host_id(rig))).expect("opens");
    String::from_utf8(token).expect("text")
}

fn base64_url(text: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text)
        .expect("base64url")
}

/// The card, once `there` is so of it.
async fn until(rig: &Rig, there: impl Fn(&RemoteBotCard) -> bool) -> RemoteBotCard {
    for _ in 0..200 {
        if let Some(card) = rig.service.status().card
            && there(&card)
        {
            return card;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the card stands so: {:?}", rig.service.status().card);
}

/// How things stand, once `there` is so of them.
async fn status_when(rig: &Rig, there: impl Fn(&RemoteStatus) -> bool) -> RemoteStatus {
    for _ in 0..200 {
        let status = rig.service.status();
        if there(&status) {
            return status;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("it stands so: {:?}", rig.service.status());
}

/// The relay's word that it took a yes is kept: a restart does not undo that yes any more.
async fn confirmed(rig: &Rig) {
    status_when(rig, |_| {
        std::fs::read_to_string(&rig.path).is_ok_and(|saved| !saved.contains("\"pending\""))
    })
    .await;
}

/// The computer closed its connection.
async fn left(relay: &mut Relay) {
    loop {
        match tokio::time::timeout(Duration::from_secs(5), relay.socket.next())
            .await
            .expect("it closes")
        {
            None | Some(Err(_) | Ok(Message::Close(_))) => return,
            Some(Ok(_)) => {}
        }
    }
}

fn question(status: &RemoteStatus, ask: &str) -> RemoteBotQuestion {
    status
        .questions
        .iter()
        .find(|question| question.ask == ask)
        .cloned()
        .unwrap_or_else(|| panic!("the question {ask} is remembered: {:?}", status.questions))
}

fn usual() -> RemoteBotRights {
    RemoteBotRights::default()
}

/// The one before it is over, and the service starts again on what it saved.
async fn restart(rig: &mut Rig) {
    rig.service.shutdown();
    let changes = rig.changes.clone();
    rig.service = Service::start(
        Config {
            path: rig.path.clone(),
            relay: format!(
                "ws://127.0.0.1:{}",
                rig.listener.local_addr().expect("address").port()
            ),
            site: "https://auracode.test".into(),
            host_name: "Studio".into(),
            profile: "local".into(),
            backend: rig.app.clone(),
            changed: Arc::new(move || {
                changes.fetch_add(1, Ordering::Relaxed);
            }),
            deliver: Arc::new(|_| Box::pin(async { ghost_remote::Sent::delivered() })),
        },
        &tokio::runtime::Handle::current(),
    )
    .expect("service");
}

#[tokio::test]
async fn a_bot_signs_in_and_its_person_approves_it() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, state) = Desk::meet(&rig).await;
    assert_eq!(state["links"], json!([]));
    assert_eq!(state["card"], Value::Null);
    assert_eq!(state["ask"], Value::Null);

    let code = desk.card(&rig, "grok").await;
    let card = rig.service.status().card.expect("a card");
    assert_eq!(card.kind, "grok");
    assert_eq!(card.code, format!("{}-{}", &code[..4], &code[4..]));
    assert_eq!(
        card.address,
        format!("https://auracode.test/mcp/{}", card.code)
    );
    assert!(card.expires_at - now_ms() <= 10 * 60_000);
    assert!(card.question.is_none());

    let asking = desk.ask(&rig, &code, "Grok", "grok.com").await;
    let card = rig.service.status().card.expect("a card");
    let RemoteBotCardState::Asked { ask } = &card.state else {
        panic!("{card:?}");
    };
    assert_eq!((ask.number.as_str(), ask.client.proven), ("48", true));
    assert_eq!(
        card.question.expect("its question").state,
        RemoteBotQuestionState::Open
    );
    // Nothing exists before the yes, and the relay has been told of nothing.
    assert!(rig.service.status().bots.is_empty());

    desk.seen.clear();
    let link = rig
        .service
        .approve_bot(
            &asking.id,
            &RemoteBotRights {
                ship: true,
                projects: Some(vec!["p1".into()]),
                ..usual()
            },
            None,
        )
        .expect("approved");
    let answer = desk.hears("answer").await;
    assert_eq!(answer["ok"], true);
    assert_eq!(answer["bot"], json!(link));
    assert_eq!(answer["at"], json!(format!("c:{code}")));
    // First the link the relay lets calls through for, then the one it gives keys for, and only
    // then the answer that hands it out.
    let kinds: Vec<&str> = desk
        .seen
        .iter()
        .map(|frame| match frame.split_at(2).0 {
            "l[" => "links",
            _ if frame.contains("\"state\"") => "state",
            _ => "answer",
        })
        .collect();
    assert_eq!(kinds, ["links", "state", "answer"], "{:?}", desk.seen);
    let token = unsealed(&rig, &asking, &answer);
    let hash = crypto::hash(&token);
    assert!(desk.seen[0].contains(&hash));
    let state: Value = serde_json::from_str(&desk.seen[1][1..]).expect("json");
    assert_eq!(state["state"]["links"][0]["hash"], json!(hash));
    assert_eq!(state["state"]["links"][0]["code"], json!(code));
    assert_eq!(state["state"]["ask"], json!(asking.id));
    // The token goes sealed, and nowhere else.
    assert!(desk.seen.iter().all(|frame| !frame.contains(&token)));

    let card = until(&rig, |card| {
        card.state == RemoteBotCardState::Approved { bot: link.clone() }
    })
    .await;
    let became = card.question.expect("its question");
    assert_eq!(became.state, RemoteBotQuestionState::Approved);
    assert_eq!(became.bot.as_deref(), Some(link.as_str()));

    // The relay took it, so it is not said again, however long the bot takes.
    desk.took(&asking.id, true).await;
    confirmed(&rig).await;
    rig.service.card_later(Duration::from_secs(60));
    let answered = desk.call(&link, &token).await;
    assert_eq!(answered["error"], false, "{answered}");
    assert_eq!(
        desk.seen
            .iter()
            .filter(|frame| frame.contains("\"answer\""))
            .count(),
        1
    );
    until(&rig, |card| {
        card.state == RemoteBotCardState::Linked { bot: link.clone() }
    })
    .await;

    let bot = rig.service.status().bots.remove(0);
    assert_eq!((bot.name.as_str(), bot.kind.as_str()), ("Grok Bot", "grok"));
    assert!(bot.ship && !bot.ship_unasked && !bot.full && !bot.approve && !bot.full_access);
    assert_eq!(bot.projects, Some(vec!["p1".to_owned()]));
    assert_eq!(bot.client.expect("who signed in").site, "grok.com");
    assert_eq!((bot.signed_out, bot.approved_on), (None, None));
}

/// A relay from before all this ends the socket on a letter it does not know, and every paired
/// device with it.
#[tokio::test]
async fn a_relay_that_does_not_sign_bots_in_never_hears_of_it() {
    let rig = rig().await;
    let mut relay = online(&rig).await;
    // It has not said what it does yet.
    rig.service.open_bot_card("grok").expect("a card");
    relay.silent().await;
    until(&rig, |card| card.state == RemoteBotCardState::Opening).await;
    relay.send(r#"f{"push":1}"#).await;
    let card = until(&rig, |card| {
        matches!(card.state, RemoteBotCardState::Failed { .. })
    })
    .await;
    let RemoteBotCardState::Failed { reason } = card.state else {
        unreachable!()
    };
    assert_eq!(
        reason,
        "Ghost's servers do not sign bots in yet. Try again later, or link your bot with a key."
    );
    relay.silent().await;
    // Another card says so at once, and a link that takes a key works all the same.
    rig.service.open_bot_card("dots").expect("a card");
    until(&rig, |card| {
        card.kind == "dots" && matches!(card.state, RemoteBotCardState::Failed { .. })
    })
    .await;
    let key = rig.service.bot_key("muse", &usual(), None).expect("a key");
    let links = relay.next().await;
    assert!(
        links.starts_with("l[") && links.contains(&key.bot),
        "{links}"
    );
    rig.service.close_bot_card();
    relay.silent().await;

    // One that never says what it does: the card gives up after a while.
    rig.service.set_enabled(false).expect("off");
    left(&mut relay).await;
    rig.service.set_enabled(true).expect("on");
    let mut relay = Relay::accept(&rig.listener).await;
    relay.next().await;
    rig.service.open_bot_card("grok").expect("a card");
    rig.service.card_later(Duration::from_secs(20));
    until(&rig, |card| {
        matches!(&card.state, RemoteBotCardState::Failed { reason } if reason.starts_with("Ghost's servers did not answer"))
    })
    .await;
    relay.silent().await;
}

#[tokio::test]
async fn a_card_without_a_connection_says_why() {
    let rig = rig().await;
    // Off: there is nothing to open.
    assert!(matches!(rig.service.open_bot_card("grok"), Err(No::Off)));
    rig.service.set_enabled(true).expect("enable");
    // It connects, and what answers is no relay.
    drop(rig.listener.accept().await.expect("it comes"));
    let status = status_when(&rig, |status| {
        matches!(status.link, RemoteLink::Offline { .. })
    })
    .await;
    let RemoteLink::Offline { reason: why } = status.link else {
        unreachable!()
    };
    // Opening a card tries again at once.
    rig.service.open_bot_card("grok").expect("a card");
    drop(rig.listener.accept().await.expect("it comes again"));
    let card = until(&rig, |card| {
        matches!(card.state, RemoteBotCardState::Failed { .. })
    })
    .await;
    assert_eq!(card.state, RemoteBotCardState::Failed { reason: why });
}

#[tokio::test]
async fn a_no_after_the_yes_ends_the_link_here_and_at_the_relay() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let code = desk.card(&rig, "grok").await;
    let asking = desk.ask(&rig, &code, "Grok", "grok.com").await;
    let link = rig
        .service
        .approve_bot(&asking.id, &usual(), None)
        .expect("approved");
    let answer = desk.hears("answer").await;
    let token = unsealed(&rig, &asking, &answer);
    desk.took(&asking.id, true).await;
    assert_eq!(desk.call(&link, &token).await["error"], false);

    desk.seen.clear();
    let service = rig.service.clone();
    let ask = asking.id.clone();
    let said = tokio::spawn(async move {
        service
            .refuse_bot(&ask, Duration::from_secs(10))
            .await
            .expect("refused");
    });
    let answer = desk.hears("answer").await;
    assert_eq!(
        (&answer["ok"], &answer["ask"]),
        (&json!(false), &json!(asking.id))
    );
    assert!(answer.get("why").is_none(), "a no is a no: {answer}");
    let state = desk.hears("state").await;
    assert_eq!(state["links"], json!([]));
    assert_eq!(desk.seen[0], "l[]", "calls end first");
    // It is over here at once, and says what it waits for.
    let status = rig.service.status();
    assert!(status.bots.is_empty());
    let waits = question(&status, &asking.id);
    assert_eq!(waits.state, RemoteBotQuestionState::Ending);
    assert!(
        waits
            .reason
            .expect("why")
            .contains("have not confirmed yet")
    );
    assert!(!said.is_finished(), "it waits for the relay");
    assert_eq!(
        desk.call(&link, &token).await["text"],
        "This bot link was removed. Its owner can create a new one in Ghost."
    );
    desk.says(json!({ "heard": state["n"] })).await;
    tokio::time::timeout(Duration::from_secs(5), said)
        .await
        .expect("in time")
        .expect("done");
    let status = rig.service.status();
    let over = question(&status, &asking.id);
    assert_eq!(
        (over.state, over.reason),
        (RemoteBotQuestionState::Ended, None)
    );
    assert_eq!(over.bot.as_deref(), Some(link.as_str()));
    assert_eq!(
        status.card.expect("its card").state,
        RemoteBotCardState::Refused
    );
    // What the app keeps for the link is its to forget, once.
    let gone = rig.service.take_gone();
    assert_eq!(
        (gone.len(), gone[0].id.as_str(), gone[0].profile.as_str()),
        (1, link.as_str(), "local")
    );
    assert!(rig.service.take_gone().is_empty());
    // Again, and a yes after it: nothing comes back.
    rig.service
        .refuse_bot(&asking.id, Duration::from_secs(1))
        .await
        .expect("the same");
    assert!(matches!(
        rig.service.approve_bot(&asking.id, &usual(), None),
        Err(No::Refused)
    ));
    assert!(rig.service.status().bots.is_empty());
}

#[tokio::test]
async fn a_no_while_the_relay_is_away_is_finished_when_it_is_back() {
    let mut rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let code = desk.card(&rig, "grok").await;
    let asking = desk.ask(&rig, &code, "Grok", "grok.com").await;
    let link = rig
        .service
        .approve_bot(&asking.id, &usual(), None)
        .expect("approved");
    desk.hears("answer").await;
    desk.took(&asking.id, true).await;
    confirmed(&rig).await;
    drop(desk);
    status_when(&rig, |status| status.link != RemoteLink::Online).await;

    let asked_at = std::time::Instant::now();
    rig.service
        .refuse_bot(&asking.id, Duration::from_secs(30))
        .await
        .expect("refused");
    assert!(
        asked_at.elapsed() < Duration::from_secs(5),
        "nobody is there to wait for"
    );
    let status = rig.service.status();
    assert!(status.bots.is_empty());
    let waits = question(&status, &asking.id);
    assert_eq!(waits.state, RemoteBotQuestionState::Ending);
    assert!(
        waits
            .reason
            .expect("why")
            .contains("when this computer is online again")
    );

    // Also when Ghost is closed before the relay is back.
    restart(&mut rig).await;
    let (mut desk, state) = Desk::meet(&rig).await;
    assert_eq!(state["links"], json!([]));
    let status = status_when(&rig, |status| {
        question(status, &asking.id).state == RemoteBotQuestionState::Ended
    })
    .await;
    assert_eq!(
        question(&status, &asking.id).bot.as_deref(),
        Some(link.as_str())
    );
    // The address takes nobody else: what is asked there is refused by itself.
    let other = crypto::encode(&crypto::random::<12>().expect("random"));
    desk.says(json!({ "ask": {
        "id": other, "at": format!("c:{code}"), "code": code, "number": "11", "name": "Grok",
        "site": "grok.com", "proven": true, "by_code": false,
        "key": crypto::encode(&asking.key), "ms": 120_000,
    }}))
    .await;
    let answer = desk.hears("answer").await;
    assert_eq!(
        (&answer["ask"], &answer["ok"]),
        (&json!(other), &json!(false))
    );
    assert!(rig.service.status().card.is_none());
}

/// A yes the relay never confirmed goes with the run that said it: nothing would be there to answer
/// for the link.
#[tokio::test]
async fn a_yes_nobody_confirmed_is_gone_after_a_restart() {
    let mut rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let code = desk.card(&rig, "grok").await;
    let asking = desk.ask(&rig, &code, "Grok", "grok.com").await;
    let link = rig
        .service
        .approve_bot(&asking.id, &usual(), None)
        .expect("approved");
    let first = desk.hears("answer").await;
    // Not heard, it is said again after a while, as it was.
    rig.service.card_later(Duration::from_secs(10));
    assert_eq!(desk.hears("answer").await, first);
    drop(desk);
    restart(&mut rig).await;
    let status = rig.service.status();
    assert!(status.bots.is_empty(), "{status:?}");
    assert_eq!(
        question(&status, &asking.id).state,
        RemoteBotQuestionState::Ending
    );
    assert_eq!(rig.service.take_gone()[0].id, link);
    let (_desk, state) = Desk::meet(&rig).await;
    assert_eq!(state["links"], json!([]));
    status_when(&rig, |status| {
        question(status, &asking.id).state == RemoteBotQuestionState::Ended
    })
    .await;
}

#[tokio::test]
async fn a_question_is_of_the_workspace_it_came_to() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let code = desk.card(&rig, "grok").await;
    let asking = desk.ask(&rig, &code, "Grok", "grok.com").await;
    rig.service.profile_changed("other");
    let answer = desk.hears("answer").await;
    assert_eq!(
        (&answer["ok"], &answer["why"]),
        (&json!(false), &json!("elsewhere"))
    );
    let state = desk.state().await;
    assert_eq!(
        state["card"],
        Value::Null,
        "its address names nothing any more"
    );
    let status = rig.service.status();
    assert!(status.card.is_none() && status.questions.is_empty());
    assert!(matches!(
        rig.service.approve_bot(&asking.id, &usual(), None),
        Err(No::Over)
    ));
    // Nor back in the workspace it came to.
    rig.service.profile_changed("local");
    assert!(rig.service.approve_bot(&asking.id, &usual(), None).is_err());
    assert!(rig.service.status().bots.is_empty());
    assert_eq!(
        question(&rig.service.status(), &asking.id).state,
        RemoteBotQuestionState::Expired
    );
}

#[tokio::test]
async fn turning_remote_access_off_ends_the_card_first() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let code = desk.card(&rig, "grok").await;
    let asking = desk.ask(&rig, &code, "Grok", "grok.com").await;
    rig.service.set_enabled(false).expect("off");
    let answer = desk.hears("answer").await;
    assert_eq!(
        (&answer["ask"], &answer["why"]),
        (&json!(asking.id), &json!("closed"))
    );
    assert_eq!(desk.hears("state").await["card"], Value::Null);
    assert!(rig.service.status().card.is_none());
    assert!(matches!(
        rig.service.approve_bot(&asking.id, &usual(), None),
        Err(No::Off)
    ));
}

#[tokio::test]
async fn a_question_nobody_answers_is_over_after_two_minutes() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let code = desk.card(&rig, "grok").await;
    let asking = desk.ask(&rig, &code, "Grok", "grok.com").await;
    rig.service.card_later(Duration::from_secs(120));
    until(&rig, |card| card.state == RemoteBotCardState::Waiting).await;
    assert!(matches!(
        rig.service.approve_bot(&asking.id, &usual(), None),
        Err(No::Over)
    ));
    // A newer one takes the place of the one before it, and a yes to that one gives nothing.
    let first = desk.ask(&rig, &code, "Grok", "grok.com").await;
    let second = desk.ask(&rig, &code, "Grok", "grok.com").await;
    assert!(rig.service.approve_bot(&first.id, &usual(), None).is_err());
    assert!(rig.service.status().bots.is_empty());
    rig.service
        .approve_bot(&second.id, &usual(), None)
        .expect("the one on the screen");
    // The address ends with its ten minutes, except for the link.
    rig.service.close_bot_card();
    let code = desk.card(&rig, "grok").await;
    rig.service.card_later(Duration::from_secs(10 * 60));
    until(&rig, |card| card.state == RemoteBotCardState::Expired).await;
    loop {
        let state = desk.state().await;
        if state["card"].is_null() {
            assert!(!state.to_string().contains(&code), "{state}");
            break;
        }
    }
}

/// A paired page is asked too, once it said that it can show it, and gives the usual rights only.
#[tokio::test]
async fn a_paired_device_answers_with_the_usual_rights() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let (mut phone, _, _) = pair(&rig, &mut desk.relay, "aaaaaaaaaaaaaaaa").await;
    let (mut other, _, _) = pair(&rig, &mut desk.relay, "bbbbbbbbbbbbbbbb").await;
    let none = desk.request(&mut phone, json!({ "op": "bot_ask" })).await;
    assert_eq!((&none["ok"], &none["data"]), (&json!(true), &json!({})));

    let code = desk.card(&rig, "dots").await;
    let asking = desk.ask(&rig, &code, "ChatGPT", "chatgpt.com").await;
    let told = desk.event(&mut phone).await;
    assert_eq!(told["ev"], "bot_ask");
    assert_eq!(told["kind"], "dots");
    assert_eq!(told["ask"]["id"], json!(asking.id));
    assert_eq!(told["ask"]["number"], "48");
    assert_eq!(
        told["ask"]["client"],
        json!({ "name": "ChatGPT", "site": "chatgpt.com", "proven": true })
    );
    assert!(told.get("renews").is_none());
    // Neither a device's word nor anything beside the answer changes what the link may do.
    let approved = desk
        .request(
            &mut phone,
            json!({ "op": "answer_bot_ask", "ask": asking.id, "approve": true, "rights": { "full": true }, "full": true }),
        )
        .await;
    assert_eq!(approved["data"]["state"], "approved", "{approved}");
    let status = rig.service.status();
    let bot = &status.bots[0];
    assert_eq!(approved["data"]["bot"], json!(bot.id));
    assert_eq!(bot.approved_on.as_deref(), Some("Phone"));
    assert!(
        !bot.full
            && !bot.read_only
            && !bot.ship
            && !bot.ship_unasked
            && !bot.approve
            && !bot.full_access
            && !bot.forms,
        "{bot:?}"
    );
    // It hears that the question is gone; the page that never asked hears nothing of it at all.
    let over = desk.event(&mut phone).await;
    assert_eq!(over, json!({ "ev": "bot_ask" }));
    let quiet = desk.request(&mut other, json!({ "op": "overview" })).await;
    assert_eq!(quiet["ok"], true);
    assert!(other.events.is_empty(), "{:?}", other.events);

    // Twice, one that is over, and one that never was.
    for (ask, approve, code) in [
        (asking.id.as_str(), true, "over"),
        ("AAAAAAAAAAAAAAAA", true, "not_found"),
        ("AAAAAAAAAAAAAAAA", false, "not_found"),
        ("nothing", false, "not_found"),
    ] {
        let refused = desk
            .request(
                &mut phone,
                json!({ "op": "answer_bot_ask", "ask": ask, "approve": approve }),
            )
            .await;
        assert_eq!(refused["error"]["code"], code, "{ask}: {refused}");
    }
    assert_eq!(rig.service.status().bots.len(), 1);
    // A no after its yes ends the link, as at the computer.
    let ended = desk
        .request(
            &mut phone,
            json!({ "op": "answer_bot_ask", "ask": asking.id, "approve": false }),
        )
        .await;
    assert_eq!(ended["data"]["state"], "ending", "{ended}");
    assert!(
        ended["data"]["reason"]
            .as_str()
            .expect("why")
            .starts_with("The link is gone")
    );
    assert!(rig.service.status().bots.is_empty());
}

/// The same question on two screens: one answer counts, and the other is told so.
#[tokio::test]
async fn one_answer_counts_when_two_are_given() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let (mut phone, _, _) = pair(&rig, &mut desk.relay, "aaaaaaaaaaaaaaaa").await;
    let code = desk.card(&rig, "grok").await;
    let asking = desk.ask(&rig, &code, "Grok", "grok.com").await;
    let shown = desk.request(&mut phone, json!({ "op": "bot_ask" })).await;
    assert_eq!(shown["data"]["ask"]["id"], json!(asking.id));
    let link = rig
        .service
        .approve_bot(
            &asking.id,
            &RemoteBotRights {
                full: true,
                ..usual()
            },
            None,
        )
        .expect("approved");
    let late = desk
        .request(
            &mut phone,
            json!({ "op": "answer_bot_ask", "ask": asking.id, "approve": true }),
        )
        .await;
    assert_eq!(late["error"]["code"], "over", "{late}");
    let bots = rig.service.status().bots;
    assert_eq!(
        (bots.len(), bots[0].id.as_str(), bots[0].full),
        (1, link.as_str(), true)
    );
    assert_eq!(bots[0].approved_on, None);
}

#[tokio::test]
async fn a_phone_that_can_show_it_is_told_who_asks() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    // Two phones hear of what needs them. One of them can show a bot's question.
    let old = "ab".repeat(32);
    notified_phone(&rig, &mut desk.relay, "aaaaaaaaaaaaaaaa", &old, json!({})).await;
    let (mut phone, device, key) = pair_app(&rig, &mut desk.relay, "bbbbbbbbbbbbbbbb").await;
    let new = "cd".repeat(32);
    for body in [
        json!({ "op": "push_register", "token": new, "env": "sandbox" }),
        json!({ "op": "bot_ask" }),
    ] {
        let (done, _) = ask(&mut desk.relay, &mut phone, body).await;
        assert_eq!(done["ok"], true, "{done}");
    }
    desk.relay.send("cbbbbbbbbbbbbbbbb").await;
    let host = host_id(&rig);

    let code = desk.card(&rig, "claude").await;
    let first = desk.ask(&rig, &code, "Claude", "claude.ai").await;
    let push = next_push(&mut desk.relay).await;
    assert_eq!(
        push["to"],
        json!(new),
        "not the phone that would not know it"
    );
    assert!(push["ttl"].as_u64().expect("ttl") <= 120);
    let says = opened(&push, &host, &device, &key);
    assert_eq!(says["kind"], "bot_ask");
    assert_eq!(says["title"], "A bot asks to be linked");
    assert_eq!(
        says["line"],
        "It is claude.ai. Its sign-in page has to show 48."
    );
    assert_eq!(says["ask"], json!(first.id));
    assert!(says.get("chat").is_none());
    // A newer question takes its place at once: the number it shows would be wrong.
    let second = desk.ask(&rig, &code, "Claude", "claude.ai").await;
    let newer = next_push(&mut desk.relay).await;
    assert_eq!(newer["collapse"], push["collapse"]);
    assert_eq!(
        opened(&newer, &host, &device, &key)["ask"],
        json!(second.id)
    );

    rig.service
        .refuse_bot(&second.id, Duration::from_secs(1))
        .await
        .expect("refused");
    let back = next_push(&mut desk.relay).await;
    assert_eq!(
        (&back["collapse"], &back["sound"]),
        (&push["collapse"], &json!(false))
    );
    let says = opened(&back, &host, &device, &key);
    assert_eq!(
        (&says["kind"], &says["ask"]),
        (&json!("resolved"), &json!(second.id))
    );
    assert_eq!(says["line"], "Answered on the computer.");
    assert!(
        pushes_for(&mut desk.relay, Duration::from_millis(400))
            .await
            .is_empty()
    );
}

/// No remote access is needed for a local link. A relay cannot claim to be the local helper,
/// even if given both halves of the link by mistake.
#[tokio::test]
async fn local_card_does_not_enable_the_relay_or_accept_calls_from_it() {
    let rig = rig().await;
    let link = rig
        .service
        .link_bot("hermes", &usual(), None)
        .expect("local link");
    assert!(!rig.service.status().enabled);
    let door = Door::of(&rig).await;
    let result = door.call(&link.url, "chats", json!({})).await;
    assert_eq!(result["error"], false, "{result}");
    let (bot, token) = reference(&link.url);
    let mut relay = online(&rig).await;
    relay
        .send(format!(
            "b{}",
            json!({ "rid": "r1", "bot": bot, "token": token,
        "tool": "chats", "args": {}, "here": true, "from": "person" })
        ))
        .await;
    let answer = relay.next().await;
    let answer: Value = serde_json::from_str(
        answer
            .strip_prefix('b')
            .expect("no local link sent to the relay"),
    )
    .expect("json");
    assert_eq!(answer["error"], true, "{answer}");
    assert_eq!(rig.service.status().bots[0].calls, 1);
}

/// A bot on this computer: its calls come through the door, and nothing of it needs the relay.
#[tokio::test]
async fn a_link_made_here_is_linked_by_its_first_call_at_the_door() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let older = rig
        .service
        .create_bot("Hermes", ghost_remote::bot::Rights::CHATS)
        .expect("a link from before");
    let link = rig
        .service
        .link_bot("hermes", &usual(), Some(&older.id))
        .expect("a link");
    let status = rig.service.status();
    assert_eq!(status.bots.len(), 1, "it takes the place of the older one");
    assert_eq!(
        (status.bots[0].id.as_str(), status.bots[0].kind.as_str()),
        (link.id.as_str(), "hermes")
    );
    let card = status.card.expect("a card");
    assert_eq!(
        card.state,
        RemoteBotCardState::Approved {
            bot: link.id.clone()
        }
    );
    assert_eq!((card.address.as_str(), card.code.as_str()), ("", ""));
    assert_eq!(rig.service.take_gone()[0].id, older.id);
    assert!(
        link.url
            .starts_with("https://auracode.test/api/remote/v1/mcp/")
    );

    let door = loop {
        if let Ok(bytes) = std::fs::read(rig.path.with_file_name("door.json"))
            && let Ok(door) = serde_json::from_slice::<Value>(&bytes)
        {
            break door;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let port = u16::try_from(door["port"].as_u64().expect("port")).expect("port");
    let stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .expect("door");
    let (read, mut write) = stream.into_split();
    let mut read = BufReader::new(read);
    for request in [
        json!({ "op": "hello", "challenge": crypto::encode(&[7_u8; 16]) }),
        json!({ "link": link.url, "op": "call", "tool": "chats", "args": {} }),
    ] {
        write
            .write_all(format!("{request}\n").as_bytes())
            .await
            .expect("sent");
        let mut line = String::new();
        read.read_line(&mut line).await.expect("answer");
        assert!(!line.contains("\"error\":true"), "{line}");
    }
    until(&rig, |card| {
        card.state
            == RemoteBotCardState::Linked {
                bot: link.id.clone(),
            }
    })
    .await;
    // Removed by hand, its card goes with it, and there is nothing left for the app to be told.
    rig.service.remove_bot(&link.id).expect("removed");
    assert!(rig.service.status().card.is_none());
    assert!(rig.service.take_gone().is_empty());
}

#[tokio::test]
async fn a_key_is_the_links_own_and_the_same_in_both_addresses() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let key = rig
        .service
        .bot_key(
            "muse",
            &RemoteBotRights {
                read_only: true,
                full: true,
                ..usual()
            },
            None,
        )
        .expect("a key");
    assert_eq!(key.address, "https://auracode.test/mcp");
    let parts: Vec<&str> = key.key.split('.').collect();
    assert_eq!(
        (parts.len(), parts[0], parts[1]),
        (3, host_id(&rig).as_str(), key.bot.as_str())
    );
    assert_eq!(
        key.url,
        format!(
            "https://auracode.test/api/remote/v1/mcp/{}/{}.{}",
            parts[0], parts[1], parts[2]
        )
    );
    let state = desk.state().await;
    let link = &state["links"][0];
    assert_eq!(
        (&link["id"], &link["hash"]),
        (&json!(key.bot), &json!(crypto::hash(parts[2])))
    );
    // Reading only wins over everything else, as for every link; and it has no address of its own.
    assert_eq!(link["read"], true);
    assert!(
        link.get("full").is_none() && link.get("code").is_none(),
        "{link}"
    );
    assert_eq!(desk.call(&key.bot, parts[2]).await["error"], false);
    until(&rig, |card| {
        card.state
            == RemoteBotCardState::Linked {
                bot: key.bot.clone(),
            }
    })
    .await;
}

/// A bot whose keys ended signs in again at the address it had: the same link, renewed.
#[tokio::test]
async fn a_bot_that_was_signed_out_renews_its_link() {
    let rig = rig().await;
    rig.service.set_enabled(true).expect("enable");
    let (mut desk, _) = Desk::meet(&rig).await;
    let code = desk.card(&rig, "claude").await;
    let first = desk.ask(&rig, &code, "Claude", "claude.ai").await;
    let link = rig
        .service
        .approve_bot(
            &first.id,
            &RemoteBotRights {
                full: true,
                ..usual()
            },
            None,
        )
        .expect("approved");
    let answer = desk.hears("answer").await;
    let old = unsealed(&rig, &first, &answer);
    desk.took(&first.id, true).await;
    assert_eq!(desk.call(&link, &old).await["error"], false);
    rig.service.close_bot_card();

    desk.says(json!({ "ended": { "bot": link, "why": "copied" } }))
        .await;
    let status = status_when(&rig, |status| status.bots[0].signed_out.is_some()).await;
    let out = status.bots[0].signed_out.clone().expect("signed out");
    assert!(
        out.reason
            .starts_with("An old key of this bot was used again")
    );

    let again = desk.ask(&rig, &code, "Claude", "claude.ai").await;
    let card = rig.service.status().card.expect("a card of its own");
    assert_eq!(card.renews.as_deref(), Some(link.as_str()));
    assert_eq!(card.kind, "claude");
    let renewed = rig
        .service
        .approve_bot(&again.id, &usual(), None)
        .expect("approved");
    assert_eq!(renewed, link, "the same link");
    let answer = desk.hears("answer").await;
    let new = unsealed(&rig, &again, &answer);
    assert_ne!(new, old);
    desk.took(&again.id, true).await;
    assert_eq!(
        desk.call(&link, &old).await["error"],
        true,
        "the former key is dead"
    );
    assert_eq!(desk.call(&link, &new).await["error"], false);
    let bots = rig.service.status().bots;
    assert_eq!(bots.len(), 1);
    assert_eq!((bots[0].full, bots[0].signed_out.is_none()), (false, true));
    // A new address by hand gives it a key, and the one it signed in at is nobody's.
    let by_hand = rig.service.renew_bot(&link).expect("saved").expect("here");
    assert!(by_hand.url.contains("/api/remote/v1/mcp/"));
    loop {
        let state = desk.state().await;
        if state["links"][0].get("code").is_none() {
            break;
        }
    }
}

#[tokio::test]
async fn a_grok_routine_must_echo_a_private_test_and_cannot_override_removal() {
    let rig = rig().await;
    let mut relay = online(&rig).await;
    let link = rig.service.bot_key("grok", &usual(), None).expect("link");
    let (bot, token) = reference(&link.url);
    assert!(relay.next().await.contains(&bot));
    let call = async |relay: &mut Relay, args: Value| -> Value {
        relay
            .send(format!(
                "b{}",
                json!({
                    "rid":"wake", "bot":bot, "token":token, "tool":"wake_me", "args":args
                })
            ))
            .await;
        let next = relay.next().await;
        let answer: Value =
            serde_json::from_str(next.strip_prefix('b').expect("bot answer")).expect("json");
        assert_eq!(answer["rid"], "wake");
        answer
    };
    let secret = crypto::encode(&crypto::random::<32>().expect("random"));
    let address =
        json!({"url":"https://grok.com/routines/one/webhook", "key":secret, "kind":"grok"});
    let first = call(&mut relay, address.clone()).await;
    assert_eq!(first["error"], false, "{first}");
    let proof = rig
        .app
        .wake_proof
        .lock()
        .expect("proof")
        .clone()
        .expect("test");
    assert!(rig.service.bot_callback(&bot).is_none());
    assert!(!first.to_string().contains(&proof));
    assert!(!first.to_string().contains(&secret));
    assert_eq!(
        call(&mut relay, json!({"proof":"wrong"})).await["error"],
        true
    );
    assert!(rig.service.bot_callback(&bot).is_none());
    let verified = call(&mut relay, json!({"proof":proof})).await;
    assert_eq!(verified["error"], false, "{verified}");
    assert_eq!(
        rig.service.bot_callback(&bot).expect("saved").url,
        address["url"]
    );
    let saved = std::fs::read_to_string(&rig.path).expect("registry");
    assert!(!saved.contains(&proof));
    assert!(!saved.contains(&secret));
    assert!(rig.service.set_bot_callback(&bot, None).expect("clear"));
    let blocked = call(&mut relay, address).await;
    assert_eq!(blocked["error"], true);
    assert!(
        blocked["text"]
            .as_str()
            .expect("text")
            .contains("Remote access"),
        "{blocked}"
    );
}
