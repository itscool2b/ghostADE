//! Asked twice is done once. An assistant that gives up on a call sends it again, under a new id,
//! while the first may still be running or is done long since; a task started twice costs its
//! person twice. So a call that starts or sends something may carry a number of the bot's own
//! (`once`): the same number from the same link within a day gets the first answer again, and
//! waits for it while the first call is still running. A `task` that carries none is asked about
//! instead, when the same one was handed over a moment before.
//!
//! What is running is known here; what was answered is kept in the workspace's books, so a repeat
//! after Ghost restarted is still one.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
};

use serde_json::Value;
use tokio::sync::watch;

use super::{Answer, rules};
use crate::{
    books::{Books, FirstAnswer, Known, Numbered, ONCE_KEPT_MS},
    crypto,
};

/// The authority for a call. A number stays reserved to its bot even if the caller, rights
/// or project changes. Only the original caller with that same scope gets the answer.
pub(crate) struct Access<'a> {
    pub profile: &'a str,
    pub token_hash: String,
    pub caller: &'a super::Caller,
    pub link: &'a super::fence::Fence,
    pub chat: Option<String>,
}

impl Access<'_> {
    async fn stamp(&self, result: Option<&str>) -> Result<String, Answer> {
        use crate::backend::Backend;
        let mut homes = Vec::new();
        let caller_chat = match self.caller {
            super::Caller::Chat(id) => Some(id.as_str()),
            _ => None,
        };
        let ids = [caller_chat, self.chat.as_deref(), result];
        if ids.iter().any(Option::is_some) {
            // A fresh overview, not a home cached before a move or a long-running call.
            let mut entries = self.link.overview().await?.chats;
            if ids
                .iter()
                .flatten()
                .any(|id| !entries.iter().any(|c| c.chat.id == *id))
            {
                entries.extend(self.link.archived().await?);
            }
            for id in ids.into_iter().flatten() {
                let Some(home) = entries.iter().find(|c| c.chat.id == id) else {
                    return Err(unavailable());
                };
                homes.push((
                    id.to_owned(),
                    home.project_id.clone(),
                    home.folder_id.clone(),
                    home.marks.loose,
                ));
            }
        }
        let mut stands = self.link.stands()?;
        if let Some(projects) = &mut stands.projects {
            projects.sort_unstable();
        }
        // Store only a digest with the answer. The workspace journal otherwise needs no
        // caller identity, project list or bot settings.
        Ok(crypto::hash(
            &serde_json::json!([
                self.profile,
                self.token_hash,
                format!("{:?}", self.caller),
                stands.rights,
                stands.projects,
                stands.within.map(|within| (within.chat, within.held)),
                homes
            ])
            .to_string(),
        ))
    }
}

fn unavailable() -> Answer {
    Answer::failed_for(
        "refused",
        "This call's answer is unavailable in the current scope. Nothing was repeated.",
    )
}

async fn replay(access: Option<&Access<'_>>, mut first: FirstAnswer, numbered: bool) -> Answer {
    if let Some(access) = access {
        // Recheck after waiting for a running call or the journal. Entries without a scope
        // from previous versions cannot safely be read and still must not run twice.
        let Some((stamp, text)) = first.text.split_once('\n') else {
            return unavailable();
        };
        let Ok(current) = access.stamp(first.chat.as_deref()).await else {
            return unavailable();
        };
        if stamp != current {
            return unavailable();
        }
        first.text = text.to_owned();
    }
    if numbered {
        repeat(first)
    } else {
        again(&first)
    }
}

/// The argument that carries the number.
pub(crate) const ONCE: &str = "once";
/// How long the same task without a number is taken for the same one.
const AGAIN_MS: i64 = 2 * 60 * 1000;
/// The longest number, in characters.
const LONGEST: usize = 64;
/// How many answers are held here where the workspace keeps no books.
const HELD: usize = 400;

/// What came of a call, once it is over.
#[derive(Debug, Clone)]
struct Over {
    at: i64,
    /// None: nothing came of it, and the number is free again.
    first: Option<FirstAnswer>,
}

