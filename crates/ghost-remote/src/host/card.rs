//! Signing bots in, for the running service. [`crate::card`] decides; this gives it a clock, the
//! relay, the window and the paired devices (`docs/remote-sessions.md`, "Signing a bot in").
//!
//! Every change goes through [`turn`]: the links and the card are locked together, something is done
//! with them, and only then, with nothing locked any more, is everybody told who shows what changed.

use std::sync::atomic::AtomicI64;

use ghost_protocol::remote::{
    RemoteBotCard, RemoteBotKey, RemoteBotQuestion, RemoteBotQuestionState, RemoteBotRights,
};
use tokio::sync::{Notify, mpsc::WeakUnboundedSender};

use super::{session::Context, *};
use crate::{
    card::{self, Desk, No, State, Up},
    registry::{Became, Bot, Question},
    wire::BotAsked,
};

/// How often the clock looks while something waits. The computer may have slept meanwhile, so it
/// never waits longer, and never so little that it does nothing else.
const LOOK: Duration = Duration::from_secs(5);
const BREATH: Duration = Duration::from_millis(250);
/// How many of the newest questions Settings is told of.
const SHOWN: usize = 16;

/// The card, and what stands around it.
pub(super) struct Cards {
    state: Mutex<State>,
    /// Wakes the clock: what it waits for changed.
    wake: Notify,
    /// For tests: the time is this much later.
    later: AtomicI64,
    /// Links that ended here, not by the window's own hand: the app has yet to forget what it keeps
    /// for them.
    gone: Mutex<Vec<Gone>>,
    /// Weak: the connection ends once everybody else let go of it.
    control: WeakUnboundedSender<Control>,
}

/// A link that is gone, and the workspace it was of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Gone {
    pub id: String,
    pub profile: String,
}

impl Gone {
    fn of(link: &Bot) -> Self {
        Self {
            id: link.id.clone(),
            profile: link.profile.clone(),
        }
    }
}

impl Cards {
    pub(super) fn new(control: WeakUnboundedSender<Control>, gone: Vec<Gone>) -> Self {
        Self {
            state: Mutex::new(State::default()),
            wake: Notify::new(),
            later: AtomicI64::new(0),
            gone: Mutex::new(gone),
            control,
        }
    }

    fn now(&self) -> i64 {
        now() + self.later.load(Ordering::Relaxed)
    }

    /// Has the clock look now.
    pub(super) fn nudge(&self) {
        self.wake.notify_one();
    }

    fn say(&self, control: Control) {
        if let Some(sender) = self.control.upgrade() {
            let _ = sender.send(control);
        }
    }
}

/// Ghost was started: nothing waits from the run before it. The links that ended with that.
pub(super) fn wake(registry: &mut Registry) -> Vec<Gone> {
    let before = registry.links().to_vec();
    registry.wake_questions(now());
    before
        .iter()
        .filter(|link| !registry.has(&link.id))
        .map(Gone::of)
        .collect()
}

/// What somebody shows of all this: they are told when it changed.
#[derive(PartialEq)]
struct Seen {
    links: Vec<Bot>,
    questions: Vec<Question>,
    card: Option<RemoteBotCard>,
    up: Option<Up>,
    unsaved: Option<String>,
}

impl Seen {
    fn of(registry: &Registry, state: &State, site: &str) -> Self {
        Self {
            links: registry.links().to_vec(),
            questions: registry.questions().to_vec(),
            card: state.shown(registry, site),
            up: state.up(registry),
            unsaved: registry.unsaved().map(str::to_owned),
        }
    }
}

