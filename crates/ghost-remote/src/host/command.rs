//! The `ghost` command's own link as the service keeps it (`docs/command.md`): turned on and off by
//! its person, and what a call through it may do by who makes it.
//!
//! The link says what the command may do at all. Who calls only ever takes away from that: an
//! agent inside a chat is refused unless the person let agents use the command, and then has the
//! chat tools and approves nothing; a caller this computer cannot place approves nothing either.
//! It is asked anew at every step, by the link's fence ([`super::bots`]).

use ghost_protocol::remote::RemoteBotRights;

use super::{Service, lock, now};
use crate::{
    backend::BackendError,
    bot::{Caller, Rights, within::Within},
    crypto,
    registry::{Registry, RegistryError, Standing},
};

/// What is said when the command is off, wherever it is used.
pub(super) const OFF: &str = "The ghost command is off. Turn it on in Ghost: Settings, Terminal, \"Use ghost in a terminal\".";
/// The same for one that ran out.
const UNUSED: &str = "The ghost command was not used for 90 days, so it is off. Turn it on again in Ghost: Settings, Terminal.";
pub(super) const PAUSED: &str =
    "The ghost command is paused, so nothing was done. Let it go on in Ghost: Settings, Terminal.";
/// What an agent inside a chat is told that its person did not let use the command.
pub(super) const IN_A_CHAT: &str = "Agents inside a chat may not use the ghost command. The person can let them in Ghost: Settings, Terminal.";
/// What is said before a workspace is open.
const STARTING: &str = "Ghost is still opening its workspace. Try again in a moment.";

/// What a link may do for one caller.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Reach {
    pub rights: Rights,
    /// The chat whose agent calls; none for anybody else.
    pub within: Option<Within>,
    /// The caller approves nothing through this link, whatever the link itself may approve. So
    /// what it starts asks before everything, later too, when nobody calls any more.
    pub asks: bool,
}

/// What link `bot` with `rights` may do for `from`. The command's own link is narrower for an
/// agent inside a chat, and no link lets one have a say over its own chat.
pub(super) fn reach(
    registry: &Registry,
    bot: &str,
    from: &Caller,
    rights: Rights,
) -> Result<Reach, BackendError> {
    match (registry.extension(bot), from) {
        (Some(id), Caller::Extension(caller)) if id == caller => {}
        (None, Caller::Extension(_)) | (Some(_), _) => {
            return Err(BackendError::new("removed", super::bots::REMOVED));
        }
        (None, _) => {}
    }
    let own = registry.command().filter(|link| link.id == bot);
    let within = |held| match from {
        Caller::Chat(chat) => Some(Within {
            chat: chat.clone(),
            held,
        }),
        _ => None,
    };
    let Some(own) = own else {
        return Ok(Reach {
            rights,
            within: within(false),
            asks: false,
        });
    };
    let (rights, asks) = match from {
        // Never through the relay: the link has no address there.
        Caller::Elsewhere | Caller::Extension(_) => {
            return Err(BackendError::new("removed", super::bots::REMOVED));
        }
        Caller::Person => (rights, false),
        Caller::Chat(_) if !own.from_chats => {
            return Err(BackendError::new("refused", IN_A_CHAT));
        }
        Caller::Chat(_) => {
            let chats = Rights {
                read_only: rights.read_only,
                ..Rights::CHATS
            };
            (chats, true)
        }
        // Whose program it is could not be found out: it is not taken for the person's where
        // that would let an agent approve something.
        Caller::Unknown => {
            let quiet = Rights {
                approve: false,
                full_access: false,
                ship: false,
                ship_unasked: false,
                forms: false,
                ..rights
            };
            (quiet, true)
        }
    };
    Ok(Reach {
        rights: rights.coherent(),
        within: within(true),
        asks,
    })
}

fn grant(given: &ghost_protocol::extensions::ExtensionGiven) -> crate::registry::BotRights {
    let r = given.rights.standing();
    RemoteBotRights {
        read_only: !r.chats,
        full: r.full,
        approve: r.approve,
        full_access: r.full_access,
        ship: r.ship,
        ship_unasked: r.ship_unasked,
        forms: false,
        projects: given.projects.clone(),
        day_limit: given.day_limit,
        ..Default::default()
    }
    .into()
}

