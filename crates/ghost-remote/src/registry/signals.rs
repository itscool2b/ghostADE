//! The open workspace's bot links as their boxes see them: who follows which chat, where each is
//! woken, and what one that was paused is still to be told.

use super::{Bot, Registry, Standing, Task, expired};
use crate::{bot::Rights, callback::Callback};

/// Where a link's bot is woken from outside.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Way {
    pub callback: Callback,
    /// The bot gave the address itself, with `wake_me`.
    pub given: bool,
}

/// A bot link that hears things.
#[derive(Debug, Clone)]
pub struct Listener {
    pub id: String,
    pub name: String,
    pub rights: Rights,
    pub way: Option<Way>,
    pub paused: bool,
    /// Unused for so long that its address is refused: nothing is sent to it either.
    pub expired: bool,
    pub following: Vec<String>,
    pub brief_hour: Option<u8>,
    pub ask_assistant: bool,
}

impl Listener {
    fn of(bot: &Bot, now: i64) -> Self {
        Self {
            id: bot.id.clone(),
            name: bot.name.clone(),
            rights: Rights::of(bot),
            way: bot.way(),
            paused: bot.paused,
            expired: expired(bot, now),
            following: bot.following.clone(),
            brief_hour: bot.brief_hour,
            ask_assistant: bot.ask_assistant && !bot.read_only,
        }
    }

    pub fn follows(&self, chat: &str) -> bool {
        self.following.iter().any(|followed| followed == chat)
    }

    /// Whether what waits for it is sent now.
    pub fn reached(&self) -> bool {
        self.way.is_some() && !self.paused && !self.expired
    }
}

impl Bot {
    /// Where it is woken: what its person typed comes before what the bot gave.
    pub fn way(&self) -> Option<Way> {
        self.callback.clone().map(|callback| Way {
            callback,
            given: self.callback_given,
        })
    }
}

impl Registry {
    /// The open workspace's bots, however they stand. An automation only starts tasks and hears
    /// nothing.
    pub fn listeners(&self, now: i64) -> Vec<Listener> {
        self.bots()
            .into_iter()
            .filter(|bot| bot.hook.is_none())
            .map(|bot| Listener::of(bot, now))
            .collect()
    }

    /// The open workspace's bot link `id`, as it hears.
    pub fn listener(&self, id: &str, now: i64) -> Option<Listener> {
        self.bots()
            .into_iter()
            .find(|bot| bot.id == id && bot.hook.is_none())
            .map(|bot| Listener::of(bot, now))
    }

    /// Whether the open workspace's bot link `id` is told of `chat`.
    pub fn follows(&self, id: &str, chat: &str) -> bool {
        self.bots()
            .into_iter()
            .any(|bot| bot.id == id && bot.following.iter().any(|followed| followed == chat))
    }

    /// Whether a bot of the open workspace is told of any chat, or will be of its first: it says
    /// where it is woken.
    pub fn anybody_hears(&self) -> bool {
        self.bots()
            .into_iter()
            .any(|bot| bot.hook.is_none() && (!bot.following.is_empty() || bot.way().is_some()))
    }

    /// Whether a bot of the open workspace is told of `chat`, or its review waits for its end.
    pub fn listened_to(&self, chat: &str) -> bool {
        self.bots()
            .into_iter()
            .any(|bot| bot.hook.is_none() && bot.following.iter().any(|kept| kept == chat))
            || self.review_due(chat).is_some()
    }

    /// The task `chat` does the work of, when its review has not begun.
    pub fn review_due(&self, chat: &str) -> Option<Task> {
        self.task_of(chat).filter(|task| {
            self.goes_on(task.here)
                && task.builder == chat
                && task.review_agent.is_some()
                && task.reviewer.is_none()
        })
    }

    /// The tasks of the open workspace whose review has not begun.
    pub fn reviews_due(&self) -> Vec<Task> {
        self.stored
            .tasks
            .iter()
            .filter(|task| {
                task.review_agent.is_some()
                    && task.reviewer.is_none()
                    && self.goes_on(task.here)
                    && self.owner_open(task.by, &task.bot)
            })
            .cloned()
            .collect()
    }

    /// What the open workspace's links that go on after a pause missed: each link with its chats.
    /// It stays noted until they were told ([`Registry::told_missed`]).
    pub fn missed(&self) -> Vec<(String, Vec<String>)> {
        self.bots()
            .into_iter()
            .filter(|bot| !bot.missed.is_empty())
            .filter(|bot| matches!(self.standing(&bot.id), Standing::Open { .. }))
            .map(|bot| (bot.id.clone(), bot.missed.clone()))
            .collect()
    }

    /// Whether link `id` still has to be told what it missed.
    pub fn has_missed(&self, id: &str) -> bool {
        self.bots()
            .into_iter()
            .any(|bot| bot.id == id && !bot.missed.is_empty())
    }

