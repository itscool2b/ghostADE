//! Rules from the person's own chats (docs/instructions.md, "Rules from your chats"): what they
//! keep telling agents, proposed as lines for their instruction files.
//!
//! - **Only a press begins a look** ([`SessionManager::rules_look`]). Nothing here reads or sends
//!   anything by itself, one look runs at a time, and Stop or the end of Ghost ends it at once.
//! - **What a look does.** The person's own messages of the last thirty days are read on this
//!   computer (`chatstore::rules`), whatever looks like a key is taken out of them (`clean`), and
//!   those that repeat are chosen, up to a budget (`pick`). Only then somebody else sees them: an
//!   agent that has no tools and nothing but this one question (`ask`, `run`).
//! - **What comes back is text by a machine that read other text.** It is held against the messages,
//!   the instruction files and what the person said before (`answer`, `widens`). What is left are
//!   proposals.
//! - **A proposal changes nothing.** The person chooses, and the files are written by the
//!   Instructions page's own review and by nothing here (`ghost_config::instructions`).

mod answer;
mod ask;
mod clean;
mod pick;
pub(super) mod run;
mod widens;
mod words;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ghost_agents::AgentSpec;
use ghost_config::instructions::{self, Context, GitFacts, ScopeKind, Target};
use ghost_protocol::Millis;
use ghost_protocol::rules::{
    DAYS, MOST_OPEN, RuleChange, RuleMessage, RuleProposal, RuleWidens, RulesAgent, RulesAsked,
    RulesChanged, RulesChoice, RulesLook, RulesLooking, RulesModel, RulesView,
};
use ghost_protocol::session::{AgentEntry, Availability, ConfigChoice};
use tokio::sync::broadcast;
use tokio::task::AbortHandle;

use self::answer::{Known, Standing};
use self::pick::Picked;
use super::catalogs::UNNAMED_MODEL;
use super::spawner::ProcessBook;
use super::{SessionError, SessionManager, Shared, lock, storage_error};
use crate::chatstore::rules::{Command, Kept, NewWords, Reply, Scope, Whose};
use crate::ids::new_id;
use crate::project_env::Masker;
use crate::time::now_millis;

const DAY: Millis = 24 * 60 * 60 * 1000;
/// The most folders whose files are read for what stands there already, the ones with most of the
/// messages first.
const MOST_FOLDERS: usize = 24;
/// As much of a message as the page shows, in bytes.
const SHOWN: usize = 700;
/// The folder an agent reads the messages in, below the Instructions page's own.
const EMPTY_FOLDER: &str = "reader";

/// The looks of one profile: the one that runs, and why the last one came to nothing.
#[derive(Debug)]
pub(crate) struct Looks {
    state: Mutex<State>,
    /// The processes of the agent that reads, for Stop and for the end of Ghost.
    book: Arc<ProcessBook>,
    changes: broadcast::Sender<RulesChanged>,
}

#[derive(Debug, Default)]
struct State {
    revision: u32,
    /// Counts the looks, so that one that was stopped says nothing about the next.
    number: u64,
    running: Option<Running>,
    /// Of which project, and why.
    failed: Option<(Option<String>, String)>,
}

#[derive(Debug)]
struct Running {
    number: u64,
    looking: RulesLooking,
    task: AbortHandle,
}

impl Default for Looks {
    fn default() -> Looks {
        Looks {
            state: Mutex::default(),
            book: Arc::default(),
            changes: broadcast::channel(16).0,
        }
    }
}

impl Looks {
    /// Says that the section has to be read again.
    fn tell(&self) {
        let mut state = lock(&self.state);
        state.revision = state.revision.wrapping_add(1);
        let _ = self.changes.send(RulesChanged {
            revision: state.revision,
        });
    }

    /// Begins a look with `start`, which spawns it. False: one runs.
    fn begin(&self, project_id: Option<String>, start: impl FnOnce(u64) -> AbortHandle) -> bool {
        let mut state = lock(&self.state);
        if state.running.is_some() {
            return false;
        }
        state.number += 1;
        state.failed = None;
        let number = state.number;
        state.running = Some(Running {
            number,
            looking: RulesLooking {
                started_at: now_millis(),
                project_id,
                asked: None,
            },
            task: start(number),
        });
        drop(state);
        self.tell();
        true
    }

