//! A linked bot sees the project it selected, never a profile-wide schedule object.
//! Keep a profile lease and check the current grant again after each lookup.

use super::AppBackend;
use ghost_core::session::SessionManager;
use ghost_protocol::{
    Autonomy,
    coordinator::{CoordinatorAction, CoordinatorSnapshot},
    schedules::{Schedule, ScheduleChat, ScheduleInput, ScheduleWhen},
    workspace::WorkspaceFilter,
};
use ghost_remote::{
    BackendError,
    bot::project::{Operation, Permit},
    render,
};

fn unavailable(text: &str) -> BackendError {
    BackendError::new("unavailable", text)
}
fn refused() -> BackendError {
    BackendError::new(
        "refused",
        "This project action needs the person's help in Ghost.",
    )
}
fn no_schedule() -> BackendError {
    BackendError::new("not_found", "Choose a schedule from this project's list.")
}

fn board(snapshot: &CoordinatorSnapshot, mask: impl Fn(&str) -> Option<String>) -> String {
    let mut lines = vec![format!(
        "Software Factory is {}. {} tasks.",
        if snapshot.paused { "paused" } else { "active" },
        snapshot.tasks.len()
    )];
    for task in snapshot.tasks.iter().take(50) {
        let masked = mask(&task.title);
        let title = render::cut(masked.as_deref().unwrap_or(&task.title), 110);
        lines.push(format!(
            "#{} {} {}",
            task.number,
            task.status.as_str(),
            title
        ));
    }
    if snapshot.tasks.len() > 50 {
        lines.push("Open the project in Ghost for the rest.".into());
    }
    lines.join("\n")
}

/// Neither a generated schedule name nor an error is safe to repeat. They may contain
/// the instructions or output of a task. Return the cadence, state and opaque id only.
fn schedule_row(schedule: &Schedule) -> String {
    let when = match &schedule.when {
        ScheduleWhen::Every { minutes } => format!("every {minutes} min"),
        ScheduleWhen::At { hour, minute, days } => {
            format!("{hour:02}:{minute:02} local on {} days a week", days.len())
        }
    };
    format!(
        "Schedule {} ({}, {when})",
        schedule.id,
        if schedule.enabled { "active" } else { "paused" }
    )
}

async fn factory(
    sessions: &SessionManager,
    project: &str,
    op: Operation,
    permit: &Permit,
) -> Result<String, BackendError> {
    let off =
        || unavailable("The person must start Software Factory for this project in Ghost first.");
    if !sessions.coordination() {
        return Err(off());
    }
    let snapshot = sessions
        .coordinator_snapshot(project)
        .await
        .map_err(|_| off())?;
    let chat = snapshot.coordinator_chat_id.as_deref().ok_or_else(off)?;
    permit.check(project)?;
    if !sessions.coordination() {
        return Err(off());
    }
    if op == Operation::Board {
        let masker = sessions.chat_masker(chat).await.map_err(|_| refused())?;
        if masker.is_blind() {
            return Err(refused());
        }
        return Ok(board(&snapshot, |title| masker.mask_for_reader(title)));
    }
    let trigger = matches!(op, Operation::Goal(_) | Operation::ResumeFactory);
    let required = if trigger {
        if snapshot.paused && matches!(op, Operation::Goal(_)) {
            return Err(unavailable(
                "Software Factory is paused. Resume it before giving it a goal.",
            ));
        }
        // Resuming can deliver held worker reports. A link cannot trigger a coordinator
        // that is already allowed to do more without asking than the link can approve.
        let workspace = sessions
            .workspace_snapshot(WorkspaceFilter {
                project_id: Some(project.to_owned()),
                include_archived: false,
            })
            .await
            .map_err(|_| refused())?;
        let coordinator = workspace
            .chats
            .iter()
            .find(|c| c.project_id == project && c.chat.id == chat && !c.archived)
            .ok_or_else(off)?;
        sessions
            .refuse_unattended(&coordinator.chat.agent_id)
            .map_err(|_| refused())?;
        let options = sessions.lists(chat).await.map_err(|_| refused())?;
        Some(options.autonomy.requested)
    } else {
        None
    };
    let may_apply = || {
        if !sessions.coordination() {
            return Err(off());
        }
        let most = permit.check(project)?;
        if required.is_some_and(|access| !most.covers(access)) {
            return Err(refused());
        }
        Ok(())
    };
    match op {
        Operation::Goal(task) => {
            // Send to the existing coordinator, with the actual sender. Calling factory_task
            // would create a new coordinator or unpause one and attribute the task to the person.
            let current = sessions
                .coordinator_snapshot(project)
                .await
                .map_err(|_| off())?;
            if current.paused || current.coordinator_chat_id.as_deref() != Some(chat) {
                return Err(off());
            }
            may_apply()?;
            crate::remote_bots::send(
                sessions,
                chat,
                format!("New Software Factory goal\n\n{task}"),
                Vec::new(),
                permit.sender(),
            )
            .await
            .map_err(|_| refused())?;
            Ok("Sent the goal to the project's coordinator.".into())
        }
        Operation::PauseFactory | Operation::ResumeFactory => {
            let paused = op == Operation::PauseFactory;
            if snapshot.paused == paused {
                return Err(unavailable("Software Factory is already in that state."));
            }
            may_apply()?;
            sessions
                .coordinator_apply(project, CoordinatorAction::Pause { paused })
                .await
                .map_err(|_| refused())?;
            Ok(if paused {
                "Paused Software Factory."
            } else {
                "Resumed Software Factory."
            }
            .into())
        }
        _ => Err(refused()),
    }
}

