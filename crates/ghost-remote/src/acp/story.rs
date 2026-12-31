//! A chat as the program is told it: what happens while it listens, and what was said before it
//! came. What only Ghost's own window shows (the queue, limits, background work) is left out.

use std::collections::HashMap;

use ghost_protocol::{GhostEvent, NoticeLevel, PromptOrigin, PromptSender, session::HistoryItem};
use serde_json::Value;

use super::updates::{Voice, chunk, notice, plan, tool_call, tool_update, usage};
use crate::render;

/// What the program said it can show, beside what every program can.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Shows {
    /// Remarks beside the conversation.
    pub notices: bool,
    /// Forms, for an agent's questions.
    pub forms: bool,
    /// Plans in their newer form.
    pub plans: bool,
}

impl Shows {
    /// Reads `initialize`'s `clientCapabilities`. What a program does not name it cannot do.
    pub(super) fn of(capabilities: &Value) -> Self {
        let has = |value: &Value| !matches!(value, Value::Null | Value::Bool(false));
        Self {
            notices: has(&capabilities["session"]["notices"]),
            forms: has(&capabilities["elicitation"]["form"]),
            plans: has(&capabilities["plan"]),
        }
    }
}

/// Words somebody other than the program is saying, until all of them are here.
struct Saying {
    message: String,
    text: String,
    from: Author,
}

/// Who wrote a message: the person, Ghost itself, or a linked bot in the person's name.
#[derive(Clone, Default)]
struct Author {
    origin: PromptOrigin,
    bot: Option<PromptSender>,
}

pub(super) struct Story {
    shows: Shows,
    /// Where the chat works.
    folder: String,
    /// The turn under way and who began it.
    turn: Option<(String, Author)>,
    /// The bots that wrote into the turn under way, by their message. It is said before its text.
    steered: HashMap<String, PromptSender>,
    /// The message that is the program's own, which it is not told again.
    own: Option<String>,
    saying: Option<Saying>,
    /// The last error, until the agent goes on (then it was a remark) or its turn ends with it
    /// (then it is the answer to the prompt).
    trouble: Option<String>,
    /// How many messages of Ghost's own were said.
    asides: usize,
}

impl Story {
    pub(super) fn new(shows: Shows, folder: String) -> Self {
        Self {
            shows,
            folder,
            turn: None,
            steered: HashMap::new(),
            own: None,
            saying: None,
            trouble: None,
            asides: 0,
        }
    }

    pub(super) fn folder(&self) -> &str {
        &self.folder
    }

    /// The words of `turn` are the program's.
    pub(super) fn own(&mut self, turn: &str) {
        self.own = Some(format!("{turn}.u"));
    }

    /// What the program is told of `event`, in order.
    pub(super) fn tell(&mut self, event: &GhostEvent) -> Vec<Value> {
        let mut told = Vec::new();
        match event {
            GhostEvent::UserMessageDelta { message_id, text } => {
                if self
                    .saying
                    .as_ref()
                    .is_some_and(|said| said.message != *message_id)
                {
                    told.extend(self.said());
                }
                if self.own.as_ref() == Some(message_id) {
                    return told;
                }
                let saying = match &mut self.saying {
                    Some(saying) => saying,
                    none => none.insert(Saying {
                        message: message_id.clone(),
                        text: String::new(),
                        from: match &self.turn {
                            Some((turn, from)) if *message_id == format!("{turn}.u") => {
                                from.clone()
                            }
                            _ => Author {
                                origin: PromptOrigin::of_message(message_id),
                                bot: self.steered.remove(message_id),
                            },
                        },
                    }),
                };
                saying.text.push_str(text);
                return told;
            }
            GhostEvent::SteeringStatus {
                message_id,
                sender: Some(sender),
                ..
            } => {
                self.steered.insert(message_id.clone(), sender.clone());
                return told;
            }
            // The chat's state as the window shows it: it may come in the middle of a message.
            GhostEvent::SessionUpdated(_)
            | GhostEvent::PromptLifecycle { .. }
            | GhostEvent::LimitsUpdated { .. }
            | GhostEvent::SteeringStatus { .. }
            | GhostEvent::TaskUpdated(_)
            | GhostEvent::TaskStep { .. } => return told,
            _ => told.extend(self.said()),
        }
        match event {
            GhostEvent::Error { message, .. } => {
                told.extend(self.shrugged());
                self.trouble = Some(message.clone());
            }
            GhostEvent::TurnEnded { .. } => {
                self.turn = None;
                self.steered.clear();
            }
            GhostEvent::UsageUpdated(info) => told.extend(usage(info)),
            GhostEvent::TurnStarted {
                turn_id,
                origin,
                sender,
                ..
            } => {
                told.extend(self.shrugged());
                let author = Author {
                    origin: origin.unwrap_or_default(),
                    bot: sender.clone(),
                };
                self.turn = Some((turn_id.clone(), author));
            }
            GhostEvent::MessageDelta { message_id, text } => {
                told.extend(self.shrugged());
                told.extend(some(Voice::Agent, message_id, text));
            }
            GhostEvent::ThoughtDelta { thought_id, text } => {
                told.extend(self.shrugged());
                told.extend(some(Voice::Thought, thought_id, text));
            }
            GhostEvent::ToolCall(call) => {
                told.extend(self.shrugged());
                told.push(tool_call(call, &self.folder));
            }
            GhostEvent::ToolUpdate(change) => told.push(tool_update(change, &self.folder)),
            GhostEvent::PlanUpdated { entries } => told.push(plan(entries, self.shows.plans)),
            GhostEvent::Notice { level, message } => told.extend(self.remark(*level, message)),
            _ => {}
        }
        told
    }

