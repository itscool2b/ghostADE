//! What GitHub says about one pull request, for a chat that keeps working on it until it is green
//! (`session/until_green.rs`): how its checks stand, who asks for changes, whether it still merges
//! with its base, and the end of a failed job's log. Read with GitHub CLI (`gh`) as the person is
//! signed in on this computer. Nothing here writes to GitHub.
//!
//! Everything read here was written by somebody else: names, logs, reviews. It is data, and whoever
//! hands it on quotes it as such. Whose review counts is decided here, by GitHub's own word on
//! whether its author may push to the repository.

#[cfg(test)]
#[path = "github_tests.rs"]
mod tests;

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use futures::future::BoxFuture;
use ghost_process::{run_helper, run_helper_tail};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::git::args;
use super::publish::{GithubCli, repository_from_remote};

/// Why GitHub did not say.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NoAnswer {
    /// GitHub CLI is not installed.
    Missing,
    /// It is not signed in to GitHub.com.
    SignedOut,
    /// There is no such thing, or this sign-in may not see it.
    Refused,
    /// Not this time: no network, GitHub is down, too many questions.
    Unreachable,
}

/// Which part of a long answer is kept, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Keep {
    /// All of it: a longer answer is none.
    Whole(usize),
    /// Its end.
    End(usize),
}

/// GitHub, as the person is signed in to it on this computer. A test puts its own in its place.
pub(crate) trait GitHub: Send + Sync {
    /// What one `gh` command that only reads printed.
    fn ask<'a>(
        &'a self,
        folder: &'a Path,
        command: Vec<OsString>,
        keep: Keep,
    ) -> BoxFuture<'a, Result<Vec<u8>, NoAnswer>>;

    /// The repository (`owner/name`) a remote's address leads to, when it is one on GitHub.com.
    fn repository_of(&self, address: &str) -> Option<String>;
}

impl GitHub for GithubCli {
    fn ask<'a>(
        &'a self,
        folder: &'a Path,
        command: Vec<OsString>,
        keep: Keep,
    ) -> BoxFuture<'a, Result<Vec<u8>, NoAnswer>> {
        Box::pin(async move {
            let (Keep::Whole(bytes) | Keep::End(bytes)) = keep;
            let spec = self.spec(folder, command, Duration::from_secs(45), bytes);
            let output = match keep {
                Keep::Whole(_) => run_helper(&self.registry, spec).await,
                Keep::End(_) => run_helper_tail(&self.registry, spec).await,
            }
            .map_err(|_| NoAnswer::Missing)?;
            if output.timed_out {
                return Err(NoAnswer::Unreachable);
            }
            match output.exit.and_then(|exit| exit.code) {
                Some(0) if output.stdout_truncated && matches!(keep, Keep::Whole(_)) => {
                    Err(NoAnswer::Refused)
                }
                Some(0) => Ok(output.stdout),
                code => Err(why(code, &output.stderr_tail)),
            }
        })
    }

    fn repository_of(&self, address: &str) -> Option<String> {
        repository_from_remote(address).ok()
    }
}

/// Why `gh` failed, from its exit code (4 is its own word for "not signed in") and what it said.
fn why(code: Option<i32>, said: &str) -> NoAnswer {
    let said = said.to_ascii_lowercase();
    let says = |words: &[&str]| words.iter().any(|word| said.contains(word));
    if code == Some(4) || says(&["http 401", "gh auth login"]) {
        NoAnswer::SignedOut
    } else if says(&["rate limit", "http 429"]) {
        NoAnswer::Unreachable
    } else if says(&[
        "no pull requests found",
        "could not resolve to a",
        "none of the git remotes",
        "no git remotes found",
        "http 403",
        "http 404",
        "http 410",
        "not accessible",
        "saml",
    ]) {
        NoAnswer::Refused
    } else {
        NoAnswer::Unreachable
    }
}

/// A pull request, by the repository it is in and its number.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Named {
    /// `owner/name`, as GitHub writes it.
    pub(crate) repository: String,
    pub(crate) number: u64,
}

impl Named {
    pub(crate) fn url(&self) -> String {
        format!(
            "https://github.com/{}/pull/{}",
            self.repository, self.number
        )
    }

    fn of_url(url: &str) -> Option<Named> {
        let path = url.strip_prefix("https://github.com/")?;
        let (repository, number) = path.split_once("/pull/")?;
        let (owner, name) = repository.split_once('/')?;
        (name_part(owner) && name_part(name)).then_some(())?;
        Some(Named {
            repository: repository.to_owned(),
            number: number.parse().ok().filter(|number| *number > 0)?,
        })
    }
}

