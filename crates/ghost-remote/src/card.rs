//! The card that links a bot, and the program that asks on it (`docs/remote-sessions.md`, "Signing
//! a bot in").
//!
//! A card shows an address that names this computer for ten minutes and opens nothing. A program that
//! was given it signs in there, the relay hands its question on, and a link exists only once the
//! person said yes to that very question.
//!
//! This is what one run of Ghost knows of it, without a clock, a socket or a file of its own: the
//! time is handed in, and what is to be said to the relay is handed out. What became of a question
//! outlives the run and is the registry's (`registry/questions.rs`). [`Desk`] holds the two
//! together, and `host/card.rs` gives it the relay, the window and the paired devices.
//!
//! The relay is believed in nothing that would let somebody in. What it says can put a question on
//! the card or take one off, sign a bot out, or say that a bot came. A link comes from the person's
//! answer alone.

use std::collections::HashMap;

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use serde::Serialize;
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::{
    command,
    crypto::{self, CryptoError, KEY_BYTES},
    registry::{BotClient, MAX_NAME, Registry, Signout, one_line},
};

mod desk;
pub use desk::{Desk, No, Up};

/// How long a card's address names this computer. The relay counts for itself and gives no more.
pub const CARD_MS: i64 = 10 * 60_000;
/// The longest a question waits for its answer.
pub const ASK_MS: i64 = 2 * 60_000;
/// How long the relay may take to say that an address is this computer's.
const OPENING_MS: i64 = 20_000;
/// How long a card that is over stays to be read.
const SETTLED_MS: i64 = 10 * 60_000;
/// An answer the relay did not confirm is said again this often.
const AGAIN_MS: i64 = 10_000;
/// How long after a question's own time a yes to it may still go out. The relay takes none by then,
/// so nothing comes of it.
const LATE_MS: i64 = 30_000;
/// How long the relay is asked whether it took an answer that went out. It knows for as long.
const TAKEN_MS: i64 = 10 * 60_000;
/// How long a no is tried. Nothing depends on it here: it tells the page of the sign-in.
const NO_MS: i64 = 10 * 60_000;
/// Addresses drawn for one card. The first is taken by another computer once in 850 billion times.
const DRAWS: u32 = 5;
const MAX_REPLIES: usize = 32;

// ------------------------------------------------------------------------------------- its address

/// The characters of a card's code: without 0, 1, i, l and o, which look like others.
const LETTERS: &[u8; 31] = b"23456789abcdefghjkmnpqrstuvwxyz";
const CODE_LENGTH: usize = 8;

/// A new code: 8 characters of 31, each as likely as another.
pub fn draw_code() -> Result<String, CryptoError> {
    let mut code = String::with_capacity(CODE_LENGTH);
    while code.len() < CODE_LENGTH {
        for byte in crypto::random::<16>()? {
            // 248 is the last whole multiple of 31 a byte holds: above it some would come more often.
            if byte < 248 && code.len() < CODE_LENGTH {
                code.push(char::from(LETTERS[usize::from(byte) % LETTERS.len()]));
            }
        }
    }
    Ok(code)
}

/// Whether `text` is a code as it is kept: without its dash, in lower case.
pub fn code_ok(text: &str) -> bool {
    text.len() == CODE_LENGTH && text.bytes().all(|byte| LETTERS.contains(&byte))
}

/// A code as it is written: `k7m2-9qd4`.
pub fn written(code: &str) -> String {
    match code.split_at_checked(CODE_LENGTH / 2) {
        Some((start, end)) => format!("{start}-{end}"),
        None => code.to_owned(),
    }
}

/// Whether `kind` is a word the window may open a card with: one of [`KNOWN`], one from a newer
/// window, or nothing for any other bot.
pub fn kind_ok(kind: &str) -> bool {
    kind.len() <= 32
        && kind.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_')
        })
}

// -------------------------------------------------------------------------------------- its bots

/// A bot of Ghost's list, and the sites its own service answers at. Hermes and OpenClaw run on a
/// computer of their person's and have none.
pub struct Known {
    pub kind: &'static str,
    pub name: &'static str,
    sites: &'static [&'static str],
}

