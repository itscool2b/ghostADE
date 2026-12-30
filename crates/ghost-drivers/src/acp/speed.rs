//! The chat's speed beside the agent's.
//!
//! An ACP agent keeps its speed as an option of the session, and every prompt runs at whatever that
//! option stands at. What Ghost sends by itself has to run at the ordinary one (rule 11 of the
//! driver), so the option is changed before such a prompt, and changed back before the person's
//! next. What the chat is set to is therefore kept here, and it is what the options show.

use std::collections::BTreeMap;

use ghost_protocol::session::{ConfigCategory, ConfigKind, ConfigOption, ConfigValue};

use super::options::{OptionModel, names_speed};
use crate::driver::PromptSpeed;

/// What each chat is set to, by option: what the person chose, or what the agent had of its own
/// before Ghost first changed it. An option that is not here is as the agent has it.
#[derive(Debug, Default)]
pub(super) struct Speeds {
    chosen: BTreeMap<String, ConfigValue>,
    /// The changes the agent never answered since it last did. It may stand at any of them.
    unanswered: BTreeMap<String, Vec<ConfigValue>>,
}

/// One change of an option that a prompt needs before it goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Change {
    pub option_id: String,
    pub value: ConfigValue,
}

impl Speeds {
    /// Whether a saved choice is a speed: by the option, or by its name while the model offers it
    /// no more. Such a choice waits for a model that has it.
    pub(super) fn is_one(options: &OptionModel, option_id: &str) -> bool {
        options.get(option_id).map_or_else(
            || names_speed(option_id),
            |option| option.category == ConfigCategory::Speed,
        )
    }

    /// Whether the chat was set to something else until now.
    pub(super) fn choose(&mut self, option_id: &str, value: ConfigValue) -> bool {
        self.chosen
            .insert(option_id.to_owned(), value.clone())
            .is_some_and(|before| before != value)
    }

    /// The agent changed its own speed: a chat that had one set follows it.
    pub(super) fn follow(&mut self, option_id: &str, value: ConfigValue) {
        if let Some(chosen) = self.chosen.get_mut(option_id) {
            *chosen = value;
        }
    }

    /// The agent answered a change of `option_id`.
    pub(super) fn answered(&mut self, option_id: &str) {
        self.unanswered.remove(option_id);
    }

    /// The agent let the time for a change to `value` run out.
    pub(super) fn not_answered(&mut self, option_id: &str, value: ConfigValue) {
        self.unanswered
            .entry(option_id.to_owned())
            .or_default()
            .push(value);
    }

    /// The agent listed all its options, so what it stands at is known again.
    pub(super) fn listed(&mut self) {
        self.unanswered.clear();
    }

    /// Whether it is unknown what the agent stands at.
    pub(super) fn is_unsure(&self, option_id: &str) -> bool {
        self.unanswered.contains_key(option_id)
    }

    /// The name of the faster speed the agent stands at, or may stand at.
    pub(super) fn may_be_at(&self, option: &ConfigOption) -> Option<String> {
        option.faster_speed(&option.current()).or_else(|| {
            self.unanswered
                .get(&option.id)?
                .iter()
                .find_map(|value| option.faster_speed(value))
        })
    }

    /// What the chat is set to. A choice this model does not have is the ordinary speed.
    fn set_to(&self, option: &ConfigOption) -> ConfigValue {
        match self.chosen.get(&option.id) {
            Some(chosen) if option.offers(chosen) => chosen.clone(),
            Some(_) => option.standard_speed().unwrap_or_else(|| option.current()),
            None => option.current(),
        }
    }

    /// The list as the window shows it: every speed as the chat is set, with what it costs.
    pub(super) fn show(&self, mut options: Vec<ConfigOption>, dialect: &str) -> Vec<ConfigOption> {
        for option in &mut options {
            if option.category == ConfigCategory::Speed {
                let set_to = self.set_to(option);
                option.set_current(&set_to);
                option.note = Some(note(dialect).to_owned());
            }
        }
        options
    }

    /// The first change that a prompt needs, leaving out the options in `tried`.
    pub(super) fn change(
        &self,
        options: &OptionModel,
        rule: &PromptSpeed,
        tried: &[String],
    ) -> Option<Change> {
        options.speeds().enumerate().find_map(|(index, option)| {
            // A speed chosen for one prompt is the first option's; another stays ordinary.
            let rule = match rule {
                PromptSpeed::Exactly(_) if index > 0 => &PromptSpeed::Ordinary,
                rule => rule,
            };
            let value = rule.value(option, &self.set_to(option));
            let stands = value == option.current() && !self.is_unsure(&option.id);
            (!stands && !tried.contains(&option.id)).then(|| Change {
                option_id: option.id.clone(),
                value,
            })
        })
    }

    /// Ghost is about to change `option_id` for one prompt: what the agent has is what the chat is
    /// set to, unless something was chosen before.
    pub(super) fn keep_own(&mut self, options: &OptionModel, option_id: &str) {
        if let Some(option) = options.get(option_id) {
            self.chosen
                .entry(option_id.to_owned())
                .or_insert_with(|| option.current());
        }
    }
}

/// The name of the speed the agent stands at, when it is faster than the ordinary one.
pub(super) fn faster(options: &OptionModel) -> Option<String> {
    options
        .speeds()
        .find_map(|option| option.faster_speed(&option.current()))
}

/// What a speed is called in a sentence.
pub(super) fn named(option: &ConfigOption, value: &ConfigValue) -> String {
    option
        .faster_speed(value)
        .or_else(|| match (&option.kind, value) {
            (ConfigKind::Select { choices, .. }, ConfigValue::Choice { value }) => choices
                .iter()
                .find(|choice| choice.value == *value)
                .map(|choice| choice.name.clone()),
            _ => None,
        })
        .unwrap_or_else(|| "its ordinary speed".to_owned())
}

/// What a faster speed costs, where the maker says it. Of another agent only that it may.
fn note(dialect: &str) -> &'static str {
    match dialect {
        "claude-acp" => {
            "Up to 2.5 times faster, paid from usage credits instead of your plan. Each switch reads the whole chat again."
        }
        "codex-acp" => "Faster answers can use more of your plan's allowance or credits.",
        _ => "A faster speed can cost more. What it costs is up to the agent's maker.",
    }
}