/// An owner's or a repository's name: nothing that could mean something else in an address.
fn name_part(part: &str) -> bool {
    !part.is_empty()
        && part.len() <= 100
        && !matches!(part, "." | "..")
        && part
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Standing {
    Open,
    Merged,
    Closed,
}

/// A pull request as it stands on GitHub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Look {
    pub(crate) standing: Standing,
    /// The commit its branch is at.
    pub(crate) head: String,
    pub(crate) branch: String,
    /// The repository its branch is in: a fork, say. `None`: that one is gone.
    pub(crate) head_repository: Option<String>,
    /// Its branch is the main branch of the very repository it goes into.
    pub(crate) from_main: bool,
    pub(crate) base: String,
    pub(crate) base_head: String,
    /// Whether it merges with its base. `None`: GitHub has not worked it out yet.
    pub(crate) merges: Option<bool>,
    pub(crate) checks: Vec<Check>,
    /// Reviews that ask for changes, by people who may push to the repository.
    pub(crate) asks: Vec<Review>,
    /// How many others ask for changes. Their words are not read.
    pub(crate) others: usize,
    /// The files it changes, the first hundred.
    pub(crate) files: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// It has not finished.
    Waiting,
    Passed,
    Failed,
    /// Cancelled, or it waits for somebody's approval: nothing in the code can change that.
    Halted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Check {
    pub(crate) name: String,
    pub(crate) outcome: Outcome,
    /// The GitHub Actions job behind it, whose log can be read.
    pub(crate) job: Option<u64>,
    /// What the check itself says: its title and summary.
    pub(crate) says: String,
    pub(crate) url: String,
}

/// A review that asks for changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Review {
    pub(crate) id: String,
    pub(crate) author: String,
    pub(crate) body: String,
    pub(crate) places: Vec<Place>,
}

/// One comment of a review, at a line of a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Place {
    pub(crate) path: String,
    pub(crate) line: Option<u64>,
    pub(crate) body: String,
}

const QUERY: &str = "query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state headRefOid headRefName baseRefName baseRefOid mergeable isCrossRepository
      headRepository { nameWithOwner defaultBranchRef { name } }
      files(first: 100) { nodes { path } }
      trusted: latestOpinionatedReviews(first: 50, writersOnly: true) {
        nodes {
          id state body authorCanPushToRepository
          author { login }
          comments(first: 40) { nodes { path line originalLine body } }
        }
      }
      everybody: latestOpinionatedReviews(first: 100) { nodes { state authorCanPushToRepository } }
      commits(last: 1) {
        nodes {
          commit {
            oid
            statusCheckRollup {
              state
              contexts(first: 100, after: $after) {
                pageInfo { hasNextPage endCursor }
                nodes {
                  __typename
                  ... on CheckRun { name status conclusion detailsUrl title summary }
                  ... on StatusContext { context state description targetUrl }
                }
              }
            }
          }
        }
      }
    }
  }
}";

