//! What became of every program that asked to be linked, and how the links that signed in stand
//! (`docs/remote-sessions.md`, "Signing a bot in").
//!
//! It is kept beside the links in `remote.json`, because it has to outlive the card: a no can come
//! late, twice, or after Ghost was started again, and it always means that nothing of its question
//! is left. So a question is remembered for as long as its address or its link can live, with the
//! link that was made or renewed for it.

use ghost_protocol::remote::RemoteBotRights;
use serde::{Deserialize, Serialize};

use super::{
    BOT_IDLE_EXPIRY_MS, Bot, BotClient, MAX_BOTS, NewBot, Registry, RegistryError, expired,
};
use crate::{bot::Rights, card::Declared};

/// How many questions are remembered. A relay hands on about forty an hour at the very most.
const MAX_QUESTIONS: usize = 64;
/// How many chats a link starts in a day unless its owner says otherwise, and the most they can say.
const DAY_LIMIT: u32 = 20;
const DAY_LIMIT_MOST: u32 = 999;
const MAX_PROJECTS: usize = 500;
const MAX_PROJECT_ID: usize = 128;

/// How a question stands. A word a newer build wrote reads as over with nothing linked, and its
/// link, if there is one, stays named.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Became {
    Open,
    Approved,
    Refused,
    /// Nobody answered in time, or nobody waited for the answer any more.
    Expired,
    /// Its link is gone from this computer, and the relay has not said yet that the keys are too.
    Ending,
    /// It was approved, and nothing of that is left.
    Ended,
}

impl<'de> Deserialize<'de> for Became {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(match String::deserialize(deserializer)?.as_str() {
            "open" => Self::Open,
            "approved" => Self::Approved,
            "refused" => Self::Refused,
            "ending" => Self::Ending,
            "ended" => Self::Ended,
            _ => Self::Expired,
        })
    }
}

/// One question of a program that asked to be linked.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Question {
    pub id: String,
    /// What waited for the answer at the relay. Empty for a question this computer never saw.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    pub asked_at: i64,
    /// The workspace that was open.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub profile: String,
    /// The code of the address it came in at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub became: Became,
    /// The link that was made or renewed for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot: Option<String>,
    /// Since when it stands so.
    #[serde(default)]
    pub since: i64,
}

/// How a link's bot signed in.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SignIn {
    /// The address it signs in at again. None once a question there was refused, and for a bot that
    /// came in at the address everybody has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// The question the link was made for, or renewed for last.
    pub ask: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub renewed: bool,
    /// The relay has not said yet that it took the yes.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pending: bool,
    /// The paired device it was approved on, as that was called then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub out: Option<SignedOut>,
}

/// A link's bot has to sign in again.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SignedOut {
    pub at: i64,
    pub why: Signout,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Signout {
    /// A key it had turned over long ago came again.
    Copied,
    /// The code its page took back to it came twice.
    Twice,
    /// The computer was taken off its account.
    Forgotten,
    /// It was approved again and did not fetch its keys.
    Unused,
}

impl<'de> Deserialize<'de> for Signout {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(match String::deserialize(deserializer)?.as_str() {
            "copied" => Self::Copied,
            "twice" => Self::Twice,
            "unused" => Self::Unused,
            _ => Self::Forgotten,
        })
    }
}

impl Signout {
    pub fn sentence(self) -> &'static str {
        match self {
            Self::Copied => {
                "An old key of this bot was used again, so somebody may have a copy of it. Ghost ended all its keys."
            }
            Self::Twice => {
                "Its sign-in was used twice, so somebody else may have seen it. Ghost ended what it gave."
            }
            Self::Forgotten => "This computer was removed from its Ghost account.",
            Self::Unused => "It was approved again and did not finish signing in.",
        }
    }
}

