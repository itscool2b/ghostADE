//! What a repository, a branch and an issue are allowed to look like. Everything that comes from a
//! remote's address, from GitHub or from Linear is checked here before it becomes part of a
//! question, an address or a command's argument.

/// A repository on github.com: `owner/repository`.
#[derive(Debug, Clone)]
pub(crate) struct Repository {
    name: String,
    /// GitHub does not mind letter case, so two spellings are one repository.
    key: String,
}

impl PartialEq for Repository {
    fn eq(&self, other: &Self) -> bool {
        self.key == other.key
    }
}
impl Eq for Repository {}
impl std::hash::Hash for Repository {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.key.hash(state);
    }
}
impl PartialOrd for Repository {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Repository {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.key.cmp(&other.key)
    }
}

fn part(text: &str, longest: usize) -> bool {
    !text.is_empty()
        && text.len() <= longest
        && !matches!(text, "." | "..")
        && !text.starts_with('-')
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

impl Repository {
    pub(crate) fn parse(name: &str) -> Option<Self> {
        let (owner, repository) = name.split_once('/')?;
        (part(owner, 64) && part(repository, 100)).then(|| Self {
            name: name.to_owned(),
            key: name.to_ascii_lowercase(),
        })
    }

    /// The repository a remote's address names, when it is on github.com. A user name, a password
    /// or a port in the address is left out and goes nowhere.
    pub(crate) fn from_remote(address: &str) -> Option<Self> {
        if address.len() > 1024 || address.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return None;
        }
        let (host, path) = match address.split_once("://") {
            Some((scheme, rest)) => {
                if !matches!(scheme, "https" | "http" | "ssh" | "git" | "git+ssh") {
                    return None;
                }
                let (host, path) = rest.split_once('/')?;
                (host.rsplit_once('@').map_or(host, |(_, host)| host), path)
            }
            // `user@host:owner/repository`, as Git writes an SSH address in short.
            None => {
                let (host, path) = address.split_once(':')?;
                (
                    host.rsplit_once('@').map(|(_, host)| host)?,
                    path.trim_start_matches('/'),
                )
            }
        };
        let host = host.split_once(':').map_or(host, |(host, _)| host);
        let host = host.to_ascii_lowercase();
        // `github.com-work`: the name people give a second sign-in in their SSH settings.
        if !matches!(
            host.as_str(),
            "github.com" | "www.github.com" | "ssh.github.com"
        ) && !host.starts_with("github.com-")
        {
            return None;
        }
        let path = path.trim_end_matches('/');
        Self::parse(path.strip_suffix(".git").unwrap_or(path))
    }

    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    /// One spelling for a repository, however it was written.
    pub(crate) fn key(&self) -> &str {
        &self.key
    }

    pub(crate) fn owner(&self) -> &str {
        self.name.split_once('/').map_or("", |(owner, _)| owner)
    }

    pub(crate) fn repository(&self) -> &str {
        self.name.split_once('/').map_or("", |(_, name)| name)
    }
}

/// `owner/repository#12`.
pub(crate) fn github_key(key: &str) -> Option<(Repository, u32)> {
    let (name, number) = key.split_once('#')?;
    if number.is_empty() || number.len() > 9 || !number.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = number.parse().ok().filter(|number| *number > 0)?;
    Some((Repository::parse(name)?, number))
}

/// `ENG-12`: a team's letters and a number.
pub(crate) fn linear_key(key: &str) -> bool {
    key.split_once('-').is_some_and(|(team, number)| {
        (1..=12).contains(&team.len())
            && team.starts_with(|c: char| c.is_ascii_uppercase())
            && team
                .bytes()
                .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
            && (1..=9).contains(&number.len())
            && number.bytes().all(|byte| byte.is_ascii_digit())
    })
}

/// A name for the branch of a chat on an issue, from its key alone: nothing its author wrote can
/// name a branch.
pub(crate) fn branch_words(key: &str) -> Option<String> {
    if let Some((_, number)) = github_key(key) {
        return Some(format!("issue-{number}"));
    }
    linear_key(key).then(|| key.to_ascii_lowercase())
}

/// A name GitHub gave for a branch, when Ghost can pass it on to Git.
pub(crate) fn branch(name: &str) -> bool {
    crate::gitworkspaces::branch_name(name)
}

