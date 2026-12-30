//! What a bot link may do, changed after it was made: its rights, its projects, its day, its
//! pause. Only the person's own screen reaches these ([`crate::host::Service`]); no message from a
//! phone or a bot does.
//!
//! Every field these write is one an older copy of Ghost does not know. Such a copy opens the
//! file, and leaves what it does not know out when it next saves: a link that was paused or held
//! to a few projects is then as wide as its older fields say (`docs/remote-sessions.md`).

use ghost_protocol::{
    PromptSender,
    remote::{DAY_LIMIT, DAY_LIMIT_MOST},
};
use serde::{Deserialize, Serialize};

use super::{Bot, By, MAX_FOLLOWING, Registry, RegistryError};
use crate::{
    bot::{Most, Rights},
    crypto,
};

/// The most projects one link's list keeps.
const MAX_PROJECTS: usize = 500;

/// What a link started on one day of the computer's own calendar.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Day {
    /// The date as one number, `20261230`.
    pub on: u32,
    pub starts: u32,
}

/// All that a link's owner sets, as the card and the bot's page send it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BotRights {
    pub rights: Rights,
    /// The projects it sees; none: all of them.
    pub projects: Option<Vec<String>>,
    /// Starts a day; none: no limit.
    pub day_limit: Option<u32>,
}

impl From<ghost_protocol::remote::RemoteBotRights> for BotRights {
    fn from(asked: ghost_protocol::remote::RemoteBotRights) -> Self {
        Self {
            rights: Rights {
                full: asked.full,
                read_only: asked.read_only,
                approve: asked.approve,
                full_access: asked.full_access,
                ship: asked.ship,
                ship_unasked: asked.ship_unasked,
                forms: asked.forms,
            }
            .coherent(),
            projects: asked.projects,
            day_limit: match asked.day_limit {
                None => Some(DAY_LIMIT),
                Some(0) => None,
                Some(limit) => Some(limit.min(DAY_LIMIT_MOST)),
            },
        }
    }
}

/// What a change came to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Changed {
    /// Chats that are the link's doing may now do less by themselves than before.
    pub narrower: bool,
}

/// How a link stands for its next step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Standing {
    /// There is no such link in the open workspace.
    Gone,
    Paused,
    Open {
        rights: Rights,
        projects: Option<Vec<String>>,
    },
}

impl Bot {
    /// What it started on `today`.
    pub fn started_on(&self, today: u32) -> u32 {
        self.day
            .filter(|day| day.on == today)
            .map_or(0, |day| day.starts)
    }

    /// How many starts it has left on `today`; none where it has no limit.
    pub fn starts_left(&self, today: u32) -> Option<u32> {
        self.day_limit
            .map(|limit| limit.saturating_sub(self.started_on(today)))
    }

    /// Whether it sees the project `id`.
    pub fn sees(&self, id: &str) -> bool {
        self.projects
            .as_ref()
            .is_none_or(|chosen| chosen.iter().any(|project| project == id))
    }
}

/// The projects as they are kept: each once, nothing that is no id.
fn kept_projects(projects: Vec<String>) -> Vec<String> {
    let mut kept: Vec<String> = Vec::new();
    for id in projects {
        if !id.is_empty() && id.len() <= 128 && !kept.contains(&id) {
            kept.push(id);
        }
    }
    kept.truncate(MAX_PROJECTS);
    kept
}

/// Whether a link that stood as `before` may reach less, as `after`, with a chat that is its
/// doing: the chat may do less by itself, or belongs to a project the link does not see any more.
fn narrower(before: &Bot, after: &Bot) -> bool {
    let most = |bot: &Bot| match Most::of(Rights::of(bot)) {
        Most::Ask => 0,
        Most::AutoEdit => 1,
        Most::Anything => 2,
    };
    let fewer = match (&before.projects, &after.projects) {
        (_, None) => false,
        (None, Some(_)) => true,
        (Some(before), Some(after)) => before.iter().any(|id| !after.contains(id)),
    };
    most(after) < most(before) || fewer
}

impl Registry {
    /// Where the open workspace's link `id` is in the file.
    fn index_of(&self, id: &str) -> Option<usize> {
        self.stored
            .bots
            .iter()
            .position(|bot| crypto::same(&bot.id, id) && self.open(&bot.profile))
    }