struct Turn {
    asks: String,
    over: watch::Receiver<Option<Over>>,
}

impl Turn {
    /// Its call is over, or went away without a word.
    fn ended(&self) -> bool {
        self.over.borrow().is_some() || self.over.has_changed().is_err()
    }
}

/// The calls of every link that carry a number, or start a task without one: those running, and
/// those that ended a moment ago.
#[derive(Default)]
pub(crate) struct Numbers {
    turns: Mutex<HashMap<(String, String), Turn>>,
}

/// A call that goes ahead. Whoever asks the same meanwhile waits for it.
pub(crate) struct Ticket {
    initial: Option<String>,
    over: watch::Sender<Option<Over>>,
    /// The number it carries; none for a task without one.
    number: Option<Carried>,
}

struct Carried {
    /// Where its answer is kept, where the workspace keeps books.
    books: Option<Arc<dyn Books>>,
    bot: String,
    number: String,
}

impl Ticket {
    /// Bind a newly created chat as well as any chat the caller named. A grant lost while
    /// the first call ran leaves a receipt for any action, without a readable answer.
    pub(crate) async fn complete(
        self,
        access: &Access<'_>,
        answer: &mut Answer,
        did: bool,
        at: i64,
    ) {
        let keep = did || !answer.error;
        let stamp = access.stamp(answer.chat.as_deref()).await;
        let unchanged = access
            .stamp(None)
            .await
            .is_ok_and(|current| self.initial.as_ref() == Some(&current));
        let stored = if let Ok(stamp) = stamp
            && unchanged
        {
            Answer {
                error: answer.error,
                chat: answer.chat.clone(),
                ..Answer::ok(format!("{stamp}\n{}", answer.text))
            }
        } else {
            // The original call can also finish after its grant changed. Preserve internal
            // task tracking, but neither its chat nor its reply goes to this caller.
            let task = answer.task.take();
            *answer = unavailable();
            answer.task = task;
            unavailable()
        };
        self.over(&stored, keep, at);
    }

    /// The call is over. `did`: it sent or started something, whatever its answer says. A call
    /// that failed before it did anything may be tried again with the same number.
    pub(crate) fn over(self, answer: &Answer, did: bool, at: i64) {
        let first = (!answer.error || did).then(|| FirstAnswer {
            text: answer.text.clone(),
            error: answer.error,
            chat: answer.chat.clone(),
        });
        if let Some(Carried {
            books: Some(books),
            bot,
            number,
        }) = &self.number
        {
            books.answered(bot, number, first.clone());
        }
        let _ = self.over.send(Some(Over { at, first }));
    }
}

/// What to do with a call.
pub(crate) enum Entry {
    /// It carries nothing to tell it from another: it runs as it is.
    Free,
    /// It is the first: it runs, and its answer is given to whoever asks the same.
    First(Ticket),
    /// It was asked before: this is its answer, and nothing runs.
    Before(Answer),
}

fn again(first: &FirstAnswer) -> Answer {
    let which = match &first.chat {
        Some(chat) => format!("it is chat {chat}"),
        None => "it is in hand".to_owned(),
    };
    let mut answer = Answer::ok(format!(
        "You handed this same task over a moment ago, and {which}. Nothing new was started. Again? If you do want it a second time, call task with once set to a number of your own, or call it again in two minutes."
    ));
    answer.why = Some("again");
    answer.chat.clone_from(&first.chat);
    answer
}

fn taken() -> Answer {
    Answer::failed_for(
        "taken",
        "You used this once number for another call today. Give each new call a number of its own; the same number only repeats the same call.",
    )
}

/// The number a call carries, taken out of its arguments: the tool itself never sees it.
fn number(args: &mut Value) -> Result<Option<String>, Answer> {
    let Some(given) = args.as_object_mut().and_then(|args| args.remove(ONCE)) else {
        return Ok(None);
    };
    let text = match given {
        Value::Null => return Ok(None),
        Value::String(text) => text.trim().to_owned(),
        Value::Number(number) => number.to_string(),
        _ => String::new(),
    };
    if text.is_empty() || text.chars().count() > LONGEST || text.chars().any(char::is_control) {
        return Err(Answer::failed_for(
            "invalid",
            "once is a number or a short word of your own, at most 64 characters.",
        ));
    }
    Ok(Some(text))
}

