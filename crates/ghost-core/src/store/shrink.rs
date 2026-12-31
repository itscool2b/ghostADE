//! Giving back the room that deleted chats left in the database.
//!
//! SQLite keeps the pages of deleted rows for rows to come, so the file never gets smaller by
//! itself. Shrinking writes what is still used into a new file beside it and puts that in its place:
//!
//! 1. [`make`] copies the database (`VACUUM INTO`) on a read-only connection of its own while the
//!    store goes on, syncs the copy and reads it back whole: SQLite's own check, the same tables,
//!    and as many rows in each.
//! 2. [`Store::put_in_place`] closes the store and puts the copy where the database was: only with
//!    the database to itself (the open lock, held exclusively), and only when nothing was saved
//!    since the copy was begun, which the connection that made it can tell. The old file keeps a
//!    second name until the new one was opened, and comes back when it can't be.
//!
//! So whatever ends this early (Stop, a full disk, something saved meanwhile, a power cut) leaves
//! one whole database with everything in it, and what it leaves lying about goes at the next open
//! ([`tidy`]).

use std::fs;
use std::io;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode, InterruptHandle, OpenFlags};
use serde::Serialize;

use super::copies::{Rules, patiently, rename, spare};
use super::lock::{self, Hold, OpenLock};
use super::salvage::vacuum_into;
use super::{
    BUSY_TIMEOUT, Ctx, Failure, SCHEMA_VERSION, Store, attempt, connect, db_file_name, is_damage,
    is_non_empty_file, migrations, open_locked, quick_check, recovery, remove_with_sidecars,
};
use crate::disk::room::{self, words};
use crate::error::CoreError;
use crate::fsutil::{self, SQLITE_SIDECARS};
use crate::time::now_millis;

/// The new file until it is the database, beside it. No name a copy has.
const NEW: &str = ".smaller.partial";
/// The old file's second name while the new one takes its place.
const BEFORE: &str = ".before-shrinking";

/// Less than this is not worth a wait...
const WORTH: u64 = 100 * 1024 * 1024;
/// ...nor is less than this part of the file.
const WORTH_PART: u64 = 20;

/// What writing the new file and reading it back comes to in a second, on a disk that is not fast.
const EACH_SECOND: u64 = 80 * 1024 * 1024;

/// How often the copying is looked at, and how often whether something was saved meanwhile.
const LOOK: Duration = Duration::from_millis(100);
const LOOK_FOR_SAVES: Duration = Duration::from_secs(1);

/// How long the database's own file is asked for again when it does not open at once.
const OPEN_AGAIN_FOR: Duration = Duration::from_secs(10);

/// How much of the database's file nothing uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
pub struct Fullness {
    /// The whole file.
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
    /// What deleted chats left in it.
    #[specta(type = specta_typescript::Number)]
    pub empty: u64,
    /// The room on the disk that shrinking it needs for a while.
    #[specta(type = specta_typescript::Number)]
    pub needed: u64,
    /// About how many seconds that takes.
    pub seconds: u32,
    /// Whether it is worth it.
    pub worth: bool,
}

/// Reads two numbers from the file's header.
pub(crate) fn fullness(conn: &Connection) -> rusqlite::Result<Fullness> {
    let pragma = |name: &str| {
        conn.query_row(&format!("PRAGMA {name}"), [], |row| row.get::<_, i64>(0))
            .map(|value| u64::try_from(value).unwrap_or_default())
    };
    let page = pragma("page_size")?;
    Ok(fullness_of(
        pragma("page_count")?.saturating_mul(page),
        pragma("freelist_count")?.saturating_mul(page),
    ))
}

fn fullness_of(bytes: u64, empty: u64) -> Fullness {
    let used = bytes.saturating_sub(empty);
    Fullness {
        bytes,
        empty,
        needed: used.saturating_add(spare(used)),
        seconds: u32::try_from(used / EACH_SECOND).unwrap_or(u32::MAX).max(1),
        worth: empty >= WORTH && empty >= bytes / WORTH_PART,
    }
}

