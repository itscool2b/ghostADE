//! The page, put together from what was kept, the projects and the chats as they are now. Nothing
//! is asked here: a chat that finishes moves its pull request at once, without a word to GitHub.

use std::collections::{HashMap, HashSet};

use ghost_protocol::Millis;
use ghost_protocol::pulls::{
    AskProblem, AskTrouble, AskedRepository, Asking, IssueRow, IssuesPage, LinearState, PullRow,
    PullsPage, WorkChat,
};
use ghost_protocol::workspace::IssueRef;

use super::facts::{Issue, Listed, Pull, State};
use super::kept::Kept;
use super::linear;
use super::places::Place;
use super::quote::Thread;
use super::shape::{self, Repository};
use super::sort::{Standing, sort};
use super::words::line;

/// How long what was merged or closed stays on the page.
const LATELY: Millis = 7 * 24 * 3600 * 1000;
/// The most rows of a page; far more than anybody reads.
const MOST: usize = 1000;

/// A project and the repositories its folders belong to.
#[derive(Debug, Clone, Default)]
pub(crate) struct ProjectPlace {
    pub(crate) id: String,
    pub(crate) repositories: Vec<Repository>,
}

/// What the page needs to know of a chat.
#[derive(Debug, Clone, Default)]
pub(crate) struct ChatFacts {
    pub(crate) id: String,
    pub(crate) title: Option<String>,
    pub(crate) working: bool,
    pub(crate) asks: bool,
    /// Ghost keeps it on its pull request until the checks pass.
    pub(crate) kept: bool,
    /// It works in a worktree of its own, so its branch is its own too.
    pub(crate) own_folder: bool,
    pub(crate) updated_at: Millis,
    pub(crate) place: Option<Place>,
    pub(crate) issue: Option<IssueRef>,
}

impl ChatFacts {
    fn shown(&self) -> WorkChat {
        WorkChat {
            id: self.id.clone(),
            title: self.title.clone(),
            working: self.working,
            asks: self.asks,
        }
    }

    /// Of two chats on the same thing: the one at work or asking, then the one with a folder of
    /// its own, then the newer.
    fn weight(&self) -> (bool, bool, Millis) {
        (self.working || self.asks, self.own_folder, self.updated_at)
    }
}

/// The repositories of the projects, each once, with the projects that work in it.
pub(crate) fn repositories(projects: &[ProjectPlace]) -> Vec<(Repository, Vec<String>)> {
    let mut found: Vec<(Repository, Vec<String>)> = Vec::new();
    for project in projects {
        for repository in &project.repositories {
            match found.iter_mut().find(|(known, _)| known == repository) {
                Some((_, ids)) => {
                    if !ids.contains(&project.id) {
                        ids.push(project.id.clone());
                    }
                }
                None => found.push((repository.clone(), vec![project.id.clone()])),
            }
        }
    }
    found
}

/// Which projects a repository belongs to, by every name it answers to: a repository that was
/// renamed says its new name, while the folder's settings still hold the old one.
struct Names<'a> {
    projects: HashMap<String, &'a [String]>,
    /// The old name of a repository that answers under a new one.
    before: HashMap<String, String>,
}

impl<'a> Names<'a> {
    fn new(
        repositories: &'a [(Repository, Vec<String>)],
        new_name: impl Fn(&str) -> Option<String>,
    ) -> Self {
        let mut projects = HashMap::new();
        let mut before = HashMap::new();
        for (repository, ids) in repositories {
            projects.insert(repository.key().to_owned(), ids.as_slice());
            if let Some(name) = new_name(repository.key()).and_then(|name| Repository::parse(&name))
                && name != *repository
            {
                projects
                    .entry(name.key().to_owned())
                    .or_insert(ids.as_slice());
                before.insert(name.key().to_owned(), repository.key().to_owned());
            }
        }
        Self { projects, before }
    }

    fn of(&self, repository: Option<&Repository>) -> &'a [String] {
        repository
            .and_then(|repository| self.projects.get(repository.key()).copied())
            .unwrap_or_default()
    }

    /// Whether a folder's repositories hold `repository`, whichever of its names they know.
    fn holds(&self, folder: &[Repository], repository: &Repository) -> bool {
        folder.contains(repository)
            || self
                .before
                .get(repository.key())
                .is_some_and(|old| folder.iter().any(|known| known.key() == old))
    }

    /// Whether what a chat was started from is this one. A number says so only together with its
    /// repository, by the name of that day or by the one it has now.
    fn marks(&self, mark: &IssueRef, repository: &Repository, number: u32) -> bool {
        mark.source == "github"
            && shape::github_key(&mark.key).is_some_and(|(place, of)| {
                of == number && self.holds(std::slice::from_ref(&place), repository)
            })
    }
}