/// The command as Settings shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Command {
    /// Its link, by which its page is opened.
    pub id: String,
    pub paused: bool,
    /// Agents inside chats may use it.
    pub from_chats: bool,
    /// It was not used for so long that it does nothing until it is turned on again.
    pub ran_out: bool,
    /// When it was last used, in Unix milliseconds.
    pub last_used_at: Option<i64>,
    pub rights: RemoteBotRights,
}

/// The command's link, just turned on: its id, and what goes into its file and nowhere else.
pub struct TurnedOn {
    pub id: String,
    secret: String,
}

impl TurnedOn {
    /// For the one place it goes: the link's file.
    pub fn secret(&self) -> &str {
        &self.secret
    }
}

impl std::fmt::Debug for TurnedOn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TurnedOn")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

impl Service {
    pub fn start_extension(
        &self,
        profile: &str,
        extension: &str,
        name: &str,
        given: &ghost_protocol::extensions::ExtensionGiven,
    ) -> Result<TurnedOn, RegistryError> {
        let mut registry = lock(&self.shared.registry);
        if registry.scope() != profile || given.rights.standing().none() {
            return Err(RegistryError::NoWorkspace);
        }
        let new = registry.start_extension(extension, name, grant(given), now())?;
        drop(registry);
        self.moved();
        Ok(TurnedOn {
            secret: format!("{}.{}", new.id, new.token),
            id: new.id,
        })
    }
    pub fn change_extension(
        &self,
        profile: &str,
        extension: &str,
        given: Option<&ghost_protocol::extensions::ExtensionGiven>,
    ) -> Result<(), RegistryError> {
        let mut registry = lock(&self.shared.registry);
        if registry.scope() != profile {
            return Err(RegistryError::NoWorkspace);
        }
        if let Some(id) = registry.extension_id(extension) {
            if let Some(given) = given.filter(|g| !g.rights.standing().none()) {
                registry.set_bot_rights(&id, grant(given))?;
            } else {
                registry.remove_bot(&id)?;
            }
        }
        drop(registry);
        self.moved();
        Ok(())
    }

    /// The open workspace's `ghost` command; none while it is off.
    pub fn command(&self) -> Option<Command> {
        let registry = lock(&self.shared.registry);
        let link = registry.command()?;
        let rights = Rights::of(link);
        Some(Command {
            id: link.id.clone(),
            paused: link.paused,
            from_chats: link.from_chats,
            ran_out: crate::registry::expired(link, now()),
            last_used_at: link.last_used_at,
            rights: RemoteBotRights {
                read_only: rights.read_only,
                full: rights.full,
                ship: rights.ship,
                ship_unasked: rights.ship_unasked,
                approve: rights.approve,
                forms: rights.forms,
                full_access: rights.full_access,
                projects: link.projects.clone(),
                day_limit: Some(link.day_limit.unwrap_or(0)),
                ..Default::default()
            },
        })
    }

    /// Turns the command on for the open workspace, or gives the one that is on a new token.
    /// Turning it off is removing its link ([`Service::remove_bot`]).
    pub fn turn_command_on(&self) -> Result<TurnedOn, RegistryError> {
        let new = lock(&self.shared.registry).turn_command_on(now())?;
        // A connection that came with the old token ends.
        self.moved();
        self.refresh();
        Ok(TurnedOn {
            secret: format!("{}.{}", new.id, new.token),
            id: new.id,
        })
    }

    /// Lets agents inside the open workspace's chats use the command, or stops them, from the
    /// next step of whatever they do. `false`: the command is off.
    pub fn let_chats_use_command(&self, on: bool) -> Result<bool, RegistryError> {
        let found = lock(&self.shared.registry).set_from_chats(on)?;
        if found {
            self.moved();
            (self.shared.config.changed)();
        }
        Ok(found)
    }
}

