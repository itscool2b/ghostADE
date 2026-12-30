//! Fast, as Claude Code has it: a switch of the session (`fastMode` in its flag settings) that
//! holds for every request until it is changed. A subscription pays for Fast from usage credits
//! only, so the rule of the contract (rule 11) is kept here to the letter:
//!
//! - On is told only right before a prompt that runs at it, only with a model that has it, and only
//!   once Claude has said which model it runs: told earlier, Claude may move to a model with Fast.
//! - Off is told at once when the person turns it off, before the model changes, and before every
//!   prompt that must not run fast. Such a prompt goes only after Claude confirmed Off.
//! - What is shown and passed on is what Claude reports (`fast_mode_state`, `usage.speed`), never
//!   what it was told. Claude also changes it by itself: its own `/fast` is a message like any
//!   other, and the person's own settings may have it on. The chat follows its person there, and a
//!   prompt of Ghost's does not.
//!
//! Claude names why Fast cannot be had in `fast_mode_disabled_reason`. `sdk_opt_in_required` is the
//! ordinary state of a session nobody turned Fast on for, and `pending` is a check still running:
//! neither is a reason to hide it.

use ghost_protocol::session::{
    ConfigCategory, ConfigChoice, ConfigKind, ConfigOption, ConfigValue,
};
use ghost_protocol::{ErrorKind, PromptPart};
use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio::time::Instant;

use super::{Purpose, Session, TelemetryKind, error, model_metadata};
use crate::driver::{DriverError, DriverEvent, PromptSpeed};

pub(super) const SPEED: &str = "speed";
const STANDARD: &str = "standard";
const FAST: &str = "fast";

/// Still in the model list with Fast, which its maker ended; the API refuses such requests.
const ENDED: &str = "opus-4-8";

/// What Claude was last told in this process and took, or turned to by itself since.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum Told {
    #[default]
    Nothing,
    On,
    Off,
    /// It did not answer: it may stand at either.
    Unsure,
}

/// Claude's last word on it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum State {
    #[default]
    Off,
    On,
    /// Its own limit was reached. Claude turns it on again by itself.
    Cooldown,
}

/// For what Claude was told a speed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Asker {
    /// The prompt that waits for it.
    Turn(String),
    /// The change of the model that waits for it.
    Model,
    /// The running turn, which nothing waits for.
    Running,
}

/// Why Fast cannot be on, in Claude's own word.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Block {
    reason: String,
    /// Claude said so of a turn it was told Fast for. Only another try shows that it is over, and
    /// a try costs nothing: Claude answers at its ordinary speed meanwhile.
    tried: bool,
}

/// The running turn.
#[derive(Debug)]
struct Running {
    rule: PromptSpeed,
    /// It is Claude's own `/fast`, which turns Fast on or off by itself.
    command: bool,
    /// It began with Fast on, so a change back to it holds within the turn.
    began_fast: bool,
    /// The speed last passed on for it.
    shown: Option<String>,
}

#[derive(Debug, Default)]
pub(super) struct Speed {
    /// What was chosen for this chat. `None`: nothing, and it is as the person's own Claude
    /// settings have it.
    chosen: Option<bool>,
    /// Claude had it on when the session opened.
    own: bool,
    /// Claude says that nobody turned it on.
    untouched: bool,
    told: Told,
    state: State,
    block: Option<Block>,
    /// What was last said about a speed that did not come about, so it is said once.
    said: Option<String>,
    /// Off did not come about for this asker, and why.
    off_failed: Option<(Asker, String)>,
    /// The prompt Fast did not come about for: it goes at the ordinary speed.
    given_up: Option<String>,
    /// A prompt waits until Claude has named its model.
    needs_model: bool,
    running: Option<Running>,
}

impl Speed {
    pub(super) fn new(saved: Option<&ConfigValue>) -> Speed {
        Speed {
            chosen: saved.and_then(read),
            ..Speed::default()
        }
    }

    fn set(&self) -> bool {
        self.chosen.unwrap_or(self.own)
    }

