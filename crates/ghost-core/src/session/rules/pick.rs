//! Which of the person's messages an agent is shown: a month of them can be megabytes, and it is
//! asked about what repeats, so what repeats goes first.
//!
//! In this order, and the newest first in each: corrections that somebody else of the same month
//! repeats in another chat; corrections; whatever is said alike in several chats; the rest, for as
//! long as there is room. A look that goes on from an earlier one reads what is new, and of what it
//! read before only what says the same as something new.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ghost_protocol::Millis;

use super::words::{Sense, corrects, plain, rules, sentences};
use crate::chatstore::rules::Said;

/// How much of the person's messages goes to an agent at most, in bytes.
pub(super) const BUDGET: usize = 60 * 1024;
/// The most of one message.
const MOST_OF_ONE: usize = 700;
/// What a message costs besides its words: its number, its chat and its day.
const AROUND: usize = 80;
/// How many sentences of a message are compared.
const COMPARED: usize = 8;
/// A word in more sentences than this says nothing about which are alike.
const COMMON: usize = 300;

/// One message as it is shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Line {
    pub said: Said,
    /// Its words, cut: `said.text` is the whole message.
    pub text: String,
}

/// What is shown, newest first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Picked {
    pub lines: Vec<Line>,
    /// How many of them are new since the last look.
    pub new: usize,
}

impl Picked {
    pub(super) fn chats(&self) -> usize {
        self.lines
            .iter()
            .map(|line| line.said.chat_id.as_str())
            .collect::<BTreeSet<_>>()
            .len()
    }
}

/// How much a message says about what repeats, the first the most.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Weight {
    RepeatedCorrection,
    Correction,
    Repeated,
    Other,
}

/// Chooses from `said`, all of it cleaned. `read_to`: up to when an earlier look read.
pub(super) fn pick(said: Vec<Said>, read_to: Option<Millis>, budget: usize) -> Picked {
    let lines: Vec<Line> = said
        .into_iter()
        .filter_map(|said| {
            let text = excerpt(&said.text);
            tells(&text).then_some(Line { said, text })
        })
        .collect();
    let new = |line: &Line| read_to.is_none_or(|read_to| line.said.at > read_to);
    let corrected: Vec<bool> = lines
        .iter()
        .map(|line| line.said.answers && corrects(&line.said.text))
        .collect();
    let alike = alike(&lines, &corrected);
    let mut order: Vec<(Weight, usize)> = lines
        .iter()
        .enumerate()
        .filter(|(at, line)| new(line) || alike[*at].iter().any(|other| new(&lines[*other])))
        .map(|(at, line)| {
            let repeated = alike[at]
                .iter()
                .any(|other| lines[*other].said.chat_id != line.said.chat_id);
            let weight = match (corrected[at], repeated) {
                (true, true) => Weight::RepeatedCorrection,
                (true, false) => Weight::Correction,
                (false, true) => Weight::Repeated,
                (false, false) => Weight::Other,
            };
            (weight, at)
        })
        .collect();
    // The messages come newest first, so their places are the order within a weight.
    order.sort_unstable();
    let mut room = budget;
    let mut taken = BTreeSet::new();
    for (_, at) in order {
        let cost = lines[at].text.len() + AROUND;
        if cost <= room {
            room -= cost;
            taken.insert(at);
        }
    }
    let lines: Vec<Line> = lines
        .into_iter()
        .enumerate()
        .filter(|(at, _)| taken.contains(at))
        .map(|(_, line)| line)
        .collect();
    let new = lines.iter().filter(|line| new(line)).count();
    Picked { lines, new }
}

/// Whether there is enough in a message to say how to work: "ok", "go on" and a command are not.
fn tells(text: &str) -> bool {
    if text.starts_with('/') && !text.contains(' ') {
        return false;
    }
    let letters = text.chars().filter(|c| c.is_alphanumeric()).count();
    // In scripts without spaces four characters say as much as three words.
    letters >= 9 || (letters >= 4 && text.chars().any(|c| u32::from(c) > 0x2E80))
}

/// A message as it is shown: without what it quotes, and a long one as its first sentence and
/// those that say how to work.
pub(super) fn excerpt(text: &str) -> String {
    let typed = without_quotes(text);
    if typed.len() <= MOST_OF_ONE {
        return typed;
    }
    let mut kept: Vec<String> = Vec::new();
    let mut length = 0;
    for (at, sentence) in sentences(&typed).into_iter().enumerate() {
        if at > 0 && !rules(sentence) {
            continue;
        }
        let sentence = cut(sentence, 240);
        if length + sentence.len() + 1 > MOST_OF_ONE {
            break;
        }
        length += sentence.len() + 1;
        kept.push(sentence);
    }
    kept.join(" ")
}

