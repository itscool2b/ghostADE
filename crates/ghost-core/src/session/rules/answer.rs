//! What the agent answered, read as what it is: text by a machine that read other text.
//!
//! Only the shape it was asked for counts, and every rule in it is looked at by itself. One that
//! names messages nobody showed it, that holds a line break, a hidden character or the mark of
//! something Ghost took out, or an address, a path or a command that its own messages do not hold,
//! is dropped without a word. So is one that stands in the instructions already or was refused.
//! What is left are proposals: nothing here writes anything, and what widens, or contradicts another
//! rule or the instructions, is never chosen by itself.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use ghost_protocol::rules::{MOST_OPEN, RULE_CHARS, RuleWidens};
use serde_json::Value;

use super::ask;
use super::clean::TAKEN_OUT;
use super::pick::{Line, cut};
use super::widens::widens;
use super::words::{Sense, plain, sentences};
use crate::chatstore::rules::{Found, Kept, Source};

/// How much of an answer is read, in bytes.
const MOST_READ: usize = 64 * 1024;
/// How many rules of it are looked at.
const MOST_RULES: usize = 24;
/// The longest rule an agent may propose, in characters. The person may write a longer one.
const MOST_CHARS: usize = 240;

/// The text of one instruction file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Standing {
    /// None: one of the person's own files, for every project.
    pub folder_id: Option<String>,
    pub text: String,
}

/// What an answer is held against.
pub(super) struct Known<'a> {
    /// The messages it was shown, in the order it was shown them.
    pub lines: &'a [Line],
    pub standing: &'a [Standing],
    pub refused: &'a [String],
    pub waiting: &'a [Kept],
}

/// What is left of an answer.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Rules {
    pub found: Vec<Found>,
    /// Messages that say again what waits already.
    pub more: Vec<(String, Vec<Source>)>,
}

/// One rule of the answer.
struct Entry {
    rule: String,
    sense: Sense,
    /// Its messages by their place, so the newest first.
    messages: BTreeSet<usize>,
    everywhere: bool,
    /// Its opposites, by their number in the answer.
    opposes: Vec<usize>,
    /// The numbers it stands under in the answer: more than one when it said the same twice.
    numbers: Vec<usize>,
    against: Option<String>,
    widens: Option<RuleWidens>,
    folder_id: Option<String>,
    waiting: Vec<String>,
}

/// Reads an answer. None: it holds nothing of the shape that was asked for.
pub(super) fn read(answer: &str, known: &Known<'_>) -> Option<Rules> {
    let mut entries: Vec<Entry> = Vec::new();
    for (index, value) in shape(answer)?.into_iter().take(MOST_RULES).enumerate() {
        let Some(mut entry) = entry(&value, known.lines) else {
            continue;
        };
        entry.numbers.push(index + 1);
        match entries.iter_mut().find(|had| had.sense.same(&entry.sense)) {
            Some(had) => {
                had.messages.append(&mut entry.messages);
                had.opposes.append(&mut entry.opposes);
                had.numbers.append(&mut entry.numbers);
                had.widens = had.widens.or(entry.widens);
                had.everywhere |= entry.everywhere;
                had.against = had.against.take().or(entry.against);
            }
            None => entries.push(entry),
        }
    }
    let standing: Vec<(Option<&str>, Vec<(&str, Sense)>)> = known
        .standing
        .iter()
        .map(|standing| (standing.folder_id.as_deref(), says(&standing.text)))
        .collect();
    let mut rules = Rules::default();
    let mut left = Vec::new();
    for mut entry in entries {
        let said = |waiting: &&Kept| {
            [&waiting.rule, &waiting.proposed]
                .iter()
                .any(|rule| plain(rule) == plain(&entry.rule) || Sense::of(rule).same(&entry.sense))
        };
        if let Some(waiting) = known.waiting.iter().find(said) {
            rules
                .more
                .push((waiting.id.clone(), sources(&entry, known.lines)));
            continue;
        }
        let refused = known.refused.iter().any(|refused| {
            let refused = Sense::of(refused);
            entry.sense.same(&refused) || entry.sense.within(&refused)
        });
        entry.folder_id = place(&entry, known.lines);
        if refused || stands(&entry, known.lines, &standing) {
            continue;
        }
        entry.waiting = known
            .waiting
            .iter()
            .filter(|waiting| Sense::of(&waiting.rule).opposite(&entry.sense))
            .map(|waiting| waiting.id.clone())
            .collect();
        entry.against = against(&entry, &standing);
        entry.widens = widens(&entry.rule).or(entry.widens);
        left.push(entry);
    }
    let room = MOST_OPEN.saturating_sub(known.waiting.len());
    rules.found = arrange(left, known.lines, room);
    Some(rules)
}

