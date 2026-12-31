use ghost_protocol::remote::{RemoteBotCardState, RemoteBotQuestionState, RemoteBotRights};
use serde_json::{Value, json};

use super::*;
use crate::registry::Became;

const SITE: &str = "https://example.test";

/// One run of Ghost, with the relay played by hand: what it says goes through [`read`], as it comes.
struct Rig {
    folder: tempfile::TempDir,
    registry: Registry,
    state: State,
    now: i64,
    asked: u32,
}

impl Rig {
    fn new() -> Self {
        let folder = tempfile::tempdir().expect("folder");
        let mut rig = Self {
            registry: Registry::load(&folder.path().join("remote.json")).expect("load"),
            folder,
            state: State::default(),
            now: 1_000_000,
            asked: 0,
        };
        rig.registry.set_site(SITE);
        rig.registry.set_scope("local");
        rig.registry.set_enabled(true).expect("on");
        rig.desk().signs(Some(true));
        rig
    }

    fn desk(&mut self) -> Desk<'_> {
        Desk {
            registry: &mut self.registry,
            state: &mut self.state,
            now: self.now,
        }
    }

    /// Ghost is closed and started again, and its relay is there.
    fn restart(&mut self) {
        let mut registry =
            Registry::load(&self.folder.path().join("remote.json")).expect("load again");
        registry.set_site(SITE);
        registry.set_scope("local");
        registry.wake_questions(self.now);
        self.registry = registry;
        self.state = State::default();
        self.desk().signs(Some(true));
    }

    /// What goes to the relay now.
    fn frames(&mut self) -> Vec<Value> {
        self.state
            .frames(&self.registry, self.now)
            .iter()
            .map(|frame| serde_json::from_str(frame.strip_prefix('q').expect("q")).expect("json"))
            .collect()
    }

    fn hear(&mut self, body: &Value) {
        let word = read(&body.to_string(), self.now).unwrap_or_else(|| panic!("read {body}"));
        self.desk().hear(word);
    }

    /// The relay hears what is so, and says that it did. What it was told.
    fn told(&mut self) -> Vec<Value> {
        let frames = self.frames();
        for frame in &frames {
            if let Some(number) = frame["state"]["n"].as_u64() {
                self.hear(&json!({ "heard": number }));
            }
        }
        frames
    }

    fn later(&mut self, ms: i64) {
        self.now += ms;
        self.desk().tick();
    }

    /// Opens a card and has the relay take its address. Its code.
    fn card(&mut self, kind: &str) -> String {
        self.desk().open(kind).expect("opened");
        let code = self.code();
        self.told();
        self.hear(&json!({"card": {"code": code, "ok": true}}));
        code
    }

    fn code(&self) -> String {
        let card = self.state.card().expect("a card");
        card.code().expect("a code").to_owned()
    }

    /// A program asks: at the address `code`, or signed in with the account. The question's id.
    fn ask(&mut self, code: Option<&str>) -> String {
        self.ask_as(code, "Grok Bot", "grok.com", true)
    }

    fn ask_as(&mut self, code: Option<&str>, name: &str, site: &str, proven: bool) -> String {
        self.asked += 1;
        let id = format!("ask{:013}", self.asked);
        self.ask_with(&id, code, name, site, proven);
        id
    }

    fn ask_with(&mut self, id: &str, code: Option<&str>, name: &str, site: &str, proven: bool) {
        let at = code.map_or_else(
            || "g:aaaaaaaaaaaaaaaa".to_owned(),
            |code| format!("c:{code}"),
        );
        let mut asked = json!({
            "id": id, "at": at, "number": "42", "name": name, "site": site, "proven": proven,
            "by_code": false, "key": crypto::encode(&[7u8; KEY_BYTES]), "ms": ASK_MS,
        });
        if let Some(code) = code {
            asked["code"] = json!(code);
        }
        self.hear(&json!({ "ask": asked }));
    }

    fn approve(&mut self, ask: &str) -> Result<String, No> {
        self.desk()
            .approve(ask, Some(&RemoteBotRights::default()), None, None)
    }

    fn taken(&mut self, ask: &str, yes: bool, ok: bool) {
        self.hear(&json!({"taken": {"ask": ask, "yes": yes, "ok": ok}}));
    }

    /// A card, a question on it, a yes that the relay took. The code, the question and the link.
    fn linked(&mut self, kind: &str) -> (String, String, String) {
        let code = self.card(kind);
        let ask = self.ask(Some(&code));
        let bot = self.approve(&ask).expect("approved");
        self.told();
        self.taken(&ask, true, true);
        (code, ask, bot)
    }

    fn became(&self, ask: &str) -> Option<Became> {
        self.registry.question(ask).map(|question| question.became)
    }

    fn stands(&self) -> Option<RemoteBotCardState> {
        self.state
            .shown(&self.registry, SITE)
            .map(|card| card.state)
    }

    fn reason(&self, ask: &str) -> String {
        let question = self.state.became(&self.registry, ask).expect("known");
        assert_eq!(question.state, RemoteBotQuestionState::Ending);
        question.reason.expect("a reason")
    }

    /// Nothing can be written any more, or it can again.
    fn disk(&self, there: bool) {
        let folder = self.folder.path();
        if there {
            std::fs::create_dir(folder).expect("folder again");
        } else {
            std::fs::remove_dir_all(folder).expect("folder gone");
        }
    }
}

/// The links a state names, by id, and the addresses it holds.
fn named(state: &Value) -> (Vec<String>, Vec<String>) {
    let links = state["state"]["links"].as_array().expect("links");
    let of = |name: &str| -> Vec<String> {
        links
            .iter()
            .filter_map(|link| link[name].as_str().map(str::to_owned))
            .collect()
    };
    let mut codes = of("code");
    codes.extend(state["state"]["card"]["code"].as_str().map(str::to_owned));
    (of("id"), codes)
}

fn answer(ask: &str, ok: bool) -> impl Fn(&Value) -> bool {
    let ask = ask.to_owned();
    move |frame| frame["answer"]["ask"] == json!(ask) && frame["answer"]["ok"] == json!(ok)
}

const REFUSED: Option<RemoteBotCardState> = Some(RemoteBotCardState::Refused);

// ------------------------------------------------------------------------------------ from end to end