/// A link the person says yes to.
pub struct NewLink<'a> {
    pub name: &'a str,
    pub kind: &'a str,
    pub local_helper: bool,
    /// What they chose for it. None on a paired device, where nothing is chosen.
    pub rights: Option<&'a RemoteBotRights>,
    /// Who signed in for it, how, and the link that is renewed for it instead of a new one.
    pub signed: Option<(BotClient, SignIn)>,
    pub renews: Option<&'a str>,
    /// A link that makes room for it, where there are as many as there can be.
    pub replaces: Option<&'a str>,
}

/// The link whose bot signs in at an address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkAt {
    pub id: String,
    pub name: String,
    pub kind: String,
    /// It is of the open workspace.
    pub here: bool,
}

fn rights_of(chosen: &RemoteBotRights) -> Rights {
    Rights {
        full: chosen.full,
        read_only: chosen.read_only,
        approve: chosen.approve,
        full_access: chosen.full_access,
        ship: chosen.ship,
        ship_unasked: chosen.ship_unasked,
        forms: chosen.forms,
    }
    .coherent()
}

/// Sets what `bot` may do: what the person chose, all of it, also where the link had more or less
/// before, since that is what they saw. From a paired device it is the usual, and for a link that was
/// there already never more than it had.
fn allow(bot: &mut Bot, chosen: Option<&RemoteBotRights>, renewed: bool) {
    let rights = match chosen {
        Some(chosen) => rights_of(chosen),
        None => Rights {
            read_only: renewed && bot.read_only,
            ..Rights::CHATS
        },
    };
    bot.full = rights.full;
    bot.read_only = rights.read_only;
    bot.approve = rights.approve;
    bot.full_access = rights.full_access;
    bot.ship = rights.ship;
    bot.ship_unasked = rights.ship_unasked;
    bot.forms = rights.forms;
    bot.brief_hour = chosen
        .and_then(|rights| rights.brief_hour)
        .filter(|hour| *hour < 24);
    bot.ask_assistant = !rights.read_only && chosen.is_some_and(|rights| rights.ask_assistant);
    match chosen {
        Some(chosen) => {
            bot.projects = chosen.projects.as_deref().map(projects_of);
            bot.day_limit = match chosen.day_limit {
                None => Some(DAY_LIMIT),
                Some(0) => None,
                Some(most) => Some(most.min(DAY_LIMIT_MOST)),
            };
        }
        None if !renewed => bot.day_limit = Some(DAY_LIMIT),
        None => {}
    }
}

/// The projects chosen, each once. What is no id names no project and is left out.
fn projects_of(chosen: &[String]) -> Vec<String> {
    let mut projects: Vec<String> = Vec::new();
    for id in chosen {
        if projects.len() < MAX_PROJECTS
            && !id.is_empty()
            && id.len() <= MAX_PROJECT_ID
            && !id.chars().any(char::is_control)
            && !projects.contains(id)
        {
            projects.push(id.clone());
        }
    }
    projects
}

impl Registry {
    /// Ghost was started. A question waits in memory only, with the key its answer is sealed under,
    /// so none is open any more; and a yes the relay did not confirm went with the run that said
    /// it. Its link is done away with, unless it was there before that yes.
    pub fn wake_questions(&mut self, now: i64) {
        let mut changed = false;
        for question in &mut self.stored.questions {
            if question.became == Became::Open {
                question.became = Became::Expired;
                question.since = now;
                changed = true;
            }
        }
        let lost: Vec<String> = self
            .stored
            .bots
            .iter()
            .filter_map(|bot| bot.signin.as_ref().filter(|signin| signin.pending))
            .map(|signin| signin.ask.clone())
            .collect();
        self.together(|registry| {
            for ask in &lost {
                registry.came_to_nothing(ask, now);
            }
        });
        if changed || !lost.is_empty() {
            self.keep();
        }
        self.tidy(now);
    }

    /// Saves what changed. What cannot be is so in this run all the same, and is tried again
    /// ([`Registry::save_again`]).
    fn keep(&mut self) {
        if !self.holding {
            self.unsaved = self.save().err().map(|error| error.to_string());
        }
    }