    fn asked(&self, number: u64, asked: RulesAsked) {
        if let Some(running) = lock(&self.state)
            .running
            .as_mut()
            .filter(|running| running.number == number)
        {
            running.looking.asked = Some(asked);
        }
        self.tell();
    }

    /// Look `number` is over. One that was stopped is over already.
    fn end(&self, number: u64, failed: Option<String>) {
        let mut state = lock(&self.state);
        let Some(running) = state.running.take_if(|running| running.number == number) else {
            return;
        };
        state.failed = failed.map(|why| (running.looking.project_id, why));
        drop(state);
        self.tell();
    }

    /// Ends the look that runs, whatever it is at. Its agent is told to end as it is dropped.
    pub(super) fn stop(&self) {
        let running = lock(&self.state).running.take();
        if let Some(running) = running {
            running.task.abort();
            self.tell();
        }
    }

    /// Ends whatever is left of any look, for the end of Ghost.
    pub(super) async fn finish(&self, within: Duration) {
        self.stop();
        if !run::ended(&self.book, within).await {
            self.book.kill_all();
        }
    }

    pub(super) fn kill(&self) {
        self.stop();
        self.book.kill_all();
    }

    pub(super) fn runs(&self) -> bool {
        lock(&self.state).running.is_some() || !self.book.is_empty()
    }
}

/// A look as its task holds it: if the task ends without a word, the section does not wait for it.
struct Under {
    shared: Arc<Shared>,
    number: u64,
}

impl Drop for Under {
    fn drop(&mut self) {
        self.shared.rules.end(
            self.number,
            Some("Looking stopped unexpectedly. Nothing was changed.".into()),
        );
    }
}

/// An agent that can be held to answering what it is told, as this computer has it.
struct Reader {
    spec: AgentSpec,
    /// The id of its model choice.
    option: String,
    shown: RulesAgent,
}

/// Everything one look needs from its beginning.
struct Look {
    number: u64,
    started_at: Millis,
    project_id: Option<String>,
    not_theirs: HashSet<String>,
    state_dir: PathBuf,
    reader: Reader,
    model: Option<String>,
}

fn refused(why: impl Into<String>) -> SessionError {
    SessionError::Organization(why.into())
}

impl SessionManager {
    /// Told whenever the section has to be read again.
    pub fn rules_changes(&self) -> broadcast::Receiver<RulesChanged> {
        self.shared().rules.changes.subscribe()
    }

    /// "Rules from your chats" as it stands for what the page is open on: every project's chats for
    /// the person's own files, one project's for a folder's or a chat's.
    pub async fn rules(&self, target: &Target) -> Result<RulesView, SessionError> {
        let project_id = self.rules_project(target).await?;
        // Before what is kept: a look that ends in between has kept its rules by then, and is not
        // shown as one that found none.
        let (looking, failed) = {
            let state = lock(&self.shared().rules.state);
            let looking = state
                .running
                .as_ref()
                .map(|running| running.looking.clone());
            let failed = state
                .failed
                .as_ref()
                .filter(|(of, _)| *of == project_id)
                .map(|(_, why)| why.clone());
            (looking, failed)
        };
        let shelf = self
            .deps()
            .store
            .rules_shelf(project_id.clone())
            .await
            .map_err(|error| storage_error(&error))?;
        let readers = self.readers().await;
        let choice = chosen(&readers, shelf.choice.as_ref());
        self.learn_models(&readers, choice.as_ref());
        let quoted = shelf
            .open
            .iter()
            .flat_map(|kept| &kept.messages)
            .map(|quote| quote.project_id.clone())
            .collect();
        let masker = self.rules_masker(quoted).await.ok();
        let redactor = Arc::clone(&self.deps().redactor);
        let open = shelf.open;
        let proposals = tokio::task::spawn_blocking(move || {
            open.into_iter()
                .map(|kept| {
                    proposal(kept, |text| match &masker {
                        Some(masker) => clean::for_reader(&redactor, masker, text),
                        None => "Hidden until the project's secrets can be read.".into(),
                    })
                })
                .collect()
        })
        .await
        .map_err(|_| SessionError::Internal("Reading the proposed rules stopped.".into()))?;
        let window = now_millis() - DAYS * DAY;
        Ok(RulesView {
            agents: readers.into_iter().map(|reader| reader.shown).collect(),
            choice,
            looking,
            failed,
            last: shelf.last,
            since: shelf.read_to.filter(|read_to| *read_to > window),
            proposals,
            refused: u32::try_from(shelf.refused.len()).unwrap_or(u32::MAX),
        })
    }

