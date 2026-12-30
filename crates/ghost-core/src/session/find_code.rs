//! Finding words in a folder's files, for who asks from outside.
//!
//! A search is a question that can be asked a thousand times, so it must not tell by its answers
//! what it would not show. The words are looked for in the text with the project's secrets cut out
//! of it ([`Masker::cut_out`]): a line that has them only with a secret's help is not found, not
//! shown and not counted. A line is hidden whole before it is shortened, for half a secret is not
//! known as one.
//!
//! Read are the files that are the project's ([`Listing`]), and in a folder that is no repository
//! those the file picker shows; never one [`kept_from_bots`] names, nothing behind a link, and
//! nothing outside the folder. What a search left unread, it says.

use std::ffi::OsString;
use std::fs;
use std::io::Read as _;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use aho_corasick::{AhoCorasick, MatchKind};
use cap_fs_ext::{DirExt as _, FollowSymlinks, OpenOptionsFollowExt as _, OpenOptionsSyncExt as _};
use cap_std::fs::Dir;

use super::composer::{checked_mention, passed_over};
use super::{SessionError, kept_from_bots};
use crate::gitworkspaces::Listing;
use crate::project_env::{Masker, hidden};

/// The most words one search takes, and the longest one.
const MAX_WORDS: usize = 8;
const MAX_WORD: usize = 200;
/// How many lines are kept, and how much of each is shown.
const MAX_LINES: usize = 200;
const LINE_CHARS: usize = 300;
/// How much of a longer line stands before the first of the words.
const BEFORE_CHARS: usize = 60;
/// A larger file is none somebody wrote.
const MAX_FILE: u64 = 2 * 1024 * 1024;
/// How many files one search reads, and for how long. Neither depends on what is found.
const MAX_FILES: usize = 60_000;
const LONGEST: Duration = Duration::from_secs(12);
/// How many threads read, and how many files they share out at a time.
const READERS: usize = 8;
const ROUND: usize = 512;

fn invalid(why: impl Into<String>) -> SessionError {
    SessionError::OptionInvalid(why.into())
}

/// A line that has the words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Line {
    /// From the folder, with forward slashes.
    pub(super) path: String,
    pub(super) line: u32,
    pub(super) text: String,
}

/// What a search of one folder found.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Lines {
    pub(super) lines: Vec<Line>,
    /// More lines have the words than are kept.
    pub(super) more: bool,
    /// Every file was read, and not only as many as a search reads.
    pub(super) whole: bool,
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

/// Finds lines that have every one of a search's words, in any order and whatever their case.
pub(super) struct Words {
    finder: AhoCorasick,
    /// The word each of the finder's patterns stands for: a bit.
    of: Vec<u32>,
    all: u32,
}

impl Words {
    pub(super) fn read(text: &str) -> Result<Self, SessionError> {
        let words = words(text);
        if words.is_empty() {
            return Err(invalid("Say which words to look for."));
        }
        if words.len() > MAX_WORDS
            || words
                .iter()
                .any(|word| word.len() > MAX_WORD || word.chars().any(char::is_control))
        {
            return Err(invalid(format!(
                "Look for at most {MAX_WORDS} words of at most {MAX_WORD} letters each."
            )));
        }
        let mut patterns = Vec::new();
        let mut of = Vec::new();
        for (index, word) in words.iter().enumerate() {
            // The finder knows upper and lower case of plain letters only.
            let mut ways = vec![word.clone(), word.to_lowercase(), word.to_uppercase()];
            ways.dedup();
            of.extend(ways.iter().map(|_| 1 << index));
            patterns.extend(ways);
        }
        let finder = AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .match_kind(MatchKind::Standard)
            .build(patterns)
            .map_err(|_| invalid("Look for shorter words."))?;
        Ok(Self {
            finder,
            of,
            all: (1 << words.len()) - 1,
        })
    }

    /// Whether `text` has all of them somewhere.
    fn all_in(&self, text: &str) -> bool {
        let mut seen = 0;
        self.finder.find_overlapping_iter(text).any(|hit| {
            seen |= self.of[hit.pattern().as_usize()];
            seen == self.all
        })
    }