    /// Nothing was tried yet and Claude says already that it would not be had.
    fn ruled_out(&self) -> Option<&str> {
        self.block
            .as_ref()
            .filter(|block| !block.tried)
            .map(|block| block.reason.as_str())
    }
}

/// What a prompt has to wait for.
pub(super) enum Step {
    Go,
    /// Claude was told; the prompt goes once it answered.
    Wait,
    /// It cannot be brought to the speed this prompt has to run at.
    Not(DriverError),
}

fn read(value: &ConfigValue) -> Option<bool> {
    match value {
        ConfigValue::Choice { value } if value == FAST => Some(true),
        ConfigValue::Choice { value } if value == STANDARD => Some(false),
        ConfigValue::Choice { .. } | ConfigValue::Toggle { .. } => None,
    }
}

/// The request that changes it.
fn tell(on: bool) -> Value {
    json!({"subtype":"apply_flag_settings","settings":{"fastMode":on}})
}

/// The reason of a session nobody turned Fast on for.
const UNTOUCHED: &str = "sdk_opt_in_required";

/// Whether a reason keeps Fast from being turned on, rather than say that nobody did yet.
fn blocks(reason: &str) -> bool {
    !matches!(reason, "" | UNTOUCHED | "pending")
}

/// Whether the reason is that nobody pays for it. That turns the chat's own choice off; the others
/// may pass, and the choice waits for it.
fn unpaid(reason: &str) -> bool {
    matches!(reason, "free" | "extra_usage_disabled")
}

/// Claude's reasons in plain words. One Ghost does not know is given as Claude wrote it.
fn explained(reason: &str) -> String {
    match reason {
        "free" => "This account has no paid plan or usage credits, which Fast needs.".into(),
        "extra_usage_disabled" => {
            "Usage credits are off for this account, and Fast is paid from them. Turn them on in Claude's own settings first.".into()
        }
        "preference" => "Your organization has turned Fast off.".into(),
        "network_error" => {
            "Claude Code could not check whether Fast is available: it did not reach api.anthropic.com.".into()
        }
        "unknown" => "Claude Code could not tell whether Fast is available.".into(),
        "not_first_party" => "The provider Claude Code uses here does not offer Fast.".into(),
        "disabled_by_env" => {
            "Fast is turned off for Claude Code on this computer, by CLAUDE_CODE_DISABLE_FAST_MODE or its cloud region.".into()
        }
        "model_not_allowed" => {
            "Your organization or its provider does not allow Fast for this model.".into()
        }
        other => format!(
            "Claude Code does not offer Fast here, and gives the reason \"{}\".",
            crate::acp::options::truncate(other, 80)
        ),
    }
}

const PAUSED: &str =
    "Fast is paused: its own limit was reached. Claude turns it on again by itself.";

/// The words of a notice of Claude's about Fast, when `frame` is one. Its terminal shows these as
/// they are; a session gets them as a system message.
fn notification(frame: &Value) -> Option<(&str, &str)> {
    if frame["type"] != "system" || frame["subtype"] != "notification" {
        return None;
    }
    let key = frame["key"].as_str().unwrap_or_default();
    let text = frame["text"].as_str()?.trim();
    let named = key.starts_with("fast-mode")
        || ["fast mode", "fast limit"]
            .iter()
            .any(|word| text.to_lowercase().starts_with(word));
    (named && !text.is_empty()).then_some((key, text))
}

/// Whether `model` has Fast, by the list in the answer to `initialize`.
fn has_fast(init: &Value, model: &str) -> bool {
    model_metadata(init, model).is_some_and(|model| {
        model["supportsFastMode"] == true
            && !["value", "resolvedModel"]
                .iter()
                .any(|key| model[*key].as_str().is_some_and(|id| id.contains(ENDED)))
    })
}

