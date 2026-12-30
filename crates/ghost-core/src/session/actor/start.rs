//! What a chat starts with, before its agent runs.
//!
//! New chat shows the model, the thinking level, the speed and the access an open chat shows, before
//! there is a chat at all. Both are read here, in one way: what the agent offers from its catalog
//! ([`crate::session::catalogs`]), and over it what its next start asks for (the project's and
//! Settings' defaults, then what the person chose).
//!
//! What was chosen in New chat goes to the chat before its agent starts ([`ChatActor::begin_with`]),
//! so the first turn already runs with it. Until that agent has a session of its own to keep them in,
//! the choices are kept with the chat (`ChatStartRecord`): an agent that needs a sign-in first, or a
//! quit in between, does not lose them.
use super::options::{effort_ids, select_current};
use super::*;
use crate::chatstore::ChatStartRecord;
use crate::session::SessionManager;
use crate::session::catalogs::{Catalog, UNNAMED_MODEL};
use ghost_protocol::session::{SessionControlPreferences, SessionControls, SessionLists};
use ghost_protocol::start::{NewChatLists, StartChoices};

/// The longest id or value a choice may have, and how many there may be.
const MAX_CHOICE_BYTES: usize = 512;
const MAX_CHOICES: usize = 32;

/// What the options of a chat whose agent is not running are read from.
pub(super) struct Waiting<'a> {
    pub catalog: Option<&'a Catalog>,
    /// What the agent listed when it last ran in this chat, since Ghost started.
    pub last: &'a [ConfigOption],
    /// The installation that listed `last` was replaced since.
    pub replaced: bool,
    /// What the next start asks for.
    pub desired: &'a BTreeMap<String, ConfigValue>,
    /// The model and the thinking level the chat's session last ran with.
    pub ran_model: Option<&'a str>,
    pub ran_effort: Option<&'a str>,
}

impl Waiting<'_> {
    fn last(&self, category: ConfigCategory) -> Option<&ConfigOption> {
        self.last.iter().find(|option| option.category == category)
    }

    /// The model and its thinking level from the catalog (the agent's last lists when there is
    /// none), with the values the next start asks for; then the speeds and the other options.
    pub(super) fn options(&self) -> Vec<ConfigOption> {
        let mut shown = Vec::new();
        let model = self
            .catalog
            .map(|catalog| catalog.model.clone())
            .or_else(|| {
                self.last(ConfigCategory::Model)
                    .filter(|_| !self.replaced)
                    .cloned()
            });
        let mut selected = None;
        if let Some(mut model) = model {
            // A session of before that saved no name says less than the catalog may know.
            let ran = self.ran_model.filter(|model| *model != UNNAMED_MODEL);
            if let Some(value) = self.value(&model, ran) {
                show_value(&mut model, &value);
            }
            let chosen = select_current(&model).to_owned();
            let effort = match self.catalog {
                Some(catalog) => catalog.effort(&chosen).flatten().cloned(),
                None => self
                    .last(ConfigCategory::Effort)
                    .filter(|_| self.ran(Some(&chosen)))
                    .cloned(),
            };
            shown.push(model);
            if let Some(mut effort) = effort {
                let ran = self
                    .ran_effort
                    .filter(|_| self.ran_model == Some(chosen.as_str()));
                // Else it stands where the catalog knows that a chat starts, which one of an older
                // Ghost did not say.
                let value = self.value(&effort, ran).or_else(|| {
                    let left_to_it = ConfigValue::Choice {
                        value: "default".into(),
                    };
                    let unknown = !offers(&effort, &effort.current());
                    (unknown && offers(&effort, &left_to_it)).then_some(left_to_it)
                });
                if let Some(value) = value {
                    show_value(&mut effort, &value);
                }
                effort.pending = None;
                shown.push(effort);
            }
            selected = Some(chosen);
        }
        shown.extend(self.others(selected.as_deref()));
        shown
    }

    /// Whether the agent's last lists are those of `model`.
    fn ran(&self, model: Option<&str>) -> bool {
        self.last(ConfigCategory::Model).map(select_current) == model
    }

    /// The speeds and the other options of the model chosen now: as the agent listed them when it
    /// last ran in this chat, if it ran that model, else as the catalog knows them. The mode and the
    /// native controls are the same with every model.
    fn others(&self, model: Option<&str>) -> Vec<ConfigOption> {
        let ran = self.ran(model);
        let known = model
            .filter(|_| !ran)
            .and_then(|model| self.catalog?.others(model));
        let last = self.last.iter().filter(|option| match option.category {
            ConfigCategory::Model | ConfigCategory::Effort => false,
            ConfigCategory::Mode => true,
            ConfigCategory::Speed => ran,
            ConfigCategory::ModelConfig | ConfigCategory::Other => {
                ran || known.is_none() || controls::is_control(&option.id)
            }
        });
        let mut options: Vec<ConfigOption> = last.cloned().collect();
        options.extend(known.unwrap_or_default().iter().cloned());
        for option in &mut options {
            option.pending = None;
            match self.desired.get(&option.id) {
                Some(value) if offers(option, value) => show_value(option, value),
                // A speed this model does not have waits for one that has it.
                Some(_) if option.category == ConfigCategory::Speed => {
                    if let Some(standard) = option.standard_speed() {
                        show_value(option, &standard);
                    }
                }
                _ => {}
            }
        }
        options
    }

    /// The value shown for `option`: the one chosen for the next start, else the one its session
    /// last ran with, when the option offers it. A chosen model shows even unlisted (the agent may
    /// still run it); a level only when it is offered.
    fn value(&self, option: &ConfigOption, ran: Option<&str>) -> Option<ConfigValue> {
        if let Some(value) = self.desired.get(&option.id)
            && (option.category != ConfigCategory::Effort || offers(option, value))
        {
            return Some(value.clone());
        }
        ran.map(|value| ConfigValue::Choice {
            value: value.to_owned(),
        })
        .filter(|value| offers(option, value))
    }
}

