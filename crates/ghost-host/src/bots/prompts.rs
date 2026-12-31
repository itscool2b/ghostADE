//! A saved prompt contributes only its words. The agent, access, options and sender of
//! the new task are still chosen by the normal, permission-checked task path.
use ghost_core::{
    chatstore::saved_prompts::{self, PromptCommand, SavedPrompt},
    session::{SessionError, SessionManager},
};
use std::collections::BTreeMap;

pub async fn saved_prompt(
    sessions: &SessionManager,
    project: Option<&str>,
    name: &str,
    values: &BTreeMap<String, String>,
) -> Result<String, SessionError> {
    let available = sessions
        .saved_prompts(PromptCommand::List {
            project_id: project.map(str::to_owned),
            all: false,
        })
        .await?;
    let text = resolve(&available, project, name, values)?;
    if let Some(id) = project {
        let masker = sessions.project_masker(id).await?;
        return Ok(masker.mask(&text).unwrap_or(text));
    }
    Ok(text)
}

fn resolve(
    available: &[SavedPrompt],
    project: Option<&str>,
    name: &str,
    values: &BTreeMap<String, String>,
) -> Result<String, SessionError> {
    let mut found = available.iter().filter(|p| {
        (p.project_id.is_none() || p.project_id.as_deref() == project)
            && p.name.eq_ignore_ascii_case(name.trim())
    });
    let Some(prompt) = found.next() else {
        return Err(SessionError::Organization(
            "No saved prompt with this name is available here.".into(),
        ));
    };
    if found.next().is_some() {
        return Err(SessionError::Organization(
            "More than one saved prompt has this name. Rename one in Ghost.".into(),
        ));
    }
    // Bound even a single blank repeated throughout a long template before allocating a result.
    let mut space = 64usize * 1024;
    for (key, value) in values {
        let copies = prompt.text.matches(&format!("{{{key}}}")).count();
        space = space
            .checked_sub(copies.saturating_mul(value.len()))
            .ok_or_else(|| SessionError::Organization("The filled prompt is too long.".into()))?;
    }
    saved_prompts::fill(&prompt.text, values).map_err(|_| {
        SessionError::Organization("Give a value for every blank in this prompt.".into())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn named(project: Option<&str>, text: &str) -> SavedPrompt {
        SavedPrompt {
            id: "id".into(),
            name: "Review".into(),
            text: text.into(),
            project_id: project.map(str::to_owned),
            agent_id: Some("other".into()),
            choices: Default::default(),
            uses: 0,
        }
    }
    #[test]
    fn the_name_selects_only_words_from_the_requested_project_or_global_scope() {
        let mut prompts = vec![
            named(Some("other"), "hidden"),
            named(Some("p"), "Check {thing}"),
        ];
        let values = BTreeMap::from([("thing".into(), "{other}".into())]);
        assert_eq!(
            resolve(&prompts, Some("p"), "review", &values).unwrap(),
            "Check {other}"
        );
        assert!(resolve(&prompts, None, "review", &values).is_err());
        assert!(resolve(&prompts, Some("p"), "review", &BTreeMap::new()).is_err());
        prompts.push(named(None, "Global"));
        assert!(resolve(&prompts, Some("p"), "review", &values).is_err());
        assert_eq!(
            resolve(&prompts, None, "Review", &values).unwrap(),
            "Global"
        );
        let repeated = named(None, &"{thing}".repeat(1000));
        assert!(
            resolve(
                &[repeated],
                None,
                "Review",
                &BTreeMap::from([("thing".into(), "x".repeat(70))])
            )
            .is_err()
        );
    }
}
