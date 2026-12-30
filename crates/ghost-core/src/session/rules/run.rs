//! One question with no tools for rule suggestions, or only reading tools for a side chat.
//! Every start proves its lock independently. It leaves no session or protocol log.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ghost_agents::{AgentSpec, LaunchError};
use ghost_drivers::driver::{
    DriverCommand, DriverContext, DriverError, DriverEvent, DriverExit, DriverTimings,
    EventReceiver, NativeStartOptions, PermissionOutcome, SessionSetup, StopPlan, TurnRef,
    event_channel,
};
use ghost_process::ShutdownPlan;
use ghost_protocol::session::{Availability, ConfigValue};
use ghost_protocol::side_chat::SideChoice;
use ghost_protocol::{
    Autonomy, DriverKind, ErrorKind, GhostEvent, PromptPart, StopReason, ToolKind,
};
use tokio::runtime::Handle;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use super::pick::cut;
use crate::ids::new_id;
use crate::session::Shared;
use crate::session::actor::{start_account, with_account};
use crate::session::spawner::{ProcessBook, SessionSpawner};

/// As much of an answer as is taken in, in bytes: what was asked for is a fraction of it.
const MOST_ANSWER: usize = 128 * 1024;
/// How long an agent that is done has to end before it is ended.
const TO_END: Duration = Duration::from_secs(8);

/// Who is asked, and where.
pub(in crate::session) struct Reader<'a> {
    pub spec: &'a AgentSpec,
    /// The id of its model choice and the model. None: whatever it starts on.
    pub controls: Option<SideChoice>,
    pub files: bool,
    pub model: Option<(String, String)>,
    pub folder: PathBuf,
    /// The look's own number, by which its processes are found.
    pub number: u64,
    pub book: Arc<ProcessBook>,
}

/// Asks `question` and gives the whole answer, or says in words why there is none.
pub(in crate::session) async fn ask(
    shared: &Shared,
    reader: Reader<'_>,
    question: String,
) -> Result<String, String> {
    let name = reader.spec.name;
    let most = shared.knobs.rules_answer;
    match tokio::time::timeout(most, answer(shared, reader, question)).await {
        Ok(answer) => answer,
        Err(_) => Err(format!(
            "{name} gave no answer within {} minutes, so Ghost stopped it. Look again, or choose another model.",
            most.as_secs() / 60
        )),
    }
}

async fn answer(shared: &Shared, reader: Reader<'_>, question: String) -> Result<String, String> {
    let Reader {
        spec,
        controls,
        files,
        model,
        folder,
        number,
        book,
    } = reader;
    let deps = &shared.deps;
    if let Availability::Missing { reason } | Availability::Broken { reason } =
        deps.detector.detect(spec).await
    {
        return Err(reason);
    }
    let progress = mpsc::unbounded_channel().0;
    let launch = deps
        .detector
        .prepare_launch(spec, progress.clone())
        .await
        .map_err(|error| match error {
            LaunchError::Missing { reason }
            | LaunchError::Broken { reason }
            | LaunchError::InstallFailed { reason } => reason,
        })?;
    // The account a new chat of this agent would use.
    let account = start_account(shared.agent_accounts(), spec, None, &progress)
        .await
        .map_err(|failure| failure.message)?;
    if let Some(account) = &account {
        deps.redactor.set_secrets(vec![account.token.clone()]);
    }
    let (env, launch) = with_account(deps.env.get().await, launch, account.as_ref());

    let server = if files && matches!(spec.kind, DriverKind::Codex | DriverKind::Pi) {
        Some(
            crate::files_service::server(&[folder.to_string_lossy().into_owned()]).ok_or_else(
                || "Ghost could not start its file reader. Restart Ghost and try again.".to_owned(),
            )?,
        )
    } else {
        None
    };
    if files {
        if !folder.is_absolute()
            || !tokio::fs::metadata(&folder)
                .await
                .is_ok_and(|path| path.is_dir())
        {
            return Err("The chat's folder is unavailable on this computer.".into());
        }
    } else {
        let at = folder.clone();
        tokio::task::spawn_blocking(move || std::fs::create_dir_all(at))
            .await
            .map_err(|_| "Ghost could not make an empty folder for it.".to_owned())?
            .map_err(|error| format!("Ghost could not make an empty folder for it: {error}"))?;
    }
    let mut desired: std::collections::BTreeMap<String, ConfigValue> = model
        .into_iter()
        .map(|(option, value)| (option, ConfigValue::Choice { value }))
        .collect();
    if let Some(choice) = controls {
        if let Some(effort) = choice.effort {
            desired.insert("effort".into(), ConfigValue::Choice { value: effort });
        }
        if matches!(spec.kind, DriverKind::Claude | DriverKind::Codex) {
            desired.insert(
                "speed".into(),
                ConfigValue::Choice {
                    value: choice.speed.unwrap_or_else(|| "standard".into()),
                },
            );
        }
    }
    let setup = SessionSetup {
        mcp_servers: server.into_iter().collect(),
        attachment_dir: None,
        attachment_writer: None,
        chat_id: new_id(),
        agent_id: spec.id.to_owned(),
        dialect: spec.dialect.to_owned(),
        agent_folder: folder.to_string_lossy().into_owned(),
        folder,
        add_dirs: Vec::new(),
        launch,
        env,
        resume: None,
        native_start: NativeStartOptions {
            read_only: true,
            no_tools: !files,
            ..NativeStartOptions::default()
        },
        autonomy: Autonomy::Ask,
        desired,
        expected_model: None,
        timings: DriverTimings::STANDARD,
        client_version: deps.app_version.clone(),
    };
    let (commands, receiver) = mpsc::unbounded_channel();
    let (events, from_agent) = event_channel();
    let context = DriverContext {
        commands: receiver,
        events,
        spawner: Arc::new(SessionSpawner::without_log(
            Arc::clone(&deps.spawner),
            Arc::clone(&book),
            number,
        )),
        setup,
    };
    let agent = Agent {
        commands,
        driver: Some(deps.rt.spawn(deps.drivers.create(spec.kind).run(context))),
        book,
        number,
        rt: deps.rt.clone(),
    };
    let said = heard(agent, from_agent, question, files).await;
    said.map_err(|fault| {
        // Its own words can hold what the redactor knows.
        let words = |text: &str| cut(deps.redactor.redact_text(text.trim()).trim(), 300);
        fault.told(spec.name, words)
    })
}

