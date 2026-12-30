//! Asking GitHub, through GitHub CLI as the person signed it in: Ghost has no sign-in of its own.
//!
//! Every ask is one question of GitHub's GraphQL, handed to `gh api graphql` on its standard
//! input. The program's arguments are the same each time, and a repository, a number, an id or a
//! word to look for is only ever a variable of the question: nothing from outside can become an
//! argument, a part of a question or a word of a shell. There are only questions here, nothing
//! that changes anything on GitHub.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use ghost_process::{
    EnvKey, EnvResolver, HelperEnv, HelperSpec, LeftoverRegistry, find_exe, run_helper_input,
};
use ghost_protocol::Millis;
use serde_json::{Value, json};

use super::shape::Repository;
use super::trouble::Trouble;

/// How long one ask may take. GitHub itself gives up after about ten seconds.
const PATIENCE: Duration = Duration::from_secs(25);
/// The most of an answer Ghost reads. Fifty rows are far below it.
const LONGEST: usize = 4 * 1024 * 1024;

/// What `gh` left behind when it ended.
#[derive(Debug, Clone, Default)]
pub(crate) struct Raw {
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: String,
    pub(crate) code: Option<i32>,
    pub(crate) timed_out: bool,
    pub(crate) truncated: bool,
}

/// The program that asks. Tests have a stand-in that answers as the real one was seen to.
pub(crate) trait Gh: Send + Sync {
    fn run(&self, question: Vec<u8>) -> BoxFuture<'_, Result<Raw, Trouble>>;
}

pub(crate) struct GhProgram {
    env: Arc<EnvResolver>,
    registry: Arc<LeftoverRegistry>,
    /// Where it runs: Ghost's own folder, so no repository's settings are read.
    folder: PathBuf,
}

impl GhProgram {
    pub(crate) fn new(
        env: Arc<EnvResolver>,
        registry: Arc<LeftoverRegistry>,
        folder: PathBuf,
    ) -> Self {
        Self {
            env,
            registry,
            folder,
        }
    }
}

impl Gh for GhProgram {
    fn run(&self, question: Vec<u8>) -> BoxFuture<'_, Result<Raw, Trouble>> {
        Box::pin(async move {
            let mut env = (*self.env.get().await).clone();
            env.vars.retain(|key, _| {
                !key.as_os_str()
                    .to_string_lossy()
                    .to_ascii_uppercase()
                    .starts_with("GIT_")
            });
            for name in [
                "GH_REPO",
                "GH_HOST",
                "GH_DEBUG",
                "GH_FORCE_TTY",
                "GH_EDITOR",
                "GH_PAGER",
                "PAGER",
            ] {
                env.vars.remove(&EnvKey::from(name));
            }
            let program = find_exe("gh", &env.vars).ok_or(Trouble::NoProgram)?;
            let output = run_helper_input(
                &self.registry,
                HelperSpec {
                    program,
                    args: [
                        "api",
                        "--hostname",
                        "github.com",
                        "--include",
                        "--method",
                        "POST",
                        "graphql",
                        "--input",
                        "-",
                    ]
                    .map(Into::into)
                    .to_vec(),
                    cwd: self.folder.clone(),
                    env: HelperEnv::Resolved(Arc::new(env)),
                    set: vec![
                        ("GH_PROMPT_DISABLED".into(), "1".into()),
                        ("NO_COLOR".into(), "1".into()),
                        ("GH_HOST".into(), "github.com".into()),
                    ],
                    new_session: true,
                    timeout: PATIENCE,
                    max_stdout: LONGEST,
                },
                question,
            )
            .await
            .map_err(|_| Trouble::Failed)?;
            Ok(Raw {
                code: output.exit.as_ref().and_then(|exit| exit.code),
                stdout: output.stdout,
                stderr: output.stderr_tail,
                timed_out: output.timed_out,
                truncated: output.stdout_truncated,
            })
        })
    }
}

