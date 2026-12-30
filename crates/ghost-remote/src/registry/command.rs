//! The link the `ghost` command acts through (`docs/command.md`): made when its person turns the
//! command on, one for each workspace. It is a bot link like any other, with the same rights,
//! projects, day, pause and page, and two things of its own. It is good on this computer only: the
//! relay never hears of it, and nothing that comes through the relay is taken for it. And its
//! person says whether an agent inside a chat may use it.

use super::{Bot, NewBot, Registry, RegistryError};
use crate::{bot::Rights, crypto};

/// What the command's link is linked as ([`Bot::kind`]).
pub const COMMAND: &str = "command";
/// What it is called.
const NAME: &str = "Terminal";
/// How many chats and turns it may start in a day unless its person says otherwise. Every message
/// typed and every prompt a program sends is one, so a bot's day would be over before noon.
pub const COMMAND_DAY: u32 = 200;

impl Bot {
    pub fn extension(&self) -> Option<&str> {
        self.kind.strip_prefix("extension:")
    }

    /// Whether it is good on this computer only.
    pub fn here_only(&self) -> bool {
        self.local_helper || self.kind == COMMAND || self.extension().is_some()
    }
}

impl Registry {
    pub fn extension(&self, id: &str) -> Option<&str> {
        self.index_of(id)
            .and_then(|idx| self.stored.bots[idx].extension())
    }
    pub fn extension_id(&self, extension: &str) -> Option<String> {
        self.bots()
            .into_iter()
            .find(|bot| bot.extension() == Some(extension))
            .map(|bot| bot.id.clone())
    }
    /// A new process can reuse the day and audit history. A previous token never crosses restarts.
    pub fn start_extension(
        &mut self,
        extension: &str,
        name: &str,
        set: super::BotRights,
        now: i64,
    ) -> Result<NewBot, RegistryError> {
        if let Some(id) = self.extension_id(extension) {
            self.set_bot_rights(&id, set)?;
            return self.renew_bot(&id, now)?.ok_or(RegistryError::NoWorkspace);
        }
        self.add(name, set.rights, now, |bot| {
            bot.kind = format!("extension:{extension}");
            bot.projects = set.projects;
            bot.day_limit = set.day_limit;
        })
    }

    /// The open workspace's own link of the `ghost` command, while the command is on.
    pub fn command(&self) -> Option<&Bot> {
        self.bots().into_iter().find(|bot| bot.kind == COMMAND)
    }

    /// Turns the command on for the open workspace: a link of its own with the chats and full
    /// control, which answers nothing an agent asks and never gives full access. One that is there
    /// keeps what its person set and gets a new token, so an old one is worth nothing.
    pub fn turn_command_on(&mut self, now: i64) -> Result<NewBot, RegistryError> {
        if let Some(id) = self.command().map(|bot| bot.id.clone())
            && let Some(renewed) = self.renew_bot(&id, now)?
        {
            return Ok(renewed);
        }
        self.add(NAME, Rights::FULL, now, |bot| {
            bot.kind = COMMAND.to_owned();
            bot.day_limit = Some(COMMAND_DAY);
        })
    }

    /// Lets agents inside chats use the open workspace's command, or stops them. `false`: the
    /// command is off.
    pub fn set_from_chats(&mut self, on: bool) -> Result<bool, RegistryError> {
        let Some(index) = (self.stored.bots.iter())
            .position(|bot| bot.kind == COMMAND && self.open(&bot.profile))
        else {
            return Ok(false);
        };
        let before = self.stored.bots[index].clone();
        self.stored.bots[index].from_chats = on;
        self.save_bot(index, before)?;
        Ok(true)
    }

    /// Whether the open workspace's link `id` is good on this computer only.
    pub fn here_only(&self, id: &str) -> bool {
        self.index_of(id)
            .is_some_and(|index| self.stored.bots[index].here_only())
    }

    /// Whether `hash` is still the hash of link `id`'s token, and the link in use: what a
    /// connection that stays open is asked at every step.
    pub fn holds(&self, id: &str, hash: &str, now: i64) -> bool {
        self.index_of(id).is_some_and(|index| {
            let bot = &self.stored.bots[index];
            crypto::same(&bot.token_hash, hash) && !super::expired(bot, now)
        })
    }