    /// Saves after `index` was changed from `before`; a save that fails leaves the link as it was.
    fn save_bot(&mut self, index: usize, before: Bot) -> Result<(), RegistryError> {
        if self.stored.bots[index] == before {
            return Ok(());
        }
        self.save().inspect_err(|_| {
            self.stored.bots[index] = before;
        })
    }

    /// Sets what the open workspace's bot link `id` may do from its next step on. `None`: no such
    /// link, or an automation, which has no rights to set.
    pub fn set_bot_rights(
        &mut self,
        id: &str,
        set: BotRights,
    ) -> Result<Option<Changed>, RegistryError> {
        let Some(index) = self
            .index_of(id)
            .filter(|index| self.stored.bots[*index].hook.is_none())
        else {
            return Ok(None);
        };
        let before = self.stored.bots[index].clone();
        let rights = set.rights.coherent();
        let bot = &mut self.stored.bots[index];
        bot.full = rights.full;
        bot.read_only = rights.read_only;
        bot.approve = rights.approve;
        bot.full_access = rights.full_access;
        bot.ship = rights.ship;
        bot.ship_unasked = rights.ship_unasked;
        bot.forms = rights.forms;
        bot.projects = set.projects.map(kept_projects);
        bot.day_limit = set.day_limit;
        let narrower = narrower(&before, bot);
        // Kept with the change itself: a computer that goes off in the next moment still knows
        // what is left to do.
        bot.lowering |= narrower;
        self.save_bot(index, before)?;
        Ok(Some(Changed { narrower }))
    }

    /// Pauses the open workspace's bot link `id`, or every one, or lets them go on. An
    /// automation is not a bot: it is left alone unless it is named. Answers the links that
    /// changed.
    pub fn set_paused(
        &mut self,
        id: Option<&str>,
        paused: bool,
    ) -> Result<Vec<String>, RegistryError> {
        let before = self.stored.bots.clone();
        let scope = self.scope.clone();
        let mut changed = Vec::new();
        for bot in &mut self.stored.bots {
            let meant = match id {
                Some(id) => crypto::same(&bot.id, id),
                None => bot.hook.is_none(),
            };
            if meant && !scope.is_empty() && bot.profile == scope && bot.paused != paused {
                bot.paused = paused;
                changed.push(bot.id.clone());
            }
        }
        if !changed.is_empty()
            && let Err(error) = self.save()
        {
            self.stored.bots = before;
            return Err(error);
        }
        Ok(changed)
    }

    /// Whether the open workspace has the link `id`, however it stands.
    pub fn has_link(&self, id: &str) -> bool {
        self.index_of(id).is_some()
    }

    /// How the open workspace's link `id` stands now. An automation a bot made stands as that bot
    /// does: still while it is paused, gone when the bot is or does not see the automation's
    /// project any more, and otherwise with no more projects than the bot sees.
    pub fn standing(&self, id: &str) -> Standing {
        let Some(index) = self.index_of(id) else {
            return Standing::Gone;
        };
        let bot = &self.stored.bots[index];
        if bot.paused {
            return Standing::Paused;
        }
        let mut projects = bot.projects.clone();
        if let Some(hook) = bot.hook.as_ref().filter(|hook| hook.made_by.is_some()) {
            let Some(maker) = self
                .maker_of(index)
                .map(|index| &self.stored.bots[index])
                .filter(|maker| maker.sees(&hook.project) && !maker.read_only)
            else {
                return Standing::Gone;
            };
            if maker.paused {
                return Standing::Paused;
            }
            projects.clone_from(&maker.projects);
        }
        Standing::Open {
            rights: Rights::of(bot),
            projects,
        }
    }

    /// Where the link is that made the automation at `index`; none for a bot, for the person's
    /// own automation, and for one whose bot is gone.
    fn maker_of(&self, index: usize) -> Option<usize> {
        let made_by = self.stored.bots[index].hook.as_ref()?.made_by.as_ref()?;
        self.index_of(made_by)
    }

    /// Whose day a start of link `id` counts against: its own, or its maker's for an automation a
    /// bot made. Otherwise a bot could give itself more by making one.
    fn counted_for(&self, id: &str) -> Option<usize> {
        let index = self.index_of(id)?;
        Some(self.maker_of(index).unwrap_or(index))
    }