/// How far shrinking is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum Shrinking {
    /// So much of the new file is written, of about so much.
    Writing {
        #[specta(type = specta_typescript::Number)]
        bytes: u64,
        #[specta(type = specta_typescript::Number)]
        of: u64,
    },
    /// The new file is read back.
    Checking,
}

/// What it came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
pub struct Shrunk {
    #[specta(type = specta_typescript::Number)]
    pub before: u64,
    #[specta(type = specta_typescript::Number)]
    pub after: u64,
}

/// Why the file is as large as it was. Whatever it says, nothing was changed.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum NotShrunk {
    #[error("Stopped. Nothing was changed.")]
    Stopped,
    #[error(
        "Something was saved while Ghost was at it, so it stopped, and nothing was changed. Try again when no agent is working."
    )]
    Changed,
    #[error(
        "This needs {} on the disk for a while, and it has {}. Free up {} and try again. Nothing was changed.",
        words(*.needed),
        words(*.room),
        words(.needed.saturating_sub(*.room))
    )]
    NoRoom { needed: u64, room: u64 },
    #[error(
        "The disk ran full before the new file was whole, so Ghost removed it again. Free up some room and try again. Nothing was changed."
    )]
    DiskFull,
    #[error(
        "Something else has the chats open, for example a ghost command in a terminal. Try again once it has ended. Nothing was changed."
    )]
    InUse,
    #[error(
        "The chats are kept in another place through a link, so Ghost leaves the file as it is."
    )]
    Linked,
    #[error("Ghost is making it smaller already.")]
    Underway,
    #[error("Ghost is still clearing what deleted chats left. Try again in a few minutes.")]
    Clearing,
    #[error("{0} Nothing was changed.")]
    Busy(String),
    #[error("Ghost is closing. Nothing was changed.")]
    Closing,
    #[error("Making it smaller failed: {0}. Nothing was changed.")]
    Failed(String),
}

/// What a disk can do, so tests can stand in for one that is full or fails.
pub(crate) struct Means<'a> {
    pub(crate) free: &'a (dyn Fn(&Path) -> io::Result<u64> + Sync),
    /// Writes what the database uses into a new file.
    pub(crate) copy: &'a (dyn Fn(&Connection, &Path) -> rusqlite::Result<()> + Sync),
}

impl Means<'static> {
    pub(crate) const REAL: Means<'static> = Means {
        free: &room::free,
        copy: &vacuum_into,
    };
}

/// The new file, for as long as it is not the database: it goes when this does.
struct New(PathBuf);

impl Drop for New {
    fn drop(&mut self) {
        remove_with_sidecars(&self.0);
    }
}

/// A smaller copy of the whole database, read back, that waits to take its place.
pub(crate) struct Smaller<C> {
    new: New,
    /// The connection it was made on, which sees whether anything was saved since.
    conn: C,
    version: i64,
}

impl<C> Smaller<C> {
    pub(crate) fn conn(&self) -> &C {
        &self.conn
    }
}

impl<C: Deref<Target = Connection>> Smaller<C> {
    /// Whether anybody saved something since the copy was begun. What can't be told counts as yes.
    fn is_old(&self) -> bool {
        data_version(&self.conn).ok() != Some(self.version)
    }
}

/// A number that changes for a connection each time another one saved something.
fn data_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("PRAGMA data_version", [], |row| row.get(0))
}