/// What GitHub said to a question.
#[derive(Debug, Clone, Default)]
pub(crate) struct Reply {
    pub(crate) data: Value,
    /// What it could not or would not say, by kind (`NOT_FOUND`, `FORBIDDEN`, ...).
    pub(crate) refused: Vec<String>,
    /// How much of this hour's allowance is left, and when the next hour begins.
    pub(crate) left: Option<u32>,
    pub(crate) resets: Option<Millis>,
}

impl Reply {
    /// Why a part of the answer is empty.
    pub(crate) fn trouble(&self) -> Trouble {
        let said = |kind: &str| self.refused.iter().any(|refused| refused == kind);
        if said("SAML") {
            Trouble::SingleSignOn
        } else if said("NOT_FOUND") || said("FORBIDDEN") || said("INSUFFICIENT_SCOPES") {
            Trouble::NoAccess
        } else {
            Trouble::Failed
        }
    }
}

/// Asks one question.
pub(crate) async fn ask(gh: &dyn Gh, question: &Value) -> Result<Reply, Trouble> {
    let raw = gh.run(question.to_string().into_bytes()).await?;
    read(&raw, crate::time::now_millis())
}

/// What `gh` printed, as an answer or the reason there is none.
pub(crate) fn read(raw: &Raw, now: Millis) -> Result<Reply, Trouble> {
    if raw.timed_out {
        return Err(Trouble::TooSlow);
    }
    if raw.truncated {
        return Err(Trouble::Failed);
    }
    let printed = String::from_utf8_lossy(&raw.stdout);
    let Some((head, body)) = printed
        .split_once("\r\n\r\n")
        .or_else(|| printed.split_once("\n\n"))
        .filter(|(head, _)| head.starts_with("HTTP/"))
    else {
        return Err(unanswered(raw));
    };
    let status: u16 = head
        .split_whitespace()
        .nth(1)
        .and_then(|status| status.parse().ok())
        .ok_or(Trouble::Failed)?;
    let header = |wanted: &str| {
        head.lines().skip(1).find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.trim()
                .eq_ignore_ascii_case(wanted)
                .then(|| value.trim().to_owned())
        })
    };
    let number = |wanted: &str| header(wanted).and_then(|value| value.parse::<u64>().ok());
    let left = number("x-ratelimit-remaining");
    let resets = number("x-ratelimit-reset")
        .map(|seconds| seconds.saturating_mul(1000) as Millis)
        .filter(|until| *until > now);
    let paused = || {
        Trouble::RateLimited(
            number("retry-after")
                .map(|seconds| now + (seconds.min(3600) * 1000) as Millis)
                .or(resets),
        )
    };
    let body: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let said = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    match status {
        200..=299 => {}
        401 => return Err(Trouble::SignedOut),
        403 | 429 if left == Some(0) || said.contains("rate limit") || status == 429 => {
            return Err(paused());
        }
        403 if header("x-github-sso").is_some() || said.contains("saml") => {
            return Err(Trouble::SingleSignOn);
        }
        403 | 404 => return Err(Trouble::NoAccess),
        _ => return Err(Trouble::Failed),
    }
    let mut refused = Vec::new();
    for error in body
        .get("errors")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(100)
    {
        let kind = error.get("type").and_then(Value::as_str).unwrap_or("OTHER");
        let words = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase();
        if kind == "RATE_LIMITED" || words.contains("rate limit") {
            return Err(paused());
        }
        refused.push(if words.contains("saml") {
            "SAML".into()
        } else {
            kind.to_owned()
        });
    }
    let reply = Reply {
        data: body.get("data").cloned().unwrap_or(Value::Null),
        refused,
        left: left.and_then(|left| u32::try_from(left).ok()),
        resets,
    };
    if !reply.data.is_object() {
        return Err(reply.trouble());
    }
    Ok(reply)
}

