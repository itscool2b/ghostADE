//! Which turn changed files, and so is checked.
//!
//! Every chat's actor tells what it sees ([`Checks::saw`]) and when it rests ([`Checks::rests`]);
//! both return at once while there is no check on this computer. The engine reads the repository
//! when a turn begins and again when the chat rests after it. Git's answer counts, whatever changed
//! the files: an edit, a command, a commit that was checked out. Where somebody else worked in the
//! folder meanwhile, a difference is the turn's only if the turn edited or ran something itself.
//! Where Git cannot say, the turn's own edits count.
//!
//! How a turn finds the files that decide what the checks run is written down as well, for
//! [`super::known`]: whatever becomes of the turn, what it left is held against that.

use std::collections::HashMap;
use std::sync::Arc;

use ghost_protocol::composer::SteeringState;
use ghost_protocol::{
    GhostEvent, PromptOrigin, PromptState, StopReason, ToolContent, ToolKind, ToolStatus,
};

use super::runs::{Begin, Job};
use super::*;
use crate::gitworkspaces::changed::{Files, Found};

/// What a chat's actor tells the engine.
#[derive(Debug)]
pub(super) enum Event {
    Started {
        chat_id: String,
        turn_id: String,
        prompt_id: Option<String>,
        origin: PromptOrigin,
        at: Instant,
        used: Arc<AtomicBool>,
    },
    Tool {
        chat_id: String,
        tool: Tool,
    },
    /// The person wrote into the turn that runs.
    Wrote(String),
    Ended {
        chat_id: String,
        turn_id: String,
        /// It is worth checking: it came to its end, neither stopped nor failed.
        whole: bool,
        step: u64,
    },
    /// The chat has nothing left to do.
    Rests(String),
}

/// What a tool of the agent said that tells whether it changes files.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Tool {
    id: String,
    kind: Option<ToolKind>,
    done: bool,
    /// The files it names, and whether it showed what it changed in one.
    paths: Vec<String>,
    diff: bool,
}

/// A turn that ended whole can be checked. One that was stopped or failed cannot: its work is not
/// done, and the person knows.
fn whole(stop: StopReason, recovered: bool) -> bool {
    !recovered
        && match stop {
            StopReason::EndTurn
            | StopReason::MaxTokens
            | StopReason::MaxTurnRequests
            | StopReason::Other => true,
            StopReason::Refusal
            | StopReason::Cancelled
            | StopReason::Interrupted
            | StopReason::Error => false,
        }
}

fn changes_files(kind: ToolKind) -> bool {
    matches!(kind, ToolKind::Edit | ToolKind::Delete | ToolKind::Move)
}

/// Whether nobody can say that a tool of this kind leaves the files as they are.
fn may_change_files(kind: ToolKind) -> bool {
    !matches!(
        kind,
        ToolKind::Read
            | ToolKind::Search
            | ToolKind::Think
            | ToolKind::Fetch
            | ToolKind::SwitchMode
    )
}

impl Tool {
    /// `None` for one that says nothing about files.
    fn of(event: &GhostEvent) -> Option<Tool> {
        let (id, kind, status, locations, content) = match event {
            GhostEvent::ToolCall(call) => (
                &call.tool_call_id,
                Some(call.kind),
                Some(call.status),
                Some(&call.locations),
                Some(&call.content),
            ),
            GhostEvent::ToolUpdate(update) if !update.partial => (
                &update.tool_call_id,
                update.kind,
                update.status,
                update.locations.as_ref(),
                update.content.as_ref(),
            ),
            _ => return None,
        };
        let changed: Vec<String> = content
            .into_iter()
            .flatten()
            .filter_map(|content| match content {
                ToolContent::Diff { path, .. } => Some(path.clone()),
                _ => None,
            })
            .collect();
        let tool = Tool {
            id: id.clone(),
            kind,
            done: status == Some(ToolStatus::Completed),
            diff: !changed.is_empty(),
            paths: locations
                .into_iter()
                .flatten()
                .map(|location| location.path.clone())
                .chain(changed)
                .collect(),
        };
        let tells = tool.diff
            || tool.done
            || tool
                .kind
                .is_some_and(|kind| changes_files(kind) || kind == ToolKind::Execute);
        tells.then_some(tool)
    }
}

/// How a turn found its folder's files, where Git can say.
#[derive(Debug, Clone)]
struct Before(Option<Arc<Files>>);

/// The reading that began with a turn: `None` until it is done.
type Reading = watch::Receiver<Option<Before>>;

