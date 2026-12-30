//! The speeds a Codex model answers at. Codex calls them service tiers: each model lists its own
//! (`Model.serviceTiers`), and the tier sent with a turn holds for the turns after it too. The
//! ordinary speed is no tier of a list; it is asked for by the word "default".

use super::wire::Model;
use ghost_protocol::session::{
    ConfigCategory, ConfigChoice, ConfigKind, ConfigOption, ConfigValue,
};

/// The option's id, and its value for the ordinary speed.
pub(crate) const SPEED: &str = "speed";
pub(crate) const STANDARD: &str = "standard";

/// What Codex calls the ordinary speed when it is asked for by name.
const WIRE_STANDARD: &str = "default";

/// What a faster speed costs, as Codex's own documentation says it.
const NOTE: &str = "Faster answers can use more of your plan's allowance or credits.";

/// The tier as this driver holds it: the ordinary speed is `None` however Codex wrote it.
fn known(tier: &str) -> Option<&str> {
    (!tier.is_empty() && tier != WIRE_STANDARD && tier != STANDARD).then_some(tier)
}

/// Whether two tiers are the same speed, however Codex wrote the ordinary one.
pub(crate) fn same(a: Option<&str>, b: Option<&str>) -> bool {
    a.and_then(known) == b.and_then(known)
}

/// The tier the next turn runs at: what was chosen in Ghost, or else what Codex says the thread
/// has, or else the model's own default. A chosen tier the model does not have is the ordinary
/// speed until a model that has it is back.
fn current<'a>(
    model: &'a Model,
    chosen: Option<&'a str>,
    reported: Option<&'a str>,
) -> Option<&'a str> {
    match chosen {
        Some(tier) => known(tier).filter(|tier| offers(model, tier)),
        None => match reported {
            Some(tier) => known(tier),
            None => model
                .default_service_tier
                .as_deref()
                .and_then(known)
                .filter(|tier| offers(model, tier)),
        },
    }
}

fn offers(model: &Model, tier: &str) -> bool {
    model.service_tiers.iter().any(|offered| offered.id == tier)
}

/// The speeds of the chosen model, the ordinary one first. A model with no other has none.
pub(crate) fn option(
    models: &[Model],
    model: &str,
    chosen: Option<&str>,
    reported: Option<&str>,
) -> Option<ConfigOption> {
    let model = models.iter().find(|entry| entry.model == model)?;
    let offered: Vec<ConfigChoice> = model
        .service_tiers
        .iter()
        .filter(|tier| known(&tier.id).is_some())
        .map(|tier| ConfigChoice {
            value: tier.id.clone(),
            name: tier.name.clone(),
            description: (!tier.description.is_empty()).then(|| tier.description.clone()),
            group: None,
        })
        .collect();
    if offered.is_empty() {
        return None;
    }
    let current = current(model, chosen, reported);
    let mut choices = vec![ConfigChoice {
        value: STANDARD.into(),
        name: "Standard".into(),
        description: Some("The model's ordinary speed".into()),
        group: None,
    }];
    choices.extend(offered);
    // A tier the person's own Codex settings name and the model's list does not ("flex").
    if let Some(tier) = current
        && !choices.iter().any(|choice| choice.value == tier)
    {
        choices.push(ConfigChoice {
            value: tier.into(),
            name: title(tier),
            description: Some("From your own Codex settings".into()),
            group: None,
        });
    }
    Some(ConfigOption {
        id: SPEED.into(),
        name: "Speed".into(),
        description: Some("How fast the model answers, from the next turn.".into()),
        category: ConfigCategory::Speed,
        kind: ConfigKind::Select {
            current: current.unwrap_or(STANDARD).into(),
            choices,
        },
        pending: None,
        note: Some(NOTE.into()),
        unavailable: None,
    })
}

