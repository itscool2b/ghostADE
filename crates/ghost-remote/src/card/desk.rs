//! What is decided of a question, with the links and the card both at hand.
//!
//! Every change comes through here, one at a time and with both locked, so that an answer, a newer
//! question, a card that is closed and what the relay says may come in any order. Two things hold
//! whatever the order was: a yes counts for the question on the screen and for no other, and after a
//! no nothing of its question is left.

use ghost_protocol::remote::{
    RemoteBotAsk, RemoteBotCard, RemoteBotCardState, RemoteBotClient, RemoteBotQuestion,
    RemoteBotQuestionState, RemoteBotRights,
};

use super::{
    Ask, CARD_MS, Card, DRAWS, Door, LATE_MS, NO_MS, OPENING_MS, SETTLED_MS, Says, Stands, State,
    Word, ask_ok, called, draw_code, kind_ok, known, seal_token, written,
};
use crate::registry::{Became, NewBot, NewLink, Question, Registry, RegistryError, SignIn};

const NOT_YET: &str =
    "Ghost's servers do not sign bots in yet. Try again later, or link your bot with a key.";
const SILENT: &str = "Ghost's servers did not answer in time. Check the connection and try again.";
const NO_ADDRESS: &str = "No address could be made. Try again.";
const UNHEARD: &str = "Your answer did not reach the bot in time, so nothing was linked. Make a new address and try again.";
const UNHEARD_AGAIN: &str =
    "Your answer did not reach the bot in time. It has to sign in once more.";
const UNUSED: &str =
    "The bot never finished signing in, so nothing was linked. Make a new address and try again.";
const UNUSED_AGAIN: &str = "The bot never finished signing in. It has to sign in once more.";

/// Why an answer was not taken, or a card not opened.
#[derive(Debug, thiserror::Error)]
pub enum No {
    #[error("Remote access is off. Turn it on first.")]
    Off,
    #[error("Ghost does not know that question. Ask your bot to sign in again.")]
    Unknown,
    #[error("That question is over. Ask your bot to sign in again.")]
    Over,
    #[error(
        "That question was refused, so nothing is linked. Make a new address to link your bot."
    )]
    Refused,
    #[error("That question was approved already.")]
    Approved,
    #[error(transparent)]
    Registry(#[from] RegistryError),
}

/// The question on the screen, as a paired device is told of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Up {
    pub ask: RemoteBotAsk,
    pub kind: String,
    /// What the link is called that a yes renews.
    pub renews: Option<String>,
    /// When it is over.
    pub until: i64,
}

/// The links and the card, both at hand.
pub struct Desk<'a> {
    pub registry: &'a mut Registry,
    pub state: &'a mut State,
    pub now: i64,
}

