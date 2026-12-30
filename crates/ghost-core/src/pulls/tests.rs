//! The service against a stand-in GitHub and a stand-in Linear.

use super::github::tests::{StandIn, printed};
use super::*;
use crate::project_env::MemoryVault;
use futures::future::BoxFuture;
use ghost_protocol::pulls::{AskTrouble, PullGroup, PullReason};
use serde_json::{Value, json};

/// Answers every question about issues with the same ones, and remembers what it was asked.
#[derive(Default)]
pub(crate) struct LinearStandIn {
    pub(crate) refuses: Mutex<Option<Trouble>>,
    pub(crate) asked: Mutex<Vec<(String, Value)>>,
}

impl LinearApi for LinearStandIn {
    fn ask<'a>(&'a self, key: &'a str, question: Value) -> BoxFuture<'a, Result<Value, Trouble>> {
        Box::pin(async move {
            lock(&self.asked).push((key.into(), question.clone()));
            if let Some(trouble) = lock(&self.refuses).clone() {
                return Err(trouble);
            }
            let query = question["query"].as_str().unwrap();
            let issue = |number: u32, title: &str| {
                json!({"identifier": format!("ENG-{number}"), "title": title, "createdAt": "2026-12-28T10:00:00Z",
                       "team": {"name": "Engineering"}, "assignee": {"id": "u1"}, "creator": {"name": "Ana"}})
            };
            Ok(if query.contains("teams(") {
                json!({"viewer": {"id": "u1", "name": "Ana", "organization": {"name": "Example", "urlKey": "example"}},
                       "teams": {"nodes": [{"id": "t1", "name": "Engineering"}]}})
            } else if query.contains("issue(id:") {
                json!({"organization": {"urlKey": "example"}, "issue": {"identifier": question["variables"]["key"],
                       "title": "Slow list", "description": "It is slow.", "createdAt": "2026-12-28T10:00:00Z", "creator": {"name": "Ana"}}})
            } else if query.contains("team(id:") {
                json!({"viewer": {"id": "u1"}, "team": {"issues": {"nodes": [issue(7, "Of the team")], "pageInfo": {"hasNextPage": false}}}})
            } else if query.contains("searchIssues") {
                json!({"viewer": {"id": "u1"}, "searchIssues": {"nodes": [issue(8, "Found")]}})
            } else {
                json!({"viewer": {"id": "u1", "assignedIssues": {"nodes": [issue(1, "Slow list")], "pageInfo": {"hasNextPage": true}}}})
            })
        })
    }
}

pub(crate) struct Rig {
    pub(crate) dir: tempfile::TempDir,
    pub(crate) gh: Arc<StandIn>,
    pub(crate) linear: Arc<LinearStandIn>,
    pub(crate) vault: Arc<MemoryVault>,
    pub(crate) pulls: Arc<Pulls>,
}

pub(crate) fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let (gh, linear, vault) = (
        Arc::new(StandIn::default()),
        Arc::new(LinearStandIn::default()),
        Arc::new(MemoryVault::default()),
    );
    let pulls = Pulls::with(dir.path(), gh.clone(), linear.clone(), Ok(vault.clone()));
    Rig {
        dir,
        gh,
        linear,
        vault,
        pulls,
    }
}

/// A pull request the way GitHub lists it.
pub(crate) fn node(number: u32, title: &str) -> Value {
    json!({
        "id": format!("PR_{number}"), "number": number, "title": title, "isDraft": false, "state": "OPEN",
        "createdAt": "2026-12-28T10:00:00Z", "updatedAt": "2026-12-28T11:00:00Z",
        "author": {"login": "me"}, "viewerDidAuthor": true, "headRefName": format!("branch-{number}"),
        "headRefOid": format!("{number:040x}"), "baseRefName": "main", "isCrossRepository": false,
        "headRepository": {"nameWithOwner": "me/tool"}, "reviewDecision": null,
    })
}

pub(crate) fn place(name: &str) -> Value {
    json!({"nameWithOwner": name, "viewerPermission": "ADMIN", "isArchived": false, "owner": {"login": "me"}})
}