/// A card is opened, its address is taken, a program asks, the person says yes, the relay takes that
/// and the bot comes. The relay hears of the link before it hears of the yes.
#[test]
fn a_bot_signs_in_and_is_linked() {
    let mut rig = Rig::new();
    rig.desk().open("grok").expect("opened");
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Opening));
    let code = rig.code();
    let [state] = &rig.frames()[..] else {
        panic!("one frame")
    };
    assert_eq!(state["state"]["card"], json!({"code": code, "ms": CARD_MS}));
    assert_eq!(state["state"]["ask"], Value::Null);
    assert!(rig.frames().is_empty(), "the same is not said twice");
    rig.hear(&json!({"card": {"code": code, "ok": true}}));
    let card = rig.state.shown(&rig.registry, SITE).expect("card");
    assert_eq!(card.state, RemoteBotCardState::Waiting);
    assert_eq!(card.address, format!("{SITE}/mcp/{}", written(&code)));
    assert_eq!((card.kind.as_str(), card.question), ("grok", None));

    let ask = rig.ask(Some(&code));
    let Some(RemoteBotCardState::Asked { ask: shown }) = rig.stands() else {
        panic!("asked")
    };
    assert_eq!((shown.id.as_str(), shown.number.as_str()), (&*ask, "42"));
    assert_eq!(rig.became(&ask), Some(Became::Open));
    assert!(
        rig.registry.bots().is_empty(),
        "nothing is linked by asking"
    );

    let bot = rig.approve(&ask).expect("approved");
    let link = rig.registry.bots()[0].clone();
    assert_eq!((link.id.as_str(), link.kind.as_str()), (&*bot, "grok"));
    assert_eq!(link.name, "Grok Bot");
    assert_eq!(link.day_limit, Some(20), "Ghost's own number");
    let [state, yes] = &rig.frames()[..] else {
        panic!("the link, then the yes")
    };
    assert_eq!(named(state), (vec![bot.clone()], vec![code.clone()]));
    assert_eq!(state["state"]["ask"], json!(ask), "its page still waits");
    let (at, sealed) = (&yes["answer"]["at"], &yes["answer"]["sealed"]);
    assert_eq!(
        (at, &yes["answer"]["bot"]),
        (&json!(format!("c:{code}")), &json!(bot))
    );
    assert!(!yes.to_string().contains(&link.token_hash));
    assert!(sealed.as_str().is_some_and(|sealed| sealed.len() > 40));

    rig.taken(&ask, true, true);
    assert!(rig.frames().is_empty(), "the yes is not said again");
    let question = rig.state.became(&rig.registry, &ask).expect("known");
    assert_eq!(question.state, RemoteBotQuestionState::Approved);
    assert_eq!(question.bot.as_ref(), Some(&bot), "which link it gave");
    assert_eq!(
        rig.stands(),
        Some(RemoteBotCardState::Approved { bot: bot.clone() })
    );
    rig.hear(&json!({"used": {"bot": bot}}));
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Linked { bot }));
}

// ------------------------------------------------------------------------------- a no is a no

/// Before an approval: nothing is linked, a yes that comes after is an error, and the relay hears
/// the no before it hears that the address is let go.
#[test]
fn a_question_that_was_refused_takes_no_yes() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    rig.desk().refuse(&ask).expect("refused");
    assert_eq!(rig.stands(), REFUSED);
    let frames = rig.told();
    let [no, state] = &frames[..] else {
        panic!("the no, then what is so: {frames:?}")
    };
    assert!(answer(&ask, false)(no) && no["answer"]["why"].is_null());
    assert_eq!(named(state), (vec![], vec![]), "its address is let go");
    for _ in 0..2 {
        assert!(matches!(rig.approve(&ask), Err(No::Refused)));
        rig.desk().refuse(&ask).expect("and again");
    }
    assert!(rig.registry.bots().is_empty());
    assert_eq!(rig.became(&ask), Some(Became::Refused));
}

/// While the yes is on its way: the link goes at once, the no takes the place of the yes, and what
/// the relay says of the yes afterwards changes nothing.
#[test]
fn a_no_takes_the_place_of_a_yes_on_its_way() {
    for sent in [false, true] {
        let mut rig = Rig::new();
        let code = rig.card("grok");
        let ask = rig.ask(Some(&code));
        let bot = rig.approve(&ask).expect("approved");
        if sent {
            let frames = rig.told();
            assert!(frames.iter().any(answer(&ask, true)), "the yes went out");
        }
        rig.desk().refuse(&ask).expect("refused");
        assert!(!rig.registry.has(&bot), "gone at once");
        assert_eq!(rig.stands(), REFUSED);
        let frames = rig.frames();
        assert!(answer(&ask, false)(&frames[0]), "the no first");
        assert!(
            !frames.iter().any(answer(&ask, true)),
            "never the yes again"
        );
        assert_eq!(named(&frames[1]), (vec![], vec![]));
        assert_eq!(rig.became(&ask), Some(Became::Ending));
        assert!(rig.reason(&ask).contains("have not confirmed yet"));
        if sent {
            rig.taken(&ask, true, true);
        }
        assert_eq!(
            rig.became(&ask),
            Some(Became::Ending),
            "not what it waits for"
        );
        rig.taken(&ask, false, true);
        let number = frames[1]["state"]["n"].clone();
        rig.hear(&json!({ "heard": number }));
        assert_eq!(rig.became(&ask), Some(Became::Ended));
        rig.later(TAKEN_MS * 2);
        assert!(rig.registry.bots().is_empty() && rig.frames().is_empty());
    }
}

/// After the approval, once and twice, also when the bot has come already: its link is gone from
/// here at once, and it is over when the relay has heard so.
#[test]
fn a_no_after_the_approval_ends_the_link() {
    let mut rig = Rig::new();
    let (code, ask, bot) = rig.linked("grok");
    rig.hear(&json!({"used": {"bot": bot}}));
    rig.desk().refuse(&ask).expect("refused");
    assert!(rig.registry.bots().is_empty());
    assert_eq!(rig.stands(), REFUSED);
    let question = rig.state.became(&rig.registry, &ask).expect("known");
    assert_eq!(question.state, RemoteBotQuestionState::Ending);
    assert_eq!(question.bot.as_ref(), Some(&bot), "which link that was");
    rig.desk().refuse(&ask).expect("said again");
    assert!(matches!(rig.approve(&ask), Err(No::Refused)));
    let frames = rig.told();
    assert!(answer(&ask, false)(&frames[0]));
    assert_eq!(named(&frames[1]), (vec![], vec![]));
    assert_eq!(rig.became(&ask), Some(Became::Ended));
    rig.desk().refuse(&ask).expect("and once it is over");
    assert_eq!(rig.became(&ask), Some(Became::Ended));
    // Whoever has the address still finds nobody there.
    let late = rig.ask(Some(&code));
    assert_eq!(rig.became(&late), Some(Became::Refused));
}

/// Ghost was closed in between: what became of the question is known, and a no ends the link.
#[test]
fn a_no_after_a_restart_ends_the_link() {
    let mut rig = Rig::new();
    let (code, ask, bot) = rig.linked("grok");
    rig.restart();
    assert_eq!(rig.became(&ask), Some(Became::Approved));
    assert!(rig.registry.has(&bot));
    assert!(matches!(rig.approve(&ask), Err(No::Approved)));
    rig.desk().refuse(&ask).expect("refused");
    assert!(!rig.registry.has(&bot));
    let frames = rig.frames();
    assert!(answer(&ask, false)(&frames[0]), "its page is told too");
    assert_eq!(named(&frames[1]), (vec![], vec![]));
    // Closed again before the relay said that it heard: that is asked for once more.
    rig.restart();
    assert_eq!(rig.became(&ask), Some(Became::Ending));
    assert_eq!(rig.told().len(), 1);
    assert_eq!(rig.became(&ask), Some(Became::Ended));
    // And the address is as closed as before.
    let late = rig.ask(Some(&code));
    assert_eq!(rig.became(&late), Some(Became::Refused));
    assert!(matches!(rig.approve(&late), Err(No::Refused)));
}

/// The relay is away: the link is gone here at once, that is said as it is, and it is done when the
/// relay is back, without anybody asking again.
#[test]
fn a_no_while_the_relay_is_away_is_finished_when_it_is_back() {
    let mut rig = Rig::new();
    let (_, ask, bot) = rig.linked("grok");
    rig.desk().signs(None);
    rig.desk().refuse(&ask).expect("refused");
    assert!(!rig.registry.has(&bot));
    assert!(rig.frames().is_empty());
    assert!(rig.reason(&ask).contains("online again"));
    rig.later(60 * 60_000);
    assert!(rig.reason(&ask).contains("online again"), "it goes on");
    rig.registry.set_enabled(false).expect("off");
    assert!(rig.reason(&ask).contains("remote access is on again"));
    rig.registry.set_enabled(true).expect("on");
    rig.desk().signs(Some(true));
    assert!(rig.reason(&ask).contains("not confirmed yet"));
    let frames = rig.told();
    assert_eq!(named(frames.last().expect("a state")), (vec![], vec![]));
    assert_eq!(rig.became(&ask), Some(Became::Ended));
}