    /// Makes several changes that the caller then saves together: what they save on their own way
    /// waits for that.
    fn together<T>(&mut self, change: impl FnOnce(&mut Self) -> T) -> T {
        let held = std::mem::replace(&mut self.holding, true);
        let done = change(self);
        self.holding = held;
        done
    }

    /// Why something that is so in this run is not on the disk yet.
    pub fn unsaved(&self) -> Option<&str> {
        self.unsaved.as_deref()
    }

    /// Tries once more to save what could not be.
    pub fn save_again(&mut self) -> Result<(), RegistryError> {
        if self.unsaved.is_some() {
            let saved = self.save();
            self.unsaved = saved.as_ref().err().map(ToString::to_string);
            saved?;
        }
        Ok(())
    }

    /// Every link, of whatever workspace, automations too.
    pub fn links(&self) -> &[Bot] {
        &self.stored.bots
    }

    /// Whether the link `id` is here, of whatever workspace.
    pub fn has(&self, id: &str) -> bool {
        self.stored.bots.iter().any(|bot| bot.id == id)
    }

    pub fn questions(&self) -> &[Question] {
        &self.stored.questions
    }

    pub fn question(&self, id: &str) -> Option<&Question> {
        self.stored
            .questions
            .iter()
            .find(|question| question.id == id)
    }

    /// The questions whose links are gone from this computer and maybe not from the relay.
    pub fn ending(&self) -> Vec<String> {
        self.stored
            .questions
            .iter()
            .filter(|question| question.became == Became::Ending)
            .map(|question| question.id.clone())
            .collect()
    }

    /// Whether the person said no to a question that came in at the address `code`: it takes no
    /// other.
    pub fn refused_at(&self, code: &str) -> bool {
        self.stored.questions.iter().any(|question| {
            question.code.as_deref() == Some(code)
                && matches!(
                    question.became,
                    Became::Refused | Became::Ending | Became::Ended
                )
        })
    }

    /// Remembers a question. A save that fails loses only what a restart ends anyway.
    pub fn remember(&mut self, question: Question) {
        self.stored.questions.retain(|kept| kept.id != question.id);
        self.stored.questions.push(question);
        self.prune_questions();
        self.keep();
    }

    /// What became of the question `id`. A no at a link's address ends the address, not the link:
    /// its bot stays signed in, and nobody can ask there again.
    pub fn settle(&mut self, id: &str, became: Became, now: i64) {
        let Some(question) = self
            .stored
            .questions
            .iter_mut()
            .find(|question| question.id == id)
        else {
            return;
        };
        question.became = became;
        question.since = now;
        if became == Became::Refused
            && let Some(code) = question.code.clone()
        {
            for signin in self
                .stored
                .bots
                .iter_mut()
                .filter_map(|bot| bot.signin.as_mut())
            {
                if signin.code.as_ref() == Some(&code) {
                    signin.code = None;
                }
            }
        }
        self.keep();
    }

    /// Revoke the credential and persist the relay notice in the same write. A restart must
    /// never see the revoked link without the instruction to end its sign-in.
    pub fn revoke_sign_in(&mut self, ask: &str, link: Option<&str>, now: i64) {
        self.together(|registry| {
            if let Some(link) = link {
                registry.end_link(link);
            }
            registry.settle(ask, Became::Ending, now);
        });
        self.keep();
    }

    /// Notes that approved questions are over whose links are gone, however they went, and forgets
    /// the oldest.
    pub fn tidy(&mut self, now: i64) {
        let mut changed = false;
        for question in &mut self.stored.questions {
            let gone = question.became == Became::Approved
                && question
                    .bot
                    .as_ref()
                    .is_none_or(|id| !self.stored.bots.iter().any(|bot| &bot.id == id));
            // Unused for that long no key of the relay is good.
            let forgotten = question.became == Became::Ending
                && now.saturating_sub(question.since) > BOT_IDLE_EXPIRY_MS;
            if gone || forgotten {
                question.became = if gone { Became::Ending } else { Became::Ended };
                question.since = now;
                changed = true;
            }
        }
        if self.prune_questions() || changed {
            self.keep();
        }
    }