#[derive(Debug, Clone)]
struct Turn {
    id: String,
    prompt_id: Option<String>,
    origin: PromptOrigin,
    began: Instant,
    before: Reading,
    /// It changed files with its own tools, and one of them before the first reading was done.
    edits: bool,
    early: bool,
    /// It ran commands, which may change files without saying so.
    commands: bool,
    /// Another chat was at work in the folder too.
    shared: bool,
    /// The person wrote into it, so what it does is theirs.
    wrote: bool,
    /// It came to its end, neither stopped nor failed.
    whole: bool,
    step: u64,
}

/// A chat as the engine follows it.
struct Watched {
    here: Arc<Here>,
    turn: Option<Turn>,
    /// A turn that ended and is not looked at yet.
    due: Option<Turn>,
    /// The tools of the turn that change files, with the files they named.
    tools: HashMap<String, Vec<String>>,
}

impl Checks {
    /// An event of a chat, as its actor has just made it. Called for every one of them, so it
    /// returns at once where nothing is checked by itself, and copies no more than it needs.
    pub(crate) fn saw(&self, chat_id: &str, event: &GhostEvent) {
        if !self.any.load(Ordering::Acquire) {
            return;
        }
        let chat_id = || chat_id.to_owned();
        let event = match event {
            GhostEvent::TurnStarted {
                turn_id,
                prompt_id,
                origin,
                ..
            } => {
                self.step(&chat_id());
                // What the turn before it left is checked with this one.
                lock(&self.settling).remove(&chat_id());
                let used = Arc::new(AtomicBool::new(false));
                lock(&self.used).insert(chat_id(), Arc::clone(&used));
                Event::Started {
                    chat_id: chat_id(),
                    turn_id: turn_id.clone(),
                    prompt_id: prompt_id.clone(),
                    origin: origin.unwrap_or_default(),
                    at: Instant::now(),
                    used,
                }
            }
            GhostEvent::TurnEnded {
                turn_id,
                stop_reason,
                recovered,
                ..
            } => {
                lock(&self.used).remove(&chat_id());
                let whole = whole(*stop_reason, *recovered);
                if whole {
                    // Before anybody hears that the turn is over: they ask whether it is checked.
                    lock(&self.settling).insert(chat_id(), turn_id.clone());
                }
                Event::Ended {
                    chat_id: chat_id(),
                    turn_id: turn_id.clone(),
                    whole,
                    step: self.steps(&chat_id()),
                }
            }
            // Only the person's own have no origin.
            GhostEvent::PromptLifecycle {
                state: PromptState::Queued,
                origin: None,
                ..
            } => {
                self.step(&chat_id());
                return;
            }
            GhostEvent::SteeringStatus {
                message_id,
                state: SteeringState::Accepted,
                ..
            } if !PromptOrigin::of_message(message_id).is_ghost() => {
                self.step(&chat_id());
                Event::Wrote(chat_id())
            }
            GhostEvent::ToolCall(_) | GhostEvent::ToolUpdate(_) => {
                let kind = match event {
                    GhostEvent::ToolCall(call) => Some(call.kind),
                    GhostEvent::ToolUpdate(update) => update.kind,
                    _ => None,
                };
                // Here and not behind the queue: a reading that ends now must know it.
                if kind.is_some_and(may_change_files)
                    && let Some(used) = lock(&self.used).get(&chat_id())
                {
                    used.store(true, Ordering::Release);
                }
                match Tool::of(event) {
                    Some(tool) => Event::Tool {
                        chat_id: chat_id(),
                        tool,
                    },
                    None => return,
                }
            }
            _ => return,
        };
        self.pass_on(event);
    }

    /// The chat has nothing left to do: its last turn, and whatever it left running, is over.
    pub(crate) fn rests(&self, chat_id: &str) {
        if self.any.load(Ordering::Acquire) {
            self.pass_on(Event::Rests(chat_id.to_owned()));
        }
    }

    fn pass_on(&self, event: Event) {
        if let Some(events) = lock(&self.events).as_ref() {
            let _ = events.send(event);
        }
    }
}

/// Follows every chat, one event after another. What takes time (Git, a run) goes on beside it.
pub(super) async fn engine(manager: Weak<Inner>, mut events: mpsc::UnboundedReceiver<Event>) {
    let mut chats: HashMap<String, Watched> = HashMap::new();
    while let Some(event) = events.recv().await {
        let Some(inner) = manager.upgrade() else {
            return;
        };
        let manager = SessionManager { inner };
        if manager.shared().is_shutting_down() {
            continue;
        }
        manager.checks_follow(&mut chats, event).await;
    }
}

