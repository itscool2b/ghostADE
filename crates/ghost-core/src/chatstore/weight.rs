//! How large the chats are, and giving back the room deleted ones left ([`crate::store::NotShrunk`]
//! says when that does not work).
//!
//! What a chat takes up is almost all in its messages, so [`ChatStore::weigh`] adds up their sizes.
//! SQLite knows a message's size without reading it, and still every row has to be visited, which
//! takes a while in a large database: it happens beside the writer, in short rounds with a rest in
//! each, says how far it is, and ends when nobody listens.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::Serialize;
use tokio::sync::oneshot;

use super::background::rest_after;
use super::readers::{self, Reader};
use super::retention::{self, Action, Policy};
use super::writer::Request;
use super::{ChatStore, StoreError, upkeep};
use crate::onboarding::GeneralPreferences;
use crate::store::{Fullness, Means, NotShrunk, Shrinking, Shrunk, fullness, make_smaller};
use crate::time::now_millis;

/// What nobody used for this many days counts as old.
const OLD_DAYS: u16 = 30;

const DAY: i64 = 86_400_000;

/// This many chats are named, the largest first.
const LARGEST: usize = 10;

/// Rows visited between two rests.
const SLICE: i64 = 4096;

/// How long one connection reads before the next one goes on: what waits for the readers to go
/// waits no longer than this.
const ROUND: Duration = Duration::from_millis(200);

/// Shrinking begins again this often when something was saved meanwhile.
const TRIES: u32 = 3;

/// How large the chats are, as far as they are read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct Weight {
    /// How much is read, in percent.
    pub read: u8,
    pub done: bool,
    /// What people and agents wrote.
    #[specta(type = specta_typescript::Number)]
    pub written: u64,
    /// What tools were asked and answered.
    #[specta(type = specta_typescript::Number)]
    pub tools: u64,
    /// How much of that is in chats nobody used for `old_days`.
    #[specta(type = specta_typescript::Number)]
    pub old_tools: u64,
    pub old_days: u16,
    pub archiving: Archiving,
    /// The largest chats.
    pub largest: Vec<HeavyChat>,
}

/// What Ghost's own archiving and deleting does about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
pub struct Archiving {
    /// The days without use after which it archives a chat; 0 for never. An archived chat takes up
    /// what it did before.
    pub archive_days: u16,
    /// The days after which it deletes one that it archived; 0 for never.
    pub delete_days: u16,
    /// How many chats deleting them now would take away, after `delete_days`, or after
    /// [`Weight::old_days`] where it never does...
    pub chats: u32,
    /// ...and how much they are.
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct HeavyChat {
    pub chat_id: String,
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
}

/// One chat's messages.
#[derive(Debug, Clone, Copy, Default)]
struct Messages {
    written: u64,
    tools: u64,
}

impl Messages {
    fn all(self) -> u64 {
        self.written.saturating_add(self.tools)
    }
}

/// The adding up on its way through the messages.
#[derive(Default)]
struct Sum {
    /// The last row that is read, and the last there was when it began.
    at: i64,
    end: i64,
    chats: HashMap<String, Messages>,
    /// Every chat that is not deleted, and when it was last used.
    used: HashMap<String, i64>,
    /// The chats deleting would take now.
    deletable: HashSet<String>,
    begun: bool,
}

impl Sum {
    /// Reads on for one round. Every slice is a statement of its own, so the write-ahead file can be
    /// folded back between them.
    fn read(&mut self, conn: &Reader, policy: Policy, now: i64) -> rusqlite::Result<()> {
        if !self.begun {
            self.begin(conn, policy, now)?;
        }
        let round = Instant::now();
        while self.at < self.end && round.elapsed() < ROUND {
            let slice = Instant::now();
            self.slice(conn)?;
            conn.rest(rest_after(slice.elapsed()))?;
        }
        Ok(())
    }