/// The bots of Ghost's list (`packages/ui/src/graphite/bots.ts`).
pub const KNOWN: &[Known] = &[
    Known {
        kind: "grok",
        name: "Grok Bot",
        sites: &["grok.com", "x.ai"],
    },
    Known {
        kind: "muse",
        name: "Muse",
        sites: &["muse.ai", "meta.ai", "meta.com", "facebook.com"],
    },
    Known {
        kind: "instinct",
        name: "Instinct",
        sites: &["instinct.com"],
    },
    Known {
        kind: "hermes",
        name: "Hermes",
        sites: &[],
    },
    Known {
        kind: "openclaw",
        name: "OpenClaw",
        sites: &[],
    },
    Known {
        kind: "poke",
        name: "Poke",
        sites: &["poke.com", "interaction.co"],
    },
    Known {
        kind: "dots",
        name: "Dots",
        sites: &["chatgpt.com", "openai.com"],
    },
    Known {
        kind: "claude",
        name: "Claude",
        sites: &["claude.ai", "claude.com", "anthropic.com"],
    },
];

pub fn known(kind: &str) -> Option<&'static Known> {
    KNOWN.iter().find(|bot| bot.kind == kind)
}

/// The bot whose own service answers at `site`. Whoever has a name has every name below it and
/// every port of it.
fn at(site: &str) -> Option<&'static Known> {
    let name = site.split(':').next().unwrap_or_default();
    KNOWN.iter().find(|bot| {
        bot.sites.iter().any(|home| {
            name.strip_suffix(home)
                .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
        })
    })
}

/// The bot of the list `name` claims to be, whatever stands beside it.
fn claims(name: &str) -> Option<&'static Known> {
    let plain = |text: &str| -> String {
        text.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    };
    let name = plain(name);
    KNOWN.iter().find(|bot| name.contains(&plain(bot.name)))
}

/// Whether `name` may stand for what answers at `home`: it claims no bot of the list, or that one.
fn fits(name: &str, home: Option<&Known>) -> bool {
    claims(name).is_none_or(|claimed| home.is_some_and(|home| home.kind == claimed.kind))
}

/// Which bot of the list a link counts as, and what it is called, by who signed in on a card opened
/// for `card`. Where its answers go decides, and never the name it gives itself: one that calls
/// itself Grok Bot from somewhere else is called by that address.
pub fn called(card: &str, client: &BotClient) -> (String, String) {
    let home = at(&client.site);
    let kind = match (home, known(card)) {
        (Some(bot), _) => bot.kind,
        (None, Some(bot)) if client.site.is_empty() || bot.sites.is_empty() => bot.kind,
        // A word this build does not know, from a newer window.
        (None, None) if client.site.is_empty() => card,
        _ => "",
    };
    let name = match home {
        Some(bot) if client.proven => bot.name.to_owned(),
        _ if client.site.is_empty() => {
            if client.name.is_empty() {
                known(kind).map_or("Bot", |bot| bot.name).to_owned()
            } else {
                client.name.clone()
            }
        }
        _ if client.name.is_empty() || !fits(&client.name, home) => end_of(&client.site, MAX_NAME),
        _ => client.name.clone(),
    };
    (kind.to_owned(), name)
}

/// The last `max` characters of an address: the end says whose it is.
fn end_of(site: &str, max: usize) -> String {
    let skip = site.chars().count().saturating_sub(max);
    site.chars().skip(skip).collect()
}

// ------------------------------------------------------------------------------- the relay's words

/// Whether the relay said that it signs bots in (`f`). Anything it does not say, or says in a way
/// this build does not read, is no: a relay from before this ends the socket on a frame it does not
/// know.
pub fn relay_signs(body: &str) -> bool {
    serde_json::from_str::<Value>(body)
        .is_ok_and(|said| said["card"] == json!(1) || said["card"] == json!(true))
}

/// A program that asks to be linked, as the relay handed it on.
#[derive(Clone)]
pub struct Ask {
    pub id: String,
    /// What waits for the answer at the relay, said back with it.
    pub at: String,
    /// The code of the address it came in at. None: its person signed in with their account.
    pub code: Option<String>,
    /// The two digits its page shows.
    pub number: String,
    pub client: BotClient,
    pub by_code: bool,
    pub asked_at: i64,
    pub until: i64,
    /// What the link's token is sealed under: the relay hands it out and does not keep it.
    key: Zeroizing<[u8; KEY_BYTES]>,
}

