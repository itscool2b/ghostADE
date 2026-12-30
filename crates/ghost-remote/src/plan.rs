//! Plans: what this computer tells a relay that counts the computers of a Ghost account.
//!
//! A connection is a computer. The relay gives this one a place in its account and serves
//! everything on it while it holds one; a phone, a bot or an automation never counts. The relay
//! decides (`apps/relay/src/plan.ts`, `docs/remote-sessions.md`, "Plans"). This side shows it the
//! entitlement the website signed for this computer, lists what is paired with it and linked to
//! it, names the device each accepted socket belongs to, gives the place back when nobody is
//! signed in any more or remote access is turned off, and keeps what the relay answered for
//! Settings. It decides nothing: the app is open source, so a limit kept here is a limit anyone
//! can patch out.
//!
//! None of it is sent to a relay that did not say it counts (`f{"plan":1}`): an older relay
//! ends the desktop's socket on a frame it does not know.

use std::collections::HashSet;

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::registry::Registry;

/// The name the website and the relay know this computer by: a hash of its relay id, so the id
/// a phone pairs with never reaches the website. The same as `roomTag` in the relay.
pub fn room_tag(host_id: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(b"ghost plan v1 room ");
    hash.update(host_id.as_bytes());
    let mut tag = crate::crypto::encode(&hash.finalize());
    tag.truncate(22);
    tag
}

/// A paired browser or iPhone.
pub fn device_slot(id: &str) -> String {
    format!("d:{id}")
}

/// A bot link or an automation's address.
pub fn bot_slot(id: &str) -> String {
    format!("b:{id}")
}

/// A pairing link that has not been opened yet.
pub fn pairing_slot(id: &str) -> String {
    format!("p:{id}")
}

/// Everything of the open workspace a relay may serve: what is not on this list is not. None of
/// it counts. It is in the order in which a relay from before computers were counted kept as much
/// as the plan had room for: devices, the most recently seen first, then links and automations,
/// the most recently used first, then the pairing link that is open.
pub fn slots(registry: &mut Registry, now: i64) -> Vec<String> {
    let mut devices: Vec<(i64, String)> = registry
        .devices()
        .iter()
        .map(|device| (device.last_seen_at, device_slot(&device.id)))
        .collect();
    devices.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    let mut bots: Vec<(i64, String)> = registry
        .bots()
        .iter()
        .map(|bot| {
            (
                bot.last_used_at.unwrap_or(bot.created_at),
                bot_slot(&bot.id),
            )
        })
        .collect();
    bots.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    let mut slots: Vec<String> = devices
        .into_iter()
        .chain(bots)
        .map(|(_, slot)| slot)
        .collect();
    if let Some(pairing) = registry.pairing(now) {
        slots.push(pairing_slot(&pairing.id));
    }
    slots
}

/// The list as the relay takes it (`s`). `was` says a pairing link became a device, so the
/// socket the link was opened on stays. `free` names computers that were taken off the account
/// (their tags): their places are given back first.
pub fn slots_frame(slots: &[String], was: Option<(&str, &str)>, free: &[String]) -> String {
    let mut body = serde_json::json!({ "slots": slots });
    if let Some((old, new)) = was {
        body["was"] = serde_json::json!({ old: new });
    }
    if !free.is_empty() {
        body["free"] = serde_json::json!(free);
    }
    format!("s{body}")
}

/// Why this computer gives its place back.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Leave {
    /// Nobody is signed in here any more. The relay answers that it holds no entitlement.
    SignedOut,
    /// Remote access was turned off. The relay ends the socket; to phones and bots this computer
    /// is away.
    Off,
}

/// The place given back (`s`). Only for a relay that gives computers places
/// ([`State::places`]): an older one reads an empty list, and tells the phones they are over the
/// plan.
pub fn leave_frame(why: Leave) -> String {
    let why = match why {
        Leave::SignedOut => "signed_out",
        Leave::Off => "off",
    };
    format!("s{}", serde_json::json!({ "leave": why }))
}

/// Whether the relay said it counts computers (`f`). Anything it does not say, or says in a
/// way this build does not read, is no.
pub fn relay_counts(body: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(body).is_ok_and(|said| {
        said["plan"] == serde_json::json!(1) || said["plan"] == serde_json::json!(true)
    })
}

/// How this computer fared, as the relay answered it (`s`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Report {
    /// `free` or `plus`, as the entitlement said.
    pub plan: String,
    /// How many computers the account has room for at once.
    pub limit: u32,
    /// How many of them hold a place, this one with them when it does. None when the relay could
    /// not ask the account, and from a relay that counts something else.
    pub computers: Option<u32>,
    /// Whether this computer holds a place. None from a relay from before computers were counted,
    /// which serves what `over` leaves out.
    pub here: Option<bool>,
    /// What is on this computer that the relay does not serve: all of it while it has no place.
    pub over: HashSet<String>,
    /// The account's other computers that hold a place, by the names the website knows them by.
    pub others: Vec<String>,
}