    fn begin(&mut self, conn: &Connection, policy: Policy, now: i64) -> rusqlite::Result<()> {
        self.used = conn
            .prepare("SELECT id, updated_at FROM chats WHERE deleted=0")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        self.deletable = retention::due(conn, now, policy)?
            .into_iter()
            .filter(|chat| chat.action == Action::Delete)
            .map(|chat| chat.id)
            .collect();
        self.end = conn.query_row("SELECT coalesce(max(rowid),0) FROM events", [], |row| {
            row.get(0)
        })?;
        self.begun = true;
        Ok(())
    }

    fn slice(&mut self, conn: &Connection) -> rusqlite::Result<()> {
        let mut statement = conn.prepare_cached(
            "SELECT rowid, chat_id, kind, octet_length(payload) FROM events \
             WHERE rowid>?1 ORDER BY rowid LIMIT ?2",
        )?;
        let mut rows = statement.query([self.at, SLICE])?;
        let mut last = None;
        while let Some(row) = rows.next()? {
            last = Some(row.get(0)?);
            let chat = row.get_ref(1)?.as_str()?;
            let bytes = u64::try_from(row.get::<_, i64>(3)?).unwrap_or_default();
            if !self.chats.contains_key(chat) {
                self.chats.insert(chat.to_owned(), Messages::default());
            }
            let Some(chat) = self.chats.get_mut(chat) else {
                continue;
            };
            let part = match row.get_ref(2)?.as_str()? {
                "tool_call" | "tool_update" => &mut chat.tools,
                _ => &mut chat.written,
            };
            *part = part.saturating_add(bytes);
        }
        // None left: what was there when it began was deleted meanwhile.
        self.at = last.unwrap_or(self.end);
        Ok(())
    }

    fn weight(&self, preferences: Preferences, now: i64) -> Weight {
        let done = self.begun && self.at >= self.end;
        let share = self.at.saturating_mul(100) / self.end.max(1);
        let mut weight = Weight {
            // Never 100 before it is.
            read: if done {
                100
            } else {
                u8::try_from(share.clamp(0, 99)).unwrap_or(99)
            },
            done,
            written: 0,
            tools: 0,
            old_tools: 0,
            old_days: OLD_DAYS,
            archiving: Archiving {
                archive_days: preferences.archive_days,
                delete_days: preferences.delete_days,
                chats: u32::try_from(self.deletable.len()).unwrap_or(u32::MAX),
                bytes: 0,
            },
            largest: Vec::new(),
        };
        let old = now.saturating_sub(DAY * i64::from(OLD_DAYS));
        for (id, messages) in &self.chats {
            // What is left of a deleted chat is on its way out.
            let Some(used) = self.used.get(id) else {
                continue;
            };
            weight.written = weight.written.saturating_add(messages.written);
            weight.tools = weight.tools.saturating_add(messages.tools);
            if *used < old {
                weight.old_tools = weight.old_tools.saturating_add(messages.tools);
            }
            if self.deletable.contains(id) {
                weight.archiving.bytes = weight.archiving.bytes.saturating_add(messages.all());
            }
            weight.largest.push(HeavyChat {
                chat_id: id.clone(),
                bytes: messages.all(),
            });
        }
        weight.largest.sort_by(|a, b| {
            b.bytes
                .cmp(&a.bytes)
                .then_with(|| a.chat_id.cmp(&b.chat_id))
        });
        weight.largest.truncate(LARGEST);
        weight.largest.retain(|chat| chat.bytes > 0);
        weight
    }
}

/// What of the preferences matters here.
#[derive(Debug, Clone, Copy)]
struct Preferences {
    archive_days: u16,
    delete_days: u16,
}

impl ChatStore {
    /// How much of the database's file nothing uses.
    pub async fn fullness(&self) -> Result<Fullness, StoreError> {
        self.beside("Couldn't read how full the chats' file is", |conn| {
            fullness(conn)
        })
        .await
    }

