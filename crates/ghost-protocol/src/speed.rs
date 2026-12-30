//! Which of an agent's speeds is the ordinary one, read the same way by every part of Ghost.
//!
//! Makers name their speeds in their own words: a switch called "Fast mode", a list with "Standard"
//! and "Fast". A faster one costs more, so what Ghost sends by itself runs at the ordinary one and
//! Ghost has to know which that is. `apps/desktop/src/lib/speed.ts` reads them the same way for the
//! window; the cases below are its cases too.

use crate::session::{ConfigChoice, ConfigKind, ConfigOption, ConfigValue};

/// The words for the ordinary speed, the plainest first: where a maker lists both "default" and
/// "auto", the first is the ordinary one and the second lets the maker choose.
const STANDARD: [&str; 8] = [
    "standard", "default", "normal", "regular", "off", "none", "false", "auto",
];

/// The words for a speed below the ordinary one, which costs less.
const SLOWER: [&str; 6] = ["flex", "slow", "slower", "economy", "relaxed", "batch"];

/// The words of a list that is really a switch: its faster choice is called Fast.
const ON: [&str; 4] = ["on", "true", "yes", "enabled"];

/// `text` as one lower-case word, and its first word alone: "Standard (1x)" is "standard".
fn words(text: &str) -> (String, String) {
    let lower = text.to_lowercase();
    let whole = lower.chars().filter(|c| c.is_alphanumeric()).collect();
    let first = lower
        .split(|c: char| !c.is_alphanumeric())
        .find(|part| !part.is_empty())
        .unwrap_or_default()
        .to_owned();
    (whole, first)
}

/// Whether `choice` is called `word`, by its value or by its name.
fn is_called(choice: &ConfigChoice, word: &str) -> bool {
    let (value, _) = words(&choice.value);
    let (name, first) = words(&choice.name);
    value == word || name == word || first == word
}

/// The choice that is the maker's ordinary speed. A list whose words say nothing starts with it.
fn standard(choices: &[ConfigChoice]) -> Option<&ConfigChoice> {
    STANDARD
        .iter()
        .find_map(|word| choices.iter().find(|choice| is_called(choice, word)))
        .or_else(|| choices.first())
}

impl ConfigOption {
    /// Puts `value` in place of what is chosen now, when it has this option's shape.
    pub fn set_current(&mut self, value: &ConfigValue) {
        match (&mut self.kind, value) {
            (ConfigKind::Select { current, .. }, ConfigValue::Choice { value }) => {
                current.clone_from(value);
            }
            (ConfigKind::Toggle { current }, ConfigValue::Toggle { value }) => *current = *value,
            _ => {}
        }
    }

    /// What is chosen now.
    pub fn current(&self) -> ConfigValue {
        match &self.kind {
            ConfigKind::Select { current, .. } => ConfigValue::Choice {
                value: current.clone(),
            },
            ConfigKind::Toggle { current } => ConfigValue::Toggle { value: *current },
        }
    }

    /// Whether this option has `value`: one of its choices, or a switch's on or off.
    pub fn offers(&self, value: &ConfigValue) -> bool {
        match (&self.kind, value) {
            (ConfigKind::Select { choices, .. }, ConfigValue::Choice { value }) => {
                choices.iter().any(|choice| choice.value == *value)
            }
            (ConfigKind::Toggle { .. }, ConfigValue::Toggle { .. }) => true,
            _ => false,
        }
    }

    /// Of a speed option: the value a saved default names, when this option has it. A switch's are
    /// "on" and "off", a list's are its own values. `speedKey` in `speed.ts` writes them.
    pub fn speed_named(&self, saved: &str) -> Option<ConfigValue> {
        let value = match &self.kind {
            ConfigKind::Toggle { .. } => ConfigValue::Toggle {
                value: match saved {
                    "on" => true,
                    "off" => false,
                    _ => return None,
                },
            },
            ConfigKind::Select { .. } => ConfigValue::Choice {
                value: saved.to_owned(),
            },
        };
        self.offers(&value).then_some(value)
    }

    /// Of a speed option: the value that stands for the maker's ordinary speed.
    pub fn standard_speed(&self) -> Option<ConfigValue> {
        match &self.kind {
            ConfigKind::Select { choices, .. } => {
                standard(choices).map(|choice| ConfigValue::Choice {
                    value: choice.value.clone(),
                })
            }
            ConfigKind::Toggle { .. } => Some(ConfigValue::Toggle { value: false }),
        }
    }

