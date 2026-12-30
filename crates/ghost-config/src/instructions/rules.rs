//! Rules the person took from their chats, written where their agents read them: a list of its own
//! at the end of the files that are there. One shared file gets them once, and its copies follow.
//! Where agents read different text, the fewest files that reach every one of them do. Where there
//! is no file yet, the first one is made as a switch to Universal makes it.

use std::collections::BTreeSet;

use super::{
    AddedRule, FileKind, Mode, Prepared,
    agents::{AGENTS, AgentRule},
    imports, manifest,
    model::Model,
    plan::{self, Builder},
    text,
};
use crate::{Error, Result};

/// The heading the rules stand under. Agents read it, and so do the people who share the file.
pub(super) const HEADING: &str = "## Rules from chats";

const THERE_ALREADY: &str = "These rules stand in the file already.";

pub(super) fn add(model: &Model, rules: &[AddedRule]) -> Result<Prepared> {
    let lines = lines(rules);
    if lines.is_empty() {
        return Err(Error::Unsupported("There is no rule to add.".into()));
    }
    let (mode, source) = model.mode();
    let mut prepared = match (mode, source) {
        (Mode::Universal, Some(source)) => {
            let text = with(model.content(source).unwrap_or_default(), &lines)?;
            plan::save(model, &model.files[source].key, &text)?
        }
        (Mode::PerAgent, _) => each(model, &lines)?,
        _ => {
            let source = model.default_source().ok_or_else(|| {
                Error::Unsupported("No agent on this computer has a file here.".into())
            })?;
            let text = with(model.content(source).unwrap_or_default(), &lines)?;
            plan::share(model, source, text, None, &[], None)?
        }
    };
    prepared.review.title = match lines.len() {
        1 => "Add 1 rule".into(),
        many => format!("Add {many} rules"),
    };
    let written = |index: usize| {
        let key = &model.files[index].key;
        prepared.review.files.iter().any(|file| file.key == *key)
    };
    let without: Vec<&str> = AGENTS
        .iter()
        .filter(|agent| model.installed(agent) && mode != Mode::None)
        .filter(|agent| !ways(model, agent).iter().any(|index| written(*index)))
        .map(|agent| agent.id)
        .collect();
    if !without.is_empty() {
        let one = without.len() == 1;
        prepared.review.notes.insert(
            0,
            format!(
                "{} {} none of these files here, so {} not get {}.",
                plan::names(model, &without),
                if one { "reads" } else { "read" },
                if one { "it does" } else { "they do" },
                if lines.len() == 1 { "it" } else { "them" },
            ),
        );
    }
    Ok(prepared)
}

/// Every rule once, as a line of a list.
fn lines(rules: &[AddedRule]) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for rule in rules {
        let words = rule.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if words.is_empty() {
            continue;
        }
        let line = format!("- {}", imports::as_words(&words));
        if !lines.contains(&line) {
            lines.push(line);
        }
    }
    lines
}

/// `text` with the rules that it does not hold yet, under their heading.
fn with(text: &str, rules: &[String]) -> Result<String> {
    let mut lines: Vec<&str> = text.lines().collect();
    let new: Vec<&str> = rules
        .iter()
        .map(String::as_str)
        .filter(|rule| !lines.iter().any(|line| line.trim() == *rule))
        .collect();
    if new.is_empty() {
        return Err(Error::Unsupported(THERE_ALREADY.into()));
    }
    let (heading, end) = section(&lines);
    // After the last line of the list, whatever blank lines stand before the next heading.
    let mut at = end;
    while at > 0 && lines[at - 1].trim().is_empty() {
        at -= 1;
    }
    let mut put: Vec<&str> = Vec::new();
    if heading.is_none() {
        if at > 0 {
            put.push("");
        }
        put.extend([HEADING, ""]);
    } else if at > 0 && !listed(lines[at - 1]) {
        put.push("");
    }
    put.extend(&new);
    if heading.is_none() {
        lines.truncate(at);
    }
    lines.splice(at..at, put);
    Ok(lines.join("\n") + "\n")
}

