use super::*;
use std::collections::VecDeque;
use std::sync::Mutex;

/// Answers in the order given, and keeps what it was asked.
struct Scripted {
    answers: Mutex<VecDeque<Result<Vec<u8>, NoAnswer>>>,
    asked: Mutex<Vec<(Vec<String>, Keep)>>,
}

impl Scripted {
    fn new(answers: Vec<Result<Vec<u8>, NoAnswer>>) -> Scripted {
        Scripted {
            answers: Mutex::new(answers.into()),
            asked: Mutex::new(Vec::new()),
        }
    }

    fn json(answers: &[serde_json::Value]) -> Scripted {
        Scripted::new(
            answers
                .iter()
                .map(|answer| Ok(answer.to_string().into_bytes()))
                .collect(),
        )
    }
}

impl GitHub for Scripted {
    fn ask<'a>(
        &'a self,
        _folder: &'a Path,
        command: Vec<OsString>,
        keep: Keep,
    ) -> BoxFuture<'a, Result<Vec<u8>, NoAnswer>> {
        let command = command
            .iter()
            .map(|word| word.to_string_lossy().into_owned())
            .collect();
        self.asked.lock().expect("asked").push((command, keep));
        let answer = self.answers.lock().expect("answers").pop_front();
        Box::pin(async move { answer.expect("one more answer") })
    }

    fn repository_of(&self, address: &str) -> Option<String> {
        repository_from_remote(address).ok()
    }
}

fn named() -> Named {
    Named {
        repository: "o/r".into(),
        number: 214,
    }
}

const HEAD: &str = "1111111111111111111111111111111111111111";

/// A pull request as GitHub answers, changed by `change`.
fn answer(
    contexts: serde_json::Value,
    change: impl FnOnce(&mut serde_json::Value),
) -> serde_json::Value {
    let mut pull_request = serde_json::json!({
        "state": "OPEN",
        "headRefOid": HEAD,
        "headRefName": "feature",
        "baseRefName": "main",
        "baseRefOid": "2222222222222222222222222222222222222222",
        "mergeable": "MERGEABLE",
        "isCrossRepository": false,
        "headRepository": {"nameWithOwner": "o/r", "defaultBranchRef": {"name": "main"}},
        "files": {"nodes": [{"path": "src/a.ts"}]},
        "trusted": {"nodes": []},
        "everybody": {"nodes": []},
        "commits": {"nodes": [{"commit": {"oid": HEAD, "statusCheckRollup": {
            "state": "SUCCESS",
            "contexts": {"pageInfo": {"hasNextPage": false, "endCursor": null}, "nodes": contexts}
        }}}]}
    });
    change(&mut pull_request);
    serde_json::json!({"data": {"repository": {"pullRequest": pull_request}}})
}

fn run(name: &str, status: &str, conclusion: Option<&str>) -> serde_json::Value {
    serde_json::json!({
        "__typename": "CheckRun", "name": name, "status": status, "conclusion": conclusion,
        "detailsUrl": "https://github.com/o/r/actions/runs/7/job/70", "title": null, "summary": ""
    })
}

async fn look_at(answers: &[serde_json::Value]) -> Result<Look, NoAnswer> {
    look(&Scripted::json(answers), Path::new("."), &named()).await
}