impl Desk<'_> {
    // ----------------------------------------------------------------------------------- the card

    /// Opens the card for the bot `kind`, with an address of its own. The one before it is over.
    pub fn open(&mut self, kind: &str) -> Result<(), No> {
        if !self.registry.enabled() {
            return Err(No::Off);
        }
        if self.registry.scope().is_empty() {
            return Err(RegistryError::NoWorkspace.into());
        }
        let code = self.draw()?;
        self.close("closed");
        let kind = if kind_ok(kind) { kind } else { "" };
        let until = self.now + CARD_MS;
        self.state.card = Some(if self.state.signs == Some(false) {
            Card::new(
                kind,
                Door::Here,
                until,
                Stands::Failed(NOT_YET.into()),
                self.now,
            )
        } else {
            let mut card = Card::new(kind, Door::Code(code), until, Stands::Opening, self.now);
            card.opened = true;
            card
        });
        Ok(())
    }

    /// A code nobody was refused at and no link has.
    fn draw(&self) -> Result<String, RegistryError> {
        loop {
            let code = draw_code()?;
            if !self.registry.refused_at(&code) && self.registry.link_at(&code).is_none() {
                return Ok(code);
            }
        }
    }

    /// Takes the card off the screen, and lets go of its address. A question on it is over; a link
    /// that came of it stays. `why`: `closed`, or `elsewhere` when another workspace is opened.
    pub fn close(&mut self, why: &'static str) {
        if let Some(ask) = self.state.asked().cloned() {
            self.registry.settle(&ask.id, Became::Expired, self.now);
            self.over(&ask, why);
        }
        self.state.card = None;
    }

    /// Makes a link here, without a question: for a bot on this computer, or one that takes a key.
    pub fn make(
        &mut self,
        kind: &str,
        rights: &RemoteBotRights,
        replaces: Option<&str>,
    ) -> Result<NewBot, No> {
        self.make_link(kind, rights, replaces, false)
    }

    /// A helper link has no relay address. It works while remote access is off.
    pub fn make_link(
        &mut self,
        kind: &str,
        rights: &RemoteBotRights,
        replaces: Option<&str>,
        local_helper: bool,
    ) -> Result<NewBot, No> {
        if !local_helper && !self.registry.enabled() {
            return Err(No::Off);
        }
        let kind = if kind_ok(kind) { kind } else { "" };
        let made = self.registry.link(
            NewLink {
                name: known(kind).map_or("Bot", |bot| bot.name),
                local_helper,
                kind,
                rights: Some(rights),
                signed: None,
                renews: None,
                replaces,
            },
            self.now,
        )?;
        self.replace(replaces, &made.id);
        self.close("closed");
        let until = self.now + SETTLED_MS;
        let stands = Stands::Approved(made.id.clone());
        self.state.card = Some(Card::new(kind, Door::Here, until, stands, self.now));
        Ok(made)
    }

    /// The link `made` takes the place of the open workspace's link `id`.
    fn replace(&mut self, id: Option<&str>, made: &str) {
        if let Some(id) = id.filter(|id| *id != made && self.registry.replaceable(id)) {
            self.registry.end_link(id);
            self.registry.tidy(self.now);
        }
    }

    // --------------------------------------------------------------------------------- the answer

    /// The person says yes to the question `ask`: to that one, while it is the one on the screen and
    /// open, and to nothing else. `rights` are what they chose; None for a yes on a paired device
    /// (`on`, what that is called), where nothing is chosen. The link's id.
    pub fn approve(
        &mut self,
        ask: &str,
        rights: Option<&RemoteBotRights>,
        replaces: Option<&str>,
        on: Option<String>,
    ) -> Result<String, No> {
        if !self.registry.enabled() {
            return Err(No::Off);
        }
        self.tick();
        let became = self.registry.question(ask).map(|question| question.became);
        let asked = match (became, self.state.asked()) {
            (Some(Became::Open), Some(asked)) if asked.id == ask => asked.clone(),
            (None, _) => return Err(No::Unknown),
            (Some(Became::Approved), _) => return Err(No::Approved),
            (Some(Became::Refused | Became::Ending | Became::Ended), _) => return Err(No::Refused),
            (Some(Became::Open | Became::Expired), _) => return Err(No::Over),
        };
        let (card_kind, renews) = match &self.state.card {
            Some(card) => (card.kind.clone(), card.renews.clone()),
            None => return Err(No::Over),
        };
        // What it is called follows who signed in. The same one as before keeps the name it has.
        let same = renews.as_ref().and_then(|id| {
            let link = self.registry.bots().into_iter().find(|bot| &bot.id == id)?;
            (link.client.as_ref() == Some(&asked.client))
                .then(|| (link.kind.clone(), link.name.clone()))
        });
        let (kind, name) = same.unwrap_or_else(|| called(&card_kind, &asked.client));
        let signin = SignIn {
            // What came in at the address everybody has goes back there.
            code: asked.code.clone().filter(|_| asked.at.starts_with("c:")),
            ask: asked.id.clone(),
            renewed: renews.is_some(),
            pending: true,
            on,
            out: None,
        };
        let made = self.registry.link(
            NewLink {
                name: &name,
                kind: &kind,
                rights,
                local_helper: false,
                signed: Some((asked.client.clone(), signin)),
                renews: renews.as_deref(),
                replaces,
            },
            self.now,
        )?;
        let host = self.registry.host_id().to_owned();
        let Ok(sealed) = seal_token(&asked.key, &made.token, &host, &made.id) else {
            self.registry.came_to_nothing(ask, self.now);
            self.back(ask);
            return Err(RegistryError::Random.into());
        };
        let yes = Says::Yes {
            bot: made.id.clone(),
            sealed,
        };
        self.state
            .reply(&asked.id, &asked.at, yes, asked.until + LATE_MS);
        if let Some(card) = &mut self.state.card {
            card.stand(Stands::Approved(made.id.clone()), self.now);
        }
        self.replace(replaces, &made.id);
        Ok(made.id)
    }

    /// The person says no to the question `ask`, and that means one thing whatever happened before:
    /// nothing of it may be left. Open, it is refused. Approved, the link it gave is done away with.
    /// Over or not known, it is remembered as refused, so that it can never be approved. Its address
    /// takes no other question, and what is asked there now is refused with it. Said again it does
    /// what is still to do.
    ///
    /// An error says that the link's end could not be saved. It is gone from this run all the same,
    /// and saving it is tried again.
    pub fn refuse(&mut self, ask: &str) -> Result<(), No> {
        if !ask_ok(ask) {
            return Err(No::Unknown);
        }
        let Some(question) = self.registry.question(ask).cloned() else {
            self.registry.remember(Question {
                id: ask.to_owned(),
                at: String::new(),
                asked_at: self.now,
                profile: self.registry.scope().to_owned(),
                code: None,
                became: Became::Refused,
                bot: None,
                since: self.now,
            });
            return Ok(());
        };
        match question.became {
            Became::Open | Became::Expired => {
                self.no(&question.id, &question.at);
                self.shut(&question);
            }
            Became::Approved => {
                self.registry
                    .revoke_sign_in(ask, question.bot.as_deref(), self.now);
                self.state
                    .reply(ask, &question.at, Says::No, self.now + NO_MS);
                if let Some(card) = &mut self.state.card
                    && card.question.as_deref() == Some(ask)
                {
                    card.refused = true;
                }
            }
            Became::Ending => {}
            Became::Refused | Became::Ended => return Ok(()),
        }
        if matches!(question.became, Became::Approved | Became::Ending) {
            self.registry.save_again()?;
        }
        self.tick();
        Ok(())
    }

    /// Refuses a question that has no link.
    fn no(&mut self, ask: &str, at: &str) {
        self.registry.settle(ask, Became::Refused, self.now);
        self.state.reply(ask, at, Says::No, self.now + NO_MS);
    }

    /// The address `question` came in at takes no other: the card that shows it, or that has its
    /// address, is over, with whatever is asked on it now. A link that was approved there stays.
    fn shut(&mut self, question: &Question) {
        let Some(card) = &self.state.card else {
            return;
        };
        let here = question.code.is_some() && card.code() == question.code.as_deref();
        if !here && card.question.as_deref() != Some(&question.id) {
            return;
        }
        if matches!(card.stands, Stands::Approved(_) | Stands::Linked(_)) {
            return;
        }
        if let Some(other) = card.asked().filter(|other| other.id != question.id) {
            let (ask, at) = (other.id.clone(), other.at.clone());
            self.no(&ask, &at);
        }
        if let Some(card) = &mut self.state.card {
            card.refused = true;
            card.stand(Stands::Refused, self.now);
        }
    }

    /// Tells the relay that nobody answers `ask` here. It is not a no.
    fn over(&mut self, ask: &Ask, why: &'static str) {
        self.state
            .reply(&ask.id, &ask.at, Says::Over(why), self.now + NO_MS);
    }

    // --------------------------------------------------------------------------- the relay's words

    /// The relay on the other end says whether it signs bots in; None when there is none now.
    pub fn signs(&mut self, signs: Option<bool>) {
        self.state.anew(signs);
        if signs == Some(false) && self.state.card().is_some_and(|card| card.stands.open()) {
            if let Some(ask) = self.state.asked().map(|ask| ask.id.clone()) {
                self.registry.settle(&ask, Became::Expired, self.now);
            }
            self.fail(NOT_YET);
        }
    }

    /// There is no way to the relay, and why.
    pub fn offline(&mut self, reason: &str) {
        if matches!(
            self.state.card(),
            Some(Card {
                stands: Stands::Opening,
                ..
            })
        ) {
            self.fail(reason);
        }
    }

    fn fail(&mut self, reason: &str) {
        if let Some(card) = &mut self.state.card {
            card.stand(Stands::Failed(reason.to_owned()), self.now);
        }
    }

    pub fn hear(&mut self, word: Word) {
        match word {
            Word::Card { code, ok } => self.held(&code, ok),
            Word::Ask(ask) => self.asked(*ask),
            Word::Gone { ask } => {
                if self.became(&ask) == Some(Became::Open) {
                    self.registry.settle(&ask, Became::Expired, self.now);
                    self.back(&ask);
                }
            }
            Word::Taken { ask, yes, ok } => {
                // An answer that was taken back meanwhile is not the one that is still said.
                if !self.state.heard_answer(&ask, yes) || !yes {
                    return;
                }
                if ok {
                    self.registry.hold_question(Some(&ask), None);
                } else {
                    self.nothing(&ask, UNHEARD, UNHEARD_AGAIN);
                }
            }
            Word::Used { bot } => self.came(&bot),
            Word::Ended { bot, why } => {
                self.registry.signed_out(&bot, why, self.now);
            }
            Word::Unused { ask, .. } => self.nothing(&ask, UNUSED, UNUSED_AGAIN),
            Word::Heard(number) => self.state.heard = self.state.heard.max(number),
        }
        self.tick();
    }

    fn became(&self, ask: &str) -> Option<Became> {
        self.registry.question(ask).map(|question| question.became)
    }

    /// Whether the card's address is this computer's now.
    fn held(&mut self, code: &str, ok: bool) {
        let another = {
            let Some(card) = &mut self.state.card else {
                return;
            };
            if !card.opened || card.code() != Some(code) {
                return;
            }
            card.held = ok;
            match (&card.stands, ok) {
                (Stands::Opening, true) => {
                    card.stand(Stands::Waiting, self.now);
                    return;
                }
                (Stands::Waiting, false) => {
                    card.stand(Stands::Expired, self.now);
                    return;
                }
                (Stands::Opening, false) => card.draws < DRAWS,
                _ => return,
            }
        };
        // Another computer has it. The next one is drawn, a few times and no more.
        match self.draw().ok().filter(|_| another) {
            Some(code) => {
                if let Some(card) = &mut self.state.card {
                    card.draws += 1;
                    card.door = Door::Code(code);
                }
            }
            None => self.fail(NO_ADDRESS),
        }
    }

    /// A program asks. It is shown on the card its address is of; at a link's address or the one
    /// everybody has, on a card of its own.
    fn asked(&mut self, ask: Ask) {
        match self.became(&ask.id) {
            None => {}
            // It is on the screen.
            Some(Became::Open) => return,
            // A no that came before its question.
            Some(_) => {
                self.state
                    .reply(&ask.id, &ask.at, Says::No, self.now + NO_MS);
                return;
            }
        }
        // The card the person opened, while its address may bring a question.
        let own = self
            .state
            .card()
            .filter(|card| card.opened && card.stands.open());
        let (opened, its) = (own.is_some(), own.and_then(Card::code).map(str::to_owned));
        let door = match &ask.code {
            Some(code) if self.registry.refused_at(code) => {
                self.note(&ask, Became::Refused);
                self.state
                    .reply(&ask.id, &ask.at, Says::No, self.now + NO_MS);
                return;
            }
            Some(code) if its.as_ref() == Some(code) => None,
            Some(code) => match self.registry.link_at(code) {
                Some(link) if !link.here => return self.over(&ask, "elsewhere"),
                // Never over a card that was opened for another bot.
                Some(link) if !opened => Some((Door::Code(code.clone()), link.kind, Some(link.id))),
                _ => return self.over(&ask, "closed"),
            },
            None if self.registry.scope().is_empty() => return self.over(&ask, "elsewhere"),
            None if opened => None,
            None => Some((Door::Everybody, called("", &ask.client).0, None)),
        };
        // The newest takes the place of the one before it, whose page the relay tells.
        if let Some(before) = self.state.asked().map(|ask| ask.id.clone()) {
            self.registry.settle(&before, Became::Expired, self.now);
        }
        self.note(&ask, Became::Open);
        if let Some((door, kind, renews)) = door {
            let mut card = Card::new(&kind, door, ask.until, Stands::Opening, self.now);
            card.renews = renews;
            self.state.card = Some(card);
        }
        if let Some(card) = &mut self.state.card {
            card.question = Some(ask.id.clone());
            card.stand(Stands::Asked(Box::new(ask)), self.now);
        }
    }

    fn note(&mut self, ask: &Ask, became: Became) {
        self.registry.remember(Question {
            id: ask.id.clone(),
            at: ask.at.clone(),
            asked_at: ask.asked_at,
            profile: self.registry.scope().to_owned(),
            code: ask.code.clone(),
            became,
            bot: None,
            since: self.now,
        });
    }

    /// The question `ask` is over without an answer. An address the person opened may bring another
    /// while its time lasts.
    fn back(&mut self, ask: &str) {
        let Some(card) = &mut self.state.card else {
            return;
        };
        if card.question.as_deref() != Some(ask) || !matches!(card.stands, Stands::Asked(_)) {
            return;
        }
        if !card.opened || card.until <= self.now {
            card.stand(Stands::Expired, self.now);
        } else if card.held {
            card.stand(Stands::Waiting, self.now);
        } else {
            // The relay has not said yet whether the address is this computer's: it is asked anew.
            card.stand(Stands::Opening, self.now);
            self.state.said = None;
        }
    }

    /// A yes that gave nothing: it did not reach its bot, or that never came for its keys.
    fn nothing(&mut self, ask: &str, new: &str, again: &str) {
        let renewed = self.state.card().is_some_and(|card| card.renews.is_some());
        if !self.registry.came_to_nothing(ask, self.now) {
            return;
        }
        if let Some(card) = &mut self.state.card
            && card.question.as_deref() == Some(ask)
            && matches!(card.stands, Stands::Approved(_))
        {
            let reason = if renewed { again } else { new };
            card.stand(Stands::Failed(reason.to_owned()), self.now);
        }
    }

    /// The bot of the link `bot` came with what it was given.
    pub fn came(&mut self, bot: &str) {
        self.registry.hold_question(None, Some(bot));
        self.state
            .replies
            .retain(|reply| !matches!(&reply.says, Says::Yes { bot: link, .. } if link == bot));
        if let Some(card) = &mut self.state.card
            && matches!(&card.stands, Stands::Approved(link) if link == bot)
        {
            card.stand(Stands::Linked(bot.to_owned()), self.now);
        }
    }

    // --------------------------------------------------------------------------------------- time

    /// What is over by now, what is given up, and what is tried again.
    pub fn tick(&mut self) {
        // Said by `Registry::unsaved` while it fails.
        let _ = self.registry.save_again();
        self.registry.tidy(self.now);
        self.confirmed();
        let over = self.state.asked().filter(|ask| ask.until <= self.now);
        if let Some(ask) = over.map(|ask| ask.id.clone()) {
            self.registry.settle(&ask, Became::Expired, self.now);
            self.back(&ask);
        }
        for ask in self.state.given_up(self.now) {
            self.nothing(&ask, UNHEARD, UNHEARD_AGAIN);
        }
        self.settle_card();
    }

    /// What was refused after it was approved is over once the relay has heard that the link is gone,
    /// and once that is saved.
    fn confirmed(&mut self) {
        if self.registry.unsaved().is_some() {
            return;
        }
        let heard = self.state.heard;
        for ask in self.registry.ending() {
            if self.state.told.get(&ask).is_some_and(|told| *told <= heard) {
                self.state.told.remove(&ask);
                self.registry.settle(&ask, Became::Ended, self.now);
            }
        }
    }

    fn settle_card(&mut self) {
        let Some(card) = &mut self.state.card else {
            return;
        };
        let age = self.now - card.since;
        match &card.stands {
            Stands::Opening if age >= OPENING_MS => {
                card.stand(Stands::Failed(SILENT.to_owned()), self.now);
            }
            Stands::Waiting if card.until <= self.now => card.stand(Stands::Expired, self.now),
            Stands::Approved(link) | Stands::Linked(link) if !self.registry.has(link) => {
                if !card.refused {
                    // Removed by hand.
                    self.state.card = None;
                } else if self.registry.unsaved().is_none() {
                    card.stand(Stands::Refused, self.now);
                }
            }
            Stands::Opening | Stands::Waiting | Stands::Asked(_) => {}
            _ if age >= SETTLED_MS => self.state.card = None,
            _ => {}
        }
    }
}