/// Whether one of `paths` is in the folder; a tool that names none, or names them its own way,
/// works in its folder.
fn inside(paths: &[String], folder: &Path) -> bool {
    paths.is_empty()
        || paths.iter().any(|path| {
            let path = Path::new(path);
            !path.is_absolute() || live::normalize_path(path.to_path_buf()).starts_with(folder)
        })
}

impl SessionManager {
    async fn checks_follow(&self, chats: &mut HashMap<String, Watched>, event: Event) {
        match event {
            Event::Started {
                chat_id,
                turn_id,
                prompt_id,
                origin,
                at,
                used,
            } => {
                let known = chats.remove(&chat_id);
                let here = match self.checks_here(&chat_id).await {
                    Ok(Some(here)) => Arc::new(here),
                    Ok(None) => return,
                    Err(error) => {
                        tracing::debug!(%error, "a turn is not checked: its project cannot be read");
                        return;
                    }
                };
                let mut shared = false;
                for other in chats.values_mut() {
                    if let Some(turn) = &mut other.turn
                        && live::overlap(&other.here.key, &here.key)
                    {
                        turn.shared = true;
                        shared = true;
                    }
                }
                // What the turn before it changed is checked with this one: the chat never rested.
                let carried = known
                    .filter(|known| known.here.key == here.key)
                    .and_then(|known| known.due)
                    .filter(|due| due.whole);
                let before = match &carried {
                    Some(carried) => carried.before.clone(),
                    None => self.read_files(&chat_id, &here, &turn_id, used),
                };
                let mut turn = Turn {
                    id: turn_id,
                    prompt_id,
                    origin,
                    began: at,
                    before,
                    edits: false,
                    early: false,
                    commands: false,
                    shared,
                    wrote: false,
                    whole: false,
                    step: 0,
                };
                if let Some(carried) = carried {
                    turn.began = carried.began;
                    turn.edits = carried.edits;
                    turn.early = carried.early;
                    turn.commands = carried.commands;
                    turn.shared |= carried.shared;
                }
                chats.insert(
                    chat_id,
                    Watched {
                        here,
                        turn: Some(turn),
                        due: None,
                        tools: HashMap::new(),
                    },
                );
            }
            Event::Tool { chat_id, tool } => {
                let Some(watched) = chats.get_mut(&chat_id) else {
                    return;
                };
                if tool.kind == Some(ToolKind::Execute)
                    && let Some(turn) = &mut watched.turn
                {
                    turn.commands = true;
                }
                if tool.diff || tool.kind.is_some_and(changes_files) {
                    let known = watched.tools.entry(tool.id.clone()).or_default();
                    if !tool.paths.is_empty() {
                        *known = tool.paths;
                    }
                }
                if !tool.done {
                    return;
                }
                let Some(paths) = watched.tools.remove(&tool.id) else {
                    return;
                };
                let key = watched.here.key.clone();
                if !self
                    .on_disk(move || inside(&paths, &key))
                    .await
                    .unwrap_or(true)
                {
                    return;
                }
                if let Some(turn) = &mut watched.turn {
                    turn.edits = true;
                    turn.early |= turn.before.borrow().is_none();
                }
                self.checks().files_changed(
                    &watched.here.key,
                    watched.turn.as_ref().map(|turn| turn.began),
                );
            }
            Event::Wrote(chat_id) => {
                if let Some(turn) = chats
                    .get_mut(&chat_id)
                    .and_then(|watched| watched.turn.as_mut())
                {
                    turn.wrote = true;
                }
            }
            Event::Ended {
                chat_id,
                turn_id,
                whole,
                step,
            } => {
                let mut checked = false;
                if let Some(watched) = chats.get_mut(&chat_id)
                    && let Some(mut turn) = watched.turn.take_if(|turn| turn.id == turn_id)
                {
                    turn.step = step;
                    turn.whole = whole;
                    checked = whole && watched.here.automatic();
                    watched.due = Some(turn);
                }
                // Nobody waits for the chat to rest where nothing is checked then.
                if !checked {
                    self.checks().settled(&chat_id, &turn_id);
                }
            }
            Event::Rests(chat_id) => {
                let Some(watched) = chats.get_mut(&chat_id) else {
                    return;
                };
                if watched.turn.is_some() {
                    return;
                }
                if let Some(turn) = watched.due.take() {
                    let manager = self.clone();
                    self.deps().rt.spawn(async move {
                        let turn_id = turn.id.clone();
                        manager.check_turn(chat_id.clone(), turn).await;
                        manager.checks().settled(&chat_id, &turn_id);
                        #[cfg(test)]
                        manager.checks().looked.fetch_add(1, Ordering::SeqCst);
                    });
                }
            }
        }
    }