/// `value` written so that two that say the same read the same, whatever order they came in.
fn plain(value: &Value) -> String {
    match value {
        Value::Object(fields) => {
            let mut fields: Vec<_> = fields
                .iter()
                .filter(|(_, value)| !value.is_null())
                .collect();
            fields.sort_by(|a, b| a.0.cmp(b.0));
            let fields: Vec<String> = fields
                .into_iter()
                .map(|(name, value)| format!("{}:{}", Value::String(name.clone()), plain(value)))
                .collect();
            format!("{{{}}}", fields.join(","))
        }
        Value::Array(items) => {
            format!(
                "[{}]",
                items.iter().map(plain).collect::<Vec<_>>().join(",")
            )
        }
        other => other.to_string(),
    }
}

/// The same task in the same words: its goal without how it is spaced, and where it goes.
fn same_task(args: &Value) -> Option<String> {
    if args.get("cancel").is_some_and(|v| !v.is_null()) {
        return None;
    }
    let goal = args.get("goal").and_then(Value::as_str);
    let prompt = args.get("prompt").and_then(Value::as_str);
    if goal.is_none() && prompt.is_none() {
        return None;
    }
    let part = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_lowercase()
    };
    // A wait changes only how long the caller listens. Destinations, blank values and
    // execution choices change the work itself.
    Some(crypto::hash(&plain(&serde_json::json!({
        "goal":goal.map(|g|g.split_whitespace().collect::<Vec<_>>().join(" ")),
        "prompt":part("prompt"),
        "values":args.get("values"),
        "no_folder":args.get("no_folder").and_then(Value::as_bool).unwrap_or(false),
        "project":part("project"),
        "folder":args.get("folder"),
        "agent":part("agent"),
        "when":part("when"),
        "model":args.get("model"),
        "access":args.get("access"),
        "review":args.get("review"),
    }))))
}

