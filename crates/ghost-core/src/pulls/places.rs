//! Which repository on GitHub a folder belongs to and which branch it is on, read from Git's own
//! files without starting Git: the page asks this of every project and every chat each time it is
//! read. Whatever cannot be read this way is no repository here, never a guess.

use std::path::{Path, PathBuf};

use super::shape::Repository;

const LONGEST: u64 = 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Place {
    /// `origin` first, then `upstream`; of a repository with neither, its only remote.
    pub(crate) repositories: Vec<Repository>,
    /// The branch it is on; none while it is on no branch.
    pub(crate) branch: Option<String>,
    /// The branch that one follows on its remote, when it has another name there.
    pub(crate) follows: Option<String>,
}

impl Place {
    /// Whether a pull request from `branch` is this folder's.
    pub(crate) fn on(&self, branch: &str) -> bool {
        !branch.is_empty()
            && (self.branch.as_deref() == Some(branch) || self.follows.as_deref() == Some(branch))
    }
}

/// A small plain file's text.
fn small(path: &Path) -> Option<String> {
    use std::io::Read as _;
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > LONGEST {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    std::fs::File::open(path)
        .ok()?
        .take(LONGEST)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The Git folder of the working tree `folder` is in, looked for upwards as Git does.
fn git_dir(folder: &Path) -> Option<PathBuf> {
    for dir in folder.ancestors().take(64) {
        let git = dir.join(".git");
        let Ok(meta) = std::fs::metadata(&git) else {
            continue;
        };
        if meta.is_dir() {
            return Some(git);
        }
        // A worktree or a submodule: a file that names the folder.
        let text = small(&git)?;
        let named = text.lines().next()?.strip_prefix("gitdir: ")?.trim();
        let named = Path::new(named);
        return Some(if named.is_absolute() {
            named.to_path_buf()
        } else {
            dir.join(named)
        });
    }
    None
}

/// Reads `folder`; blocking, but only a few small files.
pub(crate) fn read(folder: &Path) -> Option<Place> {
    let own = git_dir(folder)?;
    let common = match small(&own.join("commondir")) {
        Some(text) => own.join(text.trim()),
        None => own.clone(),
    };
    let config = small(&common.join("config"))?;
    let branch = small(&own.join("HEAD")).and_then(|head| {
        head.trim()
            .strip_prefix("ref: refs/heads/")
            .map(str::to_owned)
    });
    Some(describe(&config, branch))
}

fn describe(config: &str, branch: Option<String>) -> Place {
    let mut remotes: Vec<(String, String)> = Vec::new();
    let mut follows = None;
    for (section, name, key, value) in entries(config) {
        match (section.as_str(), key.as_str()) {
            // The first address is the one Git fetches from.
            ("remote", "url") if !remotes.iter().any(|(known, _)| *known == name) => {
                remotes.push((name, value));
            }
            ("branch", "merge") if Some(&name) == branch.as_ref() => {
                follows = value.strip_prefix("refs/heads/").map(str::to_owned);
            }
            _ => {}
        }
    }
    let named = |wanted: &str| {
        remotes
            .iter()
            .find(|(name, _)| name == wanted)
            .and_then(|(_, address)| Repository::from_remote(address))
    };
    let mut repositories: Vec<Repository> = Vec::new();
    for found in ["origin", "upstream"].into_iter().filter_map(named) {
        if !repositories.contains(&found) {
            repositories.push(found);
        }
    }
    if repositories.is_empty()
        && let [(_, address)] = remotes.as_slice()
    {
        repositories.extend(Repository::from_remote(address));
    }
    Place {
        repositories,
        follows: follows.filter(|follows| Some(follows) != branch.as_ref()),
        branch,
    }
}

/// The settings in one of Git's configuration files: section, its name in quotes, key, value.
/// Files it includes are not followed.
fn entries(config: &str) -> Vec<(String, String, String, String)> {
    let mut found = Vec::new();
    let (mut section, mut name) = (String::new(), String::new());
    for text in config.lines() {
        let text = text.trim();
        if text.is_empty() || text.starts_with(['#', ';']) {
            continue;
        }
        if let Some(head) = text.strip_prefix('[') {
            let Some(end) = head.rfind(']') else { continue };
            let head = &head[..end];
            match head.split_once('"') {
                Some((kind, rest)) => {
                    section = kind.trim().to_ascii_lowercase();
                    name = unquoted(rest.strip_suffix('"').unwrap_or(rest));
                }
                None => {
                    section = head.trim().to_ascii_lowercase();
                    name = String::new();
                }
            }
            continue;
        }
        if let Some((key, value)) = text.split_once('=') {
            found.push((
                section.clone(),
                name.clone(),
                key.trim().to_ascii_lowercase(),
                plain(value.trim()),
            ));
        }
    }
    found
}

fn unquoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => out.extend(chars.next()),
            c => out.push(c),
        }
    }
    out
}

