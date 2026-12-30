//! What every tool takes of a link, in one table that every call passes before anything runs.
//!
//! A tool that is not in [`RULES`] does not exist, for any link: a new one starts with a line here
//! that says what it needs. The table decides whether a link may call a tool at all. What the call
//! then asks for (an approval, full access, a project the link does not see, one start more than
//! its day has) is checked again where the call reaches the app ([`super::fence`]), so a tool that
//! does more than its line says is stopped there.
//!
//! # A new tool
//!
//! - Its right: a line in [`RULES`], `rule("name", Needs::Full, "Did this")`, and a line in
//!   `kinds()` of `tests/bots.rs` that says who may call it, which fails until it is there.
//! - Its line in the log: the last words of that line. Where the arguments decide what was done, an
//!   arm in [`super::log::sentence`]: Ghost's words only, never the bot's. Every call is written
//!   down after it ran. `Answer::about(chat, acted)` names its chat; `Answer::failed_for(code, text)`
//!   gives the reason that [`super::log::reason`] has words for.
//! - The day's limit: nothing. The `backend` a tool gets is the link's fence, which counts `send`,
//!   `send_input`, `send_from`, `create` and `create_task_chat`, and gives an unused start back. A
//!   new way to start work counts there the same way: `Start::count`, then `spent`.
//! - Asked twice, done once: `starts(..)` instead of `rule(..)`. The call may then carry `once`,
//!   which is taken out before the tool sees its arguments; the list of tools tells the bot so.
//! - Chosen projects, a pause, a right taken away in the middle of a call: nothing. The fence asks
//!   again at every step. A new [`crate::backend::Action`] does not compile until `fence.rs` says
//!   what it needs; a new method of [`crate::backend::Backend`] is refused until `fence.rs` passes
//!   it on.
//! - What leaves the computer: `later.ask_first(chat, act)` with a [`super::preview::Act`]. The
//!   person sees exactly what would happen, and only their yes runs it.

use super::Rights;

/// What a link needs to call a tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Needs {
    /// Being a link: the tool only reads.
    Reading,
    /// Working in chats, which every link may but one that only reads.
    Chats,
    /// Full control.
    Full,
    /// Shipping work: commits, pushes, pull requests.
    Ship,
}

impl Needs {
    pub fn met_by(self, rights: Rights) -> bool {
        let rights = rights.coherent();
        match self {
            Self::Reading => true,
            Self::Chats => !rights.read_only,
            Self::Full => rights.full,
            Self::Ship => rights.ship,
        }
    }

    /// Why a link with `rights` may not, in words for its bot.
    pub fn refusal(self, rights: Rights) -> &'static str {
        if rights.read_only {
            return READ_ONLY;
        }
        match self {
            Self::Reading | Self::Chats | Self::Full => NOT_ALLOWED,
            Self::Ship => NO_SHIPPING,
        }
    }
}

/// What a read-only link is told when it asks for more.
pub const READ_ONLY: &str = "This link only reads. Its owner can let it do more, on its page in Ghost: Settings, Remote access.";
/// What a link without full control is told when it asks for more.
pub const NOT_ALLOWED: &str = "This link has the chat tools only. Its owner can turn on full control for it, on its page in Ghost: Settings, Remote access.";
/// What a link that may not ship is told when it tries to.
pub const NO_SHIPPING: &str = "This link may not commit, push or open pull requests. Its owner can turn that on, on its page in Ghost: Settings, Remote access.";

/// One tool's line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rule {
    pub tool: &'static str,
    pub needs: Needs,
    /// It starts or sends something: a call may carry a number of the bot's own (`once`), and the
    /// same number again within a day gets the first answer instead of doing it twice.
    pub once: bool,
    /// What the link's log says of a call that worked, where the call itself says nothing more
    /// ([`super::log`]).
    pub says: &'static str,
}

const fn rule(tool: &'static str, needs: Needs, says: &'static str) -> Rule {
    Rule {
        tool,
        needs,
        once: false,
        says,
    }
}

const fn starts(tool: &'static str, needs: Needs, says: &'static str) -> Rule {
    Rule {
        tool,
        needs,
        once: true,
        says,
    }
}