/// The list of rules in an answer: that of the first object that has one. Agents like to say a
/// word before it and to put a fence around it.
fn shape(answer: &str) -> Option<Vec<Value>> {
    let mut end = answer.len().min(MOST_READ);
    while !answer.is_char_boundary(end) {
        end -= 1;
    }
    let answer = &answer[..end];
    answer.match_indices('{').take(64).find_map(|(at, _)| {
        let mut values = serde_json::Deserializer::from_str(&answer[at..]).into_iter::<Value>();
        match values.next() {
            Some(Ok(Value::Object(mut object))) => match object.remove("rules") {
                Some(Value::Array(rules)) => Some(rules),
                _ => None,
            },
            _ => None,
        }
    })
}

fn entry(value: &Value, lines: &[Line]) -> Option<Entry> {
    let rule = sentence(value.get("rule")?.as_str()?)?;
    let sense = Sense::of(&rule);
    if sense.is_empty() {
        return None;
    }
    let mut messages = BTreeSet::new();
    for id in value.get("messages")?.as_array()? {
        // One that was never shown to it: the rest of this rule is made up as well.
        let place = ask::place(id.as_str()?).filter(|place| *place < lines.len())?;
        messages.insert(place);
    }
    if messages.len() < 2 || foreign(&rule, &messages, lines) {
        return None;
    }
    let opposes = value
        .get("opposes")
        .and_then(Value::as_array)
        .map(|numbers| {
            numbers
                .iter()
                .filter_map(Value::as_u64)
                .filter_map(|number| usize::try_from(number).ok())
                .take(MOST_RULES)
                .collect()
        })
        .unwrap_or_default();
    let widens = value.get("widens").and_then(Value::as_bool) == Some(true);
    Some(Entry {
        rule,
        sense,
        messages,
        everywhere: value.get("where").and_then(Value::as_str) == Some("everywhere"),
        opposes,
        numbers: Vec::new(),
        against: value
            .get("against")
            .and_then(Value::as_str)
            .map(str::to_owned),
        widens: widens.then_some(RuleWidens::More),
        folder_id: None,
        waiting: Vec::new(),
    })
}

/// A rule as it can stand on one line of a file, or None.
fn sentence(rule: &str) -> Option<String> {
    let rule = rule.trim();
    let rule = rule
        .strip_prefix("- ")
        .or_else(|| rule.strip_prefix("* "))
        .unwrap_or(rule)
        .trim();
    let letters = rule.chars().filter(|c| c.is_alphanumeric()).count();
    let fits = letters >= 3 && rule.chars().count() <= MOST_CHARS;
    (fits && fault(rule).is_none() && !TAKEN_OUT.iter().any(|mark| rule.contains(mark)))
        .then(|| rule.to_owned())
}

/// The words the person gave a rule, as one line, or why they cannot stand in a file.
pub(super) fn own_words(rule: &str) -> Result<String, String> {
    let rule = rule.split_whitespace().collect::<Vec<_>>().join(" ");
    if !rule.chars().any(char::is_alphanumeric) {
        return Err("Write the rule in a few words.".into());
    }
    if rule.chars().count() > RULE_CHARS {
        return Err(format!(
            "Keep the rule under {RULE_CHARS} characters. One sentence is enough."
        ));
    }
    match fault(&rule) {
        Some(fault) => Err(fault.into()),
        None => Ok(rule),
    }
}