fn chat_on<'c>(
    chats: &'c [ChatFacts],
    names: &Names,
    repository: &Repository,
    pull: &Pull,
) -> Option<&'c ChatFacts> {
    let home = match &pull.home {
        Some(home) => Repository::parse(home),
        None => (!pull.cross).then(|| repository.clone()),
    };
    chats
        .iter()
        .filter(|chat| {
            let named = chat
                .issue
                .as_ref()
                .is_some_and(|mark| mark.pull && names.marks(mark, repository, pull.number));
            named
                || chat.place.as_ref().is_some_and(|place| {
                    place.on(&pull.branch)
                        && home
                            .as_ref()
                            .is_some_and(|home| names.holds(&place.repositories, home))
                })
        })
        .max_by_key(|chat| chat.weight())
}

/// What a pull request's repository is to the person.
#[derive(Clone, Copy)]
struct Rights {
    owned: bool,
    may_merge: bool,
    asked: bool,
}

fn pull_row(
    repository: &Repository,
    pull: &Pull,
    rights: Rights,
    names: &Names,
    chats: &[ChatFacts],
) -> PullRow {
    let chat = chat_on(chats, names, repository, pull);
    let home = pull.home.as_deref().and_then(Repository::parse);
    let mine = pull.authored || chat.is_some();
    // What was said about an older commit says nothing about this one.
    let detail = pull
        .detail
        .as_ref()
        .filter(|detail| detail.head == pull.head);
    let (group, reasons) = sort(&Standing {
        state: pull.state,
        draft: pull.draft,
        mine,
        owned: rights.owned,
        may_merge: rights.may_merge,
        asked: rights.asked,
        reviewed: detail.is_some_and(|detail| detail.reviewed),
        review: pull.review,
        merge: detail.map(|detail| detail.merge),
        checks: detail.map(|detail| detail.checks).unwrap_or_default(),
        chat_asks: chat.is_some_and(|chat| chat.asks),
        chat_works: chat.is_some_and(|chat| chat.working),
        kept: chat.is_some_and(|chat| chat.kept),
    });
    let mut project_ids = names.of(Some(repository)).to_vec();
    for id in names.of(home.as_ref()) {
        if !project_ids.contains(id) {
            project_ids.push(id.clone());
        }
    }
    PullRow {
        repository: repository.name().into(),
        number: pull.number,
        title: pull.title.clone(),
        url: shape::pull_url(repository, pull.number),
        author: pull.author.clone(),
        mine,
        branch: line(&pull.branch, 120),
        base: line(&pull.base, 120),
        // Its commits may be anybody's unless they are in a repository one of the projects uses.
        fork: pull.cross && names.of(home.as_ref()).is_empty(),
        group,
        reasons,
        checks: detail.map(|detail| detail.checks),
        review: pull.review,
        opened_at: pull.opened_at,
        ended_at: pull.ended_at.filter(|_| pull.state != State::Open),
        project_ids,
        chat: chat.map(ChatFacts::shown),
    }
}

/// What the page says about each repository that was asked.
fn asked<Row>(
    repositories: &[(Repository, Vec<String>)],
    known: &HashMap<String, Listed<Row>>,
    open: impl Fn(&Row) -> bool,
) -> Vec<AskedRepository> {
    repositories
        .iter()
        .map(|(repository, project_ids)| {
            let listed = known.get(repository.key());
            AskedRepository {
                name: listed
                    .map_or(repository.name(), |listed| &listed.name)
                    .into(),
                project_ids: project_ids.clone(),
                asked_at: listed.and_then(|listed| listed.asked_at),
                problem: listed.and_then(|listed| listed.problem.clone()),
                open: listed.map_or(0, |listed| listed.open),
                listed: listed.map_or(0, |listed| {
                    listed.rows.iter().filter(|row| open(row)).count() as u32
                }),
            }
        })
        .collect()
}

fn latest(times: impl Iterator<Item = Option<Millis>>) -> Option<Millis> {
    times.flatten().max()
}