    /// Looks through the person's messages for what they keep repeating. It answers as soon as the
    /// look runs; [`rules`](Self::rules) says how it goes. `state_dir` is the Instructions page's
    /// own folder, `not_theirs` are chats somebody else writes in.
    pub async fn rules_look(
        &self,
        target: &Target,
        state_dir: PathBuf,
        not_theirs: HashSet<String>,
    ) -> Result<(), SessionError> {
        // Nothing has to be finished: Ghost closes over a look, so it is only never begun then.
        self.shared().may_begin()?;
        let project_id = self.rules_project(target).await?;
        let shelf = self
            .deps()
            .store
            .rules_shelf(project_id.clone())
            .await
            .map_err(|error| storage_error(&error))?;
        if shelf.open.len() >= MOST_OPEN {
            return Err(refused(
                "Answer the rules that wait first. Ghost shows eight at most.",
            ));
        }
        let readers = self.readers().await;
        let Some(choice) = chosen(&readers, shelf.choice.as_ref()) else {
            return Err(refused(format!(
                "Ghost needs {} for this. Install one under Agents.",
                either(readers.iter().map(|reader| reader.shown.name.as_str()))
            )));
        };
        let Some(reader) = readers
            .into_iter()
            .find(|reader| reader.shown.agent == choice.agent)
        else {
            return Err(refused("Choose who reads the messages."));
        };
        let model = choice.model;
        let manager = self.clone();
        let began = self.shared().rules.begin(project_id.clone(), |number| {
            let under = Under {
                shared: Arc::clone(self.shared()),
                number,
            };
            let look = Look {
                number,
                started_at: now_millis(),
                project_id,
                not_theirs,
                state_dir,
                reader,
                model,
            };
            self.deps()
                .rt
                .spawn(async move {
                    let failed = manager.find_rules(look).await.err();
                    under.shared.rules.end(under.number, failed);
                })
                .abort_handle()
        });
        if began {
            Ok(())
        } else {
            Err(refused("Ghost is looking already."))
        }
    }

    /// Ends the look that runs. What it read is forgotten, and the next one reads it again.
    pub fn rules_stop(&self) {
        self.shared().rules.stop();
    }

    /// Who reads the messages from now on.
    pub async fn rules_choose(&self, choice: RulesChoice) -> Result<(), SessionError> {
        let readers = self.readers().await;
        let known = readers
            .iter()
            .find(|reader| reader.shown.agent == choice.agent)
            .is_some_and(|reader| {
                choice.model.as_ref().is_none_or(|model| {
                    let models = &reader.shown.models;
                    models.iter().any(|known| known.value == *model)
                })
            });
        if !known {
            return Err(refused("This agent or model is not offered here any more."));
        }
        self.rules_write(Command::Choose(choice)).await
    }

    /// The person's answer to one proposal, or what they change about it.
    pub async fn rules_change(&self, id: &str, change: RuleChange) -> Result<(), SessionError> {
        let mut words = NewWords::default();
        let change = match change {
            RuleChange::Words { rule } => {
                let rule = answer::own_words(&rule).map_err(SessionError::Organization)?;
                let shelf = self.deps().store.rules_shelf(None).await;
                let shelf = shelf.map_err(|error| storage_error(&error))?;
                // One that was answered meanwhile is refused below.
                if let Some(kept) = shelf.open.iter().find(|kept| kept.id == id) {
                    words = new_words(kept, &rule);
                }
                RuleChange::Words { rule }
            }
            change => change,
        };
        self.rules_write(Command::Change {
            id: id.to_owned(),
            change,
            words,
        })
        .await
    }

    /// These proposals stand in the instruction files now.
    pub async fn rules_added(&self, ids: Vec<String>) -> Result<(), SessionError> {
        self.rules_write(Command::Added(ids)).await
    }

    /// Forgets every look, every proposal and every answer to one. The instruction files stay as
    /// they are.
    pub async fn rules_forget(&self) -> Result<(), SessionError> {
        let rules = &self.shared().rules;
        rules.stop();
        lock(&rules.state).failed = None;
        self.rules_write(Command::Forget).await
    }

