//! What Ghost keeps of an answer: the few facts a row is made of, checked and cut.

use std::collections::HashSet;

use ghost_protocol::Millis;
use ghost_protocol::pulls::{AskProblem, PullChecks, PullReview};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::shape::{self, Repository};
use super::words::line;

const TITLE: usize = 200;
const NAME: usize = 60;
/// Git allows longer names, but no page needs more of one.
const BRANCH: usize = 250;

/// What a repository said, with the rows it listed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Listed<Row> {
    /// As GitHub spells it today; a renamed repository answers under its new name.
    pub(crate) name: String,
    /// When it last answered.
    pub(crate) asked_at: Option<Millis>,
    /// How many are open in all.
    pub(crate) open: u32,
    /// It is the person's own.
    pub(crate) owned: bool,
    /// The person may merge there.
    pub(crate) may_merge: bool,
    pub(crate) rows: Vec<Row>,
    /// Why it did not answer the last time it was asked.
    #[serde(default)]
    pub(crate) problem: Option<AskProblem>,
}

impl<Row> Listed<Row> {
    pub(crate) fn nothing(repository: &Repository) -> Self {
        Self {
            name: repository.name().into(),
            asked_at: None,
            open: 0,
            owned: false,
            may_merge: false,
            rows: Vec::new(),
            problem: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum State {
    Open,
    Merged,
    Closed,
}

/// What GitHub says about merging it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Merge {
    /// Nothing stands in the way.
    Clean,
    /// It could be merged, though a check that does not have to pass has not.
    Unstable,
    /// The branch has to be brought up to date first.
    Behind,
    /// The repository's rules hold it.
    Blocked,
    Conflicts,
    /// Not worked out yet.
    Unknown,
}

/// What takes GitHub longer to say about a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Detail {
    pub(crate) asked_at: Millis,
    /// The commit this was said about.
    pub(crate) head: String,
    pub(crate) merge: Merge,
    /// The person has reviewed this very commit.
    pub(crate) reviewed: bool,
    pub(crate) checks: PullChecks,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Pull {
    /// GitHub's own id for it, to ask about it again.
    pub(crate) id: String,
    pub(crate) number: u32,
    pub(crate) title: String,
    pub(crate) author: String,
    /// The person opened it.
    pub(crate) authored: bool,
    pub(crate) state: State,
    pub(crate) draft: bool,
    pub(crate) opened_at: Millis,
    pub(crate) updated_at: Millis,
    pub(crate) ended_at: Option<Millis>,
    /// As Git has it; cut only for showing.
    pub(crate) branch: String,
    pub(crate) base: String,
    pub(crate) head: String,
    /// The repository its branch is in, unless that is gone.
    pub(crate) home: Option<String>,
    /// That is another repository than the one it goes to.
    pub(crate) cross: bool,
    pub(crate) review: PullReview,
    #[serde(default)]
    pub(crate) detail: Option<Detail>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Issue {
    pub(crate) number: u32,
    pub(crate) title: String,
    pub(crate) author: String,
    pub(crate) labels: Vec<String>,
    pub(crate) assigned: bool,
    pub(crate) opened_at: Millis,
    pub(crate) updated_at: Millis,
    /// The repository it is in.
    pub(crate) repository: String,
}

/// One of the person's own pull requests, wherever it stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Mine {
    /// Where it would be merged.
    pub(crate) repository: String,
    pub(crate) owned: bool,
    pub(crate) may_merge: bool,
    /// The person's review is asked for.
    pub(crate) asked: bool,
    pub(crate) pull: Pull,
}

pub(crate) fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

pub(crate) fn time(value: &Value, key: &str) -> Option<Millis> {
    value
        .get(key)
        .and_then(Value::as_str)
        .and_then(crate::session::rfc3339_millis)
}

pub(crate) fn number(value: &Value, key: &str) -> Option<u32> {
    value
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|number| u32::try_from(number).ok())
}

pub(crate) fn nodes<'a>(value: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    value
        .get(key)
        .and_then(|list| list.get("nodes"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|node| node.is_object())
}

/// Who wrote something. An account that is gone is GitHub's "ghost", which would read as Ghost's.
pub(crate) fn author(value: &Value) -> String {
    match value
        .get("author")
        .map(|author| text(author, "login"))
        .filter(|login| !login.is_empty())
    {
        Some(login) => line(login, NAME),
        None => "a deleted account".into(),
    }
}

pub(crate) fn labels(value: &Value) -> Vec<String> {
    nodes(value, "labels")
        .map(|label| line(text(label, "name"), NAME))
        .filter(|label| !label.is_empty())
        .take(6)
        .collect()
}

fn title(value: &Value) -> String {
    let title = line(text(value, "title"), TITLE);
    if title.is_empty() {
        "Without a title".into()
    } else {
        title
    }
}

/// GitHub's id for something: letters, digits and a few marks.
fn node_id(value: &Value) -> Option<String> {
    let id = text(value, "id");
    (!id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-=+/".contains(&byte)))
    .then(|| id.to_owned())
}

fn branch_text(value: &Value, key: &str) -> String {
    let name = text(value, key);
    if name.chars().count() > BRANCH || name.chars().any(char::is_control) {
        return String::new();
    }
    name.to_owned()
}

pub(crate) fn repository_name(value: &Value) -> Option<Repository> {
    Repository::parse(text(value, "nameWithOwner"))
}

/// A pull request's row, or nothing when it is not whole.
fn pull(value: &Value) -> Option<Pull> {
    let state = match text(value, "state") {
        "OPEN" => State::Open,
        "MERGED" => State::Merged,
        "CLOSED" => State::Closed,
        _ => return None,
    };
    let head = text(value, "headRefOid");
    let opened_at = time(value, "createdAt")?;
    Some(Pull {
        id: node_id(value)?,
        number: number(value, "number").filter(|number| *number > 0)?,
        title: title(value),
        author: author(value),
        authored: value
            .get("viewerDidAuthor")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        state,
        draft: value
            .get("isDraft")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        opened_at,
        updated_at: time(value, "updatedAt").unwrap_or(opened_at),
        ended_at: time(value, "mergedAt").or_else(|| time(value, "closedAt")),
        branch: branch_text(value, "headRefName"),
        base: branch_text(value, "baseRefName"),
        head: if shape::commit(head) {
            head.to_owned()
        } else {
            String::new()
        },
        home: value
            .get("headRepository")
            .and_then(repository_name)
            .map(|repository| repository.name().to_owned()),
        cross: value
            .get("isCrossRepository")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        review: match text(value, "reviewDecision") {
            "APPROVED" => PullReview::Approved,
            "CHANGES_REQUESTED" => PullReview::ChangesAsked,
            "REVIEW_REQUIRED" => PullReview::Required,
            _ => PullReview::None,
        },
        detail: None,
    })
}

/// Whose a repository is, and whether the person may merge there.
fn rights(repository: &Value, data: &Value) -> (bool, bool) {
    let login = |value: Option<&Value>| {
        value
            .map(|value| text(value, "login").to_ascii_lowercase())
            .filter(|login| !login.is_empty())
    };
    let owned = login(repository.get("owner"))
        .is_some_and(|owner| login(data.get("viewer")).is_some_and(|viewer| viewer == owner));
    let may_merge = matches!(
        text(repository, "viewerPermission"),
        "ADMIN" | "MAINTAIN" | "WRITE"
    ) && !repository
        .get("isArchived")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    (owned, may_merge)
}

/// A repository's pull requests, or nothing when it is not shown.
pub(crate) fn listed_pulls(data: &Value, now: Millis) -> Option<Listed<Pull>> {
    let repository = data.get("repository").filter(|value| value.is_object())?;
    let name = repository_name(repository)?;
    let (owned, may_merge) = rights(repository, data);
    let mut seen = HashSet::new();
    Some(Listed {
        name: name.name().into(),
        asked_at: Some(now),
        open: repository
            .get("open")
            .and_then(|open| number(open, "totalCount"))
            .unwrap_or(0),
        owned,
        may_merge,
        rows: nodes(repository, "open")
            .chain(nodes(repository, "ended"))
            .filter_map(pull)
            .filter(|pull| seen.insert(pull.number))
            .collect(),
        problem: None,
    })
}

/// The person's own pull requests and those they are asked to review.
pub(crate) fn mine(data: &Value) -> Vec<Mine> {
    let mut found: Vec<Mine> = Vec::new();
    for asked in [false, true] {
        for value in nodes(data, if asked { "asked" } else { "mine" }) {
            let (Some(pull), Some(place)) = (pull(value), value.get("repository")) else {
                continue;
            };
            let Some(name) = repository_name(place) else {
                continue;
            };
            let (owned, may_merge) = rights(place, data);
            match found.iter_mut().find(|known| known.pull.id == pull.id) {
                Some(known) => known.asked |= asked,
                None => found.push(Mine {
                    repository: name.name().into(),
                    owned,
                    may_merge,
                    asked,
                    pull,
                }),
            }
        }
    }
    found
}

/// How checks of one state count.
fn count(checks: &mut PullChecks, state: &str, number: u32) {
    checks.total = checks.total.saturating_add(number);
    let part = match state {
        "SUCCESS" | "NEUTRAL" | "SKIPPED" | "STALE" => &mut checks.passed,
        "FAILURE" | "ERROR" | "CANCELLED" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => {
            &mut checks.failed
        }
        _ => &mut checks.running,
    };
    *part = part.saturating_add(number);
}

/// What was said about some pull requests, by GitHub's ids.
pub(crate) fn details(data: &Value, now: Millis) -> Vec<(String, Detail)> {
    data.get("nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|value| {
            let head = text(value, "headRefOid");
            let mut checks = PullChecks::default();
            let contexts = value
                .get("statusCheckRollup")
                .and_then(|rollup| rollup.get("contexts"));
            for list in ["checkRunCountsByState", "statusContextCountsByState"] {
                for state in contexts
                    .and_then(|contexts| contexts.get(list))
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    count(
                        &mut checks,
                        text(state, "state"),
                        number(state, "count").unwrap_or(0),
                    );
                }
            }
            let review = value.get("viewerLatestReview");
            Some((
                node_id(value)?,
                Detail {
                    asked_at: now,
                    head: head.to_owned(),
                    merge: match (text(value, "mergeable"), text(value, "mergeStateStatus")) {
                        ("CONFLICTING", _) | (_, "DIRTY") => Merge::Conflicts,
                        (_, "CLEAN" | "HAS_HOOKS") => Merge::Clean,
                        (_, "UNSTABLE") => Merge::Unstable,
                        (_, "BEHIND") => Merge::Behind,
                        (_, "BLOCKED") => Merge::Blocked,
                        // A draft's state is its own word there; it can be merged once it is ready.
                        ("MERGEABLE", "DRAFT") => Merge::Blocked,
                        _ => Merge::Unknown,
                    },
                    reviewed: review.is_some_and(|review| {
                        text(review, "state") != "PENDING"
                            && review
                                .get("commit")
                                .is_some_and(|commit| text(commit, "oid") == head)
                    }),
                    checks,
                },
            ))
        })
        .collect()
}