/// `gh` ended without an answer of GitHub's.
fn unanswered(raw: &Raw) -> Trouble {
    let said = raw.stderr.to_ascii_lowercase();
    // It ends with 4 when it needs a sign-in, whatever language its message is in one day.
    if raw.code == Some(4) || said.contains("gh auth login") {
        return Trouble::SignedOut;
    }
    if [
        "error connecting to",
        "dial tcp",
        "no such host",
        "lookup ",
        "connection refused",
        "connection reset",
        "network is unreachable",
        "tls handshake",
        "x509:",
        "proxyconnect",
        "i/o timeout",
        "unexpected eof",
    ]
    .iter()
    .any(|words| said.contains(words))
    {
        return Trouble::Offline;
    }
    Trouble::Failed
}

/// What a row of the page needs to know of a pull request before anything heavy is asked.
const PULL: &str = "fragment pull on PullRequest { id number title isDraft state createdAt updatedAt \
     mergedAt closedAt author { login } viewerDidAuthor headRefName headRefOid baseRefName \
     isCrossRepository headRepository { nameWithOwner } reviewDecision }";

const REPOSITORY: &str = "nameWithOwner viewerPermission isArchived owner { login }";

/// Everything the person has open or is asked to review, wherever it is. The page keeps those of
/// the projects here: a pull request from one's own copy of a repository stands in the other one.
pub(crate) fn mine() -> Value {
    json!({
        "query": format!(
            "query($mine: String!, $asked: String!) {{ viewer {{ login }} \
             mine: search(query: $mine, type: ISSUE, first: 50) {{ nodes {{ ...found }} }} \
             asked: search(query: $asked, type: ISSUE, first: 50) {{ nodes {{ ...found }} }} }} \
             fragment found on PullRequest {{ ...pull repository {{ {REPOSITORY} }} }} {PULL}"
        ),
        "variables": {
            "mine": "is:pr is:open archived:false author:@me sort:updated-desc",
            "asked": "is:pr is:open archived:false review-requested:@me sort:updated-desc",
        },
    })
}

/// A repository's open pull requests, those changed last first, and the ones that ended lately.
pub(crate) fn pulls(repository: &Repository) -> Value {
    json!({
        "query": format!(
            "query($owner: String!, $name: String!) {{ viewer {{ login }} \
             repository(owner: $owner, name: $name, followRenames: true) {{ {REPOSITORY} \
             open: pullRequests(states: OPEN, first: 50, orderBy: {{field: UPDATED_AT, direction: DESC}}) \
             {{ totalCount nodes {{ ...pull }} }} \
             ended: pullRequests(states: [MERGED, CLOSED], first: 30, orderBy: {{field: UPDATED_AT, direction: DESC}}) \
             {{ nodes {{ ...pull }} }} }} }} {PULL}"
        ),
        "variables": { "owner": repository.owner(), "name": repository.repository() },
    })
}

/// What decides about up to ten pull requests: whether they can be merged and how their checks
/// stand. GitHub works this out while it is asked, which is why it is asked apart and in parts.
pub(crate) const DETAILS_AT_ONCE: usize = 10;

pub(crate) fn details(ids: &[String]) -> Value {
    json!({
        "query": "query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id headRefOid mergeable \
                  mergeStateStatus viewerLatestReview { state commit { oid } } \
                  statusCheckRollup { contexts(first: 1) { \
                  checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }",
        "variables": { "ids": ids },
    })
}

const ISSUE: &str = "fragment issue on Issue { number title createdAt updatedAt author { login } \
     labels(first: 6) { nodes { name } } assignees(first: 10) { nodes { login } } \
     repository { nameWithOwner } }";

