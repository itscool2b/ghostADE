//! What the Automations page asks for and changes.
//!
//! Every function that starts or changes work takes `most`, the furthest access whoever calls may
//! give: the window passes full access, the person's own; a bot would pass what it was given.
use super::*;
use crate::chatstore::schedules::{Draft, Gone, NOT_HERE};
use ghost_protocol::schedules::{
    Schedule, ScheduleInput, ScheduleList, SchedulePreview, ScheduleRun, ScheduleRunState,
    ScheduleWhen, SchedulesChanged,
};

pub(super) const NO_FOLDER: &str = "Choose the project it works in.";

fn refuse(text: impl Into<String>) -> SessionError {
    SessionError::Organization(text.into())
}

/// Why a schedule whose place is gone cannot go on.
pub(super) fn gone_text(gone: Gone) -> (ScheduleStopReason, &'static str) {
    let text = match gone {
        Gone::Project => "Its project is no longer in Ghost.",
        Gone::Folder => "Its folder is no longer in the project.",
    };
    (ScheduleStopReason::Project, text)
}

fn when_checked(when: &ScheduleWhen) -> Result<ScheduleWhen, SessionError> {
    match when {
        ScheduleWhen::At { hour, minute, days } => {
            if *hour > 23 || *minute > 59 {
                return Err(refuse("Choose a time of the day."));
            }
            let mut days: Vec<u8> = days.iter().copied().filter(|day| *day < 7).collect();
            days.sort_unstable();
            days.dedup();
            if days.is_empty() {
                return Err(refuse("Choose at least one day."));
            }
            Ok(ScheduleWhen::At {
                hour: *hour,
                minute: *minute,
                days,
            })
        }
        ScheduleWhen::Every { minutes } if *minutes < limits::EVERY_LEAST => Err(refuse(format!(
            "Leave at least {} minutes between two runs.",
            limits::EVERY_LEAST
        ))),
        ScheduleWhen::Every { minutes } if *minutes > limits::EVERY_MOST => {
            Err(refuse("Leave at most a week between two runs."))
        }
        ScheduleWhen::Every { minutes } => Ok(ScheduleWhen::Every { minutes: *minutes }),
    }
}

/// The name a schedule was given, else the start of what it does.
fn name_for(name: &str, message: &str) -> Result<String, SessionError> {
    let words = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = words(name);
    if name.chars().count() > limits::NAME_CHARS {
        return Err(refuse(format!(
            "A name has at most {} characters.",
            limits::NAME_CHARS
        )));
    }
    if !name.is_empty() {
        return Ok(name);
    }
    let line = message
        .lines()
        .map(words)
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    let mut cut = String::new();
    for word in line.split(' ') {
        if !cut.is_empty() && cut.chars().count() + word.chars().count() >= 48 {
            break;
        }
        if !cut.is_empty() {
            cut.push(' ');
        }
        cut.push_str(word);
    }
    Ok(cut.chars().take(limits::NAME_CHARS).collect())
}

/// The one of two that asks more often.
fn least(one: Autonomy, other: Autonomy) -> Autonomy {
    if one.covers(other) { other } else { one }
}

/// Whether a schedule comes round more often than it may start in a day.
fn rests(when: &ScheduleWhen) -> bool {
    match when {
        ScheduleWhen::At { .. } => false,
        ScheduleWhen::Every { minutes } => {
            Millis::from(*minutes) * 60_000 * Millis::from(limits::RUNS_A_DAY) < limits::DAY
        }
    }
}

impl SessionManager {
    /// Every schedule as it stands now.
    pub async fn schedules(&self) -> Result<ScheduleList, SessionError> {
        let clock = self.shared().schedules.clock();
        let now = clock.now();
        let stored = self.stored_schedules(now).await?;
        let waits = lock(&self.shared().schedules.waits).clone();
        Ok(ScheduleList {
            schedules: stored
                .into_iter()
                .map(|schedule| self.shown(schedule, &waits, now, &*clock))
                .collect(),
            most: limits::SCHEDULES,
            runs_a_day: limits::RUNS_A_DAY,
            at_once: limits::AT_ONCE,
            without_folder: run::WITHOUT_FOLDER,
        })
    }