    async fn rules_write(&self, command: Command) -> Result<(), SessionError> {
        let reply = self
            .deps()
            .store
            .rules(command)
            .await
            .map_err(|error| storage_error(&error))?;
        // Also when it was refused: what the page shows is not what is there.
        self.shared().rules.tell();
        match reply {
            Reply::Done => Ok(()),
            Reply::Refused(why) => Err(refused(why)),
        }
    }

    /// The project whose chats a target stands for. None: every project's.
    async fn rules_project(&self, target: &Target) -> Result<Option<String>, SessionError> {
        let scope = match target {
            Target::Global => return Ok(None),
            Target::Folder { folder_id } => Scope::Folder(folder_id.clone()),
            Target::Chat { chat_id } => Scope::Chat(chat_id.clone()),
        };
        match self.deps().store.rules_project(scope).await {
            Ok(Some(project)) => Ok(Some(project)),
            Ok(None) => Err(refused("This project is no longer here.")),
            Err(error) => Err(storage_error(&error)),
        }
    }

    /// The agents that can be held to answering, in the catalog's order. One that is still being
    /// looked for is waited for: a page that said "none is here" would be wrong a moment later.
    async fn readers(&self) -> Vec<Reader> {
        let mut readers = Vec::new();
        for entry in self.agents(false).await {
            // No model is behind the demo agent. A build for developing offers it, so that the
            // whole way can be walked without one.
            if entry.id == "mock" && !cfg!(debug_assertions) {
                continue;
            }
            if let Some(reader) = self.reader(&entry).await {
                readers.push(reader);
            }
        }
        // Those that are here first.
        readers.sort_by_key(|reader| !reader.shown.ready);
        readers
    }

    async fn reader(&self, entry: &AgentEntry) -> Option<Reader> {
        let detector = &self.deps().detector;
        let able = |id: &str| {
            detector
                .spec(id)
                .filter(|spec| ghost_drivers::asker::can_only_answer(spec.kind))
        };
        // The connection its chats use, then any other of it that can be held to this.
        let mut ids: Vec<&str> = match &entry.connections {
            None => vec![&entry.id],
            Some(connections) => connections
                .options
                .iter()
                .map(|connection| connection.id.as_str())
                .collect(),
        };
        let active = entry
            .connections
            .as_ref()
            .and_then(|connections| connections.active.as_deref());
        ids.sort_by_key(|id| Some(*id) != active);
        let mut first = None;
        let mut here = None;
        for id in ids {
            let Some(spec) = able(id) else {
                continue;
            };
            if matches!(detector.detect(&spec).await, Availability::Ready { .. }) {
                here = Some(spec);
                break;
            }
            first.get_or_insert(spec);
        }
        let ready = here.is_some();
        let spec = here.or(first)?;
        let catalog = self.shared().catalogs.get(spec.id);
        let mut models: Vec<ConfigChoice> = catalog
            .as_ref()
            .map(|catalog| catalog.models().to_vec())
            .unwrap_or_default();
        // It names no model, so nobody could be told which one reads their messages.
        models.retain(|model| model.value != UNNAMED_MODEL);
        if models.is_empty() && entry.id == "claude" {
            // Claude Code takes this name whatever its newest small model is called.
            models.push(ConfigChoice {
                value: "haiku".into(),
                name: "Haiku".into(),
                description: None,
                group: None,
            });
        }
        Some(Reader {
            option: catalog.map_or_else(|| "model".to_owned(), |catalog| catalog.model.id),
            shown: RulesAgent {
                agent: entry.id.clone(),
                name: entry.name.clone(),
                maker: maker(&entry.id, &entry.name),
                ready,
                light: light(&models).map(|model| model.value.clone()),
                models: models
                    .into_iter()
                    .map(|model| RulesModel {
                        value: model.value,
                        name: model.name,
                    })
                    .collect(),
            },
            spec,
        })
    }

    /// Asks an agent that never ran here for its models, so that the page can name them.
    fn learn_models(&self, readers: &[Reader], choice: Option<&RulesChoice>) {
        let Some(reader) = choice.and_then(|choice| {
            readers
                .iter()
                .find(|reader| reader.shown.agent == choice.agent)
        }) else {
            return;
        };
        let connection = reader.spec.id;
        if self.shared().catalogs.get(connection).is_some() {
            return;
        }
        let manager = self.clone();
        let agent = reader.shown.agent.clone();
        self.deps().rt.spawn(async move {
            manager.ensure_models(&agent).await;
            // Read again only for something new, or the page and this would call each other.
            if manager.shared().catalogs.get(connection).is_some() {
                manager.shared().rules.tell();
            }
        });
    }

