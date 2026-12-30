//! What a bot would send out of the computer is shown to the person first. An [`Act`] says what
//! exactly it would do ([`Preview`]); that becomes a request in the chat it belongs to, like one
//! an agent makes, in the window and on the person's phone; and only their yes runs it. The bot
//! is told at once that it waits, and later what came of it. No bot answers such a request with a
//! yes, whatever its link allows ([`super::fence`]).
//!
//! What was shown is what happens: before it runs, the preview is made again, and an act that
//! would now do something else is not run. The link is checked again too, so a right taken away
//! while the request waited holds.

use std::sync::Arc;

use serde_json::{Map, Value, json};

use super::Rights;
use crate::{
    backend::{Backend, BackendError, BoxFuture, PersonCard},
    render,
};

/// How much of each part a request shows. What is left out is counted there.
const COMMITS: usize = 40;
const FILES: usize = 100;
const LINE: usize = 200;
const TEXT: usize = 8 * 1024;

/// Exactly what would happen, for the person to read before it does. What does not apply is left
/// out of the request.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Preview {
    /// What the bot wants to do, as the end of "Grok Bot wants to ...": `push 2 commits and open a
    /// pull request`.
    pub wants: String,
    pub branch: Option<String>,
    /// Where it goes: the remote and its branch.
    pub remote: Option<String>,
    /// One line each, oldest first.
    pub commits: Vec<String>,
    pub files: Vec<String>,
    /// The pull request's title and text.
    pub title: Option<String>,
    pub text: Option<String>,
}

impl Preview {
    /// What only names the act: whoever may see the preview may see it in a log or a message.
    pub fn line(&self, bot: &str) -> String {
        format!(
            "{} wants to {}",
            render::cut(bot, 60),
            render::cut(&self.wants, LINE)
        )
    }

    /// The request the person is shown.
    pub(crate) fn card(&self, bot: &str) -> PersonCard {
        let mut details = Map::new();
        let mut put = |name: &str, value: Value| {
            details.insert(name.to_owned(), value);
        };
        if let Some(branch) = &self.branch {
            put("branch", json!(render::cut(branch, LINE)));
        }
        if let Some(remote) = &self.remote {
            put("to", json!(render::cut(remote, LINE)));
        }
        if !self.commits.is_empty() {
            put("commits", listed(&self.commits, COMMITS));
        }
        if !self.files.is_empty() {
            put("files", listed(&self.files, FILES));
        }
        if let Some(title) = &self.title {
            put("title", json!(render::cut(title, LINE)));
        }
        if let Some(text) = &self.text {
            put("text", json!(render::cut(text, TEXT)));
        }
        PersonCard {
            title: self.line(bot),
            details: Value::Object(details),
            allow: "Allow once".into(),
            decline: "Don't allow".into(),
        }
    }
}

/// The first `most` of `lines`, and how many more there are.
fn listed(lines: &[String], most: usize) -> Value {
    let mut shown: Vec<String> = lines
        .iter()
        .take(most)
        .map(|line| render::cut(line, LINE))
        .collect();
    if lines.len() > most {
        shown.push(format!("and {} more", lines.len() - most));
    }
    json!(shown)
}

/// Something a bot asked for that its person sees first.
pub trait Act: Send + Sync + 'static {
    /// The tool it was asked with. The link must still be allowed that tool when it runs.
    fn tool(&self) -> &'static str;
    /// What the link's log says while it only asked: `Asked to ship a chat's work`.
    fn asked(&self) -> &'static str;
    /// What the log says once it is done: `Shipped a chat's work`.
    fn did(&self) -> &'static str;
    /// Whether a link with `rights` does this without showing it first.
    fn unasked(&self, _rights: Rights) -> bool {
        false
    }
    /// What it would do now. Called before it is shown, and again before it runs. `app` is the app
    /// as the link reaches it.
    fn preview<'a>(
        &'a self,
        app: &'a Arc<dyn Backend>,
    ) -> BoxFuture<'a, Result<Preview, BackendError>>;
    /// Does it, as `seen` said, and answers what came of it in a sentence.
    fn run<'a>(
        &'a self,
        app: &'a Arc<dyn Backend>,
        seen: &'a Preview,
    ) -> BoxFuture<'a, Result<String, BackendError>>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_says_all_that_would_happen_and_counts_what_it_leaves_out() {
        let preview = Preview {
            wants: "push 2 commits and open a pull request".into(),
            branch: Some("ghost/login".into()),
            remote: Some("origin/ghost/login".into()),
            commits: vec!["a1b2c3 Fix the login".into(), "d4e5f6 Test it".into()],
            files: (0..FILES + 3).map(|n| format!("src/{n}.rs")).collect(),
            title: Some("Fix the login".into()),
            text: Some("What changed.".into()),
        };
        let card = preview.card("Grok Bot");
        assert_eq!(
            card.title,
            "Grok Bot wants to push 2 commits and open a pull request"
        );
        assert_eq!(card.details["branch"], "ghost/login");
        assert_eq!(card.details["to"], "origin/ghost/login");
        assert_eq!(card.details["commits"][1], "d4e5f6 Test it");
        let files = card.details["files"].as_array().unwrap();
        assert_eq!(files.len(), FILES + 1);
        assert_eq!(files[FILES], "and 3 more");
        assert_eq!(card.details["title"], "Fix the login");
        assert_eq!(card.details["text"], "What changed.");
        // What does not apply is not there.
        let bare = Preview {
            wants: "push a commit".into(),
            ..Preview::default()
        };
        assert_eq!(bare.card("Muse").details, json!({}));
    }
}
