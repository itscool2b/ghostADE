//! A log file that is turned over as it grows: `<name>.<kind>` becomes `<name>.1.<kind>`, `.1`
//! becomes `.2`, and the oldest one beyond the limit is replaced.

use std::fs::{File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};

/// Lines appended to a file of at most `max_bytes`, of which `max_files` are kept, the current one
/// included. Nothing is opened, and no folder made, before the first line.
#[derive(Debug)]
pub struct RotatingFile {
    dir: PathBuf,
    name: String,
    kind: &'static str,
    max_bytes: u64,
    max_files: u32,
    file: Option<BufWriter<File>>,
    /// Bytes in the current file.
    size: u64,
}

impl RotatingFile {
    /// `name` without its ending, `kind` the ending.
    pub fn new(
        dir: PathBuf,
        name: String,
        kind: &'static str,
        max_bytes: u64,
        max_files: u32,
    ) -> RotatingFile {
        RotatingFile {
            dir,
            name,
            kind,
            max_bytes,
            max_files,
            file: None,
            size: 0,
        }
    }

    /// The current file (0), or one that was turned over that many times.
    pub fn path(&self, generation: u32) -> PathBuf {
        let (name, kind) = (&self.name, self.kind);
        self.dir.join(if generation == 0 {
            format!("{name}.{kind}")
        } else {
            format!("{name}.{generation}.{kind}")
        })
    }

    /// Appends `line` and a line break. It is on the disk after the next [`Self::flush`].
    pub fn append(&mut self, line: &str) -> io::Result<()> {
        let len = u64::try_from(line.len())
            .unwrap_or(u64::MAX)
            .saturating_add(1);
        if self.file.is_some() && self.size > 0 && self.size.saturating_add(len) > self.max_bytes {
            self.rotate()?;
        }
        if self.file.is_none() {
            self.open()?;
        }
        if let Some(file) = &mut self.file {
            file.write_all(line.as_bytes())?;
            file.write_all(b"\n")?;
            self.size = self.size.saturating_add(len);
        }
        Ok(())
    }

    pub fn flush(&mut self) -> io::Result<()> {
        self.file.as_mut().map_or(Ok(()), BufWriter::flush)
    }

    /// Lets go of the file. A later line opens it again.
    pub fn close(&mut self) {
        self.file = None;
    }

    fn open(&mut self) -> io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let path = self.path(0);
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        self.size = file.metadata()?.len();
        self.file = Some(BufWriter::new(file));
        Ok(())
    }

    /// Shifts every kept file one generation up and starts an empty current file.
    fn rotate(&mut self) -> io::Result<()> {
        if let Some(mut file) = self.file.take() {
            file.flush()?;
        }
        let oldest = self.max_files.saturating_sub(1);
        if oldest == 0 {
            remove_if_present(&self.path(0))?;
        } else {
            remove_if_present(&self.path(oldest))?;
            for generation in (1..oldest).rev() {
                rename_if_present(&self.path(generation), &self.path(generation + 1))?;
            }
            rename_if_present(&self.path(0), &self.path(1))?;
        }
        self.size = 0;
        self.open()
    }
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn rename_if_present(from: &Path, to: &Path) -> io::Result<()> {
    match std::fs::rename(from, to) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(file: &RotatingFile, generation: u32) -> Option<String> {
        std::fs::read_to_string(file.path(generation)).ok()
    }

    #[test]
    fn the_newest_files_are_kept_and_a_later_start_goes_on_in_the_current_one() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("logs");
        let open = || RotatingFile::new(dir.clone(), "app".into(), "log", 12, 3);
        let mut file = open();
        assert!(!dir.exists(), "nothing is made before the first line");
        for line in ["one", "two", "three"] {
            file.append(line).unwrap();
        }
        file.flush().unwrap();
        assert_eq!(read(&file, 0).as_deref(), Some("three\n"));
        assert_eq!(read(&file, 1).as_deref(), Some("one\ntwo\n"));
        drop(file);

        // What an earlier run left counts towards the limit.
        let mut file = open();
        for line in ["four", "a line longer than the limit", "five"] {
            file.append(line).unwrap();
        }
        file.flush().unwrap();
        assert_eq!(read(&file, 0).as_deref(), Some("five\n"));
        assert_eq!(
            read(&file, 1).as_deref(),
            Some("a line longer than the limit\n")
        );
        assert_eq!(read(&file, 2).as_deref(), Some("three\nfour\n"));
        assert_eq!(read(&file, 3), None, "the oldest is gone");
    }

    #[test]
    fn one_file_alone_starts_over() {
        let temp = tempfile::tempdir().unwrap();
        let mut file = RotatingFile::new(temp.path().into(), "app".into(), "log", 6, 1);
        for line in ["one", "two"] {
            file.append(line).unwrap();
        }
        file.close();
        assert_eq!(read(&file, 0).as_deref(), Some("two\n"));
        assert_eq!(read(&file, 1), None);
    }
}