/// Writes the smaller copy. `conn` only reads; `stop` is asked again and again.
pub(crate) fn make<C: Deref<Target = Connection>>(
    db: &Path,
    conn: C,
    stop: &(dyn Fn() -> bool + Sync),
    tell: &(dyn Fn(Shrinking) + Sync),
    means: &Means<'_>,
) -> Result<Smaller<C>, NotShrunk> {
    let own = fs::symlink_metadata(db)
        .is_ok_and(|meta| meta.is_file() && !crate::uninstall::is_link(&meta));
    if !own {
        // The new file would take the place of the link, not of what it leads to.
        return Err(NotShrunk::Linked);
    }
    let new = New(fsutil::with_suffix(db, NEW));
    remove_with_sidecars(&new.0);
    if recovery::recorded_damage(db).is_some() {
        return Err(damaged());
    }
    // Read before anything else: whatever is saved from here on counts.
    let version = data_version(&conn).map_err(|error| cut_off(db, &error, false))?;
    let full = fullness(&conn).map_err(|error| cut_off(db, &error, false))?;
    match (means.free)(fsutil::parent_dir(db)) {
        Ok(room) if room < full.needed => {
            return Err(NotShrunk::NoRoom {
                needed: full.needed,
                room,
            });
        }
        Ok(_) => {}
        // Then the copying finds out, and what is cut off goes.
        Err(error) => tracing::warn!(%error, "could not read how much room the disk has"),
    }
    let began = Instant::now();
    let of = full.bytes.saturating_sub(full.empty);
    let saved = Saves::new(db);
    let look = || {
        let bytes = fs::metadata(&new.0).map_or(0, |meta| meta.len());
        tell(Shrinking::Writing {
            bytes: bytes.min(of),
            of,
        });
        stop() || saved.any()
    };
    tell(Shrinking::Writing { bytes: 0, of });
    if stop() {
        return Err(NotShrunk::Stopped);
    }
    watched(&conn, &look, || (means.copy)(&conn, &new.0)).map_err(|error| {
        if !stop() && saved.seen() {
            return NotShrunk::Changed;
        }
        cut_off(db, &error, stop())
    })?;
    drop(saved);
    fsutil::sync_file(&new.0).map_err(|error| not_kept(&error))?;
    tell(Shrinking::Checking);
    read_back(db, &conn, version, &new.0, stop)?;
    #[cfg(unix)]
    if let Ok(meta) = fs::metadata(db) {
        let _ = fs::set_permissions(&new.0, meta.permissions());
    }
    if stop() {
        return Err(NotShrunk::Stopped);
    }
    tracing::info!(
        before = full.bytes,
        used = of,
        ms = began.elapsed().as_millis(),
        "wrote a smaller copy of the database"
    );
    Ok(Smaller { new, conn, version })
}

/// Why a statement did not get to its end.
fn cut_off(db: &Path, error: &rusqlite::Error, stopped: bool) -> NotShrunk {
    match error.sqlite_error_code() {
        Some(ErrorCode::OperationInterrupted) if stopped => NotShrunk::Stopped,
        Some(ErrorCode::OperationInterrupted) => NotShrunk::Closing,
        Some(ErrorCode::DiskFull) => NotShrunk::DiskFull,
        // The new file is empty when the copying begins, so this is about the database itself.
        _ if is_damage(error) => {
            if let Err(note) = recovery::mark_damaged(db, &error.to_string()) {
                tracing::warn!(error = %note, "could not record the damage for the next open");
            }
            damaged()
        }
        _ => NotShrunk::Failed(error.to_string()),
    }
}

fn damaged() -> NotShrunk {
    NotShrunk::Busy(
        "Some of the saved data can't be read. Restart Ghost to repair it first.".into(),
    )
}

fn not_kept(error: &io::Error) -> NotShrunk {
    if matches!(
        error.kind(),
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded
    ) {
        NotShrunk::DiskFull
    } else {
        NotShrunk::Failed(error.to_string())
    }
}

/// Looks beside the copying whether anything is saved meanwhile, so a copy nobody can use any more
/// ends soon, and with it the work it makes the disk.
struct Saves(Mutex<Option<Glance>>);

struct Glance {
    conn: Connection,
    first: i64,
    looked: Instant,
    seen: bool,
}

