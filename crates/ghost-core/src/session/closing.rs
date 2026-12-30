//! Closing Ghost: the gate nothing new passes, what stopping would end, and what is still being
//! finished.
//!
//! Quitting, restarting for an update and switching the profile all begin with the same step,
//! [`SessionManager::close_gate`]: from then on no agent starts, no terminal opens and no change
//! begins, while everything that runs goes on. A gate can always be closed. Whoever closed it then
//! asks two questions, and only these two:
//!
//! * What would stopping end ([`SessionManager::stops`])? Chats that work, wait for an answer or
//!   are open in their agent's terminal, and terminals of the person's own. They are the person's,
//!   so the person decides.
//! * What must not be cut short ([`SessionManager::unfinished`])? A commit, a worktree, an agent's
//!   own update. Each asks [`SessionManager::begin`] before its first step and keeps the
//!   [`Unfinished`] it got until its last, so none can be forgotten here, and nothing else can
//!   hold Ghost open: not a cleanup of its own, not the reading of a model list, and not a command
//!   an agent left running.
//!
//! Dropping the [`Closing`] opens the gate again, and what was held back meanwhile goes on: a
//! message sent while it was closed waited in its queue.

use super::folder_guards::join_and;
use super::live::Ends;
use super::*;

/// The longest title a sentence quotes, and the longest command.
const TITLE_CHARS: usize = 60;
const COMMAND_CHARS: usize = 40;

/// A sentence names this many things; of more it names one less and counts the rest.
const NAMED: usize = 3;

/// A chat whose name is not in memory (its agent never ran since Ghost started) is looked up, but
/// no sentence waits longer than this for it.
const NAME_WAIT: Duration = Duration::from_secs(1);

/// Work that nothing may cut short.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WorkKind {
    Commit,
    Push,
    PullRequest,
    /// A folder's repository goes to GitHub for the first time.
    Publish,
    /// A worktree is made, moved, joined, recovered or removed.
    Worktree,
    /// A worktree's own setup command.
    Setup,
    /// Files go back to what they were before a turn.
    Undo,
    /// A folder becomes a Git repository.
    GitStart,
    Clone,
    Instructions,
    /// An agent is installed.
    Install,
    /// An agent updates itself.
    AgentUpdate,
    /// A project is removed.
    Projects,
}

impl WorkKind {
    /// The word for it in Ghost's log, which holds no names.
    pub const fn word(self) -> &'static str {
        match self {
            WorkKind::Commit => "commit",
            WorkKind::Push => "push",
            WorkKind::PullRequest => "pull_request",
            WorkKind::Publish => "publish",
            WorkKind::Worktree => "worktree",
            WorkKind::Setup => "setup",
            WorkKind::Undo => "undo",
            WorkKind::GitStart => "git_start",
            WorkKind::Clone => "clone",
            WorkKind::Instructions => "instructions",
            WorkKind::Install => "install",
            WorkKind::AgentUpdate => "agent_update",
            WorkKind::Projects => "projects",
        }
    }
}

/// Whom unfinished work concerns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Of {
    Nobody,
    /// A chat, by its id: the sentence says its title as it is then.
    Chat(String),
    /// Something with a name of its own: an agent, a repository.
    Named(String),
}

/// One piece of unfinished work, as the live-agent table keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Work {
    pub(crate) kind: WorkKind,
    pub(crate) of: Of,
}

/// Proof that work nothing may cut short is under way: Ghost does not close while it lives (unless
/// the person says to close anyway). Dropping it says the work is done.
#[must_use = "dropping it says the work is done"]
pub struct Unfinished {
    shared: Arc<Shared>,
    id: u64,
}

impl Unfinished {
    /// The work turned out to concern `of`.
    pub(crate) fn concerns(&self, of: Of) {
        self.shared.live.concerns(self.id, of);
    }
}

impl Drop for Unfinished {
    fn drop(&mut self) {
        self.shared.live.end(self.id);
    }
}

impl fmt::Debug for Unfinished {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("Unfinished").field(&self.id).finish()
    }
}

/// The closed gate. Dropping it opens it, and every chat goes on where it was held back.
#[must_use = "dropping it opens the gate again"]
pub struct Closing {
    inner: Arc<Inner>,
}