/// Pages of checks read, a hundred each.
const PAGES: usize = 5;
const ANSWER_BYTES: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
struct Answer {
    data: Option<Data>,
}
#[derive(Deserialize)]
struct Data {
    repository: Option<Repository>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repository {
    pull_request: Option<PullRequest>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullRequest {
    state: String,
    head_ref_oid: String,
    head_ref_name: String,
    base_ref_name: String,
    base_ref_oid: String,
    mergeable: String,
    is_cross_repository: bool,
    head_repository: Option<HeadRepository>,
    files: Option<Nodes<File>>,
    trusted: Option<Nodes<ReviewNode>>,
    everybody: Option<Nodes<Asked>>,
    commits: Nodes<CommitNode>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeadRepository {
    name_with_owner: String,
    default_branch_ref: Option<BranchName>,
}
#[derive(Deserialize)]
struct BranchName {
    name: String,
}
#[derive(Deserialize)]
struct Nodes<T> {
    #[serde(default = "Vec::new")]
    nodes: Vec<Option<T>>,
}
#[derive(Deserialize)]
struct File {
    path: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewNode {
    id: String,
    state: String,
    #[serde(default)]
    body: String,
    author_can_push_to_repository: bool,
    author: Option<Author>,
    comments: Option<Nodes<CommentNode>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Asked {
    state: String,
    author_can_push_to_repository: bool,
}
#[derive(Deserialize)]
struct Author {
    login: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentNode {
    path: String,
    line: Option<u64>,
    original_line: Option<u64>,
    #[serde(default)]
    body: String,
}
#[derive(Deserialize)]
struct CommitNode {
    commit: Commit,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    oid: String,
    status_check_rollup: Option<Rollup>,
}
#[derive(Deserialize)]
struct Rollup {
    state: String,
    contexts: Contexts,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Contexts {
    page_info: PageInfo,
    #[serde(default)]
    nodes: Vec<Option<Context>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    end_cursor: Option<String>,
}
/// A check run of an app, or a commit's status.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    name: Option<String>,
    status: Option<String>,
    conclusion: Option<String>,
    details_url: Option<String>,
    title: Option<String>,
    summary: Option<String>,
    context: Option<String>,
    state: Option<String>,
    description: Option<String>,
    target_url: Option<String>,
}

const ASKS: &str = "CHANGES_REQUESTED";

/// Which pull request is open from the branch checked out in `folder`, as `gh` finds it.
pub(crate) async fn of_folder(github: &dyn GitHub, folder: &Path) -> Result<Named, NoAnswer> {
    #[derive(Deserialize)]
    struct Found {
        url: String,
    }
    let bytes = github
        .ask(
            folder,
            args(&["pr", "view", "--json", "url"]),
            Keep::Whole(64 * 1024),
        )
        .await?;
    serde_json::from_slice::<Found>(&bytes)
        .ok()
        .and_then(|found| Named::of_url(&found.url))
        .ok_or(NoAnswer::Refused)
}

/// One look at a pull request.
pub(crate) async fn look(
    github: &dyn GitHub,
    folder: &Path,
    named: &Named,
) -> Result<Look, NoAnswer> {
    let mut look: Option<Look> = None;
    let mut after: Option<String> = None;
    for _ in 0..PAGES {
        let (page, next) = page(github, folder, named, after.as_deref()).await?;
        match &mut look {
            None => look = Some(page),
            // The branch moved between two pages: these are not one pull request's checks.
            Some(look) if look.head != page.head => return Err(NoAnswer::Unreachable),
            Some(look) => look.checks.extend(page.checks),
        }
        match next {
            Next::None => return look.ok_or(NoAnswer::Refused),
            Next::Page(cursor) => after = Some(cursor),
        }
    }
    // More checks than are read: never green on the word of the ones that were.
    let mut look = look.ok_or(NoAnswer::Refused)?;
    look.checks.push(Check {
        name: format!("the checks after the first {}", PAGES * 100),
        outcome: Outcome::Waiting,
        job: None,
        says: String::new(),
        url: named.url(),
    });
    Ok(look)
}

enum Next {
    None,
    Page(String),
}

async fn page(
    github: &dyn GitHub,
    folder: &Path,
    named: &Named,
    after: Option<&str>,
) -> Result<(Look, Next), NoAnswer> {
    let (owner, name) = named.repository.split_once('/').ok_or(NoAnswer::Refused)?;
    let mut command = args(&["api", "graphql"]);
    for (flag, value) in [
        ("-f", format!("query={QUERY}")),
        ("-f", format!("owner={owner}")),
        ("-f", format!("name={name}")),
        ("-F", format!("number={}", named.number)),
    ] {
        command.extend([OsString::from(flag), OsString::from(value)]);
    }
    if let Some(after) = after {
        command.extend([
            OsString::from("-f"),
            OsString::from(format!("after={after}")),
        ]);
    }
    let bytes = github
        .ask(folder, command, Keep::Whole(ANSWER_BYTES))
        .await?;
    let answer: Answer = serde_json::from_slice(&bytes).map_err(|_| NoAnswer::Unreachable)?;
    answer
        .data
        .and_then(|data| data.repository)
        .and_then(|repository| repository.pull_request)
        .ok_or(NoAnswer::Refused)
        .and_then(|pull_request| read(&named.repository, pull_request))
}

fn read(repository: &str, from: PullRequest) -> Result<(Look, Next), NoAnswer> {
    let commit = from
        .commits
        .nodes
        .into_iter()
        .flatten()
        .next()
        .map(|node| node.commit);
    let mut next = Next::None;
    let mut checks = Vec::new();
    match commit {
        // Just pushed: GitHub does not list the commit yet, and an older one's checks say nothing.
        Some(commit) if commit.oid != from.head_ref_oid => return Err(NoAnswer::Unreachable),
        Some(Commit {
            status_check_rollup: Some(rollup),
            ..
        }) => {
            checks = rollup
                .contexts
                .nodes
                .into_iter()
                .flatten()
                .map(|context| check(repository, context))
                .collect();
            if rollup.contexts.page_info.has_next_page {
                next = rollup
                    .contexts
                    .page_info
                    .end_cursor
                    .map_or(Next::None, Next::Page);
            } else if matches!(rollup.state.as_str(), "PENDING" | "EXPECTED")
                && !checks.iter().any(|check| check.outcome != Outcome::Passed)
            {
                // A check the repository asks for has not reported at all.
                checks.push(Check {
                    name: "a check that has not begun".into(),
                    outcome: Outcome::Waiting,
                    job: None,
                    says: String::new(),
                    url: String::new(),
                });
            }
        }
        _ => {}
    }
    let asks = from
        .trusted
        .map(|reviews| reviews.nodes)
        .unwrap_or_default()
        .into_iter()
        .flatten()
        .filter(|review| review.state == ASKS && review.author_can_push_to_repository)
        .map(|review| Review {
            id: review.id,
            author: review
                .author
                .map_or_else(|| "somebody".into(), |author| author.login),
            body: review.body,
            places: review
                .comments
                .map(|comments| comments.nodes)
                .unwrap_or_default()
                .into_iter()
                .flatten()
                .map(|comment| Place {
                    path: comment.path,
                    line: comment.line.or(comment.original_line),
                    body: comment.body,
                })
                .collect(),
        })
        .collect();
    let others = from
        .everybody
        .map(|reviews| reviews.nodes)
        .unwrap_or_default()
        .into_iter()
        .flatten()
        .filter(|review| review.state == ASKS && !review.author_can_push_to_repository)
        .count();
    let look = Look {
        standing: match from.state.as_str() {
            "OPEN" => Standing::Open,
            "MERGED" => Standing::Merged,
            _ => Standing::Closed,
        },
        head: from.head_ref_oid,
        from_main: !from.is_cross_repository
            && from
                .head_repository
                .as_ref()
                .and_then(|head| head.default_branch_ref.as_ref())
                .is_some_and(|main| main.name == from.head_ref_name),
        branch: from.head_ref_name,
        head_repository: from.head_repository.map(|head| head.name_with_owner),
        base: from.base_ref_name,
        base_head: from.base_ref_oid,
        merges: match from.mergeable.as_str() {
            "MERGEABLE" => Some(true),
            "CONFLICTING" => Some(false),
            _ => None,
        },
        checks,
        asks,
        others,
        files: from
            .files
            .map(|files| files.nodes)
            .unwrap_or_default()
            .into_iter()
            .flatten()
            .map(|file| file.path)
            .collect(),
    };
    Ok((look, next))
}

fn check(repository: &str, context: Context) -> Check {
    let outcome = match (context.status.as_deref(), context.state.as_deref()) {
        // A commit's status.
        (None, Some("SUCCESS")) => Outcome::Passed,
        (None, Some("FAILURE" | "ERROR")) => Outcome::Failed,
        (Some("COMPLETED"), _) => match context.conclusion.as_deref() {
            Some("SUCCESS" | "NEUTRAL" | "SKIPPED") => Outcome::Passed,
            Some("CANCELLED" | "ACTION_REQUIRED" | "STALE") => Outcome::Halted,
            // Failed, timed out, did not start, and anything GitHub may name one day.
            _ => Outcome::Failed,
        },
        _ => Outcome::Waiting,
    };
    let url = context
        .details_url
        .or(context.target_url)
        .unwrap_or_default();
    let says = [context.title, context.summary, context.description]
        .into_iter()
        .flatten()
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    Check {
        name: context
            .name
            .or(context.context)
            .unwrap_or_else(|| "a check without a name".into()),
        outcome,
        job: job(repository, &url),
        says,
        url,
    }
}

/// The job a check of GitHub Actions leads to:
/// `https://github.com/<repository>/actions/runs/<run>/job/<job>`, in this repository only.
fn job(repository: &str, url: &str) -> Option<u64> {
    let path = url.strip_prefix("https://github.com/")?;
    let (found, rest) = path.split_once("/actions/runs/")?;
    found.eq_ignore_ascii_case(repository).then_some(())?;
    let (run, job) = rest.split_once("/job/")?;
    run.split('/').next()?.parse::<u64>().ok()?;
    job.split(['?', '#']).next()?.parse().ok()
}

/// How much of a log is read: its end, where a job says what went wrong.
const LOG_READ: usize = 512 * 1024;

/// The end of a failed job's log, at most `bytes` of it, as [`log_end`] cuts it. `None` when GitHub
/// has none (any more).
pub(crate) async fn log(
    github: &dyn GitHub,
    folder: &Path,
    named: &Named,
    job: u64,
    bytes: usize,
) -> Option<String> {
    let path = format!("repos/{}/actions/jobs/{job}/logs", named.repository);
    let log = github
        .ask(folder, args(&["api", &path]), Keep::End(LOG_READ))
        .await
        .ok()?;
    Some(log_end(&String::from_utf8_lossy(&log), bytes)).filter(|end| !end.is_empty())
}

/// What a job's log says last, up to its last error: the steps that tidy up after it say nothing.
/// Without the time in front of each line, colours and the runner's own marks.
pub(crate) fn log_end(log: &str, bytes: usize) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut last_error = None;
    for line in log.lines() {
        let line = without_time(line.trim_start_matches('\u{feff}'));
        let line = plain(line);
        let line = line.trim_end();
        let (line, error) = match line.strip_prefix("##[") {
            Some(marked) => match marked.split_once(']') {
                Some(("error", rest)) => (format!("Error: {rest}"), true),
                Some(("warning", rest)) => (format!("Warning: {rest}"), false),
                Some(("group" | "command" | "section", rest)) => (rest.to_owned(), false),
                Some(("endgroup" | "debug", _)) => continue,
                _ => (line.to_owned(), false),
            },
            None => (line.to_owned(), false),
        };
        if line.is_empty() && lines.last().is_none_or(String::is_empty) {
            continue;
        }
        lines.push(line);
        if error {
            last_error = Some(lines.len());
        }
    }
    lines.truncate(last_error.unwrap_or(lines.len()));
    let mut kept = 0;
    let mut from = lines.len();
    for (index, line) in lines.iter().enumerate().rev() {
        kept += line.len() + 1;
        if kept > bytes {
            break;
        }
        from = index;
    }
    lines[from..].join("\n").trim().to_owned()
}

/// `2026-12-30T10:20:30.1234567Z ` in front of a line of an Actions log.
fn without_time(line: &str) -> &str {
    let Some((time, rest)) = line.split_once(' ') else {
        // An empty line has only its time.
        return if stamp(line) { "" } else { line };
    };
    if stamp(time) { rest } else { line }
}

fn stamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    (20..=30).contains(&bytes.len())
        && bytes.ends_with(b"Z")
        && bytes[..bytes.len() - 1]
            .iter()
            .enumerate()
            .all(|(at, byte)| match at {
                4 | 7 => *byte == b'-',
                10 => *byte == b'T',
                13 | 16 => *byte == b':',
                19 => *byte == b'.',
                _ => byte.is_ascii_digit(),
            })
}

/// A line without colours and other escapes, and of one that was drawn over again and again (a
/// progress bar) only what stayed.
fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(char) = chars.next() {
        match char {
            '\u{1b}' => match chars.next() {
                // `ESC [ ... letter`, or `ESC ] ... BEL`.
                Some('[') => while chars.next().is_some_and(|c| !('@'..='~').contains(&c)) {},
                Some(']') => while chars.next().is_some_and(|c| c != '\u{7}') {},
                _ => {}
            },
            '\r' if chars.peek().is_some() => out.clear(),
            '\t' => out.push('\t'),
            char if char.is_control() => {}
            char => out.push(char),
        }
    }
    out
}

/// One word for what failed, the same as long as it is the same failure: the checks' names and the
/// ends of their logs without what differs from run to run (times, durations, hashes, addresses),
/// the reviews, and the base's commit it conflicts with.
pub(crate) fn fingerprint(parts: &[String]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        for line in part.lines() {
            hash.update(steady(line).as_bytes());
            hash.update(b"\n");
        }
        hash.update([0]);
    }
    format!("{:x}", hash.finalize())
}

/// `line` without what differs from one run to the next.
fn steady(line: &str) -> String {
    line.split_whitespace()
        .map(|word| {
            let bare = word.trim_matches(|c: char| !c.is_alphanumeric());
            if stamp(bare) || time(bare) || hash(bare) || spent(bare) {
                "~"
            } else {
                word
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// `10:20:30`, `10:20:30.123`. Not `12:5`, which is a place in a file.
fn time(word: &str) -> bool {
    word.matches(':').count() == 2
        && word
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b':' | b'.' | b','))
}

/// A commit, a checksum: seven or more hexadecimal digits, some of them figures.
fn hash(word: &str) -> bool {
    word.len() >= 7
        && word
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
        && word.bytes().any(|byte| byte.is_ascii_digit())
}

/// How long something took: `12ms`, `3.4s`, `1m`, `1m12s`.
fn spent(word: &str) -> bool {
    word.starts_with(|c: char| c.is_ascii_digit())
        && word.ends_with(|c: char| matches!(c, 's' | 'm' | 'h'))
        && word
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '.' | 'm' | 's' | 'h' | 'u' | 'n' | 'µ'))
}