/// An issue's row, or nothing when it is not whole.
fn issue(value: &Value, viewer: &str) -> Option<Issue> {
    let opened_at = time(value, "createdAt")?;
    Some(Issue {
        number: number(value, "number").filter(|number| *number > 0)?,
        title: title(value),
        author: author(value),
        labels: labels(value),
        assigned: !viewer.is_empty()
            && nodes(value, "assignees")
                .any(|person| text(person, "login").eq_ignore_ascii_case(viewer)),
        opened_at,
        updated_at: time(value, "updatedAt").unwrap_or(opened_at),
        repository: value
            .get("repository")
            .and_then(repository_name)?
            .name()
            .into(),
    })
}

fn viewer(data: &Value) -> &str {
    data.get("viewer")
        .map(|viewer| text(viewer, "login"))
        .unwrap_or_default()
}

pub(crate) fn listed_issues(data: &Value, now: Millis) -> Option<Listed<Issue>> {
    let repository = data.get("repository").filter(|value| value.is_object())?;
    let name = repository_name(repository)?;
    let (owned, may_merge) = rights(repository, data);
    Some(Listed {
        name: name.name().into(),
        asked_at: Some(now),
        open: repository
            .get("issues")
            .and_then(|issues| number(issues, "totalCount"))
            .unwrap_or(0),
        owned,
        may_merge,
        rows: nodes(repository, "issues")
            .filter_map(|value| issue(value, viewer(data)))
            .collect(),
        problem: None,
    })
}

