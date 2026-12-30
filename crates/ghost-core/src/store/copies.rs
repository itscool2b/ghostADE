//! The copies of the database Ghost makes before it updates it, and the room they take.
//!
//! An update of the saved data starts only with a [`Safe`], and only [`before_update`] makes one:
//! for a database that holds nothing yet, or once a finished copy of it was read back. So no way
//! through the code changes people's data without a way back.
//!
//! What keeps that true on a disk that is nearly full is the order:
//! 1. What an interrupted copy left goes as the database opens ([`remove_cut_off`]) and is never
//!    taken for a copy.
//! 2. Every earlier copy is looked at ([`Worth`]). Five stay, the new one included, and two when all
//!    of them together take up more than 4 GB, or when the new one would not fit otherwise. The
//!    newest good one always stays, whatever the rule, the disk or the clock say ([`surplus`]).
//! 3. Only when the new copy then fits, with room to spare, is anything removed. Otherwise nothing
//!    is touched, and the error says how much room is missing.
//! 4. Then the database is copied with SQLite's online backup, as it always was: into a `.partial`
//!    file that is synced, read back and renamed. A copy that was cut off, by a full disk for one,
//!    is removed at once.

use std::cmp::Reverse;
use std::fmt::Write as _;
use std::fs;
use std::io;
use std::ops::AddAssign;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode, OpenFlags};
use serde::Serialize;

use super::{Ctx, Failure, db_file_name, is_damage, read_user_version, remove_with_sidecars, sql};
use crate::disk::room;
use crate::error::{CoreError, Result};
use crate::fsutil::{self, PARTIAL_SUFFIX, SQLITE_SIDECARS};
use crate::time::now_millis;

/// Copies kept per database, the newest included: enough to step back through several updates.
pub const COPIES_TO_KEEP: usize = 5;

/// Copies kept when all of them together take up more than [`LARGE`]: the one just made and the one
/// before it.
pub const LARGE_COPIES_TO_KEEP: usize = 2;

/// 4 GB.
pub const LARGE: u64 = 4 * 1024 * 1024 * 1024;

pub(super) const SUFFIX: &str = ".bak";

/// How long another program may hold a finished copy (an antivirus reads every new file) before the
/// copy counts as failed.
const HELD_FOR: Duration = Duration::from_secs(5);
const LOOK_AGAIN: Duration = Duration::from_millis(100);

/// The room a new copy leaves on the disk: for the update itself, and so that the computer goes on
/// working. A tenth of the copy, at least 64 MB and at most 1 GB.
pub(super) fn spare(copy: u64) -> u64 {
    const MB: u64 = 1024 * 1024;
    (copy / 10).clamp(64 * MB, 1024 * MB)
}

/// What the copies go by. Only tests change any of it: to work with small files, and to stand in
/// for a disk that is full or fails.
pub(super) struct Rules<'a> {
    pub(super) keep: usize,
    pub(super) keep_large: usize,
    pub(super) large: u64,
    pub(super) spare: fn(u64) -> u64,
    /// The room on the disk of a folder.
    pub(super) free: &'a dyn Fn(&Path) -> io::Result<u64>,
    /// Copies the open database into a new file.
    pub(super) copy: &'a dyn Fn(&Connection, &Path) -> rusqlite::Result<()>,
}

impl Rules<'static> {
    pub(super) const REAL: Rules<'static> = Rules {
        keep: COPIES_TO_KEEP,
        keep_large: LARGE_COPIES_TO_KEEP,
        large: LARGE,
        spare,
        free: &room::free,
        copy: &online_backup,
    };
}

/// SQLite's online backup: a consistent copy of the whole database, with what is still in its
/// write-ahead log. Deliberately nothing else: this is what saves people when an update goes wrong.
pub(super) fn online_backup(conn: &Connection, to: &Path) -> rusqlite::Result<()> {
    conn.backup(rusqlite::MAIN_DB, to, None)
}

/// The right to update the saved data. Only [`before_update`] gives it.
pub(super) struct Safe {
    copy: Option<PathBuf>,
}