/// Whether a line is part of a list: an item, or what goes on under one.
fn listed(line: &str) -> bool {
    line.starts_with([' ', '\t', '-', '*', '+'])
}

/// The line of the rules' own heading and the end of what stands under it: the next heading as
/// high or higher, or the end of the text. A heading inside a fenced block is none.
fn section(lines: &[&str]) -> (Option<usize>, usize) {
    let mut fence: Option<&str> = None;
    let mut found = None;
    for (at, line) in lines.iter().enumerate() {
        let start = line.trim_start();
        let marker = ["```", "~~~"]
            .into_iter()
            .find(|mark| start.starts_with(mark));
        match (marker, fence) {
            (Some(marker), None) => fence = Some(marker),
            (Some(marker), Some(open)) if marker == open => fence = None,
            _ => {}
        }
        if marker.is_some() || fence.is_some() {
            continue;
        }
        if found.is_some() && (line.starts_with("# ") || line.starts_with("## ")) {
            return (found, at);
        }
        if found.is_none() && line.trim_end() == HEADING {
            found = Some(at);
        }
    }
    (found, lines.len())
}

/// The files through which text reaches an agent here: what it loads, where a link leads, and what
/// those import, for an agent that follows imports.
fn ways(model: &Model, agent: &AgentRule) -> BTreeSet<usize> {
    let mut ways = BTreeSet::new();
    for index in model
        .loaded(agent)
        .map(|loaded| loaded.files)
        .unwrap_or_default()
    {
        let file = match (model.files[index].kind, model.files[index].link_to) {
            (FileKind::Link, Some(target)) => target,
            _ => index,
        };
        let follows = agent.imports && (model.project() || agent.id == "claude");
        match model.import_of(file) {
            // Nothing of its own: only what it points to counts, and only for who follows it.
            Some(target) => ways.extend(follows.then_some(target)),
            None => {
                ways.insert(file);
                if follows && model.project() {
                    let own = &model.files[file];
                    let imported = imports::find(own.text.as_deref().unwrap_or_default());
                    ways.extend(imported.iter().filter_map(|import| {
                        let path = imports::resolve(own.path, import)?;
                        model.files.iter().position(|other| {
                            other.root == own.root && other.path.eq_ignore_ascii_case(&path)
                        })
                    }));
                }
            }
        }
    }
    ways
}