/// Why there is no answer.
#[derive(Debug, PartialEq, Eq)]
enum Fault {
    SignIn,
    Limit,
    Declined,
    /// It used a tool, which none of them has here.
    Tool,
    TooLong,
    /// What it said of it, or nothing.
    Failed(String),
    NotStarted(String),
    Ended(String),
}

impl Fault {
    fn of(error: DriverError) -> Fault {
        match error.kind {
            ErrorKind::AuthRequired => Fault::SignIn,
            ErrorKind::UsageLimit => Fault::Limit,
            _ => Fault::Failed(error.message),
        }
    }

    fn told(self, name: &str, words: impl Fn(&str) -> String) -> String {
        let with = |start: String, said: &str| {
            let said = words(said);
            if said.is_empty() {
                start
            } else {
                format!("{start} {said}")
            }
        };
        match self {
            Fault::SignIn => {
                format!("{name} is not signed in. Sign in under Agents, then look again.")
            }
            Fault::Limit => format!(
                "{name} has reached its usage limit. Look again once it resets, or choose another agent."
            ),
            Fault::Declined => format!("{name} declined to answer."),
            Fault::Tool => format!(
                "{name} tried to use a tool that is unavailable here. Ghost stopped it and took nothing from it."
            ),
            Fault::TooLong => format!(
                "{name} answered with more text than Ghost can accept, so Ghost stopped it. Look again, or choose another model."
            ),
            Fault::Failed(said) => with(format!("{name} could not answer."), &said),
            Fault::NotStarted(said) => with(format!("{name} did not start."), &said),
            Fault::Ended(said) => with(format!("{name} ended before it answered."), &said),
        }
    }
}

/// The agent while it runs. Dropped, for whatever reason, it is told to end, and ended when it
/// does not.
struct Agent {
    commands: mpsc::UnboundedSender<DriverCommand>,
    driver: Option<JoinHandle<DriverExit>>,
    book: Arc<ProcessBook>,
    number: u64,
    rt: Handle,
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.commands.send(DriverCommand::Shutdown {
            plan: StopPlan {
                cancel_grace: Duration::ZERO,
                process: ShutdownPlan::QUIT,
            },
        });
        let driver = self.driver.take();
        let (book, number) = (Arc::clone(&self.book), self.number);
        self.rt.spawn(async move {
            if let Some(mut driver) = driver
                && tokio::time::timeout(TO_END, &mut driver).await.is_err()
            {
                driver.abort();
            }
            for control in book.close(number) {
                if control.try_exited().is_none() {
                    control.kill_tree();
                }
            }
            book.clear(number);
        });
    }
}

