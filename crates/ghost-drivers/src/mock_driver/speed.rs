//! The demo agent's speeds, one of each shape an agent can have: Mock Fast has a switch, Mock Smart
//! a list of three and Mock Plain a single speed, which is no choice at all.

use std::collections::BTreeMap;

use ghost_protocol::session::{
    ConfigCategory, ConfigChoice, ConfigKind, ConfigOption, ConfigValue,
};

use crate::driver::PromptSpeed;

const SWITCH: &str = "fast";
const LIST: &str = "speed";
const NOTE: &str = "The demo agent costs nothing at any speed.";

/// What was chosen, kept while a model without it is chosen.
#[derive(Debug, Default)]
pub(super) struct Speeds {
    chosen: BTreeMap<String, ConfigValue>,
}

impl Speeds {
    /// Keeps `value` when `option_id` is a speed. Whether it was one.
    pub(super) fn keep(&mut self, option_id: &str, value: &ConfigValue) -> bool {
        let speed = matches!(option_id, SWITCH | LIST);
        if speed {
            self.chosen.insert(option_id.to_owned(), value.clone());
        }
        speed
    }

    /// The speeds of `model`, if it has more than one.
    pub(super) fn option(&self, model: &str) -> Option<ConfigOption> {
        let (id, name, kind) = match model {
            "mock-fast" => (SWITCH, "Fast mode", ConfigKind::Toggle { current: false }),
            "mock-smart" => (
                LIST,
                "Speed",
                ConfigKind::Select {
                    current: "standard".into(),
                    choices: vec![
                        choice("standard", "Standard", "The model's ordinary speed"),
                        choice("fast", "Fast", "Twice as fast"),
                        choice("ultrafast", "Ultrafast", "Up to four times as fast"),
                    ],
                },
            ),
            _ => return None,
        };
        let mut option = ConfigOption {
            id: id.into(),
            name: name.into(),
            description: Some("Shorter answers, sooner".into()),
            category: ConfigCategory::Speed,
            kind,
            pending: None,
            note: Some(NOTE.into()),
            unavailable: None,
        };
        if let Some(value) = self.chosen.get(id).filter(|value| option.offers(value)) {
            option.set_current(value);
        }
        Some(option)
    }
}

fn choice(value: &str, name: &str, description: &str) -> ConfigChoice {
    ConfigChoice {
        value: value.into(),
        name: name.into(),
        description: Some(description.into()),
        group: None,
    }
}

/// The name of the speed a prompt runs at, when it is faster than the ordinary one.
pub(super) fn of_prompt(options: &[ConfigOption], rule: &PromptSpeed) -> Option<String> {
    let option = options
        .iter()
        .find(|option| option.category == ConfigCategory::Speed)?;
    option.faster_speed(&rule.value(option, &option.current()))
}