    /// Every change to a schedule or to how one of its runs stands. Subscribers read the list again.
    pub fn schedule_changes(&self) -> tokio::sync::broadcast::Receiver<SchedulesChanged> {
        self.deps().store.schedule_changes()
    }

    fn shown(
        &self,
        schedule: Stored,
        waits: &HashMap<String, ScheduleWait>,
        now: Millis,
        zone: &dyn Zone,
    ) -> Schedule {
        let draft = schedule.draft;
        let going = schedule.enabled && schedule.gone.is_none();
        let due = when::due(&draft.when, schedule.counted, now, zone).filter(|_| going);
        let next = due
            .or_else(|| when::next(&draft.when, schedule.counted, now, zone))
            .filter(|_| going)
            .map(|slot| schedule.rests_until.map_or(slot.at, |at| at.max(slot.at)));
        Schedule {
            waiting: due.and_then(|_| waits.get(&schedule.id).copied()),
            last: schedule.run.map(|run| self.shown_run(run)),
            agent_name: self.agent_name(&draft.agent),
            id: schedule.id,
            name: draft.name,
            message: draft.message,
            project_id: schedule.project_id,
            project_name: schedule.project_name,
            folder_id: draft.folder_id,
            folder_name: schedule.folder_name,
            agent_id: draft.agent,
            model: draft.model,
            effort: draft.effort,
            access: draft.access,
            when: draft.when,
            chat: draft.chat,
            worktree: draft.worktree,
            enabled: schedule.enabled,
            next_at: next,
            skipped: schedule.skipped,
            stopped: schedule.stopped,
            created_at: schedule.created_at,
            updated_at: schedule.updated_at,
        }
    }

    fn shown_run(&self, run: Run) -> ScheduleRun {
        let chat = run
            .chat_id
            .as_deref()
            .and_then(|chat| self.shared().state(chat));
        let state = match run.state {
            RunState::Ended(ending) => ending.shown(),
            RunState::Starting => ScheduleRunState::Starting,
            RunState::Open if chat.as_ref().is_some_and(|chat| chat.needs_attention) => {
                ScheduleRunState::NeedsYou
            }
            RunState::Open => match run.queued {
                Some(_)
                    if chat.is_some_and(|chat| chat.status == SessionStatus::Starting)
                        && run.turn.is_none() =>
                {
                    ScheduleRunState::Starting
                }
                Some(_) => ScheduleRunState::Queued,
                None => ScheduleRunState::Working,
            },
        };
        ScheduleRun {
            // Nothing was said in a chat that never took its message.
            chat_id: run
                .chat_id
                .filter(|_| run.prompt_id.is_some() || !state.over()),
            id: run.id,
            due_at: run.due_at,
            started_at: run.started_at,
            ended_at: run.ended_at,
            by_hand: run.by_hand,
            state,
            error: run.error,
        }
    }

    /// What a schedule would do, while it is still being written. `id`: the one being changed.
    pub async fn schedule_preview(
        &self,
        id: Option<&str>,
        when: &ScheduleWhen,
        folder_id: Option<&str>,
        agent_id: Option<&str>,
    ) -> Result<SchedulePreview, SessionError> {
        let when = when_checked(when)?;
        let clock = self.shared().schedules.clock();
        let now = clock.now();
        let own = match id {
            Some(id) => self
                .stored_schedules(now)
                .await?
                .into_iter()
                .find(|schedule| schedule.id == id),
            None => None,
        };
        // Another time counts from now, and so does one that is off: as saving it would have it.
        let counted = own
            .filter(|own| own.enabled && own.draft.when == when)
            .map_or(
                Counted {
                    from: now,
                    day: None,
                },
                |own| own.counted,
            );
        let folder = match folder_id {
            Some(folder_id) => match self
                .schedule_store(Command::Folder {
                    folder_id: folder_id.to_owned(),
                    device: self.deps().device_id.clone(),
                })
                .await?
            {
                Reply::Folder(path) => path,
                _ => return Err(stopped()),
            },
            None => None,
        };
        let git = match folder {
            Some(folder) => tokio::task::spawn_blocking(move || {
                Path::new(&folder).join(".git").symlink_metadata().is_ok()
            })
            .await
            .unwrap_or(false),
            None => false,
        };
        Ok(SchedulePreview {
            next_at: when::next(&when, counted, now, &*clock).map(|slot| slot.at),
            rests: rests(&when),
            git,
            access: agent_id
                .map(|agent| self.access_levels(agent))
                .filter(|levels| !levels.is_empty())
                .unwrap_or_else(|| vec![Autonomy::Ask, Autonomy::AutoEdit, Autonomy::FullAuto]),
        })
    }