    /// Reads the folder a turn begins in, beside everything else, and writes down how it finds the
    /// files that decide what the checks run.
    fn read_files(
        &self,
        chat_id: &str,
        here: &Arc<Here>,
        turn_id: &str,
        used: Arc<AtomicBool>,
    ) -> Reading {
        let (done, reading) = watch::channel(None);
        if here.checks.is_empty() {
            return reading;
        }
        let (here, manager) = (Arc::clone(here), self.clone());
        let (chat_id, turn_id) = (chat_id.to_owned(), turn_id.to_owned());
        self.deps().rt.spawn(async move {
            let found = manager.checks_began(&chat_id, &here, &turn_id, &used).await;
            done.send_replace(Some(Before(match found {
                Found::Files(files) => Some(Arc::new(files)),
                Found::NoRepository | Found::Unknown => None,
            })));
            #[cfg(test)]
            manager.checks().read.fetch_add(1, Ordering::SeqCst);
        });
        reading
    }

    /// A turn is over, however it ended. One that changed files is checked; what any other left is
    /// only looked at.
    async fn check_turn(&self, chat_id: String, turn: Turn) {
        let here = match self.checks_here(&chat_id).await {
            Ok(Some(here)) if !here.checks.is_empty() => here,
            _ => return,
        };
        // How it found the files is written down by then.
        let before = self.checks_before(&turn).await;
        if !(turn.whole && here.automatic()) || !self.check_work(chat_id, &here, turn, before).await
        {
            self.checks_settle(&here).await;
        }
    }

    /// Checks what a turn did when it changed files, with what the project's checks are now. Says
    /// whether a run began.
    async fn check_work(
        &self,
        chat_id: String,
        here: &Here,
        turn: Turn,
        before: Option<Before>,
    ) -> bool {
        let changed = self.turn_changed(here, &turn, before).await;
        let answers = self.checks_answered(&chat_id, &turn).await;
        if !changed {
            // The agent has the failure and does nothing about it, so it is the person's again.
            if let Some(mut row) = answers {
                let _one = self.checks().sending.lock().await;
                if self.checks().steps(&chat_id) == turn.step {
                    self.checks_need_somebody(&mut row).await;
                    self.checks_put(&row).await;
                }
            }
            return false;
        }
        let (tries, alone) = answers.map_or((0, false), |row| (row.run.tries, row.alone));
        let begin = Begin {
            project_id: here.place.project_id.clone(),
            chat_id: Some(chat_id),
            turn_id: Some(turn.id),
            host: here.place.host.clone(),
            cause: CheckCause::Turn,
            jobs: here
                .checks
                .iter()
                .filter(|check| check.automatic)
                .map(|check| Job {
                    check: check.clone(),
                    folder: here.folder.clone(),
                })
                .collect(),
            tries,
            most: here.place.send_back,
            alone,
            step: turn.step,
            spots: vec![here.spot()],
            allows: None,
        };
        match self.begin_checks(begin).await {
            Ok(_) => true,
            Err(error) => {
                tracing::info!(%error, "a turn that changed files was not checked");
                false
            }
        }
    }

    /// How the turn found its folder, once that is read.
    async fn checks_before(&self, turn: &Turn) -> Option<Before> {
        let mut before = turn.before.clone();
        let read = before.wait_for(Option::is_some).await.ok()?;
        (*read).clone()
    }

    async fn turn_changed(&self, here: &Here, turn: &Turn, before: Option<Before>) -> bool {
        let git = match (self.worktrees(), before.and_then(|before| before.0)) {
            (Ok(service), Some(before)) => match service.files_now(&here.folder).await {
                Found::Files(now) => service.files_changed(&before, &now).await,
                Found::NoRepository | Found::Unknown => None,
            },
            _ => None,
        };
        let shared = turn.shared || self.checks().ran_since(&here.key, turn.began);
        match git {
            Some(true) => !shared || turn.edits || turn.commands,
            Some(false) => turn.early,
            None => turn.edits,
        }
    }

