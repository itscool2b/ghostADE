//! What this window knows of each computer: its row, where its page is, and what that page last
//! said. No page, window, database or clock is touched here: each change answers what is to be done
//! ([`Effect`]), so every rule can be tried alone.

use std::collections::{HashMap, HashSet};

use ghost_core::session::SavedComputer;
use ghost_protocol::Millis;

use super::bridge::{Can, Host, Kind, Link, Said, Standing, Waiting, Why};

/// The pages kept open at once. A page costs memory, about as much as a browser's tab; beyond this
/// many the one looked at longest ago closes, and connects again when it is opened.
pub(super) const LIVE_LIMIT: usize = 4;
/// The most notices one message from a page can bring: a computer that comes back with thirty
/// waiting chats does not ring thirty times. The sidebar's number has them all.
const NOTICES_AT_ONCE: usize = 3;
/// How often a computer that stays connected is written down as seen.
const SEEN_EVERY: Millis = 60_000;

/// How another computer stands, as the window draws it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ComputerState {
    /// Its page is not open: it connects when it is opened.
    Asleep,
    /// Its page is loading.
    Opening,
    Connecting,
    Ready,
    /// It is off, asleep, or has Ghost closed.
    Away,
    /// It is not signed in to its Ghost account.
    SignedOut,
    /// Its plan has no room for this computer.
    Paused,
    /// It has another workspace open than the one this computer is paired with.
    Elsewhere,
    /// It does not know this computer any more.
    Removed,
    /// The page and the Ghost there do not match.
    Version,
    /// The page holds no pairing any more.
    Unpaired,
    /// Its page did not load.
    Unreached,
    /// Its page stopped working.
    Stopped,
    /// Its page is open and says nothing about itself: one from before it could.
    Quiet,
}

/// Where a computer's page is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Page {
    /// None.
    Asleep,
    /// Asked for, and nothing heard yet.
    Opening,
    /// Loaded. `speaks` once it has said hello.
    Open { speaks: bool },
    /// It did not load: no internet, or the website does not answer.
    Unreached,
    /// Its process ended.
    Stopped,
}

/// What is to be done about something that happened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Effect {
    /// What the window draws changed.
    Changed,
    /// The computer answers, under this name: it is written down.
    Seen { id: String, name: String },
    /// A chat there newly waits for the person.
    Notice {
        id: String,
        chat: String,
        name: String,
        text: String,
    },
    /// The page is there: it is told how this window looks.
    Look { id: String },
    /// The page is to show this chat.
    Show { id: String, chat: String },
    /// One of Ghost's own shortcuts was pressed in the page.
    Key { id: String, key: &'static str },
}

/// One computer.
#[derive(Debug)]
pub(super) struct Computer {
    pub saved: SavedComputer,
    pub page: Page,
    /// Which opening of its page is the present one. What an earlier one still says is not heard.
    pub opening: u64,
    pub can: Can,
    pub standing: Option<Standing>,
    /// It forgot the computer, and whether the computer was told.
    pub forgot: Option<bool>,
    /// When it was last looked at, as a count.
    used: u64,
    /// The chats that waited when the computer last said so: only another one is news. `None`
    /// until it has said so once, since what waited before Ghost started is no news either.
    known: Option<HashSet<String>>,
    /// Since when each chat of the last list waits. A connection that comes and goes ends no wait.
    since: HashMap<String, Millis>,
    /// The chat to show as soon as the page can be told.
    wanted: Option<String>,
    seen_written: Option<Millis>,
}

impl Computer {
    pub(super) fn new(saved: SavedComputer) -> Computer {
        Computer {
            saved,
            page: Page::Asleep,
            opening: 0,
            can: Can::default(),
            standing: None,
            forgot: None,
            used: 0,
            known: None,
            since: HashMap::new(),
            wanted: None,
            seen_written: None,
        }
    }