    /// The access levels an agent last said it has; none while it has not run here.
    fn access_levels(&self, agent_id: &str) -> Vec<Autonomy> {
        self.agent_catalog(agent_id)
            .map(|catalog| catalog.autonomy_levels)
            .unwrap_or_default()
    }

    /// Makes a schedule, or changes one (`input.id`). Answers its id.
    pub async fn schedule_save(
        &self,
        input: ScheduleInput,
        most: Autonomy,
    ) -> Result<String, SessionError> {
        self.save_schedule(input, most, None).await
    }

    /// A bot can prepare a schedule, but only its owner can turn on unattended runs.
    pub async fn schedule_propose(
        &self,
        input: ScheduleInput,
        project: &str,
    ) -> Result<String, SessionError> {
        self.save_schedule(input, Autonomy::Ask, Some(project.to_owned()))
            .await
    }

    async fn save_schedule(
        &self,
        input: ScheduleInput,
        most: Autonomy,
        paused_in: Option<String>,
    ) -> Result<String, SessionError> {
        let id = input.id.clone();
        let draft = Box::new(self.checked_draft(input, most).await?);
        let now = self.shared().schedules.clock().now();
        let reply = self
            .schedule_store(Command::Save {
                id,
                draft,
                now,
                paused_in,
            })
            .await?;
        self.shared().schedules.nudge();
        match reply {
            Reply::Saved(id) => Ok(id),
            Reply::Refused(why) => Err(refuse(why)),
            _ => Err(stopped()),
        }
    }