    /// What was said before the program came, oldest first. `cut`: there is more than this.
    pub(super) fn replay(&mut self, items: &[HistoryItem], cut: bool) -> Vec<Value> {
        let mut told = Vec::new();
        if cut {
            told.push(self.aside("What was said before this is in Ghost."));
        }
        // A program shows one plan and one reading of the usage: the last there was.
        let (mut last_plan, mut last_usage) = (None, None);
        for item in items {
            // The event itself is told last, after the words it ends.
            let mut updates = self.tell(&item.event);
            match &item.event {
                GhostEvent::PlanUpdated { .. } => last_plan = updates.pop(),
                GhostEvent::UsageUpdated(info) if usage(info).is_some() => {
                    last_usage = updates.pop();
                }
                _ => {}
            }
            told.extend(updates);
        }
        told.extend(self.said());
        told.extend(self.shrugged());
        told.extend(last_plan);
        told.extend(last_usage);
        told
    }

    /// What somebody said, now that all of it is here, without what Ghost put behind it for the
    /// agent. A program shows it as its person's words, so whose they are otherwise is said first.
    fn said(&mut self) -> Option<Value> {
        let said = self.saying.take()?;
        let words = render::person(&said.text).trim_end();
        if words.is_empty() {
            return None;
        }
        let Author { origin, bot } = &said.from;
        let words = if origin.is_ghost() || bot.is_some() {
            format!("{}:\n\n{words}", render::from(*origin, bot.as_ref()))
        } else {
            words.to_owned()
        };
        Some(chunk(Voice::User, &said.message, &words))
    }

    /// The last error, when nobody is told it as an answer.
    pub(super) fn shrugged(&mut self) -> Option<Value> {
        let trouble = self.trouble.take()?;
        self.remark(NoticeLevel::Error, &trouble)
    }

    /// The error a turn ended with.
    pub(super) fn trouble(&mut self) -> Option<String> {
        self.trouble.take()
    }

    fn remark(&mut self, level: NoticeLevel, words: &str) -> Option<Value> {
        if self.shows.notices {
            return Some(notice(level, words));
        }
        // Without a place of their own remarks stand among the agent's words, where only what
        // went wrong belongs.
        (level != NoticeLevel::Info).then(|| self.aside(words))
    }

    /// A message of Ghost's own, in a paragraph by itself: a program may run it together with the
    /// agent's words.
    pub(super) fn aside(&mut self, words: &str) -> Value {
        self.asides += 1;
        chunk(
            Voice::Agent,
            &format!("ghost-{}", self.asides),
            &format!("\n\n{words}\n\n"),
        )
    }
}

fn some(voice: Voice, id: &str, text: &str) -> Option<Value> {
    (!text.is_empty()).then(|| chunk(voice, id, text))
}

#[cfg(test)]
mod tests {
    use ghost_protocol::{ErrorKind, PlanEntry, PlanStatus, StopReason, UsageInfo};
    use serde_json::json;

    use super::*;