impl Report {
    /// The account has no place for this computer, or could not be asked for one.
    pub fn refused(&self) -> bool {
        self.here == Some(false)
    }
}

/// Why the relay has no word on how this computer fares.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unheard {
    /// It holds no entitlement for this computer, so no place either.
    NoEntitlement,
    /// The entitlement it was just shown did not check out. What it held before still stands.
    NotTaken,
}

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    plan: String,
    #[serde(default)]
    limit: u32,
    #[serde(default)]
    computers: Option<u32>,
    #[serde(default)]
    here: Option<bool>,
    #[serde(default)]
    over: Vec<String>,
    #[serde(default)]
    others: Vec<serde_json::Value>,
}

/// What the relay answered: how this computer fared, or why it cannot say. `None` for an answer
/// this build cannot read, which changes nothing.
pub fn report(body: &str) -> Option<Result<Report, Unheard>> {
    let answer: Answer = serde_json::from_str(body).ok()?;
    if let Some(error) = answer.error {
        return Some(Err(match error.as_str() {
            "no_entitlement" => Unheard::NoEntitlement,
            _ => Unheard::NotTaken,
        }));
    }
    // Only the two plans there are: a word this build does not know is shown as no plan's name.
    let plan = match answer.plan.as_str() {
        "free" | "plus" => answer.plan,
        _ => String::new(),
    };
    Some(Ok(Report {
        plan,
        limit: answer.limit,
        computers: answer.computers,
        here: answer.here,
        over: answer.over.into_iter().take(256).collect(),
        others: answer
            .others
            .iter()
            .filter_map(|other| other["rid"].as_str())
            .filter(|rid| rid.len() == 22)
            .take(256)
            .map(str::to_owned)
            .collect(),
    }))
}

/// What the app holds and what the relay last said, for one installation.
#[derive(Debug, Default)]
pub(crate) struct State {
    /// The newest entitlement the app has for this computer; none while signed out.
    pub entitlement: Option<String>,
    /// The relay turned this computer away for want of an account (426).
    pub required: bool,
    /// The relay this computer is connected to counts computers. False while not connected.
    pub counted: bool,
    /// What the relay last said of this computer; none before it answered, and once it said it
    /// holds no entitlement.
    pub report: Option<Report>,
    /// Whether the relay this computer is connected to gives computers places; none before it
    /// answered. One from before counts what is on them, and knows of no place to give back.
    pub places: Option<bool>,
    /// Whether this computer holds a place, as far as this run of the app knows: a relay said so,
    /// or it was given back. It is kept while not connected, since a computer that is away keeps
    /// its place. None before a relay said either, and while one is being asked.
    pub held: Option<bool>,
    /// Computers taken off the account here, by their tags, that the relay has not heard of yet.
    pub free: Vec<String>,
}

impl State {
    /// What the relay answered.
    pub fn hears(&mut self, answer: Result<Report, Unheard>) {
        match &answer {
            Ok(report) => {
                self.places = Some(report.here.is_some());
                self.held = report.here.or(self.held);
            }
            Err(Unheard::NoEntitlement) => self.held = Some(false),
            Err(Unheard::NotTaken) => {}
        }
        self.report = answer.ok();
    }

    /// The list goes to the relay, which gives this computer a place for it or keeps the one it
    /// has. Until it answers, one that held none may.
    pub fn asks(&mut self) {
        self.held = self.held.filter(|held| *held);
    }

    /// Whether the relay said it has no place for this computer.
    pub fn refused(&self) -> bool {
        self.report.as_ref().is_some_and(Report::refused)
    }