/// Nothing here is on GitHub, so there is nothing to ask it.
pub(crate) fn no_repository() -> AskProblem {
    AskProblem {
        kind: AskTrouble::NoRepository,
        text: "None of your projects has a repository on GitHub. Publish one from its Git menu, or add a folder you cloned from there.".into(),
        until: None,
    }
}

/// How the last ask went, and the one under way.
#[derive(Debug, Clone, Default)]
pub(crate) struct Asked {
    pub(crate) problem: Option<AskProblem>,
    pub(crate) asking: Option<Asking>,
}

pub(crate) fn pulls_page(
    kept: &Kept,
    projects: &[ProjectPlace],
    chats: &[ChatFacts],
    now_asked: Asked,
    now: Millis,
) -> PullsPage {
    let repositories = repositories(projects);
    let names = Names::new(&repositories, |key| {
        kept.pulls.get(key).map(|listed| listed.name.clone())
    });
    let asked_for: HashSet<&str> = kept
        .mine
        .iter()
        .filter(|mine| mine.asked)
        .map(|mine| mine.pull.id.as_str())
        .collect();
    let mut pulls = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |repository: &Repository, pull: &Pull, rights: Rights| {
        if pull.state != State::Open && pull.ended_at.is_none_or(|ended| ended < now - LATELY) {
            return;
        }
        if seen.insert((repository.key().to_owned(), pull.number)) {
            let row = pull_row(repository, pull, rights, &names, chats);
            pulls.push((pull.ended_at.unwrap_or(pull.updated_at), row));
        }
    };
    for (repository, _) in &repositories {
        let Some(listed) = kept.pulls.get(repository.key()) else {
            continue;
        };
        let Some(name) = Repository::parse(&listed.name) else {
            continue;
        };
        for pull in &listed.rows {
            let rights = Rights {
                owned: listed.owned,
                may_merge: listed.may_merge,
                asked: asked_for.contains(pull.id.as_str()),
            };
            add(&name, pull, rights);
        }
    }
    // One's own that no list above holds: in the repository a copy came from, or far down a long
    // list. Where a list is whole it knows better, so what it no longer has is over.
    for mine in &kept.mine {
        let Some(repository) = Repository::parse(&mine.repository) else {
            continue;
        };
        let home = mine.pull.home.as_deref().and_then(Repository::parse);
        if names.of(Some(&repository)).is_empty() && names.of(home.as_ref()).is_empty() {
            continue;
        }
        let whole = kept
            .pulls
            .values()
            .find(|listed| Repository::parse(&listed.name).as_ref() == Some(&repository))
            .is_some_and(|listed| {
                listed.asked_at.is_some()
                    && listed.open as usize
                        <= listed
                            .rows
                            .iter()
                            .filter(|row| row.state == State::Open)
                            .count()
            });
        if whole {
            continue;
        }
        let rights = Rights {
            owned: mine.owned,
            may_merge: mine.may_merge,
            asked: mine.asked,
        };
        add(&repository, &mine.pull, rights);
    }
    pulls.sort_by(|(a_at, a), (b_at, b)| {
        (a.group, b_at, &a.repository, a.number).cmp(&(b.group, a_at, &b.repository, b.number))
    });
    PullsPage {
        pulls: pulls.into_iter().map(|(_, row)| row).take(MOST).collect(),
        asked_at: latest(
            repositories
                .iter()
                .map(|(repository, _)| kept.pulls.get(repository.key())?.asked_at),
        ),
        repositories: asked(&repositories, &kept.pulls, |pull| pull.state == State::Open),
        problem: if repositories.is_empty() {
            Some(no_repository())
        } else {
            now_asked.problem
        },
        asking: now_asked.asking,
    }
}

/// The chat started from an issue: of several the one at work, then the newest.
fn chat_from<'c>(chats: &'c [ChatFacts], names: &Names, issue: &IssueRef) -> Option<&'c ChatFacts> {
    let place = shape::github_key(&issue.key).filter(|_| issue.source == "github");
    chats
        .iter()
        .filter(|chat| {
            chat.issue.as_ref().is_some_and(|mark| {
                mark.pull == issue.pull
                    && match &place {
                        Some((repository, number)) => names.marks(mark, repository, *number),
                        None => mark.source == issue.source && mark.key == issue.key,
                    }
            })
        })
        .max_by_key(|chat| chat.weight())
}

