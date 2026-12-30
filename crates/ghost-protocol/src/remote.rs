//! Remote access as Settings shows it: whether this computer can be reached from a paired
//! browser or a linked bot, and who is paired and linked.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{Millis, lenient::lenient_enum};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteStatus {
    /// The person turned remote access on. Nothing connects anywhere while it is off.
    pub enabled: bool,
    pub link: RemoteLink,
    /// The name paired browsers show for this computer.
    pub host_name: String,
    pub devices: Vec<RemoteDevice>,
    pub bots: Vec<RemoteBot>,
    /// Addresses that start a task from what is sent to them, in one project with one
    /// instruction.
    pub automations: Vec<RemoteAutomation>,
    /// A pairing link is open: its address is not repeated here, only when it stops opening.
    pub pairing_expires_at: Option<Millis>,
    /// The computer does not sleep on its own while remote access is on and a paired device or a
    /// bot link can reach it. Off unless the person turns it on.
    pub keep_awake: bool,
    /// The relay this computer is connected to sends notifications to Ghost for iPhone. False while
    /// it is not connected.
    #[serde(default)]
    pub notifications: bool,
    /// How this computer stands in a Ghost account's plan. Absent where the relay it is connected
    /// to counts nothing, and where a relay has never asked for an account.
    #[serde(default)]
    pub plan: Option<RemotePlan>,
    /// The card that links a bot, while it is open.
    #[serde(default)]
    pub card: Option<RemoteBotCard>,
    /// What became of the questions this computer was asked lately, newest first: also of one
    /// whose card is closed, and of one from before Ghost was started.
    #[serde(default)]
    pub questions: Vec<RemoteBotQuestion>,
}

/// The relay counts the computers of a Ghost account against its plan
/// (`docs/remote-sessions.md`, "Plans"). What it said; the computer decides none of it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
pub struct RemotePlan {
    /// The relay turned this computer away because it showed no account that counts.
    pub required: bool,
    /// The app holds an entitlement for this computer: someone is signed in.
    pub signed_in: bool,
    /// The relay answered for this computer. False while it has not yet, and while nobody is
    /// signed in: nothing below says anything then.
    pub settled: bool,
    /// `free` or `plus`; empty for a plan this build has no name for.
    pub name: String,
    /// How many computers the account has room for at once.
    pub limit: u32,
    /// How many computers of the account the relay serves, this one with them unless `no_room`.
    /// Absent when it could not ask the account just now, and from a relay from before computers
    /// were counted.
    pub computers: Option<u32>,
    /// The relay serves nothing on this computer: the account has no room for it, or could not
    /// be asked (`computers` is absent then).
    pub no_room: bool,
    /// What the relay does not serve of this computer, by a device's, a bot link's or an
    /// automation's id: all of it while there is no room, none of it otherwise. A relay from
    /// before computers were counted names what was over its own count.
    pub paused: Vec<String>,
    /// The pairing link that is open is one of them: it would open nothing.
    pub pairing_paused: bool,
}