    /// Whether there is a page to look at.
    pub(super) fn is_open(&self) -> bool {
        matches!(self.page, Page::Open { .. })
    }

    pub(super) fn speaks(&self) -> bool {
        self.page == Page::Open { speaks: true }
    }

    fn link(&self) -> Option<Link> {
        self.standing.as_ref().map(|standing| standing.link)
    }

    pub(super) fn state(&self) -> ComputerState {
        match self.page {
            Page::Asleep => ComputerState::Asleep,
            Page::Opening => ComputerState::Opening,
            Page::Unreached => ComputerState::Unreached,
            Page::Stopped => ComputerState::Stopped,
            Page::Open { speaks: false } => ComputerState::Quiet,
            Page::Open { speaks: true } => match self.link() {
                None | Some(Link::Connecting) => ComputerState::Connecting,
                Some(Link::Empty) => ComputerState::Unpaired,
                Some(Link::Ready) => ComputerState::Ready,
                Some(Link::Away) => ComputerState::Away,
                Some(Link::SignedOut) => ComputerState::SignedOut,
                Some(Link::Paused) => ComputerState::Paused,
                Some(Link::Ended(Why::Elsewhere)) => ComputerState::Elsewhere,
                Some(Link::Ended(Why::Version)) => ComputerState::Version,
                Some(Link::Ended(_)) => ComputerState::Removed,
                Some(Link::Other) => ComputerState::Quiet,
            },
        }
    }

    /// The chats there that wait for the person: only a computer that answers can be answered.
    pub(super) fn waiting(&self) -> &[Waiting] {
        match (&self.standing, self.speaks()) {
            (Some(standing), true) if standing.link == Link::Ready => &standing.waiting,
            _ => &[],
        }
    }

    /// Since when a chat there waits, as far as this window saw: another time is another wait.
    pub(super) fn since(&self, chat: &str) -> Millis {
        self.since.get(chat).copied().unwrap_or_default()
    }

    pub(super) fn chat(&self) -> Option<&str> {
        self.standing.as_ref()?.chat.as_deref()
    }

    /// Its page is asked for again: nothing the last one said holds.
    fn begin(&mut self, opening: u64) {
        self.page = Page::Opening;
        self.opening = opening;
        self.can = Can::default();
        self.standing = None;
        self.forgot = None;
    }
}

/// A computer being added.
#[derive(Debug)]
pub(super) struct Adding {
    pub id: String,
    pub cancelled: bool,
}

/// Every computer of the open profile.
#[derive(Debug, Default)]
pub(super) struct Computers {
    pub rows: Vec<Computer>,
    pub adding: Option<Adding>,
    /// The new one while it is added: on the list only once it has answered.
    pub pending: Option<Computer>,
    pub dark: bool,
    /// The computer over the place of a chat.
    pub placed: Option<String>,
    openings: u64,
    uses: u64,
}

impl Computers {
    pub(super) fn find(&mut self, id: &str) -> Option<&mut Computer> {
        self.rows
            .iter_mut()
            .chain(self.pending.as_mut())
            .find(|computer| computer.saved.id == id)
    }

    pub(super) fn get(&self, id: &str) -> Option<&Computer> {
        self.rows
            .iter()
            .chain(self.pending.as_ref())
            .find(|computer| computer.saved.id == id)
    }

    /// Notes that a computer is looked at now.
    pub(super) fn used(&mut self, id: &str) {
        self.uses += 1;
        let now = self.uses;
        if let Some(computer) = self.find(id) {
            computer.used = now;
        }
    }

    /// A computer's page is asked for: answers which opening this is.
    pub(super) fn open(&mut self, id: &str) -> Option<u64> {
        self.openings += 1;
        let opening = self.openings;
        self.find(id)?.begin(opening);
        Some(opening)
    }