/// A commit's full id.
pub(crate) fn commit(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn pull_url(repository: &Repository, number: u32) -> String {
    format!("https://github.com/{}/pull/{number}", repository.name())
}

pub(crate) fn issue_url(repository: &Repository, number: u32) -> String {
    format!("https://github.com/{}/issues/{number}", repository.name())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_repository_is_read_from_every_way_git_writes_an_address() {
        for address in [
            "https://github.com/Owner/Repo.git",
            "https://github.com/Owner/Repo",
            "https://github.com/Owner/Repo/",
            "http://www.github.com/Owner/Repo.git",
            "https://somebody@github.com/Owner/Repo.git",
            "https://somebody:a-token@github.com/Owner/Repo.git",
            "git@github.com:Owner/Repo.git",
            "git@github.com:/Owner/Repo.git",
            "org-1234@github.com:Owner/Repo.git",
            "git@github.com-work:Owner/Repo.git",
            "ssh://git@github.com/Owner/Repo.git",
            "ssh://git@ssh.github.com:443/Owner/Repo.git",
            "git://github.com/Owner/Repo.git",
        ] {
            let found = Repository::from_remote(address);
            assert_eq!(
                found.as_ref().map(Repository::name),
                Some("Owner/Repo"),
                "{address}"
            );
        }
    }

    #[test]
    fn nothing_else_is_a_repository_on_github() {
        for address in [
            "",
            "https://gitlab.com/owner/repo.git",
            "https://github.com.evil.example/owner/repo",
            "https://evil.example/github.com/owner/repo",
            "https://github.com@evil.example/owner/repo",
            "git@evil.example:github.com/owner/repo",
            "https://github.com/owner",
            "https://github.com/owner/repo/extra",
            "https://github.com/../repo",
            "https://github.com/owner/..",
            "https://github.com/-owner/repo",
            "https://github.com/owner/repo\" author:@me",
            "https://github.com/owner/re po",
            "https://github.com/owner/repo\n",
            "https://github.com/ow%6eer/repo",
            "C:/work/repo",
            "/srv/git/repo.git",
            "file:///srv/repo",
            "ext::sh -c touch% /tmp/x",
            "owner/repo",
        ] {
            assert!(Repository::from_remote(address).is_none(), "{address}");
        }
    }

    #[test]
    fn letter_case_never_makes_a_second_repository() {
        let one = Repository::parse("Owner/Repo").unwrap();
        let two = Repository::parse("owner/repo").unwrap();
        assert_eq!(one, two);
        assert_eq!((one.owner(), one.repository()), ("Owner", "Repo"));
        assert_eq!(std::collections::HashSet::from([one, two]).len(), 1);
    }

    #[test]
    fn a_key_names_one_issue_or_nothing() {
        let (repository, number) = github_key("owner/repo#12").unwrap();
        assert_eq!((repository.name(), number), ("owner/repo", 12));
        for key in [
            "owner/repo",
            "owner/repo#",
            "owner/repo#0",
            "owner/repo#-1",
            "owner/repo#+1",
            "owner/repo#1 2",
            "owner/repo#12#13",
            "owner/repo#99999999999",
            "owner#12",
            "ENG-12",
            "--repo=x/y#1",
        ] {
            assert!(github_key(key).is_none(), "{key}");
        }
        assert!(linear_key("ENG-12") && linear_key("G2-1"));
        for key in [
            "eng-12",
            "ENG12",
            "ENG-",
            "-12",
            "ENG-1x",
            "ENG-12-13",
            "2G-1",
            "E NG-1",
        ] {
            assert!(!linear_key(key), "{key}");
        }
    }

    #[test]
    fn a_branch_is_named_by_the_key_and_never_by_the_words() {
        assert_eq!(branch_words("owner/repo#12").as_deref(), Some("issue-12"));
        assert_eq!(branch_words("ENG-12").as_deref(), Some("eng-12"));
        assert_eq!(branch_words("main; rm -rf /").as_deref(), None);
    }

    #[test]
    fn a_commit_is_hexadecimal_and_whole() {
        assert!(commit(&"a1".repeat(20)));
        assert!(commit(&"a1".repeat(32)));
        assert!(!commit("a1b2c3"));
        assert!(!commit(&"--".repeat(20)));
    }
}
