//! One real turn of Claude Code: what a message sent into it does while an agent of Claude's own
//! works in the background. Opt-in, for it costs one short prompt on the cheapest model.
//!
//! It goes the way the window's buttons go, through the session manager: the message is queued
//! behind the turn and sent with Send now. It has to be read in that turn, nothing may be stopped,
//! and the agent in the background has to finish its work.
//!
//! ```text
//! cargo run -p ghost-cli --example claude_steering -- --folder <a new or empty folder> --spend
//! ```
//!
//! The chat's folder, the profile and the protocol log stay in that folder. Nothing goes into the
//! data folder of an installed Ghost.

use std::error::Error;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use ghost_cli::chat::{ChatRun, StartEnd};
use ghost_cli::headless::{EnvChoice, Headless, HeadlessConfig, Roots, absolute};
use ghost_cli::logs;
use ghost_cli::out::Out;
use ghost_cli::probe::cheapest;
use ghost_cli::report::{Outcome, Report};
use ghost_cli::watch::{Seen, Watch};
use ghost_protocol::composer::{SteeringState, SteeringStep};
use ghost_protocol::session::{ConfigCategory, ConfigValue};
use ghost_protocol::tasks::{TaskKind, TaskStatus};
use ghost_protocol::{Autonomy, GhostEvent, StopReason, ToolKind};
use serde_json::Value;

const PROMPT: &str = "Use the Agent tool once, in the background, to start one general-purpose agent whose whole task is: run the command sleep 20, then answer exactly AGENT DONE. Do not wait for it. Then run these yourself, each in its own Bash call, one after the other: sleep 5, then sleep 5, then sleep 5. Then reply exactly MAIN DONE.";
const MESSAGE: &str = "Also: from now on run no more commands yourself. Reply with exactly GOT IT, and leave the background agent running.";
const HELP: &str = "cargo run -p ghost-cli --example claude_steering -- --folder <a new or empty folder> --spend\nSends one real prompt to Claude Code on its cheapest model, and one message into its turn.";

const START: Duration = Duration::from_secs(90);
const TURN: Duration = Duration::from_secs(120);

fn folder(mut words: impl Iterator<Item = String>) -> Option<PathBuf> {
    let (mut folder, mut spend) = (None, false);
    while let Some(word) = words.next() {
        match word.as_str() {
            "--spend" => spend = true,
            "--folder" => folder = words.next().map(PathBuf::from),
            _ => return None,
        }
    }
    folder.filter(|_| spend)
}

#[tokio::main]
async fn main() -> ExitCode {
    let out = Out::stdout();
    let Some(folder) = folder(std::env::args().skip(1)) else {
        out.line(HELP);
        return ExitCode::FAILURE;
    };
    match run(&folder, &out).await {
        Ok(Outcome::Passed) => ExitCode::SUCCESS,
        Ok(_) => ExitCode::FAILURE,
        Err(error) => {
            out.line(format!("FAIL  {error}"));
            ExitCode::FAILURE
        }
    }
}

async fn run(folder: &Path, out: &Out) -> Result<Outcome, Box<dyn Error>> {
    let folder = absolute(folder)?;
    let work = folder.join("work");
    std::fs::create_dir_all(&work)?;
    if std::fs::read_dir(&work)?.next().is_some() {
        return Err("Choose a new or empty folder.".into());
    }
    let data = folder.join("data");
    let headless = Headless::start(HeadlessConfig {
        roots: Roots {
            machine: data.clone(),
            profile: data,
        },
        env: EnvChoice::LoginShell,
        set_env: Vec::new(),
        app_version: env!("CARGO_PKG_VERSION").into(),
        checkpoints: false,
    })
    .await?;
    let mut report = Report::new(out);
    let steered = steer(&headless, &work, &mut report).await;
    headless.shutdown().await;
    steered?;
    report.note(report.summary());
    Ok(report.outcome())
}