    /// The page to close before `id`'s opens, when [`LIVE_LIMIT`] others are open already: never
    /// the one looked at, and never the one being added.
    pub(super) fn closes_first(&self, id: &str) -> Option<String> {
        let open = |computer: &&Computer| {
            computer.saved.id != id && matches!(computer.page, Page::Opening | Page::Open { .. })
        };
        if self
            .rows
            .iter()
            .chain(self.pending.as_ref())
            .filter(open)
            .count()
            < LIVE_LIMIT
        {
            return None;
        }
        self.rows
            .iter()
            .filter(open)
            .filter(|computer| Some(&computer.saved.id) != self.placed.as_ref())
            .filter(|computer| {
                self.adding
                    .as_ref()
                    .is_none_or(|adding| adding.id != computer.saved.id)
            })
            .min_by_key(|computer| computer.used)
            .map(|computer| computer.saved.id.clone())
    }

    /// A computer's page is closed to make room: it connects again when it is opened.
    pub(super) fn sleep(&mut self, id: &str, now: Millis) -> Vec<Effect> {
        let Some(computer) = self.find(id) else {
            return Vec::new();
        };
        let mut effects = vec![Effect::Changed];
        effects.extend(computer.seen_until(now));
        computer.page = Page::Asleep;
        computer.standing = None;
        effects
    }

    /// The computers that answer now are written down as seen.
    pub(super) fn seen_now(&mut self, now: Millis) -> Vec<Effect> {
        self.rows
            .iter_mut()
            .filter_map(|computer| computer.seen_until(now))
            .collect()
    }

    /// The page at `opening` is where it was asked to be, or is not: `page` says which. Something
    /// an earlier opening reports is passed over.
    pub(super) fn landed(&mut self, id: &str, opening: u64, page: Page) -> Vec<Effect> {
        let Some(computer) = self.find(id).filter(|computer| computer.opening == opening) else {
            return Vec::new();
        };
        // A page that has spoken is known better than its loading says.
        if computer.page == page || (computer.speaks() && page == (Page::Open { speaks: false })) {
            return Vec::new();
        }
        computer.page = page;
        if !computer.is_open() {
            computer.standing = None;
        }
        vec![Effect::Changed]
    }

    /// The chat a page is to show, now or once it can be told.
    pub(super) fn show(&mut self, id: &str, chat: &str) -> Vec<Effect> {
        let Some(computer) = self.find(id) else {
            return Vec::new();
        };
        if computer.speaks() && computer.can.show {
            return vec![Effect::Show {
                id: id.to_owned(),
                chat: chat.to_owned(),
            }];
        }
        computer.wanted = Some(chat.to_owned());
        Vec::new()
    }

    /// What the page at `opening` said, already read (`bridge::read`).
    pub(super) fn said(&mut self, id: &str, opening: u64, said: Said, now: Millis) -> Vec<Effect> {
        let Some(computer) = self.find(id).filter(|computer| computer.opening == opening) else {
            return Vec::new();
        };
        match said {
            Said::Hello(can) => {
                computer.page = Page::Open { speaks: true };
                computer.can = can;
                computer.standing = None;
                let mut effects = vec![Effect::Changed];
                if can.look {
                    effects.push(Effect::Look { id: id.to_owned() });
                }
                if can.show
                    && let Some(chat) = computer.wanted.take()
                {
                    effects.push(Effect::Show {
                        id: id.to_owned(),
                        chat,
                    });
                }
                effects
            }
            // Before its hello a page is not known to be one that speaks this way.
            _ if !computer.speaks() => Vec::new(),
            Said::State(standing) => computer.stands(standing, now),
            Said::Forgotten { told } => {
                computer.forgot = Some(told);
                vec![Effect::Changed]
            }
            // Whether the page has the keyboard is asked where the pages are.
            Said::Key(key) => vec![Effect::Key {
                id: id.to_owned(),
                key,
            }],
        }
    }
}