impl std::fmt::Debug for Ask {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Ask")
            .field("id", &self.id)
            .field("code", &self.code)
            .field("client", &self.client)
            .finish_non_exhaustive()
    }
}

/// What the relay says about signing bots in (`q`).
#[derive(Debug)]
pub enum Word {
    /// Whether an address is this computer's now.
    Card {
        code: String,
        ok: bool,
    },
    Ask(Box<Ask>),
    /// Nobody waits for the answer to this question any more.
    Gone {
        ask: String,
    },
    /// Whether an answer, a yes or a no, was still waited for.
    Taken {
        ask: String,
        yes: bool,
        ok: bool,
    },
    /// A bot came with its keys for the first time.
    Used {
        bot: String,
    },
    /// A bot was signed out.
    Ended {
        bot: String,
        why: Signout,
    },
    /// A yes was taken, and its bot never came for its keys.
    Unused {
        ask: String,
    },
    /// Every state up to this one was worked through.
    Heard(u64),
}

fn letters(text: &str) -> bool {
    text.bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// A question's id: 12 random bytes.
pub fn ask_ok(text: &str) -> bool {
    text.len() == 16 && letters(text)
}

/// The name of an object of the relay: what kind it is, and whose.
fn at_ok(text: &str) -> bool {
    text.split_once(':').is_some_and(|(kind, name)| {
        matches!(kind, "c" | "g" | "u") && (8..=22).contains(&name.len()) && letters(name)
    })
}

fn bot_ok(text: &str) -> bool {
    text.len() == 11 && letters(text)
}

/// A host, with its port where it names one, as a sign-in's answer goes to it.
fn site_ok(text: &str) -> bool {
    text.len() <= 260
        && text.bytes().all(|byte| {
            byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || matches!(byte, b'.' | b'-' | b':' | b'[' | b']')
        })
}

/// What a program calls itself, as it may stand among other words: one line, nothing in it that
/// hides, turns or breaks text, at most 48 characters. The relay made it so already; this computer
/// does not count on it.
fn plain_name(name: &str) -> String {
    let kept: String = name
        .chars()
        .take(MAX_NAME * 8)
        .filter_map(|c| {
            if c.is_whitespace() || c.is_control() {
                return Some(' ');
            }
            let mut bytes = [0; 4];
            let alone: &str = c.encode_utf8(&mut bytes);
            (command::seen(alone) == alone).then_some(c)
        })
        .collect();
    one_line(&kept, MAX_NAME)
}

/// Reads a `q` frame's body. None for what this build does not know, and for what is not well
/// formed: nothing is made of it.
pub fn read(body: &str, now: i64) -> Option<Word> {
    let said: Value = serde_json::from_str(body).ok()?;
    let text = |part: &Value, name: &str| part[name].as_str().map(str::to_owned);
    let ask = |part: &Value| text(part, "ask").filter(|ask| ask_ok(ask));
    let bot = |part: &Value| text(part, "bot").filter(|bot| bot_ok(bot));
    if let Some(card) = said.get("card") {
        return Some(Word::Card {
            code: text(card, "code").filter(|code| code_ok(code))?,
            ok: card["ok"].as_bool()?,
        });
    }
    if let Some(asked) = said.get("ask") {
        return read_ask(asked, now).map(|ask| Word::Ask(Box::new(ask)));
    }
    if let Some(gone) = said.get("gone") {
        return Some(Word::Gone { ask: ask(gone)? });
    }
    if let Some(taken) = said.get("taken") {
        return Some(Word::Taken {
            ask: ask(taken)?,
            yes: taken["yes"].as_bool()?,
            ok: taken["ok"].as_bool()?,
        });
    }
    if let Some(used) = said.get("used") {
        return Some(Word::Used { bot: bot(used)? });
    }
    if let Some(ended) = said.get("ended") {
        return Some(Word::Ended {
            bot: bot(ended)?,
            why: match ended["why"].as_str()? {
                "copied" => Signout::Copied,
                "twice" => Signout::Twice,
                _ => Signout::Forgotten,
            },
        });
    }
    if let Some(unused) = said.get("unused") {
        return Some(Word::Unused { ask: ask(unused)? });
    }
    said.get("heard").and_then(Value::as_u64).map(Word::Heard)
}

fn read_ask(asked: &Value, now: i64) -> Option<Ask> {
    let text = |name: &str| asked[name].as_str();
    let by_code = asked["by_code"].as_bool().unwrap_or(false);
    let site = text("site").filter(|site| site_ok(site))?.to_owned();
    Some(Ask {
        id: text("id").filter(|id| ask_ok(id))?.to_owned(),
        at: text("at").filter(|at| at_ok(at))?.to_owned(),
        code: match asked.get("code") {
            None | Some(Value::Null) => None,
            Some(code) => Some(code.as_str().filter(|code| code_ok(code))?.to_owned()),
        },
        number: text("number")
            .filter(|number| matches!(number.as_bytes(), [b'1'..=b'9', b'0'..=b'9']))?
            .to_owned(),
        client: BotClient {
            name: plain_name(text("name").unwrap_or_default()),
            // Whoever asked for a code gets its answer: a code proves nobody.
            proven: asked["proven"].as_bool().unwrap_or(false) && !site.is_empty() && !by_code,
            site,
        },
        by_code,
        asked_at: now,
        until: now + asked["ms"].as_i64()?.clamp(0, ASK_MS),
        key: Zeroizing::new(crypto::decode::<KEY_BYTES>(text("key")?)?),
    })
}

// ------------------------------------------------------------------------------------ sealing a yes

/// What a yes is sealed with, before what it is about: the same words in `apps/relay/src/sealing.ts`.
const SEAL_LABEL: &str = "ghost sign-in v1 ";
const NONCE_BYTES: usize = 12;

/// Seals a link's token for the program that asked, under the key its question came with, bound to
/// this computer and the link. The relay keeps it so and cannot open it: the key is made from a
/// secret only the sign-in's page, and then the program, holds.
pub fn seal_token(
    key: &[u8; KEY_BYTES],
    token: &str,
    host: &str,
    bot: &str,
) -> Result<String, CryptoError> {
    seal_with(key, &crypto::random::<NONCE_BYTES>()?, token, host, bot)
}

/// [`seal_token`] under a given nonce: for the shared vector only. A nonce is never used twice.
fn seal_with(
    key: &[u8; KEY_BYTES],
    nonce: &[u8; NONCE_BYTES],
    token: &str,
    host: &str,
    bot: &str,
) -> Result<String, CryptoError> {
    let sealed = Aes256Gcm::new_from_slice(key)
        .map_err(|_| CryptoError::Seal)?
        .encrypt(
            &Nonce::<aes_gcm::aes::cipher::typenum::U12>::from(*nonce),
            Payload {
                msg: token.as_bytes(),
                aad: format!("{SEAL_LABEL}link {host} {bot}").as_bytes(),
            },
        )
        .map_err(|_| CryptoError::Seal)?;
    let mut whole = Vec::with_capacity(NONCE_BYTES + sealed.len());
    whole.extend_from_slice(nonce);
    whole.extend_from_slice(&sealed);
    Ok(crypto::encode(&whole))
}

// ----------------------------------------------------------------------------------------- the card

/// Where the bot of a card comes in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Door {
    /// At an address of its own, by its code.
    Code(String),
    /// At the address everybody has: its person signed in with their account.
    Everybody,
    /// Nowhere: the link was made here, for a bot on this computer or one that takes a key.
    Here,
}

