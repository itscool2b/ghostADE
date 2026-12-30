//! Schedules end to end over scripted agents, with a clock of the test's own: when one starts and
//! what its chat is set to before anything is sent, what holds it back, and what stops it for good.
//! The times themselves are a table in `session/schedules/when.rs`.
use super::*;
use crate::chatstore::schedules::{Command, Reply};
use crate::session::schedules::{Clock, Zone};
use ghost_drivers::driver::LoggedCommand;
use ghost_drivers::testing::ScriptHandle;
use ghost_protocol::schedules::*;
use ghost_protocol::session::{
    Availability, ConfigCategory, ConfigChoice, ConfigKind, ConfigOption, ConfigValue,
};
use ghost_protocol::workspace::{WorkspaceChat, WorkspaceFilter};
use ghost_protocol::{
    Autonomy, ErrorKind, Millis, PermissionOption, PermissionOptionKind, PermissionRequest,
    PromptOrigin, PromptPart,
};
use std::collections::VecDeque;
use std::sync::atomic::AtomicI64;

const MINUTE: Millis = 60_000;
const HOUR: Millis = 60 * MINUTE;
/// Monday, 15 June 2026, 08:00 UTC: behind the real clock, so what a chat writes is always later.
const START: Millis = 1_781_510_400_000;

/// A clock that stands still until the test moves it.
struct TestClock(AtomicI64);

impl Zone for TestClock {
    fn offset(&self, _at: Millis) -> i64 {
        0
    }
}

impl Clock for TestClock {
    fn now(&self) -> Millis {
        self.0.load(Ordering::Relaxed)
    }
}

/// What an agent was started with.
#[derive(Debug, Clone, PartialEq)]
struct Started {
    access: Autonomy,
    model: Option<ConfigValue>,
    effort: Option<ConfigValue>,
    folder: PathBuf,
}

type Starts = Arc<Mutex<Vec<Started>>>;

struct Watched {
    inner: ScriptedDriver,
    starts: Starts,
}

impl AgentDriver for Watched {
    fn run(self: Box<Self>, ctx: DriverContext) -> BoxFuture<'static, DriverExit> {
        lock(&self.starts).push(Started {
            access: ctx.setup.autonomy,
            model: ctx.setup.desired.get("model").cloned(),
            effort: ctx.setup.desired.get("effort").cloned(),
            folder: ctx.setup.folder.clone(),
        });
        Box::new(self.inner).run(ctx)
    }
}

/// Hands out a test's agents in the order they are started. After the last, none starts any more.
struct Agents {
    queue: Mutex<VecDeque<ScriptedDriver>>,
    starts: Starts,
}

const NO_AGENT: &str = "The key is not valid any more.";

impl DriverFactory for Agents {
    fn create(&self, _kind: ghost_protocol::DriverKind) -> Box<dyn AgentDriver> {
        match lock(&self.queue).pop_front() {
            Some(inner) => Box::new(Watched {
                inner,
                starts: Arc::clone(&self.starts),
            }),
            None => Box::new(
                ScriptedDriver::new(vec![Step::Exit(DriverExit::StartFailed(
                    ghost_drivers::driver::DriverError {
                        kind: ErrorKind::Internal,
                        message: NO_AGENT.into(),
                        detail: None,
                    },
                ))])
                .0,
            ),
        }
    }
}

struct Stage {
    rig: Rig,
    clock: Arc<TestClock>,
    agents: Vec<ScriptHandle>,
    starts: Starts,
    project: String,
    folder: String,
    /// The chat the project came with. Its agent never ran.
    first: String,
}

/// An agent that is sent `commands` in this order, and then ends with Ghost.
fn takes(commands: &[CommandMatch]) -> Vec<Step> {
    [ready_step("n")]
        .into_iter()
        .chain(commands.iter().cloned().map(Step::Expect))
        .chain([
            Step::Expect(CommandMatch::Shutdown),
            Step::Exit(DriverExit::Closed),
        ])
        .collect()
}

fn one_job() -> Vec<Step> {
    takes(&[CommandMatch::Prompt])
}

fn cast(scripts: Vec<Vec<Step>>) -> (Arc<Agents>, Vec<ScriptHandle>, Starts) {
    let starts: Starts = Arc::default();
    let (queue, agents) = scripts
        .into_iter()
        .map(|mut steps| {
            // Two chats never share a session of the agent's.
            for step in &mut steps {
                if let Step::Emit(DriverEvent::Ready(info)) = step {
                    info.native_session_id = Some(crate::ids::new_id());
                }
            }
            ScriptedDriver::new(steps)
        })
        .unzip();
    let drivers = Arc::new(Agents {
        queue: Mutex::new(queue),
        starts: Arc::clone(&starts),
    });
    (drivers, agents, starts)
}

async fn stage(scripts: Vec<Vec<Step>>) -> Stage {
    let (drivers, agents, starts) = cast(scripts);
    let rig = rig_with(drivers, WriterConfig::STANDARD, Knobs::STANDARD);
    set(rig, agents, starts).await
}

/// A project over the rig's folder, and the clock at `START`.
async fn set(rig: Rig, agents: Vec<ScriptHandle>, starts: Starts) -> Stage {
    let chat = rig
        .store
        .create_chat(NewChat {
            agent_host: Default::default(),
            agent_id: "mock".into(),
            folder: rig.folder.clone(),
            device_id: "device".into(),
            now: 1,
        })
        .await
        .expect("chat");
    let mut stage = Stage {
        rig,
        clock: Arc::new(TestClock(AtomicI64::new(START))),
        agents,
        starts,
        project: String::new(),
        folder: String::new(),
        first: chat.id,
    };
    let first = stage
        .chats()
        .await
        .into_iter()
        .find(|entry| entry.chat.id == stage.first)
        .expect("the chat");
    stage.project = first.project_id;
    stage.folder = first.folder_id.expect("a folder");
    stage
        .rig
        .manager
        .shared()
        .schedules
        .set_clock(stage.clock.clone());
    stage
}

impl Stage {
    fn manager(&self) -> &SessionManager {
        &self.rig.manager
    }

    /// Every hour, in the project's folder, asking before anything, a new chat each time.
    fn hourly(&self) -> ScheduleInput {
        ScheduleInput {
            id: None,
            name: "Triage".into(),
            message: "Look at the new issues.".into(),
            folder_id: Some(self.folder.clone()),
            agent_id: "mock".into(),
            model: None,
            effort: None,
            access: Some(Autonomy::Ask),
            when: ScheduleWhen::Every { minutes: 60 },
            chat: ScheduleChat::New,
            worktree: false,
        }
    }

    fn in_one_chat(&self) -> ScheduleInput {
        ScheduleInput {
            chat: ScheduleChat::Same,
            ..self.hourly()
        }
    }

    async fn save(&self, input: ScheduleInput) -> String {
        self.manager()
            .schedule_save(input, Autonomy::FullAuto)
            .await
            .expect("saved")
    }

    async fn refused(&self, input: ScheduleInput) -> String {
        self.manager()
            .schedule_save(input, Autonomy::FullAuto)
            .await
            .expect_err("refused")
            .to_string()
    }

    fn at(&self, at: Millis) {
        self.clock.0.store(at, Ordering::Relaxed);
    }