// ------------------------------------------------------------------------------------ how it is shown

fn shown_client(ask: &Ask) -> RemoteBotAsk {
    RemoteBotAsk {
        id: ask.id.clone(),
        number: ask.number.clone(),
        client: RemoteBotClient {
            name: ask.client.name.clone(),
            site: ask.client.site.clone(),
            proven: ask.client.proven,
        },
        by_code: ask.by_code,
        asked_at: ask.asked_at,
    }
}

impl State {
    /// The question on the screen, for a paired device.
    pub fn up(&self, registry: &Registry) -> Option<Up> {
        let card = self.card()?;
        let link = card.renews.as_ref();
        let ask = card.asked()?;
        Some(Up {
            ask: shown_client(ask),
            until: ask.until,
            kind: card.kind.clone(),
            renews: link.and_then(|id| {
                let link = registry.bots().into_iter().find(|bot| &bot.id == id)?;
                Some(link.name.clone())
            }),
        })
    }

    /// The card as the window draws it. `site` is where its address is, with its scheme.
    pub fn shown(&self, registry: &Registry, site: &str) -> Option<RemoteBotCard> {
        let card = self.card()?;
        let (address, code) = match &card.door {
            Door::Code(code) => {
                let code = written(code);
                (format!("{site}/mcp/{code}"), code)
            }
            Door::Everybody => (format!("{site}/mcp"), String::new()),
            Door::Here => (String::new(), String::new()),
        };
        Some(RemoteBotCard {
            kind: card.kind.clone(),
            address,
            code,
            expires_at: card.until,
            state: match &card.stands {
                Stands::Opening => RemoteBotCardState::Opening,
                Stands::Waiting => RemoteBotCardState::Waiting,
                Stands::Asked(ask) => RemoteBotCardState::Asked {
                    ask: shown_client(ask),
                },
                Stands::Approved(bot) => RemoteBotCardState::Approved { bot: bot.clone() },
                Stands::Linked(bot) => RemoteBotCardState::Linked { bot: bot.clone() },
                Stands::Refused => RemoteBotCardState::Refused,
                Stands::Expired => RemoteBotCardState::Expired,
                Stands::Failed(reason) => RemoteBotCardState::Failed {
                    reason: reason.clone(),
                },
            },
            question: card
                .question
                .as_ref()
                .and_then(|ask| self.became(registry, ask)),
            renews: card.renews.clone(),
        })
    }

