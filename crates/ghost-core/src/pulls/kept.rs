//! The last answers, kept in one file of the profile so the page opens with something on it.
//! Nothing depends on the file: without it the page is empty until GitHub answers again.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use ghost_protocol::Millis;
use ghost_protocol::pulls::LinearTeam;
use serde::{Deserialize, Serialize};

use super::facts::{Issue, Listed, Mine, Pull};
use super::linear;
use crate::fsutil::{JsonFile, read_json, write_atomic};

const FILE: &str = "pulls.json";
/// A file of another shape is left unread and written anew.
const VERSION: u32 = 1;
const LONGEST: usize = 6 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct KeptLinear {
    pub(crate) asked_at: Option<Millis>,
    pub(crate) issues: Vec<linear::Issue>,
    pub(crate) teams: Vec<LinearTeam>,
    pub(crate) more: bool,
}

/// Everything known, by repository (in lower case).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Kept {
    pub(crate) version: u32,
    pub(crate) pulls: HashMap<String, Listed<Pull>>,
    pub(crate) mine: Vec<Mine>,
    pub(crate) issues: HashMap<String, Listed<Issue>>,
    pub(crate) assigned: Vec<Issue>,
    pub(crate) linear: Option<KeptLinear>,
}

impl Kept {
    pub(crate) fn path(profile_dir: &Path) -> PathBuf {
        profile_dir.join(FILE)
    }

    /// Blocking.
    pub(crate) fn read(path: &Path) -> Self {
        if std::fs::metadata(path).is_ok_and(|meta| meta.len() > 2 * LONGEST as u64) {
            return Self::default();
        }
        match read_json::<Self>(path) {
            JsonFile::Valid(kept) if kept.version == VERSION => kept,
            _ => Self::default(),
        }
    }

    /// Forgets repositories no project works in any more.
    pub(crate) fn only(&mut self, wanted: impl Fn(&str) -> bool) {
        self.pulls.retain(|key, _| wanted(key));
        self.issues.retain(|key, _| wanted(key));
    }

    /// Blocking. Those asked longest ago stay out when it is too much for one file.
    pub(crate) fn write(mut self, path: &Path) -> crate::Result<()> {
        self.version = VERSION;
        loop {
            let bytes = serde_json::to_vec(&self).unwrap_or_default();
            if bytes.len() <= LONGEST {
                return write_atomic(path, &bytes);
            }
            fn oldest<Row>(list: &HashMap<String, Listed<Row>>) -> Option<String> {
                list.iter()
                    .min_by_key(|(_, listed)| listed.asked_at)
                    .map(|(key, _)| key.clone())
            }
            let before = (self.pulls.len(), self.issues.len());
            if let Some(key) = oldest(&self.pulls) {
                self.pulls.remove(&key);
            }
            if let Some(key) = oldest(&self.issues) {
                self.issues.remove(&key);
            }
            if before == (0, 0) {
                return Ok(());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pulls::shape::Repository;

    fn listed(name: &str, at: Millis, title: usize) -> Listed<Issue> {
        Listed {
            asked_at: Some(at),
            rows: vec![Issue {
                number: 1,
                title: "x".repeat(title),
                author: "ana".into(),
                labels: vec![],
                assigned: false,
                opened_at: 1,
                updated_at: 1,
                repository: name.into(),
            }],
            ..Listed::nothing(&Repository::parse(name).unwrap())
        }
    }

    #[test]
    fn what_was_known_is_known_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = Kept::path(dir.path());
        assert_eq!(Kept::read(&path), Kept::default());
        let mut kept = Kept::default();
        kept.issues.insert("a/b".into(), listed("a/b", 5, 3));
        kept.issues.insert("c/d".into(), listed("c/d", 6, 3));
        kept.only(|key| key == "a/b");
        kept.clone().write(&path).unwrap();
        let read = Kept::read(&path);
        assert_eq!(read.issues, kept.issues);
        assert!(!read.issues.contains_key("c/d"));
        for other in ["", "{", "{\"version\":9}", "[]"] {
            std::fs::write(&path, other).unwrap();
            assert_eq!(Kept::read(&path), Kept::default(), "{other}");
        }
    }

    #[test]
    fn the_file_never_grows_past_its_size() {
        let dir = tempfile::tempdir().unwrap();
        let path = Kept::path(dir.path());
        let mut kept = Kept::default();
        for number in 0..5 {
            let name = format!("a/r{number}");
            kept.issues
                .insert(name.clone(), listed(&name, number, LONGEST / 3));
        }
        kept.write(&path).unwrap();
        assert!(std::fs::metadata(&path).unwrap().len() <= LONGEST as u64);
        let mut left: Vec<String> = Kept::read(&path).issues.into_keys().collect();
        left.sort();
        assert_eq!(left, ["a/r3", "a/r4"], "the newest stay");
    }
}