    fn started(turn: &str, origin: Option<PromptOrigin>) -> GhostEvent {
        GhostEvent::TurnStarted {
            turn_id: turn.into(),
            prompt_id: Some(format!("p-{turn}")),
            origin,
            sender: None,
        }
    }

    fn bot(name: &str) -> Option<PromptSender> {
        Some(PromptSender {
            id: "b1".into(),
            name: name.into(),
            kind: String::new(),
        })
    }

    fn user(message: &str, text: &str) -> GhostEvent {
        GhostEvent::UserMessageDelta {
            message_id: message.into(),
            text: text.into(),
        }
    }

    fn agent(text: &str) -> GhostEvent {
        GhostEvent::MessageDelta {
            message_id: "m".into(),
            text: text.into(),
        }
    }

    fn error(text: &str) -> GhostEvent {
        GhostEvent::Error {
            kind: ErrorKind::Other,
            message: text.into(),
            detail: None,
            recoverable: true,
        }
    }

    fn ended(turn: &str, stop_reason: StopReason) -> GhostEvent {
        GhostEvent::TurnEnded {
            turn_id: turn.into(),
            speed: None,
            stop_reason,
            usage: None,
            duration_ms: None,
            recovered: false,
        }
    }

    /// Kind and words of what is told.
    fn words(told: &[Value]) -> Vec<(String, String)> {
        told.iter()
            .map(|update| {
                let text = update["content"]["text"]
                    .as_str()
                    .or(update["title"].as_str());
                (
                    update["sessionUpdate"].as_str().unwrap_or_default().into(),
                    text.unwrap_or_default().into(),
                )
            })
            .collect()
    }

    fn all(story: &mut Story, events: &[GhostEvent]) -> Vec<(String, String)> {
        let told: Vec<Value> = events.iter().flat_map(|event| story.tell(event)).collect();
        words(&told)
    }

    fn pair(kind: &str, text: &str) -> (String, String) {
        (kind.into(), text.into())
    }

    #[test]
    fn the_programs_own_words_are_not_said_to_it_again() {
        let mut story = Story::new(Shows::default(), "/web".into());
        story.own("t1");
        let told = all(
            &mut story,
            &[
                started("t1", None),
                user("t1.u", "Fix it"),
                agent("Done."),
                ended("t1", StopReason::EndTurn),
                started("t2", None),
                user("t2.u", "And "),
                user("t2.u", "this"),
                agent("Yes."),
            ],
        );
        assert_eq!(
            told,
            [
                pair("agent_message_chunk", "Done."),
                pair("user_message_chunk", "And this"),
                pair("agent_message_chunk", "Yes."),
            ]
        );
    }

    #[test]
    fn what_ghost_says_is_never_read_as_a_persons_words() {
        let mut story = Story::new(Shows::default(), "/web".into());
        let memory = "\n\nProject memory (Aura reference context, revision 3)\nUse this as project background. More.";
        let told = all(
            &mut story,
            &[
                started("t1", Some(PromptOrigin::Check)),
                user("t1.u", "2 tests failed"),
                agent("Looking."),
                // Sent into the running turn by the person, and by the Software Factory.
                user("abc", &format!("Use the other one{memory}")),
                user("project.x1", "A report"),
                agent("Right."),
            ],
        );
        assert_eq!(
            told,
            [
                pair(
                    "user_message_chunk",
                    "Ghost, with the output of the project's own check:\n\n2 tests failed"
                ),
                pair("agent_message_chunk", "Looking."),
                pair("user_message_chunk", "Use the other one"),
                pair(
                    "user_message_chunk",
                    "Ghost, for the Software Factory:\n\nA report"
                ),
                pair("agent_message_chunk", "Right."),
            ]
        );
    }