impl Safe {
    /// Where the copy is; `None` when there was nothing to copy.
    pub(super) fn into_copy(self) -> Option<PathBuf> {
        self.copy
    }
}

/// Makes the copy an update of the database at version `from` needs, and room for it first.
pub(super) fn before_update(
    conn: &Connection,
    ctx: &Ctx<'_, '_>,
    from: u32,
) -> std::result::Result<Safe, Failure> {
    if from == 0 {
        // No version was ever written to it: this open has just created it.
        return Ok(Safe { copy: None });
    }
    let folder = ctx.backups_dir;
    let name = db_file_name(ctx.db_path);
    fsutil::create_private_dir_all(folder).map_err(|error| match error {
        CoreError::Io { path, source } => CoreError::Backup {
            path,
            source: source.into(),
        },
        other => other,
    })?;
    let bytes = size(conn)?;
    make_room(ctx, &name, bytes)?;
    let copy = make(conn, ctx, &name, from, bytes)?;
    // One that would not go before (another program had it open) may go now, and beside a good copy
    // made just now the broken ones have nothing left to offer.
    let made_at =
        parse(&fsutil::file_name_lossy(&copy), &name).map_or_else(now_millis, |key| key.millis);
    let earlier: Vec<Earlier> = list(folder, &name, ctx.supported, made_at)
        .into_iter()
        .filter(|earlier| earlier.path != copy)
        .collect();
    remove(&surplus(&earlier, stay(ctx.rules, bytes, &earlier), true));
    Ok(Safe { copy: Some(copy) })
}

/// How large a copy of the open database will be: all its pages, those that are only in its
/// write-ahead log included.
fn size(conn: &Connection) -> std::result::Result<u64, Failure> {
    let pragma =
        |name: &str| sql(conn.query_row(&format!("PRAGMA {name}"), [], |row| row.get::<_, i64>(0)));
    let (pages, page) = (pragma("page_count")?, pragma("page_size")?);
    Ok(u64::try_from(pages.saturating_mul(page)).unwrap_or_default())
}

/// Removes the earlier copies that go before a new one of `new` bytes is made, once it is certain
/// that the new one fits then.
fn make_room(ctx: &Ctx<'_, '_>, name: &str, new: u64) -> Result<()> {
    let folder = ctx.backups_dir;
    let earlier = list(folder, name, ctx.supported, now_millis());
    let by_rule = surplus(&earlier, stay(ctx.rules, new, &earlier), false);
    // The most that can go without ever being left with no copy at all.
    let at_most = surplus(&earlier, 1, false);
    let needed = new.saturating_add((ctx.rules.spare)(new));
    let free = match (ctx.rules.free)(folder) {
        Ok(free) => free,
        Err(error) => {
            // Then the copy itself finds out: one that is cut off is removed, and without a whole
            // one there is no update.
            tracing::warn!(folder = %folder.display(), %error, "could not read how much room the disk has");
            remove(&by_rule);
            return Ok(());
        }
    };
    let fits = |freed: u64| {
        let room = free.saturating_add(freed);
        if room >= needed {
            return Ok(());
        }
        Err(CoreError::NoRoomForCopy {
            folder: folder.to_path_buf(),
            needed,
            room,
        })
    };
    fits(at_most.iter().map(|copy| copy.bytes).sum())?;
    let mut freed = remove(&by_rule);
    if fits(freed).is_err() {
        let more: Vec<&Earlier> = at_most
            .into_iter()
            .filter(|copy| fs::symlink_metadata(&copy.path).is_ok())
            .collect();
        freed = freed.saturating_add(remove(&more));
    }
    // Still not when one of them would not go.
    fits(freed)
}