/// What cannot be saved is an error that says so. The link is gone from this run all the same, the
/// question is not called over while a restart would bring the link back, and saving is tried again.
#[test]
fn a_no_that_cannot_be_saved_says_so_and_is_tried_again() {
    let mut rig = Rig::new();
    let (_, ask, bot) = rig.linked("grok");
    rig.disk(false);
    for _ in 0..2 {
        let refused = rig.desk().refuse(&ask).expect_err("not saved");
        assert!(
            refused.to_string().contains("could not be saved"),
            "{refused}"
        );
        assert!(!rig.registry.has(&bot), "it works no more");
        assert_eq!(
            rig.stands(),
            Some(RemoteBotCardState::Approved { bot: bot.clone() }),
            "not done"
        );
    }
    assert_eq!(named(rig.told().last().expect("a state")), (vec![], vec![]));
    assert!(rig.reason(&ask).contains("tries again by itself"));
    rig.disk(true);
    rig.later(AGAIN_MS);
    assert_eq!(rig.became(&ask), Some(Became::Ended));
    assert_eq!(rig.stands(), REFUSED);
    rig.restart();
    assert!(!rig.registry.has(&bot), "and stays gone");
}

/// A link whose bot signed in again: a no to either of its questions ends it, because the one before
/// cannot be put back. The keys it had ended with the renewal.
#[test]
fn a_no_ends_a_renewed_link_whichever_question_it_is_for() {
    for first in [true, false] {
        let mut rig = Rig::new();
        let (code, made, bot) = rig.linked("grok");
        let hash = rig.registry.bots()[0].token_hash.clone();
        rig.desk().close("closed");
        let again = rig.ask(Some(&code));
        let card = rig.state.shown(&rig.registry, SITE).expect("its own card");
        assert_eq!(card.renews.as_ref(), Some(&bot));
        assert_eq!(rig.approve(&again).expect("approved"), bot, "the same link");
        rig.told();
        rig.taken(&again, true, true);
        assert_eq!(rig.registry.bots().len(), 1);
        assert_ne!(rig.registry.bots()[0].token_hash, hash, "a new token");
        rig.desk()
            .refuse(if first { &made } else { &again })
            .expect("refused");
        assert!(rig.registry.bots().is_empty());
        rig.told();
        assert_eq!(rig.became(&made), Some(Became::Ended));
        assert_eq!(rig.became(&again), Some(Became::Ended));
    }
}

/// A no at the address of a link ends the address and not the link: its bot stays signed in, and
/// nobody asks there again.
#[test]
fn a_no_at_a_links_address_closes_the_address() {
    let mut rig = Rig::new();
    let (code, made, bot) = rig.linked("grok");
    rig.desk().close("closed");
    let again = rig.ask(Some(&code));
    rig.desk().refuse(&again).expect("refused");
    assert!(rig.registry.has(&bot));
    assert_eq!(rig.became(&made), Some(Became::Approved));
    let frames = rig.told();
    assert_eq!(named(frames.last().expect("a state")), (vec![bot], vec![]));
    let late = rig.ask(Some(&code));
    assert_eq!(rig.became(&late), Some(Became::Refused));
    rig.restart();
    let late = rig.ask(Some(&code));
    assert_eq!(
        rig.became(&late),
        Some(Became::Refused),
        "also after a restart"
    );
}

/// A second question at the same address: the newer one is on the screen, and a no to either of them
/// closes the address for both and for whoever comes after.
#[test]
fn a_no_closes_the_address_for_every_question_at_it() {
    for first in [true, false] {
        let mut rig = Rig::new();
        let code = rig.card("grok");
        let one = rig.ask(Some(&code));
        let two = rig.ask(Some(&code));
        assert_eq!(rig.became(&one), Some(Became::Expired), "replaced");
        assert!(
            matches!(rig.approve(&one), Err(No::Over)),
            "not the one shown"
        );
        rig.desk()
            .refuse(if first { &one } else { &two })
            .expect("refused");
        assert_eq!(rig.stands(), REFUSED);
        assert_eq!(rig.became(&two), Some(Became::Refused));
        assert!(matches!(rig.approve(&two), Err(No::Refused)));
        let frames = rig.told();
        assert!(frames.iter().any(answer(&two, false)), "its page is told");
        // The same program tries once more: that is refused by itself, and never shown.
        let three = rig.ask(Some(&code));
        assert_eq!(rig.stands(), REFUSED);
        assert_eq!(rig.became(&three), Some(Became::Refused));
        assert!(rig.frames().iter().any(answer(&three, false)));
        assert!(rig.registry.bots().is_empty());
    }
}

/// A late no to a question that was replaced leaves the link another one gave, and closes its
/// address.
#[test]
fn a_late_no_to_a_replaced_question_leaves_the_link_of_the_newer_one() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let one = rig.ask(Some(&code));
    let two = rig.ask(Some(&code));
    let bot = rig.approve(&two).expect("approved");
    rig.told();
    rig.taken(&two, true, true);
    rig.desk().refuse(&one).expect("refused");
    assert!(rig.registry.has(&bot));
    assert_eq!(
        rig.stands(),
        Some(RemoteBotCardState::Approved { bot: bot.clone() })
    );
    let frames = rig.told();
    assert_eq!(named(frames.last().expect("a state")), (vec![bot], vec![]));
}

/// A no to what this computer does not know is remembered, so its question is refused when it comes.
/// What is no id is an error.
#[test]
fn a_no_that_comes_before_its_question_holds() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let id = "ask-to-come-0001";
    rig.desk().refuse(id).expect("remembered");
    assert_eq!(rig.became(id), Some(Became::Refused));
    rig.told();
    rig.ask_with(id, Some(&code), "Grok Bot", "grok.com", true);
    assert_eq!(
        rig.stands(),
        Some(RemoteBotCardState::Waiting),
        "never shown"
    );
    assert!(rig.frames().iter().any(answer(id, false)));
    for id in ["", "short", "sixteen letters!", "seventeen-letters"] {
        assert!(matches!(rig.desk().refuse(id), Err(No::Unknown)), "{id}");
        assert!(matches!(rig.approve(id), Err(No::Unknown)), "{id}");
    }
}

// ------------------------------------------------------------------------ a yes is for one question

/// A yes is taken for the question on the screen, while it is open, and once.
#[test]
fn a_yes_is_for_the_question_on_the_screen_and_only_once() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    assert!(matches!(rig.approve("ask9999999999999"), Err(No::Unknown)));
    let ask = rig.ask(Some(&code));
    let bot = rig.approve(&ask).expect("approved");
    assert!(matches!(rig.approve(&ask), Err(No::Approved)));
    assert_eq!(rig.registry.bots().len(), 1);
    // Another card, and a question on it: the older id stands for nothing there.
    let code = rig.card("muse");
    let other = rig.ask_as(Some(&code), "Muse", "muse.ai", true);
    assert!(matches!(rig.approve(&ask), Err(No::Approved)));
    assert_eq!(rig.became(&other), Some(Became::Open));
    assert_eq!(rig.registry.bots().len(), 1);
    assert!(rig.registry.has(&bot));
}