    /// The reader with its models, asked for now when they are not known yet: it is held to a small
    /// one, whenever the page was opened.
    async fn with_models(&self, reader: Reader) -> Reader {
        if !reader.shown.models.is_empty() {
            return reader;
        }
        self.ensure_models(&reader.shown.agent).await;
        let readers = self.readers().await;
        readers
            .into_iter()
            .find(|known| known.shown.agent == reader.shown.agent && known.shown.ready)
            .unwrap_or(reader)
    }

    /// A proposal may quote a project file, a correction or an earlier suggestion.
    /// Use the same current and shared-folder values as the rest of the project.
    async fn rules_masker(&self, projects: HashSet<String>) -> Result<Masker, String> {
        if projects.is_empty() {
            return Ok(Masker::default());
        }
        let unavailable = "Ghost could not hide a project's saved secrets. Nothing was sent.";
        let mut opened = self
            .maskers(Some(projects.iter().cloned().collect()))
            .await
            .map_err(|_| unavailable)?;
        let mut masks = Vec::new();
        for project in projects {
            let masker = opened
                .remove(&project)
                .and_then(|entry| entry.masker)
                .filter(|masker| !masker.is_blind())
                .ok_or(unavailable)?;
            if !masker.is_empty() {
                masks.push(masker);
            }
        }
        let masker = tokio::task::spawn_blocking(move || Masker::together(masks))
            .await
            .map_err(|_| unavailable)?;
        if masker.is_blind() {
            return Err(unavailable.into());
        }
        Ok(masker)
    }

    /// One look, to its end. An error is a sentence for the person, and then nothing was kept: the
    /// next look reads the same messages.
    async fn find_rules(&self, look: Look) -> Result<(), String> {
        let Look {
            number,
            started_at,
            project_id,
            not_theirs,
            state_dir,
            reader,
            model,
        } = look;
        let store = &self.deps().store;
        let said = store
            .rules_said(Whose {
                since: started_at - DAYS * DAY,
                project_id: project_id.clone(),
                not_theirs,
            })
            .await
            .map_err(|error| error.to_string())?;
        let read = u32::try_from(said.len()).unwrap_or(u32::MAX);
        let shelf = store
            .rules_shelf(project_id.clone())
            .await
            .map_err(|error| error.to_string())?;
        let masker = self
            .rules_masker(said.iter().map(|said| said.project_id.clone()).collect())
            .await?;
        let redactor = Arc::clone(&self.deps().redactor);
        let for_messages = masker.clone();
        let picked = tokio::task::spawn_blocking(move || {
            let said = said
                .into_iter()
                .map(|mut said| {
                    said.text = clean::for_reader(&redactor, &for_messages, &said.text);
                    said
                })
                .collect();
            pick::pick(said, shelf.read_to, pick::BUDGET)
        })
        .await
        .map_err(|_| "Reading your messages stopped. Look again.".to_owned())?;
        let mut done = RulesLook {
            at: started_at,
            project_id: project_id.clone(),
            read,
            asked: None,
            found: 0,
        };
        // Nothing can repeat in one message, and nothing new says nothing new.
        if picked.new == 0 || picked.lines.len() < 2 {
            return self.keep(done, Vec::new(), Vec::new()).await;
        }
        let standing = self.standing(state_dir.clone(), &picked).await;
        let reader = self.with_models(reader).await;
        let shown = &reader.shown;
        let model = model.or_else(|| shown.light.clone());
        let asked = RulesAsked {
            agent: shown.name.clone(),
            model: model
                .as_ref()
                .map(|value| {
                    shown
                        .models
                        .iter()
                        .find(|model| model.value == *value)
                        .map_or_else(|| value.clone(), |model| model.name.clone())
                })
                .unwrap_or_default(),
            messages: u32::try_from(picked.lines.len()).unwrap_or(u32::MAX),
            chats: u32::try_from(picked.chats()).unwrap_or(u32::MAX),
        };
        let question = {
            // Whoever wrote it: the words of a rule that waits may be the person's own by now.
            let clean = |text: &String| clean::for_reader(&self.deps().redactor, &masker, text);
            let standing: Vec<String> = standing.iter().map(|file| clean(&file.text)).collect();
            let waiting: Vec<String> = shelf.open.iter().map(|kept| clean(&kept.rule)).collect();
            let refused: Vec<String> = shelf.refused.iter().map(clean).collect();
            // Its last part is random, so nothing that was written before can hold it.
            let mark = format!("==== {}", new_id().rsplit('-').next().unwrap_or_default());
            ask::question(
                &ask::Question {
                    picked: &picked,
                    standing: &standing,
                    waiting: &waiting,
                    refused: &refused,
                    most: MOST_OPEN.saturating_sub(shelf.open.len()),
                },
                &mark,
            )
        };
        self.shared().rules.asked(number, asked.clone());
        let answer = run::ask(
            self.shared(),
            run::Reader {
                controls: None,
                files: false,
                spec: &reader.spec,
                model: model.map(|model| (reader.option.clone(), model)),
                folder: state_dir.join(EMPTY_FOLDER),
                number,
                book: Arc::clone(&self.shared().rules.book),
            },
            question,
        )
        .await
        .map_err(|message| masker.mask_for_reader(&message).unwrap_or(message))?;
        let answer = masker.mask_for_reader(&answer).unwrap_or(answer);
        // The person may have answered some meanwhile.
        let shelf = store
            .rules_shelf(project_id)
            .await
            .map_err(|error| error.to_string())?;
        let rules = answer::read(
            &answer,
            &Known {
                lines: &picked.lines,
                standing: &standing,
                refused: &shelf.refused,
                waiting: &shelf.open,
            },
        )
        .ok_or_else(|| {
            format!(
                "{} did not answer in the form Ghost asked for, so nothing was taken from it. Look again, or choose another model.",
                asked.agent
            )
        })?;
        done.asked = Some(asked);
        done.found = u32::try_from(rules.found.len()).unwrap_or(u32::MAX);
        self.keep(done, rules.found, rules.more).await
    }