    /// Notes that link `id` is used by a connection that stays open: one step of it counts as one
    /// call. `failed`: it was answered with an error.
    pub fn used(&mut self, id: &str, now: i64, failed: bool) {
        let Some(index) = self.index_of(id) else {
            return;
        };
        let bot = &mut self.stored.bots[index];
        bot.calls = bot.calls.saturating_add(1);
        bot.failed = bot.failed.saturating_add(u64::from(failed));
        if bot.last_used_at.is_none_or(|last| now - last >= 60_000) {
            bot.last_used_at = Some(now);
            let _ = self.save();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{BOT_IDLE_EXPIRY_MS, MAX_BOTS, Standing};
    use super::*;

    const SITE: &str = "https://onghost.dev";

    fn fresh() -> (tempfile::TempDir, Registry) {
        let folder = tempfile::tempdir().unwrap();
        let mut registry = Registry::load(&folder.path().join("remote.json")).unwrap();
        registry.set_site(SITE);
        registry.set_scope("work");
        (folder, registry)
    }

    fn again(folder: &tempfile::TempDir, site: &str, scope: &str) -> Registry {
        let mut registry = Registry::load(&folder.path().join("remote.json")).unwrap();
        registry.set_site(site);
        registry.set_scope(scope);
        registry
    }

    #[test]
    fn the_command_begins_with_the_chats_and_full_control_and_no_say_over_what_is_asked() {
        let (folder, mut registry) = fresh();
        assert!(registry.command().is_none());
        assert!(!registry.set_from_chats(true).unwrap(), "it is off");
        let new = registry.turn_command_on(1).unwrap();
        let link = again(&folder, SITE, "work").command().cloned().unwrap();
        assert_eq!(
            (link.id.as_str(), link.name.as_str()),
            (&*new.id, "Terminal")
        );
        assert_eq!(Rights::of(&link), Rights::FULL);
        assert_eq!(link.day_limit, Some(COMMAND_DAY));
        assert!(!link.from_chats);
        assert!(link.here_only() && registry.here_only(&new.id));
        assert_eq!(link.projects, None);
        // The token is kept as a hash alone.
        let file = std::fs::read_to_string(folder.path().join("remote.json")).unwrap();
        assert!(!file.contains(&new.token));
    }

    #[test]
    fn turning_it_on_again_keeps_what_its_person_set_and_changes_its_token() {
        let (folder, mut registry) = fresh();
        let first = registry.turn_command_on(1).unwrap();
        assert!(registry.set_from_chats(true).unwrap());
        registry.set_paused(Some(&first.id), true).unwrap();
        let second = registry.turn_command_on(2).unwrap();
        assert_eq!(first.id, second.id);
        assert_ne!(first.token, second.token);
        assert_eq!(registry.bots().len(), 1);
        let hash = crypto::hash(&first.token);
        assert!(!registry.holds(&first.id, &hash, 2));
        assert!(registry.holds(&first.id, &crypto::hash(&second.token), 2));
        let link = again(&folder, SITE, "work").command().cloned().unwrap();
        assert!(link.from_chats && link.paused);
        assert_eq!(registry.standing(&first.id), Standing::Paused);
    }

    #[test]
    fn each_workspace_turns_it_on_for_itself() {
        let (folder, mut registry) = fresh();
        let work = registry.turn_command_on(1).unwrap();
        registry.set_scope("home");
        assert!(registry.command().is_none());
        assert!(!registry.here_only(&work.id), "another workspace's");
        assert!(!registry.holds(&work.id, &crypto::hash(&work.token), 1));
        let home = registry.turn_command_on(1).unwrap();
        assert_ne!(home.id, work.id);
        assert!(registry.set_from_chats(true).unwrap());
        let kept = again(&folder, SITE, "work").command().cloned().unwrap();
        assert!(!kept.from_chats, "the other workspace's own");
        registry.set_scope("");
        assert!(matches!(
            registry.turn_command_on(1),
            Err(RegistryError::NoWorkspace)
        ));
    }

    /// Its token never stood in an address of the website's, so a move of the website takes
    /// nothing from it; a bot's goes.
    #[test]
    fn it_stays_when_the_website_moves_and_takes_no_bots_place() {
        let (folder, mut registry) = fresh();
        let own = registry.turn_command_on(1).unwrap();
        for _ in 0..MAX_BOTS {
            registry.add_bot("Bot", Rights::CHATS, 1).unwrap();
        }
        assert!(matches!(
            registry.add_bot("Bot", Rights::CHATS, 1),
            Err(RegistryError::TooManyBots)
        ));
        registry.remove_bot(&own.id).unwrap();
        let own = registry.turn_command_on(1).unwrap();
        let moved = again(&folder, "https://elsewhere.test", "work");
        assert_eq!(moved.bots().len(), 1);
        assert_eq!(moved.command().unwrap().id, own.id);
    }

    #[test]
    fn a_connection_keeps_it_in_use_and_an_unused_one_runs_out() {
        let (_folder, mut registry) = fresh();
        let new = registry.turn_command_on(1).unwrap();
        let hash = crypto::hash(&new.token);
        let late = BOT_IDLE_EXPIRY_MS;
        registry.used(&new.id, late, false);
        registry.used(&new.id, late + 1, true);
        let link = registry.command().unwrap();
        assert_eq!((link.calls, link.failed), (2, 1));
        assert!(registry.holds(&new.id, &hash, late * 2));
        assert!(!registry.holds(&new.id, &hash, late * 2 + 1));
        registry.used("nobody", 1, false);
    }
}
