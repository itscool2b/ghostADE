//! Where a folder of this computer lies among the projects: `ghost task` works in the project of the
//! folder it is typed in, and a program that opens a session names the folder it works in.

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::Duration;

use ghost_protocol::workspace::{ProjectFolder, ProjectSummary};

use crate::wire::Overview;

/// How long the system may take to say what a folder's real path is. One it cannot reach is
/// compared as it was named.
const PATIENCE: Duration = Duration::from_secs(2);

/// A folder found in a project.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Found<'a> {
    pub project: &'a ProjectSummary,
    /// The project's folder it is, or lies in.
    pub folder: &'a ProjectFolder,
    /// It is that folder, and not one inside it.
    pub exact: bool,
}

/// The project `folder` belongs to: the one that has this very folder, else the one with the
/// nearest folder above it. A chat's own copy of a repository is a folder of its project too. What
/// Ghost made for one chat without a folder is nobody's project.
pub(crate) async fn locate<'a>(overview: &'a Overview, folder: &str) -> Option<Found<'a>> {
    let named = find(overview, Path::new(folder));
    if named.is_some_and(|found| found.exact) {
        return named;
    }
    // Through a link the same folder has another name.
    find(overview, &real(folder).await).or(named)
}

fn find<'a>(overview: &'a Overview, folder: &Path) -> Option<Found<'a>> {
    let wanted = steps(folder);
    let mut nearest: Option<(usize, Found<'a>)> = None;
    for project in overview.projects.iter().filter(|project| !project.loose) {
        for folder in &project.folders {
            let own = steps(Path::new(folder.path.as_deref().unwrap_or_default()));
            let nearer = nearest.is_none_or(|(length, _)| own.len() > length);
            if nearer && !own.is_empty() && wanted.starts_with(&own) {
                let found = Found {
                    project,
                    folder,
                    exact: own.len() == wanted.len(),
                };
                nearest = Some((own.len(), found));
            }
        }
    }
    nearest.map(|(_, found)| found)
}

/// The folder by the system's own name for it, without links. A path to another computer is left
/// as it is: only to look at one says who is asking.
async fn real(folder: &str) -> PathBuf {
    let named = PathBuf::from(folder);
    if far(&named) {
        return named;
    }
    let looked = named.clone();
    let looking = tokio::task::spawn_blocking(move || std::fs::canonicalize(looked));
    match tokio::time::timeout(PATIENCE, looking).await {
        Ok(Ok(Ok(real))) => real,
        _ => named,
    }
}

/// Whether two paths name one folder, as they are written.
pub(crate) fn same(one: &str, other: &str) -> bool {
    steps(Path::new(one)) == steps(Path::new(other))
}

/// Whether a folder is a whole disk, or holds the person's whole home folder: nothing one makes a
/// project of without being asked.
pub(crate) fn whole(folder: &str) -> bool {
    let folder = steps(Path::new(folder));
    let disk = usize::from(cfg!(windows));
    folder.len() <= disk
        || std::env::home_dir().is_some_and(|home| steps(&home).starts_with(&folder))
}

/// Whether a path leads to another computer, or to no folder at all.
pub(crate) fn far(path: &Path) -> bool {
    matches!(
        path.components().next(),
        Some(Component::Prefix(prefix))
            if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
    )
}

/// A folder as its steps from the root, the way this system tells folders apart. On Windows the
/// case of a letter, the kind of slash and the `\\?\` some programs put first make no other folder.
fn steps(path: &Path) -> Vec<String> {
    let mut steps = Vec::new();
    let mut root = 0;
    for part in path.components() {
        match part {
            Component::Prefix(prefix) => {
                steps.push(match prefix.kind() {
                    Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                        format!("{}:", char::from(letter.to_ascii_lowercase()))
                    }
                    Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
                        format!("//{}/{}", name(server), name(share))
                    }
                    _ => name(prefix.as_os_str()),
                });
                root = 1;
            }
            Component::RootDir | Component::CurDir => {}
            Component::ParentDir if steps.len() > root => {
                steps.pop();
            }
            Component::ParentDir => {}
            Component::Normal(part) => steps.push(name(part)),
        }
    }
    steps
}

fn name(part: &OsStr) -> String {
    let part = part.to_string_lossy();
    if cfg!(windows) {
        part.to_lowercase()
    } else {
        part.into_owned()
    }
}

#[cfg(test)]
mod tests {
    use ghost_protocol::{session::FolderState, workspace::FolderKind};

    use super::*;