/// A value without its quotes and without the comment after it.
fn plain(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut quoted = false;
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => quoted = !quoted,
            '\\' => out.extend(chars.next()),
            '#' | ';' if !quoted => break,
            c => out.push(c),
        }
    }
    out.trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = r#"
[core]
	repositoryformatversion = 0
	url = https://github.com/not/this.git
[remote "origin"]
	url = https://github.com/me/tool.git
	fetch = +refs/heads/*:refs/remotes/origin/*
	url = https://github.com/second/address.git
[remote "upstream"]
	url = git@github.com:them/Tool.git ; the one it came from
[remote "mirror"]
	url = https://gitlab.com/me/tool.git
[branch "fix/login"]
	remote = origin
	merge = refs/heads/their-name
[branch "main"]
	remote = origin
	merge = refs/heads/main
"#;

    fn names(place: &Place) -> Vec<&str> {
        place.repositories.iter().map(Repository::name).collect()
    }

    #[test]
    fn ones_own_repository_comes_before_the_one_it_came_from() {
        let place = describe(CONFIG, Some("fix/login".into()));
        assert_eq!(names(&place), ["me/tool", "them/Tool"]);
        assert_eq!(place.follows.as_deref(), Some("their-name"));
        assert!(
            place.on("fix/login") && place.on("their-name") && !place.on("main") && !place.on("")
        );
        let place = describe(CONFIG, Some("main".into()));
        assert_eq!(place.follows, None);
        assert!(!describe(CONFIG, None).on("main"), "on no branch");
    }

    #[test]
    fn an_only_remote_counts_whatever_it_is_called() {
        let one = "[remote \"work\"]\n url = \"https://github.com/a/b\"";
        assert_eq!(names(&describe(one, None)), ["a/b"]);
        let two = "[remote \"x\"]\nurl=https://github.com/a/b\n[remote \"y\"]\nurl=https://github.com/c/d";
        assert!(names(&describe(two, None)).is_empty(), "never a guess");
        assert!(names(&describe("[remote \"origin\"]\nurl = C:/repos/x", None)).is_empty());
        assert!(names(&describe("[remote \"origin", None)).is_empty());
    }

    #[test]
    fn a_folder_inside_and_a_worktree_find_their_repository() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("tool");
        let git = root.join(".git");
        let own = git.join("worktrees").join("side");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::create_dir_all(root.join("packages/app")).unwrap();
        std::fs::write(git.join("config"), CONFIG).unwrap();
        std::fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(own.join("HEAD"), "ref: refs/heads/fix/login\n").unwrap();
        std::fs::write(own.join("commondir"), "../..\n").unwrap();
        let side = dir.path().join("side");
        std::fs::create_dir_all(&side).unwrap();
        std::fs::write(side.join(".git"), format!("gitdir: {}\n", own.display())).unwrap();

        let inside = read(&root.join("packages/app")).unwrap();
        assert_eq!(inside.branch.as_deref(), Some("main"));
        let place = read(&side).unwrap();
        assert_eq!(place.branch.as_deref(), Some("fix/login"));
        assert_eq!(names(&place), ["me/tool", "them/Tool"]);

        std::fs::write(own.join("HEAD"), format!("{}\n", "a".repeat(40))).unwrap();
        assert_eq!(read(&side).unwrap().branch, None);
        // A worktree whose repository is gone is nobody's, not the folder's above it.
        std::fs::write(side.join(".git"), "gitdir: gone/worktrees/side\n").unwrap();
        assert_eq!(read(&side), None);
    }
}