    /// Adds up how large the chats are, and tells `tell` how far it is, which answers whether
    /// anybody still listens.
    pub(crate) async fn weigh(
        &self,
        preferences: &GeneralPreferences,
        mut tell: impl FnMut(Weight) -> bool,
    ) -> Result<(), StoreError> {
        let now = now_millis();
        let of = Preferences {
            archive_days: preferences.auto_archive_days,
            delete_days: preferences.auto_delete_days,
        };
        // Where nothing is ever deleted, it says what would be.
        let policy = Policy::from(&GeneralPreferences {
            auto_delete_days: if of.delete_days == 0 {
                OLD_DAYS
            } else {
                of.delete_days
            },
            ..preferences.clone()
        });
        let mut sum = Sum::default();
        loop {
            sum = self
                .beside("Couldn't read how large the chats are", move |conn| {
                    sum.read(conn, policy, now)?;
                    Ok(sum)
                })
                .await?;
            let weight = sum.weight(of, now);
            let done = weight.done;
            if !tell(weight) || done {
                return Ok(());
            }
        }
    }

    /// Makes the database's file as small as what is in it (`store/shrink.rs`). `may` is asked
    /// before every try, and `stop` all along. Nothing waits for it but the short moment in which
    /// the new file takes the place of the old one.
    pub(crate) async fn shrink(
        &self,
        stop: Arc<AtomicBool>,
        tell: Arc<dyn Fn(Shrinking) + Send + Sync>,
        may: impl Fn() -> Result<(), NotShrunk>,
    ) -> Result<Shrunk, NotShrunk> {
        let Ok(_one) = self.shrinking.try_lock() else {
            return Err(NotShrunk::Underway);
        };
        let before = self.fullness().await.map_err(not_read)?.bytes;
        let mut tries = 1;
        loop {
            may()?;
            let clearing = self
                .beside("Couldn't read what is left of deleted chats", |conn| {
                    upkeep::remains(conn).map(|left| !left.is_empty())
                })
                .await
                .map_err(not_read)?;
            if clearing {
                return Err(NotShrunk::Clearing);
            }
            match self.shrink_once(&stop, &tell).await {
                Ok(()) => break,
                // Ghost keeps something for itself now and then.
                Err(NotShrunk::Changed) if tries < TRIES => tries += 1,
                Err(error) => return Err(error),
            }
        }
        let after = self.fullness().await.map_err(not_read)?.bytes;
        tracing::info!(before, after, "the database's file is smaller");
        Ok(Shrunk { before, after })
    }

    async fn shrink_once(
        &self,
        stop: &Arc<AtomicBool>,
        tell: &Arc<dyn Fn(Shrinking) + Send + Sync>,
    ) -> Result<(), NotShrunk> {
        let (readers, db) = (Arc::clone(&self.shared.readers), self.db_path.clone());
        let (stopped, tell) = (Arc::clone(stop), Arc::clone(tell));
        let smaller = self
            .rt
            .spawn_blocking(move || {
                let conn = readers.open(&db).map_err(|error| {
                    not_read(readers::error("Couldn't open the chats' file", &error))
                })?;
                let stop = || stopped.load(Ordering::Relaxed) || readers.is_closing();
                make_smaller(&db, conn, &stop, &*tell, &Means::REAL)
            })
            .await
            .map_err(|_| NotShrunk::Failed("Ghost had an internal error".into()))??;
        if stop.load(Ordering::Relaxed) {
            return Err(NotShrunk::Stopped);
        }
        let (reply, answer) = oneshot::channel();
        let request = Request::PutInPlace {
            smaller: Box::new(smaller),
            reply,
        };
        self.enqueue(256, request).await.map_err(not_read)?;
        // From here on it is carried out, so this waits for what became of it.
        self.rt
            .spawn_blocking(move || answer.blocking_recv())
            .await
            .map_err(|_| NotShrunk::Closing)?
            .map_err(|_| NotShrunk::Closing)?
    }
}

fn not_read(error: StoreError) -> NotShrunk {
    match error {
        StoreError::Closed => NotShrunk::Closing,
        StoreError::DiskFull => NotShrunk::DiskFull,
        error => NotShrunk::Failed(error.to_string()),
    }
}