    /// Where in `line` the first of them begins, when all of them stand in it outside of what was
    /// cut out.
    fn found_in(&self, line: &str) -> Option<usize> {
        let (mut seen, mut first, mut at) = (0, usize::MAX, 0);
        for (index, piece) in line.split('\0').enumerate() {
            if index % 2 == 0 {
                for hit in self.finder.find_overlapping_iter(piece) {
                    seen |= self.of[hit.pattern().as_usize()];
                    first = first.min(at + hit.start());
                }
            }
            at += piece.len() + 1;
        }
        (seen == self.all).then_some(first)
    }
}

/// `line` as it is shown: a name for each secret cut out of it, and of a long one the part around
/// `first`.
pub(crate) fn shown(line: &str, first: usize) -> String {
    let mut text = String::with_capacity(line.len());
    let (mut at, mut start) = (0, 0);
    for (index, piece) in line.split('\0').enumerate() {
        if index % 2 == 0 {
            if (at..=at + piece.len()).contains(&first) {
                start = text.len() + (first - at);
            }
            text.push_str(piece);
        } else {
            text.push_str(&hidden(piece));
        }
        at += piece.len() + 1;
    }
    let lead = text.len() - text.trim_start().len();
    let before = text.get(lead..start).map_or(0, |text| text.chars().count());
    around(text.trim(), before)
}

/// `text`, or of a long one the part from a little before its `at`th letter.
fn around(text: &str, at: usize) -> String {
    let long = text.chars().count();
    if long <= LINE_CHARS {
        return text.to_owned();
    }
    let from = at
        .saturating_sub(BEFORE_CHARS)
        .min(long.saturating_sub(LINE_CHARS));
    let part: String = text.chars().skip(from).take(LINE_CHARS).collect();
    let (before, after) = (
        if from > 0 { "…" } else { "" },
        if from + LINE_CHARS < long { "…" } else { "" },
    );
    format!("{before}{part}{after}")
}

/// The lines of one file that have the words, and whether there are more than one search keeps.
fn lines_of(text: &str, words: &Words, masker: &Masker) -> (Vec<(u32, String)>, bool) {
    // A file without one of the words has it no more once something is cut out of it.
    if !words.all_in(text) {
        return (Vec::new(), false);
    }
    let cut = masker.cut_out(text);
    let mut lines = Vec::new();
    for (index, line) in cut.as_deref().unwrap_or(text).split('\n').enumerate() {
        let Some(first) = words.found_in(line) else {
            continue;
        };
        if lines.len() == MAX_LINES {
            return (lines, true);
        }
        let number = u32::try_from(index + 1).unwrap_or(u32::MAX);
        lines.push((number, shown(line, first)));
    }
    (lines, false)
}

/// Opens files below one folder by their parts, so that no part of a path is a link.
struct Opener {
    root: Dir,
    /// The folders down to the last file, which the next one mostly shares.
    open: Vec<(OsString, Dir)>,
}

impl Opener {
    fn new(root: &Path) -> std::io::Result<Self> {
        Ok(Self {
            root: Dir::open_ambient_dir(root, cap_std::ambient_authority())?,
            open: Vec::new(),
        })
    }

    /// The text of the file at `path`, when it is one somebody could have written.
    fn text(&mut self, path: &str) -> Option<String> {
        let mut parts = Vec::new();
        for part in Path::new(path).components() {
            match part {
                Component::Normal(part) => parts.push(part),
                _ => return None,
            }
        }
        let name = parts.pop()?;
        let shared = self
            .open
            .iter()
            .zip(&parts)
            .take_while(|((open, _), part)| *open == **part)
            .count();
        self.open.truncate(shared);
        for part in &parts[shared..] {
            let above = self.open.last().map_or(&self.root, |(_, dir)| dir);
            let dir = above.open_dir_nofollow(part).ok()?;
            self.open.push(((*part).to_owned(), dir));
        }
        let folder = self.open.last().map_or(&self.root, |(_, dir)| dir);
        let mut options = cap_std::fs::OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No).nonblock(true);
        let file = folder.open_with(name, &options).ok()?;
        let about = file.metadata().ok()?;
        if !about.is_file() || about.len() > MAX_FILE {
            return None;
        }
        let mut bytes = Vec::with_capacity(usize::try_from(about.len()).unwrap_or(0));
        file.take(MAX_FILE + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 > MAX_FILE || bytes.contains(&0) {
            return None;
        }
        String::from_utf8(bytes).ok()
    }
}