/// Two minutes are two minutes, also when the relay is silent and nothing here looked at the time.
#[test]
fn a_yes_after_its_time_is_an_error() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    rig.now += ASK_MS;
    assert!(matches!(rig.approve(&ask), Err(No::Over)));
    assert_eq!(rig.became(&ask), Some(Became::Expired));
    assert_eq!(
        rig.stands(),
        Some(RemoteBotCardState::Waiting),
        "its address lives"
    );
    // The relay cannot make a question last longer.
    let long = "ask-that-is-long";
    let asked = json!({
        "id": long, "at": format!("c:{code}"), "code": code, "number": "11", "name": "", "site": "",
        "proven": false, "by_code": true, "key": crypto::encode(&[1u8; KEY_BYTES]),
        "ms": ASK_MS * 100,
    });
    rig.hear(&json!({ "ask": asked }));
    rig.now += ASK_MS;
    assert!(matches!(rig.approve(long), Err(No::Over)));
    assert!(rig.registry.bots().is_empty());
}

/// Nobody waits any more: the page was closed, or another computer of the account answered.
#[test]
fn a_question_nobody_waits_on_takes_no_yes() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    rig.hear(&json!({"gone": {"ask": ask}}));
    assert!(matches!(rig.approve(&ask), Err(No::Over)));
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Waiting));
    // One that was approved here is not undone by it.
    let ask = rig.ask(Some(&code));
    let bot = rig.approve(&ask).expect("approved");
    rig.hear(&json!({"gone": {"ask": ask}}));
    assert_eq!(rig.became(&ask), Some(Became::Approved));
    assert!(rig.registry.has(&bot));
}

/// Another workspace, another card, or closing it ends the question at once, and its page is told
/// which.
#[test]
fn a_question_goes_with_its_card() {
    for (close, why) in [("closed", "closed"), ("elsewhere", "elsewhere")] {
        let mut rig = Rig::new();
        let code = rig.card("grok");
        let ask = rig.ask(Some(&code));
        rig.desk().close(close);
        rig.registry.set_scope("other");
        assert!(rig.state.card().is_none());
        assert!(matches!(rig.approve(&ask), Err(No::Over)));
        let frames = rig.told();
        assert_eq!(frames[0]["answer"]["why"], json!(why));
        assert_eq!(named(&frames[1]), (vec![], vec![]), "let go at once");
        assert!(rig.registry.bots().is_empty());
    }
    let mut rig = Rig::new();
    let first = rig.card("grok");
    let ask = rig.ask(Some(&first));
    let second = rig.card("muse");
    assert_ne!(first, second);
    assert!(matches!(rig.approve(&ask), Err(No::Over)));
    let late = rig.ask(Some(&first));
    assert_eq!(
        rig.became(&late),
        None,
        "nobody is asked at the address before"
    );
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Waiting));
}

/// With remote access off or no workspace open there is no card, and no yes.
#[test]
fn no_card_and_no_yes_without_remote_access_or_a_workspace() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    rig.registry.set_enabled(false).expect("off");
    assert!(matches!(rig.approve(&ask), Err(No::Off)));
    assert!(matches!(rig.desk().open("grok"), Err(No::Off)));
    let rights = RemoteBotRights::default();
    assert!(matches!(
        rig.desk().make("grok", &rights, None),
        Err(No::Off)
    ));
    // A no is taken all the same.
    rig.desk().refuse(&ask).expect("refused");
    assert_eq!(rig.became(&ask), Some(Became::Refused));
    rig.registry.set_enabled(true).expect("on");
    rig.registry.set_scope("");
    let none = |no| {
        matches!(
            no,
            No::Registry(crate::registry::RegistryError::NoWorkspace)
        )
    };
    assert!(none(rig.desk().open("grok").expect_err("no workspace")));
    assert!(none(
        rig.desk().make("grok", &rights, None).expect_err("none")
    ));
    let ask = rig.ask(None);
    assert_eq!(rig.became(&ask), None, "nobody to ask");
    let said = |frame: &Value| frame["answer"]["why"] == json!("elsewhere");
    assert!(rig.frames().iter().any(said));
}

// -------------------------------------------------------------------------- a yes that gave nothing

/// The relay had stopped waiting, or never heard the yes in time: nothing is linked, and the card
/// says so.
#[test]
fn a_yes_that_reached_nobody_leaves_no_link() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    let bot = rig.approve(&ask).expect("approved");
    rig.told();
    rig.taken(&ask, true, false);
    assert!(!rig.registry.has(&bot));
    let Some(RemoteBotCardState::Failed { reason }) = rig.stands() else {
        panic!("failed: {:?}", rig.stands())
    };
    assert!(reason.contains("nothing was linked"));
    rig.told();
    assert_eq!(rig.became(&ask), Some(Became::Ended));

    // Without a relay to say it to.
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    rig.desk().signs(None);
    let bot = rig.approve(&ask).expect("approved");
    rig.later(ASK_MS);
    assert!(rig.registry.has(&bot), "it may still come back");
    rig.later(LATE_MS);
    assert!(!rig.registry.has(&bot));
    assert!(matches!(
        rig.stands(),
        Some(RemoteBotCardState::Failed { .. })
    ));
}

/// The socket broke after the yes went out: whether it was taken is asked again, for as long as the
/// relay knows.
#[test]
fn a_yes_the_relay_may_have_taken_is_asked_after() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    let bot = rig.approve(&ask).expect("approved");
    rig.told();
    rig.desk().signs(None);
    rig.later(ASK_MS + LATE_MS);
    assert!(rig.registry.has(&bot));
    rig.desk().signs(Some(true));
    let frames = rig.told();
    assert_eq!(frames[0]["state"]["ask"], json!(ask), "its page is kept");
    assert!(answer(&ask, true)(&frames[1]), "after what is so");
    rig.taken(&ask, true, true);
    rig.later(TAKEN_MS * 2);
    assert!(rig.registry.has(&bot), "it holds");
}

/// Ghost was closed before the relay had said that it took the yes. That went with the run that said
/// it, so nothing may be left of it. A link that was there before stays, and its bot signs in again.
#[test]
fn a_yes_that_was_not_confirmed_ends_with_the_run() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    let bot = rig.approve(&ask).expect("approved");
    rig.restart();
    assert!(!rig.registry.has(&bot));
    rig.told();
    assert_eq!(rig.became(&ask), Some(Became::Ended));

    let (code, _, bot) = rig.linked("grok");
    rig.desk().close("closed");
    let again = rig.ask(Some(&code));
    rig.approve(&again).expect("approved");
    rig.restart();
    let link = rig.registry.bots()[0].clone();
    assert_eq!(link.id, bot);
    assert!(link.out().is_some(), "it has to sign in again");
    assert_eq!(rig.became(&again), Some(Became::Ended));

    // One that waited for its answer is over, and its address too.
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    rig.restart();
    assert_eq!(rig.became(&ask), Some(Became::Expired));
    assert!(matches!(rig.approve(&ask), Err(No::Over)));
    let frames = rig.told();
    assert_eq!(frames[0]["state"]["ask"], Value::Null, "its page hears it");
    assert_eq!(named(&frames[0]), (vec![], vec![]));
}