fn title(tier: &str) -> String {
    let mut chars = tier.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// Whether the chosen model can be set to `value`.
pub(crate) fn validate(models: &[Model], model: &str, value: &ConfigValue) -> bool {
    let ConfigValue::Choice { value } = value else {
        return false;
    };
    models
        .iter()
        .find(|entry| entry.model == model)
        .is_some_and(|model| {
            !model.service_tiers.is_empty() && (value == STANDARD || offers(model, value))
        })
}

/// What goes with a turn: the chosen tier by name, "default" for the ordinary speed. A tier holds
/// for later turns, so a model without the chosen one is told the ordinary speed by name. Nothing
/// chosen in Ghost sends nothing, and the thread keeps the tier it has.
pub(crate) fn for_turn(models: &[Model], model: &str, chosen: Option<&str>) -> Option<String> {
    let chosen = chosen?;
    let model = models.iter().find(|entry| entry.model == model);
    Some(
        model
            .and_then(|model| current(model, Some(chosen), None))
            .unwrap_or(WIRE_STANDARD)
            .to_owned(),
    )
}

/// The name of the tier Codex says a turn runs at, when it is faster than the ordinary speed.
pub(crate) fn faster(models: &[Model], model: &str, reported: Option<&str>) -> Option<String> {
    let option = option(models, model, None, reported)?;
    option.faster_speed(&option.current())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn model(name: &str, tiers: &[(&str, &str, &str)], default: Option<&str>) -> Model {
        serde_json::from_value(json!({
            "id": name, "model": name, "displayName": name, "description": "",
            "defaultReasoningEffort": "medium", "supportedReasoningEfforts": [],
            "serviceTiers": tiers.iter().map(|(id, name, description)| {
                json!({"id": id, "name": name, "description": description})
            }).collect::<Vec<_>>(),
            "defaultServiceTier": default,
        }))
        .expect("a model as Codex lists it")
    }

    fn models() -> Vec<Model> {
        vec![
            model(
                "two",
                &[("priority", "Fast", "2x speed, increased usage")],
                None,
            ),
            model(
                "three",
                &[
                    ("priority", "Fast", "1.5x speed"),
                    ("ultrafast", "Ultrafast", "Up to 4.5x speed"),
                ],
                None,
            ),
            model("one", &[], None),
            model("quick", &[("priority", "Fast", "")], Some("priority")),
        ]
    }

    fn now(option: &ConfigOption) -> &str {
        match &option.kind {
            ConfigKind::Select { current, .. } => current,
            ConfigKind::Toggle { .. } => panic!("speeds are a list"),
        }
    }

    fn values(option: &ConfigOption) -> Vec<&str> {
        match &option.kind {
            ConfigKind::Select { choices, .. } => {
                choices.iter().map(|choice| choice.value.as_str()).collect()
            }
            ConfigKind::Toggle { .. } => panic!("speeds are a list"),
        }
    }

    #[test]
    fn a_model_offers_its_own_speeds_after_the_ordinary_one() {
        let models = models();
        let two = option(&models, "two", None, None).expect("two speeds");
        assert_eq!(two.category, ConfigCategory::Speed);
        assert_eq!(values(&two), ["standard", "priority"]);
        assert_eq!(now(&two), "standard");
        assert_eq!(two.note.as_deref(), Some(NOTE));
        let three = option(&models, "three", Some("ultrafast"), None).expect("three speeds");
        assert_eq!(values(&three), ["standard", "priority", "ultrafast"]);
        assert_eq!(now(&three), "ultrafast");
        // A model with one speed offers no choice, and so does a model Codex did not list.
        assert_eq!(option(&models, "one", Some("priority"), None), None);
        assert_eq!(option(&models, "gone", None, None), None);
    }

    #[test]
    fn what_codex_reports_shows_until_a_speed_is_chosen_here() {
        let models = models();
        let shown = |model: &str, chosen: Option<&str>, reported: Option<&str>| {
            let option = option(&models, model, chosen, reported).expect("speeds");
            now(&option).to_owned()
        };
        assert_eq!(shown("two", None, Some("priority")), "priority");
        assert_eq!(shown("two", None, Some("default")), "standard");
        assert_eq!(shown("two", Some("standard"), Some("priority")), "standard");
        assert_eq!(shown("two", Some("priority"), Some("default")), "priority");
        // The maker's own default for the model, when nothing says otherwise.
        assert_eq!(shown("quick", None, None), "priority");
        assert_eq!(shown("quick", Some("standard"), None), "standard");
        // A tier only the person's own settings name is shown by its name.
        let flex = option(&models, "two", None, Some("flex")).expect("speeds");
        assert_eq!(values(&flex), ["standard", "priority", "flex"]);
        assert_eq!(now(&flex), "flex");
        assert_eq!(faster(&models, "two", Some("flex")), None);
    }

    #[test]
    fn a_turn_names_its_speed_once_one_was_chosen() {
        let models = models();
        assert_eq!(for_turn(&models, "two", None), None);
        assert_eq!(
            for_turn(&models, "two", Some("priority")).as_deref(),
            Some("priority")
        );
        assert_eq!(
            for_turn(&models, "two", Some("standard")).as_deref(),
            Some("default")
        );
        // A tier holds for later turns, so a model without it is told the ordinary speed by name.
        for model in ["one", "gone"] {
            assert_eq!(
                for_turn(&models, model, Some("priority")).as_deref(),
                Some("default")
            );
        }
        assert_eq!(
            for_turn(&models, "two", Some("ultrafast")).as_deref(),
            Some("default")
        );
    }

    #[test]
    fn only_an_offered_speed_can_be_chosen() {
        let models = models();
        let choice = |value: &str| ConfigValue::Choice {
            value: value.into(),
        };
        assert!(validate(&models, "two", &choice("priority")));
        assert!(validate(&models, "two", &choice("standard")));
        assert!(!validate(&models, "two", &choice("ultrafast")));
        assert!(!validate(&models, "one", &choice("standard")));
        assert!(!validate(
            &models,
            "two",
            &ConfigValue::Toggle { value: true }
        ));
    }

    #[test]
    fn a_turns_speed_is_named_from_what_codex_reports() {
        let models = models();
        assert_eq!(
            faster(&models, "two", Some("priority")).as_deref(),
            Some("Fast")
        );
        assert_eq!(
            faster(&models, "three", Some("ultrafast")).as_deref(),
            Some("Ultrafast")
        );
        assert_eq!(faster(&models, "two", Some("default")), None);
        assert_eq!(faster(&models, "two", None), None);
        assert_eq!(faster(&models, "one", Some("priority")), None);
    }
}