    /// The run whose failure this turn was sent to put right. `None` for a turn the person began,
    /// or wrote into: that is a new piece of work.
    async fn checks_answered(&self, chat_id: &str, turn: &Turn) -> Option<RunRow> {
        if turn.wrote {
            return None;
        }
        let command = match turn.origin {
            PromptOrigin::Check => Command::SentAs {
                chat_id: chat_id.to_owned(),
                prompt_id: turn.prompt_id.clone()?,
            },
            // A limit cut the turn short, and it went on under another account.
            PromptOrigin::Continuation => Command::Newest(chat_id.to_owned()),
            _ => return None,
        };
        // Whoever sent it writes down as which prompt before letting go of this.
        let _one = self.checks().sending.lock().await;
        match self.checks_store(command).await {
            Ok(Reply::Run(row)) => row.map(|row| *row).filter(|row| row.run.sent),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_protocol::{ToolCall, ToolLocation, ToolUpdate};

    fn call(kind: ToolKind, status: ToolStatus, path: Option<&str>) -> GhostEvent {
        GhostEvent::ToolCall(ToolCall {
            tool_call_id: "tool".into(),
            kind,
            title: String::new(),
            status,
            locations: path
                .map(|path| ToolLocation {
                    path: path.into(),
                    line: None,
                })
                .into_iter()
                .collect(),
            raw_input: None,
            tool_name: None,
            content: Vec::new(),
            truncated: None,
        })
    }

    #[test]
    fn only_a_turn_that_came_to_its_end_is_checked() {
        for stop in [
            StopReason::EndTurn,
            StopReason::MaxTokens,
            StopReason::MaxTurnRequests,
            StopReason::Other,
        ] {
            assert!(whole(stop, false), "{stop:?}");
            assert!(!whole(stop, true), "{stop:?} after a crash");
        }
        for stop in [
            StopReason::Refusal,
            StopReason::Cancelled,
            StopReason::Interrupted,
            StopReason::Error,
        ] {
            assert!(!whole(stop, false), "{stop:?}");
        }
    }

    #[test]
    fn a_tool_is_passed_on_only_when_it_says_something_about_files() {
        assert_eq!(
            Tool::of(&call(ToolKind::Read, ToolStatus::Pending, Some("a.rs"))),
            None
        );
        let edit = Tool::of(&call(ToolKind::Edit, ToolStatus::Pending, Some("a.rs"))).unwrap();
        assert_eq!((edit.done, edit.paths), (false, vec!["a.rs".to_owned()]));
        assert!(Tool::of(&call(ToolKind::Execute, ToolStatus::InProgress, None)).is_some());
        // Its end may not say again what it was.
        let end = Tool::of(&GhostEvent::ToolUpdate(ToolUpdate {
            tool_call_id: "tool".into(),
            status: Some(ToolStatus::Completed),
            ..ToolUpdate::default()
        }))
        .unwrap();
        assert!(end.done && end.kind.is_none());
        // An agent that shows what it changed has changed it, whatever it calls the tool.
        let shown = Tool::of(&GhostEvent::ToolUpdate(ToolUpdate {
            tool_call_id: "tool".into(),
            content: Some(vec![ToolContent::Diff {
                path: "b.rs".into(),
                old_text: None,
                new_text: "new".into(),
                truncated: None,
            }]),
            ..ToolUpdate::default()
        }))
        .unwrap();
        assert!(shown.diff && shown.paths == ["b.rs"]);
        // A step on the way says nothing yet.
        assert_eq!(
            Tool::of(&GhostEvent::ToolUpdate(ToolUpdate {
                tool_call_id: "tool".into(),
                status: Some(ToolStatus::Completed),
                partial: true,
                ..ToolUpdate::default()
            })),
            None
        );
    }

    #[test]
    fn a_file_outside_the_folder_is_not_the_project_s() {
        let dir = tempfile::tempdir().unwrap();
        let folder = live::normalize_path(dir.path().join("project"));
        std::fs::create_dir_all(dir.path().join("project")).unwrap();
        let path = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        assert!(inside(&[path("project/src/a.rs")], &folder));
        assert!(!inside(&[path("plans/plan.md")], &folder));
        assert!(!inside(&[path("project-two/a.rs")], &folder));
        assert!(inside(
            &[path("plans/plan.md"), path("project/b.rs")],
            &folder
        ));
        assert!(inside(&["src/a.rs".into()], &folder), "its own folder's");
        assert!(inside(&[], &folder), "a tool that names none");
    }
}