fn github_issue_row(issue: &Issue, names: &Names, chats: &[ChatFacts]) -> Option<IssueRow> {
    let repository = Repository::parse(&issue.repository)?;
    let named = IssueRef {
        source: "github".into(),
        key: format!("{}#{}", repository.name(), issue.number),
        title: issue.title.clone(),
        url: shape::issue_url(&repository, issue.number),
        pull: false,
    };
    Some(IssueRow {
        chat: chat_from(chats, names, &named).map(ChatFacts::shown),
        issue: named,
        place: repository.name().into(),
        author: issue.author.clone(),
        labels: issue.labels.clone(),
        assigned: issue.assigned,
        opened_at: issue.opened_at,
        updated_at: issue.updated_at,
        project_ids: names.of(Some(&repository)).to_vec(),
    })
}

fn linear_issue_row(
    issue: &linear::Issue,
    workspace: &str,
    names: &Names,
    chats: &[ChatFacts],
) -> IssueRow {
    let named = IssueRef {
        source: "linear".into(),
        key: issue.key.clone(),
        title: issue.title.clone(),
        url: linear::url(workspace, &issue.key),
        pull: false,
    };
    IssueRow {
        chat: chat_from(chats, names, &named).map(ChatFacts::shown),
        issue: named,
        place: issue.team.clone(),
        author: issue.author.clone(),
        labels: issue.labels.clone(),
        assigned: issue.assigned,
        opened_at: issue.opened_at,
        updated_at: issue.updated_at,
        project_ids: Vec::new(),
    }
}

/// What a search found, as rows: on GitHub, in Linear's workspace, and one that was read whole
/// because its number or its address was asked for.
#[derive(Default)]
pub(crate) struct Found {
    pub(crate) github: Vec<Issue>,
    pub(crate) linear: Option<(String, Vec<linear::Issue>)>,
    pub(crate) thread: Option<Thread>,
}

pub(crate) fn found_rows(
    found: &Found,
    projects: &[ProjectPlace],
    kept: &Kept,
    chats: &[ChatFacts],
) -> Vec<IssueRow> {
    let repositories = repositories(projects);
    let names = Names::new(&repositories, |key| {
        kept.issues.get(key).map(|listed| listed.name.clone())
    });
    let thread = found.thread.iter().map(|thread| {
        let place = shape::github_key(&thread.issue.key).map(|(repository, _)| repository);
        IssueRow {
            chat: chat_from(chats, &names, &thread.issue).map(ChatFacts::shown),
            issue: thread.issue.clone(),
            project_ids: names.of(place.as_ref()).to_vec(),
            place: place.map_or("Linear".into(), |place| place.name().into()),
            author: thread.author.clone(),
            labels: thread.labels.clone(),
            assigned: false,
            opened_at: thread.opened_at,
            updated_at: thread.opened_at,
        }
    });
    let github = found
        .github
        .iter()
        .filter_map(|issue| github_issue_row(issue, &names, chats));
    let linear = found.linear.iter().flat_map(|(workspace, issues)| {
        issues
            .iter()
            .map(|issue| linear_issue_row(issue, workspace, &names, chats))
    });
    thread.chain(github).chain(linear).collect()
}