/// A name every system reads as one file below the folder, and that can be shown on one line.
fn plain(path: &str) -> bool {
    !path.contains(['\\', ':']) && !path.chars().any(char::is_control)
}

/// The files of a folder that is no repository, as the file picker shows them, and whether that is
/// all of them.
fn walk(root: &Path, until: Instant) -> Listing {
    let mut listing = Listing {
        files: Vec::new(),
        whole: true,
    };
    let mut seen = 0;
    let mut folders = vec![(root.to_path_buf(), String::new())];
    while let Some((folder, above)) = folders.pop() {
        let Ok(entries) = fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > MAX_FILES || Instant::now() > until {
                listing.whole = false;
                return listing;
            }
            let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type()) else {
                continue;
            };
            if passed_over(&name) || kind.is_symlink() {
                continue;
            }
            let path = format!("{above}{name}");
            if kept_from_bots(Path::new(&path)) {
                continue;
            }
            if kind.is_dir() {
                folders.push((entry.path(), format!("{path}/")));
            } else if kind.is_file() {
                listing.files.push(path);
            }
        }
    }
    listing
}

/// One file's lines, and its place among those of its round.
type FileLines = (usize, Vec<(u32, String)>, bool);

/// Reads `files`, several at a time. `None`: the time was over before all of them were read.
fn round(
    root: &Path,
    files: &[String],
    words: &Words,
    masker: &Masker,
    until: Instant,
) -> Option<Vec<FileLines>> {
    let next = AtomicUsize::new(0);
    let late = AtomicBool::new(false);
    let read = || {
        let mut found: Vec<FileLines> = Vec::new();
        let Ok(mut opener) = Opener::new(root) else {
            return found;
        };
        loop {
            let index = next.fetch_add(1, Ordering::Relaxed);
            let Some(path) = files.get(index) else {
                return found;
            };
            if Instant::now() > until {
                late.store(true, Ordering::Relaxed);
                return found;
            }
            let Some(text) = opener.text(path) else {
                continue;
            };
            let (lines, more) = lines_of(&text, words, masker);
            if !lines.is_empty() {
                found.push((index, lines, more));
            }
        }
    };
    let readers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(READERS)
        .min(files.len());
    let mut found: Vec<FileLines> = std::thread::scope(|scope| {
        let readers: Vec<_> = (0..readers).map(|_| scope.spawn(read)).collect();
        readers
            .into_iter()
            .flat_map(|reader| reader.join().unwrap_or_default())
            .collect()
    });
    found.sort_unstable_by_key(|(index, ..)| *index);
    (!late.into_inner()).then_some(found)
}

/// The lines below `folder` that have every one of the `words`. `listing`: its files, when it is in
/// a repository. Reads many files: call it where a thread may wait.
pub(super) fn find(
    folder: &Path,
    listing: Option<Listing>,
    words: &Words,
    masker: &Masker,
) -> Result<Lines, SessionError> {
    let root: PathBuf = folder
        .canonicalize()
        .map_err(|_| invalid("The folder is not there right now."))?;
    if kept_from_bots(&root) {
        return Err(invalid(
            "The folder is a private place, so it is not searched.",
        ));
    }
    let until = Instant::now() + LONGEST;
    let Listing { mut files, whole } = listing.unwrap_or_else(|| walk(&root, until));
    files.retain(|path| plain(path) && !kept_from_bots(Path::new(path)));
    files.sort_unstable();
    let mut found = Lines {
        whole: whole && files.len() <= MAX_FILES,
        ..Lines::default()
    };
    files.truncate(MAX_FILES);
    for files in files.chunks(ROUND) {
        let Some(read) = round(&root, files, words, masker, until) else {
            found.whole = false;
            break;
        };
        for (index, lines, more) in read {
            let path = &files[index];
            // Where the file really is decides: a private one has a short name on Windows too.
            if !checked_mention(&root, path).is_ok_and(|real| !kept_from_bots(&real)) {
                continue;
            }
            for (line, text) in lines {
                if found.lines.len() == MAX_LINES {
                    found.more = true;
                    return Ok(found);
                }
                found.lines.push(Line {
                    path: path.clone(),
                    line,
                    text,
                });
            }
            found.more |= more;
        }
    }
    Ok(found)
}