#[derive(Debug, Clone)]
pub enum Stands {
    /// The relay has not said yet that the address is this computer's.
    Opening,
    Waiting,
    Asked(Box<Ask>),
    Approved(String),
    Linked(String),
    Refused,
    Expired,
    Failed(String),
}

impl Stands {
    /// Whether its address may still bring a question, or has.
    fn open(&self) -> bool {
        matches!(self, Self::Opening | Self::Waiting | Self::Asked(_))
    }
}

/// The card on the screen. There is one at a time.
#[derive(Debug, Clone)]
pub struct Card {
    /// The bot of the list it is for; empty for any other.
    pub kind: String,
    pub door: Door,
    pub until: i64,
    pub stands: Stands,
    /// The question it has, or had last.
    pub question: Option<String>,
    /// The link its answer renews.
    pub renews: Option<String>,
    /// The person opened it, so its address is its own. Otherwise a question brought it up.
    opened: bool,
    /// The relay said that its address is this computer's.
    held: bool,
    /// They said no to its question.
    refused: bool,
    /// Since when it stands so.
    since: i64,
    /// How many addresses were drawn for it.
    draws: u32,
}

impl Card {
    fn new(kind: &str, door: Door, until: i64, stands: Stands, now: i64) -> Self {
        Self {
            kind: kind.to_owned(),
            door,
            until,
            stands,
            question: None,
            renews: None,
            opened: false,
            held: false,
            refused: false,
            since: now,
            draws: 1,
        }
    }