/// Standard and Fast, with a model that has both.
fn option(
    init: &Value,
    model: &str,
    on: bool,
    unavailable: Option<String>,
) -> Option<ConfigOption> {
    if !has_fast(init, model) {
        return None;
    }
    let choice = |value: &str, name: &str, description: &str| ConfigChoice {
        value: value.into(),
        name: name.into(),
        description: Some(description.into()),
        group: None,
    };
    let account = &init["account"];
    let paid = if account["subscriptionType"].is_string() || !account["apiKeySource"].is_string() {
        "paid from usage credits instead of your plan"
    } else {
        "at a higher price for each token"
    };
    Some(ConfigOption {
        id: SPEED.into(),
        name: "Speed".into(),
        description: Some("How fast Claude answers, from the next turn.".into()),
        category: ConfigCategory::Speed,
        kind: ConfigKind::Select {
            current: if on { FAST } else { STANDARD }.into(),
            choices: vec![
                choice(STANDARD, "Standard", "The model's ordinary speed"),
                choice(FAST, "Fast", "The same model, up to 2.5 times faster"),
            ],
        },
        pending: None,
        note: Some(format!(
            "Up to 2.5 times faster, {paid}. Each switch reads the whole chat again."
        )),
        unavailable,
    })
}

/// The speeds of `model` as a chat that chose none would start with, read from the answer to
/// `initialize` without a conversation.
pub(crate) fn offered_speed(init: &Value, model: &str) -> Option<ConfigOption> {
    let state = init["fast_mode_state"].as_str().unwrap_or("off");
    let reason = init["fast_mode_disabled_reason"].as_str().unwrap_or("");
    let blocked = state == "off" && blocks(reason);
    option(
        init,
        model,
        matches!(state, "on" | "cooldown"),
        blocked.then(|| explained(reason)),
    )
}

impl Session {
    fn has_fast(&self) -> bool {
        has_fast(&self.init, &self.model)
    }

    /// Whether Claude stands at Fast (`on`), or at its ordinary speed, for certain.
    fn stands_at(&self, on: bool) -> bool {
        match self.speed.told {
            Told::Nothing if on => self.speed.own,
            // Its first word may come before it has read or checked the person's own settings.
            Told::Nothing => !self.speed.own && (self.speed.untouched || !self.has_fast()),
            Told::On => on,
            Told::Off => !on,
            Told::Unsure => false,
        }
    }

    /// Whether a prompt at `rule` runs fast as things stand.
    fn wants_fast(&self, rule: &PromptSpeed) -> bool {
        let on = match rule {
            PromptSpeed::Chosen => self.speed.set(),
            PromptSpeed::Ordinary => false,
            PromptSpeed::Exactly(value) => read(value) == Some(true),
        };
        on && self.has_fast() && self.speed.ruled_out().is_none()
    }

    /// Standard and Fast, with a model that has both.
    pub(super) fn speed_option(&self) -> Option<ConfigOption> {
        let unavailable = match (&self.speed.block, self.speed.state) {
            (Some(block), _) => Some(explained(&block.reason)),
            (None, State::Cooldown) => Some(PAUSED.into()),
            (None, State::Off | State::On) => None,
        };
        option(&self.init, &self.model, self.speed.set(), unavailable)
    }

    /// Whether a prompt waits for an answer about the speed, or for the name of the model.
    pub(super) fn speed_is_settling(&self) -> bool {
        self.pending
            .values()
            .any(|pending| matches!(pending.purpose, Purpose::Speed { .. }))
            || (self.speed.needs_model && self.model_is_coming())
    }

    /// The answer that names the model of a chat nobody chose one for is still on its way.
    fn model_is_coming(&self) -> bool {
        self.observed_model.is_none()
            && !self.setup.desired.contains_key("model")
            && self.pending.values().any(|pending| {
                matches!(pending.purpose, Purpose::Telemetry(TelemetryKind::Context))
            })
    }

    fn tell_speed(&mut self, on: bool, asker: Asker) {
        self.speed.off_failed = None;
        self.request(tell(on), Purpose::Speed { on, asker });
    }

    /// Why Off did not come about for `asker`, once.
    fn off_failed(&mut self, asker: &Asker) -> Option<String> {
        self.speed
            .off_failed
            .take_if(|(failed, _)| failed == asker)
            .map(|(_, message)| message)
    }

