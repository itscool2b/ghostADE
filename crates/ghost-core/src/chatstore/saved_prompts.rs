//! Reusable text kept in one profile, optionally scoped to a project. Choosing a prompt never
//! sends it. A caller that fills one gets only text, never the saved access or other settings.

use std::collections::BTreeMap;

use ghost_protocol::start::StartChoices;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Clone, Debug, Deserialize, Serialize, Type)]
pub struct SavedPrompt {
    pub id: String,
    pub name: String,
    pub text: String,
    pub project_id: Option<String>,
    pub agent_id: Option<String>,
    pub choices: StartChoices,
    pub uses: u32,
}

#[derive(Debug, Deserialize, Serialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PromptCommand {
    /// Only the management page asks for all projects.
    List {
        project_id: Option<String>,
        all: bool,
    },
    Save {
        id: Option<String>,
        name: String,
        text: String,
        project_id: Option<String>,
        agent_id: Option<String>,
        choices: StartChoices,
    },
    Delete {
        id: String,
    },
    Used {
        id: String,
        project_id: Option<String>,
    },
}

impl PromptCommand {
    pub(crate) fn writes(&self) -> bool {
        !matches!(self, Self::List { .. })
    }

    pub(crate) fn bytes(&self) -> usize {
        match self {
            Self::Save { text, choices, .. } => {
                text.len() + serde_json::to_vec(choices).map_or(0, |s| s.len()) + 1024
            }
            _ => 1024,
        }
    }

    pub(crate) fn check(&self) -> Result<(), &'static str> {
        let valid = |id: &str| {
            !id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
        };
        let (id, project) = match self {
            Self::Save {
                id,
                name,
                text,
                project_id,
                agent_id,
                choices,
            } => {
                if name.trim().is_empty()
                    || name.trim().chars().count() > 60
                    || name.chars().any(char::is_control)
                {
                    return Err("Give the prompt a name of up to 60 characters.");
                }
                if text.trim().is_empty() || text.len() > 32 * 1024 || text.contains('\0') {
                    return Err("Write some text, up to 32 KB.");
                }
                if !agent_id.as_deref().is_none_or(valid)
                    || (agent_id.is_none() && !choices.is_empty())
                {
                    return Err("Choose an agent to keep its settings.");
                }
                (id.as_deref(), project_id.as_deref())
            }
            Self::List { project_id, .. } => (None, project_id.as_deref()),
            Self::Delete { id } => (Some(id.as_str()), None),
            Self::Used { id, project_id } => (Some(id.as_str()), project_id.as_deref()),
        };
        if !id.is_none_or(valid) || !project.is_none_or(valid) {
            return Err("Choose a saved prompt and a project in this profile.");
        }
        Ok(())
    }
}

/// Resolve a prompt only against the current project, including prompts available everywhere.
pub fn get<'a>(
    prompts: &'a [SavedPrompt],
    id: &str,
    project: Option<&str>,
) -> Option<&'a SavedPrompt> {
    prompts
        .iter()
        .find(|p| p.id == id && (p.project_id.is_none() || p.project_id.as_deref() == project))
}

/// Replace blanks once. Do not interpret replacement text. Preserve JSON, templates and code with
/// space inside the braces. Doubled braces quote a literal. Keep in sync with lib/savedPrompts.ts.
pub fn fill(text: &str, values: &BTreeMap<String, String>) -> Result<String, Vec<String>> {
    let mut out = String::with_capacity(text.len());
    let mut missing = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let ch = rest.chars().next().unwrap_or_default();
        if let Some(after) = rest.strip_prefix("{{") {
            out.push('{');
            rest = if let Some((literal, tail)) = after.split_once("}}") {
                out.push_str(literal);
                out.push('}');
                tail
            } else {
                after
            };
            continue;
        }
        if ch == '{'
            && !text[..text.len() - rest.len()].ends_with('$')
            && let Some(end) = rest.find('}')
        {
            let name = &rest[1..end];
            if !name.is_empty()
                && name.trim() == name
                && name.chars().count() <= 40
                && name
                    .chars()
                    .all(|c| c.is_alphanumeric() || " -_.".contains(c))
            {
                if let Some(value) = values.get(name).filter(|s| !s.trim().is_empty()) {
                    out.push_str(value);
                } else if !missing.iter().any(|s| s == name) {
                    missing.push(name.to_owned());
                }
                rest = &rest[end + 1..];
                continue;
            }
        }
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    if missing.is_empty() {
        Ok(out)
    } else {
        Err(missing)
    }
}

fn refusal(message: &str) -> rusqlite::Error {
    rusqlite::Error::InvalidParameterName(message.into())
}

