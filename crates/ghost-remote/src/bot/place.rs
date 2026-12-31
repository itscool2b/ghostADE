//! Where a task's chat works: in a folder of a project, or without one.

use ghost_protocol::workspace::ProjectSummary;

use super::{Answer, HandedBy};
use crate::{loose, wire::Overview};

/// What a bot reads where a project's name would stand.
pub(super) const NO_FOLDER: &str = "a chat without a folder";

/// Where a task goes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Place<'a> {
    Project(&'a ProjectSummary),
    /// A chat without a folder ([`crate::loose`]): Ghost makes it an empty one.
    NoFolder,
}

/// The project a task is for: the one named (by id or name), else the only one, else the one
/// worked in most recently. Never one that only holds a chat without a folder. Where there is no
/// project at all the task gets such a chat itself, and a phone asks for one by the id under
/// which it lists them.
pub(super) fn pick<'a>(overview: &'a Overview, asked: Option<&str>) -> Result<Place<'a>, Answer> {
    let projects = || overview.projects.iter().filter(|project| !project.loose);
    let asked = asked.map(str::trim).filter(|asked| !asked.is_empty());
    if asked.is_some_and(loose::is_chats) {
        return Ok(Place::NoFolder);
    }
    let names = || {
        projects()
            .map(|project| format!("{} ({})", project.name, project.id))
            .collect::<Vec<_>>()
            .join(", ")
    };
    if let Some(asked) = asked {
        return projects()
            .find(|project| project.id == asked)
            .or_else(|| projects().find(|project| project.name.eq_ignore_ascii_case(asked)))
            .map(Place::Project)
            .ok_or_else(|| {
                Answer::failed(if projects().next().is_none() {
                    "There are no projects yet. With full control, new_project makes one from a folder. A task without a project gets a chat without a folder.".to_owned()
                } else {
                    format!("There is no project \"{asked}\". The projects: {}.", names())
                })
            });
    }
    let mut all = projects();
    match (all.next(), all.next()) {
        (None, _) => Ok(Place::NoFolder),
        (Some(only), None) => Ok(Place::Project(only)),
        _ => overview
            .chats
            .iter()
            .filter(|entry| !entry.archived)
            .filter_map(|entry| {
                let project = projects().find(|project| project.id == entry.project_id)?;
                Some((entry.chat.updated_at, project))
            })
            .max_by_key(|(updated_at, _)| *updated_at)
            .map(|(_, project)| Place::Project(project))
            .ok_or_else(|| Answer::failed(format!("Name the project: {}.", names()))),
    }
}

/// The goal of a task without a folder with how to go about it: what `brief` says of a project's
/// checks, its branches and its commits has no meaning there.
pub(super) fn brief(goal: &str, by: HandedBy) -> String {
    format!(
        "{goal}\n\n---\n{} Work on it end to end, without waiting for more instructions:\n- You are in a new, empty folder that Ghost made for this chat. There is no project in it and no Git repository.\n- Plan briefly, then do the work. Keep the files you make in this folder.\n- Check your work: run what you wrote and fix what fails.\n- Finish with a short summary: what you made and where it is, how you checked it, and anything left or uncertain.",
        by.words()
    )
}

#[cfg(test)]
mod tests {
    use ghost_protocol::workspace::WorkspaceChat;
    use serde_json::json;

    use super::*;

    fn project(id: &str, name: &str, loose: bool) -> ProjectSummary {
        serde_json::from_value(json!({
            "id": id, "name": name, "color": null, "default_agent": null, "default_model": null,
            "folders": [], "created_at": 1, "updated_at": 1, "loose": loose,
        }))
        .expect("project")
    }

    fn chat(id: &str, project: &str, updated_at: i64, loose: bool) -> WorkspaceChat {
        serde_json::from_value(json!({
            "chat": {
                "id": id, "title": id, "agent_id": "claude-code", "agent_host": { "type": "native" },
                "agent_name": "Claude Code", "folder": "/work", "folder_state": "ok",
                "status": "ready", "needs_attention": false, "created_at": 1, "updated_at": updated_at,
            },
            "project_id": project, "folder_id": "f", "pinned": false, "archived": false,
            "marks": { "loose": loose },
        }))
        .expect("chat")
    }

