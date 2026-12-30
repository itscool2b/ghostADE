//! Ghost's own small log, `logs/ghost.log` in the data folder: the few moments worth looking up
//! when somebody says that it hung. When saving was slow, what a quit or an update waited for and
//! how long, when the window did not answer.
//!
//! It never leaves this computer, and it holds kinds, times and counts, nothing else. That is not a
//! rule to remember but what an [`Entry`] is made of: its words are `&'static str`, written down in
//! this program, and everything else in it is a number. A title, a path or a message has no way in.
//!
//! One entry a line, the newest last, times in UTC:
//!
//! ```text
//! {"at":"2026-12-28T22:41:07.123Z","what":"slow_saving","ms":1840,"work":"purge","waiting":12}
//! ```
//!
//! A thread of its own writes it, so nobody waits for the disk on its account: an entry that finds
//! the line full is left out and counted. The file is turned over at 1 MiB, and three are kept.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use ghost_process::RotatingFile;
use serde_json::{Map, Value};

use crate::paths::DataRoot;
use crate::time::now_millis;

const DIR: &str = "logs";
const NAME: &str = "ghost";
const MAX_BYTES: u64 = 1024 * 1024;
const MAX_FILES: u32 = 3;

/// Entries that wait for the disk at most.
const WAITING: usize = 512;