    /// Counts one start of link `id` on `today`. `limited`: the link's day decides; otherwise it
    /// is counted and never refused. The error is how many a day the link has.
    pub fn take_start(&mut self, id: &str, today: u32, limited: bool) -> Result<(), u32> {
        let Some(index) = self.counted_for(id) else {
            return Ok(());
        };
        let bot = &mut self.stored.bots[index];
        if limited && bot.starts_left(today) == Some(0) {
            return Err(bot.day_limit.unwrap_or_default());
        }
        bot.day = Some(Day {
            on: today,
            starts: bot.started_on(today).saturating_add(1),
        });
        // A count that cannot be saved holds as long as Ghost runs.
        let _ = self.save();
        Ok(())
    }

    /// Gives back a start of link `id` on `today` that came to nothing.
    pub fn give_start(&mut self, id: &str, today: u32) {
        let Some(index) = self.counted_for(id) else {
            return;
        };
        let bot = &mut self.stored.bots[index];
        let started = bot.started_on(today);
        if started > 0 {
            bot.day = Some(Day {
                on: today,
                starts: started - 1,
            });
            let _ = self.save();
        }
    }

    /// Link `id` was paused when `chat` had something to tell it.
    pub fn miss(&mut self, id: &str, chat: &str) {
        let Some(index) = self.index_of(id) else {
            return;
        };
        let missed = &mut self.stored.bots[index].missed;
        if missed.last().is_some_and(|last| last == chat) {
            return;
        }
        missed.retain(|kept| kept != chat);
        missed.push(chat.to_owned());
        let extra = missed.len().saturating_sub(MAX_FOLLOWING);
        missed.drain(..extra);
        let _ = self.save();
    }

    /// What the open workspace's links missed while they were paused, for those that go on: each
    /// link with its chats. It is told now, so it is not kept any longer.
    pub fn take_missed(&mut self) -> Vec<(String, Vec<String>)> {
        let going_on: Vec<String> = self
            .bots()
            .into_iter()
            .filter(|bot| !bot.missed.is_empty())
            .filter(|bot| matches!(self.standing(&bot.id), Standing::Open { .. }))
            .map(|bot| bot.id.clone())
            .collect();
        let taken: Vec<(String, Vec<String>)> = self
            .stored
            .bots
            .iter_mut()
            .filter(|bot| going_on.contains(&bot.id))
            .map(|bot| (bot.id.clone(), std::mem::take(&mut bot.missed)))
            .collect();
        if !taken.is_empty() {
            let _ = self.save();
        }
        taken
    }

    /// The open workspace's links whose chats are still to be held to what the link may do now.
    pub fn lowering(&self) -> Vec<String> {
        self.bots()
            .into_iter()
            .filter(|bot| bot.lowering)
            .map(|bot| bot.id.clone())
            .collect()
    }

    /// Every chat of link `id` is held to what it may do.
    pub fn lowered(&mut self, id: &str) {
        if let Some(index) = self.index_of(id)
            && self.stored.bots[index].lowering
        {
            self.stored.bots[index].lowering = false;
            let _ = self.save();
        }
    }

    /// The chats of the tasks link `id` started and of their reviews: its doing, for a link from
    /// before the workspace kept books of that.
    pub fn task_chats(&self, id: &str) -> Vec<String> {
        self.stored
            .tasks
            .iter()
            .filter(|task| task.by == By::Bot && task.bot == id)
            .flat_map(|task| std::iter::once(task.builder.clone()).chain(task.reviewer.clone()))
            .collect()
    }

    /// The open workspace's link `id` as its messages are signed.
    pub fn sender_of(&self, id: &str) -> PromptSender {
        self.index_of(id).map_or_else(
            || PromptSender {
                id: id.to_owned(),
                ..PromptSender::default()
            },
            |index| {
                let bot = &self.stored.bots[index];
                PromptSender {
                    id: bot.id.clone(),
                    name: bot.name.clone(),
                    kind: if bot.hook.is_some() {
                        "automation".into()
                    } else {
                        bot.kind.clone()
                    },
                }
            },
        )
    }

