//! Which files of a folder are the project's: those Git keeps, and new ones it would keep. What the
//! project ignores is left out even where Git keeps it, since a project ignores what is not for
//! others: installed packages, build output, and files of keys.

use std::collections::HashSet;
use std::path::Path;

use super::git::{Extra, Git};
use super::{GitError, GitWorkspaces, Result};

/// How much of Git's list is read: some 60,000 files.
const MAX_LIST: usize = 6 * 1024 * 1024;

const NOT_LISTED: &str = "The project's files could not be listed, so nothing in them was read.";

/// The files of a folder, from it and with forward slashes.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Listing {
    pub(crate) files: Vec<String>,
    /// Every one of them, and not only the first.
    pub(crate) whole: bool,
}

impl GitWorkspaces {
    /// The files below `folder` that are the project's. `None`: the folder is in no repository.
    pub(crate) async fn own_files(&self, folder: &Path) -> Result<Option<Listing>> {
        let git = self.git().await?;
        if super::inspect::common_dir(&git, folder).await.is_none() {
            // A repository Git will not read is not a folder without one: what its project
            // ignores is not known then.
            let marked = folder
                .canonicalize()
                .is_ok_and(|real| real.ancestors().any(|above| above.join(".git").exists()));
            return if marked {
                Err(GitError::Message(NOT_LISTED.into()))
            } else {
                Ok(None)
            };
        }
        let all = names(
            &git,
            folder,
            &["--cached", "--others", "--exclude-standard"],
        )
        .await?;
        let ignored = names(
            &git,
            folder,
            &["--cached", "--ignored", "--exclude-standard"],
        )
        .await?;
        if !ignored.whole {
            return Err(GitError::Message(NOT_LISTED.into()));
        }
        let ignored: HashSet<String> = ignored.files.into_iter().collect();
        let mut files = all.files;
        files.retain(|file| !ignored.contains(file));
        files.sort_unstable();
        // A file with a conflict is listed once for each side.
        files.dedup();
        Ok(Some(Listing {
            files,
            whole: all.whole,
        }))
    }
}

/// What `git ls-files` answers to `which`. A name that is no text is left out.
async fn names(git: &Git, folder: &Path, which: &[&str]) -> Result<Listing> {
    let mut args = super::git::args(&["ls-files", "-z"]);
    args.extend(super::git::args(which));
    let extra = Extra {
        allow_cut: true,
        ..Extra::default()
    };
    let output = git.output_with(folder, args, MAX_LIST, extra).await?;
    let whole = !output.stdout_truncated;
    if whole && output.exit.as_ref().and_then(|exit| exit.code) != Some(0) {
        return Err(GitError::Message(NOT_LISTED.into()));
    }
    // Every name ends with a NUL, so what follows the last one is a name that was cut.
    let end = output.stdout.iter().rposition(|byte| *byte == 0);
    let files = output.stdout[..end.unwrap_or(0)]
        .split(|byte| *byte == 0)
        .filter_map(|name| std::str::from_utf8(name).ok())
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect();
    Ok(Listing { files, whole })
}