pub(crate) fn issues_page(
    kept: &Kept,
    projects: &[ProjectPlace],
    chats: &[ChatFacts],
    now_asked: Asked,
    mut linear: LinearState,
    workspace: Option<&str>,
) -> IssuesPage {
    let repositories = repositories(projects);
    let names = Names::new(&repositories, |key| {
        kept.issues.get(key).map(|listed| listed.name.clone())
    });
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    let whole = |name: &str| {
        kept.issues.values().any(|listed| {
            listed.name.eq_ignore_ascii_case(name)
                && listed.asked_at.is_some()
                && listed.open as usize <= listed.rows.len()
        })
    };
    for issue in repositories
        .iter()
        .filter_map(|(repository, _)| kept.issues.get(repository.key()))
        .flat_map(|listed| &listed.rows)
        // Assigned ones a whole list no longer has are closed by now.
        .chain(
            kept.assigned
                .iter()
                .filter(|issue| !whole(&issue.repository)),
        )
    {
        if let Some(row) = github_issue_row(issue, &names, chats)
            && seen.insert(row.issue.key.to_ascii_lowercase())
        {
            issues.push(row);
        }
    }
    if let (Some(known), Some(workspace)) = (&kept.linear, workspace) {
        issues.extend(
            known
                .issues
                .iter()
                .map(|issue| linear_issue_row(issue, workspace, &names, chats)),
        );
        linear.teams = known.teams.clone();
        linear.more = known.more;
    }
    // One's own first, then what changed last.
    issues.sort_by(|a, b| {
        (b.assigned, b.updated_at, &a.issue.key).cmp(&(a.assigned, a.updated_at, &b.issue.key))
    });
    issues.truncate(MOST);
    let asked_at = latest(
        repositories
            .iter()
            .map(|(repository, _)| kept.issues.get(repository.key())?.asked_at)
            .chain([kept
                .linear
                .as_ref()
                .filter(|_| workspace.is_some())
                .and_then(|linear| linear.asked_at)]),
    );
    IssuesPage {
        issues,
        problem: if repositories.is_empty() && workspace.is_none() {
            Some(no_repository())
        } else {
            now_asked.problem
        },
        repositories: asked(&repositories, &kept.issues, |_| true),
        asking: now_asked.asking,
        asked_at,
        linear,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pulls::facts::{Detail, Merge, Mine};
    use ghost_protocol::pulls::{PullChecks, PullGroup, PullReason, PullReview};

    const NOW: Millis = 1_800_000_000_000;

    pub(crate) fn pull(number: u32, branch: &str) -> Pull {
        let head = format!("{number:040x}");
        Pull {
            id: format!("PR_{number}"),
            number,
            title: format!("Pull {number}"),
            author: "ana".into(),
            authored: true,
            state: State::Open,
            draft: false,
            opened_at: NOW - 5000,
            updated_at: NOW - i64::from(number),
            ended_at: None,
            branch: branch.into(),
            base: "main".into(),
            home: Some("me/tool".into()),
            cross: false,
            review: PullReview::None,
            detail: Some(Detail {
                asked_at: NOW,
                head: head.clone(),
                merge: Merge::Clean,
                reviewed: false,
                checks: PullChecks {
                    total: 1,
                    passed: 1,
                    ..Default::default()
                },
            }),
            head,
        }
    }

    fn repository(name: &str) -> Repository {
        Repository::parse(name).unwrap()
    }

    fn project(id: &str, repositories: &[&str]) -> ProjectPlace {
        ProjectPlace {
            id: id.into(),
            repositories: repositories.iter().map(|name| repository(name)).collect(),
        }
    }

    fn listed(name: &str, rows: Vec<Pull>) -> Listed<Pull> {
        Listed {
            asked_at: Some(NOW),
            open: rows.iter().filter(|pull| pull.state == State::Open).count() as u32,
            owned: true,
            may_merge: true,
            rows,
            ..Listed::nothing(&repository(name))
        }
    }

    fn chat(id: &str, branch: &str, repositories: &[&str]) -> ChatFacts {
        ChatFacts {
            id: id.into(),
            title: Some(format!("Chat {id}")),
            updated_at: 1,
            place: Some(Place {
                repositories: repositories.iter().map(|name| repository(name)).collect(),
                branch: Some(branch.into()),
                follows: None,
            }),
            ..ChatFacts::default()
        }
    }

    fn page(kept: &Kept, projects: &[ProjectPlace], chats: &[ChatFacts]) -> PullsPage {
        pulls_page(kept, projects, chats, Asked::default(), NOW)
    }

    fn numbers(page: &PullsPage) -> Vec<u32> {
        page.pulls.iter().map(|row| row.number).collect()
    }

    #[test]
    fn each_pull_request_finds_the_chat_on_its_branch() {
        let mut kept = Kept::default();
        kept.pulls.insert(
            "me/tool".into(),
            listed(
                "me/tool",
                vec![pull(1, "fix"), pull(2, "other"), pull(3, "main")],
            ),
        );
        let mut busy = chat("busy", "fix", &["me/tool"]);
        busy.working = true;
        let mut newer = chat("newer", "fix", &["me/tool"]);
        newer.updated_at = 9;
        let elsewhere = chat("elsewhere", "other", &["them/tool"]);
        let mut detached = chat("detached", "other", &["me/tool"]);
        detached.place.as_mut().unwrap().branch = None;
        let projects = [project("p", &["me/tool"])];
        let found = page(
            &kept,
            &projects,
            &[newer.clone(), busy, elsewhere, detached],
        );
        let on = |number: u32, page: &PullsPage| {
            page.pulls
                .iter()
                .find(|row| row.number == number)
                .unwrap()
                .chat
                .as_ref()
                .map(|chat| chat.id.clone())
        };
        assert_eq!(on(1, &found).as_deref(), Some("busy"));
        assert_eq!(
            on(2, &found),
            None,
            "a branch of the same name in another repository"
        );
        let row = found.pulls.iter().find(|row| row.number == 1).unwrap();
        assert_eq!(
            (row.group, row.reasons[0]),
            (PullGroup::Working, PullReason::AgentAtWork)
        );
        // Its own worktree weighs more than a newer chat in the project's folder.
        let mut own = chat("own", "fix", &["me/tool"]);
        own.own_folder = true;
        assert_eq!(
            on(1, &page(&kept, &projects, &[newer, own])).as_deref(),
            Some("own")
        );
        // A chat that reviews without the branch is known by its mark.
        let mut review = chat("review", "ghost/review-3", &["me/tool"]);
        review.issue = Some(IssueRef {
            source: "github".into(),
            key: "Me/Tool#3".into(),
            title: String::new(),
            url: String::new(),
            pull: true,
        });
        assert_eq!(
            on(3, &page(&kept, &projects, &[review.clone()])).as_deref(),
            Some("review")
        );
        review.issue.as_mut().unwrap().pull = false;
        assert_eq!(
            on(3, &page(&kept, &projects, &[review])),
            None,
            "an issue is no pull request"
        );
    }

    #[test]
    fn a_fork_is_somebody_elses_unless_a_project_works_in_it() {
        let mut theirs = pull(1, "fix");
        (theirs.cross, theirs.home, theirs.authored) = (true, Some("stranger/tool".into()), false);
        let mut own = pull(2, "mine");
        (own.cross, own.home) = (true, Some("me/tool".into()));
        let mut gone = pull(3, "gone");
        (gone.cross, gone.home, gone.authored) = (true, None, false);
        let mut kept = Kept::default();
        kept.pulls.insert(
            "them/tool".into(),
            listed("them/tool", vec![theirs, own, gone]),
        );
        let on_its_branch = chat("c", "fix", &["me/tool", "them/tool"]);
        let found = page(
            &kept,
            &[project("p", &["me/tool", "them/tool"])],
            &[on_its_branch],
        );
        let forks: Vec<(u32, bool, bool)> = found
            .pulls
            .iter()
            .map(|row| (row.number, row.fork, row.chat.is_some()))
            .collect();
        assert!(
            forks.contains(&(1, true, false)),
            "a branch that only has the same name: {forks:?}"
        );
        assert!(forks.contains(&(2, false, false)));
        assert!(forks.contains(&(3, true, false)));
    }

    #[test]
    fn ones_own_in_the_repository_a_copy_came_from_are_listed_too() {
        let mine = |number: u32, repository: &str, home: &str| Mine {
            repository: repository.into(),
            owned: false,
            may_merge: false,
            asked: false,
            pull: Pull {
                home: Some(home.into()),
                cross: true,
                ..pull(number, "x")
            },
        };
        let kept = Kept {
            mine: vec![
                mine(1, "them/tool", "me/tool"),
                mine(2, "far/away", "me/other"),
            ],
            ..Kept::default()
        };
        let found = page(&kept, &[project("p", &["me/tool"])], &[]);
        assert_eq!(numbers(&found), [1]);
        assert_eq!(found.pulls[0].repository, "them/tool");
        assert_eq!(found.pulls[0].project_ids, ["p"]);
        assert_eq!(
            found.pulls[0].group,
            PullGroup::Waiting,
            "somebody else merges there"
        );
    }

    #[test]
    fn a_whole_list_knows_better_than_an_older_answer() {
        let mine = |number: u32, asked: bool| Mine {
            repository: "me/tool".into(),
            owned: true,
            may_merge: true,
            asked,
            pull: pull(number, "x"),
        };
        let mut kept = Kept {
            mine: vec![mine(1, true), mine(2, false)],
            ..Kept::default()
        };
        let mut theirs = pull(1, "x");
        theirs.authored = false;
        kept.pulls
            .insert("me/tool".into(), listed("me/tool", vec![theirs]));
        let projects = [project("p", &["me/tool"])];
        let found = page(&kept, &projects, &[]);
        assert_eq!(numbers(&found), [1], "the second one was merged since");
        assert_eq!(found.pulls[0].reasons, [PullReason::ReviewAsked]);
        kept.pulls.get_mut("me/tool").unwrap().open = 90;
        assert_eq!(
            numbers(&page(&kept, &projects, &[])),
            [1, 2],
            "a long list does not hold every one"
        );
    }

    #[test]
    fn what_ended_stays_a_week_and_groups_come_in_order() {
        let ended = |number: u32, state: State, ago: Millis| Pull {
            state,
            ended_at: Some(NOW - ago),
            ..pull(number, "x")
        };
        let mut draft = pull(4, "d");
        draft.draft = true;
        let mut kept = Kept::default();
        kept.pulls.insert(
            "me/tool".into(),
            listed(
                "me/tool",
                vec![
                    ended(1, State::Merged, LATELY - 1),
                    ended(2, State::Merged, LATELY + 1),
                    ended(3, State::Closed, 5),
                    draft,
                    pull(6, "a"),
                    pull(5, "b"),
                ],
            ),
        );
        let found = page(&kept, &[project("p", &["me/tool"])], &[]);
        assert_eq!(numbers(&found), [5, 6, 4, 3, 1]);
        let needs = |row: &&PullRow| row.group == PullGroup::NeedsYou;
        assert_eq!(found.pulls.iter().filter(needs).count(), 2);
        assert_eq!(
            (found.repositories[0].open, found.repositories[0].listed),
            (3, 3)
        );
    }

    #[test]
    fn a_renamed_repository_keeps_its_project_and_its_chats() {
        let mut kept = Kept::default();
        let mut renamed = pull(1, "fix");
        renamed.home = Some("me/new-name".into());
        kept.pulls
            .insert("me/tool".into(), listed("me/new-name", vec![renamed]));
        let found = page(
            &kept,
            &[project("p", &["me/tool"])],
            &[chat("c", "fix", &["me/tool"])],
        );
        assert_eq!(found.pulls[0].repository, "me/new-name");
        assert_eq!(found.pulls[0].project_ids, ["p"]);
        assert!(found.pulls[0].chat.is_some() && !found.pulls[0].fork);
    }

    /// A copy and the repository it was made from both have a number 1, and a chat is on one of
    /// them. A repository that was renamed is still the one its chats were started from.
    #[test]
    fn a_number_says_nothing_without_its_repository() {
        let mark = |key: &str, pull: bool| {
            Some(IssueRef {
                source: "github".into(),
                key: key.into(),
                title: String::new(),
                url: String::new(),
                pull,
            })
        };
        let (mut one, mut two) = (pull(1, "a"), pull(1, "b"));
        (one.id, two.id) = ("PR_a".into(), "PR_b".into());
        two.home = Some("stranger/tool".into());
        two.cross = true;
        let mut kept = Kept::default();
        kept.pulls
            .insert("me/tool".into(), listed("me/tool", vec![one]));
        kept.pulls
            .insert("them/tool".into(), listed("them/New-Name", vec![two]));
        let issue = |repository: &str| Issue {
            number: 5,
            title: "It breaks".into(),
            author: "ana".into(),
            labels: vec![],
            assigned: false,
            opened_at: 1,
            updated_at: 1,
            repository: repository.into(),
        };
        for (key, name) in [("me/tool", "me/tool"), ("them/tool", "them/New-Name")] {
            kept.issues.insert(
                key.into(),
                Listed {
                    asked_at: Some(NOW),
                    open: 1,
                    rows: vec![issue(name)],
                    ..Listed::nothing(&repository(name))
                },
            );
        }
        let projects = [project("p", &["me/tool", "them/tool"])];
        // The keys chats were marked with: before the rename, after it, and in other letters.
        for (key, wanted) in [
            ("me/tool", "me/tool"),
            ("ME/Tool", "me/tool"),
            ("them/tool", "them/New-Name"),
            ("them/new-name", "them/New-Name"),
        ] {
            let mut review = chat("review", "ghost/review-1", &["me/tool", "them/tool"]);
            review.issue = mark(&format!("{key}#1"), true);
            let found = page(&kept, &projects, &[review.clone()]);
            for row in &found.pulls {
                assert_eq!(
                    row.chat.is_some(),
                    row.repository == wanted,
                    "{key} and {}",
                    row.repository
                );
            }
            review.issue = mark(&format!("{key}#5"), false);
            let found = issues_page(
                &kept,
                &projects,
                &[review],
                Asked::default(),
                LinearState::default(),
                None,
            );
            assert_eq!(found.issues.len(), 2);
            for row in &found.issues {
                assert_eq!(
                    row.chat.is_some(),
                    row.place == wanted,
                    "{key} and {}",
                    row.place
                );
            }
        }
    }

    #[test]
    fn what_was_said_about_an_older_commit_is_not_said_about_this_one() {
        let mut pushed = pull(1, "fix");
        pushed.head = "f".repeat(40);
        let mut kept = Kept::default();
        kept.pulls
            .insert("me/tool".into(), listed("me/tool", vec![pushed]));
        let found = page(&kept, &[project("p", &["me/tool"])], &[]);
        assert_eq!(found.pulls[0].checks, None);
        assert_eq!(found.pulls[0].reasons, [PullReason::Unsettled]);
    }

    #[test]
    fn without_a_repository_the_page_says_so() {
        let found = page(&Kept::default(), &[project("p", &[])], &[]);
        assert_eq!(found.problem.unwrap().kind, AskTrouble::NoRepository);
        let linear = LinearState {
            workspace: Some("Example".into()),
            ..LinearState::default()
        };
        let issues = issues_page(
            &Kept::default(),
            &[],
            &[],
            Asked::default(),
            linear.clone(),
            Some("example"),
        );
        assert_eq!(issues.problem, None, "Linear is enough for this half");
        let issues = issues_page(&Kept::default(), &[], &[], Asked::default(), linear, None);
        assert_eq!(issues.problem.unwrap().kind, AskTrouble::NoRepository);
    }

    #[test]
    fn issues_come_from_both_places_once_each_with_their_chat() {
        let issue = |number: u32, repository: &str, assigned: bool| Issue {
            number,
            title: "It breaks".into(),
            author: "ana".into(),
            labels: vec![],
            assigned,
            opened_at: 1,
            updated_at: i64::from(number),
            repository: repository.into(),
        };
        let mut kept = Kept {
            assigned: vec![
                issue(1, "me/tool", true),
                issue(9, "far/away", true),
                issue(4, "me/tool", true),
            ],
            linear: Some(super::super::kept::KeptLinear {
                issues: vec![linear::Issue {
                    key: "ENG-3".into(),
                    title: "Slow".into(),
                    team: "Engineering".into(),
                    author: "Bo".into(),
                    labels: vec![],
                    assigned: true,
                    opened_at: 1,
                    updated_at: 5,
                }],
                more: true,
                ..Default::default()
            }),
            ..Kept::default()
        };
        kept.issues.insert(
            "me/tool".into(),
            Listed {
                asked_at: Some(NOW),
                open: 2,
                rows: vec![issue(1, "me/tool", true), issue(2, "me/tool", false)],
                ..Listed::nothing(&repository("me/tool"))
            },
        );
        let mut from = chat("from", "issue-2", &["me/tool"]);
        from.issue = Some(IssueRef {
            source: "github".into(),
            key: "me/tool#2".into(),
            title: String::new(),
            url: String::new(),
            pull: false,
        });
        let projects = [project("p", &["me/tool"])];
        let found = issues_page(
            &kept,
            &projects,
            &[from],
            Asked::default(),
            LinearState::default(),
            Some("example"),
        );
        let keys: Vec<&str> = found
            .issues
            .iter()
            .map(|row| row.issue.key.as_str())
            .collect();
        assert_eq!(
            keys,
            ["far/away#9", "ENG-3", "me/tool#1", "me/tool#2"],
            "the fourth is closed by now"
        );
        assert!(found.linear.more);
        assert_eq!(
            found.issues[1].issue.url,
            "https://linear.app/example/issue/ENG-3"
        );
        assert!(found.issues[0].project_ids.is_empty());
        assert_eq!(found.issues[3].chat.as_ref().unwrap().id, "from");
        // Without a key nothing of Linear's is shown, whatever was kept.
        let without = issues_page(
            &kept,
            &projects,
            &[],
            Asked::default(),
            LinearState::default(),
            None,
        );
        assert!(
            without
                .issues
                .iter()
                .all(|row| row.issue.source == "github")
        );
    }
}