/// A thinking level the newly chosen `model` does not offer is forgotten, so the next start does not
/// ask for it. One the catalog does not know for that model stays for the driver to check.
pub(super) fn fit_effort(
    desired: &mut BTreeMap<String, ConfigValue>,
    catalog: Option<&Catalog>,
    last: &[ConfigOption],
    model: &ConfigValue,
) {
    let (Some(catalog), ConfigValue::Choice { value: model }) = (catalog, model) else {
        return;
    };
    let Some(effort) = catalog.effort(model) else {
        return;
    };
    for id in effort_ids(catalog, last) {
        let fits = effort.is_some_and(|option| {
            option.id == id && desired.get(&id).is_some_and(|value| offers(option, value))
        });
        if !fits {
            desired.remove(&id);
        }
    }
}

/// The id of the agent's model option, as its catalog names it.
fn model_id(catalog: Option<&Catalog>) -> String {
    catalog.map_or_else(|| "model".to_owned(), |catalog| catalog.model.id.clone())
}

/// Lays `choices` over what a chat starts with, the model first, as if the person had chosen them in
/// that chat one after another. Answers the names of those its model no longer offers, which are
/// left out. One it is known not to have at all is left out too, and is no news: New chat did not
/// show it with that model (Fast, chosen before another model was). What the catalog does not know
/// stays for the driver to check.
fn lay_over(
    desired: &mut BTreeMap<String, ConfigValue>,
    catalog: Option<&Catalog>,
    choices: &BTreeMap<String, ConfigValue>,
) -> Vec<String> {
    let model_id = model_id(catalog);
    if let Some(model) = choices.get(&model_id) {
        fit_effort(desired, catalog, &[], model);
        desired.insert(model_id.clone(), model.clone());
    }
    let mut left_out = Vec::new();
    for (id, value) in choices.iter().filter(|(id, _)| **id != model_id) {
        let options = Waiting {
            catalog,
            last: &[],
            replaced: false,
            desired,
            ran_model: None,
            ran_effort: None,
        }
        .options();
        let model = options
            .iter()
            .find(|option| option.category == ConfigCategory::Model)
            .map(select_current);
        let known = catalog.zip(model).is_some_and(|(catalog, model)| {
            catalog.effort(model).is_some() && catalog.others(model).is_some()
        });
        match options.iter().find(|option| option.id == *id) {
            Some(option) if !offers(option, value) => left_out.push(option.name.clone()),
            None if known => {}
            _ => {
                desired.insert(id.clone(), value.clone());
            }
        }
    }
    left_out
}

/// The access and the working mode a chat starts with, of what was chosen for it.
#[derive(Default)]
struct Settled {
    /// One of Ghost's own levels, or none for Settings' default.
    level: Option<Autonomy>,
    controls: SessionControlPreferences,
    /// What was chosen and is no longer offered.
    gone: Vec<&'static str>,
}