#[tokio::test]
async fn a_pull_request_reads_with_its_checks_and_what_they_say() {
    let contexts = serde_json::json!([
        run("lint", "COMPLETED", Some("SUCCESS")),
        run("test", "COMPLETED", Some("FAILURE")),
        run("slow", "IN_PROGRESS", None),
        run("off", "COMPLETED", Some("SKIPPED")),
        run("stopped", "COMPLETED", Some("CANCELLED")),
        run("gate", "COMPLETED", Some("ACTION_REQUIRED")),
        run("new word", "COMPLETED", Some("SOMETHING_NEW")),
        {"__typename": "StatusContext", "context": "site", "state": "ERROR",
         "description": "Build failed", "targetUrl": "https://example.test/build"},
        {"__typename": "StatusContext", "context": "quota", "state": "PENDING",
         "description": null, "targetUrl": null},
        null,
    ]);
    let look = look_at(&[answer(contexts, |_| {})]).await.expect("a look");
    assert_eq!(look.standing, Standing::Open);
    assert_eq!(
        (look.branch.as_str(), look.head.as_str()),
        ("feature", HEAD)
    );
    assert_eq!(look.head_repository.as_deref(), Some("o/r"));
    assert_eq!((look.merges, look.from_main), (Some(true), false));
    assert_eq!(look.files, ["src/a.ts"]);
    let outcomes: Vec<(&str, Outcome)> = look
        .checks
        .iter()
        .map(|check| (check.name.as_str(), check.outcome))
        .collect();
    use Outcome::{Failed, Halted, Passed, Waiting};
    assert_eq!(
        outcomes,
        [
            ("lint", Passed),
            ("test", Failed),
            ("slow", Waiting),
            ("off", Passed),
            ("stopped", Halted),
            ("gate", Halted),
            // Never green by a word this copy does not know.
            ("new word", Failed),
            ("site", Failed),
            ("quota", Waiting),
        ]
    );
    assert_eq!(look.checks[1].job, Some(70));
    assert_eq!(look.checks[7].job, None);
    assert_eq!(look.checks[7].says, "Build failed");
}

/// Only the words of people who may push to the repository are read. The rest are counted.
#[tokio::test]
async fn only_reviewers_who_may_write_are_read() {
    let review = |id: &str, state: &str, may: bool| {
        serde_json::json!({
            "id": id, "state": state, "body": format!("words of {id}"),
            "authorCanPushToRepository": may, "author": {"login": id},
            "comments": {"nodes": [{"path": "src/a.ts", "line": null, "originalLine": 12, "body": "Rename it."}]}
        })
    };
    let look = look_at(&[answer(serde_json::json!([]), |pull_request| {
        pull_request["trusted"]["nodes"] = serde_json::json!([
            review("ana", "CHANGES_REQUESTED", true),
            // GitHub was asked for writers only; if it answers otherwise, its own word counts.
            review("mallory", "CHANGES_REQUESTED", false),
            review("bo", "APPROVED", true),
            review("cy", "DISMISSED", true),
        ]);
        pull_request["everybody"]["nodes"] = serde_json::json!([
            {"state": "CHANGES_REQUESTED", "authorCanPushToRepository": true},
            {"state": "CHANGES_REQUESTED", "authorCanPushToRepository": false},
            {"state": "CHANGES_REQUESTED", "authorCanPushToRepository": false},
            {"state": "APPROVED", "authorCanPushToRepository": false},
        ]);
    })])
    .await
    .expect("a look");
    let authors: Vec<&str> = look
        .asks
        .iter()
        .map(|review| review.author.as_str())
        .collect();
    assert_eq!(authors, ["ana"]);
    assert_eq!(look.asks[0].places[0].line, Some(12));
    assert_eq!(look.others, 2);
}

#[tokio::test]
async fn checks_are_read_page_by_page_and_never_mixed() {
    let first = |head: &str| {
        answer(
            serde_json::json!([run("one", "COMPLETED", Some("SUCCESS"))]),
            |pull_request| {
                pull_request["headRefOid"] = head.into();
                let commit = &mut pull_request["commits"]["nodes"][0]["commit"];
                commit["oid"] = head.into();
                commit["statusCheckRollup"]["contexts"]["pageInfo"] =
                    serde_json::json!({"hasNextPage": true, "endCursor": "next"});
            },
        )
    };
    let last = answer(
        serde_json::json!([run("two", "COMPLETED", Some("FAILURE"))]),
        |_| {},
    );
    let github = Scripted::json(&[first(HEAD), last.clone()]);
    let look = look(&github, Path::new("."), &named()).await.expect("both");
    assert_eq!(look.checks.len(), 2);
    {
        let asked = github.asked.lock().expect("asked");
        assert!(!asked[0].0.iter().any(|word| word.starts_with("after=")));
        assert!(asked[1].0.contains(&"after=next".to_owned()));
        assert!(asked[0].0.contains(&"number=214".to_owned()));
    }

    // The branch moved in between.
    let moved = look_at(&[first("3333333333333333333333333333333333333333"), last]).await;
    assert_eq!(moved, Err(NoAnswer::Unreachable));

    // More than are read: it is not green because the ones that were read passed.
    let many: Vec<_> = (0..PAGES).map(|_| first(HEAD)).collect();
    let look = look_at(&many).await.expect("as far as is read");
    assert!(
        look.checks
            .iter()
            .any(|check| check.outcome == Outcome::Waiting)
    );
}