/// Without code between fences and without lines that quote somebody: those are not the person's
/// words, and often long.
fn without_quotes(text: &str) -> String {
    let mut fenced = false;
    let mut kept: Vec<&str> = Vec::new();
    for line in text.lines() {
        let start = line.trim_start();
        if start.starts_with("```") || start.starts_with("~~~") {
            fenced = !fenced;
            if fenced {
                kept.push("[code]");
            }
        } else if !fenced && !start.starts_with('>') && !line.trim().is_empty() {
            kept.push(line.trim());
        }
    }
    kept.join("\n")
}

/// The start of `text` at a word's end, at most `most` bytes and a sign that it goes on.
pub(super) fn cut(text: &str, most: usize) -> String {
    if text.len() <= most {
        return text.to_owned();
    }
    let mut end = most;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let start = &text[..end];
    let start = match start.rfind(char::is_whitespace) {
        Some(space) if space * 2 > end => &start[..space],
        _ => start,
    };
    format!("{}...", start.trim_end())
}

/// For every message the others that say something alike.
fn alike(lines: &[Line], corrected: &[bool]) -> Vec<BTreeSet<usize>> {
    // Every sentence with its message, and which sentences hold a word.
    let mut said: Vec<(usize, Sense)> = Vec::new();
    let mut holding: HashMap<String, Vec<usize>> = HashMap::new();
    for (at, line) in lines.iter().enumerate() {
        for sentence in sentences(&line.text).into_iter().take(COMPARED) {
            let sense = Sense::of(sentence);
            if sense.is_empty() {
                continue;
            }
            for word in sense.words() {
                holding.entry(word.to_owned()).or_default().push(said.len());
            }
            said.push((at, sense));
        }
    }
    let mut alike = vec![BTreeSet::new(); lines.len()];
    for (index, (at, sense)) in said.iter().enumerate() {
        let mut shared: BTreeMap<usize, usize> = BTreeMap::new();
        for word in sense.words() {
            let others = &holding[word];
            if others.len() <= COMMON {
                for other in others.iter().filter(|other| **other > index) {
                    *shared.entry(*other).or_default() += 1;
                }
            }
        }
        for (other, both) in shared {
            let (there, theirs) = &said[other];
            if there == at {
                continue;
            }
            let all = sense.words().count() + theirs.words().count() - both;
            // Two words and half of what is said; for a correction of a word or two, the one.
            let close =
                (both >= 2 && both * 2 >= all) || (all <= 3 && corrected[*at] && corrected[*there]);
            if close {
                alike[*at].insert(*there);
                alike[*there].insert(*at);
            }
        }
    }
    // The same words again, whatever they are.
    let mut same: BTreeMap<String, usize> = BTreeMap::new();
    for (at, line) in lines.iter().enumerate() {
        if let Some(first) = same.insert(plain(&line.text), at) {
            alike[at].insert(first);
            alike[first].insert(at);
        }
    }
    alike
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: Millis = 86_400_000;

    /// Messages, the newest first, as (chat, words). A chat named with a capital was answered.
    fn said(messages: &[(&str, &str)]) -> Vec<Said> {
        messages
            .iter()
            .enumerate()
            .map(|(at, (chat, text))| Said {
                id: format!("m{at}"),
                chat_id: chat.to_lowercase(),
                project_id: "p".into(),
                folder_id: None,
                at: (1000 - at as i64) * DAY,
                text: (*text).into(),
                answers: chat.starts_with(char::is_uppercase),
            })
            .collect()
    }

    fn ids(picked: &Picked) -> Vec<&str> {
        picked
            .lines
            .iter()
            .map(|line| line.said.id.as_str())
            .collect()
    }

    fn all(messages: &[(&str, &str)]) -> Vec<Said> {
        said(messages)
    }

    #[test]
    fn everything_worth_reading_goes_while_there_is_room_newest_first() {
        let picked = pick(
            all(&[
                ("a", "Add a settings page for the themes"),
                ("A", "ok"),
                ("A", "/compact"),
                ("A", "No, use pnpm here"),
                ("b", "go on"),
                ("b", "修复登录"),
            ]),
            None,
            BUDGET,
        );
        assert_eq!(ids(&picked), ["m0", "m3", "m5"]);
        assert_eq!((picked.new, picked.chats()), (3, 2));
        assert_eq!(pick(Vec::new(), None, BUDGET), Picked::default());
    }

    #[test]
    fn what_repeats_gets_in_first_when_room_is_short() {
        let messages = [
            (
                "a",
                "Build the new dashboard with a chart of the weekly numbers",
            ),
            (
                "b",
                "Look at the error in the console of the staging server",
            ),
            ("C", "No, do not write comments into the code"),
            ("d", "Write the release notes for the coming version now"),
            ("E", "Stop, never write comments in the code please"),
            ("F", "Not blue, the button should be ink like the others"),
            (
                "g",
                "Check the page at 960 by 640 before you say it is done",
            ),
            ("h", "Please check the page at 960 by 640 before it is done"),
        ];
        let cost = |at: usize| messages[at].1.len() + AROUND;
        let take = |room: usize| {
            let picked = pick(all(&messages), None, room);
            ids(&picked)
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        // Room for two: the correction said in two chats.
        assert_eq!(take(cost(2) + cost(4)), ["m2", "m4"]);
        // Then the other correction, then what two chats say alike, then the newest.
        assert_eq!(take(cost(2) + cost(4) + cost(5)), ["m2", "m4", "m5"]);
        let five = cost(2) + cost(4) + cost(5) + cost(6) + cost(7);
        assert_eq!(take(five), ["m2", "m4", "m5", "m6", "m7"]);
        assert_eq!(take(five + cost(0)), ["m0", "m2", "m4", "m5", "m6", "m7"]);
    }

    #[test]
    fn never_more_than_the_budget_and_a_long_message_only_in_part() {
        let long = format!(
            "Here is the plan for the page. {} Always run the tests first. {} Never use a serif.",
            "It has a list and a button. ".repeat(60),
            "The rest is as before. ".repeat(60),
        );
        let messages: Vec<(String, String)> = (0..400)
            .map(|at| (format!("chat{at}"), format!("{at} {long}")))
            .collect();
        let messages: Vec<(&str, &str)> = messages
            .iter()
            .map(|(chat, text)| (chat.as_str(), text.as_str()))
            .collect();
        let picked = pick(all(&messages), None, BUDGET);
        let size: usize = picked
            .lines
            .iter()
            .map(|line| line.text.len() + AROUND)
            .sum();
        assert!(size <= BUDGET, "{size}");
        assert!(size > BUDGET - 2 * MOST_OF_ONE, "{size}");
        let shown = &picked.lines[0].text;
        assert_eq!(
            shown,
            "0 Here is the plan for the page. Always run the tests first. Never use a serif."
        );
        assert_eq!(picked.lines[0].said.text, messages[0].1, "the whole stays");
    }

    #[test]
    fn code_and_quotes_are_not_the_person_s_words() {
        assert_eq!(
            excerpt(
                "Fix this:\n```rust\nalways();\n```\n> never do that\nand keep it short\n\n~~~\nx"
            ),
            "Fix this:\n[code]\nand keep it short\n[code]"
        );
        let words = "word ".repeat(400);
        let cut = excerpt(&words);
        assert!(cut.len() <= 243 && cut.ends_with("word..."), "{cut}");
        assert_eq!(excerpt(&"漢".repeat(900)).chars().last(), Some('.'));
    }

    #[test]
    fn a_look_again_reads_what_is_new_and_what_says_the_same_as_it() {
        let messages = [
            ("A", "No, no comments in the code"),
            ("b", "Add a button to the page of themes"),
            ("C", "Stop writing comments in the code"),
            ("D", "Not blue, the button should be ink"),
            ("e", "Write the release notes for the coming version"),
        ];
        let messages = all(&messages);
        let read_to = messages[2].at;
        let picked = pick(messages.clone(), Some(read_to), BUDGET);
        assert_eq!(ids(&picked), ["m0", "m1", "m2"]);
        assert_eq!(picked.new, 2);
        // Nothing new: nothing at all, however much was said before.
        let picked = pick(messages.clone(), Some(messages[0].at), BUDGET);
        assert_eq!(picked, Picked::default());
    }

    #[test]
    fn a_month_of_a_busy_person_is_picked_in_a_moment() {
        let words = [
            "page", "button", "list", "menu", "error", "test", "build", "chart", "panel", "color",
            "window", "folder", "branch", "commit", "review", "agent", "phone", "screen", "table",
        ];
        let messages: Vec<Said> = (0..4000i64)
            .map(|at| {
                let word = |step: i64| words[((at * step) % words.len() as i64) as usize];
                Said {
                    id: format!("m{at}"),
                    chat_id: format!("c{}", at / 9),
                    project_id: "p".into(),
                    folder_id: None,
                    at: (5000 - at) * DAY,
                    text: format!(
                        "Fix the {} of the {} {at}. No {} in the {}, please. Then look at {}.",
                        word(3),
                        word(5),
                        word(7),
                        word(11),
                        word(13)
                    ),
                    answers: at % 9 != 0,
                }
            })
            .collect();
        let started = std::time::Instant::now();
        let picked = pick(messages, None, BUDGET);
        assert!(!picked.lines.is_empty());
        // Generous: this runs unoptimized beside the rest of the tests.
        assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
    }
}