/// Agents here read different text: the fewest files that reach every one of them.
fn each(model: &Model, rules: &[String]) -> Result<Prepared> {
    let installed = AGENTS.iter().any(|agent| model.installed(agent));
    let mut waiting: Vec<BTreeSet<usize>> = Vec::new();
    let mut reason = None;
    for agent in AGENTS {
        if installed && !model.installed(agent) {
            continue;
        }
        let ways = ways(model, agent);
        let open: BTreeSet<usize> = ways
            .iter()
            .copied()
            .filter(|index| model.blocked(*index).is_none())
            .collect();
        if open.is_empty() {
            reason = reason.or_else(|| ways.iter().find_map(|index| model.blocked(*index)));
        } else {
            waiting.push(open);
        }
    }
    let mut chosen = Vec::new();
    while !waiting.is_empty() {
        let reach = |index: usize| waiting.iter().filter(|ways| ways.contains(&index)).count();
        // The most agents at once; then the shared file; the person's private one last.
        let Some(best) = waiting.iter().flatten().copied().max_by_key(|index| {
            (
                reach(*index),
                model.default_source() == Some(*index),
                model.files[*index].path != "CLAUDE.local.md",
                std::cmp::Reverse(*index),
            )
        }) else {
            break;
        };
        waiting.retain(|ways| !ways.contains(&best));
        chosen.push(best);
    }
    chosen.sort_unstable();
    if chosen.is_empty() {
        return Err(Error::Unsupported(reason.unwrap_or_else(|| {
            "No agent on this computer reads a file here that Ghost can change.".into()
        })));
    }
    let mut builder = Builder::new(model);
    let mut written = Vec::new();
    for index in &chosen {
        let file = &model.files[*index];
        // One of them may hold a rule that another does not.
        let Ok(value) = with(file.text.as_deref().unwrap_or_default(), rules) else {
            continue;
        };
        let bytes = text::encode(&value, file.encoding.unwrap_or_default());
        let notes = plan::limit_notes(model, *index, &value, bytes.len());
        builder.write(*index, bytes.clone(), None, notes);
        plan::twins(&mut builder, model, *index, &bytes);
        written.push(*index);
    }
    if written.is_empty() {
        return Err(Error::Unsupported(THERE_ALREADY.into()));
    }
    // A file that was a copy of another once, and has its own text from now on.
    let record = model.record.as_ref().and_then(|record| {
        let mut left: manifest::Entry = record.clone();
        for index in &written {
            left.copies.remove(&model.files[*index].key);
        }
        (left.copies != record.copies).then_some(Some(left))
    });
    let summary = match written.as_slice() {
        [one] => plan::describe_readers(model, *one),
        many => {
            let files: Vec<&str> = many
                .iter()
                .map(|index| model.files[*index].display.as_str())
                .collect();
            let (last, rest) = files.split_last().unwrap_or((&"", &[]));
            format!(
                "Agents read different files here, so {} and {last} get {}.",
                rest.join(", "),
                if rules.len() == 1 { "it" } else { "them" },
            )
        }
    };
    builder.finish(String::new(), summary, record)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(rules: &[&str]) -> Vec<String> {
        lines(
            &rules
                .iter()
                .map(|text| AddedRule {
                    id: String::new(),
                    text: (*text).into(),
                })
                .collect::<Vec<_>>(),
        )
    }

    #[test]
    fn rules_stand_in_a_list_of_their_own_after_everything_else() {
        let two = rules(&["Use pnpm.", " Never  use\nem dashes. ", "Use pnpm.", " "]);
        assert_eq!(two, ["- Use pnpm.", "- Never use em dashes."]);
        for (before, after) in [
            (
                "",
                "## Rules from chats\n\n- Use pnpm.\n- Never use em dashes.\n",
            ),
            (
                "Be short.\n",
                "Be short.\n\n## Rules from chats\n\n- Use pnpm.\n- Never use em dashes.\n",
            ),
            (
                "# App\n\nBe short.\n\n\n",
                "# App\n\nBe short.\n\n## Rules from chats\n\n- Use pnpm.\n- Never use em dashes.\n",
            ),
            // The list is there: it grows, and what stands after it stays after it.
            (
                "## Rules from chats\n\n- Test first.\n\n## More\n\nx\n",
                "## Rules from chats\n\n- Test first.\n- Use pnpm.\n- Never use em dashes.\n\n## More\n\nx\n",
            ),
            (
                "## Rules from chats\n### Less\nx",
                "## Rules from chats\n### Less\nx\n\n- Use pnpm.\n- Never use em dashes.\n",
            ),
            (
                "## Rules from chats\n",
                "## Rules from chats\n\n- Use pnpm.\n- Never use em dashes.\n",
            ),
            // The same words in an example are not the list.
            (
                "```\n## Rules from chats\n```\nx\n",
                "```\n## Rules from chats\n```\nx\n\n## Rules from chats\n\n- Use pnpm.\n- Never use em dashes.\n",
            ),
            // One of them is there already.
            (
                "- Use pnpm.\n",
                "- Use pnpm.\n\n## Rules from chats\n\n- Never use em dashes.\n",
            ),
        ] {
            assert_eq!(with(before, &two).unwrap(), after, "{before:?}");
        }
        let there = "- Use pnpm.\n- Never use em dashes.\n";
        assert!(with(there, &two).is_err());
    }
}