pub(crate) fn list(name: &str, nodes: Vec<Value>) -> Value {
    let mut repository = place(name);
    repository["open"] = json!({"totalCount": nodes.len(), "nodes": nodes});
    repository["ended"] = json!({"nodes": []});
    json!({"viewer": {"login": "me"}, "repository": repository})
}

fn detail(number: u32, failed: u32) -> Value {
    json!({
        "id": format!("PR_{number}"), "headRefOid": format!("{number:040x}"), "mergeable": "MERGEABLE",
        "mergeStateStatus": "CLEAN", "viewerLatestReview": null,
        "statusCheckRollup": {"contexts": {"checkRunCountsByState": [
            {"state": "SUCCESS", "count": 3}, {"state": "FAILURE", "count": failed}], "statusContextCountsByState": []}},
    })
}

/// GitHub with one repository of two pull requests, the second of which fails.
pub(crate) fn plain(gh: &StandIn) {
    gh.data(
        "review-requested:@me",
        json!({"viewer": {"login": "me"}, "mine": {"nodes": []}, "asked": {"nodes": []}}),
    );
    gh.data(
        "pullRequests(states: OPEN",
        list(
            "me/tool",
            vec![node(1, "Faster start"), node(2, "Fix the login form")],
        ),
    );
    gh.data(
        "mergeStateStatus",
        json!({"nodes": [detail(1, 0), detail(2, 1)]}),
    );
}

fn projects(names: &[&str]) -> Vec<ProjectPlace> {
    names
        .iter()
        .map(|name| ProjectPlace {
            id: format!("project of {name}"),
            repositories: vec![Repository::parse(name).unwrap()],
        })
        .collect()
}

fn want(names: &[&str], by_hand: bool) -> Want {
    Want {
        projects: projects(names),
        by_hand,
        ..Want::default()
    }
}

impl Rig {
    async fn page(&self, names: &[&str]) -> PullsPage {
        self.pulls.pulls_page(&projects(names), &[]).await
    }

    async fn issues(&self, names: &[&str]) -> IssuesPage {
        self.pulls.issues_page(&projects(names), &[]).await
    }

    /// Asks and waits until the round is over.
    async fn asked(&self, tab: PullsTab, want: Want) {
        self.pulls.refresh(tab, want).await;
        self.over(tab).await;
    }

    async fn over(&self, tab: PullsTab) {
        let mut changes = self.pulls.changes();
        while lock(&self.pulls.known).half(tab).round.is_some() {
            let _ = tokio::time::timeout(Duration::from_secs(60), changes.recv()).await;
        }
    }

