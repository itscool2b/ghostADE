//! A link can only reach an existing project. A desktop checks this permit again after
//! resolving a schedule or coordinator. An arbitrary client cannot construct a permit.

use std::sync::Arc;

use ghost_protocol::{
    Autonomy, PromptSender,
    schedules::{ScheduleWhen, limits},
};
use serde::Deserialize;
use serde_json::Value;

use super::{
    Answer, Most, Needs, control,
    fence::{Gate, refused},
};
use crate::backend::{Backend, BackendError};

const UNKNOWN: &str = "Choose one project from projects, by name or id.";
const BAD: &str =
    "Check the fields for this action. Use an id from list to pause or run a schedule.";

/// The only project operations that can reach the desktop through these tools.
#[derive(Debug, PartialEq, Eq)]
pub enum Operation {
    Board,
    Goal(String),
    PauseFactory,
    ResumeFactory,
    List,
    Make {
        message: String,
        agent: Option<String>,
        when: ScheduleWhen,
    },
    PauseSchedule(String),
    Run(String),
    PauseHook(String),
}

impl Operation {
    pub(crate) fn writes(&self) -> bool {
        !matches!(self, Self::List | Self::Board)
    }

    pub(crate) fn starts(&self) -> bool {
        matches!(self, Self::Goal(_) | Self::ResumeFactory | Self::Run(_))
    }
}

/// A live link check scoped to this project. Approval and full access are independent of
/// full control. A call originating in an agent cannot create a way around its own limits.
pub struct Permit {
    gate: Arc<dyn Gate>,
    project: String,
    sender: PromptSender,
    writes: bool,
}

impl Permit {
    pub(crate) fn new(
        gate: Arc<dyn Gate>,
        project: &str,
        sender: PromptSender,
        writes: bool,
    ) -> Self {
        Self {
            gate,
            project: project.to_owned(),
            sender,
            writes,
        }
    }

    pub fn sender(&self) -> &PromptSender {
        &self.sender
    }