/// This computer's connection to the relay.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum RemoteLink {
    Off,
    Connecting,
    Online,
    /// Not reachable right now; it keeps trying. `reason` says why in a sentence.
    Offline {
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteDevice {
    pub id: String,
    pub name: String,
    pub created_at: Millis,
    pub last_seen_at: Millis,
    /// It has a session open right now.
    pub connected: bool,
    /// The person explicitly allowed this device to list and choose saved Claude accounts.
    #[serde(default)]
    pub account_switching: bool,
    /// A browser, or Ghost for iPhone.
    #[serde(default)]
    pub kind: RemoteDeviceKind,
    /// The app's version, as Ghost for iPhone gave it when it paired. A browser has none.
    #[serde(default)]
    pub app_version: Option<String>,
    /// It turned notifications on: this computer knows where they go (to Apple for Ghost for
    /// iPhone, to the browser maker's push service for a browser).
    #[serde(default)]
    pub notifications: bool,
    /// When its push service last took a notification for it.
    #[serde(default)]
    pub last_push: Option<Millis>,
}

lenient_enum! {
    /// What a paired device is. A browser keeps its key under the website's origin; Ghost for
    /// iPhone keeps it in the iPhone's Keychain. A kind a newer build wrote reads as a browser,
    /// the device that is offered least.
    #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Type)]
    #[serde(rename_all = "snake_case")]
    pub enum RemoteDeviceKind {
        #[default]
        Browser = "browser",
        Ios = "ios",
    }
    fallback = Browser;
}

impl RemoteDeviceKind {
    pub fn is_browser(&self) -> bool {
        *self == Self::Browser
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBot {
    pub id: String,
    pub name: String,
    pub created_at: Millis,
    pub last_used_at: Option<Millis>,
    /// Made with full control: every tool, where a link without it has the chat tools only.
    pub full: bool,
    /// Reads only: nothing that sends, answers, stops or changes.
    pub read_only: bool,
    /// May approve what an agent asks permission for.
    pub approve: bool,
    /// May turn on full access in a chat.
    pub full_access: bool,
    /// When the link stops working unless it is used before then (90 days after its last use).
    pub expires_at: Millis,
    /// Tool calls the link has made, and how many were answered with an error. Counted on this
    /// computer only.
    pub calls: u32,
    pub failed: u32,
    /// Where the link's bot is told that a chat it acted on finished or asks for an answer.
    pub callback: Option<RemoteBotCallback>,
    /// May commit, push and open pull requests.
    #[serde(default)]
    pub ship: bool,
    /// Does so without the person seeing each one first.
    #[serde(default)]
    pub ship_unasked: bool,
    /// May show its person a form in its own chat for what an agent asks. Never for full access.
    #[serde(default)]
    pub forms: bool,
    /// A daily summary in the computer's local time. None turns it off.
    #[serde(default)]
    pub brief_hour: Option<u8>,
    /// Agents in chats this link follows may ask it a question.
    #[serde(default)]
    pub ask_assistant: bool,
    /// The projects it sees, by id. None: all of them, new ones too.
    #[serde(default)]
    pub projects: Option<Vec<String>>,
    /// How many chats and turns it may start in a day. None: no limit, as every link from before
    /// December 2026 has.
    #[serde(default)]
    pub day_limit: Option<u32>,
    /// How many it started since midnight on this computer's clock.
    #[serde(default)]
    pub started_today: u32,
    /// Its owner paused it: every call is refused, in words, until it goes on.
    #[serde(default)]
    pub paused: bool,
    /// The bot of Ghost's list it was linked as: `grok`, `muse`, `instinct`, `hermes`, `openclaw`,
    /// `poke`, `dots` or `claude` (`packages/ui/src/graphite/bots.ts`). Empty for any other, and
    /// for a link made before the card.
    #[serde(default)]
    pub kind: String,
    /// Who signed in, for a link made with the card.
    #[serde(default)]
    pub client: Option<RemoteBotClient>,
    /// Its bot was signed out and has to sign in again, at the address it has. None while its
    /// sign-in holds, and for a link whose bot has its key.
    #[serde(default)]
    pub signed_out: Option<RemoteBotSignedOut>,
    /// The paired device it was approved on, as that was called. None when it was made here.
    #[serde(default)]
    pub approved_on: Option<String>,
    /// What it hears by itself.
    #[serde(default)]
    pub hears: RemoteBotHears,
    /// Whether programs in a chat may use the command link.
    #[serde(default)]
    pub from_chats: bool,
}

/// What a bot hears by itself, and how (docs/remote-sessions.md, "What a bot hears by itself").
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotHears {
    /// How much waits for it: it hears of it once it can be reached, or when it looks.
    pub waiting: u32,
}

/// Who asked to be linked, as the sign-in saw it. A name is what the program calls itself; only a
/// proven address says who it is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotClient {
    pub name: String,
    /// The host its sign-in answers to (`grok.com`); empty for a program on the person's computer.
    pub site: String,
    /// The program's identity is published at that address, and it matched.
    pub proven: bool,
}

/// What a bot link may do, as the card and the bot's page set it. Only the person sets it, on
/// their own screen; a bot asks for none of it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotRights {
    /// Reads only. Beats everything below but `projects`.
    pub read_only: bool,
    /// Every tool, where a link without it works with chats only.
    pub full: bool,
    pub ship: bool,
    pub ship_unasked: bool,
    pub approve: bool,
    pub forms: bool,
    /// A daily summary in the computer's local time. None turns it off.
    #[serde(default)]
    pub brief_hour: Option<u8>,
    /// Agents in chats this link follows may ask it a question.
    #[serde(default)]
    pub ask_assistant: bool,
    /// Only with `full` and `approve`.
    pub full_access: bool,
    /// None: all projects, new ones too.
    pub projects: Option<Vec<String>>,
    /// How many chats and turns it may start in a day. None: Ghost's own number ([`DAY_LIMIT`]);
    /// 0: no limit.
    pub day_limit: Option<u32>,
}

/// How many chats and turns a new bot link may start in a day unless its owner says otherwise.
pub const DAY_LIMIT: u32 = 20;
/// The most its owner can say, short of no limit at all.
pub const DAY_LIMIT_MOST: u32 = 999;

/// The card that links a bot. Its address names this computer for ten minutes and grants nothing:
/// a link exists only once the person approved it here or on a paired device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotCard {
    /// The bot of Ghost's list it was opened for; empty for any other.
    pub kind: String,
    /// `https://onghost.dev/mcp/k7m2-9qd4`.
    pub address: String,
    /// The last part of the address, for a page that asks for it.
    pub code: String,
    pub expires_at: Millis,
    pub state: RemoteBotCardState,
    /// The question that is or was on this card, and what became of it. None until one came.
    #[serde(default)]
    pub question: Option<RemoteBotQuestion>,
    /// The link an approval renews: its bot signs in again at the address it had. What it may do
    /// is what the answer says, as for a new one.
    #[serde(default)]
    pub renews: Option<String>,
}