/// Settles the access and the mode among those `offered` before anything was chosen. One that is
/// gone must not end in more than the person chose: the agent asks before it acts.
fn settle(choices: &StartChoices, offered: &SessionControls, levels: &[Autonomy]) -> Settled {
    let mut settled = Settled::default();
    if let Some(value) = &choices.access {
        let level = controls::legacy_level(value);
        if level.is_some_and(|level| levels.contains(&level)) {
            settled.level = level;
        } else if level.is_none() && offered.access.choices.iter().any(|c| c.value == *value) {
            settled.controls.access = Some(value.clone());
        } else {
            settled.gone.push("Access");
        }
    }
    if let Some(value) = &choices.workflow {
        if offered.workflow.choices.iter().any(|c| c.value == *value) {
            settled.controls.workflow = Some(value.clone());
        } else if value != "execute" {
            settled.gone.push("Plan");
        }
    }
    if !settled.gone.is_empty() {
        settled.level = Some(Autonomy::Ask);
        settled.controls.access = None;
    }
    settled.controls.version = 1;
    settled
}

/// The saved default speed as the option and the value the agent's own lists have for it, with
/// `model` or the one the agent starts on. A model that is known to have no such speed has none.
pub(super) fn saved_speed(
    catalog: Option<&Catalog>,
    model: Option<&str>,
    saved: &str,
) -> Option<(String, ConfigValue)> {
    let known = catalog.and_then(|catalog| {
        let model = model.or_else(|| catalog.default_model())?;
        catalog.others(model).map(|_| catalog.speed(model))
    });
    match known {
        Some(option) => {
            let option = option?;
            Some((option.id.clone(), option.speed_named(saved)?))
        }
        // Nothing was listed yet on this computer: the drivers that name it themselves call it so,
        // and leave out a speed their model does not have.
        None => (!matches!(saved, "on" | "off")).then(|| {
            let value = ConfigValue::Choice {
                value: saved.to_owned(),
            };
            ("speed".to_owned(), value)
        }),
    }
}

/// Whether `choices` are small enough to keep: they come from the window, and are saved.
pub(in crate::session) fn check_choices(choices: &StartChoices) -> Result<(), SessionError> {
    let short = |text: &str| text.len() <= MAX_CHOICE_BYTES;
    let fits = choices.options.len() <= MAX_CHOICES
        && choices.options.iter().all(|(id, value)| {
            short(id)
                && match value {
                    ConfigValue::Choice { value } => short(value),
                    ConfigValue::Toggle { .. } => true,
                }
        })
        && choices.access.as_deref().is_none_or(short)
        && choices.workflow.as_deref().is_none_or(short);
    fits.then_some(()).ok_or_else(|| {
        SessionError::OptionInvalid("What was chosen for this chat is too long to keep.".into())
    })
}

impl ChatActor {
    /// Takes over what was chosen for this chat before its agent first starts. What is no longer
    /// offered is said in the chat, which starts without it.
    pub(super) fn begin_with(&mut self, choices: StartChoices) -> Result<(), SessionError> {
        if self.agent_session.is_some() || !self.options_waiting() {
            return Err(SessionError::OptionInvalid(
                "This chat's agent has started already: choose from its own lists.".into(),
            ));
        }
        check_choices(&choices)?;
        let catalog = self.catalog();
        let mut left_out = lay_over(&mut self.desired, catalog.as_ref(), &choices.options);
        let levels = controls::connection_levels(self.spec.as_ref(), catalog.as_ref());
        let settled = settle(&choices, &self.control_lists(), &levels);
        let and_asks = if settled.gone.is_empty() {
            ""
        } else {
            " and asks before it acts"
        };
        left_out.extend(settled.gone.into_iter().map(str::to_owned));
        if !left_out.is_empty() {
            let agent = self.agent_label();
            let what = left_out.join(", ");
            self.push(
                GhostEvent::Notice {
                    level: NoticeLevel::Warning,
                    message: format!(
                        "{agent} no longer offers what was chosen for this chat ({what}), so it starts without it{and_asks}."
                    ),
                },
                None,
            );
        }
        self.controls = settled.controls;
        let level = settled.level.unwrap_or(self.autonomy);
        self.apply_autonomy_state(stopped_autonomy(level, None));
        self.keep_start();
        Ok(())
    }