    pub fn check(&self, project: &str) -> Result<Autonomy, BackendError> {
        let current = self.gate.stands()?;
        if !Needs::Full.met_by(current.rights) {
            return Err(refused(Needs::Full.refusal(current.rights)));
        }
        if self.project != project || !current.sees(project) {
            return Err(BackendError::new("not_found", UNKNOWN));
        }
        if self.writes && current.within.is_some() {
            return Err(refused(
                "Agents in a chat cannot change a project's background work.",
            ));
        }
        Ok(match Most::of(current.rights) {
            Most::Ask => Autonomy::Ask,
            Most::AutoEdit => Autonomy::AutoEdit,
            Most::Anything => Autonomy::FullAuto,
        })
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Factory {
    Board { project: String },
    Goal { project: String, goal: String },
    Pause { project: String },
    Resume { project: String },
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Automation {
    List {
        project: String,
    },
    Make {
        project: String,
        message: String,
        agent: Option<String>,
        minutes: Option<u32>,
        time: Option<String>,
    },
    Pause {
        project: String,
        id: String,
    },
    Run {
        project: String,
        id: String,
    },
}

fn interval(minutes: Option<u32>, time: Option<String>) -> Result<ScheduleWhen, Answer> {
    match (minutes, time) {
        (Some(minutes), None) if (limits::EVERY_LEAST..=limits::EVERY_MOST).contains(&minutes) => {
            Ok(ScheduleWhen::Every { minutes })
        }
        (None, Some(time))
            if time.len() == 5
                && time.as_bytes()[2] == b':'
                && time
                    .bytes()
                    .enumerate()
                    .all(|(i, c)| i == 2 || c.is_ascii_digit()) =>
        {
            let hour = time[..2].parse::<u8>().unwrap_or(24);
            let minute = time[3..].parse::<u8>().unwrap_or(60);
            if hour < 24 && minute < 60 {
                return Ok(ScheduleWhen::At {
                    hour,
                    minute,
                    days: (0..7).collect(),
                });
            }
            Err(Answer::failed("Give a local time from 00:00 to 23:59."))
        }
        _ => Err(Answer::failed(
            "Give minutes from 15 to 10080, or a daily local time in HH:MM.",
        )),
    }
}

fn id_ok(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn parse(tool: &str, args: &Value) -> Result<(String, Operation), Answer> {
    let bad = || Answer::failed_for("invalid", BAD);
    let selected = match tool {
        "factory" => match serde_json::from_value(args.clone()).map_err(|_| bad())? {
            Factory::Board { project } => (project, Operation::Board),
            Factory::Pause { project } => (project, Operation::PauseFactory),
            Factory::Resume { project } => (project, Operation::ResumeFactory),
            Factory::Goal { project, goal } => {
                let goal = goal.trim();
                if goal.is_empty() || goal.len() > ghost_protocol::factory::limits::TASK_BYTES {
                    return Err(Answer::failed(
                        "Give a Software Factory goal of up to 8 KiB.",
                    ));
                }
                (project, Operation::Goal(goal.to_owned()))
            }
        },
        "automation" => match serde_json::from_value(args.clone()).map_err(|_| bad())? {
            Automation::List { project } => (project, Operation::List),
            Automation::Make {
                project,
                message,
                agent,
                minutes,
                time,
            } => {
                if message.trim().is_empty()
                    || message.len() > limits::MESSAGE_BYTES
                    || agent.as_deref().is_some_and(|name| {
                        name.trim().is_empty()
                            || name.len() > 128
                            || name.chars().any(char::is_control)
                    })
                {
                    return Err(bad());
                }
                (
                    project,
                    Operation::Make {
                        message,
                        agent,
                        when: interval(minutes, time)?,
                    },
                )
            }
            Automation::Pause { project, id } => {
                let op = match id.strip_prefix("hook-") {
                    Some(key) if id_ok(key) => Operation::PauseHook(key.to_owned()),
                    None if id_ok(&id) => Operation::PauseSchedule(id),
                    _ => return Err(bad()),
                };
                (project, op)
            }
            Automation::Run { project, id } if id_ok(&id) && !id.starts_with("hook-") => {
                (project, Operation::Run(id))
            }
            _ => return Err(bad()),
        },
        _ => return Err(bad()),
    };
    if selected.0.trim().is_empty() || selected.0.len() > 1024 {
        return Err(Answer::failed(UNKNOWN));
    }
    Ok(selected)
}

pub(super) async fn run(
    backend: &Arc<dyn Backend>,
    tool: &str,
    args: &Value,
) -> Result<Answer, Answer> {
    let (name, op) = parse(tool, args)?;
    let overview = backend.overview().await?;
    let mut matching = overview
        .projects
        .iter()
        .filter(|p| !p.loose && (p.id == name.trim() || p.name.eq_ignore_ascii_case(name.trim())));
    let project = matching
        .next()
        .filter(|_| matching.next().is_none())
        .ok_or_else(|| Answer::failed_for("not_found", UNKNOWN))?;
    let words = backend.bot_project(&project.id, op, None).await?;
    Ok(control::data(
        if tool == "factory" {
            "Software Factory"
        } else {
            "Automations"
        },
        &words,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_a_goal_or_a_reviewed_schedule_can_be_requested() {
        let bad = [
            json!({"action":"make","minutes":14,"message":"x"}),
            json!({"action":"make","time":"24:00","message":"x"}),
            json!({"action":"make","time":"23:20","minutes":60,"message":"x"}),
            json!({"action":"make","minutes":60,"message":"x","access":"full_auto"}),
            json!({"action":"run","id":"hook-abc"}),
            json!({"action":"pause","id":"../../outside"}),
            json!({"action":"delete","id":"x"}),
            json!({"action":"list","address":true}),
        ];
        for mut args in bad {
            args["project"] = json!("p");
            assert!(parse("automation", &args).is_err());
        }
        assert!(
            parse(
                "factory",
                &json!({"project":"p","action":"goal","goal":" " })
            )
            .is_err()
        );
        assert!(
            parse(
                "factory",
                &json!({"project":"p","action":"goal","goal":"x","mode":"unattended"})
            )
            .is_err()
        );
        assert!(matches!(
            parse(
                "automation",
                &json!({"project":"p","action":"make","time":"03:07","message":"x"})
            ),
            Ok((
                _,
                Operation::Make {
                    when: ScheduleWhen::At {
                        hour: 3,
                        minute: 7,
                        ..
                    },
                    ..
                }
            ))
        ));
    }
}
