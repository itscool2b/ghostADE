//! Finding words in a folder's files, with Git's own search: the files Git tracks and new ones it
//! does not ignore, so installed packages and build output are left out. A folder that is no
//! repository is searched the same way, with only its own `.gitignore` to go by.
//!
//! Files that may hold keys and sign-ins are never read out, whether Git tracks them or not: the
//! rule is the project viewer's ([`crate::session::restricted`]).

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use super::git::Extra;
use super::{GitError, GitWorkspaces, Result};

/// The most words one search takes, and the longest one.
const MAX_WORDS: usize = 8;
const MAX_WORD: usize = 200;
/// How much of Git's answer is read. What a search finds beyond it is said to be more.
const MAX_OUTPUT: usize = 512 * 1024;
/// How many lines are kept, and how much of each.
const MAX_LINES: usize = 200;
const LINE_CHARS: usize = 300;
/// A folder that is no repository may hold anything, so its search gives up sooner.
const LOOSE_TIMEOUT: Duration = Duration::from_secs(12);

/// A line that has the words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeLine {
    /// From the folder, with forward slashes.
    pub path: String,
    pub line: u32,
    pub text: String,
}

/// What a search of a folder's files found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CodeLines {
    pub lines: Vec<CodeLine>,
    /// There were more than are kept.
    pub more: bool,
}

/// The words of a search: each on its own, and what stands in double quotes as one.
fn words(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    for (index, part) in text.split('"').enumerate() {
        if index % 2 == 1 {
            words.push(part.to_owned());
        } else {
            words.extend(part.split_whitespace().map(str::to_owned));
        }
    }
    words.retain(|word| !word.trim().is_empty());
    words
}

impl GitWorkspaces {
    /// The lines below `folder` that have every one of `text`'s words, in any order and whatever
    /// their case.
    pub async fn find_lines(&self, folder: &Path, text: &str) -> Result<CodeLines> {
        let words = words(text);
        if words.is_empty() {
            return Err(GitError::Message("Say which words to look for.".into()));
        }
        if words.len() > MAX_WORDS
            || words
                .iter()
                .any(|word| word.len() > MAX_WORD || word.contains(['\0', '\n', '\r']))
        {
            return Err(GitError::Message(format!(
                "Look for at most {MAX_WORDS} words of at most {MAX_WORD} letters each."
            )));
        }
        let git = self.git().await?;
        let tracked = super::inspect::common_dir(&git, folder).await.is_some();
        let mut args: Vec<OsString> = [
            "grep",
            "--no-color",
            "--line-number",
            "--null",
            "-I",
            "--ignore-case",
            "--fixed-strings",
            "--no-recurse-submodules",
        ]
        .into_iter()
        .map(OsString::from)
        .collect();
        if tracked {
            args.push("--untracked".into());
        } else {
            args.extend(["--no-index".into(), "--exclude-standard".into()]);
        }
        for (index, word) in words.iter().enumerate() {
            if index > 0 {
                args.push("--and".into());
            }
            args.extend(["-e".into(), word.into()]);
        }
        args.extend(["--".into(), ".".into()]);
        let output = git
            .output_with(
                folder,
                args,
                MAX_OUTPUT,
                Extra {
                    timeout: (!tracked).then_some(LOOSE_TIMEOUT),
                    allow_cut: true,
                    ..Extra::default()
                },
            )
            .await
            .map_err(|error| {
                if tracked {
                    error
                } else {
                    GitError::Message(
                        "The search took too long: this folder is not a Git repository, so all of it is read.".into(),
                    )
                }
            })?;
        // 1: nothing has the words. Anything else is a failure, and Git's own words may name
        // more than the search was about.
        match output.exit.as_ref().and_then(|exit| exit.code) {
            Some(0 | 1) => {}
            _ if output.stdout_truncated => {}
            _ => {
                return Err(GitError::Message(
                    "The project's files could not be searched.".into(),
                ));
            }
        }
        let mut found = parse(&output.stdout);
        found.more |= output.stdout_truncated;
        Ok(found)
    }
}

/// Reads `path NUL line:text`, one a line, leaving out files that may hold secrets.
fn parse(output: &[u8]) -> CodeLines {
    let mut found = CodeLines::default();
    // Cut output ends inside a line, which is left out: it could begin inside a letter too.
    let whole = output
        .iter()
        .rposition(|byte| *byte == b'\n')
        .map_or(&output[..0], |end| &output[..end]);
    for line in whole.split(|byte| *byte == b'\n') {
        let mut parts = line.splitn(2, |byte| *byte == 0);
        let (Some(path), Some(rest)) = (parts.next(), parts.next()) else {
            continue;
        };
        let (Ok(path), rest) = (std::str::from_utf8(path), String::from_utf8_lossy(rest)) else {
            continue;
        };
        // The number ends at a NUL from newer Gits, at a colon from older ones.
        let Some((number, text)) = rest.split_once([':', '\0']) else {
            continue;
        };
        let Ok(number) = number.parse::<u32>() else {
            continue;
        };
        if crate::session::restricted(Path::new(path)) {
            continue;
        }
        if found.lines.len() == MAX_LINES {
            found.more = true;
            break;
        }
        found.lines.push(CodeLine {
            path: path.to_owned(),
            line: number,
            text: text.trim().chars().take(LINE_CHARS).collect(),
        });
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_stands_in_quotes_is_one_word() {
        assert_eq!(words("retry timeout"), ["retry", "timeout"]);
        assert_eq!(
            words("  \"fn send\"  chat \"\" "),
            ["fn send", "chat"],
            "empty quotes are nothing"
        );
        assert!(words("   ").is_empty());
    }

    #[test]
    fn a_line_is_read_from_either_way_git_ends_its_number() {
        let found = parse(
            b"src/a.rs\x0012:  let x = 1;\nsrc/b.rs\x007\x00fn b() {}\nsrc/c.rs\x00oops\ncut\x005:hal",
        );
        assert_eq!(
            found.lines,
            [
                CodeLine {
                    path: "src/a.rs".into(),
                    line: 12,
                    text: "let x = 1;".into()
                },
                CodeLine {
                    path: "src/b.rs".into(),
                    line: 7,
                    text: "fn b() {}".into()
                },
            ]
        );
        assert!(!found.more);
    }

    #[test]
    fn a_file_that_may_hold_a_secret_is_never_read_out() {
        let found = parse(
            b".env\x001:TOKEN=abc\nconfig/.env.local\x001:TOKEN=abc\nkeys/server.pem\x002:abc\n.aws/credentials\x001:abc\nsrc/token.rs\x003:abc\n",
        );
        assert_eq!(
            found
                .lines
                .iter()
                .map(|line| line.path.as_str())
                .collect::<Vec<_>>(),
            ["src/token.rs"]
        );
    }

    #[test]
    fn what_is_beyond_the_most_lines_is_said_to_be_more() {
        let many: String = (0..MAX_LINES + 1)
            .map(|line| format!("a.rs\0{}:x\n", line + 1))
            .collect();
        let found = parse(many.as_bytes());
        assert_eq!(found.lines.len(), MAX_LINES);
        assert!(found.more);
    }
}
