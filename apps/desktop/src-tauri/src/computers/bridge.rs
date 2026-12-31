//! What another computer's page and this window say to each other.
//!
//! The page (`apps/web/app/remote/bridge.ts`) says how its connection stands, which computer and
//! chat it shows, which chats there wait for the person and with what kind of request, and which of
//! Ghost's own shortcuts was pressed in it. This window tells it light or dark, which chat to show,
//! the pairing link the person has just given, and to forget the computer.
//!
//! Every message from the page is read here, by its shape: closed words, ids by pattern, names held
//! to one short line, lists held to a length. What it does not know it passes over and keeps
//! nothing of, so a newer page can say more. A message that is out of shape is dropped whole. No
//! message has a place for a chat's title or text.

use ghost_core::session::{computer_name, one_line};
use ghost_remote::{crypto::decode, plan::room_tag};
use serde_json::{Map, Value, json};

/// The longest message read. A page that waits on fifty chats says about 6 KiB.
const BODY_LIMIT: usize = 32 * 1024;
/// The most waiting chats taken from one message.
const WAITING_LIMIT: usize = 50;
/// The longest agent's name kept, in characters.
const AGENT_LIMIT: usize = 40;
/// The longest chat id: Ghost's own are UUIDs.
const CHAT_LIMIT: usize = 64;

/// Ghost's shortcuts that work everywhere in the window, by the key pressed with Ctrl or Cmd: a new
/// chat, the palette, Settings, the sidebar, and the first nine chats. The page hands only these
/// back, and only these are taken from it.
pub(super) const KEYS: [&str; 13] = [
    "n", "k", ",", "\\", "1", "2", "3", "4", "5", "6", "7", "8", "9",
];

/// What the page is able to do when told.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Can {
    pub look: bool,
    pub show: bool,
    pub pair: bool,
    pub forget: bool,
}

/// How the page's connection stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Link {
    /// Paired with nothing.
    Empty,
    Connecting,
    Ready,
    /// The computer is off, asleep or has Ghost closed.
    Away,
    /// The computer is not signed in to its Ghost account.
    SignedOut,
    /// The computer's plan has no room for this one.
    Paused,
    /// This pairing is over, or never began.
    Ended(Why),
    /// A word of a newer page.
    Other,
}

/// Why a pairing is over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Why {
    /// The link is not whole.
    Incomplete,
    /// The link was used or is out of time.
    Spent,
    /// The page and the Ghost there do not match.
    Version,
    /// Another workspace is open there.
    Elsewhere,
    /// The computer no longer knows this one.
    Removed,
    /// The computer turned the pairing down: its devices are full, or no workspace is open.
    Refused,
    Other,
}

/// What a chat there waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Command,
    Edit,
    Read,
    Fetch,
    Plan,
    Permission,
    Question,
    /// It waits, and the page did not say for what.
    Attention,
    /// It waits, and the page is about to say for what.
    Reading,
}

/// A chat on the other computer that waits for the person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Waiting {
    pub chat: String,
    pub agent: Option<String>,
    pub kind: Kind,
}

impl Waiting {
    /// What waits, in this window's own words: only the agent's name is the other computer's.
    pub(super) fn sentence(&self) -> String {
        let agent = self.agent.as_deref().unwrap_or("An agent");
        match self.kind {
            Kind::Command => format!("{agent} wants to run a command"),
            Kind::Edit => format!("{agent} wants to change files"),
            Kind::Read => format!("{agent} wants to read files"),
            Kind::Fetch => format!("{agent} wants to open a web page"),
            Kind::Plan => format!("{agent} has a plan for you"),
            Kind::Permission => format!("{agent} asks for permission"),
            Kind::Question => format!("{agent} has a question"),
            Kind::Attention | Kind::Reading => format!("{agent} needs you"),
        }
    }
}

/// The computer a page is with: its name at the relay, and the one it gives itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Host {
    pub tag: String,
    pub name: String,
}

/// How things stand in the page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Standing {
    pub link: Link,
    pub host: Option<Host>,
    /// The chat the page shows; the list when there is none.
    pub chat: Option<String>,
    pub waiting: Vec<Waiting>,
}

/// One message from the page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Said {
    /// The page is there and can do this much. The first thing it says.
    Hello(Can),
    State(Standing),
    /// It forgot the computer, and whether the computer was told.
    Forgotten {
        told: bool,
    },
    /// One of [`KEYS`].
    Key(&'static str),
}