    async fn keep(
        &self,
        look: RulesLook,
        found: Vec<crate::chatstore::rules::Found>,
        more: Vec<(String, Vec<crate::chatstore::rules::Source>)>,
    ) -> Result<(), String> {
        let read_to = look.at;
        self.deps()
            .store
            .rules(Command::Look {
                look,
                read_to,
                found,
                more,
            })
            .await
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    /// What the person's instruction files say: their own, and those of the folders the messages
    /// come from. A file that cannot be read says nothing: the worst of it is a rule proposed that
    /// stands already, which the page's own review then says.
    async fn standing(&self, state_dir: PathBuf, picked: &Picked) -> Vec<Standing> {
        let own = match self.instructions_context(&Target::Global, state_dir).await {
            Ok(own) => own,
            Err(error) => {
                tracing::warn!(%error, "the instruction files could not be read for a look");
                return Vec::new();
            }
        };
        let mut times: HashMap<&str, usize> = HashMap::new();
        for line in &picked.lines {
            if let Some(folder) = &line.said.folder_id {
                *times.entry(folder).or_default() += 1;
            }
        }
        let mut folders: Vec<(&str, usize)> = times.into_iter().collect();
        folders.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
        let folders = folders
            .into_iter()
            .take(MOST_FOLDERS)
            .map(|(folder, _)| folder.to_owned())
            .collect();
        let folders = self
            .deps()
            .store
            .rules_folders(folders)
            .await
            .unwrap_or_default();
        tokio::task::spawn_blocking(move || {
            let mut standing = texts(&own, None);
            for (id, path) in folders {
                let context = Context {
                    scope: ScopeKind::Project,
                    project: Some(PathBuf::from(path)),
                    git: GitFacts::default(),
                    notices: Vec::new(),
                    ..own.clone()
                };
                standing.extend(texts(&context, Some(&id)));
            }
            standing
        })
        .await
        .unwrap_or_default()
    }
}

/// The distinct texts of the instruction files `context` shows.
fn texts(context: &Context, folder: Option<&str>) -> Vec<Standing> {
    let Ok(snapshot) = instructions::snapshot(context) else {
        return Vec::new();
    };
    let mut known = HashSet::new();
    snapshot
        .files
        .into_iter()
        .filter(|file| file.import_of.is_none())
        .filter_map(|file| file.text)
        .filter(|text| !text.trim().is_empty() && known.insert(text.clone()))
        .map(|text| Standing {
            folder_id: folder.map(str::to_owned),
            text,
        })
        .collect()
}

/// Who reads: the person's choice while it can, else the first agent that is here. None: none is.
fn chosen(readers: &[Reader], saved: Option<&RulesChoice>) -> Option<RulesChoice> {
    let ready = || readers.iter().filter(|reader| reader.shown.ready);
    let of = |choice: &RulesChoice| ready().find(|reader| reader.shown.agent == choice.agent);
    match saved.and_then(|saved| of(saved).map(|reader| (saved, reader))) {
        Some((saved, reader)) => Some(RulesChoice {
            agent: saved.agent.clone(),
            // One it no longer offers is not asked for.
            model: saved.model.clone().filter(|model| {
                let models = &reader.shown.models;
                models.iter().any(|known| known.value == *model)
            }),
        }),
        None => ready().next().map(|reader| RulesChoice {
            agent: reader.shown.agent.clone(),
            model: None,
        }),
    }
}

/// The smallest of an agent's models: this asks for reading and a few sentences.
pub(super) fn light(models: &[ConfigChoice]) -> Option<&ConfigChoice> {
    models.iter().min_by_key(|model| {
        let profile = ghost_agents::profiles::profile(&format!(
            "{} {} {}",
            model.value,
            model.name,
            model.description.as_deref().unwrap_or_default()
        ));
        (profile.cost, !profile.known())
    })
}

/// Who gets what is sent to an agent.
fn maker(agent: &str, name: &str) -> String {
    match agent {
        "claude" => "Anthropic",
        "codex" => "OpenAI",
        _ => name,
    }
    .to_owned()
}

/// "Claude Code or Codex".
fn either<'a>(names: impl Iterator<Item = &'a str>) -> String {
    let names: Vec<&str> = names.collect();
    match names.split_last() {
        Some((last, [])) => (*last).to_owned(),
        Some((last, before)) => format!("{} or {last}", before.join(", ")),
        None => "an agent that can be held to reading".to_owned(),
    }
}

