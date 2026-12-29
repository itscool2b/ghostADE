//! Read-only connections beside the writer, for every read that takes long enough to hold others up:
//! counting line edits, a project's page, merging a finished turn, the upkeep. In WAL mode they
//! never keep the writer waiting, nor it them.
//!
//! The writer's connection must be the last one to close. Only the last one folds the write-ahead
//! file back and removes it, and a file left behind reads as a crash: the next start would check
//! the whole database for damage. So the store keeps a list of what is open here, and closing stops
//! every one of them in the middle of its statement and waits until it is gone.

use std::collections::HashMap;
use std::ops::Deref;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rusqlite::{Connection, InterruptHandle, OpenFlags, ffi};

use super::StoreError;

/// How long a read waits for another program that holds the whole file.
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// An interrupt only reaches a statement that is running, so closing asks again this often.
const ASK_AGAIN: Duration = Duration::from_millis(5);

/// The connections open beside the writer.
#[derive(Default)]
pub(crate) struct Readers {
    state: Mutex<State>,
    /// A connection closed, or the store is closing.
    changed: Condvar,
}

#[derive(Default)]
struct State {
    closing: bool,
    next: u64,
    open: HashMap<u64, InterruptHandle>,
}

impl Readers {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A new read-only connection to the profile's database, unless the store is closing.
    pub(crate) fn open(self: &Arc<Self>, db: &Path) -> rusqlite::Result<Reader> {
        if self.is_closing() {
            return Err(closing());
        }
        let conn = Connection::open_with_flags(
            db,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(BUSY_TIMEOUT)?;
        let mut state = self.lock();
        if state.closing {
            return Err(closing());
        }
        let id = state.next;
        state.next += 1;
        state.open.insert(id, conn.get_interrupt_handle());
        Ok(Reader {
            conn: Some(conn),
            id,
            readers: Arc::clone(self),
        })
    }

    pub(crate) fn is_closing(&self) -> bool {
        self.lock().closing
    }

    /// Rests for `length`, on a thread that may block. Returns false, at once, when the store
    /// closes meanwhile.
    pub(crate) fn rest(&self, length: Duration) -> bool {
        let until = Instant::now() + length;
        let mut state = self.lock();
        loop {
            if state.closing {
                return false;
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return true;
            }
            state = self
                .changed
                .wait_timeout(state, left)
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
    }

    /// No connection opens from now on, and what is under way stops soon.
    pub(crate) fn begin_close(&self) {
        let mut state = self.lock();
        state.closing = true;
        for running in state.open.values() {
            running.interrupt();
        }
        drop(state);
        self.changed.notify_all();
    }

    /// Stops every read and waits until its connection is closed, at most `limit`. Returns whether
    /// none is left.
    pub(crate) fn close(&self, limit: Duration) -> bool {
        self.begin_close();
        let until = Instant::now() + limit;
        let mut state = self.lock();
        while !state.open.is_empty() {
            if Instant::now() >= until {
                return false;
            }
            for running in state.open.values() {
                running.interrupt();
            }
            state = self
                .changed
                .wait_timeout(state, ASK_AGAIN)
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
        true
    }
}

/// One read-only connection, on the store's list until it is closed.
pub(crate) struct Reader {
    conn: Option<Connection>,
    id: u64,
    readers: Arc<Readers>,
}

impl Reader {
    /// Rests between two parts of a long read; fails once the store closes.
    pub(crate) fn rest(&self, length: Duration) -> rusqlite::Result<()> {
        if self.readers.rest(length) {
            Ok(())
        } else {
            Err(closing())
        }
    }
}

impl Deref for Reader {
    type Target = Connection;

    #[allow(
        clippy::expect_used,
        reason = "the connection is only taken when this is dropped"
    )]
    fn deref(&self) -> &Connection {
        self.conn.as_ref().expect("an open reader")
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        // Closed first, then off the list: the writer closes once the list is empty.
        drop(self.conn.take());
        self.readers.lock().open.remove(&self.id);
        self.readers.changed.notify_all();
    }
}

/// What a read gets that comes while the store closes: the same as one that was stopped.
fn closing() -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(ffi::Error::new(ffi::SQLITE_INTERRUPT), None)
}

/// What a read beside the writer failed with: a stopped one means that the store closed.
pub(crate) fn error(what: &str, error: &rusqlite::Error) -> StoreError {
    if error.sqlite_error_code() == Some(rusqlite::ErrorCode::OperationInterrupted) {
        return StoreError::Closed;
    }
    StoreError::Other(format!("{what}: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("a.db");
        let conn = Connection::open(&path).expect("open");
        conn.execute_batch(
            "PRAGMA journal_mode = WAL; CREATE TABLE t (x); INSERT INTO t VALUES (1);",
        )
        .expect("fill");
        (dir, path)
    }

    /// Closing stops a read in the middle of its statement and one that only rests, and nothing
    /// opens afterwards.
    #[test]
    fn closing_stops_what_reads_and_what_rests() {
        let (_dir, path) = database();
        let readers = Arc::new(Readers::default());
        let (started, running) = std::sync::mpsc::channel();
        let endless = std::thread::spawn({
            let (readers, path) = (Arc::clone(&readers), path.clone());
            move || {
                let reader = readers.open(&path).expect("reader");
                started.send(()).expect("started");
                reader
                    .query_row(
                        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) \
                         SELECT count(*) FROM n",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .expect_err("it never ends by itself")
            }
        });
        let resting = std::thread::spawn({
            let readers = Arc::clone(&readers);
            move || readers.rest(Duration::from_secs(60))
        });
        running.recv().expect("running");
        assert!(readers.close(Duration::from_secs(20)));
        let stopped = endless.join().expect("thread");
        assert_eq!(error("Reading", &stopped), StoreError::Closed);
        assert!(!resting.join().expect("thread"), "the rest ended early");
        let refused = readers.open(&path).err().expect("closed for good");
        assert_eq!(error("Reading", &refused), StoreError::Closed);
        assert!(!readers.rest(Duration::ZERO));
    }

    /// A connection that is dropped leaves the list, and one that stays open past the limit is
    /// reported.
    #[test]
    fn closing_says_when_a_read_outlasts_it() {
        let (_dir, path) = database();
        let readers = Arc::new(Readers::default());
        drop(readers.open(&path).expect("reader"));
        assert!(readers.lock().open.is_empty());
        let open = readers.open(&path).expect("reader");
        assert!(!readers.close(Duration::from_millis(20)));
        drop(open);
        assert!(readers.close(Duration::ZERO));
    }
}