/// Reads a message from the page, or drops it.
pub(super) fn read(body: &str) -> Option<Said> {
    if body.len() > BODY_LIMIT {
        return None;
    }
    let message = ghost_drivers::json_line::read(body).ok()?;
    let message = message.as_object()?;
    if message.get("ghost")?.as_u64() != Some(1) {
        return None;
    }
    match message.get("type")?.as_str()? {
        "hello" => {
            let features = message.get("features")?.as_array()?;
            let can = |name: &str| features.iter().any(|known| known.as_str() == Some(name));
            Some(Said::Hello(Can {
                look: can("look"),
                show: can("show"),
                pair: can("pair"),
                forget: can("forget"),
            }))
        }
        "state" => standing(message).map(Said::State),
        "forgotten" => Some(Said::Forgotten {
            told: message.get("told")?.as_bool()?,
        }),
        "key" => {
            let pressed = message.get("key")?.as_str()?;
            KEYS.into_iter().find(|key| *key == pressed).map(Said::Key)
        }
        _ => None,
    }
}

fn standing(message: &Map<String, Value>) -> Option<Standing> {
    let link = match message.get("link")?.as_str()? {
        "empty" => Link::Empty,
        "connecting" => Link::Connecting,
        "ready" => Link::Ready,
        "away" => Link::Away,
        "signed_out" => Link::SignedOut,
        "paused" => Link::Paused,
        "ended" => Link::Ended(match message.get("why").and_then(Value::as_str) {
            Some("incomplete") => Why::Incomplete,
            Some("spent") => Why::Spent,
            Some("version") => Why::Version,
            Some("elsewhere") => Why::Elsewhere,
            Some("removed") => Why::Removed,
            Some("refused") => Why::Refused,
            _ => Why::Other,
        }),
        _ => Link::Other,
    };
    let host = match given(message, "host") {
        None => None,
        Some(host) => {
            let id = host.get("id")?.as_str()?;
            decode::<16>(id)?;
            Some(Host {
                tag: room_tag(id),
                name: computer_name(host.get("name")?.as_str()?),
            })
        }
    };
    let chat = match given(message, "chat") {
        None => None,
        Some(chat) => Some(chat_id(chat)?),
    };
    let waiting = match given(message, "waiting") {
        None => Vec::new(),
        Some(waiting) => waiting
            .as_array()?
            .iter()
            .take(WAITING_LIMIT)
            .map(waits)
            .collect::<Option<Vec<_>>>()?,
    };
    Some(Standing {
        link,
        host,
        chat,
        waiting,
    })
}

/// A field, when there is one and it is not null.
fn given<'a>(message: &'a Map<String, Value>, name: &str) -> Option<&'a Value> {
    message.get(name).filter(|value| !value.is_null())
}

fn waits(item: &Value) -> Option<Waiting> {
    let agent = match item.get("agent") {
        None | Some(Value::Null) => None,
        Some(agent) => Some(one_line(agent.as_str()?, AGENT_LIMIT)).filter(|name| !name.is_empty()),
    };
    Some(Waiting {
        chat: chat_id(item.get("chat")?)?,
        agent,
        kind: match item.get("kind").and_then(Value::as_str) {
            Some("command") => Kind::Command,
            Some("edit") => Kind::Edit,
            Some("read") => Kind::Read,
            Some("fetch") => Kind::Fetch,
            Some("plan") => Kind::Plan,
            Some("permission") => Kind::Permission,
            Some("question") => Kind::Question,
            Some("reading") => Kind::Reading,
            _ => Kind::Attention,
        },
    })
}

fn chat_id(value: &Value) -> Option<String> {
    value.as_str().filter(|id| is_chat(id)).map(str::to_owned)
}

/// Whether this can be a chat's id on another computer. It only ever goes back to that
/// computer's own page.
pub(super) fn is_chat(id: &str) -> bool {
    (1..=CHAT_LIMIT).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// What this window tells a page.
pub(super) enum Tell<'a> {
    Look {
        dark: bool,
    },
    /// The chat to show, or the list.
    Show(Option<&'a str>),
    /// Pair with the computer this link is of, as a device called `name`. The person has just
    /// pasted the link and pressed Add, so the page asks nothing more; no address can say this.
    Pair {
        link: &'a super::address::Pairing,
        name: &'a str,
    },
    Forget,
    /// Try the connection again now.
    Wake,
}

impl Tell<'_> {
    /// The script that hands the message to the page. It does nothing in a page without Ghost's
    /// object, which only the remote page itself has.
    pub(super) fn script(&self) -> String {
        let message = match self {
            Tell::Look { dark } => json!({ "type": "look", "look": look(*dark) }),
            Tell::Show(chat) => json!({ "type": "show", "chat": chat }),
            Tell::Pair { link, name } => {
                json!({ "type": "pair", "link": link.secret(), "name": name })
            }
            Tell::Forget => json!({ "type": "forget" }),
            Tell::Wake => json!({ "type": "wake" }),
        };
        format!("window.ghostWindow && window.ghostWindow.hear({message});")
    }
}