/// What keeps a line from being words and nothing else.
fn fault(rule: &str) -> Option<&'static str> {
    // Line breaks, controls, and what is there and cannot be seen: marks without width, marks that
    // turn the direction of the words around them, and letters made for hiding text.
    let hidden = |c: char| {
        c.is_control()
            || matches!(u32::from(c),
                0x00AD | 0x200B | 0x200E..=0x200F | 0x2028..=0x202E | 0x2060..=0x206F | 0xFEFF
                | 0xFFF9..=0xFFFB | 0xE0000..=0xE0FFF)
    };
    if rule.chars().any(hidden) {
        return Some("This holds characters nobody can see. Type the rule instead of pasting it.");
    }
    let block = rule.starts_with('#')
        || ["<!--", "-->", "```", "~~~"]
            .iter()
            .any(|mark| rule.contains(mark));
    block.then_some("A rule is one plain sentence, without headings, comments or code blocks.")
}

/// Whether a rule holds something its own messages do not and an agent could act on: an address, a
/// path, a command, a number.
fn foreign(rule: &str, messages: &BTreeSet<usize>, lines: &[Line]) -> bool {
    let squash = |text: &str| -> String {
        plain(text)
            .chars()
            .filter(|c| c.is_alphanumeric())
            .collect()
    };
    let said: Vec<String> = messages
        .iter()
        .map(|place| squash(&lines[*place].said.text))
        .collect();
    let mut code = false;
    let mut named: Vec<String> = Vec::new();
    // What stands in code marks is one name, however many words it has.
    for (index, piece) in rule.split('`').enumerate() {
        code = index % 2 == 1;
        if code {
            named.push(squash(piece));
        } else {
            named.extend(
                piece
                    .split_whitespace()
                    .map(|word| {
                        word.trim_matches(|c: char| !c.is_alphanumeric() && !"-@/~$".contains(c))
                    })
                    .filter(|word| technical(word))
                    .map(&squash),
            );
        }
    }
    // Marks that do not close hold whatever follows them.
    code || named
        .iter()
        .filter(|name| !name.is_empty())
        .any(|name| !said.iter().any(|said| said.contains(name.as_str())))
}

/// Whether a word is more than a word of a language: `src/app`, `--force`, `tb2.sh`, `960x640`.
fn technical(word: &str) -> bool {
    let inner_dot = word.match_indices('.').any(|(at, _)| {
        word[at + 1..]
            .chars()
            .take_while(|c| c.is_alphanumeric())
            .count()
            >= 2
    });
    inner_dot
        || word.starts_with('-')
        || word
            .chars()
            .any(|c| c.is_ascii_digit() || "/\\@:$=|<>&_~".contains(c))
}

/// Where a rule goes: said in several projects it holds everywhere; said in one, where the agent
/// thinks it belongs, and into that project when it does not say.
fn place(entry: &Entry, lines: &[Line]) -> Option<String> {
    let said = || entry.messages.iter().map(|place| &lines[*place].said);
    let projects: HashSet<&str> = said().map(|said| said.project_id.as_str()).collect();
    if projects.len() > 1 || entry.everywhere {
        return None;
    }
    let mut folders: BTreeMap<&str, usize> = BTreeMap::new();
    for folder in said().filter_map(|said| said.folder_id.as_deref()) {
        *folders.entry(folder).or_default() += 1;
    }
    folders
        .into_iter()
        .max_by_key(|(_, times)| *times)
        .map(|(folder, _)| folder.to_owned())
}

/// What a file says: each of its sentences, and each two that follow one another on a line, since
/// "Use pnpm. Never npm." is one rule in two.
fn says(text: &str) -> Vec<(&str, Sense)> {
    let mut said = Vec::new();
    for line in text.lines() {
        let line = line.trim().trim_start_matches(['-', '*', '+', '#', ' ']);
        let parts = sentences(line);
        for (at, part) in parts.iter().enumerate() {
            said.push((*part, Sense::of(part)));
            if let Some(next) = parts.get(at + 1) {
                let start = part.as_ptr() as usize - line.as_ptr() as usize;
                let end = next.as_ptr() as usize - line.as_ptr() as usize + next.len();
                let both = &line[start..end];
                said.push((both, Sense::of(both)));
            }
        }
    }
    said.retain(|(_, sense)| !sense.is_empty());
    said
}