/// Approved, and the bot never fetched its keys: the link goes, unless it was there before or the
/// bot has come.
#[test]
fn a_link_nobody_came_for_goes() {
    let mut rig = Rig::new();
    let (code, ask, bot) = rig.linked("grok");
    rig.hear(&json!({"unused": {"ask": ask, "bot": bot}}));
    assert!(!rig.registry.has(&bot));
    assert!(matches!(
        rig.stands(),
        Some(RemoteBotCardState::Failed { .. })
    ));
    assert!(rig.registry.link_at(&code).is_none());

    let (code, ask, bot) = rig.linked("grok");
    let token = rig.registry.renew_bot(&bot, rig.now).expect("saved");
    let token = token.expect("there").token;
    let now = rig.now;
    assert!(rig.registry.verify_bot(&bot, &token, now), "its first call");
    rig.hear(&json!({"unused": {"ask": ask, "bot": bot}}));
    assert!(rig.registry.has(&bot), "it came");

    rig.desk().close("closed");
    let again = rig.ask(Some(&code));
    rig.approve(&again).expect("approved");
    rig.told();
    rig.taken(&again, true, true);
    rig.hear(&json!({"unused": {"ask": again, "bot": bot}}));
    let link = rig.registry.bots()[0].clone();
    assert_eq!(link.id, bot, "it was there before");
    let out = link.out().expect("signed out");
    assert!(out.why.sentence().contains("did not finish"));
    let Some(RemoteBotCardState::Failed { reason }) = rig.stands() else {
        panic!("failed")
    };
    assert!(!reason.contains("nothing was linked"), "{reason}");
}

// ------------------------------------------------------------------------------- whose address it is

/// The relay says that another computer has the address: another is drawn, a few times and no more.
#[test]
fn another_address_is_drawn_when_one_is_taken() {
    let mut rig = Rig::new();
    rig.desk().open("grok").expect("opened");
    let mut seen = vec![rig.code()];
    for _ in 1..DRAWS {
        let code = seen.last().expect("one").clone();
        rig.hear(&json!({"card": {"code": code, "ok": false}}));
        assert_eq!(rig.stands(), Some(RemoteBotCardState::Opening));
        let state = rig.told();
        assert_eq!(
            named(&state[0]).1,
            vec![rig.code()],
            "the relay hears the new one"
        );
        seen.push(rig.code());
        // What it says of the one before is over.
        rig.hear(&json!({"card": {"code": code, "ok": true}}));
        assert_eq!(rig.stands(), Some(RemoteBotCardState::Opening));
    }
    seen.dedup();
    assert_eq!(seen.len(), DRAWS as usize);
    let last = rig.code();
    rig.hear(&json!({"card": {"code": last, "ok": false}}));
    assert!(matches!(
        rig.stands(),
        Some(RemoteBotCardState::Failed { .. })
    ));
    assert_eq!(named(&rig.told()[0]).1, Vec::<String>::new());
}

/// Every way to have no address says why, and none of them waits for ever.
#[test]
fn a_card_without_an_address_says_why() {
    let failed = |rig: &Rig| match rig.stands() {
        Some(RemoteBotCardState::Failed { reason }) => reason,
        other => panic!("{other:?}"),
    };
    // A relay from before this: it is told nothing it would not know.
    let mut rig = Rig::new();
    rig.desk().signs(Some(false));
    rig.desk().open("grok").expect("opened");
    assert!(failed(&rig).contains("do not sign bots in yet"));
    assert!(rig.frames().is_empty());
    rig.desk().signs(None);
    rig.desk().open("grok").expect("opened");
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Opening));
    assert!(
        rig.frames().is_empty(),
        "nothing before the relay said what it is"
    );
    rig.desk().signs(Some(false));
    assert!(failed(&rig).contains("do not sign bots in yet"));
    // No way there, and one that says nothing.
    rig.desk().signs(None);
    rig.desk().open("grok").expect("opened");
    rig.desk().offline("The relay could not be reached.");
    assert_eq!(failed(&rig), "The relay could not be reached.");
    rig.desk().open("grok").expect("opened");
    let wakes = rig.state.next().expect("it wakes by itself");
    assert_eq!(wakes, rig.now + OPENING_MS);
    rig.later(OPENING_MS);
    assert!(failed(&rig).contains("did not answer in time"));
    // A card that has its address is not failed by a connection that breaks.
    let mut rig = Rig::new();
    rig.card("grok");
    rig.desk().signs(None);
    rig.desk().offline("The relay could not be reached.");
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Waiting));
}

/// Ten minutes, and what is on the card then is still answered. After that the address is let go, and
/// the card itself goes a while later.
#[test]
fn a_card_lives_ten_minutes() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    rig.later(CARD_MS - 1000);
    let ask = rig.ask(Some(&code));
    rig.later(60_000);
    assert!(matches!(
        rig.stands(),
        Some(RemoteBotCardState::Asked { .. })
    ));
    assert!(
        rig.frames().is_empty(),
        "its address stays while it is asked"
    );
    rig.desk().signs(Some(true));
    let state = rig.told();
    assert_eq!(state[0]["state"]["card"], json!({"code": code, "ms": 1}));
    assert_eq!(state[0]["state"]["ask"], json!(ask));
    rig.later(60_000);
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Expired));
    assert_eq!(rig.became(&ask), Some(Became::Expired));
    assert_eq!(named(&rig.told()[0]).1, Vec::<String>::new());
    rig.later(SETTLED_MS);
    assert_eq!(rig.stands(), None);
    assert_eq!(rig.state.next(), None, "nothing is waited for");

    let mut rig = Rig::new();
    rig.card("grok");
    assert_eq!(rig.state.next(), Some(rig.now + CARD_MS));
    rig.later(CARD_MS);
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Expired));
}

/// A question at the address of a link of another workspace is not shown and not refused: its page
/// says where to go. One at a link's address never comes over a card for another bot.
#[test]
fn a_question_is_shown_only_where_it_belongs() {
    let mut rig = Rig::new();
    let (code, _, bot) = rig.linked("grok");
    rig.desk().close("elsewhere");
    rig.registry.set_scope("other");
    let ask = rig.ask(Some(&code));
    assert_eq!(rig.became(&ask), None);
    let frames = rig.told();
    assert_eq!(frames[0]["answer"]["why"], json!("elsewhere"));
    assert!(rig.registry.bots().is_empty(), "not shown here");
    rig.registry.set_scope("local");
    let own = rig.card("muse");
    let ask = rig.ask(Some(&code));
    assert_eq!(rig.became(&ask), None);
    assert!(
        rig.told()
            .iter()
            .any(|frame| frame["answer"]["why"] == json!("closed"))
    );
    assert_eq!(rig.code(), own);
    // At an address nobody has.
    let ask = rig.ask(Some("zzzzzzzz"));
    assert_eq!(rig.became(&ask), None);
    rig.desk().close("closed");
    let ask = rig.ask(Some(&code));
    assert_eq!(rig.became(&ask), Some(Became::Open));
    let card = rig.state.shown(&rig.registry, SITE).expect("card");
    assert_eq!((card.renews, card.kind.as_str()), (Some(bot), "grok"));
    assert_eq!(
        rig.state.up(&rig.registry).expect("up").renews.as_deref(),
        Some("Grok Bot")
    );
}

/// Its person signed in with their account at the address everybody has. The link has no address of
/// its own then, whatever card was open.
#[test]
fn a_question_by_account_is_shown_too() {
    let mut rig = Rig::new();
    let ask = rig.ask(None);
    let card = rig.state.shown(&rig.registry, SITE).expect("card");
    assert_eq!(
        (card.address, card.code.as_str()),
        (format!("{SITE}/mcp"), "")
    );
    assert_eq!(card.kind, "grok", "by where its answer goes");
    let bot = rig.approve(&ask).expect("approved");
    let state = rig.told();
    assert_eq!(named(&state[0]), (vec![bot], vec![]));

    let code = rig.card("muse");
    let ask = rig.ask(None);
    assert_eq!(rig.code(), code, "on the card that is open");
    rig.later(ASK_MS);
    assert_eq!(rig.became(&ask), Some(Became::Expired));
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Waiting));
    let ask = rig.ask(None);
    let bot = rig.approve(&ask).expect("approved");
    let link = rig.registry.bots().into_iter().find(|link| link.id == bot);
    assert_eq!(
        link.expect("link").kind,
        "grok",
        "who came, and not who was expected"
    );
    assert!(rig.registry.link_at(&code).is_none());
    assert_eq!(named(&rig.told()[0]).1, Vec::<String>::new());
}