/// Which link the command goes through now, or why there is none for `from`.
pub(super) fn link(
    registry: &Registry,
    from: &Caller,
) -> Result<String, (&'static str, &'static str)> {
    if matches!(from, Caller::Extension(_)) {
        return Err(("removed", super::bots::REMOVED));
    }
    if registry.scope().is_empty() {
        return Err(("starting", STARTING));
    }
    let Some(link) = registry.command() else {
        return Err(("off", OFF));
    };
    if crate::registry::expired(link, now()) {
        return Err(("off", UNUSED));
    }
    if matches!(from, Caller::Chat(_)) && !link.from_chats {
        return Err(("refused", IN_A_CHAT));
    }
    Ok(link.id.clone())
}

/// Whether `from` may bring Ghost's window forward. The person may whether the command is on or
/// not: it changes nothing. An agent inside a chat may where it may use the command.
pub(super) fn may_show(registry: &Registry, from: &Caller) -> Result<(), &'static str> {
    if matches!(from, Caller::Extension(_)) {
        return Err(super::bots::REMOVED);
    }
    let Caller::Chat(_) = from else {
        return Ok(());
    };
    let link = registry.command().filter(|link| link.from_chats);
    match link.map(|link| registry.standing(&link.id)) {
        Some(Standing::Open { .. }) => Ok(()),
        Some(Standing::Paused) => Err(PAUSED),
        _ => Err(IN_A_CHAT),
    }
}