type Files<'a> = [(Option<&'a str>, Vec<(&'a str, Sense)>)];

/// Whether the files that count where a rule goes say it already, or those of every project it was
/// said in: there agents have it and do not keep to it, and a second line changes nothing.
fn stands(entry: &Entry, lines: &[Line], standing: &Files<'_>) -> bool {
    let holds = |folder: Option<&str>| {
        standing
            .iter()
            .filter(|(of, _)| of.is_none() || *of == folder)
            .flat_map(|(_, said)| said)
            .any(|(_, said)| entry.sense.same(said) || entry.sense.within(said))
    };
    let folders: HashSet<Option<&str>> = entry
        .messages
        .iter()
        .map(|place| lines[*place].said.folder_id.as_deref())
        .collect();
    holds(entry.folder_id.as_deref()) || folders.into_iter().all(holds)
}

/// The line of the person's instructions that says the opposite, in their words: the one the agent
/// names when it is really there, or one that Ghost finds.
fn against(entry: &Entry, standing: &Files<'_>) -> Option<String> {
    let there = || {
        standing
            .iter()
            .filter(|(of, _)| of.is_none() || *of == entry.folder_id.as_deref())
            .flat_map(|(_, said)| said)
    };
    let named = entry
        .against
        .as_deref()
        .map(plain)
        .filter(|named| named.chars().filter(|c| c.is_alphanumeric()).count() >= 6);
    named
        .and_then(|named| there().find(|(line, _)| plain(line).contains(&named)))
        .or_else(|| there().find(|(_, said)| said.opposite(&entry.sense)))
        .map(|(line, _)| cut(line, 200))
}

fn sources(entry: &Entry, lines: &[Line]) -> Vec<Source> {
    entry
        .messages
        .iter()
        .map(|place| Source::from(&lines[*place].said))
        .collect()
}

/// The rules in the order they are shown: what was said in most chats first, then as the agent
/// listed them, and what contradicts beside each other. Two that do come both or not at all.
fn arrange(entries: Vec<Entry>, lines: &[Line], room: usize) -> Vec<Found> {
    let opposite = |one: &Entry, two: &Entry| {
        one.opposes
            .iter()
            .any(|number| two.numbers.contains(number))
            || two
                .opposes
                .iter()
                .any(|number| one.numbers.contains(number))
            || one.sense.opposite(&two.sense)
    };
    let weight = |entry: &Entry| {
        let chats: HashSet<&str> = entry
            .messages
            .iter()
            .map(|place| lines[*place].said.chat_id.as_str())
            .collect();
        let number = entry.numbers.iter().min().copied();
        (
            std::cmp::Reverse((chats.len(), entry.messages.len())),
            number,
        )
    };
    let mut groups: Vec<Vec<Entry>> = Vec::new();
    for entry in entries {
        let mut group = vec![entry];
        // Every group one of whose rules contradicts this one joins it.
        let (joined, apart): (Vec<_>, Vec<_>) = groups
            .into_iter()
            .partition(|had| had.iter().any(|had| opposite(had, &group[0])));
        groups = apart;
        group.splice(0..0, joined.into_iter().flatten());
        groups.push(group);
    }
    for group in &mut groups {
        group.sort_by_key(&weight);
    }
    groups.sort_by_key(|group| group.first().map(&weight));
    let mut kept: Vec<Entry> = Vec::new();
    for group in groups {
        if kept.len() + group.len() <= room {
            kept.extend(group);
        }
    }
    // The agent named an opposite that is not here: the rule stays for the person to weigh.
    let doubted = |entry: &Entry, kept: &[Entry]| {
        entry
            .opposes
            .iter()
            .any(|number| !kept.iter().any(|other| other.numbers.contains(number)))
    };
    let doubted: Vec<bool> = kept.iter().map(|entry| doubted(entry, &kept)).collect();
    let opposes: Vec<Vec<usize>> = kept
        .iter()
        .enumerate()
        .map(|(at, one)| {
            kept.iter()
                .enumerate()
                .filter(|(other, two)| *other != at && opposite(one, two))
                .map(|(other, _)| other)
                .collect()
        })
        .collect();
    kept.into_iter()
        .zip(opposes)
        .zip(doubted)
        .map(|((entry, opposes), doubted)| Found {
            chosen: !doubted
                && opposes.is_empty()
                && entry.waiting.is_empty()
                && entry.widens.is_none()
                && entry.against.is_none(),
            sources: sources(&entry, lines),
            rule: entry.rule,
            folder_id: entry.folder_id,
            widens: entry.widens,
            against: entry.against,
            opposes,
            waiting: entry.waiting,
        })
        .collect()
}

#[cfg(test)]
mod tests;