/// A repository's open issues, those changed last first.
pub(crate) fn issues(repository: &Repository) -> Value {
    json!({
        "query": format!(
            "query($owner: String!, $name: String!) {{ viewer {{ login }} \
             repository(owner: $owner, name: $name, followRenames: true) {{ {REPOSITORY} \
             issues(states: OPEN, first: 50, orderBy: {{field: UPDATED_AT, direction: DESC}}) \
             {{ totalCount nodes {{ ...issue }} }} }} }} {ISSUE}"
        ),
        "variables": { "owner": repository.owner(), "name": repository.repository() },
    })
}

/// Issues by GitHub's own search.
fn found(words: String, most: u32) -> Value {
    json!({
        "query": format!(
            "query($words: String!, $most: Int!) {{ viewer {{ login }} \
             search(query: $words, type: ISSUE, first: $most) {{ nodes {{ ...issue }} }} }} {ISSUE}"
        ),
        "variables": { "words": words, "most": most },
    })
}

/// The open issues assigned to the person, wherever they are.
pub(crate) fn assigned() -> Value {
    found(
        "is:issue is:open archived:false assignee:@me sort:updated-desc".into(),
        50,
    )
}

/// Open issues of some repositories that hold `words`. What has a meaning of its own in GitHub's
/// search is taken out of the words, so a pasted error message is looked for as words.
pub(crate) fn search(words: &str, repositories: &[Repository]) -> Value {
    let words: String = super::words::line(words, 200)
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || "-_.'/#+".contains(c) {
                c
            } else {
                ' '
            }
        })
        .collect();
    let words = words
        .split_whitespace()
        .filter(|word| !matches!(*word, "AND" | "OR" | "NOT") && !word.starts_with('-'))
        .collect::<Vec<_>>()
        .join(" ");
    let places = repositories
        .iter()
        .take(10)
        .map(|repository| format!("repo:{}", repository.name()))
        .collect::<Vec<_>>()
        .join(" ");
    found(format!("is:issue is:open {places} {words}"), 20)
}

/// One issue or pull request with what was said about it.
pub(crate) fn thread(repository: &Repository, number: u32) -> Value {
    const NOTE: &str = "author { login } authorAssociation createdAt isMinimized body";
    json!({
        "query": format!(
            "query($owner: String!, $name: String!, $number: Int!) {{ \
             repository(owner: $owner, name: $name, followRenames: true) {{ nameWithOwner \
             issueOrPullRequest(number: $number) {{ __typename \
             ... on Issue {{ number title state createdAt author {{ login }} authorAssociation body \
               labels(first: 10) {{ nodes {{ name }} }} \
               comments(last: 40) {{ totalCount nodes {{ {NOTE} }} }} }} \
             ... on PullRequest {{ number title state isDraft createdAt author {{ login }} authorAssociation body \
               headRefName baseRefName isCrossRepository headRepository {{ nameWithOwner }} \
               labels(first: 10) {{ nodes {{ name }} }} \
               comments(last: 40) {{ totalCount nodes {{ {NOTE} }} }} \
               reviews(last: 20) {{ nodes {{ state {NOTE} }} }} \
               reviewThreads(last: 50) {{ nodes {{ isResolved isOutdated path line \
                 comments(first: 10) {{ nodes {{ {NOTE} }} }} }} }} }} }} }} }}"
        ),
        "variables": { "owner": repository.owner(), "name": repository.repository(), "number": number },
    })
}