    async fn checked_draft(
        &self,
        input: ScheduleInput,
        most: Autonomy,
    ) -> Result<Draft, SessionError> {
        if input.message.trim().is_empty() {
            return Err(refuse("Say what it does."));
        }
        if input.message.len() > limits::MESSAGE_BYTES {
            return Err(refuse(format!(
                "The message is longer than {} KB. Put the detail in a file and name it.",
                limits::MESSAGE_BYTES / 1024
            )));
        }
        let when = when_checked(&input.when)?;
        if input.folder_id.is_none() && (!run::WITHOUT_FOLDER || input.worktree) {
            return Err(refuse(NO_FOLDER));
        }
        let agent = ghost_agents::agent_of(&input.agent_id).to_owned();
        let Some(entry) = self
            .agents(false)
            .await
            .into_iter()
            .find(|entry| ghost_agents::agent_of(&entry.id) == agent)
        else {
            return Err(SessionError::UnknownAgent(input.agent_id));
        };
        if matches!(entry.availability, Availability::Missing { .. }) {
            return Err(refuse(format!(
                "{} is not on this computer. Choose another agent.",
                entry.name
            )));
        }
        // Checked against what the agent last listed; one that has listed nothing here yet says so
        // when it runs.
        let offered = |choices: Vec<ghost_protocol::session::ConfigChoice>, value: &str| {
            choices.is_empty()
                || choices.iter().any(|choice| {
                    choice.value.eq_ignore_ascii_case(value)
                        || choice.name.eq_ignore_ascii_case(value)
                })
        };
        let given = |value: Option<String>| {
            value
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let model = given(input.model);
        if let Some(model) = &model {
            workspace::bounded(model, "Model", 256)?;
            if !offered(self.reported_models(&agent), model) {
                return Err(refuse(format!(
                    "{} does not offer the model {model} here. Choose another.",
                    entry.name
                )));
            }
        }
        let effort = given(input.effort);
        if let Some(effort) = &effort {
            workspace::bounded(effort, "Thinking level", 256)?;
            if !offered(self.reported_thinking(&agent, model.as_deref()), effort) {
                return Err(refuse(format!(
                    "{} does not offer the thinking level {effort} with this model. Choose another.",
                    entry.name
                )));
            }
        }
        // Full access only where it was chosen for this very schedule: what new chats start with
        // is for chats somebody looks at.
        let access = match input.access {
            Some(access) if most.covers(access) => access,
            Some(_) => {
                return Err(refuse(
                    "This schedule would have more access than you may give it.",
                ));
            }
            None => {
                let usual = lock(&self.shared().new_chat_defaults).autonomy;
                least(most, least(usual, Autonomy::AutoEdit))
            }
        };
        let levels = self.access_levels(&agent);
        if !levels.is_empty() && !levels.contains(&access) {
            return Err(refuse(if levels == [Autonomy::FullAuto] {
                format!(
                    "{} always works with full access. Choose Full access, or another agent.",
                    entry.name
                )
            } else {
                format!(
                    "{} does not have this access level. Choose another.",
                    entry.name
                )
            }));
        }
        Ok(Draft {
            name: name_for(&input.name, &input.message)?,
            message: input.message,
            folder_id: input.folder_id,
            agent,
            model,
            effort,
            access,
            when,
            chat: input.chat,
            worktree: input.worktree,
        })
    }

    async fn stored_schedule(&self, id: &str) -> Result<Stored, SessionError> {
        let now = self.shared().schedules.clock().now();
        self.stored_schedules(now)
            .await?
            .into_iter()
            .find(|schedule| schedule.id == id)
            .ok_or_else(|| refuse(NOT_HERE))
    }

    /// Whether `schedule` may start at all, asked by somebody who may give `most` access.
    async fn may_go(&self, schedule: &Stored, most: Autonomy) -> Result<(), SessionError> {
        if !most.covers(schedule.draft.access) {
            return Err(refuse(
                "This schedule has more access than you may give it.",
            ));
        }
        if let Some(gone) = schedule.gone {
            return Err(refuse(format!(
                "{} Edit it and choose where it works.",
                gone_text(gone).1
            )));
        }
        match self.schedule_agent(&schedule.draft.agent, &mut false).await {
            Agent::Gone(text) => Err(refuse(format!("{text} Edit it and choose another agent."))),
            Agent::Here | Agent::Soon => Ok(()),
        }
    }

    /// Switches a schedule on or off. Off, nothing of it starts, and a message that still waits in
    /// a chat's queue is taken back; what works already goes on as any other chat.
    pub async fn schedule_enable(
        &self,
        id: &str,
        enabled: bool,
        most: Autonomy,
    ) -> Result<(), SessionError> {
        self.switch_schedule(id, enabled, most, None).await
    }

    /// Also check the project in the writer, in case the schedule moved since it was listed.
    pub async fn schedule_pause_in(&self, id: &str, project: &str) -> Result<(), SessionError> {
        self.switch_schedule(id, false, Autonomy::Ask, Some(project))
            .await
    }

    async fn switch_schedule(
        &self,
        id: &str,
        enabled: bool,
        most: Autonomy,
        project: Option<&str>,
    ) -> Result<(), SessionError> {
        let schedule = self.stored_schedule(id).await?;
        if project.is_some() && project != schedule.project_id.as_deref() {
            return Err(refuse(NOT_HERE));
        }
        if enabled {
            self.may_go(&schedule, most).await?;
        }
        let reply = self
            .schedule_store(Command::Enable {
                project: project.map(str::to_owned),
                id: id.to_owned(),
                enabled,
                now: self.shared().schedules.clock().now(),
            })
            .await?;
        if let Reply::Refused(why) = reply {
            return Err(refuse(why));
        }
        if !enabled
            && let Some(run) = schedule.run.as_ref().filter(|run| !run.over())
            && self.take_back(&schedule, run).await
        {
            self.end_run(run, Ending::Stopped, None).await?;
        }
        self.shared().schedules.nudge();
        Ok(())
    }

    /// Starts a run now, within the same limits as any other; the schedule's own times stay as
    /// they are. Answers the chat it works in.
    pub async fn schedule_run(&self, id: &str, most: Autonomy) -> Result<String, SessionError> {
        self.run_in(id, most, None).await
    }

    /// A manual start by a bot is bound to one project as well as to its maximum access.
    pub async fn schedule_run_in(
        &self,
        id: &str,
        most: Autonomy,
        project: &str,
    ) -> Result<String, SessionError> {
        self.run_in(id, most, Some(project)).await
    }

    async fn run_in(
        &self,
        id: &str,
        most: Autonomy,
        project: Option<&str>,
    ) -> Result<String, SessionError> {
        self.shared().may_begin()?;
        let _starting = self.shared().schedules.starting.lock().await;
        let now = self.shared().schedules.clock().now();
        // A run that ended a moment ago is over.
        for schedule in self.stored_schedules(now).await? {
            self.settle(&schedule, false).await?;
        }
        let list = self.stored_schedules(now).await?;
        let schedule = list
            .iter()
            .find(|schedule| schedule.id == id)
            .ok_or_else(|| refuse(NOT_HERE))?;
        if project.is_some() && project != schedule.project_id.as_deref() {
            return Err(refuse(NOT_HERE));
        }
        if project.is_some() {
            self.refuse_unattended(&schedule.draft.agent)?;
        }
        self.may_go(schedule, most).await?;
        if schedule.run.as_ref().is_none_or(Run::over)
            && self.runs_working(&list, now) >= limits::AT_ONCE as usize
        {
            return Err(refuse(format!(
                "{} schedules work already, which is the most at a time. Run it when one is done.",
                limits::AT_ONCE
            )));
        }
        let started = self.start_run(schedule, None).await;
        self.shared().schedules.nudge();
        match started? {
            Start::Sent(chat) => Ok(chat),
            Start::Refused(why) => Err(refuse(why)),
            Start::Waits(Some(ScheduleWait::Others)) => Err(refuse(
                "As many agents work as can at the same time. Run it when one is done.",
            )),
            Start::Waits(_) => {
                self.shared().may_begin()?;
                Err(refuse(
                    "Its chat works with more access than this schedule has. Run it when that is done.",
                ))
            }
        }
    }

    /// Deletes a schedule. Its chats stay; a message that still waits for its turn is taken back.
    pub async fn schedule_delete(&self, id: &str) -> Result<(), SessionError> {
        let schedule = self.stored_schedule(id).await?;
        self.schedule_store(Command::Delete { id: id.to_owned() })
            .await?;
        if let Some(run) = schedule.run.as_ref().filter(|run| !run.over()) {
            self.take_back(&schedule, run).await;
        }
        self.shared().schedules.nudge();
        Ok(())
    }

    /// The person has seen that Ghost switched schedules off: the one `id` names, or every one.
    pub async fn schedules_seen(&self, id: Option<&str>) -> Result<(), SessionError> {
        let id = id.map(str::to_owned);
        self.schedule_store(Command::Seen { id }).await.map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_comes_from_what_it_does() {
        assert_eq!(
            name_for("  Morning   triage ", "x").unwrap(),
            "Morning triage"
        );
        assert_eq!(
            name_for("", "\n  Look at the new issues.\nThen label them.").unwrap(),
            "Look at the new issues."
        );
        assert_eq!(
            name_for(
                "",
                "Read every message in the support channel since yesterday and sort them"
            )
            .unwrap(),
            "Read every message in the support channel since"
        );
        let long = "a".repeat(200);
        assert_eq!(name_for("", &long).unwrap().len(), limits::NAME_CHARS);
        assert!(name_for(&long, "x").is_err());
    }

    #[test]
    fn a_time_is_checked_and_put_in_order() {
        let at = |hour, minute, days: &[u8]| ScheduleWhen::At {
            hour,
            minute,
            days: days.to_vec(),
        };
        assert_eq!(
            when_checked(&at(9, 0, &[4, 0, 4, 9])).unwrap(),
            at(9, 0, &[0, 4])
        );
        for wrong in [
            at(24, 0, &[0]),
            at(9, 60, &[0]),
            at(9, 0, &[]),
            at(9, 0, &[7]),
            ScheduleWhen::Every { minutes: 14 },
            ScheduleWhen::Every {
                minutes: 7 * 1440 + 1,
            },
        ] {
            assert!(when_checked(&wrong).is_err(), "{wrong:?}");
        }
        assert!(when_checked(&ScheduleWhen::Every { minutes: 15 }).is_ok());
    }

    #[test]
    fn one_that_would_start_too_often_rests() {
        assert!(rests(&ScheduleWhen::Every { minutes: 15 }));
        assert!(rests(&ScheduleWhen::Every { minutes: 71 }));
        assert!(!rests(&ScheduleWhen::Every { minutes: 72 }));
        assert!(!rests(&ScheduleWhen::At {
            hour: 9,
            minute: 0,
            days: vec![0]
        }));
    }
}