impl Drop for Closing {
    fn drop(&mut self) {
        self.inner.shared.live.open();
        if self.inner.shared.is_shutting_down() {
            return;
        }
        for entry in lock(&self.inner.actors).values() {
            let _ = entry.mailbox.send(ChatMsg::GateOpened);
        }
    }
}

impl fmt::Debug for Closing {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Closing").finish_non_exhaustive()
    }
}

/// What Ghost is about to do, for the words of its questions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Leaving {
    Quit,
    /// It closes and opens again, for an update.
    Restart,
}

impl Leaving {
    /// "Quitting stops it."
    const fn doing(self) -> &'static str {
        match self {
            Leaving::Quit => "Quitting",
            Leaving::Restart => "Restarting",
        }
    }

    /// "Ghost closes as soon as it is done."
    pub const fn does(self) -> &'static str {
        match self {
            Leaving::Quit => "closes",
            Leaving::Restart => "restarts",
        }
    }

    /// "If you quit now", and the word for it in Ghost's log.
    pub const fn word(self) -> &'static str {
        match self {
            Leaving::Quit => "quit",
            Leaving::Restart => "restart",
        }
    }
}

/// What ends when everything is stopped now. Chats by the names a sentence gives them, the ones
/// last active first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Stops {
    pub working: Vec<String>,
    /// Waiting for the person's answer.
    pub waiting: Vec<String>,
    /// Open in their agent's own terminal.
    pub in_terminal: Vec<String>,
    /// Terminals of the person's own. The terminal registry knows them, not the sessions.
    pub terminals: usize,
    /// Commands agents left running, as they were typed. They end with Ghost, always, so on their
    /// own they are never worth a question.
    pub commands: Vec<String>,
    /// Where the project's own checks run: chats, or a folder's name for those from a project's
    /// page. Ghost began them, and can again, so they are never worth a question either.
    pub checks: Vec<String>,
}

impl Stops {
    /// Whether the person has nothing to decide.
    pub fn is_empty(&self) -> bool {
        self.chats() == 0 && self.terminals == 0
    }

    fn chats(&self) -> usize {
        self.working.len() + self.waiting.len() + self.in_terminal.len()
    }

    /// Whether somebody who read `said` knows of all this ends: of every chat, and of as many
    /// terminals. What a chat does by now makes no difference, for it ends either way.
    pub fn within(&self, said: &Stops) -> bool {
        let chats =
            |stops: &Stops| [&stops.working[..], &stops.waiting, &stops.in_terminal].concat();
        let mut known = chats(said);
        self.terminals <= said.terminals
            && chats(self)
                .iter()
                .all(|chat| match known.iter().position(|name| name == chat) {
                    Some(at) => {
                        known.swap_remove(at);
                        true
                    }
                    None => false,
                })
    }

    /// The question before Ghost closes: what ends, and what becomes of it. `None` when nothing is
    /// worth asking.
    pub fn question(&self, leaving: Leaving) -> Option<String> {
        if self.is_empty() {
            return None;
        }
        let doing = leaving.doing();
        let mut paragraphs = Vec::new();
        if let Some(chats) = self.chats_said() {
            let one = self.chats() == 1;
            let after = if self.chats() == self.waiting.len() {
                format!(
                    "{doing} drops the {}; send a message to go on.",
                    if one { "question" } else { "questions" }
                )
            } else if self.chats() == self.in_terminal.len() {
                if one {
                    format!("{doing} closes it; the conversation is kept.")
                } else {
                    format!("{doing} closes them; the conversations are kept.")
                }
            } else if one {
                format!("{doing} stops it. What it wrote is kept; send a message to go on.")
            } else {
                format!("{doing} stops them. What they wrote is kept; send a message to go on.")
            };
            paragraphs.push(format!("{chats} {after}"));
        }
        if let Some(terminals) = self.terminals_said() {
            let after = if self.terminals == 1 {
                format!("{doing} closes it and ends what runs in it.")
            } else {
                format!("{doing} closes them and ends what runs in them.")
            };
            paragraphs.push(format!("{terminals} {after}"));
        }
        match self.commands.as_slice() {
            [] => {}
            [one] => paragraphs.push(format!("A command an agent left running ends too: {one}")),
            many => paragraphs.push(format!(
                "{} commands agents left running end too: {}",
                many.len(),
                listed(many)
            )),
        }
        if let Some(checks) = self.checks_said() {
            paragraphs.push(format!("{} end too.", capital(&checks)));
        }
        Some(paragraphs.join("\n\n"))
    }