impl Saves {
    fn new(db: &Path) -> Saves {
        let glance = || -> rusqlite::Result<Glance> {
            let conn = Connection::open_with_flags(
                db,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            let first = data_version(&conn)?;
            Ok(Glance {
                conn,
                first,
                looked: Instant::now(),
                seen: false,
            })
        };
        Saves(Mutex::new(glance().ok()))
    }

    fn any(&self) -> bool {
        let mut glance = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(glance) = glance.as_mut() else {
            return false;
        };
        if !glance.seen && glance.looked.elapsed() >= LOOK_FOR_SAVES {
            glance.looked = Instant::now();
            glance.seen = data_version(&glance.conn).is_ok_and(|now| now != glance.first);
        }
        glance.seen
    }

    fn seen(&self) -> bool {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .is_some_and(|glance| glance.seen)
    }
}

/// Runs `work` on `conn` while another thread asks `look` again and again, and interrupts it once
/// that answers true.
fn watched<T>(conn: &Connection, look: &(dyn Fn() -> bool + Sync), work: impl FnOnce() -> T) -> T {
    /// Ends the other thread, also when the work panics.
    struct Over<'a>(&'a Mutex<bool>, &'a Condvar);
    impl Drop for Over<'_> {
        fn drop(&mut self) {
            *self.0.lock().unwrap_or_else(PoisonError::into_inner) = true;
            self.1.notify_all();
        }
    }
    let running: InterruptHandle = conn.get_interrupt_handle();
    let (over, ended) = (Mutex::new(false), Condvar::new());
    std::thread::scope(|scope| {
        let _over = Over(&over, &ended);
        scope.spawn(|| {
            let mut now = over.lock().unwrap_or_else(PoisonError::into_inner);
            loop {
                now = ended
                    .wait_timeout(now, LOOK)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0;
                if *now {
                    return;
                }
                if look() {
                    // An interrupt only reaches a statement that runs, so it is asked again.
                    running.interrupt();
                }
            }
        });
        work()
    })
}

/// Whether the new file is all of the database: whole by SQLite's own check, with the same tables,
/// indexes and version, and as many rows in every table.
fn read_back(
    db: &Path,
    old: &Connection,
    version: i64,
    path: &Path,
    stop: &(dyn Fn() -> bool + Sync),
) -> Result<(), NotShrunk> {
    let not_whole = || NotShrunk::Failed("the new file did not hold everything".into());
    let new = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| NotShrunk::Failed(error.to_string()))?;
    let checked = watched(&new, stop, || quick_check(&new, SCHEMA_VERSION));
    match checked {
        Ok(None) => {}
        Ok(Some(problem)) => {
            tracing::warn!(%problem, "the smaller copy of the database is not whole");
            return Err(not_whole());
        }
        Err(CoreError::Sqlite(error)) => return Err(cut_off(db, &error, stop())),
        Err(error) => return Err(NotShrunk::Failed(error.to_string())),
    }
    let told = |conn: &Connection| {
        watched(conn, stop, || contents(conn)).map_err(|error| cut_off(db, &error, stop()))
    };
    let (had, has) = (told(old)?, told(&new)?);
    if had != has {
        if data_version(old).ok() != Some(version) {
            // The old one has more by now.
            return Err(NotShrunk::Changed);
        }
        tracing::warn!("the smaller copy of the database lacks something");
        return Err(not_whole());
    }
    Ok(())
}

/// The version, every entry of the schema, and how many rows each table holds.
type Contents = (i64, Vec<(String, String, i64)>);