    /// Before the agent has a session of its own, what the next start asks for is kept with the
    /// chat. The first session takes it over, and the store forgets this.
    pub(super) fn keep_start(&mut self) {
        let record = ChatStartRecord {
            agent_id: self.chat.agent_id.clone(),
            options: self.desired.clone(),
            controls: self.controls.clone(),
            autonomy: self.autonomy,
        };
        self.queue_op(Op::SaveChatStart {
            chat_id: self.chat_id.clone(),
            record: Some(record),
        });
    }
}

impl SessionManager {
    /// Gives a new chat what was chosen for it, then starts its agent, never without the first. A
    /// full slot or a failed start shows as a card in the chat.
    pub(in crate::session) async fn begin_chat(&self, chat_id: &str, choices: StartChoices) {
        if !self.keep_choices(chat_id, choices).await {
            return;
        }
        let _ = self
            .ask(chat_id, |reply| ChatMsg::Start {
                fresh: false,
                explicit: false,
                reply,
            })
            .await;
    }

    /// Gives a chat whose agent never started what was chosen for it; whether it has it.
    pub(in crate::session) async fn keep_choices(
        &self,
        chat_id: &str,
        choices: StartChoices,
    ) -> bool {
        if choices.is_empty() {
            return true;
        }
        let kept = self
            .ask(chat_id, |reply| ChatMsg::BeginWith {
                choices: choices.clone(),
                reply,
            })
            .await;
        if let Err(error) = &kept {
            tracing::warn!(chat_id, %error, "a new chat did not take what was chosen for it");
        }
        kept.is_ok()
    }

    /// What a new chat of `agent_id` in `folder_id` would show and start with, if `choices` were
    /// made for it: the lists an open chat has, before there is one. `wait`: ask an agent that can
    /// say what it offers without a conversation first, when that is not known well enough.
    pub async fn new_chat_lists(
        &self,
        agent_id: &str,
        folder_id: Option<&str>,
        choices: &StartChoices,
        wait: bool,
        loose: bool,
    ) -> Result<NewChatLists, SessionError> {
        let detector = &self.deps().detector;
        if detector.agent(agent_id).is_none() {
            return Err(SessionError::UnknownAgent(agent_id.to_owned()));
        }
        check_choices(choices)?;
        if wait {
            self.ensure_models(agent_id).await;
        }
        let agent = ghost_agents::agent_of(agent_id);
        let spec = detector.connection_for(agent);
        let catalog = spec
            .as_ref()
            .and_then(|spec| self.shared().catalogs.get(spec.id));
        let model = match folder_id {
            Some(folder) => self
                .deps()
                .store
                .folder_model(folder, agent)
                .await
                .map_err(|error| storage_error(&error))?,
            None => None,
        };
        let defaults = lock(&self.shared().new_chat_defaults).clone();
        let mut desired = initial_options(None, &defaults, agent, model, catalog.as_ref());
        lay_over(&mut desired, catalog.as_ref(), &choices.options);
        let options = Waiting {
            catalog: catalog.as_ref(),
            last: &[],
            replaced: false,
            desired: &desired,
            ran_model: None,
            ran_effort: None,
        }
        .options();
        let levels = controls::connection_levels(spec.as_ref(), catalog.as_ref());
        let read = |chosen: &SessionControlPreferences, autonomy: &AutonomyState| {
            controls::Reading {
                live: false,
                options: &[],
                catalog: catalog.as_ref(),
                chosen,
                autonomy,
                level: autonomy.requested,
                levels: &levels,
                pending: None,
            }
            .controls()
        };
        let access = defaults.autonomy_for(loose);
        let autonomy = stopped_autonomy(access, None);
        let offered = read(&SessionControlPreferences::default(), &autonomy);
        let settled = settle(choices, &offered, &levels);
        let autonomy = stopped_autonomy(settled.level.unwrap_or(access), None);
        let controls = read(&settled.controls, &autonomy);
        Ok(NewChatLists {
            known: catalog.is_some(),
            can_ask: spec
                .as_ref()
                .is_some_and(|spec| ghost_drivers::model_discovery::supported(spec.kind)),
            lists: SessionLists {
                agent_updated: false,
                controls,
                revision: 0,
                capabilities: None,
                options,
                commands: Vec::new(),
                autonomy,
                loaded: None,
            },
        })
    }
}