pub(crate) fn found_issues(data: &Value) -> Vec<Issue> {
    nodes(data, "search")
        .filter_map(|value| issue(value, viewer(data)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(number: u32) -> Value {
        json!({
            "id": format!("PR_{number}"), "number": number, "title": "Fix the login form",
            "isDraft": false, "state": "OPEN", "createdAt": "2026-12-28T10:00:00Z",
            "updatedAt": "2026-12-29T10:00:00Z", "mergedAt": null, "closedAt": null,
            "author": {"login": "ana"}, "viewerDidAuthor": true, "headRefName": "fix/login",
            "headRefOid": "a".repeat(40), "baseRefName": "main", "isCrossRepository": false,
            "headRepository": {"nameWithOwner": "owner/repo"}, "reviewDecision": "APPROVED",
        })
    }

    #[test]
    fn a_row_is_read_whole_or_not_at_all() {
        let data = json!({
            "viewer": {"login": "Owner"},
            "repository": {
                "nameWithOwner": "owner/repo", "viewerPermission": "ADMIN", "isArchived": false,
                "owner": {"login": "owner"},
                "open": {"totalCount": 70, "nodes": [row(3), null, {"number": 4}, row(3)]},
                "ended": {"nodes": [{
                    "id": "PR_2", "number": 2, "title": "", "state": "MERGED",
                    "createdAt": "2026-12-20T10:00:00Z", "mergedAt": "2026-12-27T10:00:00Z",
                    "author": null, "headRefName": "x", "headRefOid": "not a commit",
                }]},
            },
        });
        let listed = listed_pulls(&data, 7).unwrap();
        assert!(listed.owned && listed.may_merge);
        assert_eq!((listed.open, listed.rows.len()), (70, 2));
        let first = &listed.rows[0];
        assert!(first.authored && !first.cross);
        assert_eq!(first.review, PullReview::Approved);
        let ended = &listed.rows[1];
        assert_eq!(ended.state, State::Merged);
        assert_eq!(ended.title, "Without a title");
        assert_eq!(ended.author, "a deleted account");
        assert!(
            ended.head.is_empty() && ended.cross,
            "unknown is somebody else's"
        );
        assert!(listed_pulls(&json!({"repository": null}), 7).is_none());
    }

    #[test]
    fn hostile_words_arrive_plain_and_short() {
        let mut hostile = row(1);
        hostile["title"] = json!(format!("run\n\u{202E}this <img src=x>{}", "x".repeat(900)));
        hostile["author"] = json!({"login": "a\u{200B}b\nc"});
        hostile["headRefName"] = json!("bad\u{7}name");
        hostile["headRepository"] = json!({"nameWithOwner": "../../etc"});
        let read = pull(&hostile).unwrap();
        assert!(read.title.starts_with("run this <img src=x>x"));
        assert_eq!(read.title.chars().count(), TITLE);
        assert_eq!(read.author, "ab c");
        assert_eq!((read.branch.as_str(), read.home.as_deref()), ("", None));
        // An id goes back into a question, so only what looks like one does.
        hostile["id"] = json!("PR_1\"] }");
        assert!(pull(&hostile).is_none());
    }

    #[test]
    fn checks_are_counted_by_what_they_ended_with() {
        let data = json!({"nodes": [
            {"id": "PR_1", "headRefOid": "b".repeat(40), "mergeable": "MERGEABLE", "mergeStateStatus": "UNSTABLE",
             "viewerLatestReview": {"state": "COMMENTED", "commit": {"oid": "b".repeat(40)}},
             "statusCheckRollup": {"contexts": {
                "checkRunCountsByState": [
                    {"state": "SUCCESS", "count": 5}, {"state": "SKIPPED", "count": 2},
                    {"state": "TIMED_OUT", "count": 1}, {"state": "IN_PROGRESS", "count": 3}],
                "statusContextCountsByState": [{"state": "ERROR", "count": 1}, {"state": "EXPECTED", "count": 1}]}}},
            null,
            {"id": "PR_2", "headRefOid": "c", "mergeable": "CONFLICTING", "mergeStateStatus": "DIRTY", "statusCheckRollup": null},
        ]});
        let read = details(&data, 9);
        assert_eq!(
            read[0].1.checks,
            PullChecks {
                total: 13,
                passed: 7,
                failed: 2,
                running: 4
            }
        );
        assert!(read[0].1.reviewed);
        assert_eq!(read[0].1.merge, Merge::Unstable);
        assert_eq!(
            (read[1].1.merge, read[1].1.checks.total),
            (Merge::Conflicts, 0)
        );
    }

    #[test]
    fn asked_for_and_opened_by_the_person_is_one_row() {
        let place = json!({"nameWithOwner": "them/repo", "viewerPermission": "READ", "owner": {"login": "them"}});
        let with = |number: u32| {
            let mut value = row(number);
            value["repository"] = place.clone();
            value
        };
        let found = mine(&json!({
            "viewer": {"login": "me"},
            "mine": {"nodes": [with(1), with(2)]},
            "asked": {"nodes": [with(2), with(3), {}]},
        }));
        let told: Vec<(u32, bool, bool)> = found
            .iter()
            .map(|mine| (mine.pull.number, mine.asked, mine.may_merge))
            .collect();
        assert_eq!(
            told,
            [(1, false, false), (2, true, false), (3, true, false)]
        );
    }

    #[test]
    fn an_issue_knows_whether_it_is_the_persons() {
        let data = json!({
            "viewer": {"login": "Me"},
            "search": {"nodes": [
                {"number": 12, "title": "It breaks", "createdAt": "2026-12-28T10:00:00Z", "author": {"login": "ana"},
                 "labels": {"nodes": [{"name": "bug\n"}, {"name": ""}]}, "assignees": {"nodes": [{"login": "me"}]},
                 "repository": {"nameWithOwner": "owner/repo"}},
                {"number": 13, "title": "Another", "createdAt": "2026-12-28T10:00:00Z", "repository": {"nameWithOwner": "x"}},
            ]},
        });
        let found = found_issues(&data);
        assert_eq!(found.len(), 1, "one without a repository is no row");
        assert!(found[0].assigned);
        assert_eq!(found[0].labels, ["bug"]);
        assert_eq!(found[0].updated_at, found[0].opened_at);
    }
}