pub(super) async fn apply(
    app: &AppBackend,
    project: &str,
    op: Operation,
    permit: &Permit,
) -> Result<String, BackendError> {
    permit.check(project)?;
    let sessions = app.sessions().map_err(super::failed)?;
    match op {
        Operation::Board
        | Operation::Goal(_)
        | Operation::PauseFactory
        | Operation::ResumeFactory => factory(&sessions, project, op, permit).await,
        Operation::List => {
            let list = sessions.schedules().await.map_err(|_| refused())?;
            permit.check(project)?;
            Ok(list
                .schedules
                .iter()
                .filter(|s| s.project_id.as_deref() == Some(project))
                .map(schedule_row)
                .collect::<Vec<_>>()
                .join("\n"))
        }
        Operation::Make {
            message,
            agent,
            when,
        } => {
            let snapshot = sessions
                .workspace_snapshot(WorkspaceFilter {
                    project_id: Some(project.to_owned()),
                    include_archived: false,
                })
                .await
                .map_err(|_| refused())?;
            let folder = snapshot
                .projects
                .iter()
                .find(|p| p.id == project && !p.loose)
                .and_then(|p| p.folders.iter().find(|f| f.worktree_of.is_none()))
                .ok_or_else(|| unavailable("Choose a project with its own folder."))?;
            permit.check(project)?;
            let agent_id = app
                .agent_for(Some(&folder.id), agent.as_deref())
                .await
                .map_err(|_| refused())?;
            sessions
                .refuse_unattended(&agent_id)
                .map_err(|_| refused())?;
            let input = ScheduleInput {
                id: None,
                name: String::new(),
                message,
                folder_id: Some(folder.id.clone()),
                agent_id,
                model: None,
                effort: None,
                access: Some(Autonomy::Ask),
                when,
                chat: ScheduleChat::New,
                worktree: false,
            };
            permit.check(project)?;
            let id = sessions
                .schedule_propose(input, project)
                .await
                .map_err(|_| {
                    unavailable("Could not save the schedule. Check its agent and folder in Ghost.")
                })?;
            Ok(format!(
                "Saved schedule {id}, paused in Ask mode. Run it once by id. The owner can turn on repeats in Automations."
            ))
        }
        Operation::PauseSchedule(id) => {
            permit.check(project)?;
            sessions
                .schedule_pause_in(&id, project)
                .await
                .map_err(|_| no_schedule())?;
            Ok("Paused the schedule.".into())
        }
        Operation::Run(id) => {
            let list = sessions.schedules().await.map_err(|_| refused())?;
            let schedule = list
                .schedules
                .iter()
                .find(|s| s.id == id && s.project_id.as_deref() == Some(project))
                .ok_or_else(no_schedule)?;
            sessions
                .refuse_unattended(&schedule.agent_id)
                .map_err(|_| refused())?;
            let most = permit.check(project)?;
            if !most.covers(schedule.access) {
                return Err(refused());
            }
            let chat = sessions
                .schedule_run_in(&id, most, project)
                .await
                .map_err(|_| {
                    unavailable(
                        "Could not start this schedule. Open Automations in Ghost to check it.",
                    )
                })?;
            Ok(format!("Started the schedule in chat {chat}."))
        }
        // A webhook is paused under the registry lock without involving a desktop command.
        Operation::PauseHook(_) => Err(refused()),
    }
}