    /// A linked bot writes in the person's name, so its words come to a program as the person's:
    /// who wrote them is said first, whether they began the turn or came into a running one.
    #[test]
    fn a_bots_words_are_not_passed_off_as_the_persons() {
        let steering = |sender| GhostEvent::SteeringStatus {
            message_id: "s1".into(),
            step: None,
            state: ghost_protocol::composer::SteeringState::Pending,
            detail: None,
            sender,
        };
        let begun = GhostEvent::TurnStarted {
            turn_id: "t1".into(),
            prompt_id: Some("p1".into()),
            origin: None,
            sender: bot("Hermes"),
        };
        let mut story = Story::new(Shows::default(), "/web".into());
        let told = all(
            &mut story,
            &[
                begun,
                user("t1.u", "Test it"),
                agent("Testing."),
                steering(bot("Grok\u{202e}")),
                user("s1", "Only the parser"),
                // What came of it names no one any more.
                steering(None),
                agent("Right."),
                user("s2", "And the rest"),
                agent("Yes."),
            ],
        );
        assert_eq!(
            told,
            [
                pair("user_message_chunk", "From Hermes:\n\nTest it"),
                pair("agent_message_chunk", "Testing."),
                pair(
                    "user_message_chunk",
                    "From Grok<U+202E>:\n\nOnly the parser"
                ),
                pair("agent_message_chunk", "Right."),
                pair("user_message_chunk", "And the rest"),
                pair("agent_message_chunk", "Yes."),
            ]
        );
    }

    #[test]
    fn an_error_the_agent_gets_over_is_a_remark() {
        for notices in [false, true] {
            let shows = Shows {
                notices,
                ..Shows::default()
            };
            let mut story = Story::new(shows, "/web".into());
            let told = all(&mut story, &[error("Slow down"), agent("Going on.")]);
            let remark = if notices {
                pair("notice", "Slow down")
            } else {
                pair("agent_message_chunk", "\n\nSlow down\n\n")
            };
            assert_eq!(told, [remark, pair("agent_message_chunk", "Going on.")]);
            // One a turn ends with is not told here: it is the answer to its prompt.
            let told = all(
                &mut story,
                &[error("Broken"), ended("t1", StopReason::Error)],
            );
            assert_eq!(told, []);
            assert_eq!(story.trouble().as_deref(), Some("Broken"));
            assert_eq!(story.trouble(), None);
        }
    }

    #[test]
    fn what_only_informs_needs_a_place_of_its_own() {
        let remark = |level, message: &str| GhostEvent::Notice {
            level,
            message: message.into(),
        };
        let events = [
            remark(NoticeLevel::Info, "Resumed"),
            remark(NoticeLevel::Warning, "Nearly full"),
        ];
        let mut plain = Story::new(Shows::default(), "/web".into());
        assert_eq!(
            all(&mut plain, &events),
            [pair("agent_message_chunk", "\n\nNearly full\n\n")]
        );
        let shows =
            Shows::of(&json!({ "session": { "notices": {} }, "elicitation": { "form": {} } }));
        assert!(shows.notices && shows.forms && !shows.plans);
        let mut beside = Story::new(shows, "/web".into());
        assert_eq!(
            all(&mut beside, &events),
            [pair("notice", "Resumed"), pair("notice", "Nearly full")]
        );
        assert_eq!(
            Shows::of(&json!({ "elicitation": { "form": null }, "plan": false })),
            Shows::default()
        );
    }

    #[test]
    fn a_past_ends_with_the_last_plan_and_usage() {
        let step = |content: &str| GhostEvent::PlanUpdated {
            entries: vec![PlanEntry {
                content: content.into(),
                status: PlanStatus::Pending,
                priority: None,
            }],
        };
        let used = |used| {
            GhostEvent::UsageUpdated(UsageInfo {
                context_used: Some(used),
                context_size: Some(100),
                ..UsageInfo::default()
            })
        };
        let events = vec![
            started("t1", None),
            user("t1.u", "Go"),
            step("first"),
            used(1),
            agent("Going."),
            step("second"),
            used(2),
            ended("t1", StopReason::EndTurn),
            user("t2.u", "And now?"),
        ];
        let items: Vec<HistoryItem> = events
            .into_iter()
            .zip(0..)
            .map(|(event, seq)| HistoryItem {
                seq,
                turn_id: None,
                at: 0,
                event,
            })
            .collect();
        let mut story = Story::new(Shows::default(), "/web".into());
        let told = story.replay(&items, true);
        let kinds: Vec<&str> = told
            .iter()
            .map(|update| update["sessionUpdate"].as_str().unwrap_or_default())
            .collect();
        assert_eq!(
            kinds,
            [
                "agent_message_chunk",
                "user_message_chunk",
                "agent_message_chunk",
                "user_message_chunk",
                "plan",
                "usage_update",
            ]
        );
        assert_eq!(told[4]["entries"][0]["content"], "second");
        assert_eq!(told[5]["used"], 2);
    }
}