    fn overview(projects: Vec<ProjectSummary>, chats: Vec<WorkspaceChat>) -> Overview {
        Overview {
            host_name: "Studio".into(),
            projects,
            chats,
            agents: vec![],
            default_agent: None,
        }
    }

    fn id(place: Result<Place<'_>, Answer>) -> String {
        match place {
            Ok(Place::Project(project)) => project.id.clone(),
            Ok(Place::NoFolder) => "no folder".into(),
            Err(answer) => answer.text,
        }
    }

    #[test]
    fn a_task_goes_to_the_project_named_or_worked_in_last() {
        let two = overview(
            vec![project("p1", "App", false), project("p2", "Website", false)],
            vec![chat("c1", "p1", 1, false), chat("c2", "p2", 2, false)],
        );
        assert_eq!(id(pick(&two, Some("p1"))), "p1");
        assert_eq!(id(pick(&two, Some(" app "))), "p1");
        assert_eq!(id(pick(&two, None)), "p2");
        assert_eq!(id(pick(&two, Some("  "))), "p2");
        let one = overview(vec![project("p1", "App", false)], vec![]);
        assert_eq!(id(pick(&one, None)), "p1");
        let quiet = overview(two.projects.clone(), vec![]);
        assert!(id(pick(&quiet, None)).starts_with("Name the project: App (p1), Website (p2)."));
        assert_eq!(
            id(pick(&two, Some("Shop"))),
            "There is no project \"Shop\". The projects: App (p1), Website (p2)."
        );
    }

    #[test]
    fn a_project_nobody_sees_is_never_picked() {
        // The chat without a folder is the one that went on last, and its project comes first.
        let some = overview(
            vec![
                project("h1", "No folder", true),
                project("p1", "App", false),
                project("p2", "Website", false),
            ],
            vec![
                chat("c1", "p1", 2, false),
                chat("c2", "p2", 1, false),
                chat("c3", "h1", 9, true),
            ],
        );
        assert_eq!(id(pick(&some, None)), "p1");
        for asked in ["h1", "No folder"] {
            let said = id(pick(&some, Some(asked)));
            assert!(said.contains("There is no project"), "{said}");
            assert!(!said.contains("(h1)"), "{said}");
        }
        // Beside it, one project is still the only one.
        let one = overview(
            vec![
                project("h1", "No folder", true),
                project("p1", "App", false),
            ],
            vec![chat("c3", "h1", 9, true)],
        );
        assert_eq!(id(pick(&one, None)), "p1");
    }

    #[test]
    fn without_any_project_the_task_gets_a_chat_without_a_folder() {
        let none = overview(vec![], vec![]);
        assert_eq!(id(pick(&none, None)), "no folder");
        let hidden = overview(
            vec![project("h1", "No folder", true)],
            vec![chat("c3", "h1", 9, true)],
        );
        assert_eq!(id(pick(&hidden, None)), "no folder");
        // One that was named is not quietly replaced by a chat somewhere else.
        assert!(id(pick(&none, Some("App"))).starts_with("There are no projects yet."));
        // A phone names them by the project it lists them in, whatever else there is.
        let two = overview(vec![project("p1", "App", false)], vec![]);
        assert_eq!(id(pick(&two, Some(loose::CHATS))), "no folder");
    }

    #[test]
    fn the_brief_of_a_task_without_a_folder_speaks_of_no_project() {
        let said = brief("Compare the two logs", HandedBy::Assistant);
        assert!(said.starts_with("Compare the two logs\n\n---\nThis is a task handed to you"));
        assert!(said.contains("empty folder that Ghost made for this chat"));
        for word in ["worktree", "branch", "Commit", "pull request"] {
            assert!(!said.contains(word), "{word}: {said}");
        }
        assert!(brief("x", HandedBy::Phone).contains("from Ghost on their phone"));
    }
}