    /// What became of the question `ask`, and what it waits for where it is not over yet.
    pub fn became(&self, registry: &Registry, ask: &str) -> Option<RemoteBotQuestion> {
        let question = registry.question(ask)?;
        let state = match question.became {
            Became::Open => RemoteBotQuestionState::Open,
            Became::Approved => RemoteBotQuestionState::Approved,
            Became::Refused => RemoteBotQuestionState::Refused,
            Became::Expired => RemoteBotQuestionState::Expired,
            Became::Ending => RemoteBotQuestionState::Ending,
            Became::Ended => RemoteBotQuestionState::Ended,
        };
        Some(RemoteBotQuestion {
            ask: question.id.clone(),
            state,
            bot: question.bot.clone(),
            reason: (question.became == Became::Ending).then(|| self.waits_for(registry)),
        })
    }

    /// What the end of a link that was refused after it was approved still waits for.
    fn waits_for(&self, registry: &Registry) -> String {
        let rest = match registry.unsaved() {
            Some(why) => format!("{why} Ghost tries again by itself."),
            None if !registry.enabled() => {
                "Its keys at Ghost's servers end when remote access is on again.".to_owned()
            }
            None if !self.signs() => {
                "Its keys at Ghost's servers end when this computer is online again.".to_owned()
            }
            None => "Ghost's servers have not confirmed yet that its keys ended.".to_owned(),
        };
        format!("The link is gone from this computer, so its bot can do nothing here. {rest}")
    }
}