/// Where a pull request's branch is, asked again when a chat is to start on it.
pub(crate) fn branch(repository: &Repository, number: u32) -> Value {
    json!({
        "query": "query($owner: String!, $name: String!, $number: Int!) { \
                  repository(owner: $owner, name: $name, followRenames: true) { nameWithOwner \
                  pullRequest(number: $number) { number title state author { login } headRefName headRefOid baseRefName \
                  isCrossRepository headRepository { nameWithOwner } } } }",
        "variables": { "owner": repository.owner(), "name": repository.repository(), "number": number },
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Answers in order as `gh` prints them, and remembers what it was asked.
    #[derive(Default)]
    pub(crate) struct StandIn {
        pub(crate) answers: Mutex<Vec<(String, Result<Raw, Trouble>)>>,
        pub(crate) asked: Mutex<Vec<Value>>,
        /// How long each answer takes.
        pub(crate) takes: Mutex<Duration>,
    }

    impl StandIn {
        /// To a question whose text or variables hold `about`, say this, every time.
        pub(crate) fn say(&self, about: &str, answer: Result<Raw, Trouble>) {
            let mut answers = self.answers.lock().unwrap();
            answers.retain(|(known, _)| known != about);
            answers.push((about.into(), answer));
        }
        pub(crate) fn data(&self, about: &str, data: Value) {
            self.say(about, Ok(printed(200, "", &json!({ "data": data }))));
        }
        pub(crate) fn questions(&self) -> Vec<Value> {
            self.asked.lock().unwrap().clone()
        }
    }

    impl Gh for StandIn {
        fn run(&self, question: Vec<u8>) -> BoxFuture<'_, Result<Raw, Trouble>> {
            let question: Value = serde_json::from_slice(&question).expect("a question is JSON");
            let text = question.to_string();
            self.asked.lock().unwrap().push(question);
            let answer = self
                .answers
                .lock()
                .unwrap()
                .iter()
                .filter(|(about, _)| text.contains(about.as_str()))
                // The most exact description of the question wins.
                .max_by_key(|(about, _)| about.len())
                .map(|(_, answer)| answer.clone())
                .unwrap_or_else(|| panic!("nothing to say to {text}"));
            let takes = *self.takes.lock().unwrap();
            Box::pin(async move {
                if !takes.is_zero() {
                    tokio::time::sleep(takes).await;
                }
                answer
            })
        }
    }

    /// An answer the way `gh api --include` prints it.
    pub(crate) fn printed(status: u16, headers: &str, body: &Value) -> Raw {
        Raw {
            stdout: format!(
                "HTTP/2.0 {status} Whatever\r\nContent-Type: application/json; charset=utf-8\r\n{headers}\r\n{body}"
            )
            .into_bytes(),
            code: Some(i32::from(status != 200 || body.get("errors").is_some())),
            ..Raw::default()
        }
    }

    fn ended(code: i32, stderr: &str) -> Raw {
        Raw {
            code: Some(code),
            stderr: stderr.into(),
            ..Raw::default()
        }
    }

    #[test]
    fn an_answer_is_read_with_what_is_left_of_the_hour() {
        let raw = printed(
            200,
            "X-Ratelimit-Remaining: 4987\r\nX-Ratelimit-Reset: 2000\r\n",
            &json!({"data": {"viewer": {"login": "me"}}}),
        );
        let reply = read(&raw, 1_000_000).unwrap();
        assert_eq!(reply.data["viewer"]["login"], "me");
        assert_eq!((reply.left, reply.resets), (Some(4987), Some(2_000_000)));
        assert!(reply.refused.is_empty());
    }

    #[test]
    fn every_way_gh_was_seen_to_fail_has_its_own_reason() {
        // What gh 2.101 printed in each case.
        for (raw, trouble) in [
            (
                ended(
                    4,
                    "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n",
                ),
                Trouble::SignedOut,
            ),
            (
                ended(
                    1,
                    "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n",
                ),
                Trouble::Offline,
            ),
            (
                ended(
                    1,
                    "Post \"https://api.github.com/graphql\": proxyconnect tcp: dial tcp 127.0.0.1:9: connectex: No connection could be made because the target machine actively refused it.\n",
                ),
                Trouble::Offline,
            ),
            (ended(1, "something new"), Trouble::Failed),
            (
                Raw {
                    timed_out: true,
                    ..Raw::default()
                },
                Trouble::TooSlow,
            ),
            (
                Raw {
                    truncated: true,
                    ..printed(200, "", &json!({"data": {}}))
                },
                Trouble::Failed,
            ),
            (
                printed(
                    401,
                    "",
                    &json!({"message": "Bad credentials", "status": "401"}),
                ),
                Trouble::SignedOut,
            ),
            (
                printed(
                    403,
                    "X-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: 5000\r\n",
                    &json!({"message": "API rate limit exceeded"}),
                ),
                Trouble::RateLimited(Some(5_000_000)),
            ),
            (
                printed(
                    403,
                    "Retry-After: 60\r\n",
                    &json!({"message": "You have exceeded a secondary rate limit."}),
                ),
                Trouble::RateLimited(Some(1_060_000)),
            ),
            (
                printed(429, "", &json!({"message": "slow down"})),
                Trouble::RateLimited(None),
            ),
            (
                printed(
                    403,
                    "X-GitHub-SSO: required; url=https://github.com/orgs/x/sso\r\n",
                    &json!({"message": "Resource protected by organization SAML enforcement."}),
                ),
                Trouble::SingleSignOn,
            ),
            (
                printed(403, "", &json!({"message": "Forbidden"})),
                Trouble::NoAccess,
            ),
            (
                printed(502, "", &json!({"message": "Something went wrong"})),
                Trouble::Failed,
            ),
            (
                printed(
                    200,
                    "",
                    &json!({"errors": [{"type": "RATE_LIMITED", "message": "API rate limit exceeded"}]}),
                ),
                Trouble::RateLimited(None),
            ),
            (
                printed(
                    200,
                    "",
                    &json!({"data": null, "errors": [{"message": "Something went wrong while executing your query."}]}),
                ),
                Trouble::Failed,
            ),
        ] {
            let said = String::from_utf8_lossy(&raw.stdout).into_owned() + &raw.stderr;
            assert_eq!(read(&raw, 1_000_000).unwrap_err(), trouble, "{said}");
        }
    }

    #[test]
    fn a_repository_that_is_not_shown_says_why() {
        let nothing = |kind: &str, message: &str| {
            read(
                &printed(
                    200,
                    "",
                    &json!({"data": {"repository": null}, "errors": [{"type": kind, "path": ["repository"], "message": message}]}),
                ),
                0,
            )
            .unwrap()
            .trouble()
        };
        assert_eq!(
            nothing(
                "NOT_FOUND",
                "Could not resolve to a Repository with the name 'o/r'."
            ),
            Trouble::NoAccess
        );
        assert_eq!(
            nothing(
                "FORBIDDEN",
                "Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization."
            ),
            Trouble::SingleSignOn
        );
        assert_eq!(nothing("SERVICE_UNAVAILABLE", ""), Trouble::Failed);
    }

    #[test]
    fn what_comes_from_outside_is_a_variable_and_never_a_part_of_the_question() {
        let repository = Repository::parse("owner/repo").unwrap();
        let hostile =
            "\") { viewer { login } } } mutation { x } repo:evil/evil OR -label:x \u{202E}";
        let question = search(hostile, std::slice::from_ref(&repository));
        assert!(!question["query"].as_str().unwrap().contains("mutation"));
        let words = question["variables"]["words"].as_str().unwrap();
        assert!(
            words.starts_with("is:issue is:open repo:owner/repo "),
            "{words}"
        );
        // One place to look in, whatever the words say.
        assert_eq!(words.matches(':').count(), 3, "{words}");
        assert!(!words.contains(['"', '\u{202E}']) && !words.contains(" OR "));
        for question in [
            mine(),
            pulls(&repository),
            details(&["x".into()]),
            issues(&repository),
            assigned(),
            thread(&repository, 1),
            branch(&repository, 1),
        ] {
            let query = question["query"].as_str().unwrap();
            assert!(query.starts_with("query("), "only questions: {query}");
            assert!(!query.contains("owner/repo") && !query.contains("mutation"));
            assert_eq!(query.matches('{').count(), query.matches('}').count());
        }
    }
}