    /// Keeps the newest. One whose link lives or whose keys may, and one that is open, always stays.
    fn prune_questions(&mut self) -> bool {
        let before = self.stored.questions.len();
        let mut spare = before.saturating_sub(MAX_QUESTIONS);
        self.stored.questions.retain(|question| {
            let over = matches!(
                question.became,
                Became::Refused | Became::Expired | Became::Ended
            );
            let goes = over && spare > 0;
            spare -= usize::from(goes);
            !goes
        });
        self.stored.questions.len() < before
    }

    /// Makes the link the person said yes to, or renews the one its bot had, and notes what became
    /// of its question, all in one: a link that cannot be saved does not exist.
    pub fn link(&mut self, new: NewLink<'_>, now: i64) -> Result<NewBot, RegistryError> {
        let before = self.stored.clone();
        let made = self
            .together(|registry| registry.link_unsaved(new, now))
            .and_then(|made| self.save().map(|()| made));
        match &made {
            Ok(_) => self.unsaved = None,
            Err(_) => self.stored = before,
        }
        made
    }

    fn link_unsaved(&mut self, new: NewLink<'_>, now: i64) -> Result<NewBot, RegistryError> {
        let made = match new.renews {
            Some(id) => self.renew_bot(id, now)?.ok_or(RegistryError::NoSuchLink)?,
            None => {
                let aside = new
                    .replaces
                    .filter(|_| self.bots().len() >= MAX_BOTS)
                    .and_then(|id| self.stored.bots.iter().position(|bot| bot.id == id))
                    .map(|index| (index, self.stored.bots.remove(index)));
                let made = self.add_bot(new.name, Rights::CHATS, now);
                if let Some((index, bot)) = aside {
                    self.stored.bots.insert(index, bot);
                }
                made?
            }
        };
        let bot = self
            .stored
            .bots
            .iter_mut()
            .find(|bot| bot.id == made.id)
            .ok_or(RegistryError::NoSuchLink)?;
        allow(bot, new.rights, new.renews.is_some());
        bot.name = super::name_of(new.name, "Bot");
        if new.renews.is_some() && bot.here_only() {
            return Err(RegistryError::NoSuchLink);
        }
        bot.local_helper = new.local_helper;
        new.kind.clone_into(&mut bot.kind);
        if let Some((client, signin)) = new.signed {
            if let Some(question) = self
                .stored
                .questions
                .iter_mut()
                .find(|question| question.id == signin.ask)
            {
                question.became = Became::Approved;
                question.bot = Some(made.id.clone());
                question.since = now;
            }
            bot.client = Some(client);
            bot.signin = Some(signin);
        }
        Ok(made)
    }

    /// The open workspace's bot link `id`, where a new one can take its place: never an automation.
    pub fn replaceable(&self, id: &str) -> bool {
        self.bots()
            .iter()
            .any(|bot| bot.id == id && bot.hook.is_none() && (!bot.here_only() || bot.local_helper))
    }

    /// The link whose bot signs in at `code`, of whatever workspace.
    pub fn link_at(&self, code: &str) -> Option<LinkAt> {
        self.stored
            .bots
            .iter()
            .find(|bot| {
                bot.signin
                    .as_ref()
                    .is_some_and(|signin| signin.code.as_deref() == Some(code))
            })
            .map(|bot| LinkAt {
                id: bot.id.clone(),
                name: bot.name.clone(),
                kind: bot.kind.clone(),
                here: self.open(&bot.profile),
            })
    }