/// A question that came before the relay had said whose the card's address is.
#[test]
fn a_question_by_account_does_not_open_the_card() {
    let mut rig = Rig::new();
    rig.desk().open("grok").expect("opened");
    let code = rig.code();
    rig.told();
    let ask = rig.ask(None);
    rig.hear(&json!({"gone": {"ask": ask}}));
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Opening));
    assert_eq!(
        named(&rig.told()[0]).1,
        vec![code.clone()],
        "it is asked again"
    );
    rig.hear(&json!({"card": {"code": code, "ok": true}}));
    assert_eq!(rig.stands(), Some(RemoteBotCardState::Waiting));
}

// ---------------------------------------------------------------------------------- what it may do

fn everything() -> RemoteBotRights {
    RemoteBotRights {
        read_only: false,
        full: true,
        ship: true,
        ship_unasked: true,
        approve: true,
        forms: true,
        full_access: true,
        projects: Some(vec!["p1".into(), "p1".into(), String::new(), "p2".into()]),
        day_limit: Some(5000),
        ..Default::default()
    }
}

/// The person's choice is what the link may do, made coherent. From a paired device it is the usual
/// and nothing else, and for a link that was there already never more than it had.
#[test]
fn rights_are_the_persons_and_never_a_devices() {
    let mut rig = Rig::new();
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    let bot = rig
        .desk()
        .approve(&ask, Some(&everything()), None, None)
        .expect("approved");
    let link = rig.registry.bots()[0].clone();
    assert!(link.full && link.ship && link.ship_unasked && link.approve);
    assert!(link.forms && link.full_access);
    assert_eq!(link.projects, Some(vec!["p1".into(), "p2".into()]));
    assert_eq!(link.day_limit, Some(999));

    // Its bot signs in again and somebody says yes on the phone.
    rig.told();
    rig.taken(&ask, true, true);
    rig.desk().close("closed");
    let again = rig.ask(Some(&code));
    let on = Some("iPhone".to_owned());
    rig.desk()
        .approve(&again, None, None, on.clone())
        .expect("approved");
    let link = rig.registry.bots()[0].clone();
    assert_eq!(link.id, bot);
    let wide = [
        link.full,
        link.ship,
        link.ship_unasked,
        link.approve,
        link.forms,
        link.full_access,
    ];
    assert_eq!(
        wide, [false; 6],
        "nothing of what it had is given on a phone"
    );
    assert_eq!(
        link.projects,
        Some(vec!["p1".into(), "p2".into()]),
        "nor more projects"
    );
    assert_eq!(link.signin.as_ref().expect("signed in").on, on);

    // One that only read goes on reading only.
    let code = rig.card("muse");
    let ask = rig.ask_as(Some(&code), "Muse", "muse.ai", true);
    let reads = RemoteBotRights {
        read_only: true,
        full: true,
        day_limit: Some(0),
        ..Default::default()
    };
    let bot = rig
        .desk()
        .approve(&ask, Some(&reads), None, None)
        .expect("approved");
    let of = |rig: &Rig| {
        let links = rig.registry.bots();
        links
            .into_iter()
            .find(|link| link.id == bot)
            .cloned()
            .expect("link")
    };
    assert!(
        of(&rig).read_only && !of(&rig).full,
        "reading only beats the rest"
    );
    assert_eq!(of(&rig).day_limit, None, "no limit");
    rig.told();
    rig.taken(&ask, true, true);
    rig.desk().close("closed");
    let again = rig.ask_as(Some(&code), "Muse", "muse.ai", true);
    rig.desk()
        .approve(&again, None, None, on.clone())
        .expect("approved");
    assert!(of(&rig).read_only && of(&rig).day_limit.is_none());

    // And a new one on a phone has the usual.
    let code = rig.card("poke");
    let ask = rig.ask_as(Some(&code), "Poke", "poke.com", true);
    let bot = rig.desk().approve(&ask, None, None, on).expect("approved");
    let links = rig.registry.bots();
    let link = links.into_iter().find(|link| link.id == bot).expect("link");
    assert!(!link.full && !link.read_only && link.day_limit == Some(20) && link.projects.is_none());
}

/// The link it takes the place of goes, and only once the new one is there: never another
/// workspace's, never an automation, and at sixteen links it makes the room.
#[test]
fn the_link_it_replaces_goes() {
    let mut rig = Rig::new();
    let (_, old, before) = rig.linked("grok");
    let code = rig.card("grok");
    let ask = rig.ask(Some(&code));
    let hook = crate::registry::Hook {
        made_by: None,
        project: "p1".into(),
        instruction: "Do it".into(),
        starts: Vec::new(),
        last_error: None,
    };
    let now = rig.now;
    let hook = rig
        .registry
        .add_hook("CI", hook, now)
        .expect("automation")
        .id;
    let bot = rig
        .desk()
        .approve(&ask, Some(&RemoteBotRights::default()), Some(&before), None)
        .expect("approved");
    assert!(rig.registry.has(&bot) && !rig.registry.has(&before));
    rig.told();
    assert_eq!(
        rig.became(&old),
        Some(Became::Ended),
        "its question is over"
    );
    rig.taken(&ask, true, true);
    for keeps in [hook.as_str(), "nobody", bot.as_str()] {
        rig.desk().close("closed");
        let again = rig.ask(Some(&code));
        rig.desk()
            .approve(&again, Some(&RemoteBotRights::default()), Some(keeps), None)
            .expect("approved");
        assert!(rig.registry.has(&bot) && rig.registry.has(&hook), "{keeps}");
    }
    let mut last = String::new();
    while rig.registry.bots().len() < crate::registry::MAX_BOTS {
        let now = rig.now;
        last = rig
            .registry
            .add_bot("Other", crate::bot::Rights::CHATS, now)
            .expect("room")
            .id;
    }
    let code = rig.card("muse");
    let ask = rig.ask_as(Some(&code), "Muse", "muse.ai", true);
    let full = rig.approve(&ask).expect_err("no room");
    assert!(full.to_string().contains("Remove one first"), "{full}");
    assert_eq!(
        rig.became(&ask),
        Some(Became::Open),
        "it can still be answered"
    );
    rig.desk()
        .approve(&ask, Some(&RemoteBotRights::default()), Some(&last), None)
        .expect("in its place");
    assert_eq!(rig.registry.bots().len(), crate::registry::MAX_BOTS);
    assert!(!rig.registry.has(&last));
}

/// A link that was made here has no question: the card shows it, and its first call is seen.
#[test]
fn a_link_made_here_is_on_the_card() {
    let mut rig = Rig::new();
    let made = rig
        .desk()
        .make("hermes", &RemoteBotRights::default(), None)
        .expect("made");
    let link = rig.registry.bots()[0].clone();
    assert_eq!(
        (link.name.as_str(), link.kind.as_str()),
        ("Hermes", "hermes")
    );
    assert!(link.client.is_none() && link.signin.is_none());
    let card = rig.state.shown(&rig.registry, SITE).expect("card");
    assert_eq!((card.address.as_str(), card.code.as_str()), ("", ""));
    assert_eq!(
        card.state,
        RemoteBotCardState::Approved {
            bot: made.id.clone()
        }
    );
    rig.desk().came(&made.id);
    assert_eq!(
        rig.stands(),
        Some(RemoteBotCardState::Linked {
            bot: made.id.clone()
        })
    );
    let now = rig.now;
    assert!(rig.registry.verify_bot(&made.id, &made.token, now));
    // Removed by hand while the card stands there.
    assert!(rig.registry.remove_bot(&made.id).expect("removed"));
    rig.desk().tick();
    assert_eq!(rig.stands(), None);
}