/// Whether `token` is link `id`'s, as a hash that a connection which stays open is held to.
pub(super) fn proven(registry: &Registry, id: &str, token: &str) -> Option<String> {
    let hash = crypto::hash(token);
    registry.holds(id, &hash, now()).then_some(hash)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn registry() -> (tempfile::TempDir, Registry) {
        let folder = tempfile::tempdir().unwrap();
        let mut registry = Registry::load(&folder.path().join("remote.json")).unwrap();
        registry.set_scope("work");
        (folder, registry)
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

    fn callers() -> [Caller; 4] {
        [
            Caller::Elsewhere,
            Caller::Person,
            Caller::Chat("c1".into()),
            Caller::Unknown,
        ]
    }

    #[test]
    fn an_extension_cannot_borrow_another_link_or_pass_its_own_to_another_program() {
        let (_folder, mut registry) = registry();
        let command = registry.turn_command_on(1).unwrap().id;
        let mut given = ghost_protocol::extensions::ExtensionGiven::default();
        given.rights.read = true;
        let new = registry
            .start_extension("answer", "My answer", grant(&given), 1)
            .unwrap();
        let caller = Caller::Extension("answer".into());
        assert!(registry.here_only(&new.id));
        assert!(link(&registry, &caller).is_err());
        assert!(may_show(&registry, &caller).is_err());
        assert!(reach(&registry, &command, &caller, EVERYTHING).is_err());
        let rights = registry.bot_rights(&new.id);
        assert!(
            reach(&registry, &new.id, &caller, rights)
                .unwrap()
                .rights
                .read_only
        );
        for from in callers()
            .into_iter()
            .chain([Caller::Extension("another".into())])
        {
            assert!(reach(&registry, &new.id, &from, rights).is_err());
        }
        let fresh = registry
            .start_extension("answer", "My answer", grant(&given), 2)
            .unwrap();
        assert_eq!(new.id, fresh.id);
        assert!(proven(&registry, &new.id, &new.token).is_none());
        registry.set_scope("another");
        assert!(registry.extension_id("answer").is_none());
    }

    /// Whoever calls, no caller has more than the link, and only the person has all of it.
    #[test]
    fn who_calls_only_takes_away() {
        let (_folder, mut registry) = registry();
        let own = registry.turn_command_on(1).unwrap().id;
        registry.set_from_chats(true).unwrap();
        let reads = Rights {
            read_only: true,
            ..Rights::default()
        };
        for rights in [EVERYTHING, Rights::FULL, Rights::CHATS, reads] {
            for from in callers() {
                let case = format!("{from:?} {rights:?}");
                let reached = reach(&registry, &own, &from, rights);
                match &from {
                    Caller::Elsewhere | Caller::Extension(_) => {
                        assert_eq!(reached.unwrap_err().code, "removed", "{case}");
                    }
                    Caller::Person => {
                        let reached = reached.unwrap();
                        assert_eq!(reached.rights, rights.coherent(), "{case}");
                        assert!(!reached.asks && reached.within.is_none(), "{case}");
                    }
                    Caller::Unknown => {
                        let reached = reached.unwrap();
                        let has = reached.rights;
                        assert!(!has.approve && !has.full_access && !has.ship, "{case}");
                        assert_eq!(has.full, rights.full, "{case}");
                        assert_eq!(has.read_only, rights.read_only, "{case}");
                        assert!(reached.asks && reached.within.is_none(), "{case}");
                    }
                    Caller::Chat(chat) => {
                        let reached = reached.unwrap();
                        let has = reached.rights;
                        assert!(!has.full && !has.approve && !has.full_access, "{case}");
                        assert!(!has.ship && !has.forms, "{case}");
                        assert_eq!(has.read_only, rights.read_only, "{case}");
                        assert!(reached.asks, "{case}");
                        let within = reached.within.unwrap();
                        assert!(within.held && within.chat == *chat, "{case}");
                    }
                }
            }
        }
    }

    #[test]
    fn an_agent_in_a_chat_uses_the_command_only_where_its_person_let_it() {
        let (_folder, mut registry) = registry();
        let chat = Caller::Chat("c1".into());
        assert_eq!(link(&registry, &Caller::Person), Err(("off", OFF)));
        assert_eq!(may_show(&registry, &chat), Err(IN_A_CHAT));
        assert_eq!(may_show(&registry, &Caller::Person), Ok(()));
        let own = registry.turn_command_on(now()).unwrap().id;
        assert_eq!(link(&registry, &Caller::Person), Ok(own.clone()));
        assert_eq!(link(&registry, &Caller::Unknown), Ok(own.clone()));
        assert_eq!(link(&registry, &chat), Err(("refused", IN_A_CHAT)));
        assert_eq!(may_show(&registry, &chat), Err(IN_A_CHAT));
        let refused = reach(&registry, &own, &chat, Rights::FULL).unwrap_err();
        assert_eq!((refused.code, &*refused.message), ("refused", IN_A_CHAT));
        registry.set_from_chats(true).unwrap();
        assert_eq!(link(&registry, &chat), Ok(own.clone()));
        assert_eq!(may_show(&registry, &chat), Ok(()));
        assert!(reach(&registry, &own, &chat, Rights::FULL).is_ok());
        registry.set_paused(Some(&own), true).unwrap();
        assert_eq!(may_show(&registry, &chat), Err(PAUSED));
        assert_eq!(may_show(&registry, &Caller::Unknown), Ok(()));
        registry.set_scope("");
        assert_eq!(
            link(&registry, &Caller::Person).unwrap_err().0,
            "starting",
            "no workspace yet"
        );
    }

    /// A link of a bot's keeps its rights whoever calls through it, and still gives an agent no say
    /// over its own chat.
    #[test]
    fn a_bots_link_is_as_wide_for_every_caller() {
        let (_folder, mut registry) = registry();
        registry.turn_command_on(1).unwrap();
        let bot = registry.add_bot("Hermes", EVERYTHING, 1).unwrap().id;
        for from in callers() {
            let reached = reach(&registry, &bot, &from, EVERYTHING).unwrap();
            assert_eq!(reached.rights, EVERYTHING, "{from:?}");
            assert!(!reached.asks);
            match from {
                Caller::Chat(chat) => {
                    let within = reached.within.unwrap();
                    assert!(within.chat == chat && !within.held);
                }
                _ => assert_eq!(reached.within, None),
            }
        }
    }

    #[test]
    fn one_that_ran_out_says_so() {
        let (_folder, mut registry) = registry();
        registry.turn_command_on(1).unwrap();
        assert_eq!(link(&registry, &Caller::Person), Err(("off", UNUSED)));
    }
}