    /// Waits until the file holds what is known.
    async fn kept(&self) {
        for _ in 0..500 {
            if Kept::read(&self.pulls.file).pulls == lock(&self.pulls.known).kept.pulls {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("what was learned was not written down");
    }

    fn count(&self) -> usize {
        self.gh.questions().len()
    }
}

/// Once for real, and only by hand: what GitHub says of one repository through the `gh` of this
/// computer. It only reads, and it prints counts and nothing anybody wrote.
#[tokio::test]
#[ignore = "asks GitHub through this computer's gh; GHOST_REAL_PULLS=owner/repository names one"]
async fn the_real_github_answers_for_one_repository() {
    let name = std::env::var("GHOST_REAL_PULLS").expect("GHOST_REAL_PULLS=owner/repository");
    let dir = tempfile::tempdir().unwrap();
    let env = EnvResolver::fixed(ghost_process::ResolvedEnv {
        vars: ghost_process::process_env(),
        source: ghost_process::EnvSource::Fallback {
            reason: "one real look".into(),
        },
        warnings: Vec::new(),
        resolved_at_ms: 0,
    });
    let pulls = Pulls::open(
        dir.path(),
        env,
        LeftoverRegistry::disabled(),
        Err("No key is kept here.".into()),
    );
    let names = [name.as_str()];
    let began = Instant::now();
    for tab in [PullsTab::Pulls, PullsTab::Issues] {
        pulls.refresh(tab, want(&names, true)).await;
        while lock(&pulls.known).half(tab).round.is_some() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    let took = began.elapsed();
    let page = pulls.pulls_page(&projects(&names), &[]).await;
    let issues = pulls.issues_page(&projects(&names), &[]).await;
    assert!(page.problem.is_none(), "{:?}", page.problem);
    assert!(issues.problem.is_none(), "{:?}", issues.problem);
    let of = |group| page.pulls.iter().filter(|row| row.group == group).count();
    println!(
        "{} open pull requests, {} listed: {} need the person, {} wait, {} drafts; {} ended lately; {} with checks; {} open issues, {} listed; {} ms",
        page.repositories[0].open,
        page.repositories[0].listed,
        of(PullGroup::NeedsYou),
        of(PullGroup::Waiting),
        of(PullGroup::Drafts),
        of(PullGroup::Done),
        page.pulls.iter().filter(|row| row.checks.is_some()).count(),
        issues.repositories[0].open,
        issues.repositories[0].listed,
        took.as_millis(),
    );
}

#[tokio::test(start_paused = true)]
async fn a_round_asks_lists_and_details_and_the_next_opening_shows_them_at_once() {
    let rig = rig();
    plain(&rig.gh);
    assert!(
        rig.page(&["me/tool"]).await.pulls.is_empty(),
        "nothing is known yet"
    );
    assert_eq!(rig.count(), 0, "reading the page asks nothing");
    rig.asked(PullsTab::Pulls, want(&["me/tool"], false)).await;
    assert_eq!(rig.count(), 3, "one's own, the list, the details");
    let page = rig.page(&["me/tool"]).await;
    let told: Vec<(u32, PullGroup, PullReason)> = page
        .pulls
        .iter()
        .map(|row| (row.number, row.group, row.reasons[0]))
        .collect();
    assert_eq!(
        told,
        [
            (1, PullGroup::NeedsYou, PullReason::Ready),
            (2, PullGroup::NeedsYou, PullReason::ChecksFailed)
        ]
    );
    assert_eq!(page.pulls[1].checks.unwrap().passed, 3);
    assert!(page.asked_at.is_some() && page.asking.is_none() && page.problem.is_none());

    // Another start of Ghost: the page is there before anybody asked GitHub.
    rig.kept().await;
    let again = Pulls::with(
        rig.dir.path(),
        Arc::new(StandIn::default()),
        rig.linear.clone(),
        Ok(rig.vault.clone()),
    );
    let kept = again.pulls_page(&projects(&["me/tool"]), &[]).await;
    assert_eq!(kept.pulls, page.pulls);
    // A project that left the window takes its pull requests with it.
    assert!(
        again
            .pulls_page(&projects(&["me/other"]), &[])
            .await
            .pulls
            .is_empty()
    );
}

#[tokio::test(start_paused = true)]
async fn when_github_cannot_be_asked_one_question_finds_that_out() {
    for (trouble, kind) in [
        (Trouble::NoProgram, AskTrouble::NoProgram),
        (Trouble::SignedOut, AskTrouble::SignedOut),
        (Trouble::Offline, AskTrouble::Offline),
        (
            Trouble::RateLimited(Some(i64::MAX)),
            AskTrouble::RateLimited,
        ),
    ] {
        let rig = rig();
        plain(&rig.gh);
        rig.asked(PullsTab::Pulls, want(&["me/tool"], false)).await;
        let before = rig.count();
        rig.gh.say("query", Err(trouble.clone()));
        rig.gh.say("review-requested:@me", Err(trouble.clone()));
        rig.asked(
            PullsTab::Pulls,
            want(&["me/tool", "me/other", "me/third"], true),
        )
        .await;
        assert_eq!(rig.count(), before + 1, "{trouble:?}");
        let page = rig.page(&["me/tool"]).await;
        assert_eq!(page.problem.as_ref().unwrap().kind, kind);
        assert_eq!(page.pulls.len(), 2, "what was known is still shown");
        let paused = page.problem.unwrap().until.is_some();
        // By itself it keeps the pause GitHub asked for; the person may still try.
        tokio::time::sleep(Duration::from_secs(60)).await;
        lock(&rig.pulls.known).pulls.ended = None;
        rig.asked(PullsTab::Pulls, want(&["me/tool"], false)).await;
        assert_eq!(rig.count(), before + if paused { 1 } else { 2 });
        rig.asked(PullsTab::Pulls, want(&["me/tool"], true)).await;
        assert_eq!(rig.count(), before + if paused { 2 } else { 3 });
    }
}

#[tokio::test(start_paused = true)]
async fn one_repository_that_is_not_shown_does_not_hide_the_others() {
    let rig = rig();
    plain(&rig.gh);
    rig.gh.say(
        "\"name\":\"secret\"",
        Ok(printed(200, "", &json!({"data": {"repository": null}, "errors": [{"type": "NOT_FOUND", "message": "Could not resolve to a Repository"}]}))),
    );
    rig.gh.say(
        "\"name\":\"heavy-one\"",
        Ok(printed(
            502,
            "",
            &json!({"message": "Something went wrong"}),
        )),
    );
    rig.asked(
        PullsTab::Pulls,
        want(&["me/secret", "me/heavy-one", "me/tool"], true),
    )
    .await;
    let page = rig.page(&["me/secret", "me/heavy-one", "me/tool"]).await;
    assert_eq!(page.problem, None);
    assert_eq!(page.pulls.len(), 2);
    let kinds: Vec<Option<AskTrouble>> = page
        .repositories
        .iter()
        .map(|asked| asked.problem.as_ref().map(|problem| problem.kind))
        .collect();
    assert_eq!(
        kinds,
        [Some(AskTrouble::NoAccess), Some(AskTrouble::Failed), None]
    );
    assert!(
        page.repositories[0]
            .problem
            .as_ref()
            .unwrap()
            .text
            .contains("me/secret")
    );
}

#[tokio::test(start_paused = true)]
async fn a_round_can_be_stopped_and_goes_on_where_it_was() {
    let rig = rig();
    plain(&rig.gh);
    *lock(&rig.gh.takes) = Duration::from_secs(10);
    let names = ["me/tool", "me/b", "me/c", "me/d", "me/e", "me/f"];
    rig.pulls.refresh(PullsTab::Pulls, want(&names, true)).await;
    // A second one does not begin beside it.
    rig.pulls.refresh(PullsTab::Pulls, want(&names, true)).await;
    let asking = rig.page(&names).await.asking.unwrap();
    assert_eq!((asking.done, asking.of), (0, 7));
    tokio::time::sleep(Duration::from_secs(35)).await;
    let asked = rig.count();
    rig.pulls.stop(PullsTab::Pulls).await;
    let page = rig.page(&names).await;
    assert!(page.asking.is_none() && page.problem.is_none());
    let answered: Vec<bool> = page
        .repositories
        .iter()
        .map(|asked| asked.asked_at.is_some())
        .collect();
    assert!(
        answered.contains(&true) && answered.contains(&false),
        "{answered:?}"
    );
    tokio::time::sleep(Duration::from_secs(120)).await;
    assert_eq!(rig.count(), asked, "a stopped round asks nothing more");
    rig.pulls.stop(PullsTab::Pulls).await;

    // The next round begins with those that never answered.
    *lock(&rig.gh.takes) = Duration::ZERO;
    rig.asked(PullsTab::Pulls, want(&names, false)).await;
    let first = rig.gh.questions()[asked + 1].clone();
    let never = names
        .iter()
        .zip(&answered)
        .find(|(_, answered)| !**answered)
        .unwrap()
        .0;
    assert_eq!(
        format!("me/{}", first["variables"]["name"].as_str().unwrap()),
        *never
    );
    assert!(
        rig.page(&names)
            .await
            .repositories
            .iter()
            .all(|asked| asked.asked_at.is_some())
    );
}

#[tokio::test(start_paused = true)]
async fn a_page_opened_twice_asks_once() {
    let rig = rig();
    plain(&rig.gh);
    rig.asked(PullsTab::Pulls, want(&["me/tool"], false)).await;
    let asked = rig.count();
    rig.asked(PullsTab::Pulls, want(&["me/tool"], false)).await;
    assert_eq!(rig.count(), asked, "the answers are seconds old");
    // Settled ones are not asked again by itself, only by hand.
    lock(&rig.pulls.known).pulls.ended = None;
    rig.asked(PullsTab::Pulls, want(&["me/tool"], false)).await;
    assert_eq!(rig.count(), asked + 2);
    rig.asked(PullsTab::Pulls, want(&["me/tool"], true)).await;
    assert_eq!(rig.count(), asked + 5);
}

#[tokio::test(start_paused = true)]
async fn a_github_that_never_answers_in_time_ends_the_round() {
    let rig = rig();
    rig.gh.say("query", Err(Trouble::TooSlow));
    let names = [
        "me/a", "me/b", "me/c", "me/d", "me/e", "me/f", "me/g", "me/h", "me/i",
    ];
    rig.asked(PullsTab::Pulls, want(&names, true)).await;
    assert!(
        rig.count() <= 1 + SLOW_IN_A_ROW + AT_ONCE,
        "{}",
        rig.count()
    );
    assert_eq!(
        rig.page(&names).await.problem.unwrap().kind,
        AskTrouble::Offline
    );
}

/// GitHub's allowance is the person's: their own programs need some of it too.
#[tokio::test(start_paused = true)]
async fn by_itself_the_page_leaves_some_of_the_hours_allowance() {
    let rig = rig();
    plain(&rig.gh);
    let nearly = |left: u32| {
        printed(
            200,
            &format!("X-Ratelimit-Remaining: {left}\r\nX-Ratelimit-Reset: 99999999999\r\n"),
            &json!({"data": {"viewer": {"login": "me"}, "mine": {"nodes": []}, "asked": {"nodes": []}}}),
        )
    };
    rig.gh.say("review-requested:@me", Ok(nearly(LEAVE - 1)));
    rig.asked(PullsTab::Pulls, want(&["me/tool"], false)).await;
    assert_eq!(rig.count(), 1);
    let problem = rig.page(&["me/tool"]).await.problem.unwrap();
    assert_eq!(
        (problem.kind, problem.until),
        (AskTrouble::RateLimited, Some(99_999_999_999_000))
    );
    rig.asked(PullsTab::Pulls, want(&["me/tool"], true)).await;
    assert_eq!(
        rig.page(&["me/tool"]).await.pulls.len(),
        2,
        "the person asked for it"
    );
}

#[tokio::test(start_paused = true)]
async fn whether_it_can_be_merged_is_asked_once_more_when_github_had_not_worked_it_out() {
    let rig = rig();
    plain(&rig.gh);
    let mut unknown = detail(1, 0);
    unknown["mergeable"] = json!("UNKNOWN");
    unknown["mergeStateStatus"] = json!("UNKNOWN");
    rig.gh.data(
        "mergeStateStatus",
        json!({"nodes": [unknown, detail(2, 0)]}),
    );
    rig.pulls
        .refresh(PullsTab::Pulls, want(&["me/tool"], false))
        .await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    let page = rig.page(&["me/tool"]).await;
    assert_eq!(
        page.pulls
            .iter()
            .find(|row| row.number == 1)
            .unwrap()
            .reasons,
        [PullReason::Unsettled]
    );
    rig.gh
        .data("mergeStateStatus", json!({"nodes": [detail(1, 0)]}));
    rig.over(PullsTab::Pulls).await;
    assert_eq!(
        rig.gh.questions().last().unwrap()["variables"]["ids"],
        json!(["PR_1"])
    );
    let page = rig.page(&["me/tool"]).await;
    assert!(
        page.pulls
            .iter()
            .all(|row| row.reasons == [PullReason::Ready])
    );
}

#[tokio::test(start_paused = true)]
async fn nothing_on_github_asks_nothing() {
    let rig = rig();
    let nothing = Want {
        projects: vec![ProjectPlace {
            id: "p".into(),
            repositories: vec![],
        }],
        ..Want::default()
    };
    for tab in [PullsTab::Pulls, PullsTab::Issues] {
        rig.asked(tab, nothing.clone()).await;
    }
    assert_eq!(rig.count(), 0);
}

/// GitHub with one issue in the repository and one that is only assigned.
fn issues(gh: &StandIn) {
    let issue = |number: u32, repository: &str, title: &str| {
        json!({"number": number, "title": title, "createdAt": "2026-12-28T10:00:00Z", "author": {"login": "ana"},
               "assignees": {"nodes": [{"login": "me"}]}, "repository": {"nameWithOwner": repository}})
    };
    let mut repository = place("me/tool");
    repository["issues"] = json!({"totalCount": 1, "nodes": [issue(12, "me/tool", "It breaks")]});
    gh.data(
        "issues(states: OPEN",
        json!({"viewer": {"login": "me"}, "repository": repository}),
    );
    gh.data("search(query: $words", json!({"viewer": {"login": "me"}, "search": {"nodes": [issue(12, "me/tool", "It breaks"), issue(5, "far/away", "Help")]}}));
    gh.data(
        "issueOrPullRequest",
        super::quote::tests::answer("It says no."),
    );
}

#[tokio::test(start_paused = true)]
async fn linear_is_asked_only_with_a_key_and_the_key_never_comes_back() {
    let rig = rig();
    issues(&rig.gh);
    rig.asked(PullsTab::Issues, want(&["me/tool"], false)).await;
    assert!(lock(&rig.linear.asked).is_empty());
    let page = rig.issues(&["me/tool"]).await;
    let keys: Vec<&str> = page
        .issues
        .iter()
        .map(|row| row.issue.key.as_str())
        .collect();
    assert_eq!(keys.len(), 2, "{keys:?}");
    assert_eq!(page.linear, LinearState::default());

    // What is no key of Linear's goes nowhere.
    let refused = rig
        .pulls
        .linear_connect("a password of mine".into())
        .await
        .unwrap_err();
    assert!(refused.contains("Nothing was sent") && !refused.contains("a password"));
    assert!(lock(&rig.linear.asked).is_empty());
    let key = super::linear::tests::key();
    *lock(&rig.linear.refuses) = Some(Trouble::SignedOut);
    let refused = rig.pulls.linear_connect(key.clone()).await.unwrap_err();
    assert!(refused.contains("does not accept") && !refused.contains(&key));
    assert!(
        Pulls::stored_id(rig.dir.path()).is_none(),
        "a refused key is not kept"
    );

    *lock(&rig.linear.refuses) = None;
    rig.pulls
        .linear_connect(format!("  {key}\n"))
        .await
        .unwrap();
    let page = rig.issues(&["me/tool"]).await;
    assert_eq!(page.linear.workspace.as_deref(), Some("Example"));
    assert_eq!(page.linear.teams.len(), 1);
    assert!(page.linear.more);
    assert!(page.issues.iter().any(|row| row.issue.key == "ENG-1"));
    let id = Pulls::stored_id(rig.dir.path()).unwrap();
    assert_eq!(rig.vault.load(&id).unwrap().as_deref(), Some(key.as_str()));
    // Not on the page, not in a file, not in a debug print.
    assert!(!serde_json::to_string(&page).unwrap().contains(&key));
    for file in std::fs::read_dir(rig.dir.path()).unwrap() {
        let file = file.unwrap().path();
        if file.is_file() {
            assert!(
                !String::from_utf8_lossy(&std::fs::read(&file).unwrap()).contains(&key),
                "{}",
                file.display()
            );
        }
    }

    // More, and a team's.
    rig.pulls.linear_more().await;
    let asked = lock(&rig.linear.asked).clone();
    assert!(
        asked
            .iter()
            .any(|(_, question)| question["variables"]["most"] == 100)
    );
    assert!(
        asked
            .iter()
            .all(|(sent, question)| *sent == key && !question.to_string().contains(&key))
    );
    rig.pulls.linear_team(Some("t1".into())).await.unwrap();
    let page = rig.issues(&["me/tool"]).await;
    assert_eq!(page.linear.team.as_deref(), Some("t1"));
    assert!(
        page.issues.iter().any(|row| row.issue.key == "ENG-7")
            && !page.issues.iter().any(|row| row.issue.key == "ENG-1")
    );

    // A key that stopped working says so, and its issues stay readable.
    *lock(&rig.linear.refuses) = Some(Trouble::SignedOut);
    rig.asked(PullsTab::Issues, want(&["me/tool"], true)).await;
    let page = rig.issues(&["me/tool"]).await;
    assert!(
        page.linear
            .problem
            .unwrap()
            .text
            .contains("no longer accepts")
    );
    assert_eq!(page.problem, None, "GitHub is well");
    assert!(page.issues.iter().any(|row| row.issue.key == "ENG-7"));

    rig.pulls.linear_disconnect().await.unwrap();
    let page = rig.issues(&["me/tool"]).await;
    assert_eq!(page.linear, LinearState::default());
    assert!(page.issues.iter().all(|row| row.issue.source == "github"));
    assert_eq!(rig.vault.load(&id).unwrap(), None);
    assert!(
        !std::fs::read_to_string(rig.dir.path().join("pulls.json"))
            .unwrap()
            .contains("ENG-")
    );
}

#[tokio::test(start_paused = true)]
async fn an_issue_is_found_by_words_by_number_and_by_address() {
    let rig = rig();
    issues(&rig.gh);
    let here = projects(&["me/tool"]);
    let keys = |found: &IssueSearch| {
        found
            .issues
            .iter()
            .map(|row| row.issue.key.clone())
            .collect::<Vec<_>>()
    };
    let found = rig.pulls.search("breaks", &here, &[]).await;
    assert_eq!(keys(&found), ["me/tool#12", "far/away#5"]);
    assert_eq!(found.issues[0].project_ids, ["project of me/tool"]);
    for words in [
        "#12",
        "owner/repo#12",
        "https://github.com/owner/repo/issues/12",
        " https://github.com/owner/repo/pull/12?x=1#y ",
    ] {
        let found = rig.pulls.search(words, &here, &[]).await;
        assert_eq!(keys(&found), ["owner/repo#12"], "{words}");
        assert!(found.problems.is_empty());
    }
    // Written like an issue of Linear's, and only a word as long as there is no key.
    assert_eq!(keys(&rig.pulls.search("utf-8", &here, &[]).await).len(), 2);
    rig.pulls
        .linear_connect(super::linear::tests::key())
        .await
        .unwrap();
    assert_eq!(
        keys(&rig.pulls.search("eng-12", &here, &[]).await),
        ["ENG-12"]
    );
    assert_eq!(
        keys(
            &rig.pulls
                .search("https://linear.app/example/issue/ENG-3/slow", &here, &[])
                .await
        ),
        ["ENG-3"]
    );
    assert_eq!(
        keys(&rig.pulls.search("slow", &here, &[]).await),
        ["me/tool#12", "far/away#5", "ENG-8"]
    );
    // One of the two failing leaves what the other said.
    rig.gh.say("search(query: $words", Err(Trouble::Offline));
    let found = rig.pulls.search("slow", &here, &[]).await;
    assert_eq!(keys(&found), ["ENG-8"]);
    assert_eq!(found.problems[0].kind, AskTrouble::Offline);
    for words in [
        "https://evil.example/owner/repo/issues/12",
        "https://github.com/owner/repo/issues/12a",
    ] {
        assert!(named(words, &[]).is_none(), "{words}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_issue_is_given_as_it_was_read_a_moment_ago() {
    let rig = rig();
    issues(&rig.gh);
    let pick = IssuePick {
        source: "github".into(),
        key: "owner/repo#12".into(),
        title: "whatever the window says".into(),
        pull: true,
    };
    let thread = rig.pulls.thread(&pick, false).await.unwrap();
    assert_eq!(
        thread.issue.title, "It breaks on Fridays",
        "the window's word counts for nothing"
    );
    assert!(!thread.issue.pull);
    rig.pulls.thread(&pick, false).await.unwrap();
    assert_eq!(rig.count(), 1);
    rig.pulls.thread(&pick, true).await.unwrap();
    assert_eq!(rig.count(), 2);
    rig.gh.say(
        "issueOrPullRequest",
        Ok(printed(200, "", &json!({"data": {"repository": {"nameWithOwner": "owner/repo", "issueOrPullRequest": null}}, "errors": [{"type": "NOT_FOUND"}]}))),
    );
    let problem = rig.pulls.thread(&pick, true).await.unwrap_err();
    assert!(problem.text.contains("owner/repo#12"), "{}", problem.text);
    for (source, key) in [
        ("github", "owner/repo"),
        ("linear", "eng;12"),
        ("jira", "A-1"),
        ("linear", "ENG-1"),
    ] {
        let pick = IssuePick {
            source: source.into(),
            key: key.into(),
            title: String::new(),
            pull: false,
        };
        assert!(
            rig.pulls.thread(&pick, false).await.is_err(),
            "{source} {key}"
        );
    }
    assert!(lock(&rig.linear.asked).is_empty());
}