    /// Brings Claude to the speed the prompt of `turn_id` runs at.
    pub(super) fn speed_for_prompt(&mut self, turn_id: &str, rule: &PromptSpeed) -> Step {
        let asker = Asker::Turn(turn_id.to_owned());
        // Nobody turned it on in this chat, and its person has not said that it must be off.
        let as_it_is = *rule == PromptSpeed::Chosen
            && self.speed.told == Told::Nothing
            && !self.speed.own
            && self.speed.chosen != Some(false);
        if let Some(message) = self.off_failed(&asker) {
            return Step::Not(error(
                ErrorKind::NotSent,
                format!("Claude did not turn Fast off ({message}), so this prompt was not sent."),
            ));
        }
        if *rule == PromptSpeed::Chosen
            && self.speed.set()
            && self.has_fast()
            && let Some(reason) = self.speed.ruled_out().map(str::to_owned)
        {
            self.fast_is_blocked(&reason);
        }
        let mut on = self.wants_fast(rule) && self.speed.given_up.as_deref() != Some(turn_id);
        if on && self.model_is_coming() {
            self.speed.needs_model = true;
            return Step::Wait;
        }
        self.speed.needs_model = false;
        if on && self.observed_model.is_none() && !self.setup.desired.contains_key("model") {
            // Fast with a model Claude did not name could be billed for another one.
            self.speed.given_up = Some(turn_id.to_owned());
            self.say_speed("Claude did not say which model it runs, so this goes at Standard.");
            on = false;
        }
        if self.stands_at(on) || (as_it_is && !on) {
            return Step::Go;
        }
        self.tell_speed(on, asker);
        Step::Wait
    }

    /// The prompt left.
    pub(super) fn speed_of_turn(&mut self, rule: PromptSpeed, parts: &[PromptPart]) {
        let command = parts.iter().any(|part| {
            matches!(part, PromptPart::Text { text }
                if text.split_whitespace().next() == Some("/fast"))
        });
        self.speed.given_up = None;
        self.speed.running = Some(Running {
            rule,
            command,
            began_fast: self.stands_at(true),
            shown: None,
        });
    }

    /// Whether the running turn is Claude's own `/fast`.
    fn runs_fast_command(&self) -> bool {
        self.turn.is_some()
            && self
                .speed
                .running
                .as_ref()
                .is_some_and(|running| running.command)
    }

    /// Off comes before another model: Claude may keep Fast through the switch, and one model's
    /// Fast is not another's. `false` while the change has to wait for it.
    pub(super) fn speed_before_model(&mut self) -> Result<bool, DriverError> {
        if let Some(message) = self.off_failed(&Asker::Model) {
            return Err(error(
                ErrorKind::AgentError,
                format!("Claude did not turn Fast off ({message}), so its model stays."),
            ));
        }
        // Where nobody turned it on, the next prompt that must not run fast makes certain.
        let untold = self.speed.told == Told::Nothing && !self.speed.own;
        if untold || self.stands_at(false) {
            return Ok(true);
        }
        self.tell_speed(false, Asker::Model);
        Ok(false)
    }

    /// A turn that began fast goes on fast with the model chosen meanwhile.
    pub(super) fn speed_after_model(&mut self) {
        let again = self.turn.is_some()
            && self
                .speed
                .running
                .as_ref()
                .is_some_and(|running| running.began_fast && self.wants_fast(&running.rule));
        if again && !self.stands_at(true) {
            self.tell_speed(true, Asker::Running);
        }
    }