async fn steer(
    headless: &Headless,
    folder: &Path,
    report: &mut Report,
) -> Result<(), Box<dyn Error>> {
    let manager = &headless.manager;
    let spec = headless.detector.spec("claude").ok_or("no Claude Code")?;
    headless.detector.detect(&spec).await;
    let watch = Watch::new();
    manager.status_subscribe(watch.status_sink());
    let chat = ChatRun::create(headless, &watch, &spec, folder).await?;
    let id = chat.chat_id.as_str();
    let (end, _) = chat.settle(START).await;
    if end != StartEnd::Ready {
        report.fail("start", format!("Claude Code is not ready: {end:?}"));
        return Ok(());
    }
    let lists = chat.lists().await?;
    let model = lists
        .options
        .iter()
        .find(|option| option.category == ConfigCategory::Model)
        .and_then(|option| Some((option.id.clone(), cheapest(option)?)))
        .ok_or("no cheap model to choose")?;
    let value = ConfigValue::Choice {
        value: model.1.clone(),
    };
    manager.set_option(id, &model.0, value).await?;
    // Nobody is here to answer a question.
    manager.set_autonomy(id, Autonomy::FullAuto).await?;
    report.info("start", format!("ready, on {}", model.1));

    let prompt = chat.send(PROMPT).await?.prompt_id;
    let turn = chat.turn_started(&prompt, TURN).await.ok_or("no turn")?;
    let working = watch.until(TURN, |state| {
        let ended = state.turn(id, &turn)?.ended.is_some();
        let agent = state.of(id).any(|seen| background(&seen.event).is_some());
        let command = state.of(id).any(|seen| command(&seen.event));
        (ended || (agent && command)).then_some(!ended)
    });
    if working.await != Some(true) {
        report.fail("prompt", "Claude Code did not work as the prompt asks");
        return Ok(());
    }
    // Into its first command, which takes five seconds.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let queued = chat.send(MESSAGE).await?;
    report.check(queued.queued, "queue", "the message waits behind the turn");
    let sent = manager.send_now(id, &queued.prompt_id).await;
    report.check(sent.is_ok(), "Send now", format!("{:?}", sent.err()));

    let outcome = watch.until(TURN, |state| {
        state.of(id).find_map(|seen| match &seen.event {
            GhostEvent::SteeringStatus { state, detail, .. }
                if *state != SteeringState::Pending =>
            {
                Some((*state, detail.clone()))
            }
            _ => None,
        })
    });
    let outcome = outcome.await;
    report.check(
        outcome == Some((SteeringState::Accepted, None)),
        "read",
        format!("the running turn read it: {outcome:?}"),
    );
    let ended = chat.turn_ended(&turn, TURN).await.unwrap_or_default();
    let stop = ended.ended.as_ref().map(|(stop, _)| *stop);
    report.check(
        stop == Some(StopReason::EndTurn),
        "turn",
        format!("it ended by itself: {stop:?}"),
    );
    report.check(
        ended.reply.contains("GOT IT") && !ended.reply.contains("MAIN DONE"),
        "turn",
        format!("it answers the message: {:?}", ended.reply.trim()),
    );
    let finished = watch.until(TURN, |state| {
        let mut tasks = state.of(id).filter_map(|seen| background(&seen.event));
        tasks.find(|status| *status != TaskStatus::Running)
    });
    let finished = finished.await;
    report.check(
        finished == Some(TaskStatus::Completed),
        "background",
        format!("the agent in the background finished: {finished:?}"),
    );
    // Room for what Claude Code says about it, and for anything that would be sent twice.
    chat.wait_status(ghost_protocol::SessionStatus::Ready, TURN)
        .await;
    tokio::time::sleep(Duration::from_secs(4)).await;
    let queue = chat.snapshot().await?.queue;
    report.check(
        queue.is_empty(),
        "queue",
        format!("nothing waits: {queue:?}"),
    );
    let own = watch.with(|state| state.turn_of_prompt(id, &queued.prompt_id));
    report.check(own.is_none(), "queue", "and nothing was sent again");
    let (mut said, mut interrupts) = (0, 0);
    for log in chat.logs() {
        for record in logs::read(&log)?.records {
            let frame = match logs::direction(&record) {
                Some("out") => logs::message(&record).unwrap_or(&Value::Null),
                _ => continue,
            };
            said += usize::from(frame["message"].to_string().contains("GOT IT"));
            interrupts += usize::from(frame["request"]["subtype"] == "interrupt");
        }
    }
    report.check(
        (said, interrupts) == (1, 0),
        "log",
        format!("Claude Code got the message {said} time(s), and {interrupts} interrupts"),
    );
    watch.with(|state| {
        let first = state.of(id).find(|seen| seen.frame > 0).map(|seen| seen.at);
        let told = state.of(id).filter_map(|seen| Some((seen, told(seen)?)));
        for (seen, what) in told {
            let at = first.map_or(0.0, |first| (seen.at - first).as_secs_f32());
            report.note(format!("{at:6.1}s  {what}"));
        }
    });
    Ok(())
}

/// The state of an agent in the background, when this is about one.
fn background(event: &GhostEvent) -> Option<TaskStatus> {
    match event {
        GhostEvent::TaskUpdated(task) if task.kind == TaskKind::Agent => Some(task.status),
        _ => None,
    }
}

/// A command Claude Code runs itself.
fn command(event: &GhostEvent) -> bool {
    matches!(event, GhostEvent::ToolCall(tool) if tool.kind == ToolKind::Execute)
}

/// What the run's account says of an event.
fn told(seen: &Seen) -> Option<String> {
    Some(match &seen.event {
        GhostEvent::TurnStarted { .. } => "a turn opens".into(),
        GhostEvent::TurnEnded { stop_reason, .. } => format!("the turn ends: {stop_reason:?}"),
        GhostEvent::ToolCall(tool) => format!("Claude Code runs {}", tool.title),
        GhostEvent::TaskUpdated(task) => {
            format!("{:?} \"{}\": {:?}", task.kind, task.title, task.status)
        }
        GhostEvent::SteeringStatus {
            state: SteeringState::Pending,
            step: None,
            ..
        } => "the message leaves the queue for the turn".into(),
        GhostEvent::SteeringStatus {
            step: Some(SteeringStep::Waiting),
            ..
        } => "Claude Code has the message".into(),
        GhostEvent::SteeringStatus { state, .. } => format!("the message: {state:?}"),
        GhostEvent::MessageCompleted { .. } => "Claude Code said something".into(),
        _ => return None,
    })
}