    /// What a page says beside its button before anyone presses it: the question's words, and
    /// also a command or the project's checks alone, which end without a question. `None` when
    /// nothing ends.
    pub fn ahead(&self, leaving: Leaving) -> Option<String> {
        let doing = leaving.doing();
        self.question(leaving).or_else(|| {
            let commands = match self.commands.as_slice() {
                [] => None,
                [one] => Some(format!(
                    "{doing} ends a command an agent left running: {one}"
                )),
                many => Some(format!(
                    "{doing} ends {} commands agents left running: {}",
                    many.len(),
                    listed(many)
                )),
            };
            match (commands, self.checks_said()) {
                (commands, None) => commands,
                (None, Some(checks)) => Some(format!("{doing} ends {checks}.")),
                (Some(commands), Some(checks)) => {
                    Some(format!("{commands}\n\n{} end too.", capital(&checks)))
                }
            }
        })
    }

    /// "the checks that run in “Fix login”".
    fn checks_said(&self) -> Option<String> {
        match self.checks.as_slice() {
            [] => None,
            [one] => Some(format!("the checks that run in {one}")),
            many => Some(format!(
                "the checks that run in {} places ({})",
                many.len(),
                listed(many)
            )),
        }
    }

    /// The refusal of a switch to another profile, which stops chats by itself but closes no
    /// terminal a person works in: what is in its way, and what to do. `then`: "switch again".
    pub fn terminals_in_the_way(&self, then: &str) -> Option<String> {
        let open = Stops {
            in_terminal: self.in_terminal.clone(),
            terminals: self.terminals,
            ..Stops::default()
        };
        let said: Vec<String> = open
            .chats_said()
            .into_iter()
            .chain(open.terminals_said())
            .collect();
        let them = match self.in_terminal.len() + self.terminals {
            0 => return None,
            1 => "it",
            _ => "them",
        };
        Some(format!(
            "{} Close {them} first, then {then}.",
            said.join(" ")
        ))
    }

    fn chats_said(&self) -> Option<String> {
        let said: Vec<String> = [
            (&self.working, "is working", "are working"),
            (
                &self.waiting,
                "is waiting for your answer",
                "are waiting for your answer",
            ),
            (
                &self.in_terminal,
                "is open in its agent's terminal",
                "are open in their agents' terminals",
            ),
        ]
        .into_iter()
        .filter_map(|(chats, one, many)| match chats.as_slice() {
            [] => None,
            [chat] => Some(format!("{} {one}.", capital(chat))),
            chats => Some(format!("{} chats {many}: {}.", chats.len(), listed(chats))),
        })
        .collect();
        (!said.is_empty()).then(|| said.join(" "))
    }

    fn terminals_said(&self) -> Option<String> {
        match self.terminals {
            0 => None,
            1 => Some("A terminal of yours is open.".into()),
            count => Some(format!("{count} terminals of yours are open.")),
        }
    }
}

/// One piece of unfinished work, named.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finishing {
    pub kind: WorkKind,
    /// The chat, agent or repository it concerns, as a sentence names it.
    pub name: Option<String>,
}

impl Finishing {
    /// "a commit in “Site”".
    fn said(&self) -> String {
        let name = self.name.as_deref();
        let within = |thing: &str| match name {
            Some(name) => format!("{thing} in {name}"),
            None => thing.to_owned(),
        };
        let of = |thing: &str, unnamed: &str| match name {
            Some(name) => format!("{thing} of {name}"),
            None => format!("{thing} of {unnamed}"),
        };
        match self.kind {
            WorkKind::Commit => within("a commit"),
            WorkKind::Push => within("a push"),
            WorkKind::PullRequest => within("a pull request"),
            WorkKind::Publish => of("the publication", "a repository"),
            WorkKind::Worktree => within("a worktree change"),
            WorkKind::Setup => within("a worktree's setup"),
            WorkKind::Undo => within("an undo"),
            WorkKind::GitStart => within("a new repository"),
            WorkKind::Clone => of("a clone", "a repository"),
            WorkKind::Instructions => "a change to your instructions".into(),
            WorkKind::Install => of("the installation", "an agent"),
            WorkKind::AgentUpdate => of("an update", "an agent"),
            WorkKind::Projects => "a change to your projects".into(),
        }
    }