/// One thing that happened, ready to be written down.
#[derive(Debug, Clone, PartialEq, Eq)]
#[must_use = "an entry is written with `write`"]
pub struct Entry {
    at: i64,
    what: &'static str,
    said: Vec<(&'static str, Said)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Said {
    Word(&'static str),
    Words(Vec<&'static str>),
    Number(u64),
    Yes(bool),
    Version([u64; 3]),
}

/// An entry about `what`, now.
pub fn entry(what: &'static str) -> Entry {
    Entry {
        at: now_millis(),
        what,
        said: Vec::new(),
    }
}

impl Entry {
    fn with(mut self, name: &'static str, said: Said) -> Entry {
        self.said.push((name, said));
        self
    }

    pub fn word(self, name: &'static str, word: &'static str) -> Entry {
        self.with(name, Said::Word(word))
    }

    pub fn words(self, name: &'static str, words: impl IntoIterator<Item = &'static str>) -> Entry {
        self.with(name, Said::Words(words.into_iter().collect()))
    }

    pub fn count(self, name: &'static str, count: usize) -> Entry {
        self.with(name, Said::Number(count.try_into().unwrap_or(u64::MAX)))
    }

    /// How long something took, in milliseconds.
    pub fn took(self, name: &'static str, took: Duration) -> Entry {
        let ms = took.as_millis().try_into().unwrap_or(u64::MAX);
        self.with(name, Said::Number(ms))
    }

    pub fn yes(self, name: &'static str, yes: bool) -> Entry {
        self.with(name, Said::Yes(yes))
    }

    /// A version's three numbers. Whatever else `version` says stays out.
    pub fn version(self, name: &'static str, version: &str) -> Entry {
        let mut numbers = version
            .split(['.', '-', '+'])
            .map(|part| part.parse().unwrap_or(0));
        self.with(
            name,
            Said::Version(std::array::from_fn(|_| numbers.next().unwrap_or(0))),
        )
    }

    /// Hands the entry to the log. Never waits, from whichever thread.
    pub fn write(self) {
        if let Some(journal) = OPEN.get() {
            journal.write(self);
        }
    }

    fn line(&self) -> String {
        let mut line = Map::new();
        line.insert("at".into(), stamp(self.at).into());
        line.insert("what".into(), self.what.into());
        for (name, said) in &self.said {
            let said = match said {
                Said::Word(word) => (*word).into(),
                Said::Words(words) => words.iter().map(|word| Value::from(*word)).collect(),
                Said::Number(number) => (*number).into(),
                Said::Yes(yes) => (*yes).into(),
                Said::Version([major, minor, patch]) => format!("{major}.{minor}.{patch}").into(),
            };
            line.insert((*name).into(), said);
        }
        Value::Object(line).to_string()
    }
}

/// The log of this run of the app. Without one (the command line, tests), entries go nowhere.
static OPEN: OnceLock<Journal> = OnceLock::new();

/// Opens this run's log in the data folder `root`. Only the first call counts.
pub fn open(root: &DataRoot) {
    if OPEN.get().is_some() {
        return;
    }
    let file = RotatingFile::new(
        root.root().join(DIR),
        NAME.into(),
        "log",
        MAX_BYTES,
        MAX_FILES,
    );
    if let Some(journal) = Journal::start(file) {
        let _ = OPEN.set(journal);
    }
}

/// Waits until everything written so far is on the disk, at most `limit`: Ghost ends.
pub fn settle(limit: Duration) {
    if let Some(journal) = OPEN.get() {
        journal.settle(limit);
    }
}

struct Journal {
    waiting: SyncSender<Line>,
    /// Entries left out since the last one that was written.
    missed: Arc<AtomicU64>,
}

enum Line {
    Entry(Entry),
    /// Everything before this is on the disk once it is answered.
    Settle(SyncSender<()>),
}

impl Journal {
    fn start(file: RotatingFile) -> Option<Journal> {
        let (waiting, lines) = sync_channel(WAITING);
        let missed = Arc::new(AtomicU64::new(0));
        let left_out = Arc::clone(&missed);
        std::thread::Builder::new()
            .name("ghost-journal".into())
            .spawn(move || keep(file, &lines, &left_out))
            .inspect_err(|error| tracing::warn!(%error, "Ghost keeps no log this time"))
            .ok()?;
        Some(Journal { waiting, missed })
    }

    fn write(&self, entry: Entry) {
        if self.waiting.try_send(Line::Entry(entry)).is_err() {
            self.missed.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn settle(&self, limit: Duration) {
        let (settled, wait) = sync_channel(1);
        if self.waiting.try_send(Line::Settle(settled)).is_ok() {
            let _ = wait.recv_timeout(limit);
        }
    }
}

/// The log's thread, until nobody can write to it any more. A line the disk refuses is lost, and
/// the next one tries again.
fn keep(mut file: RotatingFile, lines: &Receiver<Line>, missed: &AtomicU64) {
    let mut refused = false;
    let mut append = |file: &mut RotatingFile, line: &str| {
        let written = file.append(line).and_then(|()| file.flush());
        if let Err(error) = &written {
            file.close();
            if !refused {
                tracing::warn!(%error, "Ghost could not write to its log");
            }
        }
        refused = written.is_err();
    };
    while let Ok(line) = lines.recv() {
        match line {
            Line::Entry(entry) => append(&mut file, &entry.line()),
            Line::Settle(settled) => {
                let _ = settled.send(());
            }
        }
        let count = missed.swap(0, Ordering::Relaxed);
        if count > 0 {
            let count = usize::try_from(count).unwrap_or(usize::MAX);
            append(&mut file, &entry("missed").count("entries", count).line());
        }
    }
}

/// `millis` since 1970 as `2026-12-28T22:41:07.123Z`.
pub(crate) fn stamp(millis: i64) -> String {
    const DAY: i64 = 86_400_000;
    // The civil date of a day, by Howard Hinnant's algorithm: years begin in March, so a leap day
    // is the last of its year, and 400 years (an era) always hold 146,097 days.
    let day = millis.div_euclid(DAY) + 719_468;
    let (era, day) = (day.div_euclid(146_097), day.rem_euclid(146_097));
    let year = (day - day / 1_460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let day = day - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = year + era * 400 + i64::from(month <= 2);
    let millis = millis.rem_euclid(DAY);
    let (hour, minute) = (millis / 3_600_000, millis / 60_000 % 60);
    let (second, millis) = (millis / 1_000 % 60, millis % 1_000);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn log(dir: &Path) -> RotatingFile {
        RotatingFile::new(dir.into(), NAME.into(), "log", MAX_BYTES, MAX_FILES)
    }

    #[test]
    fn a_line_holds_the_time_what_happened_and_its_numbers() {
        let entry = Entry {
            at: 1_798_497_667_123,
            ..entry("quit_waited")
        }
        .word("leaving", "restart")
        .words("work", ["commit", "agent_update"])
        .took("ms", Duration::from_micros(1_840_900))
        .count("chats", 2)
        .yes("cut_short", false);
        assert_eq!(
            entry.line(),
            r#"{"at":"2026-12-28T22:41:07.123Z","what":"quit_waited","leaving":"restart","work":["commit","agent_update"],"ms":1840,"chats":2,"cut_short":false}"#
        );
    }

    /// The one entry that is given text at all: three numbers get through, whatever it says.
    #[test]
    fn of_a_version_only_its_numbers_are_written_down() {
        let said = |text: &str| {
            let line = entry("started").version("version", text).line();
            let line: Value = serde_json::from_str(&line).expect("one JSON object");
            line["version"].as_str().expect("text").to_owned()
        };
        assert_eq!(said("0.31.0"), "0.31.0");
        assert_eq!(said("1.2.3-staging.4"), "1.2.3");
        assert_eq!(said(r"C:\Users\ada\secret"), "0.0.0");
        assert_eq!(said(""), "0.0.0");
    }

    #[test]
    fn times_are_written_in_utc() {
        for (millis, said) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (951_782_399_999, "2000-02-28T23:59:59.999Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (951_868_800_000, "2000-03-01T00:00:00.000Z"),
            (4_107_542_399_000, "2100-02-28T23:59:59.000Z"),
            (4_107_542_400_000, "2100-03-01T00:00:00.000Z"),
            (-1, "1969-12-31T23:59:59.999Z"),
        ] {
            assert_eq!(stamp(millis), said);
        }
    }

    #[test]
    fn entries_are_on_the_disk_once_it_has_settled_and_the_next_run_goes_on_below() {
        let temp = tempfile::tempdir().expect("tempdir");
        let dir = temp.path().join(DIR);
        for run in ["first", "second"] {
            let journal = Journal::start(log(&dir)).expect("a thread");
            journal.write(entry(run));
            journal.settle(Duration::from_secs(10));
        }
        let written = std::fs::read_to_string(dir.join("ghost.log")).expect("the log");
        let whats: Vec<Value> = written
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).expect("one JSON object a line"))
            .map(|line| line["what"].clone())
            .collect();
        assert_eq!(whats, ["first", "second"]);
    }

    /// Nobody waits for the log, not even while its thread is stuck on a disk that does not answer:
    /// what finds the line full is left out, and the log says how much.
    #[test]
    fn what_finds_the_line_full_is_left_out_and_counted() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (waiting, lines) = sync_channel(2);
        let missed = Arc::new(AtomicU64::new(0));
        let journal = Journal {
            waiting,
            missed: Arc::clone(&missed),
        };
        for _ in 0..5 {
            journal.write(entry("quit"));
        }
        journal.settle(Duration::ZERO);
        drop(journal);
        keep(log(temp.path()), &lines, &missed);
        let written = std::fs::read_to_string(temp.path().join("ghost.log")).expect("the log");
        assert_eq!(written.matches(r#""what":"quit""#).count(), 2);
        assert!(
            written.contains(r#""what":"missed","entries":3"#),
            "{written}"
        );
    }

    /// A folder that cannot be written to costs the log, never the app.
    #[test]
    fn a_log_that_cannot_be_written_is_left() {
        let temp = tempfile::tempdir().expect("tempdir");
        let blocked = temp.path().join(DIR);
        std::fs::write(&blocked, "a file where the folder belongs").expect("write");
        let journal = Journal::start(log(&blocked)).expect("a thread");
        journal.write(entry("quit"));
        journal.settle(Duration::from_secs(10));
        assert_eq!(
            std::fs::read_to_string(&blocked).expect("untouched"),
            "a file where the folder belongs"
        );
    }
}
