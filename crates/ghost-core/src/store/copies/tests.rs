//! The copies as people meet them: enough room, just enough, too little, a copy cut off in the
//! middle, no right to write, and after every one of them the question whether there is still a way
//! back. The files are small and the limits are scaled with them.

use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use rusqlite::ffi;
use rusqlite_migration::{HookResult, M};

use super::*;
use crate::store::{BUSY_TIMEOUT, Locking, OpenOutcome, StoreInfo, open_ruled};

const KB: usize = 1024;

/// What the tests' databases are updated through: version n has the tables t1 to tn.
const TABLES: [&str; 3] = [
    "CREATE TABLE t1 (what TEXT, filler BLOB);",
    "CREATE TABLE t2 (x);",
    "CREATE TABLE t3 (x);",
];

/// The version the tests' databases are at, and the one they are updated to.
const OLD: u32 = 2;
const NEW: u32 = 3;

fn migrations(count: usize) -> Vec<M<'static>> {
    TABLES[..count].iter().map(|sql| M::up(sql)).collect()
}

/// A profile's database with something in it, and its folder for the copies.
struct Scene {
    _dir: tempfile::TempDir,
    db: PathBuf,
    folder: PathBuf,
}

/// The disk of one test.
struct Disk {
    /// `None`: it does not say how much room it has.
    free: Option<u64>,
    copying: Copying,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Copying {
    Works,
    /// The disk is full after so many bytes.
    Full(usize),
    /// The disk stops, and says that everything was written.
    ShortWithoutAnError(usize),
    /// The new file cannot even be created.
    Refused,
}

impl Disk {
    fn with_room(free: u64) -> Disk {
        Disk {
            free: Some(free),
            copying: Copying::Works,
        }
    }
}

fn sqlite_error(code: i32) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(ffi::Error::new(code), None)
}

/// The room a copy has to leave, scaled down.
fn tenth(copy: u64) -> u64 {
    copy / 10
}

/// "All together", scaled down.
const TOGETHER: u64 = 1024 * KB as u64;

impl Scene {
    /// A database at version [`OLD`] with about so many bytes in it.
    fn new(bytes: usize) -> Scene {
        let dir = tempfile::tempdir().expect("tempdir");
        let profile = dir.path().join("a profile");
        let scene = Scene {
            _dir: dir,
            db: profile.join("aura.db"),
            folder: profile.join("backups"),
        };
        fs::create_dir_all(&profile).expect("profile");
        fs::write(&scene.db, &*database(OLD, "now", bytes)).expect("database");
        scene
    }