    fn overview(projects: &[(&str, bool, &[&str])]) -> Overview {
        Overview {
            host_name: "test".into(),
            projects: projects
                .iter()
                .map(|(id, loose, folders)| ProjectSummary {
                    id: (*id).into(),
                    name: (*id).to_uppercase(),
                    color: None,
                    default_agent: None,
                    default_model: None,
                    folders: folders
                        .iter()
                        .map(|path| ProjectFolder {
                            id: format!("f:{path}"),
                            project_id: (*id).into(),
                            display_name: (*path).into(),
                            path: Some((*path).into()),
                            folder_state: FolderState::Ok,
                            unavailable_reason: None,
                            kind: FolderKind::Local,
                            git_remote_url: None,
                            git_default_branch: None,
                            worktree_of: None,
                        })
                        .collect(),
                    created_at: 0,
                    updated_at: 0,
                    loose: *loose,
                })
                .collect(),
            chats: vec![],
            agents: vec![],
            default_agent: None,
        }
    }

    fn at(overview: &Overview, folder: &str) -> Option<(String, bool)> {
        find(overview, Path::new(folder)).map(|found| (found.project.id.clone(), found.exact))
    }

    #[test]
    fn a_folder_belongs_to_the_nearest_project_above_it() {
        let root = if cfg!(windows) { "C:\\work" } else { "/work" };
        let path = |rest: &str| format!("{root}{rest}").replace('/', std::path::MAIN_SEPARATOR_STR);
        let (web, inner, alone) = (path("/web"), path("/web/packages/ui"), path("/alone"));
        let overview = overview(&[
            ("alone", true, &[&alone]),
            ("web", false, &[&web]),
            ("again", false, &[&web]),
            ("ui", false, &[&inner]),
        ]);
        for (folder, found) in [
            (path("/web"), Some(("web", true))),
            (path("/web/"), Some(("web", true))),
            (path("/web/src/lib"), Some(("web", false))),
            (path("/web/packages"), Some(("web", false))),
            (path("/web/packages/ui"), Some(("ui", true))),
            (path("/web/packages/ui/src"), Some(("ui", false))),
            (path("/web/src/../packages/ui"), Some(("ui", true))),
            // A name that only begins alike is another folder.
            (path("/website"), None),
            (path(""), None),
            // A chat without a folder has one of Ghost's own, which is nobody's project.
            (path("/alone"), None),
        ] {
            let expected = found.map(|(project, exact)| (project.to_owned(), exact));
            assert_eq!(at(&overview, &folder), expected, "{folder}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_has_many_names_for_one_folder() {
        let overview = overview(&[
            ("web", false, &["C:\\Work\\Web"]),
            ("share", false, &["\\\\Server\\Share\\Web"]),
        ]);
        for folder in [
            "c:/work/web",
            "C:\\WORK\\web\\",
            "\\\\?\\C:\\Work\\Web",
            "C:\\Work\\.\\Web",
        ] {
            assert_eq!(
                at(&overview, folder),
                Some(("web".into(), true)),
                "{folder}"
            );
        }
        assert_eq!(
            at(&overview, "\\\\?\\UNC\\server\\share\\web"),
            Some(("share".into(), true))
        );
        assert_eq!(at(&overview, "D:\\Work\\Web"), None);
        assert_eq!(at(&overview, "C:\\.."), None);
        // Only to look at a path on another computer signs this person in there.
        assert!(far(Path::new("\\\\server\\share\\web")));
        assert!(far(Path::new("\\\\?\\UNC\\server\\share")));
        assert!(far(Path::new("\\\\.\\pipe\\x")));
        assert!(!far(Path::new("C:\\Work")) && !far(Path::new("\\\\?\\C:\\Work")));
    }

    #[test]
    fn a_disk_and_a_home_are_no_project() {
        let home = std::env::home_dir().expect("a home");
        let inside = home.join("web").to_string_lossy().into_owned();
        let above = home
            .parent()
            .expect("a folder above")
            .to_string_lossy()
            .into_owned();
        let home = home.to_string_lossy().into_owned();
        assert!(whole(&home) && whole(&above));
        assert!(whole(if cfg!(windows) { "C:\\" } else { "/" }));
        assert!(!whole(&inside));
        assert!(!whole(if cfg!(windows) { "D:\\work" } else { "/work" }));
        assert!(same(&format!("{inside}/src/.."), &inside));
        assert!(!same(&inside, &home));
    }

    #[tokio::test]
    async fn a_folder_reached_through_a_link_is_the_one_it_leads_to() {
        let scratch = tempfile::tempdir().expect("a folder");
        let made = scratch.path().join("web");
        std::fs::create_dir(&made).expect("made");
        // The temporary folder itself is reached through a link on a Mac.
        let real = std::fs::canonicalize(&made).expect("there");
        let named = real.to_string_lossy().into_owned();
        let overview = overview(&[("web", false, &[&named])]);
        let round = format!("{}/../web", made.display());
        assert!(
            locate(&overview, &round)
                .await
                .is_some_and(|found| found.exact)
        );
        #[cfg(unix)]
        {
            let link = scratch.path().join("link");
            std::os::unix::fs::symlink(&real, &link).expect("linked");
            let link = link.to_string_lossy().into_owned();
            assert!(
                locate(&overview, &link)
                    .await
                    .is_some_and(|found| found.exact)
            );
        }
        assert!(locate(&overview, "/nowhere/at/all").await.is_none());
    }
}
