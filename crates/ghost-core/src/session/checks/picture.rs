//! What the project's page looks like after its checks: a small picture beside what they said.
//!
//! The page is the one the chat's browser shows when it comes from this computer, or the one the
//! chat's Run command serves. The app's window takes the picture ([`PageCamera`]). Without a page,
//! or without somebody who can take it, there is none, and nobody is told so.

use futures::future::BoxFuture;

use super::*;
use crate::chatstore::checks::PagePicture;

/// A page that takes longer than this to show itself has no picture.
const PICTURE_WAIT: Duration = Duration::from_secs(30);

/// Takes a picture of a project's page. The app's browser can; tests and the CLI have none.
pub trait PageCamera: Send + Sync {
    /// The page in front in the chat's browser, when it comes from this computer; else the one at
    /// `address`, when something answers there. `None` when there is no page, or no picture of it.
    fn page(
        &self,
        chat_id: String,
        address: Option<String>,
    ) -> BoxFuture<'static, Option<PagePicture>>;
}

impl SessionManager {
    pub fn set_page_camera(&self, camera: Arc<dyn PageCamera>) {
        *lock(&self.checks().camera) = Some(camera);
    }

    /// The picture taken after a run, as a JPEG.
    pub async fn checks_picture(&self, run_id: &str) -> Result<Vec<u8>, SessionError> {
        match self
            .checks_store(Command::Picture(run_id.to_owned()))
            .await?
        {
            Reply::Picture(Some(jpeg)) => Ok(jpeg),
            Reply::Picture(None) => Err(refused("This picture is no longer kept.")),
            _ => Err(unexpected()),
        }
    }

    /// Takes the picture that belongs to a run that has ended, and tells whoever shows the run.
    /// Not while the agent is at the failure already, and not of a page that is another by now.
    pub(super) async fn checks_photograph(&self, run: CheckRun) {
        let Some(chat_id) = run.chat_id else {
            return;
        };
        if !matches!(run.state, CheckState::Passed | CheckState::Failed) || run.sent {
            return;
        }
        let Some(camera) = lock(&self.checks().camera).clone() else {
            return;
        };
        let step = self.checks().steps(&chat_id);
        let address = match self.worktree_run(&chat_id).await {
            Ok(Some(run)) if run.command.is_some() => {
                Some(format!("http://localhost:{}", run.port))
            }
            _ => None,
        };
        let taken = camera.page(chat_id.clone(), address);
        let Ok(Some(picture)) = tokio::time::timeout(PICTURE_WAIT, taken).await else {
            return;
        };
        if self.shared().is_shutting_down() || self.checks().steps(&chat_id) != step {
            return;
        }
        let kept = Command::Photograph {
            run_id: run.id,
            picture,
        };
        match self.checks_store(kept).await {
            Ok(Reply::Run(Some(row))) => {
                let mut run = row.run;
                // The person may have looked at the chat while the picture was written.
                if let Some(known) = lock(&self.checks().standing).get(&chat_id)
                    && known.id == run.id
                {
                    run.needs = known.needs;
                }
                self.checks().tell(&run.project_id, Some(&run));
            }
            Ok(_) => {}
            Err(error) => tracing::warn!(%error, "a picture of the project's page was not kept"),
        }
    }
}