#[tokio::test]
async fn what_github_has_not_worked_out_is_not_taken_for_an_answer() {
    // The commit it lists is not the branch's: just pushed.
    let behind = answer(serde_json::json!([]), |pull_request| {
        pull_request["commits"]["nodes"][0]["commit"]["oid"] = "4444".into();
    });
    assert_eq!(look_at(&[behind]).await, Err(NoAnswer::Unreachable));

    // No check has reported at all, and whether it merges is not known.
    let quiet = answer(serde_json::json!([]), |pull_request| {
        pull_request["commits"]["nodes"][0]["commit"]["statusCheckRollup"] =
            serde_json::Value::Null;
        pull_request["mergeable"] = "UNKNOWN".into();
        pull_request["headRepository"] = serde_json::Value::Null;
    });
    let look = look_at(&[quiet]).await.expect("a look");
    assert!(look.checks.is_empty());
    assert_eq!((look.merges, look.head_repository), (None, None));

    // A check the repository asks for has not begun, though every one that did has passed.
    let expected = answer(
        serde_json::json!([run("lint", "COMPLETED", Some("SUCCESS"))]),
        |pull_request| {
            pull_request["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"] =
                "EXPECTED".into();
        },
    );
    let look = look_at(&[expected]).await.expect("a look");
    assert_eq!(
        look.checks.last().expect("one more").outcome,
        Outcome::Waiting
    );

    // From the repository's own main branch, and from a fork's.
    for (fork, from_main) in [(false, true), (true, false)] {
        let main = answer(serde_json::json!([]), |pull_request| {
            pull_request["headRefName"] = "main".into();
            pull_request["isCrossRepository"] = fork.into();
        });
        assert_eq!(look_at(&[main]).await.expect("a look").from_main, from_main);
    }

    // Nothing there, or not for this sign-in.
    let nothing = serde_json::json!({"data": {"repository": {"pullRequest": null}}});
    assert_eq!(look_at(&[nothing]).await, Err(NoAnswer::Refused));
}

#[test]
fn a_pull_request_is_named_by_its_address_on_github_only() {
    let of = |url: &str| Named::of_url(url);
    assert_eq!(of("https://github.com/o/r/pull/214"), Some(named()));
    assert_eq!(named().url(), "https://github.com/o/r/pull/214");
    for other in [
        "https://github.example.com/o/r/pull/214",
        "http://github.com/o/r/pull/214",
        "https://github.com/o/r/issues/214",
        "https://github.com/o/r/pull/0",
        "https://github.com/o/r/pull/214/files",
        "https://github.com/../r/pull/214",
        "https://github.com/o/r/x/pull/214",
        "https://github.com/o/r?x/pull/214",
    ] {
        assert_eq!(of(other), None, "{other}");
    }
}

/// A check's address is outside text: it leads to a log only in the pull request's own repository.
#[test]
fn a_job_is_read_only_from_the_pull_requests_own_repository() {
    let job = |url: &str| job("o/r", url);
    assert_eq!(
        job("https://github.com/o/r/actions/runs/7/job/70"),
        Some(70)
    );
    assert_eq!(
        job("https://github.com/O/R/actions/runs/7/job/70?pr=214"),
        Some(70)
    );
    assert_eq!(
        job("https://github.com/o/r/actions/runs/7/attempts/2/job/70"),
        Some(70)
    );
    for other in [
        "https://github.com/o/other/actions/runs/7/job/70",
        "https://example.test/o/r/actions/runs/7/job/70",
        "https://github.com/o/r/actions/runs/7/job/70/../../secrets",
        "https://github.com/o/r/actions/runs/x/job/70",
        "https://github.com/o/r/runs/70",
        "",
    ] {
        assert_eq!(job(other), None, "{other}");
    }
}

