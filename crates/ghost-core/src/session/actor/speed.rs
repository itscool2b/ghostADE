//! How fast a chat's agent answers, and who may make it faster.
//!
//! A faster speed costs more, so it is only ever on because the person pressed it for this chat or
//! saved it as their default for new ones. What Ghost sends by itself (the project's own work, a
//! schedule, a check's output, a pull request that needs something, a chat carried on after a usage
//! limit) goes at the agent's ordinary speed, and so does what nobody is watching: a bot's message,
//! a task, a review. Only a sender who may choose a speed, and did, has another for that prompt.
//!
//! Every prompt leaves by one door (`dispatch_memory_ready`) and takes its rule along there. The
//! driver keeps it (rule 11 of its contract): it brings the agent to that speed and has its answer
//! before the prompt goes, and with an agent that does not come down the prompt is not sent: it ends
//! with [`ErrorKind::NotSent`] and goes back into the queue. The chat's own choice is never touched
//! by any of this: it is what the options show, and the person's next prompt runs at it again.
use super::*;

/// How fast a prompt may run when its sender said nothing of it: only what the person sends
/// themselves runs at the speed they chose. Every origin is named, so a new one does not compile
/// until somebody decides for it.
pub(super) fn speed_by_origin(origin: PromptOrigin) -> PromptSpeed {
    match origin {
        PromptOrigin::Person => PromptSpeed::Chosen,
        PromptOrigin::Project
        | PromptOrigin::Continuation
        | PromptOrigin::Check
        | PromptOrigin::PullRequest
        | PromptOrigin::Schedule => PromptSpeed::Ordinary,
    }
}

/// Whether a prompt at `rule` goes faster than the ordinary speed in a chat with these options.
fn goes_fast(options: &[ConfigOption], rule: &PromptSpeed) -> bool {
    options
        .iter()
        .filter(|option| option.category == ConfigCategory::Speed)
        .any(|option| {
            option
                .faster_speed(&rule.value(option, &option.current()))
                .is_some()
        })
}

/// How fast the open turn may run, and runs.
pub(super) struct Pace {
    /// What the prompt's sender said of its speed, kept for when it goes back in the queue.
    said: Option<PromptSpeed>,
    rule: PromptSpeed,
    /// It left faster than the ordinary speed, as far as the agent's options say.
    left_fast: bool,
    /// The speed the agent says it runs at now, when that is faster than the ordinary one.
    now: Option<String>,
    /// The faster speed it ran at, for all of it or for a part.
    ran: Option<String>,
}

impl Pace {
    pub(super) fn said(&self) -> Option<PromptSpeed> {
        self.said.clone()
    }

    pub(super) fn rule(&self) -> &PromptSpeed {
        &self.rule
    }

    pub(super) fn now(&self) -> Option<String> {
        self.now.clone()
    }

    pub(super) fn ran(&self) -> Option<String> {
        self.ran.clone()
    }
}

impl ChatActor {
    /// The rule a prompt from `origin` leaves with, where its sender said `said` of its speed.
    pub(super) fn pace_of(&self, origin: PromptOrigin, said: Option<PromptSpeed>) -> Pace {
        let rule = said.clone().unwrap_or_else(|| speed_by_origin(origin));
        Pace {
            left_fast: goes_fast(&self.options, &rule),
            said,
            rule,
            now: None,
            ran: None,
        }
    }

    /// Whether the running turn may answer faster than the ordinary speed: it left so, the agent
    /// said so, or the person has turned it up since.
    fn turn_may_be_fast(&self) -> bool {
        self.turn.as_ref().is_some_and(|turn| {
            turn.pace.left_fast
                || turn.pace.ran.is_some()
                || goes_fast(&self.options, &turn.pace.rule)
        })
    }

    /// Whether a message at `rule` may join the running turn. A turn that runs fast does so for
    /// what the person sent; anything else would run fast with it, so it waits for a turn of its
    /// own.
    pub(super) fn may_join_turn(&self, rule: &PromptSpeed) -> bool {
        *rule == PromptSpeed::Chosen || goes_fast(&self.options, rule) || !self.turn_may_be_fast()
    }

    /// The running agent took the chat's faster speed back for good: nobody pays for it, or its own
    /// command turned it off. The next start does not ask for it again. Only ever this way round:
    /// what a start asks for is what the person chose here, never what an agent turned to. A list
    /// from before the choice says nothing, so the speed has to have been shown first.
    pub(super) fn follow_speed(&mut self, first: bool) {
        if first {
            self.speed_shown = None;
        }
        let Some((id, wanted)) = self
            .desired
            .iter()
            .find(|(id, value)| {
                self.speed_option(id)
                    .is_some_and(|option| option.faster_speed(value).is_some())
            })
            .map(|(id, value)| (id.clone(), value.clone()))
        else {
            return;
        };
        let Some(current) = self.speed_option(&id).map(ConfigOption::current) else {
            return;
        };
        if current == wanted {
            self.speed_shown = Some((id, wanted));
        } else if self.speed_shown.as_ref() == Some(&(id.clone(), wanted))
            && self
                .speed_option(&id)
                .is_some_and(|option| option.faster_speed(&current).is_none())
        {
            self.speed_shown = None;
            self.desired.insert(id, current);
            self.persist_desired();
        }
    }