fn look(dark: bool) -> &'static str {
    if dark { "dark" } else { "light" }
}

/// What goes into the page before its own scripts (`bridge.js`).
pub(super) fn script(site: &super::address::Site, dark: bool) -> String {
    let ghost = json!({
        "origin": site.origin(),
        "look": look(dark),
        "keys": KEYS,
        "command": cfg!(target_os = "macos"),
    });
    include_str!("bridge.js").replacen("GIVEN", &ghost.to_string(), 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_remote::crypto::encode;

    fn computer() -> String {
        encode(&[7; 16])
    }

    fn says(message: Value) -> Option<Said> {
        read(&message.to_string())
    }

    fn state(more: Value) -> Value {
        let mut message = json!({ "ghost": 1, "type": "state", "link": "ready" });
        let object = message.as_object_mut().expect("an object");
        for (name, value) in more.as_object().expect("an object") {
            object.insert(name.clone(), value.clone());
        }
        message
    }

    #[test]
    fn a_page_says_what_it_can_do_and_a_newer_one_may_say_more() {
        let all = json!({
            "ghost": 1, "type": "hello", "features": ["look", "show", "pair", "forget", "sing", 4],
        });
        let can = Can {
            look: true,
            show: true,
            pair: true,
            forget: true,
        };
        assert_eq!(says(all), Some(Said::Hello(can)));
        let none = json!({ "ghost": 1, "type": "hello", "features": [] });
        assert_eq!(says(none), Some(Said::Hello(Can::default())));
    }

    #[test]
    fn a_page_says_how_things_stand() {
        let whole = state(json!({
            "host": { "id": computer(), "name": " studio\u{202e}\n" },
            "chat": "0199-a",
            "waiting": [
                { "chat": "0199-a", "agent": "Codex", "kind": "command" },
                { "chat": "0199-b", "agent": null, "kind": "dance" },
            ],
        }));
        let Some(Said::State(standing)) = says(whole) else {
            panic!("dropped");
        };
        assert_eq!(standing.link, Link::Ready);
        assert_eq!(
            standing.host,
            Some(Host {
                tag: room_tag(&computer()),
                name: "studio".into()
            })
        );
        assert_eq!(standing.chat.as_deref(), Some("0199-a"));
        let sentences: Vec<String> = standing.waiting.iter().map(Waiting::sentence).collect();
        assert_eq!(
            sentences,
            ["Codex wants to run a command", "An agent needs you"]
        );
    }

    #[test]
    fn a_word_of_a_newer_page_is_no_word_of_this_ones() {
        let link = |link: &str, why: Value| {
            let message = state(json!({ "link": link, "why": why }));
            match says(message) {
                Some(Said::State(standing)) => standing.link,
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(link("dreaming", Value::Null), Link::Other);
        assert_eq!(link("ended", json!("removed")), Link::Ended(Why::Removed));
        assert_eq!(link("ended", json!("bored")), Link::Ended(Why::Other));
        assert_eq!(link("ended", json!(3)), Link::Ended(Why::Other));
        assert_eq!(link("paused", Value::Null), Link::Paused);
    }

    /// Texts have no place in a message: whatever else a page sends is gone after it is read.
    #[test]
    fn nothing_but_the_known_fields_is_kept() {
        let chatty = state(json!({
            "host": { "id": computer(), "name": "studio", "secret": "TITLE" },
            "title": "TITLE",
            "waiting": [{ "chat": "a", "agent": "Codex", "kind": "TITLE", "title": "TITLE" }],
        }));
        let said = says(chatty).expect("the known part");
        assert!(!format!("{said:?}").contains("TITLE"));
    }

    #[test]
    fn a_message_out_of_shape_is_dropped() {
        for text in [
            "",
            "hello",
            "null",
            "[]",
            "1",
            "{}",
            r#"{"type":"hello","features":[]}"#,
            r#"{"ghost":"1","type":"hello","features":[]}"#,
            r#"{"ghost":2,"type":"hello","features":[]}"#,
            r#"{"ghost":1}"#,
            r#"{"ghost":1,"type":"hello"}"#,
            r#"{"ghost":1,"type":"hello","features":"look"}"#,
            r#"{"ghost":1,"type":"run","command":"calc"}"#,
            r#"{"ghost":1,"type":"forgotten"}"#,
            r#"{"ghost":1,"type":"forgotten","told":"yes"}"#,
            r#"{"ghost":1,"type":"state"}"#,
            r#"{"ghost":1,"type":"state","link":4}"#,
        ] {
            assert_eq!(read(text), None, "{text}");
        }
        for wrong in [
            json!({ "host": "studio" }),
            json!({ "host": { "name": "studio" } }),
            json!({ "host": { "id": "studio", "name": "studio" } }),
            json!({ "host": { "id": computer() } }),
            json!({ "host": { "id": computer(), "name": 4 } }),
            json!({ "chat": 4 }),
            json!({ "chat": "" }),
            json!({ "chat": "../../etc" }),
            json!({ "chat": "a b" }),
            json!({ "chat": "a".repeat(CHAT_LIMIT + 1) }),
            json!({ "waiting": "a" }),
            json!({ "waiting": ["a"] }),
            json!({ "waiting": [{ "agent": "Codex" }] }),
            json!({ "waiting": [{ "chat": "a", "agent": ["Codex"] }] }),
            json!({ "waiting": [{ "chat": "a\"b" }] }),
        ] {
            assert_eq!(says(state(wrong.clone())), None, "{wrong}");
        }
    }

    #[test]
    fn a_message_is_held_to_a_size_and_its_list_to_a_length() {
        let many: Vec<Value> = (0..WAITING_LIMIT + 20)
            .map(|index| json!({ "chat": format!("c{index}"), "agent": "x".repeat(200) }))
            .collect();
        let Some(Said::State(standing)) = says(state(json!({ "waiting": many }))) else {
            panic!("dropped");
        };
        assert_eq!(standing.waiting.len(), WAITING_LIMIT);
        let agent = standing.waiting[0].agent.as_deref().expect("a name");
        assert_eq!(agent.chars().count(), AGENT_LIMIT);
        let long = state(json!({ "more": "x".repeat(BODY_LIMIT) }));
        assert_eq!(says(long), None);
    }

    #[test]
    fn only_ghosts_own_shortcuts_come_back_from_a_page() {
        for key in KEYS {
            let message = json!({ "ghost": 1, "type": "key", "key": key });
            assert_eq!(says(message), Some(Said::Key(key)));
        }
        for key in ["q", "w", "Enter", "0", "f4", "N", ""] {
            let message = json!({ "ghost": 1, "type": "key", "key": key });
            assert_eq!(says(message), None, "{key}");
        }
    }

    #[test]
    fn what_a_page_is_told_cannot_leave_its_message() {
        /// The one value the script hands over: whatever stands in it, the script is one call.
        fn handed(tell: &Tell) -> Value {
            let script = tell.script();
            let message = script
                .strip_prefix("window.ghostWindow && window.ghostWindow.hear(")
                .and_then(|rest| rest.strip_suffix(");"))
                .expect("one call");
            serde_json::from_str(message).expect("one JSON value")
        }
        let chat = "a\");alert(1)//";
        assert_eq!(
            handed(&Tell::Show(Some(chat))),
            json!({ "type": "show", "chat": chat })
        );
        assert_eq!(
            handed(&Tell::Show(None)),
            json!({ "type": "show", "chat": null })
        );
        let name = "O'Brien \"studio\" </script>\n";
        let code = format!("{}.{}.{}", computer(), encode(&[8; 8]), encode(&[9; 32]));
        let link = super::super::address::Pairing::find(&code).expect("a link");
        assert_eq!(
            handed(&Tell::Pair { link: &link, name }),
            json!({ "type": "pair", "link": code, "name": name })
        );
    }

    #[test]
    fn the_page_gets_one_object_and_nothing_of_ghosts() {
        let site = super::super::address::Site::new("wss://onghost.dev", "https://onghost.dev")
            .expect("the website");
        let script = script(&site, true);
        assert!(script.contains(r#""origin":"https://onghost.dev""#));
        assert!(script.contains(r#""look":"dark""#) && !script.contains("GIVEN"));
        for no in ["__TAURI", "invoke(", "fetch(", "eval("] {
            assert!(!script.contains(no), "{no}");
        }
    }
}