pub(crate) fn execute(
    conn: &Connection,
    now: i64,
    command: PromptCommand,
) -> rusqlite::Result<Vec<SavedPrompt>> {
    command.check().map_err(refusal)?;
    let (project, all) = match command {
        PromptCommand::List { project_id, all } => (project_id, all),
        PromptCommand::Used { id, project_id } => {
            conn.execute(
                "UPDATE saved_prompts SET uses = min(uses + 1, 4294967295), last_used = ?3
                WHERE id = ?1 AND (project_id IS NULL OR project_id = ?2)",
                params![id, project_id, now],
            )?;
            return Ok(Vec::new());
        }
        PromptCommand::Delete { id } => {
            conn.execute("DELETE FROM saved_prompts WHERE id = ?1", [id])?;
            (None, true)
        }
        PromptCommand::Save {
            id,
            name,
            text,
            project_id,
            agent_id,
            choices,
        } => {
            if let Some(project) = &project_id
                && !conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM projects WHERE id=?1 AND deleted=0 AND loose=0)",
                    [project],
                    |row| row.get::<_, bool>(0),
                )?
            {
                return Err(refusal("Choose a project in this profile."));
            }
            let choices = serde_json::to_string(&choices)
                .map_err(|_| refusal("Could not read the agent settings."))?;
            if let Some(id) = id {
                if conn.execute("UPDATE saved_prompts SET name=?2, body=?3, project_id=?4, agent_id=?5, choices=?6, updated_at=?7 WHERE id=?1",
                        params![id, name.trim(), text, project_id, agent_id, choices, now])? == 0 {
                    return Err(refusal("This prompt was deleted."));
                }
            } else {
                if conn.query_row("SELECT count(*) FROM saved_prompts", [], |row| {
                    row.get::<_, u32>(0)
                })? >= 512
                {
                    return Err(refusal(
                        "You have 512 prompts. Delete one before saving another.",
                    ));
                }
                conn.execute("INSERT INTO saved_prompts (id, name, body, project_id, agent_id, choices, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![crate::ids::new_id(), name.trim(), text, project_id, agent_id, choices, now])?;
            }
            (None, true)
        }
    };
    conn.prepare(
        "SELECT id, name, body, project_id, agent_id, choices, uses FROM saved_prompts
        WHERE project_id IS NULL OR ((?2 OR project_id=?1)
            AND project_id IN (SELECT id FROM projects WHERE deleted=0 AND loose=0))
        ORDER BY uses DESC, last_used DESC, updated_at DESC, name, id",
    )?
    .query_map(params![project, all], |row| {
        Ok(SavedPrompt {
            id: row.get(0)?,
            name: row.get(1)?,
            text: row.get(2)?,
            project_id: row.get(3)?,
            agent_id: row.get(4)?,
            choices: serde_json::from_str(&row.get::<_, String>(5)?).unwrap_or_default(),
            uses: row.get(6)?,
        })
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::test_support::TestDb;

    #[test]
    fn blanks_match_the_composer() {
        type Case = (String, BTreeMap<String, String>, String, Vec<String>);
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("prompt_cases.json")).expect("cases");
        for (body, values, filled, missing) in cases {
            let expected = if missing.is_empty() {
                Ok(filled)
            } else {
                Err(missing)
            };
            assert_eq!(fill(&body, &values), expected, "{body}");
        }
    }

    fn save(project: Option<&str>) -> PromptCommand {
        PromptCommand::Save {
            id: None,
            name: "  Review  ".into(),
            text: "Review {file}".into(),
            project_id: project.map(str::to_owned),
            agent_id: Some("codex".into()),
            choices: StartChoices::default(),
        }
    }

    #[test]
    fn prompts_have_one_scope_and_are_ordered_by_use() {
        let db = TestDb::new();
        let conn = db.conn();
        conn.execute("INSERT INTO projects (id,name,created_at,updated_at,device_id) VALUES ('p','project',1,1,'dev')", []).expect("project");
        let run = |cmd| execute(conn, 20, cmd).expect("prompt");
        let list = |project: Option<&str>| {
            run(PromptCommand::List {
                project_id: project.map(str::to_owned),
                all: false,
            })
        };
        let global = run(save(None))[0].clone();
        assert_eq!(global.name, "Review");
        run(save(Some("p")));
        assert_eq!(list(None).len(), 1);
        assert_eq!(list(Some("p")).len(), 2);
        assert_eq!(list(Some("other")).len(), 1);
        let local = list(Some("p"))
            .into_iter()
            .find(|p| p.project_id.is_some())
            .expect("local");
        assert!(get(std::slice::from_ref(&local), &local.id, None).is_none());
        run(PromptCommand::Used {
            id: local.id.clone(),
            project_id: None,
        });
        assert_eq!(list(Some("p")).iter().map(|p| p.uses).sum::<u32>(), 0);
        run(PromptCommand::Used {
            id: local.id.clone(),
            project_id: Some("p".into()),
        });
        assert_eq!(list(Some("p"))[0].uses, 1);
        run(PromptCommand::Delete { id: local.id });
        assert_eq!(list(Some("p")).len(), 1);
        assert!(execute(conn, 1, save(Some("unknown"))).is_err());
        let mut bad = save(None);
        if let PromptCommand::Save { text, .. } = &mut bad {
            *text = "💬".repeat(8193);
        }
        assert!(execute(conn, 1, bad).is_err());
    }
}