    fn stand(&mut self, stands: Stands, now: i64) {
        self.stands = stands;
        self.since = now;
    }

    pub fn code(&self) -> Option<&str> {
        match &self.door {
            Door::Code(code) => Some(code),
            _ => None,
        }
    }

    /// The question that waits for its answer.
    pub fn asked(&self) -> Option<&Ask> {
        match &self.stands {
            Stands::Asked(ask) => Some(ask),
            _ => None,
        }
    }
}

// --------------------------------------------------------------------------------- what is said back

/// An answer on its way to the relay, until the relay says that it has it.
#[derive(Debug)]
struct Reply {
    ask: String,
    at: String,
    says: Says,
    until: i64,
    /// When this socket was given it.
    sent: Option<i64>,
    /// Some socket was.
    out: bool,
}

#[derive(Debug)]
enum Says {
    Yes {
        bot: String,
        sealed: String,
    },
    /// The person's no: to a question that is open, and to one they had approved.
    No,
    /// Not a no: it cannot be answered here (`elsewhere`), or is not up any more (`closed`).
    Over(&'static str),
}

impl Reply {
    fn yes(&self) -> bool {
        matches!(self.says, Says::Yes { .. })
    }

    fn due(&self, now: i64) -> bool {
        self.sent.is_none_or(|at| now - at >= AGAIN_MS)
    }

    fn frame(&self) -> String {
        let (ask, at) = (&self.ask, &self.at);
        let answer = match &self.says {
            Says::Yes { bot, sealed } => {
                json!({"ask": ask, "at": at, "ok": true, "bot": bot, "sealed": sealed})
            }
            Says::No => json!({"ask": ask, "at": at, "ok": false}),
            Says::Over(why) => json!({"ask": ask, "at": at, "ok": false, "why": why}),
        };
        format!("q{}", json!({ "answer": answer }))
    }
}

/// A link as the relay is told of it, for the keys of its bot: a hash of its token, never the token.
/// Those of every workspace are named, so that a bot stays signed in while another one is open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Declared {
    pub id: String,
    pub hash: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub full: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub read: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ship: bool,
    pub v: u32,
    /// The address its bot signs in at again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

/// What one run of Ghost knows of signing bots in: the card, and what the relay in front of it has
/// heard.
#[derive(Default)]
pub struct State {
    card: Option<Card>,
    replies: Vec<Reply>,
    /// Whether the relay on this socket signs bots in. None: there is no socket, or it has not said.
    signs: Option<bool>,
    /// What this socket's relay last heard of the links and the card.
    said: Option<String>,
    /// Every state has a number, higher than the one before, that the relay says back.
    number: u64,
    /// For every question that was refused after it was approved: the number of the first state on
    /// this socket that did not name its link any more.
    told: HashMap<String, u64>,
    /// The highest number the relay said back.
    heard: u64,
}

impl State {
    pub fn card(&self) -> Option<&Card> {
        self.card.as_ref()
    }

    /// The question on the screen.
    pub fn asked(&self) -> Option<&Ask> {
        self.card.as_ref()?.asked()
    }

    /// Whether a relay that signs bots in is on the other end now.
    pub fn signs(&self) -> bool {
        self.signs == Some(true)
    }