/// Finds out whether `bot` asked for this before, and takes the number out of `args`.
pub(crate) async fn enter(
    numbers: &Arc<Numbers>,
    books: Option<Arc<dyn Books>>,
    bot: &str,
    tool: &str,
    args: &mut Value,
    now: impl Fn() -> i64,
    access: Option<&Access<'_>>,
) -> Entry {
    if !rules::of(tool).is_some_and(|rule| rule.once) {
        return Entry::Free;
    }
    // Checks have distinct read and control schemas. Never let a retry skip the
    // stronger grant and never create a journal entry for an ordinary read.
    if tool == "checks" {
        if !matches!(args["action"].as_str(), Some("run" | "fix")) {
            return if args.get(ONCE).is_some() {
                Entry::Before(Answer::failed(
                    "Only running or fixing checks accepts once.",
                ))
            } else {
                Entry::Free
            };
        }
        if let Some(access) = access {
            let rights = match access.link.stands() {
                Ok(s) => s.rights,
                Err(error) => return Entry::Before(error.into()),
            };
            if !rules::Needs::Full.met_by(rights) {
                return Entry::Before(Answer::refused(rules::Needs::Full.refusal(rights)));
            }
        }
    }
    let number = match number(args) {
        Ok(number) => number,
        Err(answer) => return Entry::Before(answer),
    };
    let (key, asks) = match &number {
        Some(number) => (
            format!("n:{number}"),
            crypto::hash(&format!("{tool}\n{}", plain(args))),
        ),
        None => match (tool == "task").then(|| same_task(args)).flatten() {
            Some(same) => (format!("w:{same}"), same),
            None => return Entry::Free,
        },
    };
    // Keep the lookup key unchanged: changing scope must never cause a second start.
    // A different caller cannot even wait on the original caller's answer.
    let initial = if let Some(access) = access {
        match access.stamp(None).await {
            Ok(hash) => Some(hash),
            Err(error) => return Entry::Before(error),
        }
    } else {
        None
    };
    let asks = if let Some(hash) = &initial {
        crypto::hash(&format!("v2:{hash}:{asks}"))
    } else {
        asks
    };
    let key = (bot.to_owned(), key);
    let ticket = loop {
        let mut running = {
            let mut turns = numbers.turns.lock().unwrap_or_else(PoisonError::into_inner);
            forget(&mut turns, books.is_some(), now());
            match turns.get(&key) {
                Some(turn) if turn.asks != asks => return Entry::Before(taken()),
                Some(turn) => turn.over.clone(),
                None => {
                    let (over, receiver) = watch::channel(None);
                    turns.insert(
                        key.clone(),
                        Turn {
                            asks: asks.clone(),
                            over: receiver,
                        },
                    );
                    break Ticket {
                        initial,
                        over,
                        number: number.as_ref().map(|number| Carried {
                            books: books.clone(),
                            bot: bot.to_owned(),
                            number: number.clone(),
                        }),
                    };
                }
            }
        };
        // Asked before, a moment ago or while the first is still running: its answer is waited for.
        let over = match running.wait_for(Option::is_some).await {
            Ok(over) => over.clone(),
            // The first call ended without a word (its task was dropped): it is as if it never was.
            Err(_) => None,
        };
        match over.and_then(|over| over.first) {
            Some(first) => return Entry::Before(replay(access, first, number.is_some()).await),
            // Nothing came of it: whoever is quickest of those that waited goes ahead.
            None => {
                let mut turns = numbers.turns.lock().unwrap_or_else(PoisonError::into_inner);
                if turns
                    .get(&key)
                    .is_some_and(|turn| turn.ended() && turn.over.same_channel(&running))
                {
                    turns.remove(&key);
                }
            }
        }
    };
    let (Some(books), Some(number)) = (books, number) else {
        return Entry::First(ticket);
    };
    let known = books
        .number(Numbered {
            bot: bot.to_owned(),
            number,
            asks,
            at: now(),
        })
        .await;
    let before = match known {
        Ok(Known::New) => return Entry::First(ticket),
        // With a journal but no answer from it, the operation may already have run.
        Err(_) => unavailable(),
        Ok(Known::Answered(first)) => replay(access, first, true).await,
        Ok(Known::Taken) => taken(),
        Ok(Known::Begun) => Answer::failed_for(
            "again",
            "This call was begun before Ghost closed, and what came of it is not known. Look at inbox: if it is not there, send it again with a new once number.",
        ),
    };
    // Nobody else needs to wait for this one: the books answer the next one too.
    drop(ticket);
    Entry::Before(before)
}

fn repeat(first: FirstAnswer) -> Answer {
    Answer {
        error: first.error,
        chat: first.chat,
        ..Answer::ok(first.text)
    }
}

