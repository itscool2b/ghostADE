//! What a program may choose for its chat, as the protocol's session options: how much the agent
//! does without asking, its model and how much it thinks. Only what the link may change is
//! offered, and only where there is something to choose. That is for showing: whether the link may
//! do what a program then asks for is decided where it reaches the app.

use ghost_drivers::jsonrpc::RpcError;
use serde_json::{Value, json};

use super::wire::invalid;
use crate::backend::{Action, ChatOptions, Choice};
use crate::bot::{Most, Rights};

const ACCESS: &str = "access";
const MODEL: &str = "model";
const THINKING: &str = "thinking";

/// The access levels a link with `rights` may set, by their value.
fn may_set(rights: Rights, access: &str) -> bool {
    match Most::of(rights) {
        Most::Ask => access == "ask",
        Most::AutoEdit => matches!(access, "ask" | "auto_edit"),
        Most::Anything => true,
    }
}

/// The options as `session/new`, `session/load` and `config_option_update` carry them: all of them,
/// each with what it is now.
pub(super) fn offered(options: &ChatOptions, rights: Rights) -> Vec<Value> {
    if !rights.full {
        return Vec::new();
    }
    let access: Vec<Choice> = options
        .access
        .iter()
        // What the chat has now is shown even where this link could not have set it.
        .filter(|choice| {
            may_set(rights, &choice.value) || options.access_mode.as_ref() == Some(&choice.value)
        })
        .cloned()
        .collect();
    [
        select(ACCESS, "Access", "mode", &access, &options.access_mode),
        select(MODEL, "Model", "model", &options.models, &options.model),
        select(
            THINKING,
            "Thinking",
            "thought_level",
            &options.thinking,
            &options.thinking_level,
        ),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn select(
    id: &str,
    name: &str,
    category: &str,
    choices: &[Choice],
    current: &Option<String>,
) -> Option<Value> {
    // One that names nothing it is now cannot be said: the protocol has no word for "not known".
    let current = (current.as_ref()).filter(|now| choices.iter().any(|one| one.value == **now))?;
    if choices.len() < 2 {
        return None;
    }
    let options: Vec<Value> = choices
        .iter()
        .map(|choice| json!({ "value": choice.value, "name": choice.name }))
        .collect();
    Some(json!({
        "id": id,
        "name": name,
        "category": category,
        "type": "select",
        "currentValue": current,
        "options": options,
    }))
}

/// The change a program asks for, when the chat has it among its `options`: also one that was not
/// offered, which the link's fence then refuses in its own words.
pub(super) fn change(
    options: &ChatOptions,
    chat: &str,
    id: &str,
    value: &Value,
) -> Result<Action, RpcError> {
    let choices = match id {
        ACCESS => &options.access,
        MODEL => &options.models,
        THINKING => &options.thinking,
        _ => return Err(invalid("This session has no such option.")),
    };
    let value = value
        .as_str()
        .filter(|value| choices.iter().any(|choice| choice.value == **value))
        .ok_or_else(|| invalid(format!("The option \"{id}\" has no such value.")))?;
    let (chat_id, value) = (chat.to_owned(), value.to_owned());
    Ok(match id {
        ACCESS => Action::SetAccess {
            chat_id,
            access: value,
        },
        MODEL => Action::SetModel {
            chat_id,
            model: value,
        },
        _ => Action::SetThinking {
            chat_id,
            level: value,
        },
    })
}

/// What the link's log says of the change: the tool that does the same, and what it was given.
pub(super) fn noted(chat: &str, id: &str, value: &Value) -> Value {
    let mut what = json!({ "chat": chat });
    if [ACCESS, MODEL, THINKING].contains(&id) {
        what[id] = value.clone();
    }
    what
}

#[cfg(test)]
mod tests {
    use super::*;

    fn choices(values: &[&str]) -> Vec<Choice> {
        values
            .iter()
            .map(|value| Choice {
                value: (*value).into(),
                name: value.to_uppercase(),
            })
            .collect()
    }

    fn all() -> ChatOptions {
        ChatOptions {
            speed: None,
            models: choices(&["small", "large"]),
            model: Some("small".into()),
            thinking: choices(&["low", "high"]),
            thinking_level: Some("high".into()),
            access: choices(&["ask", "auto_edit", "full_auto"]),
            access_mode: Some("ask".into()),
        }
    }

    fn rights(approve: bool, full_access: bool) -> Rights {
        Rights {
            full: true,
            approve,
            full_access,
            ..Rights::default()
        }
    }

    fn values(offered: &[Value], id: &str) -> Vec<String> {
        offered
            .iter()
            .filter(|option| option["id"] == id)
            .flat_map(|option| option["options"].as_array().expect("a list"))
            .map(|choice| choice["value"].as_str().expect("a value").to_owned())
            .collect()
    }

    #[test]
    fn a_link_is_offered_what_it_may_set() {
        assert!(
            offered(&all(), Rights::CHATS).is_empty(),
            "nothing without full control"
        );
        // It may not approve: there is one level left, which is no choice.
        let plain = offered(&all(), rights(false, false));
        let ids: Vec<&Value> = plain.iter().map(|option| &option["id"]).collect();
        assert_eq!(ids, ["model", "thinking"]);
        let approves = offered(&all(), rights(true, false));
        assert_eq!(values(&approves, "access"), ["ask", "auto_edit"]);
        let everything = offered(&all(), rights(true, true));
        assert_eq!(
            values(&everything, "access"),
            ["ask", "auto_edit", "full_auto"]
        );
        assert_eq!(everything[0]["category"], "mode");
        assert_eq!(everything[0]["currentValue"], "ask");
        // What the person set in Ghost is shown as it is, and can be lowered.
        let mut opened = all();
        opened.access_mode = Some("full_auto".into());
        assert_eq!(
            values(&offered(&opened, rights(false, false)), "access"),
            ["ask", "full_auto"]
        );
    }

    #[test]
    fn what_there_is_nothing_to_choose_of_is_left_out() {
        let mut options = all();
        options.models = choices(&["only"]);
        options.model = Some("only".into());
        options.thinking_level = None;
        let offered = offered(&options, rights(true, true));
        let ids: Vec<&Value> = offered.iter().map(|option| &option["id"]).collect();
        assert_eq!(ids, ["access"]);
    }

    #[test]
    fn a_change_is_one_the_chat_has() {
        let options = all();
        assert_eq!(
            change(&options, "c1", "access", &json!("full_auto")),
            Ok(Action::SetAccess {
                chat_id: "c1".into(),
                access: "full_auto".into()
            })
        );
        assert_eq!(
            change(&options, "c1", "model", &json!("large")),
            Ok(Action::SetModel {
                chat_id: "c1".into(),
                model: "large".into()
            })
        );
        assert_eq!(
            change(&options, "c1", "thinking", &json!("low")),
            Ok(Action::SetThinking {
                chat_id: "c1".into(),
                level: "low".into()
            })
        );
        for (id, value) in [
            ("access", json!("everything")),
            ("access", json!(true)),
            ("model", json!("huge")),
            ("agent", json!("codex")),
        ] {
            assert!(change(&options, "c1", id, &value).is_err(), "{id} {value}");
        }
    }

    /// The name of an option is the program's own word: only a known one reaches the log.
    #[test]
    fn the_log_hears_of_known_options_only() {
        assert_eq!(
            noted("c1", "model", &json!("large")),
            json!({ "chat": "c1", "model": "large" })
        );
        for id in ["archived", "chat", "agent", ""] {
            assert_eq!(noted("c1", id, &json!(true)), json!({ "chat": "c1" }));
        }
    }
}
