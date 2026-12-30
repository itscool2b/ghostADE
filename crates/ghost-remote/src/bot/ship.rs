//! Only the computer can prepare a publication. A tool argument cannot supply
//! its approval, a branch, a remote, or the private key of a reviewed change.
use std::sync::{Arc, OnceLock};

use serde::Deserialize;
use serde_json::Value;

use super::{
    Answer, Later, Rights,
    preview::{Act, Preview},
};
use crate::backend::{Backend, BackendError, BoxFuture, Publication};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Commit,
    Push,
    PullRequest,
    UntilGreen,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    chat: String,
    action: Action,
    message: Option<String>,
    paths: Option<Vec<String>>,
    title: Option<String>,
    body: Option<String>,
    #[serde(default)]
    confirm: bool,
}

impl Request {
    fn publication(self) -> Result<Publication, Answer> {
        let invalid = || {
            Answer::failed_for(
                "invalid",
                "A commit needs a message and selected paths. A pull request needs a title and optional body. Push and until_green take no extra arguments.",
            )
        };
        match (self.action, self.message, self.paths, self.title, self.body) {
            (Action::Commit, Some(message), Some(paths), None, None) => {
                super::message(&message)?;
                if paths.is_empty()
                    || paths.len() > 1024
                    || paths
                        .iter()
                        .any(|path| path.trim().is_empty() || path.len() > 4096)
                {
                    return Err(invalid());
                }
                Ok(Publication::Commit { message, paths })
            }
            (Action::Push, None, None, None, None) => Ok(Publication::Push),
            (Action::PullRequest, None, None, Some(title), body) => {
                super::message(&title)?;
                let body = body.unwrap_or_default();
                if body.len() > super::MAX_TEXT {
                    return Err(invalid());
                }
                Ok(Publication::PullRequest { title, body })
            }
            (Action::UntilGreen, None, None, None, None) => Ok(Publication::UntilGreen),
            _ => Err(invalid()),
        }
    }
}

struct Publish {
    chat: String,
    what: Publication,
    // Keep the original review even when the approval path asks again to see
    // whether the preview changed. The core also checks the actual contents.
    original: OnceLock<String>,
}

impl Act for Publish {
    fn tool(&self) -> &'static str {
        "ship"
    }
    fn asked(&self) -> &'static str {
        "Asked to publish work"
    }
    fn did(&self) -> &'static str {
        "Published work"
    }
    fn unasked(&self, rights: Rights) -> bool {
        rights.ship && rights.ship_unasked && !rights.read_only
    }
    fn preview<'a>(
        &'a self,
        app: &'a Arc<dyn Backend>,
    ) -> BoxFuture<'a, Result<Preview, BackendError>> {
        Box::pin(async move {
            let (preview, token) = app.review_publication(&self.chat, &self.what).await?;
            self.original.get_or_init(|| token);
            Ok(preview)
        })
    }
    fn run<'a>(
        &'a self,
        app: &'a Arc<dyn Backend>,
        _seen: &'a Preview,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let token = self.original.get().ok_or_else(|| {
                BackendError::new("refused", "The change needs to be reviewed first.")
            })?;
            app.apply_publication(&self.chat, &self.what, token).await
        })
    }
}

pub(super) async fn run(
    backend: &Arc<dyn Backend>,
    args: &Value,
    rights: Rights,
    later: &dyn Later,
) -> Result<Answer, Answer> {
    if !super::allowed("ship", rights) {
        return Err(Answer::refused(super::refusal("ship", rights)));
    }
    let request: Request = super::arguments(args)?;
    let chat = request.chat.clone();
    let confirm = request.confirm;
    let what = request.publication()?;
    super::find(&backend.overview().await?, &chat)?;
    let act = Arc::new(Publish {
        chat: chat.clone(),
        what,
        original: OnceLock::new(),
    });
    if !confirm {
        let preview = act.preview(backend).await?;
        return Ok(Answer::ok(format!(
            "Review only. {} Call ship again with confirm set to true to request this.",
            preview.line("The bot")
        ))
        .about(&chat, false));
    }
    Ok(later.ask_first(&chat, act).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn no_branch_remote_force_token_or_approval_from_the_caller() {
        for key in [
            "force",
            "remote",
            "branch",
            "token",
            "approved",
            "ship_unasked",
        ] {
            let mut args = json!({"chat":"c","action":"push","confirm":true});
            args[key] = json!(true);
            assert!(serde_json::from_value::<Request>(args).is_err());
        }
        let args = json!({"chat":"c","action":"commit","message":"Fix","paths":[]});
        let request = serde_json::from_value::<Request>(args).unwrap();
        assert!(!request.confirm);
        assert!(request.publication().is_err());
    }
}