/// The person gave a link that signed in a new address with a key: nobody signs in for it any more.
#[test]
fn a_link_that_takes_a_key_has_no_sign_in() {
    let mut rig = Rig::new();
    let (code, ask, bot) = rig.linked("grok");
    rig.registry.takes_a_key(&bot);
    assert_eq!(named(&rig.told()[0]), (vec![bot.clone()], vec![]));
    let late = rig.ask(Some(&code));
    assert_eq!(rig.became(&late), None);
    // A no still ends it.
    rig.desk().refuse(&ask).expect("refused");
    assert!(!rig.registry.has(&bot));
}

// ------------------------------------------------------------------------------ a bot that is out

/// The relay ended a bot's keys: the link stays and says why, until its bot was let in again.
#[test]
fn a_bot_that_was_signed_out_signs_in_again() {
    let mut rig = Rig::new();
    let (code, _, bot) = rig.linked("grok");
    for (why, words) in [
        ("copied", "used again"),
        ("twice", "used twice"),
        ("forgotten", "removed from its Ghost account"),
        ("a newer word", "removed from its Ghost account"),
    ] {
        rig.hear(&json!({"ended": {"bot": bot, "why": why}}));
        let link = rig.registry.bots()[0].clone();
        let out = link.out().expect("out");
        assert!(out.why.sentence().contains(words), "{why}");
    }
    rig.restart();
    assert!(rig.registry.bots()[0].out().is_some(), "remembered");
    rig.now += 1;
    let again = rig.ask(Some(&code));
    rig.approve(&again).expect("approved");
    assert!(rig.registry.bots()[0].out().is_none(), "good again");
    rig.hear(&json!({"ended": {"bot": "aaaaaaaaaaa", "why": "copied"}}));
}

// ------------------------------------------------------------------------------- what a bot is called

fn client(name: &str, site: &str, proven: bool) -> BotClient {
    BotClient {
        name: name.into(),
        site: site.into(),
        proven,
    }
}

/// A link goes by where its bot's answers go, and never by a name it gave itself that is another
/// bot's.
#[test]
fn a_link_is_called_by_what_is_known_of_its_bot() {
    let named = |card: &str, name: &str, site: &str, proven: bool| {
        let (kind, name) = called(card, &client(name, site, proven));
        format!("{kind}: {name}")
    };
    assert_eq!(named("grok", "x", "grok.com", true), "grok: Grok Bot");
    assert_eq!(named("", "x", "accounts.x.ai:443", true), "grok: Grok Bot");
    assert_eq!(
        named("muse", "Grok Bot", "grok.com", true),
        "grok: Grok Bot"
    );
    assert_eq!(named("grok", "Bot", "grok.com", false), "grok: Bot");
    assert_eq!(named("grok", "", "grok.com", false), "grok: grok.com");
    // Whoever only says so is called by its address.
    for name in ["Grok Bot", "grokbot", "GROK-BOT", "The real Grok Bot"] {
        assert_eq!(named("grok", name, "evil.example", true), ": evil.example");
    }
    assert_eq!(named("grok", "Muse", "grok.com", false), "grok: grok.com");
    assert_eq!(named("grok", "x", "notgrok.com", true), ": x");
    assert_eq!(named("grok", "x", "grok.com.evil.example", true), ": x");
    // Hermes and OpenClaw run where their person put them.
    assert_eq!(
        named("hermes", "Hermes Agent", "bots.example", false),
        "hermes: bots.example"
    );
    assert_eq!(named("hermes", "My helper", "", false), "hermes: My helper");
    assert_eq!(named("hermes", "", "", false), "hermes: Hermes");
    assert_eq!(named("", "", "", false), ": Bot");
    assert_eq!(named("a-newer-one", "x", "", false), "a-newer-one: x");
    let long = format!("{}.example", "a".repeat(80));
    let (_, name) = called("", &client("", &long, false));
    assert!(
        name.chars().count() == MAX_NAME && name.ends_with(".example"),
        "{name}"
    );
}

/// A bot that signs in again keeps the name its link has; another program at the same address does
/// not get it.
#[test]
fn a_renewed_link_is_called_after_who_signed_in() {
    let mut rig = Rig::new();
    let (code, _, bot) = rig.linked("grok");
    rig.desk().close("closed");
    let other = rig.ask_as(Some(&code), "Helper", "evil.example", true);
    rig.approve(&other).expect("approved");
    let link = rig.registry.bots()[0].clone();
    assert_eq!(link.id, bot);
    assert_eq!((link.name.as_str(), link.kind.as_str()), ("Helper", ""));
    assert_eq!(link.client.expect("client").site, "evil.example");
}

// ----------------------------------------------------------------------------------- what is read

/// A code is eight characters of thirty-one, every one of them comes, and a card's address is made
/// of nothing else.
#[test]
fn codes_are_drawn_from_all_their_letters() {
    let mut seen = std::collections::BTreeSet::new();
    for _ in 0..200 {
        let code = draw_code().expect("random");
        assert!(code_ok(&code), "{code}");
        seen.extend(code.bytes());
    }
    assert_eq!(seen.len(), LETTERS.len());
    assert_eq!(written("k7m29qd4"), "k7m2-9qd4");
    for no in [
        "",
        "k7m29qd",
        "k7m29qd44",
        "K7M29QD4",
        "k7m2-9qd",
        "k7m29qd1",
        "k7m29qdo",
    ] {
        assert!(!code_ok(no), "{no}");
    }
    for kind in ["", "grok", "command", "a-newer_one2"] {
        assert!(kind_ok(kind), "{kind}");
    }
    for kind in ["Grok", "a b", "a\"b", &"a".repeat(33)] {
        assert!(!kind_ok(kind), "{kind}");
    }
}

/// What is not well formed is not read, and says nothing.
#[test]
fn only_what_is_well_formed_is_read() {
    let good = json!({
        "id": "ask0000000000001", "at": "c:k7m29qd4", "code": "k7m29qd4", "number": "42",
        "name": "Grok", "site": "grok.com", "proven": true, "by_code": false,
        "key": crypto::encode(&[7u8; KEY_BYTES]), "ms": 1000,
    });
    let asked = |ask: &Value| match read(&json!({ "ask": ask }).to_string(), 5) {
        Some(Word::Ask(ask)) => Some(*ask),
        None => None,
        other => panic!("{other:?}"),
    };
    let ask = asked(&good).expect("read");
    assert_eq!((ask.asked_at, ask.until), (5, 1005));
    assert!(
        !format!("{ask:?}").contains("BwcH"),
        "its key is not written anywhere"
    );
    for (name, value) in [
        ("id", json!("short")),
        ("id", json!("ask00000000000\"1")),
        ("at", json!("w:aaaaaaaaaa")),
        ("at", json!("c:")),
        ("code", json!("k7m2-9qd4")),
        ("code", json!(4)),
        ("number", json!("7")),
        ("number", json!("042")),
        ("number", json!(42)),
        ("site", json!("grok.com/evil")),
        ("site", json!("Grok.com")),
        ("site", json!("a b")),
        ("key", json!("short")),
        ("ms", json!("soon")),
    ] {
        let mut bad = good.clone();
        bad[name] = value.clone();
        assert!(asked(&bad).is_none(), "{name}: {value}");
    }
    // Nobody is proven by a code, nor without an address.
    for (name, value) in [("by_code", json!(true)), ("site", json!(""))] {
        let mut ask = good.clone();
        ask[name] = value;
        assert!(!asked(&ask).expect("read").client.proven, "{name}");
    }
    let mut named = good.clone();
    named["name"] = json!("Gr\u{202e}ok\n\u{200b}Bot \u{7}  now");
    assert_eq!(asked(&named).expect("read").client.name, "Grok Bot now");
    named["name"] = json!("x".repeat(500));
    assert_eq!(
        asked(&named).expect("read").client.name.chars().count(),
        MAX_NAME
    );
    named["name"] = json!(["Grok"]);
    assert_eq!(asked(&named).expect("read").client.name, "");
    for body in [
        "",
        "{",
        "[]",
        "{}",
        "null",
        "{\"card\":{\"code\":\"k7m29qd4\"}}",
        "{\"card\":{\"code\":\"nope\",\"ok\":true}}",
        "{\"gone\":{\"ask\":\"x\"}}",
        "{\"taken\":{\"ask\":\"ask0000000000001\",\"ok\":true}}",
        "{\"used\":{\"bot\":\"x\"}}",
        "{\"ended\":{\"bot\":\"aaaaaaaaaaa\"}}",
        "{\"unused\":{}}",
        "{\"heard\":-1}",
        "{\"heard\":\"1\"}",
        "{\"something\":1}",
    ] {
        assert!(read(body, 0).is_none(), "{body}");
    }
    for (body, signs) in [
        ("{\"card\":1}", true),
        ("{\"card\":true,\"push\":true}", true),
        ("{\"card\":0}", false),
        ("{\"card\":\"1\"}", false),
        ("{\"card\":2}", false),
        ("{\"push\":true}", false),
        ("", false),
    ] {
        assert_eq!(relay_signs(body), signs, "{body}");
    }
}