    /// Every link whose bot can be let in, for the relay to keep its keys. Those of the open
    /// workspace come first: the relay takes so many and no more.
    pub fn declared(&self, now: i64) -> Vec<Declared> {
        let mut links: Vec<&Bot> = self
            .stored
            .bots
            .iter()
            .filter(|bot| !bot.here_only() && bot.hook.is_none() && !expired(bot, now))
            .collect();
        links.sort_by_key(|bot| !self.open(&bot.profile));
        links
            .into_iter()
            .map(|bot| Declared {
                id: bot.id.clone(),
                hash: bot.token_hash.clone(),
                full: bot.full && !bot.read_only,
                read: bot.read_only,
                ship: bot.ship && !bot.read_only,
                v: crate::bot::TOOLS_VERSION,
                code: bot.signin.as_ref().and_then(|signin| signin.code.clone()),
            })
            .collect()
    }

    /// Does away with the link `id`, of whatever workspace. It is gone from this run also when that
    /// cannot be saved ([`Registry::unsaved`]). False when there is none such.
    pub fn end_link(&mut self, id: &str) -> bool {
        let Some(profile) = self
            .stored
            .bots
            .iter()
            .find(|bot| bot.id == id)
            .map(|bot| bot.profile.clone())
        else {
            return false;
        };
        // As the person removes one, in the workspace it is of, with all that goes with it.
        let scope = std::mem::replace(&mut self.scope, profile);
        let removed = self.together(|registry| registry.remove_bot(id));
        self.scope = scope;
        self.keep();
        matches!(removed, Ok(true))
    }

    /// The yes to the question `ask` reached nobody, or its bot never fetched its keys. A link that
    /// was made for it goes. One that was renewed for it stays, and its bot has to sign in again:
    /// the keys it had before ended with the renewal. False when there is nothing to do: no such
    /// link, or its bot came.
    pub fn came_to_nothing(&mut self, ask: &str, now: i64) -> bool {
        let Some(bot) = self
            .stored
            .bots
            .iter_mut()
            .find(|bot| bot.signin.as_ref().is_some_and(|signin| signin.ask == ask))
        else {
            return false;
        };
        let (id, used) = (bot.id.clone(), bot.last_used_at.is_some());
        let Some(signin) = bot.signin.as_mut() else {
            return false;
        };
        if used {
            signin.pending = false;
            self.keep();
            return false;
        }
        if signin.renewed {
            signin.pending = false;
            signin.out = Some(SignedOut {
                at: now,
                why: Signout::Unused,
            });
            self.settle(ask, Became::Ended, now);
        } else {
            self.together(|registry| registry.end_link(&id));
            self.settle(ask, Became::Ending, now);
        }
        true
    }

    /// The person gave the link `id` a new address with a key in it. Its bot does not sign in any
    /// more, and nobody else can at the address it did.
    pub fn takes_a_key(&mut self, id: &str) {
        if let Some(bot) = self.stored.bots.iter_mut().find(|bot| bot.id == id)
            && bot.signin.take().is_some()
        {
            self.keep();
        }
    }

    /// The relay took the yes to `ask`, or its bot came with the keys that gave: it holds.
    pub fn hold_question(&mut self, ask: Option<&str>, bot: Option<&str>) {
        let signin = self
            .stored
            .bots
            .iter_mut()
            .filter(|link| bot.is_none_or(|bot| link.id == bot))
            .filter_map(|link| link.signin.as_mut())
            .find(|signin| signin.pending && ask.is_none_or(|ask| signin.ask == ask));
        if let Some(signin) = signin {
            signin.pending = false;
            self.keep();
        }
    }

    /// The relay ended the keys of `id`'s bot: it has to sign in again. False for a link that did
    /// not sign in.
    pub fn signed_out(&mut self, id: &str, why: Signout, now: i64) -> bool {
        let Some(signin) = self
            .stored
            .bots
            .iter_mut()
            .find(|bot| bot.id == id)
            .and_then(|bot| bot.signin.as_mut())
        else {
            return false;
        };
        signin.out = Some(SignedOut { at: now, why });
        self.keep();
        true
    }
}

impl Bot {
    /// Why its bot has to sign in again. A link that was renewed since is good again.
    pub fn out(&self) -> Option<&SignedOut> {
        self.signin
            .as_ref()?
            .out
            .as_ref()
            .filter(|out| out.at >= self.created_at)
    }
}