    /// Whether the open workspace's link `id` is one a person's own automation runs under, not a
    /// bot.
    pub fn is_automation(&self, id: &str) -> bool {
        self.index_of(id)
            .is_some_and(|index| self.stored.bots[index].hook.is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::registry::Hook;

    fn fresh() -> (tempfile::TempDir, Registry) {
        let folder = tempfile::tempdir().unwrap();
        let mut registry = Registry::load(&folder.path().join("remote.json")).unwrap();
        registry.set_scope("work");
        (folder, registry)
    }

    fn again(folder: &tempfile::TempDir, scope: &str) -> Registry {
        let mut registry = Registry::load(&folder.path().join("remote.json")).unwrap();
        registry.set_scope(scope);
        registry
    }

    const EVERYTHING: Rights = Rights {
        full: true,
        read_only: false,
        approve: true,
        full_access: true,
        ship: true,
        ship_unasked: true,
        forms: true,
    };

    #[test]
    fn a_links_rights_are_changed_kept_and_made_coherent() {
        let (folder, mut registry) = fresh();
        let id = registry.add_bot("Grok", Rights::CHATS, 1).unwrap().id;
        // A new link has Ghost's own number; what its owner sets replaces all of it.
        assert_eq!(registry.bots()[0].day_limit, Some(DAY_LIMIT));
        let set = BotRights {
            rights: EVERYTHING,
            projects: Some(vec!["p2".into(), "p1".into(), "p2".into(), String::new()]),
            day_limit: Some(3),
        };
        let changed = registry.set_bot_rights(&id, set).unwrap().unwrap();
        // Seeing fewer projects is less than before, whatever else it may now do.
        assert!(changed.narrower && registry.lowering() == [id.clone()]);
        let kept = again(&folder, "work");
        let bot = kept.bots()[0].clone();
        assert_eq!(bot.projects, Some(vec!["p2".into(), "p1".into()]));
        assert_eq!((bot.day_limit, bot.lowering), (Some(3), true));
        let rights = Rights::of(&bot);
        // Approving in its own chat takes an address that proved who it is.
        assert_eq!(
            rights,
            Rights {
                forms: false,
                ..EVERYTHING
            }
        );
        let mut registry = kept;
        registry.lowered(&id);
        assert!(registry.lowering().is_empty());
        // Reading only beats everything else that was sent with it.
        let set = BotRights {
            rights: Rights {
                read_only: true,
                ..EVERYTHING
            },
            projects: None,
            day_limit: None,
        };
        assert!(registry.set_bot_rights(&id, set).unwrap().unwrap().narrower);
        let bot = registry.bots()[0].clone();
        assert_eq!(
            Rights::of(&bot),
            Rights {
                read_only: true,
                ..Rights::CHATS
            }
        );
        assert_eq!((bot.projects.clone(), bot.day_limit), (None, None));
        // Widening is no reason to touch a chat.
        registry.lowered(&id);
        let set = BotRights {
            rights: EVERYTHING,
            projects: None,
            day_limit: None,
        };
        assert!(!registry.set_bot_rights(&id, set).unwrap().unwrap().narrower);
        assert!(registry.lowering().is_empty());
    }

    #[test]
    fn only_a_bot_of_the_open_workspace_is_changed_or_paused() {
        let (folder, mut registry) = fresh();
        let id = registry.add_bot("Grok", Rights::FULL, 1).unwrap().id;
        let hook = Hook {
            project: "p1".into(),
            instruction: "Look".into(),
            starts: Vec::new(),
            last_error: None,
            made_by: None,
        };
        let automation = registry.add_hook("Errors", hook, 1).unwrap().id;
        assert_eq!(
            registry
                .bots()
                .iter()
                .find(|bot| bot.id == automation)
                .unwrap()
                .day_limit,
            None
        );
        assert!(
            registry
                .set_bot_rights(&automation, BotRights::default())
                .unwrap()
                .is_none()
        );
        let mut elsewhere = again(&folder, "home");
        assert!(
            elsewhere
                .set_bot_rights(&id, BotRights::default())
                .unwrap()
                .is_none()
        );
        assert!(elsewhere.set_paused(Some(&id), true).unwrap().is_empty());
        assert!(elsewhere.set_paused(None, true).unwrap().is_empty());
        assert_eq!(elsewhere.standing(&id), Standing::Gone);
        // Every bot is paused at once; the person's own automation is not one.
        assert_eq!(
            registry.set_paused(None, true).unwrap(),
            std::slice::from_ref(&id)
        );
        assert_eq!(registry.standing(&id), Standing::Paused);
        assert!(matches!(
            registry.standing(&automation),
            Standing::Open { .. }
        ));
        assert!(registry.set_paused(None, true).unwrap().is_empty());
        // It holds after a restart, and lets go one by one.
        let mut registry = again(&folder, "work");
        assert_eq!(registry.standing(&id), Standing::Paused);
        assert_eq!(
            registry.set_paused(Some(&id), false).unwrap(),
            std::slice::from_ref(&id)
        );
        assert!(matches!(registry.standing(&id), Standing::Open { .. }));
    }

    #[test]
    fn an_automation_a_bot_made_stands_as_the_bot_does() {
        let (_folder, mut registry) = fresh();
        let id = registry.add_bot("Grok", Rights::FULL, 1).unwrap().id;
        let hook = Hook {
            project: "p1".into(),
            instruction: "Look".into(),
            starts: Vec::new(),
            last_error: None,
            made_by: Some(id.clone()),
        };
        let automation = registry.add_hook("Errors", hook, 1).unwrap().id;
        let open =
            |registry: &Registry| matches!(registry.standing(&automation), Standing::Open { .. });
        assert!(open(&registry));
        registry.set_paused(Some(&id), true).unwrap();
        assert_eq!(registry.standing(&automation), Standing::Paused);
        registry.set_paused(Some(&id), false).unwrap();
        let sees = |projects: Option<Vec<String>>| BotRights {
            rights: Rights::FULL,
            projects,
            day_limit: None,
        };
        registry
            .set_bot_rights(&id, sees(Some(vec!["p2".into()])))
            .unwrap();
        assert_eq!(registry.standing(&automation), Standing::Gone);
        // It reaches no more than the bot does.
        registry
            .set_bot_rights(&id, sees(Some(vec!["p1".into()])))
            .unwrap();
        assert!(matches!(
            registry.standing(&automation),
            Standing::Open { projects: Some(projects), .. } if projects == ["p1"]
        ));
        // What it starts is the bot's day, so making automations gives a bot no more.
        let two = BotRights {
            day_limit: Some(2),
            ..sees(None)
        };
        registry.set_bot_rights(&id, two).unwrap();
        assert_eq!(registry.take_start(&automation, 1, true), Ok(()));
        assert_eq!(registry.take_start(&id, 1, true), Ok(()));
        assert_eq!(registry.take_start(&automation, 1, true), Err(2));
        registry.give_start(&automation, 1);
        assert_eq!(registry.take_start(&id, 1, true), Ok(()));
        // What it missed while the bot was paused waits for the bot, not for itself.
        registry.miss(&automation, "c1");
        registry.set_paused(Some(&id), true).unwrap();
        assert!(registry.take_missed().is_empty());
        registry.set_paused(Some(&id), false).unwrap();
        assert_eq!(registry.take_missed().len(), 1);
        // It goes with the bot; the person's own stays.
        let own = Hook {
            project: "p1".into(),
            instruction: "Look".into(),
            starts: Vec::new(),
            last_error: None,
            made_by: None,
        };
        let own = registry.add_hook("Mine", own, 1).unwrap().id;
        registry.remove_bot(&id).unwrap();
        assert_eq!(registry.standing(&automation), Standing::Gone);
        assert_eq!(registry.bots().len(), 1);
        assert_eq!(registry.bots()[0].id, own);
    }

    #[test]
    fn a_day_has_its_starts_and_the_next_one_has_them_again() {
        let (folder, mut registry) = fresh();
        let id = registry.add_bot("Grok", Rights::CHATS, 1).unwrap().id;
        let set = BotRights {
            rights: Rights::CHATS,
            projects: None,
            day_limit: Some(2),
        };
        registry.set_bot_rights(&id, set).unwrap();
        let (monday, tuesday) = (20_261_228, 20_261_229);
        assert_eq!(registry.take_start(&id, monday, true), Ok(()));
        assert_eq!(registry.take_start(&id, monday, true), Ok(()));
        assert_eq!(registry.take_start(&id, monday, true), Err(2));
        // What came to nothing is given back, and never more than was taken.
        registry.give_start(&id, monday);
        assert_eq!(registry.bots()[0].started_on(monday), 1);
        assert_eq!(registry.take_start(&id, monday, true), Ok(()));
        // Work Ghost starts for the link (a review) counts and is not refused.
        assert_eq!(registry.take_start(&id, monday, false), Ok(()));
        assert_eq!(registry.bots()[0].started_on(monday), 3);
        assert_eq!(registry.bots()[0].starts_left(monday), Some(0));
        // It is kept over a restart, and the day after begins at nothing.
        let mut registry = again(&folder, "work");
        assert_eq!(registry.take_start(&id, monday, true), Err(2));
        registry.give_start(&id, tuesday);
        assert_eq!(registry.bots()[0].started_on(tuesday), 0);
        assert_eq!(registry.take_start(&id, tuesday, true), Ok(()));
        assert_eq!(registry.bots()[0].started_on(tuesday), 1);
        // A link without a limit is counted all the same.
        let set = BotRights {
            rights: Rights::CHATS,
            projects: None,
            day_limit: None,
        };
        registry.set_bot_rights(&id, set).unwrap();
        for _ in 0..50 {
            assert_eq!(registry.take_start(&id, tuesday, true), Ok(()));
        }
        assert_eq!(registry.bots()[0].started_on(tuesday), 51);
        assert_eq!(registry.bots()[0].starts_left(tuesday), None);
    }

    #[test]
    fn what_a_card_sends_becomes_a_links_rights() {
        let sent = ghost_protocol::remote::RemoteBotRights {
            full_access: true,
            ship_unasked: true,
            ..Default::default()
        };
        // Neither means anything without what it needs, and no number is Ghost's own.
        assert_eq!(
            BotRights::from(sent.clone()),
            BotRights {
                rights: Rights::CHATS,
                projects: None,
                day_limit: Some(DAY_LIMIT),
            }
        );
        for (day_limit, kept) in [
            (Some(0), None),
            (Some(5), Some(5)),
            (Some(100_000), Some(DAY_LIMIT_MOST)),
        ] {
            let sent = ghost_protocol::remote::RemoteBotRights {
                day_limit,
                ..sent.clone()
            };
            assert_eq!(BotRights::from(sent).day_limit, kept);
        }
    }

    #[test]
    fn a_paused_link_keeps_what_it_missed_once_each_and_is_told_when_it_goes_on() {
        let (_folder, mut registry) = fresh();
        let id = registry.add_bot("Grok", Rights::CHATS, 1).unwrap().id;
        registry.set_paused(Some(&id), true).unwrap();
        for chat in ["c1", "c2", "c1", "c1"] {
            registry.miss(&id, chat);
        }
        assert!(registry.take_missed().is_empty());
        registry.set_paused(Some(&id), false).unwrap();
        assert_eq!(
            registry.take_missed(),
            [(id.clone(), vec!["c2".to_owned(), "c1".to_owned()])]
        );
        assert!(registry.take_missed().is_empty());
        for n in 0..MAX_FOLLOWING + 5 {
            registry.miss(&id, &format!("m{n}"));
        }
        assert_eq!(registry.bots()[0].missed.len(), MAX_FOLLOWING);
    }

    /// A file from before any of this: every link in it goes on exactly as it was, and is
    /// written back without a word it did not have.
    #[test]
    fn a_link_from_before_keeps_what_it_has() {
        let (folder, mut registry) = fresh();
        let id = registry.add_bot("Grok", EVERYTHING, 1).unwrap().id;
        drop(registry);
        let path = folder.path().join("remote.json");
        let mut file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let bot = file["bots"][0].as_object_mut().unwrap();
        for new in ["ship", "ship_unasked", "forms", "day_limit"] {
            bot.remove(new);
        }
        let before = file.clone();
        std::fs::write(&path, serde_json::to_vec_pretty(&file).unwrap()).unwrap();
        let mut registry = again(&folder, "work");
        assert_eq!(
            registry.standing(&id),
            Standing::Open {
                rights: Rights {
                    full: true,
                    approve: true,
                    full_access: true,
                    ..Rights::CHATS
                },
                projects: None,
            }
        );
        assert_eq!(registry.bots()[0].day_limit, None);
        assert_eq!(registry.sender_of(&id).name, "Grok");
        registry.set_keep_awake(true).unwrap();
        let mut after: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        after.as_object_mut().unwrap().remove("keep_awake");
        assert_eq!(after, before);
    }
}