    /// Of a speed option: the name of `value`, when it is faster than the ordinary speed. A slower
    /// one costs less and is not named here.
    pub fn faster_speed(&self, value: &ConfigValue) -> Option<String> {
        match (&self.kind, value) {
            (ConfigKind::Toggle { .. }, ConfigValue::Toggle { value }) => {
                value.then(|| "Fast".to_owned())
            }
            (ConfigKind::Select { choices, .. }, ConfigValue::Choice { value }) => {
                let choice = choices.iter().find(|choice| choice.value == *value)?;
                let ordinary = standard(choices).is_some_and(|other| other.value == *value);
                let slower = SLOWER.iter().any(|word| is_called(choice, word));
                let name = if ON.iter().any(|word| words(&choice.name).0 == *word) {
                    "Fast".to_owned()
                } else {
                    choice.name.clone()
                };
                (!ordinary && !slower).then_some(name)
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::ConfigCategory;

    fn option(kind: ConfigKind) -> ConfigOption {
        ConfigOption {
            id: "speed".into(),
            name: "Speed".into(),
            description: None,
            category: ConfigCategory::Speed,
            kind,
            pending: None,
            note: None,
            unavailable: None,
        }
    }

    fn list(current: &str, choices: &[(&str, &str)]) -> ConfigOption {
        option(ConfigKind::Select {
            current: current.into(),
            choices: choices
                .iter()
                .map(|(value, name)| ConfigChoice {
                    value: (*value).into(),
                    name: (*name).into(),
                    description: None,
                    group: None,
                })
                .collect(),
        })
    }

    fn choice(value: &str) -> ConfigValue {
        ConfigValue::Choice {
            value: value.into(),
        }
    }

    #[test]
    fn the_ordinary_speed_is_found_by_its_word_wherever_it_stands() {
        for (choices, expected) in [
            (vec![("standard", "Standard"), ("fast", "Fast")], "standard"),
            (vec![("priority", "Fast"), ("t0", "Standard (1x)")], "t0"),
            (vec![("on", "On"), ("off", "Off")], "off"),
            (
                vec![
                    ("auto", "Auto"),
                    ("default", "Default"),
                    ("priority", "Priority"),
                ],
                "default",
            ),
            (vec![("priority", "Priority"), ("auto", "Auto")], "auto"),
            // Nothing in the words: the list starts with it.
            (vec![("one", "One"), ("two", "Two")], "one"),
        ] {
            assert_eq!(
                list("", &choices).standard_speed(),
                Some(choice(expected)),
                "{choices:?}"
            );
        }
        assert_eq!(list("", &[]).standard_speed(), None);
        assert_eq!(
            option(ConfigKind::Toggle { current: true }).standard_speed(),
            Some(ConfigValue::Toggle { value: false })
        );
    }

    #[test]
    fn only_what_is_faster_than_ordinary_is_named() {
        let three = list(
            "priority",
            &[
                ("default", "Standard"),
                ("priority", "Fast"),
                ("ultra", "Ultrafast"),
                ("flex", "Flex"),
            ],
        );
        assert_eq!(
            three.faster_speed(&three.current()).as_deref(),
            Some("Fast")
        );
        assert_eq!(
            three.faster_speed(&choice("ultra")).as_deref(),
            Some("Ultrafast")
        );
        // Slower and cheaper: nothing Ghost would have to take back.
        assert_eq!(three.faster_speed(&choice("flex")), None);
        assert_eq!(three.faster_speed(&choice("default")), None);
        assert_eq!(three.faster_speed(&choice("gone")), None);
        assert_eq!(
            three.faster_speed(&ConfigValue::Toggle { value: true }),
            None
        );
        let switch = option(ConfigKind::Toggle { current: true });
        assert_eq!(
            switch.faster_speed(&switch.current()).as_deref(),
            Some("Fast")
        );
        assert_eq!(
            switch.faster_speed(&ConfigValue::Toggle { value: false }),
            None
        );
        // A list that is really a switch.
        let listed = list("true", &[("false", "Off"), ("true", "On")]);
        assert_eq!(
            listed.faster_speed(&listed.current()).as_deref(),
            Some("Fast")
        );
        assert_eq!(listed.faster_speed(&choice("false")), None);
    }

    /// A saved default is a word, whatever shape the agent's option has by then.
    #[test]
    fn a_saved_name_finds_its_value_or_none() {
        let two = list("a", &[("a", "A"), ("on", "On")]);
        assert_eq!(two.speed_named("a"), Some(choice("a")));
        assert_eq!(two.speed_named("on"), Some(choice("on")));
        assert_eq!(two.speed_named("off"), None);
        assert_eq!(two.speed_named(""), None);
        let switch = option(ConfigKind::Toggle { current: false });
        let toggle = |value| Some(ConfigValue::Toggle { value });
        assert_eq!(switch.speed_named("on"), toggle(true));
        assert_eq!(switch.speed_named("off"), toggle(false));
        assert_eq!(switch.speed_named("fast"), None);
    }

    #[test]
    fn a_value_of_another_shape_changes_nothing() {
        let mut two = list("a", &[("a", "A"), ("b", "B")]);
        two.set_current(&choice("b"));
        assert_eq!(two.current(), choice("b"));
        two.set_current(&ConfigValue::Toggle { value: true });
        assert_eq!(two.current(), choice("b"));
        let mut switch = option(ConfigKind::Toggle { current: false });
        switch.set_current(&ConfigValue::Toggle { value: true });
        switch.set_current(&choice("false"));
        assert_eq!(switch.current(), ConfigValue::Toggle { value: true });
    }

    #[test]
    fn a_value_belongs_to_an_option_only_in_its_own_shape() {
        let two = list("a", &[("a", "A"), ("b", "B")]);
        assert!(two.offers(&choice("b")));
        assert!(!two.offers(&choice("c")));
        assert!(!two.offers(&ConfigValue::Toggle { value: true }));
        let switch = option(ConfigKind::Toggle { current: false });
        assert!(switch.offers(&ConfigValue::Toggle { value: true }));
        assert!(!switch.offers(&choice("true")));
    }
}