    /// What `work` is, for a sentence, and whether it is one thing.
    fn all_said(work: &[Finishing]) -> (String, bool) {
        let mut said: Vec<String> = Vec::new();
        for one in work.iter().map(Finishing::said) {
            if !said.contains(&one) {
                said.push(one);
            }
        }
        (listed(&said), said.len() == 1)
    }

    /// What Ghost waits for, and that it goes on by itself: "Finishing a commit in “Site”. Ghost
    /// closes as soon as it is done." `None` when nothing is left.
    pub fn waited_for(work: &[Finishing], leaving: Leaving) -> Option<String> {
        if work.is_empty() {
            return None;
        }
        let (said, one) = Finishing::all_said(work);
        Some(format!(
            "Finishing {said}. Ghost {} as soon as {} done.",
            leaving.does(),
            if one { "it is" } else { "they are" }
        ))
    }

    /// What closing without waiting for `work` may leave behind.
    pub fn cut_short(work: &[Finishing], leaving: Leaving) -> Option<String> {
        if work.is_empty() {
            return None;
        }
        let (_, one) = Finishing::all_said(work);
        Some(format!(
            "If you {} now, {} may be left half done.",
            leaving.word(),
            if one { "it" } else { "they" }
        ))
    }

    /// The refusal of something that does not wait for `work`: "Ghost is still finishing a commit
    /// in “Site”. Once it is done, switch again."
    pub fn in_the_way(work: &[Finishing], then: &str) -> Option<String> {
        if work.is_empty() {
            return None;
        }
        let (said, one) = Finishing::all_said(work);
        Some(format!(
            "Ghost is still finishing {said}. Once {} done, {then}.",
            if one { "it is" } else { "they are" }
        ))
    }
}

/// `a`, `a and b`, `a, b and c`; of more, `a, b and 4 more`.
fn listed(items: &[String]) -> String {
    if items.len() <= NAMED {
        return join_and(items);
    }
    let mut shown = items[..NAMED - 1].to_vec();
    shown.push(format!("{} more", items.len() - shown.len()));
    join_and(&shown)
}