/// Copies the database into the backups folder and returns where the finished copy is.
fn make(
    conn: &Connection,
    ctx: &Ctx<'_, '_>,
    name: &str,
    from: u32,
    bytes: u64,
) -> std::result::Result<PathBuf, Failure> {
    let base = format!("{name}.v{from}-{}", now_millis());
    let target = fsutil::free_path(ctx.backups_dir, &base, SUFFIX);
    let partial = fsutil::with_suffix(&target, PARTIAL_SUFFIX);
    let began = Instant::now();
    let made = (ctx.rules.copy)(conn, &partial)
        .map_err(CutOff::Copying)
        .and_then(|()| fsutil::sync_file(&partial).map_err(CutOff::Keeping))
        .and_then(|()| read_back(&partial, from, ctx.supported))
        .and_then(|()| rename(&partial, &target).map_err(CutOff::Keeping));
    if let Err(why) = made {
        // At once: it may be as large as the disk had room for.
        remove_with_sidecars(&partial);
        return Err(why.into_failure(target, bytes));
    }
    fsutil::sync_dir(ctx.backups_dir);
    tracing::info!(
        copy = %target.display(),
        from,
        bytes,
        ms = began.elapsed().as_millis(),
        "copied the database before updating it"
    );
    Ok(target)
}

/// Why there is no finished copy.
enum CutOff {
    Copying(rusqlite::Error),
    Keeping(io::Error),
    /// It was written without an error, and it is not a whole database.
    NotWhole,
}

impl CutOff {
    fn into_failure(self, target: PathBuf, bytes: u64) -> Failure {
        let source: Box<dyn std::error::Error + Send + Sync> = match self {
            CutOff::Copying(error) if error.sqlite_error_code() == Some(ErrorCode::DiskFull) => {
                return disk_full(&target, bytes);
            }
            CutOff::Keeping(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded
                ) =>
            {
                return disk_full(&target, bytes);
            }
            // The new file is empty when the copy begins, so this is about the database itself.
            CutOff::Copying(error) if is_damage(&error) => {
                return Failure::Damage(error.to_string());
            }
            CutOff::Copying(error) => error.into(),
            CutOff::Keeping(error) => error.into(),
            CutOff::NotWhole => "the copy was not whole when Ghost read it back".into(),
        };
        CoreError::Backup {
            path: target,
            source,
        }
        .into()
    }
}

fn disk_full(target: &Path, needed: u64) -> Failure {
    CoreError::DiskFullWhileCopying {
        folder: fsutil::parent_dir(target).to_path_buf(),
        needed,
    }
    .into()
}

/// Looks at the new copy as every later look at it will.
fn read_back(copy: &Path, from: u32, supported: u32) -> std::result::Result<(), CutOff> {
    let deadline = Instant::now() + HELD_FOR;
    loop {
        match worth(copy, from, supported) {
            Worth::Good => return Ok(()),
            Worth::Unknown if Instant::now() < deadline => std::thread::sleep(LOOK_AGAIN),
            Worth::Broken | Worth::Unknown => return Err(CutOff::NotWhole),
        }
    }
}

/// Renames a finished file, again and again for a while where another program has it open.
pub(super) fn rename(from: &Path, to: &Path) -> io::Result<()> {
    patiently(|| fs::rename(from, to))
}

/// Does something with a file, again and again for a while where another program has it open.
pub(super) fn patiently(mut act: impl FnMut() -> io::Result<()>) -> io::Result<()> {
    let deadline = Instant::now() + HELD_FOR;
    loop {
        match act() {
            Err(error) if held(&error) && Instant::now() < deadline => {
                std::thread::sleep(LOOK_AGAIN);
            }
            done => return done,
        }
    }
}

/// Whether Windows says that another program has the file open.
fn held(error: &io::Error) -> bool {
    const ACCESS_DENIED: i32 = 5;
    const SHARING_VIOLATION: i32 = 32;
    cfg!(windows)
        && matches!(
            error.raw_os_error(),
            Some(ACCESS_DENIED | SHARING_VIOLATION)
        )
}

/// The copies of a database, or some of them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct Copies {
    /// Whole copies of it.
    pub count: u32,
    /// What removing the old ones would take away, or took: every whole one but the newest, and
    /// what is left of broken ones.
    pub old: u32,
    #[specta(type = specta_typescript::Number)]
    pub old_bytes: u64,
}

impl AddAssign for Copies {
    fn add_assign(&mut self, other: Copies) {
        self.count = self.count.saturating_add(other.count);
        self.old = self.old.saturating_add(other.old);
        self.old_bytes = self.old_bytes.saturating_add(other.old_bytes);
    }
}