/// Every tool there is: the current ones, then the first ones, which a relay from before the
/// current ones lists.
pub const RULES: &[Rule] = &[
    rule("inbox", Needs::Reading, "Looked at what needs somebody"),
    rule("chats", Needs::Reading, "Looked at the list of chats"),
    rule("projects", Needs::Reading, "Looked at the projects"),
    rule("usage", Needs::Reading, "Checked usage limits"),
    starts("checks", Needs::Reading, "Checked project results"),
    rule("plan", Needs::Chats, "Looked at a plan"),
    rule("find", Needs::Reading, "Searched chats or code"),
    rule("queue", Needs::Chats, "Checked the queue"),
    starts("ask", Needs::Chats, "Asked about a chat"),
    rule("read", Needs::Reading, "Read a chat"),
    rule("wait", Needs::Reading, "Waited for a chat"),
    starts("send", Needs::Chats, "Sent a message"),
    rule("answer", Needs::Chats, "Answered what a chat asked"),
    rule(
        "wake_me",
        Needs::Chats,
        "Checked where this bot receives updates",
    ),
    rule("stop", Needs::Chats, "Stopped a turn"),
    starts("task", Needs::Chats, "Started a task"),
    starts("run", Needs::Full, "Checked the project command"),
    starts("factory", Needs::Full, "Checked the Software Factory"),
    starts("automation", Needs::Full, "Checked scheduled work"),
    rule("history", Needs::Full, "Reviewed a saved turn"),
    rule("ship", Needs::Ship, "Reviewed a publication"),
    rule("set", Needs::Full, "Changed a chat"),
    rule("changes", Needs::Full, "Read what a chat changed"),
    rule("look", Needs::Full, "Took a picture of a chat's browser"),
    rule("memory", Needs::Full, "Read a project's memory"),
    starts("new_project", Needs::Full, "Added a project"),
    // The first set.
    rule("list_chats", Needs::Reading, "Looked at the list of chats"),
    rule("list_projects", Needs::Reading, "Looked at the projects"),
    rule("read_chat", Needs::Reading, "Read a chat"),
    rule("wait_for_chat", Needs::Reading, "Waited for a chat"),
    starts("send_message", Needs::Chats, "Sent a message"),
    rule(
        "respond_to_request",
        Needs::Chats,
        "Answered what a chat asked",
    ),
    rule("stop_chat", Needs::Chats, "Stopped a turn"),
    starts("start_chat", Needs::Chats, "Started a chat"),
    starts("create_project", Needs::Full, "Added a project"),
    rule("chat_options", Needs::Full, "Looked at a chat's settings"),
    rule("set_model", Needs::Full, "Changed a chat's model"),
    rule("set_thinking", Needs::Full, "Changed a chat's thinking"),
    rule("set_access", Needs::Full, "Changed a chat's access"),
    rule(
        "switch_agent",
        Needs::Full,
        "Handed a chat to another agent",
    ),
    rule("rename_chat", Needs::Full, "Renamed a chat"),
    rule("archive_chat", Needs::Full, "Archived a chat"),
    rule("start_agent", Needs::Full, "Started a chat's agent"),
    rule("list_changes", Needs::Full, "Read what a chat changed"),
    rule("read_change", Needs::Full, "Read what a chat changed"),
    rule("read_memory", Needs::Full, "Read a project's memory"),
    rule("write_memory", Needs::Full, "Edited a project's memory"),
];

/// The line of `tool`; none for a name no link may call.
pub fn of(tool: &str) -> Option<&'static Rule> {
    RULES.iter().find(|rule| rule.tool == tool)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every combination of what an owner can turn on.
    fn every_right() -> impl Iterator<Item = Rights> {
        (0..128u32).map(|bits| Rights {
            read_only: bits & 1 != 0,
            full: bits & 2 != 0,
            approve: bits & 4 != 0,
            full_access: bits & 8 != 0,
            ship: bits & 16 != 0,
            ship_unasked: bits & 32 != 0,
            forms: bits & 64 != 0,
        })
    }

    #[test]
    fn a_tool_has_one_line_and_a_name_without_one_is_nobodys() {
        for (index, rule) in RULES.iter().enumerate() {
            assert!(
                !RULES[..index].iter().any(|before| before.tool == rule.tool),
                "{} is in the table twice",
                rule.tool
            );
            assert!(!rule.says.is_empty(), "{}", rule.tool);
        }
        for name in ["", "Send", "send ", "trigger", "delete_chat"] {
            assert!(of(name).is_none(), "{name:?}");
            for rights in every_right() {
                assert!(!super::super::allowed(name, rights), "{name:?}");
            }
        }
    }

    #[test]
    fn what_a_tool_needs_is_all_that_opens_it() {
        for rights in every_right() {
            for rule in RULES {
                let expected = match rule.needs {
                    Needs::Reading => true,
                    Needs::Chats => !rights.read_only,
                    Needs::Full => rights.full && !rights.read_only,
                    Needs::Ship => rights.ship && !rights.read_only,
                };
                assert_eq!(
                    super::super::allowed(rule.tool, rights),
                    expected,
                    "{} with {rights:?}",
                    rule.tool
                );
                if !expected {
                    let why = super::super::refusal(rule.tool, rights);
                    assert_eq!(
                        why == READ_ONLY,
                        rights.read_only,
                        "{} with {rights:?}: {why}",
                        rule.tool
                    );
                }
            }
        }
    }

    /// Nothing that only reads can be asked to do it once, and nothing that starts work is
    /// without it.
    #[test]
    fn what_starts_or_sends_takes_a_number_of_its_own() {
        let once: Vec<&str> = RULES
            .iter()
            .filter(|rule| rule.once)
            .map(|rule| rule.tool)
            .collect();
        assert_eq!(
            once,
            [
                "checks",
                "ask",
                "send",
                "task",
                "run",
                "factory",
                "automation",
                "new_project",
                "send_message",
                "start_chat",
                "create_project"
            ]
        );
        assert!(
            RULES
                .iter()
                .all(|rule| !rule.once || rule.needs != Needs::Reading || rule.tool == "checks")
        );
    }
}