    /// The socket ended: what its relay said held for it only.
    pub fn disconnected(&mut self) {
        self.counted = false;
        self.places = None;
        self.report = None;
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::expect_used)]

    use super::*;

    #[test]
    fn a_computer_is_named_as_the_relay_names_it() {
        // `roomTag("host-1")` in apps/relay/src/plan.ts: the first 22 characters of the
        // base64url SHA-256 of "ghost plan v1 room host-1".
        let mut hash = Sha256::new();
        hash.update(b"ghost plan v1 room host-1");
        let whole = crate::crypto::encode(&hash.finalize());
        assert_eq!(room_tag("host-1"), whole[..22]);
        assert_eq!(room_tag("host-1").len(), 22);
        assert_ne!(room_tag("host-1"), room_tag("host-2"));
    }

    #[test]
    fn the_list_is_spelled_as_the_relay_reads_it() {
        let slots = vec![device_slot("a1"), bot_slot("b2"), pairing_slot("p3")];
        assert_eq!(
            slots_frame(&slots, None, &[]),
            r#"s{"slots":["d:a1","b:b2","p:p3"]}"#
        );
        assert_eq!(
            slots_frame(&slots[..1], Some(("p:p3", "d:a1")), &[]),
            r#"s{"slots":["d:a1"],"was":{"p:p3":"d:a1"}}"#
        );
        assert_eq!(
            slots_frame(&slots[..1], None, &["aaaaaaaaaaaaaaaaaaaaaa".into()]),
            r#"s{"slots":["d:a1"],"free":["aaaaaaaaaaaaaaaaaaaaaa"]}"#
        );
        assert_eq!(leave_frame(Leave::SignedOut), r#"s{"leave":"signed_out"}"#);
        assert_eq!(leave_frame(Leave::Off), r#"s{"leave":"off"}"#);
    }

    #[test]
    fn only_a_relay_that_says_so_counts() {
        assert!(relay_counts(r#"{"plan":1}"#));
        assert!(relay_counts(r#"{"push":1,"plan":true}"#));
        for body in [
            "",
            "{}",
            r#"{"push":1}"#,
            r#"{"plan":0}"#,
            r#"{"plan":"1"}"#,
            "[1]",
        ] {
            assert!(!relay_counts(body), "{body}");
        }
    }

    #[test]
    fn an_answer_is_read_and_an_unknown_one_changes_nothing() {
        let read = |body: &str| report(body).and_then(Result::ok).expect("an answer");
        let refused = read(
            r#"{"plan":"free","exp":1,"limit":2,"here":false,"computers":2,"allowed":[],"over":["b:x","d:y"],"others":[{"rid":"aaaaaaaaaaaaaaaaaaaaaa","at":5},{"rid":"short"},7],"stale":false,"used":2}"#,
        );
        assert_eq!(refused.others, ["aaaaaaaaaaaaaaaaaaaaaa"]);
        assert_eq!((refused.plan.as_str(), refused.limit), ("free", 2));
        assert_eq!((refused.computers, refused.here), (Some(2), Some(false)));
        assert!(refused.refused());
        assert!(refused.over.contains("b:x") && refused.over.contains("d:y"));
        // A relay from before computers were counted says neither how many there are nor whether
        // this one has a place: nothing is made of that.
        let older = read(
            r#"{"plan":"free","exp":1,"limit":3,"used":4,"allowed":["d:a"],"over":["b:x"],"others":[],"stale":false}"#,
        );
        assert_eq!((older.computers, older.here), (None, None));
        assert!(!older.refused() && older.over.contains("b:x"));
        assert_eq!(
            report(r#"{"error":"no_entitlement"}"#),
            Some(Err(Unheard::NoEntitlement))
        );
        assert_eq!(
            report(r#"{"error":"entitlement"}"#),
            Some(Err(Unheard::NotTaken))
        );
        assert_eq!(report("not json"), None);
        // A plan this build has no name for is no name, never a guess.
        assert_eq!(
            read(r#"{"plan":"<b>gold</b>","limit":9,"over":[]}"#).plan,
            ""
        );
    }

    #[test]
    fn a_place_is_held_until_it_is_given_back_whatever_the_socket_does() {
        let mut state = State::default();
        let place = |here| Report {
            here: Some(here),
            ..Report::default()
        };
        assert_eq!((state.held, state.places), (None, None), "nobody said yet");
        state.hears(Ok(place(true)));
        assert_eq!((state.held, state.places), (Some(true), Some(true)));
        // Away, it keeps its place. The next relay has not said yet what it counts.
        state.disconnected();
        assert_eq!((state.held, state.places), (Some(true), None));
        assert!(state.report.is_none());
        // Asking again does not lose it, and neither does an entitlement that did not check out.
        state.asks();
        state.hears(Err(Unheard::NotTaken));
        assert_eq!(state.held, Some(true));
        state.hears(Err(Unheard::NoEntitlement));
        assert_eq!(state.held, Some(false));
        // It is asked for one again: only the answer says whether it was given.
        state.asks();
        assert_eq!(state.held, None);
        state.hears(Ok(place(false)));
        assert_eq!((state.held, state.places), (Some(false), Some(true)));
        assert!(state.refused());
        // An older relay speaks of no places at all.
        let mut older = State::default();
        older.hears(Ok(Report::default()));
        assert_eq!((older.held, older.places), (None, Some(false)));
        assert!(older.report.is_some() && !older.refused());
    }
}