    /// The person chose a speed.
    pub(super) fn set_speed(
        &mut self,
        value: ConfigValue,
        reply: oneshot::Sender<Result<(), DriverError>>,
        deadline: Instant,
    ) {
        let on = match read(&value) {
            Some(_) if !self.has_fast() => {
                let _ = reply.send(Err(error(
                    ErrorKind::ProtocolError,
                    "This model has one speed.",
                )));
                return;
            }
            Some(on) => on,
            None => {
                let _ = reply.send(Err(error(
                    ErrorKind::ProtocolError,
                    "Claude does not offer that speed.",
                )));
                return;
            }
        };
        if on && let Some(reason) = self.speed.ruled_out() {
            let _ = reply.send(Err(error(ErrorKind::AgentError, explained(reason))));
            return;
        }
        // Pressed again after a try that failed: the next prompt tries again.
        self.speed.block.take_if(|block| block.tried);
        // Off holds from the running turn's next request, and on again within a turn that began
        // with it. A prompt of Ghost's keeps its own speed to its end.
        let running = self.speed.running.as_ref().filter(|_| self.turn.is_some());
        let now = match running {
            Some(running) if running.rule != PromptSpeed::Chosen => false,
            Some(running) => !on || running.began_fast,
            None => !on,
        };
        if now && !self.stands_at(on) {
            self.request_until(
                tell(on),
                Purpose::Option {
                    id: SPEED.into(),
                    value,
                    reply,
                },
                deadline,
            );
            return;
        }
        self.speed.chosen = Some(on);
        self.speed.said = None;
        self.options();
        let _ = reply.send(Ok(()));
    }

    /// Claude confirmed the speed the person chose.
    pub(super) fn speed_was_set(&mut self, value: &ConfigValue) {
        if let Some(on) = read(value) {
            self.speed.chosen = Some(on);
            self.speed.told = if on { Told::On } else { Told::Off };
            self.speed.said = None;
        }
    }

    /// Claude answered what it was told for a prompt, a model or a running turn.
    /// A refusal leaves its speed as it was.
    pub(super) fn speed_reply(&mut self, on: bool, asker: Asker, failure: Option<DriverError>) {
        let Some(failure) = failure else {
            self.speed.told = if on { Told::On } else { Told::Off };
            return;
        };
        if on {
            if let Asker::Turn(turn_id) = asker {
                self.speed.given_up = Some(turn_id);
            }
            self.fast_is_off(&format!(
                "Claude did not switch to Fast ({}). It goes on at Standard.",
                failure.message
            ));
        } else {
            self.speed.off_failed = Some((asker, failure.message));
        }
    }

    /// Claude did not answer in time what it was told, and may have done it.
    pub(super) fn speed_is_unsure(&mut self) {
        self.speed.told = Told::Unsure;
    }

    /// Says something about the speed, unless it was the last thing said about it.
    fn say_speed(&mut self, message: &str) {
        if self.speed.said.as_deref() != Some(message) {
            self.speed.said = Some(message.to_owned());
            self.notice(message);
        }
    }

    /// Fast did not come about and will not by itself: the chat goes on at Standard, and says so.
    fn fast_is_off(&mut self, message: &str) {
        self.say_speed(message);
        let shown = self.speed_option();
        self.speed.block.take_if(|block| block.tried);
        if self.speed.set() {
            self.speed.chosen = Some(false);
        }
        if self.ready && self.speed_option() != shown {
            self.options();
        }
        // The running turn need not try again with every request.
        if self.turn.is_some() && self.stands_at(true) {
            self.tell_speed(false, Asker::Running);
        }
    }

    /// Fast is on, and Ghost did not turn it on: Claude's own `/fast` did, or the person's own
    /// settings, once Claude could check them.
    fn fast_by_itself(&mut self) {
        self.speed.told = Told::On;
        let ours = self.turn.is_some()
            && self
                .speed
                .running
                .as_ref()
                .is_some_and(|running| running.rule != PromptSpeed::Chosen);
        if ours {
            self.tell_speed(false, Asker::Running);
        } else {
            self.speed.chosen = Some(true);
        }
    }

    fn fast_is_blocked(&mut self, reason: &str) {
        let message = format!("Fast is not on. {}", explained(reason));
        if unpaid(reason) {
            self.fast_is_off(&message);
        } else {
            self.say_speed(&message);
        }
    }

    /// What the answer to `initialize` says before anything was told: Fast is on where the
    /// person's own Claude settings have it on.
    pub(super) fn speed_at_start(&mut self) {
        let init = self.init.clone();
        self.speed.own = matches!(init["fast_mode_state"].as_str(), Some("on" | "cooldown"));
        self.speed_report(&init);
    }