    /// What the open workspace's link `id` missed in `chats` is in its box now.
    pub fn told_missed(&mut self, id: &str, chats: &[String]) {
        let Some(index) = self.index_of(id) else {
            return;
        };
        let missed = &mut self.stored.bots[index].missed;
        let before = missed.len();
        missed.retain(|chat| !chats.contains(chat));
        if missed.len() != before {
            let _ = self.save();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        bot::Rights,
        callback::CallbackKind,
        registry::{By, Hook},
    };

    fn fresh() -> (tempfile::TempDir, Registry) {
        let folder = tempfile::tempdir().unwrap();
        let mut registry = Registry::load(&folder.path().join("remote.json")).unwrap();
        registry.set_scope("work");
        (folder, registry)
    }

    fn task(bot: &str, builder: &str) -> Task {
        Task {
            bot: bot.into(),
            builder: builder.into(),
            folder_id: "f1".into(),
            goal: "Do it".into(),
            branch: Some("ghost/do-it".into()),
            path: None,
            base: None,
            review_agent: Some("codex".into()),
            reviewer: None,
            created_at: 1,
            by: By::Bot,
            asks: false,
            here: false,
            access: None,
        }
    }

    #[test]
    fn a_link_hears_of_what_it_follows_whether_it_can_be_woken_or_not() {
        let (_folder, mut registry) = fresh();
        let awake = registry.add_bot("Grok", Rights::CHATS, 1).unwrap().id;
        let quiet = registry.add_bot("Muse", Rights::CHATS, 1).unwrap().id;
        assert!(!registry.anybody_hears());
        let place = Callback {
            kind: CallbackKind::Webhook,
            url: "https://bot.example/hook".into(),
            channel: None,
            to: None,
        };
        registry
            .set_bot_callback(&awake, Some(place.clone()))
            .unwrap();
        assert!(registry.anybody_hears(), "it will");
        registry.set_bot_callback(&awake, None).unwrap();
        assert!(!registry.anybody_hears());
        registry.follow(&quiet, "c1");
        assert!(registry.anybody_hears(), "whether it can be woken or not");
        registry.set_bot_callback(&awake, Some(place)).unwrap();
        assert!(registry.follows(&quiet, "c1") && !registry.follows(&awake, "c1"));
        assert!(registry.listened_to("c1") && !registry.listened_to("c2"));

        let hears: Vec<(bool, bool)> = registry
            .listeners(1)
            .iter()
            .map(|link| (link.reached(), link.follows("c1")))
            .collect();
        assert_eq!(hears, [(true, false), (false, true)]);
        registry.set_paused(Some(&awake), true).unwrap();
        assert!(!registry.listener(&awake, 1).unwrap().reached(), "paused");
        registry.set_paused(Some(&awake), false).unwrap();
        let later = 1 + crate::registry::BOT_IDLE_EXPIRY_MS + 1;
        assert!(
            !registry.listener(&awake, later).unwrap().reached(),
            "unused"
        );
        // Another workspace's links are not here.
        registry.set_scope("home");
        assert!(registry.listeners(1).is_empty());
        assert!(!registry.anybody_hears() && !registry.listened_to("c1"));
    }

    #[test]
    fn an_automation_hears_nothing() {
        let (_folder, mut registry) = fresh();
        let hook = Hook {
            project: "p1".into(),
            instruction: "Fix it".into(),
            starts: Vec::new(),
            last_error: None,
            made_by: None,
        };
        let hook = registry.add_hook("Mail", hook, 1).unwrap().id;
        registry.follow(&hook, "c1");
        assert!(registry.listeners(1).is_empty());
        assert!(registry.listener(&hook, 1).is_none());
        assert!(!registry.anybody_hears() && !registry.listened_to("c1"));
    }

    #[test]
    fn a_task_waits_for_its_review_until_it_has_one() {
        let (_folder, mut registry) = fresh();
        registry.set_enabled(true).expect("on");
        let bot = registry.add_bot("Grok", Rights::CHATS, 1).unwrap().id;
        registry.add_task(task(&bot, "c1"));
        registry.add_task(Task {
            review_agent: None,
            ..task(&bot, "c2")
        });
        assert!(registry.review_due("c1").is_some() && registry.review_due("c2").is_none());
        assert!(registry.listened_to("c1") && !registry.listened_to("c2"));
        assert_eq!(registry.reviews_due().len(), 1);
        registry.set_reviewer("c1", "c3");
        assert!(registry.review_due("c1").is_none() && registry.review_due("c3").is_none());
        assert!(registry.reviews_due().is_empty());
    }

    #[test]
    fn what_a_paused_link_missed_stays_noted_until_it_was_told() {
        let (folder, mut registry) = fresh();
        let bot = registry.add_bot("Grok", Rights::CHATS, 1).unwrap().id;
        registry.set_paused(Some(&bot), true).unwrap();
        registry.miss(&bot, "c1");
        registry.miss(&bot, "");
        assert!(registry.missed().is_empty(), "it is paused still");
        assert!(registry.has_missed(&bot));
        registry.set_paused(Some(&bot), false).unwrap();
        let missed = registry.missed();
        assert_eq!(
            missed,
            [(bot.clone(), vec!["c1".to_owned(), String::new()])]
        );
        // Ghost closed before it was told: it is still to be told.
        drop(registry);
        let mut registry = Registry::load(&folder.path().join("remote.json")).unwrap();
        registry.set_scope("work");
        assert_eq!(registry.missed(), missed);
        // Something else was missed in the meantime, which is told next.
        registry.miss(&bot, "c2");
        registry.told_missed(&bot, &missed[0].1);
        assert_eq!(registry.missed(), [(bot.clone(), vec!["c2".to_owned()])]);
        registry.told_missed(&bot, &["c2".to_owned()]);
        assert!(registry.missed().is_empty() && !registry.has_missed(&bot));
    }
}