/// The copies of the database there are.
pub(super) fn count(folder: &Path, name: &str, supported: u32) -> Copies {
    let earlier = list(folder, name, supported, now_millis());
    let good = earlier.iter().filter(|copy| copy.worth == Worth::Good);
    let old = surplus(&earlier, 1, false);
    Copies {
        count: u32::try_from(good.count()).unwrap_or(u32::MAX),
        old: u32::try_from(old.len()).unwrap_or(u32::MAX),
        old_bytes: old.iter().map(|copy| copy.bytes).sum(),
    }
}

/// Removes every copy but the newest good one, by the rule that also holds before an update
/// ([`surplus`]): without a good one, none goes. Says what went, and what is left in `count`.
pub(super) fn remove_old(folder: &Path, name: &str, supported: u32) -> Copies {
    let before = count(folder, name, supported);
    let earlier = list(folder, name, supported, now_millis());
    let old_bytes = remove(&surplus(&earlier, 1, false));
    let left = count(folder, name, supported);
    Copies {
        count: left.count,
        old: before.old.saturating_sub(left.old),
        old_bytes,
    }
}

/// What an earlier copy is worth.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Worth {
    /// A whole database of the version its name says.
    Good,
    /// Certainly not that: cut off, emptied, or something else by that name. It is never counted.
    Broken,
    /// It could not be read just now, or a newer Ghost made it. It is never counted, and never
    /// removed either.
    Unknown,
}

/// Looks at a copy without reading all of it: SQLite reads its first page and its schema, and
/// refuses a file that is shorter than its first page says.
fn worth(copy: &Path, from: u32, supported: u32) -> Worth {
    if from > supported {
        // Its schema may be beyond this SQLite, which would look like damage.
        return Worth::Unknown;
    }
    match holds(copy, from) {
        Ok(true) => Worth::Good,
        Ok(false) => Worth::Broken,
        Err(error) if is_damage(&error) => Worth::Broken,
        Err(_) => Worth::Unknown,
    }
}

/// Whether the file is a database of version `from` with something in it.
fn holds(copy: &Path, from: u32) -> rusqlite::Result<bool> {
    let conn = Connection::open_with_flags(
        unchanging(copy),
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_URI,
    )?;
    let version = read_user_version(&conn)?;
    let things: i64 = conn.query_row("SELECT count(*) FROM sqlite_schema", [], |row| row.get(0))?;
    Ok(version == i64::from(from) && things > 0)
}

/// The file as an address that tells SQLite nobody changes it: looking at a copy then leaves no
/// `-wal` and `-shm` beside it, and waits for nobody.
fn unchanging(path: &Path) -> String {
    let mut address = String::from("file:");
    for &byte in path.as_os_str().as_encoded_bytes() {
        if byte.is_ascii_alphanumeric() {
            address.push(char::from(byte));
        } else {
            let _ = write!(address, "%{byte:02X}");
        }
    }
    address.push_str("?immutable=1");
    address
}

/// One earlier copy.
#[derive(Debug, Clone)]
struct Earlier {
    path: PathBuf,
    key: Key,
    bytes: u64,
    worth: Worth,
}

/// The copies of `name` in `folder`, the newest first. Those dated after `now` were made while the
/// clock was ahead, so when is not known: they count as older than all others, or one of them would
/// stay as the newest for years.
fn list(folder: &Path, name: &str, supported: u32, now: i64) -> Vec<Earlier> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) => {
            tracing::warn!(folder = %folder.display(), %error, "could not list the copies of the database");
            return Vec::new();
        }
    };
    let mut copies: Vec<Earlier> = entries
        .flatten()
        .filter_map(|entry| {
            let key = parse(entry.file_name().to_str()?, name)?;
            // Not followed: a link by such a name is the person's own arrangement.
            let meta = entry.metadata().ok().filter(fs::Metadata::is_file)?;
            let path = entry.path();
            Some(Earlier {
                worth: worth(&path, key.from, supported),
                bytes: meta.len(),
                path,
                key,
            })
        })
        .collect();
    copies.sort_by_key(|copy| (copy.key.millis > now, Reverse(copy.key)));
    copies
}