/// A yes is opened with the key its question came with, for that computer and that link alone. The
/// same bytes are opened by the relay's test (`apps/relay/tests/sealing.test.mjs`).
#[test]
fn a_yes_is_sealed_as_the_relay_opens_it() {
    let vector: Value =
        serde_json::from_str(include_str!("../../tests/signin-vectors.json")).expect("vector");
    let text = |name: &str| vector[name].as_str().expect("text");
    let key = crypto::decode::<KEY_BYTES>(text("under")).expect("key");
    let nonce = crypto::decode::<NONCE_BYTES>(text("nonce")).expect("nonce");
    let (token, host, bot) = (text("says"), text("host"), text("bot"));
    let sealed = seal_with(&key, &nonce, token, host, bot).expect("sealed");
    assert_eq!(sealed, text("sealed"));
    let once = seal_token(&key, token, host, bot).expect("sealed");
    assert_ne!(
        once,
        seal_token(&key, token, host, bot).expect("sealed"),
        "a nonce each"
    );
}

// ------------------------------------------------------------------------------- whatever the order

/// A small generator of its own, so that a run that failed can be had again by its number.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        usize::try_from(self.0 >> 33).unwrap_or(0) % sides
    }
}

/// Questions, answers, a relay that comes and goes, time and restarts, in any order at all. After
/// every step: a link is there only because its person said yes to a question that was on the screen,
/// nothing is left of what they refused, and no address they refused at is held.
#[test]
fn nothing_is_left_of_a_no_whatever_the_order() {
    for run in 0..12 {
        let mut dice = Dice(run * 7919 + 1);
        let mut rig = Rig::new();
        let mut asks: Vec<String> = Vec::new();
        let mut codes: Vec<String> = Vec::new();
        let mut refused: Vec<String> = Vec::new();
        // The questions a yes was taken for, with the link it gave.
        let mut given: Vec<(String, String)> = Vec::new();
        for step in 0..45 {
            let one = |dice: &mut Dice, list: &[String]| -> Option<String> {
                (!list.is_empty()).then(|| list[dice.roll(list.len().min(4))].clone())
            };
            let what = dice.roll(16);
            match what {
                0 | 1 => {
                    rig.desk().open("grok").expect("opened");
                    codes.insert(0, rig.code());
                }
                2 => {
                    if let Some(code) = rig.state.card().and_then(Card::code).map(str::to_owned) {
                        let ok = dice.roll(6) > 0;
                        rig.hear(&json!({"card": {"code": code, "ok": ok}}));
                    }
                }
                3..=5 => {
                    let code = one(&mut dice, &codes).filter(|_| dice.roll(5) > 0);
                    let id = rig.ask(code.as_deref());
                    asks.insert(0, id);
                }
                6 | 7 => {
                    if let Some(ask) = one(&mut dice, &asks) {
                        let shown = rig.state.asked().map(|ask| ask.id.clone());
                        let took = rig.approve(&ask);
                        if let Ok(bot) = took {
                            assert_eq!(shown.as_ref(), Some(&ask), "not the one on the screen");
                            assert!(!refused.contains(&ask), "a yes after a no");
                            given.push((ask, bot));
                        }
                    }
                }
                8 | 9 => {
                    if let Some(ask) = one(&mut dice, &asks) {
                        rig.desk().refuse(&ask).expect("refused");
                        refused.push(ask);
                    }
                }
                10 => {
                    if let Some(ask) = one(&mut dice, &asks) {
                        let (yes, ok) = (dice.roll(2) == 0, dice.roll(3) > 0);
                        rig.taken(&ask, yes, ok);
                    }
                }
                11 => {
                    if let Some((ask, bot)) = given.last().cloned() {
                        let word = ["used", "unused", "ended"][dice.roll(3)];
                        rig.hear(&json!({word: {"ask": ask, "bot": bot, "why": "copied"}}));
                    }
                }
                12 => {
                    rig.told();
                }
                13 => rig.later([1_000, ASK_MS, CARD_MS][dice.roll(3)]),
                14 => {
                    let signs = [None, Some(true), Some(true)][dice.roll(3)];
                    rig.desk().signs(signs);
                }
                _ => rig.restart(),
            }
            let run = format!("run {run}, step {step}, {what}");
            for ask in &refused {
                let became = rig.became(ask).expect("remembered");
                assert!(
                    matches!(became, Became::Refused | Became::Ending | Became::Ended),
                    "{run}: {became:?}"
                );
                for (_, bot) in given.iter().filter(|(of, _)| of == ask) {
                    assert!(!rig.registry.has(bot), "{run}: a link of what was refused");
                }
            }
            for bot in rig.registry.bots() {
                assert!(
                    given.iter().any(|(_, link)| link == &bot.id),
                    "{run}: nobody said yes"
                );
                let signin = bot.signin.as_ref().expect("signed in");
                assert!(!refused.contains(&signin.ask), "{run}");
            }
            for question in rig.registry.questions() {
                if question.became == Became::Approved {
                    let bot = question.bot.as_ref().expect("a link");
                    assert!(rig.registry.has(bot), "{run}: approved without a link");
                }
                if question.became == Became::Open {
                    let shown = rig.state.asked().map(|ask| &ask.id);
                    assert_eq!(shown, Some(&question.id), "{run}: open and not shown");
                }
            }
            // What the relay would hear now if it had just come.
            let mut anew = State {
                card: rig.state.card.clone(),
                signs: Some(true),
                ..State::default()
            };
            let frames = anew.frames(&rig.registry, rig.now);
            let state: Value = serde_json::from_str(&frames[0][1..]).expect("a state");
            let (links, held) = named(&state);
            assert_eq!(links.len(), rig.registry.bots().len(), "{run}");
            for code in held {
                let no = rig.registry.questions().iter().any(|question| {
                    question.code.as_ref() == Some(&code) && refused.contains(&question.id)
                });
                assert!(!no, "{run}: an address somebody was refused at");
            }
        }
    }
}