    fn open(&self, migrations: &[M<'_>], disk: &Disk) -> Result<StoreInfo> {
        let free = |folder: &Path| {
            assert_eq!(folder, self.folder, "the disk the copy goes to");
            disk.free
                .ok_or_else(|| io::Error::from(io::ErrorKind::Unsupported))
        };
        let copy = |conn: &Connection, to: &Path| match disk.copying {
            Copying::Works => online_backup(conn, to),
            Copying::Full(bytes) => {
                online_backup(conn, to)?;
                cut(to, bytes);
                Err(sqlite_error(ffi::SQLITE_FULL))
            }
            Copying::ShortWithoutAnError(bytes) => {
                online_backup(conn, to)?;
                cut(to, bytes);
                Ok(())
            }
            Copying::Refused => Err(sqlite_error(ffi::SQLITE_CANTOPEN)),
        };
        let rules = Rules {
            keep: 5,
            keep_large: 2,
            large: TOGETHER,
            spare: tenth,
            free: &free,
            copy: &copy,
        };
        open_ruled(
            &self.db,
            &self.folder,
            migrations,
            BUSY_TIMEOUT,
            Locking::On,
            &rules,
        )
        .map(|(_, info)| info)
    }

    /// The update every test is about.
    fn update(&self, disk: &Disk) -> Result<StoreInfo> {
        self.open(&migrations(NEW as usize), disk)
    }

    /// How large a copy of the database is.
    fn bytes(&self) -> u64 {
        fs::metadata(&self.db).expect("database").len()
    }

    /// Puts a whole copy of version `from` there, as an earlier update left it.
    fn earlier(&self, from: u32, millis: i64, bytes: usize) -> String {
        let name = format!("aura.db.v{from}-{millis}.bak");
        self.put(&name, from, bytes);
        name
    }

    fn put(&self, name: &str, version: u32, bytes: usize) {
        self.write(name, &database(version, "then", bytes));
    }

    fn write(&self, name: &str, bytes: &[u8]) {
        fs::create_dir_all(&self.folder).expect("backups");
        fs::write(self.folder.join(name), bytes).expect("write");
    }

    /// Everything in the folder with what is in it.
    fn there(&self) -> BTreeMap<String, Vec<u8>> {
        let Ok(entries) = fs::read_dir(&self.folder) else {
            return BTreeMap::new();
        };
        entries
            .map(|entry| {
                let entry = entry.expect("entry");
                (
                    entry.file_name().into_string().expect("name"),
                    fs::read(entry.path()).expect("read"),
                )
            })
            .collect()
    }

    fn names(&self) -> Vec<String> {
        self.there().into_keys().collect()
    }

    /// The database is what it was before the update: every byte of it.
    fn unchanged(&self, before: &[u8]) {
        assert!(
            fs::read(&self.db).expect("database") == before,
            "the database changed"
        );
        assert_eq!(says(&self.db), ("now".to_owned(), OLD));
    }
}

/// The file of a database of version `version` with a word to know it by and so many bytes more, as
/// SQLite's backup leaves one. Made once: the disk is slow, and hundreds are wanted.
fn database(version: u32, what: &'static str, bytes: usize) -> Arc<Vec<u8>> {
    type Made = HashMap<(u32, &'static str, usize), Arc<Vec<u8>>>;
    static MADE: LazyLock<Mutex<Made>> = LazyLock::new(Mutex::default);
    let mut made = MADE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let file = made.entry((version, what, bytes)).or_insert_with(|| {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("made.db");
        let conn = Connection::open(&path).expect("open");
        conn.pragma_update(None, "synchronous", "OFF")
            .expect("fast");
        conn.pragma_update_and_check(None, "journal_mode", "WAL", |_| Ok(()))
            .expect("as Ghost's are");
        conn.execute_batch(&TABLES[..TABLES.len().min(version as usize)].concat())
            .expect("tables");
        conn.pragma_update(None, "user_version", version)
            .expect("version");
        conn.execute(
            "INSERT INTO t1 (what, filler) VALUES (?1, randomblob(?2))",
            rusqlite::params![what, i64::try_from(bytes).expect("small")],
        )
        .expect("fill");
        conn.close().expect("close");
        Arc::new(fs::read(&path).expect("read"))
    });
    Arc::clone(file)
}

/// The word a database is known by, and its version.
fn says(db: &Path) -> (String, u32) {
    let conn = Connection::open_with_flags(
        unchanging(db),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )
    .expect("open");
    let what = conn
        .query_row("SELECT what FROM t1", [], |row| row.get(0))
        .expect("the word");
    let version = read_user_version(&conn).expect("version");
    (what, u32::try_from(version).expect("version"))
}

fn cut(file: &Path, bytes: usize) {
    let file = fs::OpenOptions::new().write(true).open(file).expect("open");
    file.set_len(bytes as u64).expect("cut");
}

/// Where the update says its copy is; the copy is whole and holds what there was before.
fn copy_of(info: &StoreInfo) -> PathBuf {
    let OpenOutcome::Migrated {
        from: OLD,
        to: NEW,
        backup: Some(backup),
    } = &info.outcome
    else {
        panic!("expected an update with a copy, got {:?}", info.outcome);
    };
    let copy = PathBuf::from(backup);
    assert_eq!(says(&copy), ("now".to_owned(), OLD));
    copy
}

fn name_of(path: &Path) -> String {
    fsutil::file_name_lossy(path)
}

const YEAR: i64 = 365 * 24 * 60 * 60 * 1000;

#[test]
fn a_copy_is_what_is_in_it_and_not_what_it_is_called() {
    let scene = Scene::new(64 * KB);
    let look = |name: &str, from: u32| worth(&scene.folder.join(name), from, NEW);

    let whole = scene.earlier(OLD, 1, 64 * KB);
    assert_eq!(look(&whole, OLD), Worth::Good);
    assert_eq!(
        look(&whole, 1),
        Worth::Broken,
        "of another version than its name says"
    );

    let short = scene.earlier(OLD, 2, 64 * KB);
    cut(&scene.folder.join(&short), 32 * KB);
    assert_eq!(look(&short, OLD), Worth::Broken, "cut off in the middle");
    let shorter = scene.earlier(OLD, 3, 64 * KB);
    cut(&scene.folder.join(&shorter), 50);
    assert_eq!(look(&shorter, OLD), Worth::Broken, "not even a first page");

    scene.write("aura.db.v2-4.bak", b"");
    assert_eq!(look("aura.db.v2-4.bak", OLD), Worth::Broken, "empty");
    scene.write("aura.db.v2-5.bak", &[b'x'; 8192]);
    assert_eq!(look("aura.db.v2-5.bak", OLD), Worth::Broken, "a text");
    scene.write("aura.db.v2-6.bak", &[0; 8192]);
    assert_eq!(
        look("aura.db.v2-6.bak", OLD),
        Worth::Broken,
        "nothing but zeros"
    );

    scene.put("aura.db.v9-7.bak", 9, KB);
    assert_eq!(
        look("aura.db.v9-7.bak", 9),
        Worth::Unknown,
        "a newer Ghost's is not for this one to judge"
    );
    assert_eq!(look("gone.bak", OLD), Worth::Unknown);

    let beside: Vec<String> = scene
        .names()
        .into_iter()
        .filter(|name| !name.ends_with(".bak"))
        .collect();
    assert!(
        beside.is_empty(),
        "looking leaves nothing behind: {beside:?}"
    );
}

#[test]
fn a_copy_is_found_under_any_path() {
    let dir = tempfile::tempdir().expect("tempdir");
    let folder = dir.path().join("50% off & more #1 Ünïcödé 🚀");
    fs::create_dir_all(&folder).expect("folder");
    let copy = folder.join("aura.db.v2-1.bak");
    fs::write(&copy, &*database(OLD, "then", KB)).expect("copy");
    assert_eq!(worth(&copy, OLD, NEW), Worth::Good);
}

/// Another program that lets nobody else read the file, as an antivirus or a backup program does.
#[cfg(windows)]
#[test]
fn a_copy_another_program_holds_is_neither_good_nor_broken() {
    use std::os::windows::fs::OpenOptionsExt;
    let scene = Scene::new(KB);
    let name = scene.earlier(OLD, 1, KB);
    let path = scene.folder.join(&name);
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&path)
        .expect("hold");
    assert_eq!(worth(&path, OLD, NEW), Worth::Unknown);
    drop(held);
    assert_eq!(worth(&path, OLD, NEW), Worth::Good);
}

/// Every mixture of five copies, whatever number is to stay.
#[test]
fn the_newest_good_copy_never_goes() {
    let kinds = [Worth::Good, Worth::Broken, Worth::Unknown];
    for mixture in 0..3usize.pow(5) {
        let earlier: Vec<Earlier> = (0..5)
            .map(|at| Earlier {
                path: PathBuf::from(format!("{at}")),
                key: Key {
                    millis: 100 - at,
                    from: 1,
                    counter: 0,
                },
                bytes: 1,
                worth: kinds[mixture / 3usize.pow(at as u32) % 3],
            })
            .collect();
        for stay in 0..6 {
            for another in [false, true] {
                let going = surplus(&earlier, stay, another);
                let of = |worth: Worth, copies: &[&Earlier]| {
                    copies.iter().filter(|copy| copy.worth == worth).count()
                };
                let all: Vec<&Earlier> = earlier.iter().collect();
                let good = of(Worth::Good, &all);
                assert_eq!(
                    good - of(Worth::Good, &going),
                    good.min(stay.max(1)),
                    "{earlier:?}, {stay} to stay"
                );
                if let Some(newest) = earlier.iter().find(|copy| copy.worth == Worth::Good) {
                    assert!(going.iter().all(|copy| copy.path != newest.path));
                }
                assert_eq!(of(Worth::Unknown, &going), 0);
                let broken = if another || good > 0 {
                    of(Worth::Broken, &all)
                } else {
                    0
                };
                assert_eq!(of(Worth::Broken, &going), broken, "{earlier:?}, {another}");
            }
        }
    }
}

#[test]
fn a_new_profile_has_nothing_to_copy() {
    let dir = tempfile::tempdir().expect("tempdir");
    let scene = Scene {
        db: dir.path().join("aura.db"),
        folder: dir.path().join("backups"),
        _dir: dir,
    };
    let disk = Disk {
        free: Some(0),
        copying: Copying::Refused,
    };
    let info = scene.update(&disk).expect("created");
    assert_eq!(info.outcome, OpenOutcome::Created);
    assert!(scene.names().is_empty());
}

#[test]
fn with_enough_room_five_copies_stay_and_the_oldest_goes_before_the_new_one_is_made() {
    let scene = Scene::new(16 * KB);
    let old: Vec<String> = (1..=5).map(|n| scene.earlier(1, n, KB)).collect();
    let while_copying = Cell::new(0);
    let copy = |conn: &Connection, to: &Path| {
        while_copying.set(scene.names().len());
        online_backup(conn, to)
    };
    let rules = Rules {
        free: &|_| Ok(u64::MAX),
        copy: &copy,
        ..Rules::REAL
    };
    let (_, info) = open_ruled(
        &scene.db,
        &scene.folder,
        &migrations(NEW as usize),
        BUSY_TIMEOUT,
        Locking::On,
        &rules,
    )
    .expect("update");

    let copy = copy_of(&info);
    let mut left = old[1..].to_vec();
    left.push(name_of(&copy));
    left.sort();
    assert_eq!(scene.names(), left);
    assert_eq!(while_copying.get(), 4, "room is made before the copy");
}

#[test]
fn large_copies_leave_two() {
    let scene = Scene::new(400 * KB);
    for n in 1..=4 {
        scene.earlier(1, n, 200 * KB);
    }
    let newest = scene.earlier(1, 5, 200 * KB);
    let info = scene.update(&Disk::with_room(u64::MAX)).expect("update");
    let mut left = vec![newest, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}

/// The computer this was written for: a large file, five copies, and a disk with nothing left. The
/// room comes from the old copies.
#[test]
fn a_full_disk_has_room_once_the_old_copies_are_gone() {
    let scene = Scene::new(400 * KB);
    for (n, bytes) in [(1, 100), (2, 150), (3, 200), (4, 250)] {
        scene.earlier(1, n, bytes * KB);
    }
    let newest = scene.earlier(1, 5, 390 * KB);
    let info = scene.update(&Disk::with_room(0)).expect("update");
    let mut left = vec![newest, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}

#[test]
fn just_enough_room_is_enough_and_a_byte_less_touches_nothing() {
    let scene = Scene::new(64 * KB);
    let needed = scene.bytes() + tenth(scene.bytes());
    let old = scene.earlier(1, 1, 8 * KB);
    let before = (fs::read(&scene.db).expect("database"), scene.there());

    let error = scene
        .update(&Disk::with_room(needed - 1))
        .expect_err("one byte short");
    let CoreError::NoRoomForCopy {
        folder,
        needed: says,
        room,
    } = &error
    else {
        panic!("expected no room, got {error:?}");
    };
    assert_eq!((folder, *says, *room), (&scene.folder, needed, needed - 1));
    scene.unchanged(&before.0);
    assert_eq!(scene.there(), before.1, "nothing was touched");

    let info = scene.update(&Disk::with_room(needed)).expect("just enough");
    let mut left = vec![old, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}

/// Copies that are small enough for five to stay go all the same when the new one would not fit,
/// all but the newest good one.
#[test]
fn a_tight_disk_costs_old_copies_before_it_costs_the_update() {
    let scene = Scene::new(64 * KB);
    for n in 1..=3 {
        scene.earlier(1, n, 64 * KB);
    }
    let newest = scene.earlier(1, 4, 64 * KB);
    assert!(scene.bytes() * 5 < TOGETHER, "five would stay");
    let info = scene.update(&Disk::with_room(0)).expect("update");
    let mut left = vec![newest, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}

#[test]
fn too_little_room_says_how_much_is_missing_and_touches_nothing() {
    let scene = Scene::new(400 * KB);
    scene.earlier(1, 1, 100 * KB);
    scene.earlier(1, 2, 100 * KB);
    // The last good one is as large as what is missing, and it stays all the same.
    scene.earlier(1, 3, 400 * KB);
    let before = (fs::read(&scene.db).expect("database"), scene.there());

    for _ in 0..2 {
        let error = scene
            .update(&Disk::with_room(100 * KB as u64))
            .expect_err("no room");
        assert!(
            matches!(error, CoreError::NoRoomForCopy { .. }),
            "{error:?}"
        );
        let text = error.to_string();
        for part in ["Free up", "KB", "left unchanged", "backups"] {
            assert!(text.contains(part), "{part:?} in {text}");
        }
        scene.unchanged(&before.0);
        assert_eq!(scene.there(), before.1, "nothing was touched");
    }

    // Room was made: the same update goes through.
    copy_of(&scene.update(&Disk::with_room(u64::MAX)).expect("update"));
}

#[test]
fn a_copy_cut_off_by_a_full_disk_is_gone_at_once_and_never_counts() {
    let scene = Scene::new(400 * KB);
    for n in 1..=4 {
        scene.earlier(1, n, 200 * KB);
    }
    let newest = scene.earlier(1, 5, 200 * KB);
    let kept = fs::read(scene.folder.join(&newest)).expect("newest");
    let before = fs::read(&scene.db).expect("database");

    // Another program takes the room while the copy is made.
    for bytes in [0, 100, 4096, 200 * KB] {
        let disk = Disk {
            free: Some(u64::MAX),
            copying: Copying::Full(bytes),
        };
        let error = scene.update(&disk).expect_err("the disk ran full");
        assert!(
            matches!(&error, CoreError::DiskFullWhileCopying { folder, needed }
                if *folder == scene.folder && *needed == scene.bytes()),
            "{error:?}"
        );
        assert!(error.to_string().contains("ran full"), "{error}");
        scene.unchanged(&before);
        assert_eq!(
            scene.there(),
            BTreeMap::from([(newest.clone(), kept.clone())]),
            "the last good one is there, and nothing of the new one"
        );
    }

    let info = scene.update(&Disk::with_room(u64::MAX)).expect("update");
    let mut left = vec![newest, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}

#[test]
fn a_copy_that_is_not_whole_starts_no_update_though_the_disk_said_nothing() {
    let scene = Scene::new(64 * KB);
    let old = scene.earlier(1, 1, KB);
    let before = fs::read(&scene.db).expect("database");
    for bytes in [0, 4096, 40 * KB] {
        let disk = Disk {
            free: Some(u64::MAX),
            copying: Copying::ShortWithoutAnError(bytes),
        };
        let error = scene.update(&disk).expect_err("not whole");
        assert!(matches!(error, CoreError::Backup { .. }), "{error:?}");
        assert!(error.to_string().contains("not whole"), "{error}");
        scene.unchanged(&before);
        assert_eq!(scene.names(), [old.as_str()]);
    }
}

#[test]
fn no_right_to_write_starts_no_update() {
    let scene = Scene::new(16 * KB);
    let old = scene.earlier(1, 1, KB);
    let before = fs::read(&scene.db).expect("database");
    let disk = Disk {
        free: Some(u64::MAX),
        copying: Copying::Refused,
    };
    let error = scene.update(&disk).expect_err("refused");
    assert!(matches!(error, CoreError::Backup { .. }), "{error:?}");
    assert!(error.to_string().contains("left unchanged"), "{error}");
    scene.unchanged(&before);
    assert_eq!(scene.names(), [old.as_str()]);
}

/// Without a stand-in: something that is not a folder is where the copies go.
#[test]
fn no_folder_for_the_copies_starts_no_update() {
    let scene = Scene::new(16 * KB);
    fs::write(&scene.folder, b"a file by the folder's name").expect("write");
    let before = fs::read(&scene.db).expect("database");
    let error = open_ruled(
        &scene.db,
        &scene.folder,
        &migrations(NEW as usize),
        BUSY_TIMEOUT,
        Locking::On,
        &Rules::REAL,
    )
    .map(|(_, info)| info)
    .expect_err("nowhere to copy to");
    assert!(matches!(error, CoreError::Backup { .. }), "{error:?}");
    assert!(error.to_string().contains("left unchanged"), "{error}");
    scene.unchanged(&before);
}

/// Without a stand-in: a folder nobody may write to.
#[cfg(unix)]
#[test]
fn a_folder_without_the_right_to_write_starts_no_update() {
    use std::os::unix::fs::PermissionsExt;
    let scene = Scene::new(16 * KB);
    let old = scene.earlier(1, 1, KB);
    let allow = |mode: u32| {
        fs::set_permissions(&scene.folder, fs::Permissions::from_mode(mode)).expect("chmod");
    };
    allow(0o555);
    if fs::write(scene.folder.join("probe"), b"x").is_ok() {
        eprintln!("skipping: directory permissions are not enforced for this user");
        allow(0o700);
        return;
    }
    let before = fs::read(&scene.db).expect("database");
    let error = open_ruled(
        &scene.db,
        &scene.folder,
        &migrations(NEW as usize),
        BUSY_TIMEOUT,
        Locking::On,
        &Rules::REAL,
    )
    .map(|(_, info)| info)
    .expect_err("no right to write");
    allow(0o700);
    assert!(matches!(error, CoreError::Backup { .. }), "{error:?}");
    scene.unchanged(&before);
    assert_eq!(scene.names(), [old.as_str()]);
}

#[test]
fn a_disk_that_does_not_say_its_room_gets_the_copy_and_the_rule() {
    let scene = Scene::new(400 * KB);
    for n in 1..=4 {
        scene.earlier(1, n, 200 * KB);
    }
    let newest = scene.earlier(1, 5, 200 * KB);
    let disk = Disk {
        free: None,
        copying: Copying::Works,
    };
    let info = scene.update(&disk).expect("update");
    let mut left = vec![newest, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}

/// What is broken is no copy: the good one stays though newer files stand beside it.
#[test]
fn broken_copies_never_push_out_the_good_one() {
    let scene = Scene::new(400 * KB);
    let good = scene.earlier(1, 1, 200 * KB);
    for n in 2..=6 {
        let name = scene.earlier(1, n, 200 * KB);
        cut(&scene.folder.join(name), 100 * KB);
    }
    let info = scene.update(&Disk::with_room(0)).expect("update");
    let mut left = vec![good, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}

/// With no good copy at all, a broken one may be all there is of an earlier time: it stays until
/// there is a new one.
#[test]
fn broken_copies_stay_until_there_is_a_good_one() {
    let scene = Scene::new(16 * KB);
    for n in 1..=3 {
        scene.write(&format!("aura.db.v1-{n}.bak"), b"cut off");
    }
    let before = scene.there();
    let disk = Disk {
        free: Some(u64::MAX),
        copying: Copying::Full(4096),
    };
    scene.update(&disk).expect_err("the disk ran full");
    assert_eq!(scene.there(), before);

    let info = scene.update(&Disk::with_room(u64::MAX)).expect("update");
    assert_eq!(scene.names(), [name_of(&copy_of(&info))]);
}

/// The clock was ahead once. Those copies are not the newest for years.
#[test]
fn copies_dated_in_the_future_count_as_the_oldest() {
    let scene = Scene::new(400 * KB);
    let now = now_millis();
    scene.earlier(1, now + YEAR, 200 * KB);
    scene.earlier(1, now + 2 * YEAR, 200 * KB);
    let newest = scene.earlier(1, now - YEAR, 200 * KB);
    scene.earlier(1, now - 2 * YEAR, 200 * KB);
    let info = scene.update(&Disk::with_room(u64::MAX)).expect("update");
    let mut left = vec![newest, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}

/// After the clock was set back every earlier copy carries a later time than the new one. The new
/// one stays, and so does a good one from before.
#[test]
fn a_clock_set_back_costs_no_copy() {
    let scene = Scene::new(400 * KB);
    let now = now_millis();
    for n in 1..=3 {
        scene.earlier(1, now + n * YEAR, 200 * KB);
    }
    let info = scene.update(&Disk::with_room(u64::MAX)).expect("update");
    let copy = name_of(&copy_of(&info));
    let left = scene.names();
    assert!(left.contains(&copy), "{left:?}");
    assert_eq!(left.len(), 2, "{left:?}");
}

#[test]
fn what_is_not_a_copy_is_never_touched() {
    let scene = Scene::new(400 * KB);
    let others = [
        "aura.db.corrupt-1",
        "aura.db.corrupt-1.json",
        "aura.db.vX-1.bak",
        "aura.db.v1-1.bak.zip",
        "aura.dbx.v1-1.bak",
        "other.db.v1-1.bak",
        "my own aura.db.v1-1.bak",
        "notes.txt",
    ];
    for name in others {
        scene.write(name, &[b'x'; 300 * KB]);
    }
    // A folder by a copy's name is not a copy either.
    fs::create_dir_all(scene.folder.join("aura.db.v1-5.bak")).expect("folder");
    let error = scene.update(&Disk::with_room(0)).expect_err("no room");
    assert!(
        matches!(error, CoreError::NoRoomForCopy { .. }),
        "{error:?}"
    );
    fs::remove_dir(scene.folder.join("aura.db.v1-5.bak")).expect("still there");
    let info = scene.update(&Disk::with_room(u64::MAX)).expect("update");
    let mut left: Vec<String> = others.map(str::to_owned).to_vec();
    left.push(name_of(&copy_of(&info)));
    left.sort();
    assert_eq!(scene.names(), left);
}

/// Another program has the old copies open, so they give no room though the plan counted on it.
#[cfg(windows)]
#[test]
fn an_old_copy_that_does_not_go_is_no_room() {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 1;
    let scene = Scene::new(400 * KB);
    let old = scene.earlier(1, 1, 500 * KB);
    scene.earlier(1, 2, 100 * KB);
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(scene.folder.join(&old))
        .expect("hold");
    let before = (fs::read(&scene.db).expect("database"), scene.there());
    let error = scene.update(&Disk::with_room(0)).expect_err("it stays");
    assert!(
        matches!(error, CoreError::NoRoomForCopy { room: 0, .. }),
        "{error:?}"
    );
    scene.unchanged(&before.0);
    assert_eq!(scene.there(), before.1);
    drop(held);
    copy_of(&scene.update(&Disk::with_room(0)).expect("update"));
}

/// A small generator, so that a failure can be repeated by its number.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        // SplitMix64.
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        usize::try_from((mixed ^ (mixed >> 31)) % sides as u64).expect("small")
    }
}

/// Whatever lies in the folder, whatever the disk and the update do: the update begins only while a
/// whole copy of the database as it is lies there, the last good copy from before is never lost, a
/// failure changes nothing, and nothing half made stays.
#[test]
fn whatever_happens_there_is_a_way_back() {
    let looked = Arc::new(AtomicUsize::new(0));
    let mut outcomes = BTreeMap::<&str, usize>::new();
    for number in 0..120u64 {
        let dice = &mut Dice(number);
        let scene = Scene::new([4, 64, 300][dice.roll(3)] * KB);
        let now = now_millis();
        for at in 0..dice.roll(7) {
            let at = i64::try_from(at).expect("small");
            let millis = match dice.roll(5) {
                0 => now + YEAR + at,
                _ => now - YEAR * (1 + dice.roll(4) as i64) + at,
            };
            let from = 1 + u32::try_from(dice.roll(2)).expect("small");
            let bytes = [1, 50, 250, 500][dice.roll(4)] * KB;
            let name = scene.earlier(from, millis, bytes);
            match dice.roll(5) {
                0 => cut(&scene.folder.join(&name), 4096),
                1 => scene.write(&name, b""),
                _ => {}
            }
        }
        scene.write("aura.db.corrupt-1", b"a damaged one, kept");
        let newest = list(&scene.folder, "aura.db", NEW, now)
            .into_iter()
            .find(|copy| copy.worth == Worth::Good)
            .map(|copy| (copy.path.clone(), fs::read(&copy.path).expect("copy")));
        let bytes = scene.bytes();
        let disk = Disk {
            free: [
                None,
                Some(0),
                Some(bytes / 2),
                Some(bytes + tenth(bytes)),
                Some(u64::MAX),
            ][dice.roll(5)],
            copying: match dice.roll(6) {
                0 => Copying::Full(dice.roll(200 * KB)),
                1 => {
                    Copying::ShortWithoutAnError(dice.roll(usize::try_from(bytes).expect("small")))
                }
                2 => Copying::Refused,
                _ => Copying::Works,
            },
        };
        // The moment itself: a whole copy of what the database says now is there.
        let (folder, seen) = (scene.folder.clone(), Arc::clone(&looked));
        let fails = dice.roll(4) == 0;
        let last = M::up_with_hook(TABLES[2], move |_: &rusqlite::Transaction| -> HookResult {
            let safe = list(&folder, "aura.db", NEW, now_millis())
                .iter()
                .any(|copy| copy.worth == Worth::Good && says(&copy.path) == ("now".into(), OLD));
            assert!(safe, "an update without a copy");
            seen.fetch_add(1, Ordering::Relaxed);
            if fails {
                return Err(sqlite_error(ffi::SQLITE_FULL).into());
            }
            Ok(())
        });
        let mut set = migrations(OLD as usize);
        set.push(last);
        let before = (fs::read(&scene.db).expect("database"), scene.there());

        let result = scene.open(&set, &disk);

        let what = format!("number {number}, {:?}, free {:?}", disk.copying, disk.free);
        match &result {
            Ok(info) => {
                copy_of(info);
                assert_eq!(says(&scene.db), ("now".to_owned(), NEW), "{what}");
                *outcomes.entry("updated").or_default() += 1;
            }
            Err(error) => {
                assert_eq!(says(&scene.db), ("now".to_owned(), OLD), "{what}: {error}");
                let kind = match error {
                    CoreError::NoRoomForCopy { .. } => {
                        assert_eq!(scene.there(), before.1, "{what}: something was touched");
                        "no room"
                    }
                    CoreError::DiskFullWhileCopying { .. } => "ran full",
                    CoreError::Backup { .. } => "no copy",
                    CoreError::Migration(_) => "no update",
                    other => panic!("{what}: {other:?}"),
                };
                if kind != "no update" {
                    scene.unchanged(&before.0);
                }
                *outcomes.entry(kind).or_default() += 1;
            }
        }
        if let Some((path, bytes)) = &newest {
            assert!(
                fs::read(path).is_ok_and(|now| now == *bytes),
                "{what}: the last good copy is gone"
            );
        }
        let left = scene.names();
        assert!(
            left.iter().all(|name| !name.contains(PARTIAL_SUFFIX)),
            "{what}: {left:?}"
        );
        assert!(left.contains(&"aura.db.corrupt-1".to_owned()), "{what}");
    }
    assert!(looked.load(Ordering::Relaxed) > 30, "it was looked at");
    for kind in ["updated", "no room", "ran full", "no copy", "no update"] {
        assert!(outcomes.get(kind).copied().unwrap_or(0) > 3, "{outcomes:?}");
    }
}

#[test]
fn what_an_interrupted_copy_left_is_removed_and_nothing_else() {
    let scene = Scene::new(KB);
    let leftovers = [
        "aura.db.v1-123.bak.partial",
        "aura.db.v1-123.bak.partial-journal",
        "aura.db.v1-124.2.bak.partial",
    ];
    let unrelated = [
        "aura.db.corrupt-1.partial",
        "aura.db.v1-5.bak",
        "notes.partial",
        "other.db.v1-5.bak.partial",
    ];
    for name in leftovers.iter().chain(&unrelated) {
        scene.write(name, b"x");
    }
    remove_cut_off(&scene.folder, "aura.db");
    assert_eq!(scene.names(), unrelated);
}

#[test]
fn names_say_when_and_of_which_version() {
    let key = |file: &str| parse(file, "aura.db");
    let of = |millis: i64, from: u32, counter: u32| {
        Some(Key {
            millis,
            from,
            counter,
        })
    };
    assert_eq!(key("aura.db.v1-1700.bak"), of(1700, 1, 0));
    assert_eq!(key("aura.db.v12-1700.3.bak"), of(1700, 12, 3));
    for other in [
        "aura.db.v1-1700.bak.partial",
        "aura.db.v1-1700.bak-wal",
        "aura.db.v1-abc.bak",
        "aura.db.vx-1.bak",
        "aura.db.corrupt-1700",
        "aura.dbx.v1-1700.bak",
        "aura.db.v1.bak",
    ] {
        assert_eq!(key(other), None, "{other}");
    }
}

/// By hand, with files as large as people's and the real limits: `GHOST_REHEARSAL_DIR` names a
/// small disk of its own (on Linux a tmpfs), or nothing for a folder among the temporary files.
#[test]
#[ignore = "writes hundreds of megabytes; GHOST_REHEARSAL_DIR names a small disk"]
fn a_rehearsal_with_large_files() {
    const MB: usize = 1024 * KB;
    let own_disk = std::env::var_os("GHOST_REHEARSAL_DIR");
    let dir = match &own_disk {
        Some(disk) => tempfile::tempdir_in(disk),
        None => tempfile::tempdir(),
    }
    .expect("tempdir");
    let scene = Scene {
        db: dir.path().join("aura.db"),
        folder: dir.path().join("backups"),
        _dir: dir,
    };
    fs::write(&scene.db, &*database(OLD, "now", 180 * MB)).expect("database");
    for (n, megabytes) in [(1, 20), (2, 30), (3, 40), (4, 50)] {
        scene.earlier(1, n, megabytes * MB);
    }
    let newest = scene.earlier(1, 5, 100 * MB);
    let free = room::free(&scene.folder).expect("free");
    println!(
        "database {}, copies {}, free {}",
        room::words(scene.bytes()),
        room::words(
            list(&scene.folder, "aura.db", NEW, now_millis())
                .iter()
                .map(|copy| copy.bytes)
                .sum()
        ),
        room::words(free)
    );
    let update = |rules: &Rules<'_>| {
        let began = Instant::now();
        let result = open_ruled(
            &scene.db,
            &scene.folder,
            &migrations(NEW as usize),
            BUSY_TIMEOUT,
            Locking::On,
            rules,
        )
        .map(|(_, info)| info);
        println!(
            "  {} ms: {}",
            began.elapsed().as_millis(),
            match &result {
                Ok(info) => format!("{:?}", info.outcome),
                Err(error) => error.to_string(),
            }
        );
        result
    };
    let scaled = Rules {
        large: 200 * MB as u64,
        ..Rules::REAL
    };
    let before = fs::read(&scene.db).expect("database");

    if own_disk.is_some() {
        println!("too little room, by the disk's own word");
        let there = scene.there();
        fs::write(
            scene.folder.with_file_name("ballast"),
            vec![1; usize::try_from(free).expect("small") - 8 * MB],
        )
        .expect("ballast");
        let error = update(&Rules {
            // What the old copies give back is not enough either.
            spare: |copy| copy,
            ..scaled
        })
        .expect_err("no room");
        assert!(matches!(error, CoreError::NoRoomForCopy { .. }), "{error}");
        scene.unchanged(&before);
        assert!(scene.there() == there, "nothing was touched");

        println!("cut off in the middle, by the disk itself");
        let error = update(&Rules {
            free: &|_| Ok(u64::MAX),
            ..scaled
        })
        .expect_err("the disk ran full");
        assert!(
            matches!(error, CoreError::DiskFullWhileCopying { .. }),
            "{error}"
        );
        scene.unchanged(&before);
        assert_eq!(scene.names(), [newest.as_str()]);
        fs::remove_file(scene.folder.with_file_name("ballast")).expect("ballast");
    }

    println!("enough room");
    let info = update(&scaled).expect("update");
    let mut left = vec![newest, name_of(&copy_of(&info))];
    left.sort();
    assert_eq!(scene.names(), left);
}