fn contents(conn: &Connection) -> rusqlite::Result<Contents> {
    let entries: Vec<(String, String, bool)> = conn
        .prepare(
            "SELECT name, coalesce(sql,''), type='table' AND rootpage>0 FROM sqlite_schema \
             ORDER BY type, name",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut counted = Vec::with_capacity(entries.len());
    for (name, sql, table) in entries {
        let rows = if table {
            let count = format!("SELECT count(*) FROM \"{}\"", name.replace('"', "\"\""));
            conn.query_row(&count, [], |row| row.get(0))?
        } else {
            0
        };
        counted.push((name, sql, rows));
    }
    Ok((super::read_user_version(conn)?, counted))
}

impl Store {
    /// Puts the smaller copy in the place of this database, and gives back the store that is open
    /// then: on the new file, or on the old one with the reason why. `None` only when neither
    /// opens again; everything is still in the file then, for the next start.
    pub(crate) fn put_in_place<C: Deref<Target = Connection>>(
        self,
        smaller: Smaller<C>,
    ) -> (Option<Store>, Result<(), NotShrunk>) {
        self.put_in_place_with(smaller, &|from, to| fs::hard_link(from, to))
    }

    /// [`put_in_place`](Self::put_in_place) where a disk may not give a file a second name.
    fn put_in_place_with<C: Deref<Target = Connection>>(
        self,
        smaller: Smaller<C>,
        link: &dyn Fn(&Path, &Path) -> io::Result<()>,
    ) -> (Option<Store>, Result<(), NotShrunk>) {
        if smaller.is_old() {
            return (Some(self), Err(NotShrunk::Changed));
        }
        if recovery::recorded_damage(&self.path).is_some() {
            return (Some(self), Err(damaged()));
        }
        let Store {
            conn,
            path,
            backups_dir,
            _lock: hold,
        } = self;
        // The connection first: once the hold is gone, another process may repair or migrate.
        drop(conn);
        drop(hold);
        let mut waiting = Some(smaller);
        let mut outcome = Err(NotShrunk::InUse);
        let deadline = Instant::now() + OPEN_AGAIN_FOR;
        loop {
            match open_again(&path, &backups_dir, &mut waiting, &mut outcome, link) {
                Ok(store) => return (Some(store), outcome),
                Err(error) if Instant::now() >= deadline => {
                    tracing::error!(%error, "the database did not open again");
                    return (None, outcome);
                }
                Err(error) => {
                    tracing::warn!(%error, "the database did not open again; trying once more");
                    std::thread::sleep(lock::POLL);
                }
            }
        }
    }
}

/// Opens the database once more, on the way letting the smaller copy take its place when it still
/// waits and nobody else has the database. `outcome` says what became of that.
fn open_again<C: Deref<Target = Connection>>(
    path: &Path,
    backups_dir: &Path,
    waiting: &mut Option<Smaller<C>>,
    outcome: &mut Result<(), NotShrunk>,
    link: &dyn Fn(&Path, &Path) -> io::Result<()>,
) -> crate::Result<Store> {
    let lock = OpenLock::acquire(path, BUSY_TIMEOUT)?;
    let rules = Rules::REAL;
    let ctx = Ctx {
        db_path: path,
        backups_dir,
        migrations: migrations(),
        supported: SCHEMA_VERSION,
        busy_timeout: BUSY_TIMEOUT,
        may_change: lock.may_change(),
        rules: &rules,
    };
    let mut conn = None;
    if let Some(smaller) = waiting.take() {
        *outcome = match lock.hold() {
            Hold::Exclusive => exchange(&ctx, smaller, link).map(|new| conn = Some(new)),
            Hold::Shared => Err(NotShrunk::InUse),
            // Nobody could be kept from saving into the old file at this moment.
            Hold::Unavailable => Err(NotShrunk::Failed("the disk can't lock files".into())),
        };
    }
    let conn = match conn {
        Some(conn) => conn,
        None => open_locked(&ctx)?.0,
    };
    Ok(Store {
        conn,
        path: path.to_path_buf(),
        backups_dir: backups_dir.to_path_buf(),
        _lock: lock.into_store_hold(BUSY_TIMEOUT),
    })
}

/// Lets the new file take the database's name, and opens it. On an error the old file has its name
/// back. Only with the open lock held exclusively.
fn exchange<C: Deref<Target = Connection>>(
    ctx: &Ctx<'_, '_>,
    smaller: Smaller<C>,
    link: &dyn Fn(&Path, &Path) -> io::Result<()>,
) -> Result<Connection, NotShrunk> {
    let db = ctx.db_path;
    // Asked again with the database to itself: another process may have saved something and closed.
    if smaller.is_old() {
        return Err(NotShrunk::Changed);
    }
    let Smaller { new, conn, .. } = smaller;
    drop(conn);
    fold(db)?;
    let before = fsutil::with_suffix(db, BEFORE);
    let failed = |error: &io::Error| match error.kind() {
        io::ErrorKind::PermissionDenied => NotShrunk::InUse,
        _ => NotShrunk::Failed(error.to_string()),
    };
    remove_file(&before).map_err(|error| failed(&error))?;
    if link(db, &before).is_err() {
        // A disk without second names. For a moment only this one leads to the database, and an
        // open that finds none puts it back ([`put_back_missing`]).
        rename(db, &before).map_err(|error| failed(&error))?;
    }
    let error = match rename(&new.0, db) {
        Ok(()) => {
            fsutil::sync_dir(fsutil::parent_dir(db));
            match attempt(ctx) {
                Ok(opened) => {
                    tidy(ctx, false);
                    return Ok(opened.conn);
                }
                Err(Failure::Damage(problem)) => NotShrunk::Failed(problem),
                Err(Failure::Error(error)) => NotShrunk::Failed(error.to_string()),
            }
        }
        Err(error) => failed(&error),
    };
    if let Err(error) = give_back(&before, db) {
        // Then the new file keeps the name, and this one is kept for as long as that does not open.
        tracing::error!(%error, kept = %before.display(), "the database from before could not take its name back");
    }
    Err(error)
}

/// The old file takes its name back. What the new one was opened with goes first, or not at all:
/// SQLite would read it into the old one.
fn give_back(before: &Path, db: &Path) -> io::Result<()> {
    for suffix in SQLITE_SIDECARS {
        patiently(|| remove_file(&fsutil::with_suffix(db, suffix)))?;
    }
    rename(before, db)?;
    fsutil::sync_dir(fsutil::parent_dir(db));
    Ok(())
}

/// Folds the write-ahead file back into the database and closes it, so that the one file holds
/// everything, and makes sure that no other is left beside it: SQLite can't tell which database one
/// belongs to, and would read an old one into the new file.
fn fold(db: &Path) -> Result<(), NotShrunk> {
    let folded = || -> crate::Result<i64> {
        let conn = connect(db, BUSY_TIMEOUT)?;
        let busy = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
        conn.close().map_err(|(_, error)| error)?;
        Ok(busy)
    };
    let busy = folded().map_err(|error| NotShrunk::Failed(error.to_string()))?;
    let left = |suffix: &str| {
        fs::symlink_metadata(fsutil::with_suffix(db, suffix)).is_ok_and(|meta| meta.len() > 0)
    };
    if busy != 0 || left("-wal") || left("-journal") {
        return Err(NotShrunk::InUse);
    }
    for suffix in SQLITE_SIDECARS {
        remove_file(&fsutil::with_suffix(db, suffix)).map_err(|_| NotShrunk::InUse)?;
    }
    Ok(())
}

/// Removes a file; one that is not there is fine.
fn remove_file(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Gives the old file its name back when the power went at the one moment nothing had it (only on a
/// disk without second names). Before an open looks at the file, with the lock held exclusively.
pub(super) fn put_back_missing(db: &Path) {
    let before = fsutil::with_suffix(db, BEFORE);
    if is_non_empty_file(db) || !is_non_empty_file(&before) {
        return;
    }
    match fs::rename(&before, db) {
        Ok(()) => tracing::warn!("put the database back that shrinking had moved aside"),
        Err(error) => tracing::error!(%error, "could not put the database back"),
    }
}

/// After an open that holds the lock exclusively: removes what shrinking left lying about. When the
/// open had to repair the database, the file from before is worth keeping, among the copies.
pub(super) fn tidy(ctx: &Ctx<'_, '_>, repaired: bool) {
    remove_with_sidecars(&fsutil::with_suffix(ctx.db_path, NEW));
    let before = fsutil::with_suffix(ctx.db_path, BEFORE);
    if !is_non_empty_file(&before) {
        return;
    }
    if repaired {
        let base = format!(
            "{}.v{}-{}",
            db_file_name(ctx.db_path),
            ctx.supported,
            now_millis()
        );
        let kept = fsutil::free_path(ctx.backups_dir, &base, super::copies::SUFFIX);
        match fsutil::create_private_dir_all(ctx.backups_dir)
            .and_then(|()| fs::rename(&before, &kept).map_err(CoreError::io(&kept)))
        {
            Ok(()) => {
                tracing::info!(copy = %kept.display(), "kept the database from before shrinking")
            }
            Err(error) => {
                tracing::warn!(%error, "could not keep the database from before shrinking")
            }
        }
    } else if let Err(error) = remove_file(&before) {
        tracing::warn!(%error, "could not remove the database from before shrinking; the next start tries again");
    }
}

#[cfg(test)]
mod tests;