impl Computer {
    /// A computer that answered until now is written down as seen now.
    fn seen_until(&mut self, now: Millis) -> Option<Effect> {
        if !self.speaks() || self.link() != Some(Link::Ready) {
            return None;
        }
        self.saved.seen_at = Some(now);
        self.seen_written = Some(now);
        Some(Effect::Seen {
            id: self.saved.id.clone(),
            name: self.saved.name.clone(),
        })
    }

    fn stands(&mut self, standing: Standing, now: Millis) -> Vec<Effect> {
        // A page speaks of its own computer and of no other.
        if let Some(Host { tag, .. }) = &standing.host
            && *tag != self.saved.tag
        {
            return Vec::new();
        }
        let before = self.link();
        let mut effects = Vec::new();
        if self.standing.as_ref() != Some(&standing) {
            effects.push(Effect::Changed);
        }
        let ready = standing.link == Link::Ready;
        if !ready {
            effects.extend(self.seen_until(now));
        }
        if let Some(host) = &standing.host
            && ready
        {
            let renamed = self.saved.name != host.name;
            let due = self
                .seen_written
                .is_none_or(|written| now.saturating_sub(written) >= SEEN_EVERY);
            self.saved.name.clone_from(&host.name);
            self.saved.seen_at = Some(now);
            if renamed || due || before != Some(Link::Ready) {
                self.seen_written = Some(now);
                effects.push(Effect::Seen {
                    id: self.saved.id.clone(),
                    name: host.name.clone(),
                });
            }
        }
        if ready {
            let is_known = |waiting: &&Waiting| match &self.known {
                Some(known) => known.contains(&waiting.chat),
                // The first list a computer says: all of it waited before.
                None => true,
            };
            // What a chat waits for is read a moment after it does: it rings with the words.
            let news = standing
                .waiting
                .iter()
                .filter(|waiting| waiting.kind != Kind::Reading && !is_known(waiting))
                .take(NOTICES_AT_ONCE);
            effects.extend(news.map(|waiting| Effect::Notice {
                id: self.saved.id.clone(),
                chat: waiting.chat.clone(),
                name: self.saved.name.clone(),
                text: waiting.sentence(),
            }));
            let known = standing
                .waiting
                .iter()
                .filter(|waiting| waiting.kind != Kind::Reading || is_known(waiting))
                .map(|waiting| waiting.chat.clone())
                .collect();
            self.known = Some(known);
            self.since = standing
                .waiting
                .iter()
                .map(|waiting| {
                    let since = self.since.get(&waiting.chat).copied().unwrap_or(now);
                    (waiting.chat.clone(), since)
                })
                .collect();
        }
        self.standing = Some(standing);
        effects
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CAN: Can = Can {
        look: true,
        show: true,
        pair: true,
        forget: true,
    };

    fn saved(id: &str) -> SavedComputer {
        SavedComputer {
            id: id.into(),
            tag: format!("tag of {id}"),
            name: "studio".into(),
            added_at: 1,
            seen_at: None,
        }
    }

    fn with(ids: &[&str]) -> Computers {
        Computers {
            rows: ids.iter().map(|id| Computer::new(saved(id))).collect(),
            ..Computers::default()
        }
    }

    /// A computer whose page has said hello.
    fn speaking(id: &str) -> (Computers, u64) {
        let mut computers = with(&[id]);
        let opening = computers.open(id).expect("a row");
        computers.said(id, opening, Said::Hello(CAN), 0);
        (computers, opening)
    }

    fn stands(link: Link, id: &str, chats: &[&str]) -> Said {
        Said::State(Standing {
            link,
            host: Some(Host {
                tag: format!("tag of {id}"),
                name: "studio".into(),
            }),
            chat: None,
            waiting: chats
                .iter()
                .map(|chat| Waiting {
                    chat: (*chat).into(),
                    agent: Some("Codex".into()),
                    kind: Kind::Command,
                })
                .collect(),
        })
    }

    fn notices(effects: &[Effect]) -> Vec<&str> {
        effects
            .iter()
            .filter_map(|effect| match effect {
                Effect::Notice { chat, .. } => Some(chat.as_str()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_page_that_was_replaced_is_not_heard() {
        let (mut computers, first) = speaking("a");
        let second = computers.open("a").expect("a row");
        assert_eq!(
            computers.get("a").expect("a").state(),
            ComputerState::Opening
        );
        assert!(
            computers
                .said("a", first, stands(Link::Ready, "a", &["x"]), 1)
                .is_empty()
        );
        assert!(computers.said("a", first, Said::Hello(CAN), 1).is_empty());
        assert!(computers.landed("a", first, Page::Stopped).is_empty());
        assert_eq!(
            computers.get("a").expect("a").state(),
            ComputerState::Opening
        );
        assert!(!computers.said("a", second, Said::Hello(CAN), 1).is_empty());
        assert!(
            computers
                .said("gone", second, Said::Hello(CAN), 1)
                .is_empty()
        );
    }

    #[test]
    fn a_page_says_nothing_before_its_hello() {
        let mut computers = with(&["a"]);
        let opening = computers.open("a").expect("a row");
        for said in [
            stands(Link::Ready, "a", &["x"]),
            Said::Forgotten { told: true },
            Said::Key("k"),
        ] {
            assert!(computers.said("a", opening, said, 1).is_empty());
        }
        let computer = computers.get("a").expect("a");
        assert_eq!(computer.state(), ComputerState::Opening);
        assert_eq!(computer.forgot, None);
    }

    #[test]
    fn a_page_speaks_of_its_own_computer_only() {
        let (mut computers, opening) = speaking("a");
        assert!(
            computers
                .said("a", opening, stands(Link::Ready, "b", &["x"]), 1)
                .is_empty()
        );
        let computer = computers.get("a").expect("a");
        assert_eq!(computer.state(), ComputerState::Connecting);
        assert_eq!(computer.saved.seen_at, None);
        assert!(computer.waiting().is_empty());
    }

    #[test]
    fn what_newly_waits_rings_once_and_what_waited_before_does_not() {
        let (mut computers, opening) = speaking("a");
        let mut tell = |link, chats: &[&str]| {
            let effects = computers.said("a", opening, stands(link, "a", chats), 1);
            notices(&effects)
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        // Waiting since before this window was open: the sidebar shows it, nothing rings.
        assert!(tell(Link::Ready, &["x"]).is_empty());
        assert_eq!(tell(Link::Ready, &["x", "y"]), ["y"]);
        assert!(tell(Link::Ready, &["y"]).is_empty());
        // A connection that comes and goes is no news; what waits only since then is.
        assert!(tell(Link::Away, &[]).is_empty());
        assert!(tell(Link::Ready, &["y"]).is_empty());
        assert!(tell(Link::Connecting, &[]).is_empty());
        assert_eq!(tell(Link::Ready, &["y", "x"]), ["x"]);
        // Many at once ring a few times.
        assert_eq!(
            tell(Link::Ready, &["1", "2", "3", "4", "5"]).len(),
            NOTICES_AT_ONCE
        );
        assert!(tell(Link::Ready, &["1", "2", "3", "4", "5"]).is_empty());
    }

    #[test]
    fn a_wait_lasts_through_a_lost_connection_and_ends_with_its_answer() {
        let (mut computers, opening) = speaking("a");
        let mut since = |link, chats: &[&str], now| {
            computers.said("a", opening, stands(link, "a", chats), now);
            computers.get("a").expect("a").since("x")
        };
        assert_eq!(since(Link::Ready, &["x"], 10), 10);
        assert_eq!(since(Link::Ready, &["x", "y"], 20), 10);
        assert_eq!(since(Link::Away, &[], 30), 10);
        assert_eq!(since(Link::Ready, &["x"], 40), 10);
        // Answered, and asking again: that is another one.
        since(Link::Ready, &[], 50);
        assert_eq!(since(Link::Ready, &["x"], 60), 60);
    }

    #[test]
    fn a_chat_rings_once_it_is_known_what_it_waits_for() {
        let (mut computers, opening) = speaking("a");
        let mut tell = |waiting: &[(&str, Kind)]| {
            let Said::State(mut standing) = stands(Link::Ready, "a", &[]) else {
                unreachable!()
            };
            standing.waiting = waiting
                .iter()
                .map(|(chat, kind)| Waiting {
                    chat: (*chat).into(),
                    agent: None,
                    kind: *kind,
                })
                .collect();
            let effects = computers.said("a", opening, Said::State(standing), 1);
            let rings = notices(&effects).into_iter().map(str::to_owned).collect();
            let shown = computers.get("a").expect("a").waiting().len();
            (rings, shown)
        };
        let quiet = |shown: usize| (Vec::<String>::new(), shown);
        // It waited before: neither its place on the first list nor its words ring.
        assert_eq!(tell(&[("x", Kind::Reading)]), quiet(1));
        assert_eq!(tell(&[("x", Kind::Command)]), quiet(1));
        // This one is news. It is counted at once and rings with its words, once.
        assert_eq!(
            tell(&[("x", Kind::Command), ("y", Kind::Reading)]),
            quiet(2)
        );
        assert_eq!(
            tell(&[("x", Kind::Command), ("y", Kind::Reading)]),
            quiet(2)
        );
        assert_eq!(
            tell(&[("x", Kind::Command), ("y", Kind::Edit)]),
            (vec!["y".to_owned()], 2)
        );
        assert_eq!(tell(&[("x", Kind::Command), ("y", Kind::Plan)]), quiet(2));
    }

    #[test]
    fn only_a_computer_that_answers_has_something_waiting() {
        let (mut computers, opening) = speaking("a");
        computers.said("a", opening, stands(Link::Ready, "a", &["x"]), 1);
        assert_eq!(computers.get("a").expect("a").waiting().len(), 1);
        computers.said("a", opening, stands(Link::Away, "a", &["x"]), 2);
        assert!(computers.get("a").expect("a").waiting().is_empty());
        computers.said("a", opening, stands(Link::Ready, "a", &["x"]), 3);
        computers.landed("a", opening, Page::Stopped);
        assert!(computers.get("a").expect("a").waiting().is_empty());
    }

    #[test]
    fn a_computer_is_written_down_as_seen_when_it_answers_and_then_once_a_minute() {
        let (mut computers, opening) = speaking("a");
        let mut seen = |link, now| {
            computers
                .said("a", opening, stands(link, "a", &[]), now)
                .iter()
                .any(|effect| matches!(effect, Effect::Seen { .. }))
        };
        assert!(seen(Link::Ready, 1_000));
        assert!(!seen(Link::Ready, 2_000));
        // It went this moment: until now it was there.
        assert!(seen(Link::Away, 3_000));
        assert!(!seen(Link::Away, 3_500));
        assert!(seen(Link::Ready, 4_000));
        assert!(!seen(Link::Ready, 5_000));
        assert!(seen(Link::Ready, 4_000 + SEEN_EVERY));
        let at = |computers: &Computers| computers.get("a").expect("a").saved.seen_at;
        assert_eq!(at(&computers), Some(4_000 + SEEN_EVERY));
        // One that says nothing new is there all the same.
        assert_eq!(computers.seen_now(200_000).len(), 1);
        assert_eq!(at(&computers), Some(200_000));
        assert_eq!(computers.sleep("a", 300_000).len(), 2);
        assert_eq!(at(&computers), Some(300_000));
        // One that is not connected is not.
        assert!(computers.seen_now(400_000).is_empty());
        assert_eq!(computers.sleep("a", 400_000), [Effect::Changed]);
        assert_eq!(at(&computers), Some(300_000));
        assert!(computers.sleep("gone", 1).is_empty());
    }

    #[test]
    fn a_new_name_is_taken_at_once() {
        let (mut computers, opening) = speaking("a");
        computers.said("a", opening, stands(Link::Ready, "a", &[]), 1);
        let Said::State(mut standing) = stands(Link::Ready, "a", &[]) else {
            unreachable!()
        };
        if let Some(host) = &mut standing.host {
            host.name = "attic".into();
        }
        let effects = computers.said("a", opening, Said::State(standing), 2);
        let written = Effect::Seen {
            id: "a".into(),
            name: "attic".into(),
        };
        assert!(effects.contains(&written));
        assert_eq!(computers.get("a").expect("a").saved.name, "attic");
    }

    #[test]
    fn a_chat_asked_for_early_is_shown_once_the_page_can_be_told() {
        let mut computers = with(&["a"]);
        assert!(computers.show("a", "x").is_empty());
        let opening = computers.open("a").expect("a row");
        let effects = computers.said("a", opening, Said::Hello(CAN), 1);
        let show = |chat: &str| Effect::Show {
            id: "a".into(),
            chat: chat.into(),
        };
        assert!(effects.contains(&show("x")));
        assert!(
            !computers
                .said("a", opening, Said::Hello(CAN), 1)
                .contains(&show("x"))
        );
        assert_eq!(computers.show("a", "y"), [show("y")]);
        assert!(computers.show("gone", "y").is_empty());
    }

    #[test]
    fn the_page_not_looked_at_longest_closes_for_the_next() {
        let ids = ["a", "b", "c", "d", "e"];
        let mut computers = with(&ids);
        for id in &ids[..LIVE_LIMIT] {
            assert_eq!(computers.closes_first("e"), None);
            computers.open(id);
            computers.used(id);
        }
        assert_eq!(computers.closes_first("e").as_deref(), Some("a"));
        // One that opens again takes its own place, and no other's.
        assert_eq!(computers.closes_first("d"), None);
        // Never the one on screen, nor one that is being paired again.
        computers.placed = Some("a".into());
        assert_eq!(computers.closes_first("e").as_deref(), Some("b"));
        computers.used("b");
        assert_eq!(computers.closes_first("e").as_deref(), Some("c"));
        computers.adding = Some(Adding {
            id: "c".into(),
            cancelled: false,
        });
        assert_eq!(computers.closes_first("e").as_deref(), Some("d"));
        // One that did not load is no page.
        let opening = computers.get("d").expect("d").opening;
        computers.landed("d", opening, Page::Unreached);
        assert_eq!(computers.closes_first("e"), None);
    }

    #[test]
    fn every_word_of_a_page_has_a_state() {
        let (mut computers, opening) = speaking("a");
        for (link, state) in [
            (Link::Empty, ComputerState::Unpaired),
            (Link::Connecting, ComputerState::Connecting),
            (Link::Ready, ComputerState::Ready),
            (Link::Away, ComputerState::Away),
            (Link::SignedOut, ComputerState::SignedOut),
            (Link::Paused, ComputerState::Paused),
            (Link::Ended(Why::Elsewhere), ComputerState::Elsewhere),
            (Link::Ended(Why::Version), ComputerState::Version),
            (Link::Ended(Why::Removed), ComputerState::Removed),
            (Link::Ended(Why::Spent), ComputerState::Removed),
            (Link::Other, ComputerState::Quiet),
        ] {
            computers.said("a", opening, stands(link, "a", &[]), 1);
            assert_eq!(computers.get("a").expect("a").state(), state, "{link:?}");
        }
        for (page, state) in [
            (Page::Unreached, ComputerState::Unreached),
            (Page::Stopped, ComputerState::Stopped),
            (Page::Open { speaks: false }, ComputerState::Quiet),
        ] {
            computers.landed("a", opening, page);
            assert_eq!(computers.get("a").expect("a").state(), state, "{page:?}");
        }
    }
}