/// `text` with its first letter large, for the start of a sentence.
fn capital(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// `text`'s first line, cut to `chars` with an ellipsis.
fn cut_line(text: &str, chars: usize) -> String {
    let text = text.trim();
    let line = text.lines().next().unwrap_or_default().trim_end();
    if line.chars().count() <= chars {
        return if line.len() < text.len() {
            format!("{line}\u{2026}")
        } else {
            line.to_owned()
        };
    }
    let kept: String = line.chars().take(chars).collect();
    format!("{}\u{2026}", kept.trim_end())
}

/// A chat as a sentence names it: its title in quotes, else its agent.
pub(super) fn chat_name(title: Option<&str>, agent: &str) -> String {
    match title.map(str::trim).filter(|title| !title.is_empty()) {
        Some(title) => format!("\u{201c}{}\u{201d}", cut_line(title, TITLE_CHARS)),
        None if agent.is_empty() => "a chat".into(),
        None => format!("a chat with {agent}"),
    }
}

/// Work in `folder`, named by the folder's own name.
pub(super) fn of_folder(folder: &Path) -> Of {
    match folder.file_name() {
        Some(name) => Of::Named(chat_name(Some(&name.to_string_lossy()), "")),
        None => Of::Nobody,
    }
}

impl Shared {
    /// Begins work that nothing may cut short. Asked once, before its first step: whatever began
    /// is waited for, so its later steps never meet a closed gate.
    pub(super) fn begin(
        self: &Arc<Self>,
        kind: WorkKind,
        of: Of,
    ) -> Result<Unfinished, SessionError> {
        if self.is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        match self.live.begin(kind, of) {
            Some(id) => Ok(Unfinished {
                shared: Arc::clone(self),
                id,
            }),
            None => Err(SessionError::Closing),
        }
    }

    /// Whether new work may begin now; the reason when not.
    pub(super) fn may_begin(&self) -> Result<(), SessionError> {
        if self.is_shutting_down() {
            Err(SessionError::ShuttingDown)
        } else if self.live.closing_now() {
            Err(SessionError::Closing)
        } else {
            Ok(())
        }
    }
}

impl SessionManager {
    /// Closes the gate: no agent, terminal or change begins until the returned guard is dropped.
    /// Nothing that runs is touched. `None` when it is closed already: Ghost is closing for
    /// somebody else.
    pub fn close_gate(&self) -> Option<Closing> {
        self.shared().live.close().then(|| Closing {
            inner: Arc::clone(&self.inner),
        })
    }

    /// Begins work that nothing may cut short (see [`Unfinished`]). Refused while Ghost closes.
    pub fn begin(&self, kind: WorkKind, of: Of) -> Result<Unfinished, SessionError> {
        self.shared().begin(kind, of)
    }

    /// What stopping everything now would end. `terminals`, how many terminals of the person's own
    /// are open, comes from their registry.
    pub fn stops(&self, terminals: usize) -> Stops {
        let shared = self.shared();
        let mut stops = Stops {
            terminals,
            commands: shared
                .agent_terminals()
                .map(|terminals| terminals.running_commands())
                .unwrap_or_default(),
            ..Stops::default()
        };
        let mut chats: Vec<(Option<ChatState>, String, Ends)> = shared
            .live
            .ends()
            .into_iter()
            .map(|(chat, ends)| (shared.state(&chat), chat, ends))
            .collect();
        chats.sort_by_key(|(state, ..)| {
            std::cmp::Reverse(state.as_ref().map_or(0, |state| state.updated_at))
        });
        for (state, chat, ends) in chats {
            let name = state.as_ref().map_or_else(
                || chat_name(None, ""),
                |state| chat_name(state.title.as_deref(), &state.agent_name),
            );
            match ends {
                Ends::Work => stops.working.push(name),
                Ends::Question => stops.waiting.push(name),
                Ends::Terminal => stops.in_terminal.push(name),
                Ends::Commands(count) => stops.commands.extend(self.left_running(&chat, count)),
            }
        }
        for command in &mut stops.commands {
            *command = cut_line(command, COMMAND_CHARS);
        }
        for (chat, folder) in shared.checks.running() {
            let name = match chat.map(|chat| shared.state(&chat)) {
                Some(Some(state)) => chat_name(state.title.as_deref(), &state.agent_name),
                Some(None) => chat_name(None, ""),
                None => match folder.file_name() {
                    Some(name) => chat_name(Some(&name.to_string_lossy()), ""),
                    None => "a project".into(),
                },
            };
            if !stops.checks.contains(&name) {
                stops.checks.push(name);
            }
        }
        stops
    }

    /// The `count` commands the chat's agent left running by itself, by what it said they are for.
    fn left_running(&self, chat_id: &str, count: u32) -> Vec<String> {
        let mut named: Vec<String> = lock(&self.inner.actors)
            .get(chat_id)
            .map(|entry| entry.book.tasks())
            .unwrap_or_default()
            .into_iter()
            .filter(|task| {
                task.kind == ghost_protocol::tasks::TaskKind::Command
                    && task.status == ghost_protocol::tasks::TaskStatus::Running
            })
            .map(|task| task.title)
            .collect();
        named.resize(count as usize, "a command".into());
        named
    }

    /// What is still being finished, the oldest first, each named.
    pub async fn unfinished(&self) -> Vec<Finishing> {
        let work = self.shared().live.unfinished();
        let mut named = Vec::with_capacity(work.len());
        let mut unknown = false;
        for Work { kind, of } in work {
            let (name, chat) = match of {
                Of::Nobody => (None, None),
                Of::Named(name) => (Some(name), None),
                Of::Chat(chat) => match self.shared().state(&chat) {
                    Some(state) => (
                        Some(chat_name(state.title.as_deref(), &state.agent_name)),
                        None,
                    ),
                    None => {
                        unknown = true;
                        (None, Some(chat))
                    }
                },
            };
            named.push((Finishing { kind, name }, chat));
        }
        if unknown
            && let Ok(Ok(records)) =
                tokio::time::timeout(NAME_WAIT, self.deps().store.chats()).await
        {
            for (finishing, chat) in &mut named {
                if let Some(record) = chat
                    .as_ref()
                    .and_then(|chat| records.iter().find(|record| record.id == *chat))
                {
                    let summary = self.summary(record.clone(), None, None);
                    finishing.name = Some(chat_name(summary.title.as_deref(), &summary.agent_name));
                }
            }
        }
        named.into_iter().map(|(finishing, _)| finishing).collect()
    }

    /// Moves whenever unfinished work begins or ends, and when the gate moves.
    pub fn unfinished_changes(&self) -> tokio::sync::watch::Receiver<u64> {
        self.shared().live.stirred()
    }

    /// Whether nothing of the sessions runs any more: no agent, no start, no terminal or change in
    /// a folder, no unfinished work.
    pub fn at_rest(&self) -> bool {
        self.shared().live.at_rest()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_owned()).collect()
    }

    fn finishing(kind: WorkKind, name: Option<&str>) -> Finishing {
        Finishing {
            kind,
            name: name.map(str::to_owned),
        }
    }

    /// What an update's button said it ends needs no second question, unless more ends by now.
    #[test]
    fn what_was_said_already_covers_the_same_chats_whatever_they_do_by_now() {
        let said = Stops {
            working: names(&["“Docs”", "“Fix login”", "a chat with Codex"]),
            terminals: 1,
            ..Stops::default()
        };
        assert!(said.within(&said));
        assert!(Stops::default().within(&Stops::default()));
        let fewer = Stops {
            working: names(&["“Docs”"]),
            waiting: names(&["“Fix login”"]),
            commands: names(&["pnpm dev"]),
            ..Stops::default()
        };
        assert!(fewer.within(&said), "a command ends without a question");
        for more in [
            Stops {
                waiting: names(&["“Site”"]),
                ..Stops::default()
            },
            Stops {
                working: names(&["a chat with Codex", "a chat with Codex"]),
                ..Stops::default()
            },
            Stops {
                terminals: 2,
                ..Stops::default()
            },
        ] {
            assert!(!more.within(&said), "{more:?}");
        }
    }

    #[test]
    fn one_question_says_what_ends_and_what_becomes_of_it() {
        let cases = [
            (
                Stops {
                    working: names(&["“Fix login”"]),
                    ..Stops::default()
                },
                "“Fix login” is working. Quitting stops it. What it wrote is kept; send a message \
                 to go on.",
            ),
            (
                Stops {
                    working: names(&["“Fix login”", "“Docs”"]),
                    ..Stops::default()
                },
                "2 chats are working: “Fix login” and “Docs”. Quitting stops them. What they wrote \
                 is kept; send a message to go on.",
            ),
            (
                Stops {
                    working: names(&["“One”", "“Two”", "“Three”", "“Four”", "“Five”"]),
                    ..Stops::default()
                },
                "5 chats are working: “One”, “Two” and 3 more. Quitting stops them. What they \
                 wrote is kept; send a message to go on.",
            ),
            (
                Stops {
                    waiting: names(&["“Site”"]),
                    ..Stops::default()
                },
                "“Site” is waiting for your answer. Quitting drops the question; send a message to \
                 go on.",
            ),
            (
                Stops {
                    in_terminal: names(&["a chat with Codex"]),
                    ..Stops::default()
                },
                "A chat with Codex is open in its agent's terminal. Quitting closes it; the \
                 conversation is kept.",
            ),
            (
                Stops {
                    working: names(&["“Fix login”"]),
                    waiting: names(&["“Site”"]),
                    terminals: 1,
                    commands: names(&["pnpm dev"]),
                    ..Stops::default()
                },
                "“Fix login” is working. “Site” is waiting for your answer. Quitting stops them. \
                 What they wrote is kept; send a message to go on.\n\nA terminal of yours is open. \
                 Quitting closes it and ends what runs in it.\n\nA command an agent left running \
                 ends too: pnpm dev",
            ),
            (
                Stops {
                    terminals: 2,
                    commands: names(&["pnpm dev", "cargo watch"]),
                    ..Stops::default()
                },
                "2 terminals of yours are open. Quitting closes them and ends what runs in \
                 them.\n\n2 commands agents left running end too: pnpm dev and cargo watch",
            ),
        ];
        for (stops, question) in cases {
            assert_eq!(stops.question(Leaving::Quit).as_deref(), Some(question));
            assert_eq!(stops.ahead(Leaving::Quit).as_deref(), Some(question));
        }
    }

    #[test]
    fn a_command_left_running_is_told_but_never_asked_about() {
        let stops = Stops {
            commands: names(&["pnpm dev"]),
            ..Stops::default()
        };
        assert!(stops.is_empty());
        assert_eq!(stops.question(Leaving::Quit), None);
        assert_eq!(stops.terminals_in_the_way("switch again"), None);
        assert_eq!(
            stops.ahead(Leaving::Restart).as_deref(),
            Some("Restarting ends a command an agent left running: pnpm dev")
        );
        let stops = Stops {
            commands: names(&["pnpm dev", "cargo watch"]),
            ..Stops::default()
        };
        assert_eq!(
            stops.ahead(Leaving::Restart).as_deref(),
            Some("Restarting ends 2 commands agents left running: pnpm dev and cargo watch")
        );
        assert_eq!(Stops::default().ahead(Leaving::Restart), None);
    }

    /// Ghost began the project's checks itself, so they are named and never a reason to ask.
    #[test]
    fn checks_that_run_are_told_but_never_asked_about() {
        let one = Stops {
            checks: names(&["“Fix login”"]),
            ..Stops::default()
        };
        assert!(one.is_empty());
        assert_eq!(one.question(Leaving::Quit), None);
        assert_eq!(
            one.ahead(Leaving::Restart).as_deref(),
            Some("Restarting ends the checks that run in “Fix login”.")
        );
        let beside = Stops {
            commands: names(&["pnpm dev"]),
            checks: names(&["“Fix login”", "“site”"]),
            ..Stops::default()
        };
        assert_eq!(beside.question(Leaving::Quit), None);
        assert_eq!(
            beside.ahead(Leaving::Quit).as_deref(),
            Some(
                "Quitting ends a command an agent left running: pnpm dev\n\nThe checks that run in \
                 2 places (“Fix login” and “site”) end too."
            )
        );
        let asked = Stops {
            working: names(&["“Docs”"]),
            ..beside
        };
        assert_eq!(
            asked.question(Leaving::Quit).as_deref(),
            Some(
                "“Docs” is working. Quitting stops it. What it wrote is kept; send a message to go \
                 on.\n\nA command an agent left running ends too: pnpm dev\n\nThe checks that run \
                 in 2 places (“Fix login” and “site”) end too."
            )
        );
        assert!(asked.within(&asked));
    }

    #[test]
    fn a_switch_names_the_terminals_in_its_way_and_never_the_chats_it_stops_itself() {
        let mut stops = Stops {
            working: names(&["“Fix login”"]),
            waiting: names(&["“Site”"]),
            ..Stops::default()
        };
        assert_eq!(stops.terminals_in_the_way("switch again"), None);
        stops.terminals = 1;
        assert_eq!(
            stops.terminals_in_the_way("switch again").as_deref(),
            Some("A terminal of yours is open. Close it first, then switch again.")
        );
        stops.in_terminal = names(&["“Docs”"]);
        assert_eq!(
            stops.terminals_in_the_way("switch again").as_deref(),
            Some(
                "“Docs” is open in its agent's terminal. A terminal of yours is open. Close them \
                 first, then switch again."
            )
        );
        stops.terminals = 0;
        assert_eq!(
            stops.terminals_in_the_way("switch again").as_deref(),
            Some("“Docs” is open in its agent's terminal. Close it first, then switch again.")
        );
    }

    #[test]
    fn what_is_waited_for_is_named_and_goes_on_by_itself() {
        let commit = finishing(WorkKind::Commit, Some("“Site”"));
        let update = finishing(WorkKind::AgentUpdate, Some("Claude Code"));
        let one = std::slice::from_ref(&commit);
        assert_eq!(
            Finishing::waited_for(one, Leaving::Quit).as_deref(),
            Some("Finishing a commit in “Site”. Ghost closes as soon as it is done.")
        );
        assert_eq!(
            Finishing::cut_short(one, Leaving::Quit).as_deref(),
            Some("If you quit now, it may be left half done.")
        );
        assert_eq!(
            Finishing::in_the_way(one, "switch again").as_deref(),
            Some("Ghost is still finishing a commit in “Site”. Once it is done, switch again.")
        );
        let two = [commit.clone(), update.clone()];
        assert_eq!(
            Finishing::waited_for(&two, Leaving::Restart).as_deref(),
            Some(
                "Finishing a commit in “Site” and an update of Claude Code. Ghost restarts as soon \
                 as they are done."
            )
        );
        assert_eq!(
            Finishing::cut_short(&two, Leaving::Restart).as_deref(),
            Some("If you restart now, they may be left half done.")
        );
        // The same thing twice is said once.
        let same = [
            finishing(WorkKind::Worktree, None),
            finishing(WorkKind::Worktree, None),
        ];
        assert_eq!(
            Finishing::waited_for(&same, Leaving::Quit).as_deref(),
            Some("Finishing a worktree change. Ghost closes as soon as it is done.")
        );
        assert_eq!(Finishing::waited_for(&[], Leaving::Quit), None);
        assert_eq!(Finishing::cut_short(&[], Leaving::Quit), None);
        assert_eq!(Finishing::in_the_way(&[], "switch again"), None);
    }

    #[test]
    fn every_kind_of_work_reads_as_a_sentence_with_and_without_a_name() {
        let kinds = [
            (WorkKind::Commit, "a commit in X", "a commit"),
            (WorkKind::Push, "a push in X", "a push"),
            (
                WorkKind::PullRequest,
                "a pull request in X",
                "a pull request",
            ),
            (
                WorkKind::Publish,
                "the publication of X",
                "the publication of a repository",
            ),
            (
                WorkKind::Worktree,
                "a worktree change in X",
                "a worktree change",
            ),
            (
                WorkKind::Setup,
                "a worktree's setup in X",
                "a worktree's setup",
            ),
            (WorkKind::Undo, "an undo in X", "an undo"),
            (
                WorkKind::GitStart,
                "a new repository in X",
                "a new repository",
            ),
            (WorkKind::Clone, "a clone of X", "a clone of a repository"),
            (
                WorkKind::Instructions,
                "a change to your instructions",
                "a change to your instructions",
            ),
            (
                WorkKind::Install,
                "the installation of X",
                "the installation of an agent",
            ),
            (
                WorkKind::AgentUpdate,
                "an update of X",
                "an update of an agent",
            ),
            (
                WorkKind::Projects,
                "a change to your projects",
                "a change to your projects",
            ),
        ];
        let mut words = HashSet::new();
        for (kind, named, unnamed) in kinds {
            assert_eq!(finishing(kind, Some("X")).said(), named);
            assert_eq!(finishing(kind, None).said(), unnamed);
            assert!(words.insert(kind.word()), "{} twice", kind.word());
            assert!(
                kind.word()
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
            );
        }
    }

    #[test]
    fn a_chat_is_named_by_its_title_or_its_agent_on_one_short_line() {
        assert_eq!(chat_name(Some(" Fix login "), "Codex"), "“Fix login”");
        assert_eq!(chat_name(Some("  "), "Codex"), "a chat with Codex");
        assert_eq!(chat_name(None, "Codex"), "a chat with Codex");
        assert_eq!(chat_name(None, ""), "a chat");
        assert_eq!(chat_name(Some("One\nTwo"), ""), "“One…”");
        let long = "word ".repeat(40);
        let name = chat_name(Some(&long), "");
        assert!(name.ends_with("word…”"), "{name}");
        assert!(name.chars().count() <= TITLE_CHARS + 3, "{name}");
        // Letters of more than one byte are cut between letters.
        assert_eq!(
            cut_line(&"é".repeat(50), 40),
            format!("{}…", "é".repeat(40))
        );
    }
}