    async fn look(&self) -> Option<Duration> {
        self.manager()
            .look_at_schedules(false)
            .await
            .expect("a look")
    }

    async fn list(&self) -> Vec<Schedule> {
        self.manager().schedules().await.expect("list").schedules
    }

    async fn read(&self, id: &str) -> Schedule {
        self.list()
            .await
            .into_iter()
            .find(|schedule| schedule.id == id)
            .expect("the schedule")
    }

    /// Looks until the last run stands like this, and answers it.
    async fn until(&self, id: &str, state: ScheduleRunState) -> ScheduleRun {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        loop {
            self.look().await;
            let last = self.read(id).await.last;
            match last {
                Some(run) if run.state == state => return run,
                last => assert!(
                    tokio::time::Instant::now() < deadline,
                    "waited for {state:?}, and it is {last:?}"
                ),
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// The turn and the words of the next message an agent got.
    async fn message(&self, agent: usize) -> (String, String) {
        let waiting = self.agents[agent].wait_for(CommandMatch::Prompt);
        let command = tokio::time::timeout(Duration::from_secs(30), waiting)
            .await
            .expect("a message in time");
        let LoggedCommand::Prompt { turn_id, parts, .. } = command else {
            unreachable!("asked for a prompt")
        };
        let words = parts
            .iter()
            .filter_map(|part| match part {
                PromptPart::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n");
        (turn_id, words)
    }

    fn end(&self, agent: usize, turn_id: &str, stop_reason: StopReason) {
        self.agents[agent].emit(DriverEvent::TurnEnded {
            turn_id: turn_id.into(),
            stop_reason,
            usage: None,
            error: (stop_reason == StopReason::Error).then(|| ghost_drivers::driver::DriverError {
                kind: ErrorKind::Internal,
                message: "The disk\nis full.".into(),
                detail: None,
            }),
        });
    }

    async fn chats(&self) -> Vec<WorkspaceChat> {
        self.manager()
            .workspace_snapshot(WorkspaceFilter {
                include_archived: false,
                project_id: None,
            })
            .await
            .expect("workspace")
            .chats
    }

    /// The chats beside the one the project came with.
    async fn made(&self) -> Vec<WorkspaceChat> {
        let mut chats = self.chats().await;
        chats.retain(|entry| entry.chat.id != self.first);
        chats
    }

    fn starts(&self) -> Vec<Started> {
        lock(&self.starts).clone()
    }

    fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.rig.store.with_store(move |store| {
            store.conn().execute(&sql, []).expect("sql");
        });
    }

    /// Puts a line of its own into the detector's place: before any agent ran.
    fn agent_is(&mut self, agent: FixedAgent) {
        let inner = Arc::get_mut(&mut self.rig.manager.inner).expect("only test owner");
        Arc::get_mut(&mut inner.shared)
            .expect("no actors")
            .deps
            .detector = Detector::fixed(vec![agent]);
    }

    async fn down(self) {
        self.manager().shutdown_all(Duration::from_secs(5)).await;
    }
}

fn mock() -> ghost_agents::AgentSpec {
    ghost_agents::get("mock").expect("mock").clone()
}

fn asks(request: &str) -> DriverEvent {
    DriverEvent::Permission {
        turn: None,
        request: PermissionRequest {
            request_id: request.into(),
            tool_call_id: None,
            title: "Write a file".into(),
            kind: None,
            raw_input: None,
            content: vec![],
            locations: vec![],
            options: vec![PermissionOption {
                option_id: "allow".into(),
                kind: PermissionOptionKind::AllowOnce,
                label: "Allow once".into(),
            }],
            truncated: None,
        },
    }
}

#[tokio::test]
async fn what_is_due_starts_a_chat_of_its_own_with_the_schedules_access() {
    let stage = stage(vec![one_job(), one_job()]).await;
    // What new chats start with is for chats somebody looks at.
    stage.manager().set_new_chat_defaults(NewChatDefaults {
        autonomy_chosen: true,
        speed: None,
        autonomy: Autonomy::FullAuto,
        agent: Some("mock".into()),
        model: Some("small".into()),
        effort: None,
    });
    let id = stage.save(stage.hourly()).await;
    let row = stage.read(&id).await;
    assert_eq!((row.next_at, row.last), (Some(START + HOUR), None));
    for at in [START, START + HOUR - 1] {
        stage.at(at);
        stage.look().await;
        assert!(stage.made().await.is_empty(), "nothing is due yet");
    }

    stage.at(START + HOUR);
    stage.look().await;
    let (turn, words) = stage.message(0).await;
    assert_eq!(
        words,
        "Look at the new issues.\n\nGhost sent this by itself, on the schedule \"Triage\". The person may not be there: do the work without waiting for an answer, and end with what you did and what needs them."
    );
    let started = &stage.starts()[0];
    assert_eq!(started.access, Autonomy::Ask);
    assert_eq!(
        started.model,
        Some(ConfigValue::Choice {
            value: "small".into()
        }),
        "none chosen here is the one new chats start with"
    );
    let made = stage.made().await;
    assert_eq!(made.len(), 1);
    assert_eq!(made[0].chat.title.as_deref(), Some("Triage"));
    assert_eq!(made[0].project_id, stage.project);
    let row = stage.read(&id).await;
    let last = row.last.expect("a run");
    assert_eq!(last.state, ScheduleRunState::Working);
    assert_eq!(last.chat_id.as_deref(), Some(made[0].chat.id.as_str()));
    assert_eq!((last.due_at, last.by_hand), (START + HOUR, false));
    assert_eq!(row.next_at, Some(START + 2 * HOUR));

    stage.at(START + HOUR + 5 * MINUTE);
    stage.end(0, &turn, StopReason::EndTurn);
    let last = stage.until(&id, ScheduleRunState::Done).await;
    assert_eq!(last.ended_at, Some(START + HOUR + 5 * MINUTE));
    // The chat says who sent it.
    let page = stage
        .manager()
        .history(&made[0].chat.id, u32::MAX, None)
        .await
        .expect("history");
    assert!(page.items.iter().any(|item| matches!(
        item.event,
        GhostEvent::TurnStarted {
            origin: Some(PromptOrigin::Schedule),
            ..
        }
    )));

    stage.at(START + 2 * HOUR);
    stage.look().await;
    stage.message(1).await;
    assert_eq!(stage.made().await.len(), 2, "a new chat each time");
    stage.down().await;
}

#[tokio::test]
async fn times_slept_through_make_one_run_and_one_from_before_yesterday_makes_none() {
    let stage = stage(vec![one_job()]).await;
    let hourly = stage.save(stage.hourly()).await;
    let monday = stage
        .save(ScheduleInput {
            when: ScheduleWhen::At {
                hour: 9,
                minute: 0,
                days: vec![0],
            },
            ..stage.hourly()
        })
        .await;
    // Tuesday, 09:30: the hourly one missed 25 times, the weekly one was due 24.5 hours ago.
    stage.at(START + 25 * HOUR + 30 * MINUTE);
    stage.look().await;
    stage.message(0).await;
    let row = stage.read(&hourly).await;
    assert_eq!(row.last.expect("a run").due_at, START + 25 * HOUR);
    assert_eq!(
        row.next_at,
        Some(START + 26 * HOUR + 30 * MINUTE),
        "an hour after it really started"
    );
    let row = stage.read(&monday).await;
    assert_eq!(
        row.skipped,
        Some(ScheduleSkip {
            at: START + HOUR,
            why: ScheduleSkipReason::Missed
        })
    );
    assert_eq!(
        (row.last, row.next_at),
        (None, Some(START + HOUR + 7 * 24 * HOUR))
    );
    // Nothing more comes of either, however often it looks.
    for _ in 0..3 {
        stage.look().await;
    }
    assert_eq!(stage.made().await.len(), 1);
    stage.down().await;
}

#[tokio::test]
async fn a_time_less_than_a_day_old_still_counts() {
    let stage = stage(vec![one_job()]).await;
    let id = stage
        .save(ScheduleInput {
            when: ScheduleWhen::At {
                hour: 9,
                minute: 0,
                days: vec![0],
            },
            ..stage.hourly()
        })
        .await;
    stage.at(START + 25 * HOUR);
    stage.look().await;
    stage.message(0).await;
    assert_eq!(
        stage.read(&id).await.last.expect("a run").due_at,
        START + HOUR
    );
    stage.down().await;
}

#[tokio::test]
async fn a_time_that_comes_while_the_last_run_works_is_left_out() {
    let stage = stage(vec![one_job(), one_job()]).await;
    let id = stage.save(stage.hourly()).await;
    stage.at(START + HOUR);
    stage.look().await;
    let (turn, _) = stage.message(0).await;
    stage.at(START + 2 * HOUR);
    stage.look().await;
    let row = stage.read(&id).await;
    assert_eq!(
        row.skipped,
        Some(ScheduleSkip {
            at: START + 2 * HOUR,
            why: ScheduleSkipReason::Busy
        })
    );
    assert_eq!(row.last.expect("a run").state, ScheduleRunState::Working);
    assert_eq!(
        stage.agents[0].commands().len(),
        1,
        "nothing reached the one that works"
    );
    assert_eq!(stage.made().await.len(), 1);
    // The time it left out does not come back when the run ends.
    stage.at(START + 2 * HOUR + MINUTE);
    stage.end(0, &turn, StopReason::EndTurn);
    stage.until(&id, ScheduleRunState::Done).await;
    assert_eq!(stage.made().await.len(), 1);
    stage.at(START + 3 * HOUR);
    stage.look().await;
    stage.message(1).await;
    assert_eq!(stage.read(&id).await.skipped, None);
    stage.down().await;
}

#[tokio::test]
async fn three_work_at_once_and_the_longest_due_goes_first() {
    let stage = stage(vec![one_job(), one_job(), one_job(), one_job(), one_job()]).await;
    let mut ids = Vec::new();
    for minute in 0..5 {
        stage.at(START + minute * MINUTE);
        ids.push(
            stage
                .save(ScheduleInput {
                    name: format!("Job {minute}"),
                    ..stage.hourly()
                })
                .await,
        );
    }
    stage.at(START + HOUR + 10 * MINUTE);
    stage.look().await;
    let mut turns = Vec::new();
    for agent in 0..3 {
        let (turn, words) = stage.message(agent).await;
        assert!(words.contains(&format!("\"Job {agent}\"")), "{words}");
        turns.push(turn);
    }
    for (at, id) in ids.iter().enumerate() {
        let row = stage.read(id).await;
        assert_eq!(row.last.is_some(), at < 3, "{at}");
        assert_eq!(row.waiting, (at >= 3).then_some(ScheduleWait::Others));
    }
    stage.look().await;
    assert_eq!(stage.made().await.len(), 3);

    // One of them asks the person something: its place is free, and the next one goes.
    stage.agents[1].emit(asks("write"));
    stage.until(&ids[1], ScheduleRunState::NeedsYou).await;
    let (_, words) = stage.message(3).await;
    assert!(words.contains("\"Job 3\""), "{words}");
    let row = stage.read(&ids[4]).await;
    assert_eq!((row.last, row.waiting), (None, Some(ScheduleWait::Others)));
    // Another ends.
    stage.end(0, &turns[0], StopReason::EndTurn);
    stage.until(&ids[0], ScheduleRunState::Done).await;
    stage.message(4).await;
    let row = stage.read(&ids[4]).await;
    assert_eq!(row.waiting, None);
    assert_eq!(row.last.expect("a run").due_at, START + HOUR + 4 * MINUTE);
    stage.down().await;
}

#[tokio::test]
async fn it_waits_for_a_place_when_every_agent_works() {
    let (drivers, agents, starts) = cast(vec![one_job(), one_job()]);
    let limits = ManagerLimits {
        max_live_agents: 1,
        ..ManagerLimits::STANDARD
    };
    let rig = with_limits(limits, || {
        rig_with(drivers, WriterConfig::STANDARD, Knobs::STANDARD)
    });
    let stage = set(rig, agents, starts).await;
    let id = stage.save(stage.hourly()).await;
    let mine = stage.first.clone();
    stage
        .manager()
        .send(&mine, "Something of mine.".into())
        .await
        .expect("send");
    let (turn, _) = stage.message(0).await;
    stage.at(START + HOUR);
    stage.look().await;
    let row = stage.read(&id).await;
    assert_eq!((row.last, row.waiting), (None, Some(ScheduleWait::Others)));
    let refused = stage
        .manager()
        .schedule_run(&id, Autonomy::FullAuto)
        .await
        .expect_err("no place");
    assert!(refused.to_string().contains("As many agents work"));
    // It idles: its place is free, as for any other chat.
    stage.end(0, &turn, StopReason::EndTurn);
    status(&stage.rig, &mine, SessionStatus::Ready).await;
    stage.until(&id, ScheduleRunState::Working).await;
    stage.message(1).await;
    stage.down().await;
}

#[tokio::test]
async fn nothing_starts_while_ghost_closes_and_its_time_stays_due() {
    let stage = stage(vec![one_job()]).await;
    let id = stage.save(stage.hourly()).await;
    stage.at(START + HOUR);
    let closing = stage.manager().close_gate().expect("the gate was open");
    let again = stage.look().await;
    assert!(again.is_some(), "it looks again");
    let row = stage.read(&id).await;
    assert_eq!((row.last, row.next_at), (None, Some(START + HOUR)));
    assert!(matches!(
        stage.manager().schedule_run(&id, Autonomy::FullAuto).await,
        Err(SessionError::Closing)
    ));
    assert!(stage.made().await.is_empty());
    assert!(
        !stage
            .manager()
            .unfinished()
            .await
            .iter()
            .any(|work| work.name.as_deref() == Some("Triage")),
        "closing waits for no schedule"
    );
    drop(closing);
    stage.look().await;
    stage.message(0).await;
    stage.down().await;
}

#[tokio::test]
async fn an_agent_that_is_gone_switches_its_schedule_off_once_that_is_sure() {
    let missing = || Availability::Missing {
        reason: "Not found.".into(),
    };
    let ready = || Availability::Ready {
        version: Some("1.0.0".into()),
        path: "built in".into(),
    };
    // Gone by the last look, but not by a fresh one: it was only not found yet.
    let mut here = stage(vec![one_job()]).await;
    let id = here.save(here.hourly()).await;
    here.at(START + HOUR);
    here.agent_is(FixedAgent::new(mock(), missing(), Some(launch())).with_detected(ready()));
    here.look().await;
    here.message(0).await;
    assert!(here.read(&id).await.enabled);
    here.down().await;

    // Still being looked for: it waits, and looks again soon.
    let mut soon = stage(vec![]).await;
    let id = soon.save(soon.hourly()).await;
    soon.at(START + HOUR);
    soon.agent_is(FixedAgent::new(
        mock(),
        Availability::Checking,
        Some(launch()),
    ));
    assert!(soon.look().await.expect("again") <= Duration::from_secs(2));
    let row = soon.read(&id).await;
    assert!(row.enabled && row.last.is_none());
    soon.down().await;

    let mut gone = stage(vec![]).await;
    let id = gone.save(gone.hourly()).await;
    let mut changes = gone.manager().schedule_changes();
    gone.at(START + HOUR);
    gone.agent_is(FixedAgent::new(mock(), missing(), None));
    gone.look().await;
    let row = gone.read(&id).await;
    let stopped = row.stopped.expect("stopped");
    assert_eq!(stopped.why, ScheduleStopReason::Agent);
    let name = gone.manager().agent_name("mock");
    assert_eq!(
        stopped.text,
        format!("{name} is not on this computer any more.")
    );
    assert!(!row.enabled && row.next_at.is_none() && row.last.is_none());
    gone.look().await;
    let mut said = Vec::new();
    while let Ok(change) = changes.try_recv() {
        said.extend(change.stopped);
    }
    assert_eq!(said.len(), 1, "said once: {said:?}");
    // Nobody can switch it on, or run it, without another agent.
    for refused in [
        gone.manager()
            .schedule_enable(&id, true, Autonomy::FullAuto)
            .await
            .expect_err("no agent"),
        gone.manager()
            .schedule_run(&id, Autonomy::FullAuto)
            .await
            .map(|_| ())
            .expect_err("no agent"),
    ] {
        assert!(refused.to_string().contains("choose another agent"));
    }
    assert!(gone.made().await.is_empty());
    gone.down().await;
}

#[tokio::test]
async fn a_project_or_folder_that_is_gone_switches_its_schedule_off() {
    for (table, text) in [
        ("projects", "Its project is no longer in Ghost."),
        ("project_folders", "Its folder is no longer in the project."),
    ] {
        let stage = stage(vec![one_job()]).await;
        let id = stage.save(stage.hourly()).await;
        stage.sql(&format!("UPDATE {table} SET deleted=1"));
        // At once, not only when it is due.
        stage.look().await;
        let row = stage.read(&id).await;
        let stopped = row.stopped.expect("stopped");
        assert_eq!(
            (stopped.why, stopped.text.as_str(), stopped.unseen),
            (ScheduleStopReason::Project, text, true)
        );
        assert!(!row.enabled);
        stage.at(START + HOUR);
        stage.look().await;
        assert!(stage.starts().is_empty());
        let refused = stage
            .manager()
            .schedule_enable(&id, true, Autonomy::FullAuto)
            .await
            .expect_err("no place");
        assert_eq!(
            refused.to_string(),
            format!("{text} Edit it and choose where it works.")
        );
        // Back again, a change switches it on.
        stage.sql(&format!("UPDATE {table} SET deleted=0"));
        stage
            .save(ScheduleInput {
                id: Some(id.clone()),
                ..stage.hourly()
            })
            .await;
        let row = stage.read(&id).await;
        assert!(row.enabled && row.stopped.is_none());
        assert_eq!(row.next_at, Some(START + 2 * HOUR));
        stage.down().await;
    }
}

#[tokio::test]
async fn three_failures_switch_a_schedule_off_and_ghost_says_so_once() {
    // The first run works and then goes wrong; after it no agent starts any more.
    let stage = stage(vec![one_job()]).await;
    let id = stage.save(stage.hourly()).await;
    let mut changes = stage.manager().schedule_changes();
    stage.at(START + HOUR);
    stage.look().await;
    let (turn, _) = stage.message(0).await;
    stage.end(0, &turn, StopReason::Error);
    let first = stage.until(&id, ScheduleRunState::Failed).await;
    assert_eq!(first.error.as_deref(), Some("The disk is full."));
    assert!(first.chat_id.is_some(), "a press opens it");
    for hour in 2..=3 {
        assert!(stage.read(&id).await.enabled);
        stage.at(START + hour * HOUR);
        stage.look().await;
        let run = stage.until(&id, ScheduleRunState::Failed).await;
        assert_eq!(run.due_at, START + hour * HOUR);
        assert_eq!(run.error.as_deref(), Some(NO_AGENT));
    }
    let row = stage.read(&id).await;
    let text = format!("Its last 3 runs failed. The last one: {NO_AGENT}");
    assert_eq!(row.stopped.expect("stopped").text, text);
    assert!(!row.enabled && row.next_at.is_none());
    for hour in 4..7 {
        stage.at(START + hour * HOUR);
        stage.look().await;
    }
    assert_eq!(stage.made().await.len(), 3, "nothing starts any more");
    let mut said = Vec::new();
    while let Ok(change) = changes.try_recv() {
        said.extend(change.stopped);
    }
    assert_eq!(said.len(), 1);
    assert_eq!(
        (said[0].name.as_str(), said[0].text.as_str()),
        ("Triage", &*text)
    );
    assert_eq!(said[0].chat_id, row.last.expect("a run").chat_id);
    stage.manager().schedules_seen(None).await.expect("seen");
    assert!(!stage.read(&id).await.stopped.expect("stopped").unseen);
    // The person switches it on again: it starts with its next time, not with what it missed.
    stage
        .manager()
        .schedule_enable(&id, true, Autonomy::FullAuto)
        .await
        .expect("on");
    let row = stage.read(&id).await;
    assert!(row.stopped.is_none());
    assert_eq!(row.next_at, Some(START + 7 * HOUR));
    stage.down().await;
}

#[tokio::test]
async fn a_run_that_failed_and_is_sent_on_goes_on_as_the_same_run() {
    // No agent starts at first. Then the person looks after that, and presses Try again.
    let (drivers, _, starts) = cast(vec![]);
    let rig = rig_with(drivers.clone(), WriterConfig::STANDARD, Knobs::STANDARD);
    let (agent, handle) = ScriptedDriver::new(one_job());
    let stage = set(rig, vec![handle], starts).await;
    let id = stage.save(stage.hourly()).await;
    stage.at(START + HOUR);
    stage.look().await;
    let failed = stage.until(&id, ScheduleRunState::Failed).await;
    lock(&drivers.queue).push_back(agent);
    let chat = failed.chat_id.clone().expect("its chat");
    stage
        .manager()
        .start(&chat, false)
        .await
        .expect("try again");
    let (turn, _) = stage.message(0).await;
    let run = stage.until(&id, ScheduleRunState::Working).await;
    assert_eq!((&run.id, run.error), (&failed.id, None));
    stage.end(0, &turn, StopReason::EndTurn);
    let run = stage.until(&id, ScheduleRunState::Done).await;
    assert_eq!(run.id, failed.id);
    stage.down().await;
}

#[tokio::test]
async fn in_the_same_chat_a_run_waits_its_turn_and_interrupts_nobody() {
    let stage = stage(vec![takes(&[
        CommandMatch::Prompt,
        CommandMatch::Prompt,
        CommandMatch::Prompt,
    ])])
    .await;
    let id = stage.save(stage.in_one_chat()).await;
    stage.at(START + HOUR);
    stage.look().await;
    let (turn, _) = stage.message(0).await;
    stage.end(0, &turn, StopReason::EndTurn);
    let first = stage.until(&id, ScheduleRunState::Done).await;
    let chat = first.chat_id.expect("its chat");
    assert_eq!(stage.read(&id).await.chat, ScheduleChat::Same);
    // The person goes on in it, and the next time comes meanwhile.
    stage
        .manager()
        .send(&chat, "What did you find?".into())
        .await
        .expect("send");
    let (turn, words) = stage.message(0).await;
    assert_eq!(words, "What did you find?");
    stage.at(START + 2 * HOUR);
    stage.look().await;
    let run = stage.read(&id).await.last.expect("a run");
    assert_eq!(run.state, ScheduleRunState::Queued);
    assert_eq!(run.chat_id.as_deref(), Some(chat.as_str()));
    assert_eq!(
        stage.agents[0].commands().len(),
        2,
        "it was not interrupted"
    );
    // Still waiting when the one after it comes: one message waits there, never two.
    stage.at(START + 3 * HOUR);
    stage.look().await;
    let row = stage.read(&id).await;
    assert_eq!(row.skipped.expect("left out").why, ScheduleSkipReason::Busy);
    stage.end(0, &turn, StopReason::EndTurn);
    let (turn, words) = stage.message(0).await;
    assert!(words.starts_with("Look at the new issues."));
    stage.end(0, &turn, StopReason::EndTurn);
    let last = stage.until(&id, ScheduleRunState::Done).await;
    assert_eq!(last.id, run.id);
    assert_eq!(stage.made().await.len(), 1);
    stage.down().await;
}

#[tokio::test]
async fn more_access_given_in_the_chat_is_not_there_for_the_next_run() {
    // The order is the proof: the access goes back before the message goes.
    let stage = stage(vec![takes(&[
        CommandMatch::Prompt,
        CommandMatch::SetAutonomy,
        CommandMatch::Prompt,
        CommandMatch::SetAutonomy,
        CommandMatch::Prompt,
    ])])
    .await;
    let id = stage.save(stage.in_one_chat()).await;
    stage.at(START + HOUR);
    stage.look().await;
    let (turn, _) = stage.message(0).await;
    stage.end(0, &turn, StopReason::EndTurn);
    let first = stage.until(&id, ScheduleRunState::Done).await;
    let chat = first.chat_id.clone().expect("its chat");
    stage
        .manager()
        .set_autonomy(&chat, Autonomy::FullAuto)
        .await
        .expect("the person may");
    stage
        .manager()
        .send(&chat, "Go ahead.".into())
        .await
        .expect("send");
    let (turn, _) = stage.message(0).await;
    // While that work goes on with full access, the run cannot go: not even into the queue.
    stage.at(START + 2 * HOUR);
    stage.look().await;
    let row = stage.read(&id).await;
    assert_eq!(row.waiting, Some(ScheduleWait::Chat));
    assert_eq!(row.last.expect("a run").id, first.id);
    assert_eq!(row.next_at, Some(START + 2 * HOUR), "and stays due");
    let refused = stage
        .manager()
        .schedule_run(&id, Autonomy::FullAuto)
        .await
        .expect_err("busy with more access");
    assert!(refused.to_string().contains("more access"));

    stage.end(0, &turn, StopReason::EndTurn);
    status(&stage.rig, &chat, SessionStatus::Ready).await;
    stage.until(&id, ScheduleRunState::Working).await;
    stage.message(0).await;
    let levels: Vec<Autonomy> = stage.agents[0]
        .commands()
        .into_iter()
        .filter_map(|command| match command {
            LoggedCommand::SetAutonomy { autonomy } => Some(autonomy),
            _ => None,
        })
        .collect();
    assert_eq!(levels, [Autonomy::FullAuto, Autonomy::Ask]);
    assert_eq!(stage.read(&id).await.waiting, None);
    stage.down().await;
}

#[tokio::test]
async fn less_access_given_in_the_chat_stays() {
    let stage = stage(vec![takes(&[
        CommandMatch::Prompt,
        CommandMatch::SetAutonomy,
        CommandMatch::Prompt,
    ])])
    .await;
    let id = stage
        .save(ScheduleInput {
            access: Some(Autonomy::AutoEdit),
            ..stage.in_one_chat()
        })
        .await;
    stage.at(START + HOUR);
    stage.look().await;
    let (turn, _) = stage.message(0).await;
    stage.end(0, &turn, StopReason::EndTurn);
    let first = stage.until(&id, ScheduleRunState::Done).await;
    stage
        .manager()
        .set_autonomy(&first.chat_id.expect("its chat"), Autonomy::Ask)
        .await
        .expect("the person may");
    stage.at(START + 2 * HOUR);
    stage.look().await;
    stage.message(0).await;
    stage.down().await;
}

#[tokio::test]
async fn a_chat_that_was_put_away_is_left_and_another_begins() {
    let stage = stage(vec![one_job(), one_job()]).await;
    let id = stage.save(stage.in_one_chat()).await;
    stage.at(START + HOUR);
    stage.look().await;
    let (turn, _) = stage.message(0).await;
    stage.end(0, &turn, StopReason::EndTurn);
    let first = stage.until(&id, ScheduleRunState::Done).await;
    stage
        .manager()
        .chat_archive(first.chat_id.as_deref().expect("its chat"), true)
        .await
        .expect("archive");
    stage.at(START + 2 * HOUR);
    stage.look().await;
    stage.message(1).await;
    let second = stage.read(&id).await.last.expect("a run");
    assert_ne!(second.chat_id, first.chat_id);
    assert_eq!(stage.made().await.len(), 1);
    stage.down().await;
}

#[tokio::test]
async fn in_a_worktree_of_its_own_or_not_at_all() {
    let (drivers, agents, starts) = cast(vec![one_job()]);
    let mut rig = rig_with(drivers, WriterConfig::STANDARD, Knobs::STANDARD);
    super::worktree_guards::enable_worktree_fixture(&mut rig).await;
    let stage = set(rig, agents, starts).await;
    let id = stage
        .save(ScheduleInput {
            worktree: true,
            ..stage.hourly()
        })
        .await;
    let preview = stage
        .manager()
        .schedule_preview(
            Some(&id),
            &ScheduleWhen::Every { minutes: 60 },
            Some(&stage.folder),
            Some("mock"),
        )
        .await
        .expect("preview");
    assert!(preview.git);
    assert!(preview.rests, "24 times a day are more than there may be");
    assert_eq!(preview.next_at, Some(START + HOUR));
    stage.at(START + HOUR);
    stage.look().await;
    let (_, words) = stage.message(0).await;
    assert!(
        words.ends_with("nothing is installed there yet: install what the work needs."),
        "{words}"
    );
    let folder = &stage.starts()[0].folder;
    assert_ne!(
        folder.canonicalize().expect("a worktree"),
        stage.rig.folder.canonicalize().expect("the folder")
    );
    stage.down().await;

    // No Git here: it fails, and never works in the project's own folder instead.
    let stage = stage_without_git().await;
    let id = stage
        .save(ScheduleInput {
            worktree: true,
            ..stage.hourly()
        })
        .await;
    stage.at(START + HOUR);
    stage.look().await;
    let run = stage.read(&id).await.last.expect("a run");
    assert_eq!(run.state, ScheduleRunState::Failed);
    assert!(run.error.is_some() && run.chat_id.is_none());
    assert!(stage.starts().is_empty() && stage.made().await.is_empty());
    stage.down().await;
}

async fn stage_without_git() -> Stage {
    stage(vec![one_job()]).await
}

#[tokio::test]
async fn one_run_by_hand_starts_now_within_the_same_limits() {
    let stage = stage(vec![one_job(), one_job(), one_job(), one_job()]).await;
    let id = stage.save(stage.hourly()).await;
    let manager = stage.manager();
    let chat = manager
        .schedule_run(&id, Autonomy::FullAuto)
        .await
        .expect("now");
    let (turn, _) = stage.message(0).await;
    let row = stage.read(&id).await;
    let run = row.last.expect("a run");
    assert_eq!((run.by_hand, run.chat_id), (true, Some(chat)));
    assert_eq!(row.next_at, Some(START + HOUR), "its own times stay");
    let refused = |result: Result<String, SessionError>| result.expect_err("refused").to_string();
    assert_eq!(
        refused(manager.schedule_run(&id, Autonomy::FullAuto).await),
        "Its last run has not ended yet."
    );
    stage.end(0, &turn, StopReason::EndTurn);
    stage.until(&id, ScheduleRunState::Done).await;
    // Switched off, it still runs when the person asks for it.
    manager
        .schedule_enable(&id, false, Autonomy::FullAuto)
        .await
        .expect("off");
    manager
        .schedule_run(&id, Autonomy::FullAuto)
        .await
        .expect("now");
    // Three work: no more, by hand either.
    let mut others = Vec::new();
    for _ in 0..3 {
        others.push(stage.save(stage.hourly()).await);
    }
    for id in &others[..2] {
        manager
            .schedule_run(id, Autonomy::FullAuto)
            .await
            .expect("now");
    }
    assert_eq!(
        refused(manager.schedule_run(&others[2], Autonomy::FullAuto).await),
        "3 schedules work already, which is the most at a time. Run it when one is done."
    );
    assert_eq!(stage.made().await.len(), 4);
    stage.down().await;
}

#[tokio::test]
async fn nobody_gives_a_schedule_more_than_they_have() {
    let stage = stage(vec![]).await;
    let manager = stage.manager();
    let input = |access| ScheduleInput {
        access,
        ..stage.hourly()
    };
    let refused = manager
        .schedule_save(input(Some(Autonomy::AutoEdit)), Autonomy::Ask)
        .await
        .expect_err("more than its own");
    assert!(refused.to_string().contains("more access than you may"));
    assert!(stage.list().await.is_empty());
    let id = stage.save(input(Some(Autonomy::AutoEdit))).await;
    manager
        .schedule_enable(&id, false, Autonomy::Ask)
        .await
        .expect("anybody may switch one off");
    for refused in [
        manager
            .schedule_enable(&id, true, Autonomy::Ask)
            .await
            .expect_err("switching on"),
        manager
            .schedule_run(&id, Autonomy::Ask)
            .await
            .map(|_| ())
            .expect_err("running"),
    ] {
        assert!(refused.to_string().contains("more access than you may"));
    }
    let row = stage.read(&id).await;
    assert!(!row.enabled && row.last.is_none());

    // Said nothing about: what new chats start with, but full access only where it is chosen, and
    // never more than whoever asks has.
    for (usual, most, access) in [
        (Autonomy::FullAuto, Autonomy::FullAuto, Autonomy::AutoEdit),
        (Autonomy::AutoEdit, Autonomy::FullAuto, Autonomy::AutoEdit),
        (Autonomy::Ask, Autonomy::FullAuto, Autonomy::Ask),
        (Autonomy::FullAuto, Autonomy::Ask, Autonomy::Ask),
    ] {
        manager.set_new_chat_defaults(NewChatDefaults {
            autonomy_chosen: true,
            speed: None,
            autonomy: usual,
            agent: None,
            model: None,
            effort: None,
        });
        let id = manager
            .schedule_save(input(None), most)
            .await
            .expect("saved");
        assert_eq!(stage.read(&id).await.access, access, "{usual:?} {most:?}");
    }
    let id = stage.save(input(Some(Autonomy::FullAuto))).await;
    assert_eq!(stage.read(&id).await.access, Autonomy::FullAuto);
    stage.down().await;
}

#[tokio::test]
async fn what_cannot_work_is_refused_when_it_is_written() {
    let mut stage = stage(vec![]).await;
    let with = |change: &dyn Fn(&mut ScheduleInput)| {
        let mut input = stage.hourly();
        change(&mut input);
        input
    };
    for (input, why) in [
        (
            with(&|input| input.message = " \n".into()),
            "Say what it does.",
        ),
        (
            with(&|input| input.message = "a".repeat(limits::MESSAGE_BYTES + 1)),
            "The message is longer than 32 KB.",
        ),
        (
            with(&|input| input.name = "a".repeat(81)),
            "at most 80 characters",
        ),
        (
            with(&|input| input.folder_id = None),
            "Choose the project it works in.",
        ),
        (
            with(&|input| input.folder_id = Some("nowhere".into())),
            "no longer in Ghost",
        ),
        (with(&|input| input.agent_id = "nobody".into()), "nobody"),
        (
            with(&|input| input.when = ScheduleWhen::Every { minutes: 14 }),
            "at least 15 minutes",
        ),
        (
            with(&|input| input.id = Some("nowhere".into())),
            "no longer here",
        ),
    ] {
        let refused = stage.refused(input).await;
        assert!(refused.contains(why), "{refused}");
    }
    assert!(stage.list().await.is_empty());
    let input = stage.hourly();
    stage.agent_is(FixedAgent::new(
        mock(),
        Availability::Missing {
            reason: "Not found.".into(),
        },
        None,
    ));
    assert!(
        stage
            .refused(input)
            .await
            .contains("is not on this computer. Choose another agent.")
    );
    stage.down().await;
}

fn choice(value: &str) -> ConfigChoice {
    ConfigChoice {
        value: value.into(),
        name: value.to_uppercase(),
        description: None,
        group: None,
    }
}

#[tokio::test]
async fn a_model_is_the_chosen_one_or_the_run_fails() {
    let models = Step::Emit(DriverEvent::Options(vec![ConfigOption {
        note: None,
        unavailable: None,
        id: "model".into(),
        name: "Model".into(),
        description: None,
        category: ConfigCategory::Model,
        kind: ConfigKind::Select {
            current: "small".into(),
            choices: vec![choice("small"), choice("large")],
        },
        pending: None,
    }]));
    let mut lists = one_job();
    lists.insert(0, Step::Spawn(launch()));
    lists.insert(2, models);
    let stage = stage(vec![lists, one_job()]).await;
    // Nothing is known of its models yet: the choice is taken, and asked for at the first start.
    let id = stage
        .save(ScheduleInput {
            model: Some("large".into()),
            effort: Some("high".into()),
            ..stage.hourly()
        })
        .await;
    stage.at(START + HOUR);
    stage.look().await;
    let (turn, _) = stage.message(0).await;
    let started = &stage.starts()[0];
    let chosen = |value: &str| {
        Some(ConfigValue::Choice {
            value: value.into(),
        })
    };
    assert_eq!(
        (&started.model, &started.effort),
        (&chosen("large"), &chosen("high"))
    );
    stage.end(0, &turn, StopReason::EndTurn);
    stage.until(&id, ScheduleRunState::Done).await;
    eventually("the agent lists its models", || {
        !stage.manager().reported_models("mock").is_empty()
    })
    .await;
    // Now they are known, and one it does not have is refused at once.
    let gone = ScheduleInput {
        model: Some("huge".into()),
        ..stage.hourly()
    };
    let refused = stage.refused(gone).await;
    assert!(
        refused.contains("does not offer the model huge"),
        "{refused}"
    );
    // One it had, and has no more: the run fails, nothing is sent, and no empty chat stays.
    stage.sql("UPDATE schedules SET model='huge',effort=NULL");
    stage.at(START + 2 * HOUR);
    stage.look().await;
    let run = stage.read(&id).await.last.expect("a run");
    assert_eq!(run.state, ScheduleRunState::Failed);
    let error = run.error.expect("why");
    assert!(
        error.contains("could not be set to the model huge"),
        "{error}"
    );
    assert_eq!(run.chat_id, None);
    assert_eq!(stage.starts().len(), 1);
    assert_eq!(stage.made().await.len(), 1);
    stage.down().await;
}

#[tokio::test]
async fn one_deleted_or_switched_off_leaves_what_works_and_takes_back_what_waits() {
    let stage = stage(vec![
        one_job(),
        takes(&[CommandMatch::Prompt, CommandMatch::Prompt]),
    ])
    .await;
    let manager = stage.manager();
    // Deleted while it works: the chat goes on, and its end is nobody's business.
    let id = stage.save(stage.hourly()).await;
    stage.at(START + HOUR);
    stage.look().await;
    let (turn, _) = stage.message(0).await;
    manager.schedule_delete(&id).await.expect("delete");
    assert!(stage.list().await.is_empty());
    assert_eq!(stage.agents[0].commands().len(), 1, "nothing stopped it");
    stage.end(0, &turn, StopReason::EndTurn);
    stage.look().await;
    assert_eq!(stage.made().await.len(), 1);

    // Its message waits in a chat that is busy: switched off, then deleted.
    let id = stage.save(stage.in_one_chat()).await;
    manager
        .schedule_run(&id, Autonomy::FullAuto)
        .await
        .expect("now");
    let (turn, _) = stage.message(1).await;
    stage.end(1, &turn, StopReason::EndTurn);
    let chat = stage
        .until(&id, ScheduleRunState::Done)
        .await
        .chat_id
        .expect("its chat");
    manager
        .send(&chat, "Something of mine.".into())
        .await
        .expect("send");
    stage.message(1).await;
    let waiting = || async { stage.rig.store.load_chat(&chat).await.expect("chat").queue };
    stage.at(START + 2 * HOUR);
    stage.look().await;
    assert_eq!(waiting().await.len(), 1);
    manager
        .schedule_enable(&id, false, Autonomy::FullAuto)
        .await
        .expect("off");
    assert!(waiting().await.is_empty(), "taken back");
    let row = stage.read(&id).await;
    assert_eq!(row.last.expect("a run").state, ScheduleRunState::Stopped);
    assert_eq!(row.next_at, None);
    stage.at(START + 5 * HOUR);
    stage.look().await;
    assert!(waiting().await.is_empty(), "off, it does not start");
    manager
        .schedule_enable(&id, true, Autonomy::FullAuto)
        .await
        .expect("on");
    stage.look().await;
    assert!(waiting().await.is_empty(), "nothing is made up for");
    stage.at(START + 6 * HOUR);
    stage.look().await;
    assert_eq!(waiting().await.len(), 1);
    manager.schedule_delete(&id).await.expect("delete");
    assert!(waiting().await.is_empty(), "taken back");
    assert_eq!(stage.agents[1].commands().len(), 2);
    stage.down().await;
}

#[tokio::test]
async fn one_switched_off_or_deleted_while_its_chat_is_made_sends_nothing() {
    for deleted in [false, true] {
        let stage = stage(vec![one_job()]).await;
        let id = stage.save(stage.hourly()).await;
        stage.at(START + HOUR);
        let stored = match stage
            .rig
            .store
            .schedules(Command::List { now: START + HOUR })
            .await
        {
            Ok(Reply::List(list)) => list,
            _ => panic!("a list"),
        };
        let begun = stage
            .rig
            .store
            .schedules(Command::Begin {
                id: id.clone(),
                as_read: Some(stored[0].updated_at),
                due_at: START + HOUR,
                now: START + HOUR,
            })
            .await
            .expect("begin");
        let Reply::Begun(run_id, _) = begun else {
            panic!("begun")
        };
        // What the engine asks right before it sends.
        let wanted = || async {
            stage
                .rig
                .store
                .schedules(Command::Wanted {
                    run_id: run_id.clone(),
                })
                .await
                .expect("asked")
        };
        assert!(matches!(wanted().await, Reply::Done));
        if deleted {
            stage.manager().schedule_delete(&id).await.expect("delete");
        } else {
            stage
                .manager()
                .schedule_enable(&id, false, Autonomy::FullAuto)
                .await
                .expect("off");
        }
        assert!(matches!(wanted().await, Reply::Refused(_)));
        stage.down().await;
    }
}

/// Ends Ghost and opens it again over the same profile, with other agents.
async fn again(stage: Stage, scripts: Vec<Vec<Step>>) -> Stage {
    let (drivers, agents, starts) = cast(scripts);
    let Stage {
        rig,
        clock,
        project,
        folder: folder_id,
        first,
        ..
    } = stage;
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
    let Rig {
        _dir: dir,
        profile,
        folder,
        store,
        manager,
        ..
    } = rig;
    assert!(store.shutdown(Duration::from_secs(5)).await, "all is saved");
    drop(manager);
    drop(store);
    let owner = ProfileOwner::acquire(&profile).expect("owner");
    let (store, _) = Store::open(&profile).expect("store");
    let store = ChatStore::start_with(
        store,
        owner,
        &profile,
        "device".into(),
        Handle::current(),
        WriterConfig::STANDARD,
    )
    .expect("store");
    store.recovered().await;
    let rig = rig_from_store(
        dir,
        profile,
        folder,
        store,
        drivers,
        Knobs::STANDARD,
        mock(),
    );
    rig.manager.shared().schedules.set_clock(clock.clone());
    Stage {
        rig,
        clock,
        agents,
        starts,
        project,
        folder: folder_id,
        first,
    }
}

/// The first look after Ghost started.
async fn first_look(stage: &Stage) {
    stage
        .manager()
        .look_at_schedules(true)
        .await
        .expect("a look");
}

#[tokio::test]
async fn work_ghosts_end_cut_short_is_over_and_the_next_time_comes_as_ever() {
    let before = stage(vec![one_job()]).await;
    let id = before.save(before.hourly()).await;
    before.at(START + HOUR);
    before.look().await;
    before.message(0).await;
    let after = again(before, vec![one_job()]).await;
    first_look(&after).await;
    let row = after.read(&id).await;
    let run = row.last.expect("the run");
    assert_eq!(run.state, ScheduleRunState::Stopped);
    assert_eq!(
        run.error.as_deref(),
        Some("Ghost closed before it was done.")
    );
    assert_eq!(
        row.next_at,
        Some(START + 2 * HOUR),
        "it is not started again"
    );
    assert!(after.starts().is_empty());
    after.at(START + 2 * HOUR);
    after.look().await;
    after.message(0).await;
    after.down().await;
}

#[tokio::test]
async fn a_message_that_waited_when_ghost_closed_goes_after_it() {
    let before = stage(vec![takes(&[CommandMatch::Prompt, CommandMatch::Prompt])]).await;
    let id = before.save(before.in_one_chat()).await;
    before.at(START + HOUR);
    before.look().await;
    let (turn, _) = before.message(0).await;
    before.end(0, &turn, StopReason::EndTurn);
    let chat = before
        .until(&id, ScheduleRunState::Done)
        .await
        .chat_id
        .expect("its chat");
    before
        .manager()
        .send(&chat, "Something of mine.".into())
        .await
        .expect("send");
    before.message(0).await;
    before.at(START + 2 * HOUR);
    before.look().await;
    let waited = before.read(&id).await.last.expect("a run");
    assert_eq!(waited.state, ScheduleRunState::Queued);

    let after = again(before, vec![one_job()]).await;
    let held = after.rig.store.load_chat(&chat).await.expect("chat").queue;
    assert_eq!((held.len(), held[0].held), (1, true), "held, as ever");
    first_look(&after).await;
    after.message(0).await;
    let run = after.read(&id).await.last.expect("a run");
    assert_eq!(run.due_at, START + 2 * HOUR, "the same time, once");
    assert_ne!(run.id, waited.id);
    assert_eq!(run.chat_id.as_deref(), Some(chat.as_str()));
    after.look().await;
    let queue = after.rig.store.load_chat(&chat).await.expect("chat").queue;
    assert!(queue.is_empty(), "and never twice");
    after.down().await;
}

#[tokio::test]
async fn a_run_ghost_closed_on_while_it_was_made_ready_counts_as_failed_and_starts_again() {
    let mut stage = stage(vec![]).await;
    let id = stage.save(stage.hourly()).await;
    stage.at(START + HOUR);
    for crash in 1..=3 {
        let row = stage.read(&id).await;
        assert!(row.enabled);
        let begun = stage
            .rig
            .store
            .schedules(Command::Begin {
                id: id.clone(),
                as_read: Some(row.updated_at),
                due_at: START + HOUR,
                now: START + HOUR,
            })
            .await
            .expect("begin");
        assert!(matches!(begun, Reply::Begun(..)));
        stage = again(stage, vec![]).await;
        // What this very look starts again is held back by the gate, to see what it left.
        let closing = stage.manager().close_gate().expect("open");
        first_look(&stage).await;
        drop(closing);
        let row = stage.read(&id).await;
        let run = row.last.expect("the run");
        assert_eq!(run.state, ScheduleRunState::Failed);
        assert_eq!(
            run.error.as_deref(),
            Some("Ghost closed before it could start.")
        );
        if crash < 3 {
            assert_eq!(row.next_at, Some(START + HOUR), "still due");
        } else {
            assert!(
                !row.enabled,
                "one that takes Ghost down is not tried for ever"
            );
        }
    }
    stage.down().await;
}

#[tokio::test]
async fn a_message_sent_but_not_written_down_is_found_and_never_sent_twice() {
    let before = stage(vec![one_job()]).await;
    let id = before.save(before.hourly()).await;
    before.at(START + HOUR);
    before.look().await;
    before.message(0).await;
    // As if Ghost had ended right after the chat took the message.
    before.sql("UPDATE schedule_runs SET state='starting',prompt_id=NULL");
    before.sql(&format!("UPDATE schedules SET counted_from={START}"));
    let after = again(before, vec![one_job()]).await;
    first_look(&after).await;
    let row = after.read(&id).await;
    let run = row.last.expect("the run");
    assert_eq!(run.state, ScheduleRunState::Stopped);
    assert!(run.chat_id.is_some());
    assert_eq!(row.next_at, Some(START + 2 * HOUR));
    assert!(after.starts().is_empty());
    after.down().await;
}

#[tokio::test]
async fn each_profile_has_its_own_schedules() {
    let one = stage(vec![one_job()]).await;
    let other = stage(vec![one_job()]).await;
    let id = one.save(one.hourly()).await;
    assert!(other.list().await.is_empty());
    assert!(
        other
            .manager()
            .schedule_run(&id, Autonomy::FullAuto)
            .await
            .is_err()
    );
    for stage in [&one, &other] {
        stage.at(START + HOUR);
        stage.look().await;
    }
    one.message(0).await;
    assert!(other.starts().is_empty());
    one.down().await;
    other.down().await;
}

/// The computer's own pace from a moment the test chooses.
struct MovingClock {
    from: AtomicI64,
    since: std::time::Instant,
}

impl Zone for MovingClock {
    fn offset(&self, _at: Millis) -> i64 {
        0
    }
}

impl Clock for MovingClock {
    fn now(&self) -> Millis {
        self.from.load(Ordering::Relaxed)
            + i64::try_from(self.since.elapsed().as_millis()).expect("a short test")
    }
}

/// The engine as it runs: nobody asks it to look.
#[tokio::test]
async fn the_engine_sleeps_until_a_time_comes_and_starts_it() {
    let stage = stage(vec![one_job(), one_job()]).await;
    let clock = Arc::new(MovingClock {
        from: AtomicI64::new(START),
        since: std::time::Instant::now(),
    });
    let manager = stage.manager();
    manager.shared().schedules.set_clock(clock.clone());
    let id = stage.save(stage.hourly()).await;
    manager.run_schedules();
    manager.run_schedules();
    let mut changes = manager.schedule_changes();
    // Two seconds before it is due. A change has the engine look at the clock again.
    clock.from.store(START + HOUR - 2_000, Ordering::Relaxed);
    let other = stage
        .save(ScheduleInput {
            when: ScheduleWhen::Every { minutes: 90 },
            ..stage.hourly()
        })
        .await;
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert!(stage.starts().is_empty(), "not before its time");
    let (turn, _) = stage.message(0).await;
    assert!(clock.now() >= START + HOUR);
    assert_eq!(
        stage.starts().len(),
        1,
        "one engine, however often asked for"
    );
    // Its end is found, and told, without anybody asking.
    while changes.try_recv().is_ok() {}
    stage.end(0, &turn, StopReason::EndTurn);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while stage
        .read(&id)
        .await
        .last
        .is_none_or(|run| run.state != ScheduleRunState::Done)
    {
        assert!(tokio::time::Instant::now() < deadline, "its end is found");
        tokio::time::timeout_at(deadline, changes.changed_or_lagged())
            .await
            .expect("told of a change");
    }
    assert!(stage.read(&other).await.last.is_none());
    stage.down().await;
}

trait Told {
    async fn changed_or_lagged(&mut self);
}

impl Told for tokio::sync::broadcast::Receiver<SchedulesChanged> {
    async fn changed_or_lagged(&mut self) {
        use tokio::sync::broadcast::error::RecvError;
        assert!(!matches!(self.recv().await, Err(RecvError::Closed)));
    }
}