/// Lets go of what nobody will ask for again. Where the workspace keeps books, an answer is held
/// here only until the books surely have it.
fn forget(turns: &mut HashMap<(String, String), Turn>, books: bool, now: i64) {
    turns.retain(|(_, key), turn| {
        let kept = if key.starts_with("w:") || books {
            AGAIN_MS
        } else {
            ONCE_KEPT_MS
        };
        match &*turn.over.borrow() {
            Some(over) => over.first.is_some() && now.saturating_sub(over.at) <= kept,
            // Still running, unless whoever ran it went away without a word.
            None => turn.over.has_changed().is_ok(),
        }
    });
    while turns.len() > HELD {
        let oldest = turns
            .iter()
            .filter_map(|(key, turn)| {
                let at = turn.over.borrow().as_ref()?.at;
                Some((at, key.clone()))
            })
            .min();
        let Some((_, key)) = oldest else { break };
        turns.remove(&key);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn done(text: &str, chat: Option<&str>) -> Answer {
        let mut answer = Answer::ok(text);
        answer.chat = chat.map(str::to_owned);
        answer
    }

    async fn first(numbers: &Arc<Numbers>, tool: &str, mut args: Value, at: i64) -> Entry {
        enter(numbers, None, "b1", tool, &mut args, move || at, None).await
    }

    fn text(entry: Entry) -> String {
        match entry {
            Entry::Before(answer) => answer.text,
            Entry::First(_) => panic!("it ran again"),
            Entry::Free => panic!("it was not looked at"),
        }
    }

    #[tokio::test]
    async fn the_same_number_gets_the_first_answer_for_a_day() {
        let numbers = Arc::new(Numbers::default());
        let send = json!({"chat": "c1", "text": "go", "once": 7});
        let Entry::First(ticket) = first(&numbers, "send", send.clone(), 0).await else {
            panic!("the first runs");
        };
        ticket.over(&done("Sent.", Some("c1")), true, 10);
        // The arguments in another order, and the number as a word, are the same call.
        let same = json!({"once": "7", "text": "go", "chat": "c1"});
        assert_eq!(
            text(first(&numbers, "send", same.clone(), 20).await),
            "Sent."
        );
        // Another call under the same number is a mistake and is not run.
        let other = json!({"chat": "c1", "text": "stop", "once": 7});
        assert!(text(first(&numbers, "send", other, 20).await).contains("another call"));
        // Another link's number is its own.
        let mut theirs = send.clone();
        assert!(matches!(
            enter(&numbers, None, "b2", "send", &mut theirs, || 20, None).await,
            Entry::First(_)
        ));
        assert_eq!(theirs, json!({"chat": "c1", "text": "go"}));
        // A day later the number is free again.
        assert!(matches!(
            first(&numbers, "send", same, 20 + ONCE_KEPT_MS).await,
            Entry::First(_)
        ));
    }

    #[tokio::test]
    async fn a_repeat_waits_for_the_first_and_one_that_came_to_nothing_can_be_tried_again() {
        let numbers = Arc::new(Numbers::default());
        let send = json!({"chat": "c1", "text": "go", "once": "a"});
        let Entry::First(ticket) = first(&numbers, "send", send.clone(), 0).await else {
            panic!("the first runs");
        };
        let repeat = tokio::spawn({
            let (numbers, send) = (numbers.clone(), send.clone());
            async move { text(first(&numbers, "send", send, 1).await) }
        });
        tokio::task::yield_now().await;
        assert!(!repeat.is_finished());
        ticket.over(&done("Sent once.", None), true, 2);
        assert_eq!(repeat.await.unwrap(), "Sent once.");

        // Failed before anything was done: the number is free, for a repeat that waits too.
        let send = json!({"chat": "c1", "text": "go", "once": "b"});
        let Entry::First(ticket) = first(&numbers, "send", send.clone(), 3).await else {
            panic!("the first runs");
        };
        let repeat = tokio::spawn({
            let (numbers, send) = (numbers.clone(), send.clone());
            async move { matches!(first(&numbers, "send", send, 4).await, Entry::First(_)) }
        });
        tokio::task::yield_now().await;
        ticket.over(&Answer::failed("The agent is not ready."), false, 5);
        assert!(repeat.await.unwrap());
        // A call whose task was dropped says nothing, and nobody waits for it for ever.
        let send = json!({"chat": "c1", "text": "go", "once": "c"});
        drop(first(&numbers, "send", send.clone(), 6).await);
        assert!(matches!(
            first(&numbers, "send", send, 7).await,
            Entry::First(_)
        ));
    }

    #[tokio::test]
    async fn a_failure_that_left_something_behind_is_not_tried_twice() {
        let numbers = Arc::new(Numbers::default());
        let start = json!({"folder": "f1", "text": "go", "once": 1});
        let Entry::First(ticket) = first(&numbers, "send", start.clone(), 0).await else {
            panic!("the first runs");
        };
        ticket.over(
            &Answer::failed("Started chat c2. The message was not sent."),
            true,
            1,
        );
        let Entry::Before(answer) = first(&numbers, "send", start, 2).await else {
            panic!("it is not run again");
        };
        assert!(answer.error && answer.text.contains("c2"));
    }

    #[tokio::test]
    async fn the_same_task_without_a_number_is_asked_about() {
        let numbers = Arc::new(Numbers::default());
        let task = json!({"goal": "Fix the login", "project": "app"});
        let Entry::First(ticket) = first(&numbers, "task", task.clone(), 0).await else {
            panic!("the first runs");
        };
        ticket.over(&done("Started task c2.", Some("c2")), true, 1_000);
        // The same words, spaced otherwise.
        let same = json!({"goal": "  Fix the\nlogin ", "project": "App", "wait": 5});
        let Entry::Before(answer) = first(&numbers, "task", same, 60_000).await else {
            panic!("it is asked about");
        };
        assert!(!answer.error);
        assert_eq!(answer.chat.as_deref(), Some("c2"));
        assert!(answer.text.contains("Again?") && answer.text.contains("c2"));
        // Other words, another project, a number of its own, and two minutes later: another task.
        for (task, at) in [
            (json!({"goal": "Fix the logout", "project": "app"}), 60_000),
            (json!({"goal": "Fix the login", "project": "site"}), 60_000),
            (
                json!({"goal": "Fix the login", "project": "app", "once": 2}),
                60_000,
            ),
            (task, 1_001 + AGAIN_MS),
        ] {
            assert!(
                matches!(
                    first(&numbers, "task", task.clone(), at).await,
                    Entry::First(_)
                ),
                "{task}"
            );
        }
        // Taking one off tonight's list is not starting one.
        assert!(matches!(
            first(&numbers, "task", json!({"cancel": "q1"}), 0).await,
            Entry::Free
        ));
        // A reading carries no number, and one it is given stays for its tool to refuse.
        assert!(matches!(
            first(&numbers, "read", json!({"chat": "c1", "once": 1}), 0).await,
            Entry::Free
        ));
    }

    #[test]

    fn saved_words_blanks_and_destination_are_part_of_the_task() {
        let first = same_task(&json!({"prompt":"Review","values":{"part":"login"}}));
        assert!(first.is_some());
        assert_eq!(
            first,
            same_task(&json!({"prompt":"Review","values":{"part":"login"},"wait":5}))
        );
        for other in [
            json!({"prompt":"Review","values":{"part":"signup"}}),
            json!({"prompt":"Test","values":{"part":"login"}}),
            json!({"prompt":"Review","values":{"part":"login"},"no_folder":true}),
            json!({"prompt":"Review","values":{"part":"login"},"folder":"other"}),
        ] {
            assert_ne!(first, same_task(&other));
        }
        assert_ne!(
            same_task(&json!({"goal":"test"})),
            same_task(&json!({"goal":"test","no_folder":true}))
        );
    }

    #[test]
    fn a_number_is_short_and_nothing_else() {
        for bad in [
            json!({"once": ""}),
            json!({"once": "  "}),
            json!({"once": [1]}),
            json!({"once": {"a": 1}}),
            json!({"once": true}),
            json!({"once": "a\nb"}),
            json!({"once": "x".repeat(LONGEST + 1)}),
        ] {
            assert!(number(&mut bad.clone()).is_err(), "{bad}");
        }
        for (good, read) in [
            (json!({"once": 12}), Some("12")),
            (json!({"once": " a1 "}), Some("a1")),
            (json!({"once": null}), None),
            (json!({}), None),
            (Value::Null, None),
        ] {
            assert_eq!(number(&mut good.clone()).unwrap().as_deref(), read);
        }
    }

    /// Where the workspace keeps no books, the answers held here stay within bounds.
    #[tokio::test]
    async fn answers_held_here_are_bounded() {
        let numbers = Arc::new(Numbers::default());
        for n in 0..(HELD as i64 + 50) {
            let Entry::First(ticket) =
                first(&numbers, "send", json!({"text": "x", "once": n}), n).await
            else {
                panic!("{n} is new");
            };
            ticket.over(&done("Sent.", None), true, n);
        }
        assert!(numbers.turns.lock().unwrap().len() <= HELD + 1);
        // The newest are the ones held.
        let last = json!({"text": "x", "once": HELD as i64 + 49});
        assert_eq!(text(first(&numbers, "send", last, 1_000).await), "Sent.");
    }
}