/// One question of a program that asked to be linked, and what became of it. Only the computer
/// decides that. It remembers it for as long as the question's address or its link can live, also
/// over a restart, so a window or a device draws this and never works it out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotQuestion {
    /// The question's id ([`RemoteBotAsk::id`]), which an answer names.
    pub ask: String,
    pub state: RemoteBotQuestionState,
    /// The link that was made or renewed for it. It stays named once that link is gone.
    #[serde(default)]
    pub bot: Option<String>,
    /// Why it is not over yet, in a sentence (`ending`).
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum RemoteBotQuestionState {
    /// It waits for an answer.
    Open,
    /// Its link was made or renewed (`bot`).
    Approved,
    /// Nothing was linked. Its address takes no other question.
    Refused,
    /// Nobody answered in time, or nobody waits for an answer any more. Nothing was linked.
    Expired,
    /// Refused after it was approved: its link is gone here and nothing can be done with it, and
    /// something is left to do. Ghost goes on trying by itself; `reason` says what it waits for.
    Ending,
    /// It was approved, and nothing of that is left: no link, and no key at the relay.
    Ended,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum RemoteBotCardState {
    /// The address is being made at the relay.
    Opening,
    /// The message can be sent; no program has asked yet.
    Waiting,
    /// A program asks to be linked.
    Asked {
        ask: RemoteBotAsk,
    },
    /// Approved. The bot has its key and has not called yet.
    Approved {
        bot: String,
    },
    /// The bot's first call arrived.
    Linked {
        bot: String,
    },
    Refused,
    Expired,
    /// The relay cannot be reached, or refused; `reason` says why in a sentence.
    Failed {
        reason: String,
    },
}

/// Why a bot that had signed in has to do it again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotSignedOut {
    pub at: Millis,
    /// In a sentence.
    pub reason: String,
}

/// A program that asks to be linked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotAsk {
    pub id: String,
    /// The number the sign-in page shows. The person compares the two.
    pub number: String,
    pub client: RemoteBotClient,
    /// It signs in with a code, from a computer without a browser.
    pub by_code: bool,
    pub asked_at: Millis,
}

/// A link for a bot on this computer: what the command that adds Ghost's helper to it needs. The
/// file holds the link's key; the command, and the message that carries it, hold only its path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotHere {
    pub bot: String,
    /// This program, which is the helper too (`--ghost-bot-helper --link-file <file>`).
    pub program: String,
    pub file: String,
}

/// A link for a bot that cannot sign in. Its key is returned once and kept nowhere.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotKey {
    pub bot: String,
    /// `https://onghost.dev/mcp`, which takes the key as `Authorization: Bearer <key>`.
    pub address: String,
    pub key: String,
    /// One address with the key in it, for a program that takes nothing else.
    pub url: String,
}

impl std::fmt::Debug for RemoteBotKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RemoteBotKey")
            .field("bot", &self.bot)
            .field("address", &self.address)
            .finish_non_exhaustive()
    }
}

/// One thing a bot did, or tried to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotAct {
    pub id: String,
    pub at: Millis,
    /// The tool it called.
    pub tool: String,
    /// What it did, in a sentence.
    pub what: String,
    /// The chat it was about, when it was about one.
    pub chat: Option<String>,
    pub ok: bool,
    /// Why it was refused or failed.
    pub detail: Option<String>,
    /// How many times in a row it did the same: a bot that looks again and again is one line.
    #[serde(default = "once")]
    pub times: u32,
}

fn once() -> u32 {
    1
}

/// A page of what a bot did, newest first.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotLog {
    pub acts: Vec<RemoteBotAct>,
    /// Older ones exist: ask again before the last one's id.
    pub more: bool,
}

/// A bot link's call-back as Settings shows it. The key its address takes is never here, and
/// the address is shown without its path, which for some assistants is a secret too.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotCallback {
    /// `grok`, `hermes`, `openclaw` or `webhook`.
    pub kind: String,
    /// The address's scheme and host.
    pub address: String,
    /// OpenClaw only: where its answer is delivered.
    pub channel: Option<String>,
    pub to: Option<String>,
    /// How the last message sent there went, since the app started.
    pub last: Option<RemoteTold>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteTold {
    pub at: Millis,
    pub ok: bool,
    /// In words, without the address or the key.
    pub detail: String,
}

/// A pairing link, shown once: whoever opens it first within its time becomes a device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemotePairing {
    pub url: String,
    pub expires_at: Millis,
}

/// An automation, as Settings lists it. Its address is shown once, when it is made or renewed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteAutomation {
    pub id: String,
    pub name: String,
    /// The project its tasks start in.
    pub project: String,
    pub instruction: String,
    pub created_at: Millis,
    pub last_used_at: Option<Millis>,
    /// When it stops working unless it is used before then (90 days idle).
    pub expires_at: Millis,
    /// What was sent to it, and how much of that was refused.
    pub calls: u32,
    pub failed: u32,
    /// Why what was last sent could not start, until one starts again.
    pub last_error: Option<String>,
}

/// A new bot link, shown once: the MCP address a bot connects to. It carries the bot's token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct RemoteBotLink {
    pub id: String,
    pub name: String,
    pub url: String,
}