    /// Forgets what was said on the socket before this one.
    fn anew(&mut self, signs: Option<bool>) {
        self.signs = signs;
        self.said = None;
        self.told.clear();
        for reply in &mut self.replies {
            reply.sent = None;
        }
    }

    /// The relay has the answer to `ask`. False when that answer is not the one that is said now.
    fn heard_answer(&mut self, ask: &str, yes: bool) -> bool {
        let before = self.replies.len();
        self.replies
            .retain(|reply| reply.ask != ask || reply.yes() != yes);
        self.replies.len() < before
    }

    /// Gives up the answers whose time is over. The questions a yes was given to.
    fn given_up(&mut self, now: i64) -> Vec<String> {
        let (kept, over): (Vec<Reply>, Vec<Reply>) = std::mem::take(&mut self.replies)
            .into_iter()
            .partition(|reply| reply.until > now);
        self.replies = kept;
        over.into_iter()
            .filter(Reply::yes)
            .map(|reply| reply.ask)
            .collect()
    }

    fn reply(&mut self, ask: &str, at: &str, says: Says, until: i64) {
        // One answer to a question at a time: a no takes the place of a yes that was not heard.
        self.replies.retain(|reply| reply.ask != ask);
        if at.is_empty() {
            return;
        }
        if self.replies.len() >= MAX_REPLIES {
            self.replies.remove(0);
        }
        self.replies.push(Reply {
            ask: ask.to_owned(),
            at: at.to_owned(),
            says,
            until,
            sent: None,
            out: false,
        });
    }

    /// What the relay has to hear now, in the order it has to hear it. A no goes first, before the
    /// state that lets its address go, so that its page can say what was decided. Then what is so.
    /// Then a yes, whose link the relay has to know by then.
    pub fn frames(&mut self, registry: &Registry, now: i64) -> Vec<String> {
        if !self.signs() {
            return Vec::new();
        }
        let mut frames = self.replies_due(false, now);
        let links = registry.declared(now);
        let card = self
            .card
            .as_ref()
            .filter(|card| card.opened && card.stands.open())
            .and_then(|card| Some((card.code()?, card.until)));
        let said = json!({"links": links, "card": card.map(|(code, _)| code)}).to_string();
        let ending = registry.ending();
        if self.said.as_ref() != Some(&said)
            || ending.iter().any(|ask| !self.told.contains_key(ask))
        {
            self.number += 1;
            // The question a page waits on, so that a relay this computer comes back to keeps it.
            let ask = self.asked().map(|ask| ask.id.as_str()).or_else(|| {
                self.replies
                    .iter()
                    .rfind(|reply| reply.yes())
                    .map(|reply| reply.ask.as_str())
            });
            let state = json!({
                "links": links,
                "card": card.map(|(code, until)| json!({"code": code, "ms": (until - now).max(1)})),
                "ask": ask,
                "n": self.number,
            });
            frames.push(format!("q{}", json!({ "state": state })));
            for ask in ending {
                self.told.entry(ask).or_insert(self.number);
            }
            self.said = Some(said);
        }
        frames.extend(self.replies_due(true, now));
        frames
    }

    fn replies_due(&mut self, yes: bool, now: i64) -> Vec<String> {
        self.replies
            .iter_mut()
            .filter(|reply| reply.yes() == yes && reply.due(now))
            .map(|reply| {
                reply.sent = Some(now);
                // From here on it may have been taken, also when nothing is heard of it.
                if !reply.out {
                    reply.out = true;
                    reply.until = reply.until.max(now + TAKEN_MS);
                }
                reply.frame()
            })
            .collect()
    }

    /// When something here changes by itself next, unless something else happens first.
    pub fn next(&self) -> Option<i64> {
        let card = self.card.as_ref().map(|card| match &card.stands {
            Stands::Opening => card.since + OPENING_MS,
            Stands::Waiting => card.until,
            Stands::Asked(ask) => ask.until,
            _ => card.since + SETTLED_MS,
        });
        let again = self.replies.iter().filter_map(|reply| {
            let again = reply.sent.filter(|_| self.signs()).map(|at| at + AGAIN_MS);
            Some(again.map_or(reply.until, |again| again.min(reply.until)))
        });
        card.into_iter().chain(again).min()
    }
}

#[cfg(test)]
mod tests;
