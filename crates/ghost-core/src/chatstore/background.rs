//! What the store does by itself: tidying up ([`super::upkeep`]) and merging finished turns
//! ([`super::merge`]).
//!
//! **Nothing here may hold up what the person does.** Whatever has to be searched for or worked out
//! happens beside the writer ([`super::readers`]). The writer only gets small steps, one at a time,
//! each a transaction of its own that touches a bounded number of rows and bytes, with a rest after
//! each, so live work always goes between them. A step asks again for everything it relies on: one
//! that comes too late changes nothing.
//!
//! No timer of the runtime is used here, only threads that may block, so a pass never has a part in
//! a test on paused time.

use std::ops::RangeInclusive;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use super::readers::{Reader, Readers};
use super::writer::{Request, Shared};
use super::{ChatStore, StoreError};

/// The most rows one step touches...
pub(crate) const STEP_ROWS: usize = 256;
/// ...and the most bytes, though always at least one row.
pub(crate) const STEP_BYTES: u64 = 1024 * 1024;
/// Text goes into the search index and out of it word by word, so a step takes less of it.
pub(crate) const STEP_TEXT: u64 = 256 * 1024;

/// How much of the messages one read goes through before it rests. A read that never ends keeps the
/// write-ahead file from being folded back.
pub(crate) const SLICE_BYTES: usize = 16 * 1024 * 1024;

/// The rest after a step or a long read: as long as it took, within this.
const REST: RangeInclusive<Duration> = Duration::from_millis(2)..=Duration::from_millis(50);

/// The rest after work that took `length`.
pub(crate) fn rest_after(length: Duration) -> Duration {
    length.clamp(*REST.start(), *REST.end())
}

/// Cuts rows into windows of at most `rows` and `bytes`, each of at least one row.
pub(crate) fn windows<T>(
    sized: impl IntoIterator<Item = (T, u64)>,
    rows: usize,
    bytes: u64,
) -> Vec<Vec<T>> {
    let mut out: Vec<Vec<T>> = Vec::new();
    let mut held = 0u64;
    for (row, size) in sized {
        match out.last_mut() {
            Some(window) if window.len() < rows && held.saturating_add(size) <= bytes => {
                held = held.saturating_add(size);
                window.push(row);
            }
            _ => {
                held = size;
                out.push(vec![row]);
            }
        }
    }
    out
}

/// The way a pass reaches the store. It holds the store only while it sends something, so the
/// store can close at any time.
pub(crate) struct Background {
    store: Weak<ChatStore>,
    readers: Arc<Readers>,
}

impl Background {
    pub(super) fn new(store: Weak<ChatStore>, shared: &Shared) -> Background {
        Background {
            store,
            readers: Arc::clone(&shared.readers),
        }
    }

    /// The store, unless it is gone.
    pub(super) fn store(&self) -> Result<Arc<ChatStore>, StoreError> {
        self.store.upgrade().ok_or(StoreError::Closed)
    }

    /// Reads beside the writer; `what` begins the sentence a failure is told with.
    pub(super) async fn read<T: Send + 'static>(
        &self,
        what: &'static str,
        read: impl FnOnce(&Reader) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T, StoreError> {
        self.store()?.beside(what, read).await
    }

    /// Sends the writer one step of about `bytes`, waits for its answer, then rests as long as
    /// that took: the busier the line is, the more room the pass leaves in it.
    pub(super) async fn step<T: Send + 'static>(
        &self,
        bytes: usize,
        request: impl FnOnce(oneshot::Sender<Result<T, StoreError>>) -> Request,
    ) -> Result<T, StoreError> {
        let started = Instant::now();
        let (reply, answer) = oneshot::channel();
        let store = self.store()?;
        store.enqueue(bytes, request(reply)).await?;
        let rt = store.rt.clone();
        drop(store);
        let readers = Arc::clone(&self.readers);
        rt.spawn_blocking(move || {
            let done = answer.blocking_recv().map_err(|_| StoreError::Closed)??;
            if readers.rest(rest_after(started.elapsed())) {
                Ok(done)
            } else {
                Err(StoreError::Closed)
            }
        })
        .await
        .unwrap_or(Err(StoreError::Closed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_holds_at_most_its_rows_and_bytes_and_at_least_one_row() {
        let sized = |sizes: &[u64]| {
            sizes
                .iter()
                .copied()
                .enumerate()
                .collect::<Vec<(usize, u64)>>()
        };
        assert!(windows(sized(&[]), 3, 10).is_empty());
        assert_eq!(
            windows(sized(&[1, 1, 1, 1]), 3, 10),
            [vec![0, 1, 2], vec![3]]
        );
        assert_eq!(
            windows(sized(&[4, 6, 1, 99, 0, 0]), 3, 10),
            [vec![0, 1], vec![2], vec![3], vec![4, 5]],
            "a row larger than a window has one of its own"
        );
        assert_eq!(windows(sized(&[u64::MAX, u64::MAX]), 3, 10).len(), 2);
    }

    #[test]
    fn a_rest_is_as_long_as_the_work_within_its_bounds() {
        let ms = Duration::from_millis;
        assert_eq!(rest_after(Duration::ZERO), ms(2));
        assert_eq!(rest_after(ms(20)), ms(20));
        assert_eq!(rest_after(ms(5_000)), ms(50));
    }
}