/// Why a proposal wants a second look: what its words say by Ghost's own lists, or what the agent
/// said of them.
fn widening(kept: &Kept) -> Option<RuleWidens> {
    widens::widens(&kept.rule).or(kept.widens)
}

/// What the person's own words for a proposal change beside them.
fn new_words(kept: &Kept, rule: &str) -> NewWords {
    let proposed = words::Sense::of(&kept.proposed);
    NewWords {
        another: !words::Sense::of(rule).same(&proposed),
        unchosen: widening(kept).is_none() && widens::widens(rule).is_some(),
    }
}

/// A proposal as the page shows it.
fn proposal(kept: Kept, clean: impl Fn(&str) -> String) -> RuleProposal {
    let mut times: Vec<(String, usize)> = Vec::new();
    for folder in kept
        .messages
        .iter()
        .filter_map(|quote| quote.folder_id.as_ref())
    {
        match times.iter_mut().find(|(known, _)| known == folder) {
            Some((_, times)) => *times += 1,
            None => times.push((folder.clone(), 1)),
        }
    }
    times.sort_by_key(|(_, times)| std::cmp::Reverse(*times));
    let chats: HashSet<&str> = kept
        .messages
        .iter()
        .map(|quote| quote.chat_id.as_str())
        .collect();
    let chats = u32::try_from(chats.len()).unwrap_or(u32::MAX);
    RuleProposal {
        widens: widening(&kept),
        against: if words::Sense::of(&kept.rule).same(&words::Sense::of(&kept.proposed)) {
            kept.against
        } else {
            None
        },
        id: kept.id,
        rule: kept.rule,
        chosen: kept.chosen,
        folder_id: kept.folder_id,
        folders: times.into_iter().map(|(folder, _)| folder).collect(),
        chats,
        opposes: kept.opposes,
        messages: kept
            .messages
            .into_iter()
            .map(|quote| RuleMessage {
                chat_id: quote.chat_id,
                chat: clean(&quote.chat),
                project: quote.project,
                at: quote.at,
                text: pick::cut(&clean(&quote.text), SHOWN),
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests;