/// Puts the question once the agent is ready and gathers what it says to the end of its turn.
async fn heard(
    mut agent: Agent,
    mut events: EventReceiver,
    question: String,
    files: bool,
) -> Result<String, Fault> {
    let turn = new_id();
    let mut question = Some(question);
    let (mut ready, mut idle) = (false, true);
    let mut fault = None;
    let mut said = String::new();
    let mut message = String::new();
    while let Some(event) = events.recv().await {
        match event {
            DriverEvent::Ready(_) => ready = true,
            DriverEvent::RunState { idle: now } => idle = now,
            DriverEvent::Event {
                event: GhostEvent::MessageDelta { message_id, text },
                turn: of,
            } if of.as_deref() == Some(&turn) => {
                // Two messages of one answer are two texts.
                if message != message_id && !said.is_empty() {
                    said.push('\n');
                }
                message = message_id;
                said.push_str(&text);
                if said.len() > MOST_ANSWER {
                    return Err(Fault::TooLong);
                }
            }
            DriverEvent::Event {
                event: GhostEvent::ToolCall(call),
                ..
            } if files && matches!(call.kind, ToolKind::Read | ToolKind::Search) => {}
            DriverEvent::Event {
                event: GhostEvent::ToolUpdate(update),
                ..
            } if files && matches!(update.kind, None | Some(ToolKind::Read | ToolKind::Search)) => {
            }
            DriverEvent::Event {
                event: GhostEvent::ToolCall(_) | GhostEvent::ToolUpdate(_),
                ..
            } => return Err(Fault::Tool),
            // Said on the way to a turn's end or an exit that says less.
            DriverEvent::Event {
                event: GhostEvent::Error { kind, message, .. },
                ..
            } => {
                fault.get_or_insert_with(|| {
                    Fault::of(DriverError {
                        kind,
                        message,
                        detail: None,
                    })
                });
            }
            DriverEvent::AuthRequired(_) => fault = Some(Fault::SignIn),
            DriverEvent::UsageLimit(_) => fault = Some(Fault::Limit),
            DriverEvent::Permission { request, .. } => {
                let _ = agent.commands.send(DriverCommand::RespondPermission {
                    request_id: request.request_id,
                    outcome: PermissionOutcome::Cancelled,
                });
            }
            DriverEvent::UiRequest { request, .. } => {
                let _ = agent.commands.send(DriverCommand::RespondUi {
                    request_id: request.request_id,
                    answer: None,
                });
            }
            DriverEvent::TurnEnded {
                turn_id,
                stop_reason,
                error,
                ..
            } if turn_id == turn => {
                return match (stop_reason, error) {
                    (_, Some(error)) => Err(fault.unwrap_or_else(|| Fault::of(error))),
                    (StopReason::Refusal, None) => Err(Fault::Declined),
                    // One that was cut off is read like any other: what does not fit the shape
                    // is nothing.
                    (StopReason::EndTurn | StopReason::MaxTokens, None) => Ok(said),
                    (_, None) => Err(fault.unwrap_or(Fault::Failed(String::new()))),
                };
            }
            _ => {}
        }
        if ready
            && idle
            && let Some(text) = question.take()
        {
            let _ = agent.commands.send(DriverCommand::Prompt {
                speed: if files {
                    ghost_drivers::driver::PromptSpeed::Chosen
                } else {
                    ghost_drivers::driver::PromptSpeed::Ordinary
                },
                turn: TurnRef {
                    turn_id: turn.clone(),
                },
                parts: vec![PromptPart::Text { text }],
            });
        }
    }
    // It ended by itself.
    let exit = match agent.driver.as_mut() {
        Some(driver) => driver.await.ok(),
        None => None,
    };
    agent.driver = None;
    Err(match (fault, exit) {
        (Some(fault), _) => fault,
        (None, Some(DriverExit::StartFailed(error))) => match Fault::of(error) {
            Fault::Failed(said) => Fault::NotStarted(said),
            fault => fault,
        },
        (None, Some(DriverExit::Crashed { stderr_tail, .. })) => Fault::Ended(
            // Its last words are at the end.
            stderr_tail
                .lines()
                .rfind(|line| !line.trim().is_empty())
                .unwrap_or_default()
                .to_owned(),
        ),
        _ => Fault::Ended(String::new()),
    })
}

/// Nothing is left of any look's agent: for the end of Ghost.
pub(in crate::session) async fn ended(book: &ProcessBook, within: Duration) -> bool {
    tokio::time::timeout(within, async {
        while !book.is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .is_ok()
}