    fn speed_option(&self, id: &str) -> Option<&ConfigOption> {
        self.options.iter().find(|option| {
            option.id == id && option.category == ConfigCategory::Speed && option.pending.is_none()
        })
    }

    /// What the agent said of the open turn's speed.
    pub(super) fn note_turn_speed(&mut self, turn_id: &str, speed: Option<String>) {
        let speed = speed
            .map(|speed| cap_chars(speed, 64))
            .filter(|speed| !speed.trim().is_empty());
        let agent = self.agent_label();
        let Some(turn) = self.turn.as_mut().filter(|turn| turn.id == turn_id) else {
            return;
        };
        if turn.pace.now == speed {
            return;
        }
        turn.pace.now.clone_from(&speed);
        let mut unasked = None;
        if let Some(speed) = speed {
            let first = turn.pace.ran.replace(speed.clone()).is_none();
            if first
                && turn.pace.rule != PromptSpeed::Chosen
                && !goes_fast(&self.options, &turn.pace.rule)
            {
                unasked = Some((Arc::clone(&turn.tag), speed));
            }
        }
        if let Some((tag, speed)) = unasked {
            self.push(
                GhostEvent::Notice {
                    level: NoticeLevel::Warning,
                    message: format!(
                        "{agent} says it ran this at {speed}, though Ghost asked for its ordinary speed."
                    ),
                },
                Some(&tag),
            );
        }
        self.info_dirty = true;
        self.schedule_flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn speeds(kind: ConfigKind) -> Vec<ConfigOption> {
        vec![ConfigOption {
            id: "speed".into(),
            name: "Speed".into(),
            description: None,
            category: ConfigCategory::Speed,
            kind,
            pending: None,
            note: None,
            unavailable: None,
        }]
    }

    /// Chats set to a faster speed, in each shape an agent can offer it.
    fn fast_chats() -> [Vec<ConfigOption>; 2] {
        let choices = ["Standard", "Fast", "Ultrafast"];
        [
            speeds(ConfigKind::Toggle { current: true }),
            speeds(ConfigKind::Select {
                current: "ultrafast".into(),
                choices: choices
                    .iter()
                    .map(|name| ghost_protocol::session::ConfigChoice {
                        value: name.to_lowercase(),
                        name: (*name).into(),
                        description: None,
                        group: None,
                    })
                    .collect(),
            }),
        ]
    }

    /// The origins whose prompts run fast in such a chat when `rule` decides.
    fn run_fast(
        options: &[ConfigOption],
        rule: fn(PromptOrigin) -> PromptSpeed,
    ) -> Vec<PromptOrigin> {
        PromptOrigin::ALL
            .iter()
            .copied()
            .filter(|origin| goes_fast(options, &rule(*origin)))
            .collect()
    }

    /// Every origin there is, and whether what it sends may run at the speed the person chose. A
    /// new one fails here until somebody decides for it, as it does not compile in the rule.
    const DECIDED: [(PromptOrigin, bool); 6] = [
        (PromptOrigin::Person, true),
        (PromptOrigin::Project, false),
        (PromptOrigin::Continuation, false),
        (PromptOrigin::Check, false),
        (PromptOrigin::PullRequest, false),
        (PromptOrigin::Schedule, false),
    ];

    #[test]
    fn only_the_persons_own_prompts_run_at_the_speed_they_chose() {
        assert_eq!(
            DECIDED.map(|(origin, _)| origin).as_slice(),
            PromptOrigin::ALL,
            "an origin nobody decided for"
        );
        let allowed: Vec<_> = DECIDED
            .iter()
            .filter_map(|(origin, fast)| fast.then_some(*origin))
            .collect();
        for options in fast_chats() {
            assert_eq!(run_fast(&options, speed_by_origin), allowed);
            // The same look at a rule that leaves every prompt to the chat finds them all fast, so
            // this test does see it when the rule is gone.
            assert_eq!(
                run_fast(&options, |_| PromptSpeed::Chosen),
                PromptOrigin::ALL
            );
        }
    }

    #[test]
    fn a_chat_at_the_ordinary_speed_runs_nothing_fast() {
        for options in [
            speeds(ConfigKind::Toggle { current: false }),
            Vec::new(),
            // Another option that happens to be on is no speed.
            vec![ConfigOption {
                category: ConfigCategory::Other,
                ..speeds(ConfigKind::Toggle { current: true }).remove(0)
            }],
        ] {
            assert_eq!(run_fast(&options, |_| PromptSpeed::Chosen), []);
        }
    }
}
