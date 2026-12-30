//! A session's file, read a line at a time and never whole: some are gigabytes. Codex packs its
//! older ones with Zstandard, and those read like any other.
use std::borrow::Cow;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use ghost_protocol::Millis;

use crate::session::terminal_import::{Imported, Reading, Vendor};

const BUFFER: usize = 256 * 1024;
/// A line longer than this is passed over and counted as unread. The longest ones hold pictures and
/// what tools printed, not words.
const LINE_LIMIT: u64 = 64 * 1024 * 1024;

/// Whether a session's file is packed, by its name.
pub(in crate::session) fn packed(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "zst")
}

pub(in crate::session) struct Lines {
    source: Box<dyn BufRead + Send>,
    line: Vec<u8>,
    read: u64,
}

pub(in crate::session) enum Line<'a> {
    Text(Cow<'a, str>),
    TooLong,
}

impl Lines {
    pub fn open(path: &Path) -> io::Result<Self> {
        let file = File::open(path)?;
        let source: Box<dyn BufRead + Send> = if packed(path) {
            Box::new(BufReader::with_capacity(BUFFER, zstd::Decoder::new(file)?))
        } else {
            Box::new(BufReader::with_capacity(BUFFER, file))
        };
        Ok(Self::of(source))
    }

    pub fn of(source: Box<dyn BufRead + Send>) -> Self {
        Self {
            source,
            line: Vec::new(),
            read: 0,
        }
    }

    /// The next line, without its end; `None` after the last. A line the file breaks off in is
    /// given like any other: an agent may be writing it.
    pub fn next(&mut self) -> io::Result<Option<Line<'_>>> {
        let mut length = self.take()?;
        if length == 0 {
            return Ok(None);
        }
        if length == LINE_LIMIT && !self.line.ends_with(b"\n") {
            while length == LINE_LIMIT && !self.line.ends_with(b"\n") {
                length = self.take()?;
            }
            self.line = Vec::new();
            return Ok(Some(Line::TooLong));
        }
        while matches!(self.line.last(), Some(b'\n' | b'\r')) {
            self.line.pop();
        }
        Ok(Some(Line::Text(String::from_utf8_lossy(&self.line))))
    }

    /// Bytes read so far, unpacked.
    pub fn read(&self) -> u64 {
        self.read
    }

    fn take(&mut self) -> io::Result<u64> {
        self.line.clear();
        let length = self
            .source
            .by_ref()
            .take(LINE_LIMIT)
            .read_until(b'\n', &mut self.line)? as u64;
        self.read += length;
        Ok(length)
    }
}

/// What was said in the session at `path`. `None` when `stop` says so before the end. What a damaged
/// file still gives is kept, and marked as not whole.
pub(in crate::session) fn whole(
    vendor: Vendor,
    path: &Path,
    stop: &dyn Fn() -> bool,
) -> io::Result<Option<Imported>> {
    let mut lines = Lines::open(path)?;
    let mut reading = Reading::new(vendor);
    let mut cut = false;
    let mut seen = 0u64;
    loop {
        if seen.is_multiple_of(64) && stop() {
            return Ok(None);
        }
        seen += 1;
        match lines.next() {
            Ok(Some(Line::Text(line))) => reading.line(&line),
            Ok(Some(Line::TooLong)) => reading.unread(),
            Ok(None) => break,
            Err(error) if reading.first().is_none() => return Err(error),
            Err(_) => {
                cut = true;
                break;
            }
        }
    }
    let mut imported = reading.finish();
    imported.truncated |= cut;
    Ok(Some(imported))
}

/// What was said in a session from `at` on, by the times its lines have: for a file that was packed
/// then, whose length says nothing of the one the agent goes on in.
pub(in crate::session) fn since(vendor: Vendor, path: &Path, at: Millis) -> Imported {
    let read = whole(vendor, path, &|| false).ok().flatten();
    let mut turns = read.unwrap_or_default().turns;
    turns.retain(|turn| turn.started_at >= at);
    Imported {
        turns,
        ..Imported::default()
    }
}

/// The last whole lines of a file, oldest first: what they say of the session's end and name. A
/// packed file has no end that can be read without the rest.
pub(in crate::session) fn tail(path: &Path, bytes: u64) -> io::Result<Vec<String>> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    let start = length.saturating_sub(bytes);
    file.seek(SeekFrom::Start(start))?;
    let mut end = Vec::new();
    file.take(bytes).read_to_end(&mut end)?;
    let text = String::from_utf8_lossy(&end);
    let whole = if start == 0 {
        &text[..]
    } else {
        text.split_once('\n').map_or("", |(_, rest)| rest)
    };
    Ok(whole.lines().map(str::to_owned).collect())
}

#[cfg(test)]
mod tests;