/// Does one thing with the links and the card, both locked, and then tells everybody who shows what
/// changed: the relay, the window, the paired devices, and the app for what it keeps of a link that
/// ended. `by` is the paired device that answered, when one did.
///
/// Nobody holds a lock of the service while they call this.
pub(super) fn turn<T>(
    shared: &Shared,
    by: Option<&str>,
    change: impl FnOnce(&mut Desk<'_>) -> T,
) -> T {
    let done = step(shared, by, change);
    shared.card.nudge();
    done
}

fn step<T>(shared: &Shared, by: Option<&str>, change: impl FnOnce(&mut Desk<'_>) -> T) -> T {
    let site = &shared.config.site;
    let (done, before, after) = {
        let mut registry = lock(&shared.registry);
        let mut state = lock(&shared.card.state);
        let before = Seen::of(&registry, &state, site);
        let mut desk = Desk {
            registry: &mut registry,
            state: &mut state,
            now: shared.card.now(),
        };
        let done = change(&mut desk);
        desk.tick();
        (done, before, Seen::of(&registry, &state, site))
    };
    for link in &before.links {
        if !after.links.iter().any(|kept| kept.id == link.id) {
            forgotten(shared, link);
        }
    }
    // The relay hears of a link before it hears of the answer that hands it out: both are said by
    // `Serving::refresh`, in that order.
    shared.card.say(if before.links == after.links {
        Control::Card
    } else {
        Control::Refresh
    });
    if before != after {
        (shared.config.changed)();
    }
    match (&before.up, &after.up) {
        (Some(was), None) => {
            let answered = after.questions.iter().any(|question| {
                question.id == was.ask.id
                    && !matches!(question.became, Became::Open | Became::Expired)
            });
            notify::bot_answered(shared, &was.ask.id, by, answered);
        }
        (was, Some(up)) if was.as_ref().is_none_or(|was| was.ask.id != up.ask.id) => {
            notify::bot_asks(shared, up, shared.card.now());
        }
        _ => {}
    }
    done
}

/// What this run keeps of a link that ended goes with it.
fn forgotten(shared: &Shared, link: &Bot) {
    lock(&shared.told).remove(&link.id);
    lock(&shared.heard).retain(|(bot, _), _| *bot != link.id);
    lock(&shared.card.gone).push(Gone::of(link));
}

/// The card's clock: it ends what is over, says again what was not heard, and saves again what could
/// not be, until the service closes.
pub(super) async fn clock(shared: Arc<Shared>) {
    while !shared.closing.load(Ordering::Relaxed) {
        let wait = {
            let registry = lock(&shared.registry);
            match lock(&shared.card.state).next() {
                Some(at) => {
                    let left = u64::try_from(at - shared.card.now()).unwrap_or(0);
                    Some(Duration::from_millis(left).clamp(BREATH, LOOK))
                }
                None => registry.unsaved().map(|_| LOOK),
            }
        };
        let woken = shared.card.wake.notified();
        match wait {
            None => woken.await,
            Some(wait) => {
                if tokio::time::timeout(wait, woken).await.is_err() {
                    step(&shared, None, |_| ());
                }
            }
        }
    }
}

/// The relay said something about signing bots in.
pub(super) fn heard(shared: &Shared, body: &str) {
    if let Some(word) = card::read(body, shared.card.now()) {
        turn(shared, None, |desk| desk.hear(word));
    }
}

/// The bot of the link `id` called for the first time.
pub(super) fn came(shared: &Shared, id: &str) {
    turn(shared, None, |desk| desk.came(id));
}

fn asked(up: Up) -> BotAsked {
    BotAsked {
        ask: up.ask,
        kind: up.kind,
        renews: up.renews,
    }
}

// ------------------------------------------------------------------------------- a paired device

/// The question that waits, for the device `id` whose session was accepted under `scope`. It can
/// show one, so from now on it is told of them.
pub(super) fn shown(shared: &Shared, id: &str, scope: &str) -> Data {
    let mut registry = lock(&shared.registry);
    if registry.scope() != scope {
        return Data::None {};
    }
    registry.shows_bot_asks(id);
    match lock(&shared.card.state).up(&registry) {
        Some(up) => Data::BotAsked(Box::new(asked(up))),
        None => Data::None {},
    }
}

/// A paired device answers the question `ask`: a yes gives the usual rights, a no means what it does
/// at the computer. Only a question this computer knows, and only while the device is paired with
/// the workspace that is open.
pub(super) fn answer(
    shared: &Shared,
    context: &Context,
    ask: &str,
    approve: bool,
) -> Result<Data, BackendError> {
    let became = turn(shared, Some(&context.device), |desk| {
        let name = desk
            .registry
            .devices()
            .into_iter()
            .find(|device| device.id == context.device)
            .filter(|_| desk.registry.scope() == context.scope)
            .map(|device| device.name.clone())
            .ok_or_else(|| {
                BackendError::new("elsewhere", "Another workspace is open on this computer.")
            })?;
        if approve {
            desk.approve(ask, None, None, Some(name)).map_err(said)?;
        } else if desk.registry.question(ask).is_none() {
            return Err(said(No::Unknown));
        } else {
            desk.refuse(ask).map_err(said)?;
        }
        Ok(desk.state.became(desk.registry, ask))
    })?;
    became.map_or_else(
        || Err(said(No::Unknown)),
        |became| Ok(Data::BotAnswered(became)),
    )
}

/// Why an answer was not taken, for a paired device.
fn said(no: No) -> BackendError {
    let code = match no {
        No::Unknown => "not_found",
        No::Over | No::Refused | No::Approved => "over",
        No::Off | No::Registry(_) => "refused",
    };
    BackendError::new(code, no.to_string())
}

// ---------------------------------------------------------------------------------- the connection

impl Serving {
    /// Says what signing bots in has to say now: to the relay, and to the devices that show a bot's
    /// question.
    pub(super) fn card(&mut self) {
        let (frames, up, scope) = {
            let registry = lock(&self.shared.registry);
            let mut state = lock(&self.shared.card.state);
            (
                state.frames(&registry, self.shared.card.now()),
                state.up(&registry).map(asked),
                registry.scope().to_owned(),
            )
        };
        if !frames.is_empty() {
            self.outbox.extend(frames);
            // What was said is said again after a while, unless it is heard.
            self.shared.card.nudge();
        }
        if up == self.asked {
            return;
        }
        if let Ok(json) = serde_json::to_string(&Event::BotAsk { asked: up.as_ref() }) {
            for (cid, connection) in &self.connections {
                let shows = connection.session.as_ref().is_some_and(|session| {
                    session.asks && session.device.is_some() && session.scope == scope
                });
                if shows {
                    // The way an answer goes, so that what is newer never comes first.
                    let _ = self.out.send(Out::Sealed {
                        cid: cid.clone(),
                        json: json.clone(),
                        backlog: 0,
                    });
                }
            }
        }
        self.asked = up;
    }
}

// -------------------------------------------------------------------------------------- the window

/// The card, and the newest questions of the open workspace, as Settings shows them.
pub(super) fn status(
    shared: &Shared,
    registry: &Registry,
) -> (Option<RemoteBotCard>, Vec<RemoteBotQuestion>) {
    let state = lock(&shared.card.state);
    let questions = registry
        .questions()
        .iter()
        .rev()
        .filter(|question| question.profile == registry.scope())
        .take(SHOWN)
        .filter_map(|question| state.became(registry, &question.id))
        .collect();
    (state.shown(registry, &shared.config.site), questions)
}

impl Service {
    /// Opens the card for the bot `kind` of Ghost's list (empty for any other), with an address of
    /// its own that names this computer for ten minutes. The card before it is over.
    pub fn open_bot_card(&self, kind: &str) -> Result<(), No> {
        let opened = turn(&self.shared, None, |desk| desk.open(kind));
        if opened.is_ok() {
            // Without a connection, this tries for one now.
            let _ = self.control.send(Control::Refresh);
        }
        opened
    }

    /// Takes the card off the screen: its address names nothing any more, and a question on it is
    /// over. A link that was approved stays.
    pub fn close_bot_card(&self) {
        turn(&self.shared, None, |desk| desk.close("closed"));
    }

    /// The person says yes to the question `ask`, with what its link may do. `replaces` is a link of
    /// theirs the new one takes the place of. The link's id.
    pub fn approve_bot(
        &self,
        ask: &str,
        rights: &RemoteBotRights,
        replaces: Option<&str>,
    ) -> Result<String, No> {
        turn(&self.shared, None, |desk| {
            desk.approve(ask, Some(rights), replaces, None)
        })
    }

    /// The person says no to the question `ask`: nothing of it may be left, whatever became of it
    /// before. Waits, at most `within`, for the relay to confirm that a link's keys ended; without
    /// that it goes on by itself, and [`RemoteStatus::questions`] says what it waits for.
    pub async fn refuse_bot(&self, ask: &str, within: Duration) -> Result<(), No> {
        turn(&self.shared, None, |desk| desk.refuse(ask))?;
        let until = Instant::now() + within;
        while Instant::now() < until && self.ends(ask) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Ok(())
    }

    /// Whether the end of `ask`'s link waits for a relay that is there.
    fn ends(&self, ask: &str) -> bool {
        let registry = lock(&self.shared.registry);
        let state = lock(&self.shared.card.state);
        state.signs()
            && state
                .became(&registry, ask)
                .is_some_and(|question| question.state == RemoteBotQuestionState::Ending)
    }

    /// Makes a link here, for a bot on this computer: its address, which the caller keeps in a file.
    /// The card waits for its first call.
    pub fn link_bot(
        &self,
        kind: &str,
        rights: &RemoteBotRights,
        replaces: Option<&str>,
    ) -> Result<RemoteBotLink, No> {
        turn(&self.shared, None, |desk| {
            let new = desk.make(kind, rights, replaces)?;
            Ok(self.link_of(desk.registry, new))
        })
    }

    /// Makes a link for a bot that will not finish a sign-in: its key, shown once, and one address
    /// with that key in it for a program that takes nothing else.
    pub fn bot_key(
        &self,
        kind: &str,
        rights: &RemoteBotRights,
        replaces: Option<&str>,
    ) -> Result<RemoteBotKey, No> {
        turn(&self.shared, None, |desk| {
            let new = desk.make(kind, rights, replaces)?;
            Ok(RemoteBotKey {
                bot: new.id.clone(),
                address: format!("{}/mcp", self.shared.config.site),
                key: format!("{}.{}.{}", desk.registry.host_id(), new.id, new.token),
                url: self.link_of(desk.registry, new).url,
            })
        })
    }

    /// The links that ended since the last time, not by a call of [`Service::remove_bot`]: whoever
    /// keeps something for a link forgets it now.
    pub fn take_gone(&self) -> Vec<Gone> {
        std::mem::take(&mut lock(&self.shared.card.gone))
    }

    /// The time is `later` from here on, for signing bots in; for tests of what is over by then.
    #[doc(hidden)]
    pub fn card_later(&self, later: Duration) {
        let more = i64::try_from(later.as_millis()).unwrap_or(0);
        self.shared.card.later.fetch_add(more, Ordering::Relaxed);
        turn(&self.shared, None, |_| ());
    }
}
