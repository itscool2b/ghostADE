//! An agent that speaks the Agent Client Protocol over its pipes, for the tests of the agents a
//! person adds: `<program> acp`. What it is like is the JSON in `<name>.acp`:
//!
//! - `methods`: the ways to sign in that it offers.
//! - `signed_out`: `session/new` wants a sign-in until `<name>.signed-in` is there. `authenticate`
//!   writes that file, and so does `<program> acp login`, as a sign-in in a terminal does.
//! - `refuses`: `authenticate` fails, with this message.
//! - `hangs_at`: the method it never answers. It starts a child first, as `hang` does.
//! - `complains`: it writes this to its error output and ends.
//!
//! It writes every message it gets to `<name>.heard`, one a line. A prompt decides what it does:
//! `say NAME` answers with the value of that variable, `run it` asks before a command, and
//! anything else is said back.

use super::*;
use serde_json::{Value, json};
use std::io::BufRead;

const SESSION: &str = "stand-in-1";

/// The settings of its session: a model and how long it thinks.
struct Chosen {
    model: String,
    effort: String,
}

impl Chosen {
    fn options(&self) -> Value {
        let list = |names: &[&str]| -> Vec<Value> {
            names
                .iter()
                .map(|name| json!({"value": name.to_lowercase(), "name": name}))
                .collect()
        };
        json!([
            {"id": "model", "name": "Model", "category": "model", "type": "select",
             "currentValue": self.model, "options": list(&["Small", "Large"])},
            {"id": "effort", "name": "Thinking", "category": "thought_level", "type": "select",
             "currentValue": self.effort, "options": list(&["Low", "High"])},
        ])
    }
}

fn send(message: &Value) -> Result<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{message}")?;
    out.flush()?;
    Ok(())
}

fn say(text: &str) -> Result<()> {
    send(
        &json!({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": SESSION,
            "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}},
        }}),
    )
}

pub fn serve(name: &str, args: &[String]) -> Result<ExitCode> {
    let dir = fake_dir()?;
    let signed_in = dir.join(format!("{name}.signed-in"));
    if args.get(1).is_some_and(|word| word == "login") {
        std::fs::write(&signed_in, "in a terminal")?;
        println!("Signed in.");
        return Ok(ExitCode::SUCCESS);
    }
    let like: Value = match setting(name, "acp") {
        Some(text) => serde_json::from_str(&text)?,
        None => json!({}),
    };
    if let Some(words) = like["complains"].as_str() {
        eprintln!("{words}");
        return Ok(ExitCode::FAILURE);
    }
    let mut chosen = Chosen {
        model: "small".into(),
        effort: "low".into(),
    };
    let mut lines = std::io::stdin().lock().lines();
    while let Some(line) = lines.next() {
        let message: Value = serde_json::from_str(&line?)?;
        let Some(method) = message["method"].as_str() else {
            continue;
        };
        let (id, params) = (&message["id"], &message["params"]);
        let mut heard = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join(format!("{name}.heard")))?;
        heard.write_all(format!("{}\n", json!({"method": method, "params": params})).as_bytes())?;
        if like["hangs_at"] == method {
            return hang(name);
        }
        if id.is_null() {
            continue;
        }
        let answer = match method {
            "initialize" => Ok(json!({
                "protocolVersion": 1,
                "agentCapabilities": {
                    "loadSession": true,
                    "promptCapabilities": {"image": true},
                },
                "authMethods": like.get("methods").cloned().unwrap_or_else(|| json!([])),
                "agentInfo": {
                    "name": "stand-in",
                    "title": "Stand-in",
                    "version": setting(name, "version").unwrap_or_else(|| "1.2.3".into()),
                },
            })),
            "authenticate" => match like["refuses"].as_str() {
                Some(why) => Err((-32603, why.to_owned())),
                None => {
                    std::fs::write(&signed_in, params["methodId"].as_str().unwrap_or_default())?;
                    Ok(json!({}))
                }
            },
            "session/new" | "session/load" if like["signed_out"] == true && !signed_in.exists() => {
                Err((-32000, "Authentication required".into()))
            }
            "session/new" => Ok(json!({"sessionId": SESSION, "configOptions": chosen.options()})),
            "session/load" => Ok(json!({"configOptions": chosen.options()})),
            "session/set_config_option" => {
                let value = params["value"].as_str().unwrap_or_default().to_owned();
                match params["configId"].as_str() {
                    Some("model") => chosen.model = value,
                    _ => chosen.effort = value,
                }
                Ok(json!({"configOptions": chosen.options()}))
            }
            "session/prompt" => {
                prompt(params, &chosen, &mut lines)?;
                Ok(json!({"stopReason": "end_turn"}))
            }
            other => Err((-32601, format!("no method {other}"))),
        };
        send(&match answer {
            Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
            Err((code, message)) => {
                json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
            }
        })?;
    }
    Ok(ExitCode::SUCCESS)
}

fn prompt(
    params: &Value,
    chosen: &Chosen,
    lines: &mut impl Iterator<Item = std::io::Result<String>>,
) -> Result<()> {
    let text: String = params["prompt"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if let Some((_, asked)) = text.split_once("say ") {
        let variable = asked.split_whitespace().next().unwrap_or_default();
        return say(&match std::env::var(variable) {
            Ok(value) => format!("{variable} is {value}."),
            Err(_) => format!("{variable} is not set."),
        });
    }
    if !text.contains("run it") {
        return say(&format!("You said: {text} (to {})", chosen.model));
    }
    send(
        &json!({"jsonrpc": "2.0", "id": "ask-1", "method": "session/request_permission", "params": {
            "sessionId": SESSION,
            "toolCall": {"toolCallId": "call-1", "title": "Run ls", "kind": "execute",
                         "status": "pending", "rawInput": {"command": "ls"}},
            "options": [
                {"optionId": "yes", "name": "Allow once", "kind": "allow_once"},
                {"optionId": "always", "name": "Allow always", "kind": "allow_always"},
                {"optionId": "no", "name": "Deny", "kind": "reject_once"},
            ],
        }}),
    )?;
    for line in lines {
        let message: Value = serde_json::from_str(&line?)?;
        if message["id"] == "ask-1" {
            return say(&format!(
                "You answered: {}.",
                message["result"]["outcome"]["optionId"]
                    .as_str()
                    .unwrap_or("nothing")
            ));
        }
    }
    Err("the pipe closed before an answer".into())
}