    /// Reads what a frame says about Fast. Called for frames of the main thread.
    pub(super) fn speed_report(&mut self, frame: &Value) {
        if let Some((key, text)) = notification(frame) {
            let (key, text) = (key.to_owned(), text.to_owned());
            self.speed_notification(&key, &text);
            return;
        }
        let state = match frame["fast_mode_state"].as_str() {
            Some("on") => State::On,
            Some("cooldown") => State::Cooldown,
            Some("off") => State::Off,
            _ => return,
        };
        let reason = frame["fast_mode_disabled_reason"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let tried = self.stands_at(true);
        let blocked = state == State::Off && blocks(&reason);
        let shown = self.speed_option();
        self.speed.state = state;
        self.speed.untouched = state == State::Off && reason == UNTOUCHED;
        if state != State::Off && !tried && self.speed.told != Told::Unsure {
            self.fast_by_itself();
        }
        if blocked {
            self.speed.block = Some(Block {
                reason: reason.clone(),
                tried,
            });
        } else if tried || state != State::Off || self.speed.ruled_out().is_some() {
            self.speed.block = None;
        }
        if tried && self.ready {
            match state {
                State::On => self.speed.said = None,
                State::Cooldown => self.say_speed(PAUSED),
                State::Off if blocked => self.fast_is_blocked(&reason),
                // Turned off by its own command, so nothing failed.
                State::Off if self.runs_fast_command() => {
                    if frame["type"] == "result" {
                        self.speed.chosen = Some(false);
                        self.speed.told = Told::Off;
                    }
                }
                State::Off if !self.has_fast() => {}
                // A turn that was told Fast ended without it, and Claude gives no reason.
                State::Off if frame["type"] == "result" && reason != "pending" => {
                    let hint = if model_metadata(&self.init, &self.model).is_some_and(|model| {
                        model["resolvedModel"]
                            .as_str()
                            .is_some_and(|id| id.contains("fable-5-2"))
                    }) {
                        " On Fable 5.2 it may have to be turned on in Claude Code itself first, with /fast."
                    } else {
                        ""
                    };
                    self.fast_is_off(&format!(
                        "Claude did not switch to Fast and did not say why. It goes on at Standard.{hint}"
                    ));
                }
                State::Off => {}
            }
        }
        if self.ready && self.speed_option() != shown {
            self.options();
        }
    }

    fn speed_notification(&mut self, key: &str, text: &str) {
        if !self.stands_at(true) || key.contains("expired") {
            return;
        }
        // The maker's own words, which say more than a state.
        let said = crate::acp::options::truncate(text, 200);
        if key.contains("overage") || text.to_lowercase().contains("credit") {
            self.fast_is_off(&format!("{said}. Claude goes on at Standard."));
        } else {
            self.speed.state = State::Cooldown;
            self.speed.said = Some(PAUSED.to_owned());
            self.notice(said);
            self.options();
        }
    }

    /// Passes on how fast the running turn answers, as its messages say. Called for frames of the
    /// main thread.
    pub(super) fn turn_speed(&mut self, frame: &Value) {
        let usage = match frame["type"].as_str() {
            Some("stream_event") if frame["event"]["type"] == "message_start" => {
                &frame["event"]["message"]["usage"]
            }
            Some("assistant") => &frame["message"]["usage"],
            Some("result") => &frame["usage"],
            _ => return,
        };
        let Some(speed) = usage["speed"].as_str() else {
            return;
        };
        let speed = match speed {
            STANDARD => None,
            FAST => Some("Fast".to_owned()),
            other => Some(crate::acp::options::truncate(other, 40)),
        };
        let (Some(turn_id), Some(running)) = (&self.turn, &mut self.speed.running) else {
            return;
        };
        if running.shown == speed {
            return;
        }
        running.shown.clone_from(&speed);
        self.outbox.push_back(DriverEvent::TurnSpeed {
            turn_id: turn_id.clone(),
            speed,
        });
    }

    /// The person stopped what waited: nothing is owed an answer about its speed.
    pub(super) fn speed_forgets_waiting(&mut self) {
        self.speed.off_failed = None;
        self.speed.given_up = None;
        self.speed.needs_model = false;
    }
}