/// How many good earlier copies stay beside a new one of `new` bytes.
fn stay(rules: &Rules<'_>, new: u64, earlier: &[Earlier]) -> usize {
    let together = earlier
        .iter()
        .fold(new, |sum, copy| sum.saturating_add(copy.bytes));
    let keep = if together > rules.large {
        rules.keep_large
    } else {
        rules.keep
    };
    keep.saturating_sub(1)
}

/// Which of the earlier copies, the newest first, go when `stay` good ones are to be left. The
/// newest good one never goes. A broken one only goes where there is a good one, among them or
/// (`another`) a new one.
fn surplus(earlier: &[Earlier], stay: usize, another: bool) -> Vec<&Earlier> {
    let mut good = 0;
    let saved = another || earlier.iter().any(|copy| copy.worth == Worth::Good);
    earlier
        .iter()
        .filter(|copy| match copy.worth {
            Worth::Good => {
                good += 1;
                good > stay.max(1)
            }
            Worth::Broken => saved,
            Worth::Unknown => false,
        })
        .collect()
}

/// Removes copies, and what SQLite may have left beside them, and returns how many bytes that gave
/// back. One that does not go, because another program has it open, costs room and not safety.
fn remove(copies: &[&Earlier]) -> u64 {
    let mut freed = 0u64;
    for copy in copies {
        match fs::remove_file(&copy.path) {
            Ok(()) => {
                for suffix in SQLITE_SIDECARS {
                    let _ = fs::remove_file(fsutil::with_suffix(&copy.path, suffix));
                }
                freed = freed.saturating_add(copy.bytes);
                tracing::info!(copy = %copy.path.display(), bytes = copy.bytes, worth = ?copy.worth, "removed an old copy of the database");
            }
            Err(error) => {
                tracing::warn!(copy = %copy.path.display(), %error, "could not remove an old copy of the database");
            }
        }
    }
    freed
}

/// Removes the `.partial` files (and what SQLite left beside them) of copies that were interrupted:
/// a finished copy is renamed away from that name, so one is never a copy, and each may be as large
/// as the database. Only called while holding the open lock exclusively, so no other Ghost process
/// is writing one.
pub(super) fn remove_cut_off(folder: &Path, name: &str) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file) = entry.file_name().into_string() else {
            continue;
        };
        let base = SQLITE_SIDECARS
            .iter()
            .find_map(|suffix| file.strip_suffix(suffix))
            .unwrap_or(&file);
        let cut_off = base
            .strip_suffix(PARTIAL_SUFFIX)
            .is_some_and(|copy| parse(copy, name).is_some());
        if !cut_off {
            continue;
        }
        match fs::remove_file(entry.path()) {
            Ok(()) => {
                tracing::info!(file = %entry.path().display(), "removed what an interrupted copy left")
            }
            Err(error) => {
                tracing::warn!(file = %entry.path().display(), %error, "could not remove what an interrupted copy left")
            }
        }
    }
}

/// When a copy was made and of which version, from its name. Newer ones compare greater.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Key {
    millis: i64,
    /// Breaks ties within a millisecond: in one run, versions only go up.
    from: u32,
    /// The `.<n>` that `fsutil::free_path` adds to a name that is taken.
    counter: u32,
}

/// Reads `<name>.v<from>-<millis>[.<n>].bak`. Anything else, a person's own files included, is
/// `None` and never touched.
fn parse(file: &str, name: &str) -> Option<Key> {
    let rest = file
        .strip_prefix(name)?
        .strip_prefix(".v")?
        .strip_suffix(SUFFIX)?;
    let (from, rest) = rest.split_once('-')?;
    let (millis, counter) = match rest.split_once('.') {
        Some((millis, counter)) => (millis, counter.parse().ok()?),
        None => (rest, 0),
    };
    Some(Key {
        millis: millis.parse().ok()?,
        from: from.parse().ok()?,
        counter,
    })
}

#[cfg(test)]
mod tests;