#[test]
fn a_log_ends_at_its_last_error_without_times_colours_and_marks() {
    let log = "\u{feff}2026-12-30T10:20:30.1234567Z ##[group]Run npm test\r\n\
        2026-12-30T10:20:30.1234567Z \u{1b}[36;1mnpm test\u{1b}[0m\r\n\
        2026-12-30T10:20:30.1234567Z ##[endgroup]\n\
        2026-12-30T10:20:31.0000000Z \n\
        2026-12-30T10:20:31.0000000Z \n\
        2026-12-30T10:20:31.0000000Z  10%\r 50%\r100%\n\
        2026-12-30T10:20:32.0000000Z expected 2026-12-30 to be tomorrow\n\
        2026-12-30T10:20:33.0000000Z ##[error]Process completed with exit code 1.\n\
        2026-12-30T10:20:34.0000000Z Post job cleanup.\n\
        2026-12-30T10:20:35.0000000Z [command]git config --unset x\n";
    assert_eq!(
        log_end(log, 10_000),
        "Run npm test\nnpm test\n\n100%\nexpected 2026-12-30 to be tomorrow\nError: Process completed with exit code 1."
    );
    // Whole lines from the end, never more than asked for.
    assert_eq!(
        log_end(log, 60),
        "Error: Process completed with exit code 1."
    );
    // Without an error of its own, its end.
    assert_eq!(log_end("one\ntwo\n", 100), "one\ntwo");
    assert_eq!(log_end("", 100), "");
}

#[tokio::test]
async fn a_failed_jobs_log_is_asked_for_by_its_end() {
    let github = Scripted::new(vec![Ok(b"##[error]No\n".to_vec())]);
    let end = log(&github, Path::new("."), &named(), 70, 100).await;
    assert_eq!(end.as_deref(), Some("Error: No"));
    assert_eq!(
        github.asked.lock().expect("asked")[0],
        (
            vec!["api".to_owned(), "repos/o/r/actions/jobs/70/logs".into()],
            Keep::End(LOG_READ)
        )
    );
    let gone = Scripted::new(vec![Err(NoAnswer::Refused)]);
    assert_eq!(log(&gone, Path::new("."), &named(), 70, 100).await, None);
}

#[test]
fn the_same_failure_reads_the_same_from_run_to_run() {
    let print = |text: &str| fingerprint(&[text.to_owned()]);
    assert_eq!(
        print("test a.rs failed in 12ms at 10:20:30 (3f2a9c1d)\n1 failed; finished in 3.42s"),
        print("test a.rs  failed in 900ms at 11:00:01 (77aa01bc)\n1 failed; finished in 8s"),
    );
    // Less that fails, or in another place, is another failure.
    for (before, after) in [
        ("2 failed", "1 failed"),
        ("src/a.ts:12:5 no-unused", "src/a.ts:30:1 no-unused"),
        ("12:5 no-unused", "30:1 no-unused"),
        ("test a failed", "test b failed"),
    ] {
        assert_ne!(print(before), print(after), "{before}");
    }
    // What stands in one part is not taken for the next one's.
    assert_ne!(
        fingerprint(&["a".into(), "b".into()]),
        fingerprint(&["a\nb".into()])
    );
}

#[test]
fn why_github_cli_did_not_answer_is_told_apart() {
    for (code, said, expected) in [
        (
            Some(4),
            "To get started with GitHub CLI, please run:  gh auth login",
            NoAnswer::SignedOut,
        ),
        (
            Some(1),
            "gh: Bad credentials (HTTP 401)",
            NoAnswer::SignedOut,
        ),
        (
            Some(1),
            "no pull requests found for branch \"x\"",
            NoAnswer::Refused,
        ),
        (
            Some(1),
            "gh: Could not resolve to a PullRequest with the number of 9.",
            NoAnswer::Refused,
        ),
        (Some(1), "gh: Not Found (HTTP 404)", NoAnswer::Refused),
        (
            Some(1),
            "gh: API rate limit exceeded for user (HTTP 403)",
            NoAnswer::Unreachable,
        ),
        (
            Some(1),
            "error connecting to api.github.com",
            NoAnswer::Unreachable,
        ),
        (Some(1), "gh: HTTP 502", NoAnswer::Unreachable),
        (None, "", NoAnswer::Unreachable),
    ] {
        assert_eq!(why(code, said), expected, "{said}");
    }
}
