//! Shrinking real databases: what comes out holds everything, and whatever goes wrong on the way
//! leaves the one there was.

use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;

use rusqlite::{ffi, params};

use super::*;
use crate::store::StoreInfo;

/// A profile's folder with a database in it.
struct Place {
    _dir: tempfile::TempDir,
    db: PathBuf,
    backups: PathBuf,
}

/// Chats, and messages in each. Every other chat is deleted again.
const CHATS: i64 = 12;
// Leave a sizeable free list even after adding the profile tables and indexes.
const MESSAGES: i64 = 96;

impl Place {
    /// A database as deleting chats leaves it: half of the file is empty.
    fn new() -> Place {
        let dir = tempfile::tempdir().expect("tempdir");
        let profile = dir.path().join("a profile");
        let place = Place {
            db: profile.join("aura.db"),
            backups: profile.join("backups"),
            _dir: dir,
        };
        let (mut store, _) = place.open();
        let tx = store.conn_mut().transaction().expect("begin");
        tx.execute(
            "INSERT INTO projects (id, name, created_at, updated_at, device_id) VALUES ('p', 'p', 1, 1, 'dev')",
            [],
        )
        .expect("project");
        for chat in 0..CHATS {
            tx.execute(
                "INSERT INTO chats (id, project_id, title, created_at, updated_at, device_id) VALUES (?1, 'p', ?2, 1, 1, 'dev')",
                params![format!("chat-{chat}"), format!("Chat {chat}")],
            )
            .expect("chat");
            for seq in 0..MESSAGES {
                let text =
                    format!("{chat} {seq} ").repeat(40 + usize::try_from(seq).expect("seq") * 9);
                tx.execute(
                    "INSERT INTO events (id, chat_id, seq, kind, payload, created_at, device_id) \
                     VALUES (?1, ?2, ?3, 'message', ?4, 1, 'dev')",
                    params![
                        format!("event-{chat}-{seq}"),
                        format!("chat-{chat}"),
                        seq,
                        text
                    ],
                )
                .expect("event");
                tx.execute(
                    "INSERT INTO message_fts (chat_id, message_id, text) VALUES (?1, ?2, ?3)",
                    params![
                        format!("chat-{chat}"),
                        format!("m-{chat}-{seq}"),
                        &text[..40]
                    ],
                )
                .expect("search");
            }
        }
        for chat in (0..CHATS).step_by(2) {
            let id = format!("chat-{chat}");
            for sql in [
                "DELETE FROM events WHERE chat_id=?1",
                "DELETE FROM message_fts WHERE chat_id=?1",
                "DELETE FROM chats WHERE id=?1",
            ] {
                tx.execute(sql, [&id]).expect("delete");
            }
        }
        tx.commit().expect("commit");
        drop(store);
        place
    }

    fn open(&self) -> (Store, StoreInfo) {
        Store::open_at(&self.db, &self.backups).expect("open")
    }

    /// The names beside the database that are not its own or its lock's.
    fn beside(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(self.db.parent().expect("profile"))
            .expect("folder")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .filter(|name| !matches!(name.as_str(), "aura.db" | "aura.db.lock" | "backups"))
            .collect();
        names.sort();
        names
    }

    fn bytes(&self) -> u64 {
        fs::metadata(&self.db).expect("database").len()
    }

    fn named(&self, suffix: &str) -> PathBuf {
        fsutil::with_suffix(&self.db, suffix)
    }
}

/// Every row of every table with its number, short enough to compare.
fn everything(conn: &Connection) -> BTreeMap<String, Vec<u64>> {
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND rootpage>0")
        .expect("schema")
        .query_map([], |row| row.get(0))
        .expect("tables")
        .collect::<rusqlite::Result<_>>()
        .expect("names");
    tables
        .into_iter()
        .map(|table| {
            let mut rows = conn
                .prepare(&format!("SELECT rowid, * FROM \"{table}\" ORDER BY rowid"))
                .or_else(|_| conn.prepare(&format!("SELECT * FROM \"{table}\"")))
                .expect("table");
            let columns = rows.column_count();
            let rows = rows
                .query_map([], |row| {
                    let mut hash = DefaultHasher::new();
                    for column in 0..columns {
                        format!("{:?}", row.get_ref(column)?).hash(&mut hash);
                    }
                    Ok(hash.finish())
                })
                .expect("rows")
                .collect::<rusqlite::Result<_>>()
                .expect("row");
            (table, rows)
        })
        .collect()
}

fn reader(db: &Path) -> Box<Connection> {
    Box::new(
        Connection::open_with_flags(
            db,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .expect("reader"),
    )
}

fn never() -> bool {
    false
}

fn smaller(place: &Place) -> Result<Smaller<Box<Connection>>, NotShrunk> {
    make(&place.db, reader(&place.db), &never, &|_| {}, &Means::REAL)
}

/// Adds a chat, as anybody who saves something would.
fn save(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO chats (id, project_id, created_at, updated_at, device_id) VALUES (?1, 'p', 1, 1, 'dev')",
        [id],
    )
    .expect("save");
}

fn has(conn: &Connection, id: &str) -> bool {
    conn.query_row("SELECT count(*) FROM chats WHERE id=?1", [id], |row| {
        row.get::<_, i64>(0)
    })
    .expect("count")
        == 1
}

fn pragma(conn: &Connection, name: &str) -> String {
    conn.query_row(&format!("PRAGMA {name}"), [], |row| {
        row.get_ref(0).map(|value| format!("{value:?}"))
    })
    .expect("pragma")
}

#[test]
fn it_is_worth_it_from_a_hundred_megabytes_and_a_twentieth_of_the_file() {
    const MB: u64 = 1024 * 1024;
    let worth = |bytes: u64, empty: u64| fullness_of(bytes * MB, empty * MB).worth;
    assert!(worth(1000, 100));
    assert!(!worth(1000, 99));
    assert!(worth(2000, 100));
    assert!(!worth(2001, 100));
    assert!(!worth(0, 0));
    // What it says beforehand: the room for what is left with some to spare, and the time.
    let full = fullness_of(9000 * MB, 5000 * MB);
    assert_eq!(full.needed, 4400 * MB);
    assert_eq!(full.seconds, 50);
    assert_eq!(fullness_of(0, 0).seconds, 1);
}

#[test]
fn the_file_gets_smaller_and_nothing_is_lost() {
    let place = Place::new();
    let (store, _) = place.open();
    let had = everything(store.conn());
    let full = fullness(store.conn()).expect("fullness");
    assert_eq!(full.bytes, place.bytes());
    assert!(full.empty > full.bytes / 3, "{full:?}");
    let settings = [
        "page_size",
        "auto_vacuum",
        "encoding",
        "user_version",
        "application_id",
    ];
    let of = |conn: &Connection| settings.map(|name| pragma(conn, name));
    let before = of(store.conn());

    let told = Mutex::new(Vec::new());
    let made = make(
        &place.db,
        reader(&place.db),
        &never,
        &|how_far| told.lock().expect("told").push(how_far),
        &Means::REAL,
    )
    .expect("made");
    assert_eq!(everything(store.conn()), had, "making it changes nothing");
    let (store, outcome) = store.put_in_place(made);
    assert_eq!(outcome, Ok(()));
    let store = store.expect("open");

    assert_eq!(everything(store.conn()), had);
    assert_eq!(of(store.conn()), before);
    assert_eq!(
        pragma(store.conn(), "journal_mode"),
        "Text([119, 97, 108])",
        "wal"
    );
    assert_eq!(pragma(store.conn(), "foreign_keys"), "Integer(1)");
    let now = fullness(store.conn()).expect("fullness");
    assert_eq!(now.empty, 0);
    assert!(now.bytes <= full.bytes - full.empty, "{now:?} of {full:?}");
    let found: i64 = store
        .conn()
        .query_row(
            "SELECT count(*) FROM message_fts WHERE message_fts MATCH '\"3\"'",
            [],
            |row| row.get(0),
        )
        .expect("search");
    assert!(found > 0, "the search still finds");
    let told = told.into_inner().expect("told");
    assert!(
        matches!(told.first(), Some(Shrinking::Writing { bytes: 0, of }) if *of == full.bytes - full.empty)
    );
    assert_eq!(told.last(), Some(&Shrinking::Checking));

    // The store goes on on the new file, and nothing of the old one is left.
    save(store.conn(), "later");
    drop(store);
    assert_eq!(place.beside(), Vec::<String>::new());
    let (store, info) = place.open();
    assert!(!info.unclean_shutdown);
    assert!(has(store.conn(), "later"));
}

#[test]
fn what_is_saved_meanwhile_is_kept() {
    let place = Place::new();
    let (store, _) = place.open();
    let made = smaller(&place).expect("made");
    save(store.conn(), "meanwhile");
    let bytes = place.bytes();
    let (store, outcome) = store.put_in_place(made);
    assert_eq!(outcome, Err(NotShrunk::Changed));
    let store = store.expect("open");
    assert!(has(store.conn(), "meanwhile"));
    assert_eq!(place.bytes(), bytes);
    drop(store);
    assert_eq!(place.beside(), Vec::<String>::new());
}

/// Another process may open the database, save something and close it between any two looks.
#[test]
fn what_another_process_saves_is_kept_too() {
    let place = Place::new();
    let (store, _) = place.open();
    let made = smaller(&place).expect("made");
    {
        let (other, _) = place.open();
        save(other.conn(), "from elsewhere");
    }
    let (store, outcome) = store.put_in_place(made);
    assert_eq!(outcome, Err(NotShrunk::Changed));
    assert!(has(store.expect("open").conn(), "from elsewhere"));
}

#[test]
fn it_waits_for_nobody_who_has_the_database_open() {
    let place = Place::new();
    let (store, _) = place.open();
    let made = smaller(&place).expect("made");
    let (other, _) = place.open();
    let (store, outcome) = store.put_in_place(made);
    assert_eq!(outcome, Err(NotShrunk::InUse));
    let store = store.expect("open");
    // Both go on in the same file.
    save(other.conn(), "from the other");
    assert!(has(store.conn(), "from the other"));
    save(store.conn(), "from this one");
    assert!(has(other.conn(), "from this one"));
    drop((store, other));
    assert_eq!(place.beside(), Vec::<String>::new());
}

/// Copying that goes on until it is interrupted, or for twenty seconds.
fn endless(conn: &Connection, _to: &Path) -> rusqlite::Result<()> {
    conn.query_row(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 400000000) \
         SELECT count(*) FROM n",
        [],
        |row| row.get::<_, i64>(0),
    )
    .map(|_| ())
}

#[test]
fn stop_ends_it_at_once_and_removes_what_was_written() {
    let place = Place::new();
    let (store, _) = place.open();
    let had = everything(store.conn());
    let stop = AtomicBool::new(false);
    let copy = |conn: &Connection, to: &Path| {
        fs::write(to, vec![0; 1024 * 1024]).expect("a part of it");
        endless(conn, to)
    };
    let looks = AtomicUsize::new(0);
    let began = Instant::now();
    let made = make(
        &place.db,
        reader(&place.db),
        &|| stop.load(Ordering::Relaxed),
        &|_| {
            // Pressed while it is being written.
            if looks.fetch_add(1, Ordering::Relaxed) == 2 {
                stop.store(true, Ordering::Relaxed);
            }
        },
        &Means {
            copy: &copy,
            ..Means::REAL
        },
    );
    assert_eq!(made.err(), Some(NotShrunk::Stopped));
    assert!(
        began.elapsed() < Duration::from_secs(15),
        "{:?}",
        began.elapsed()
    );
    assert_eq!(place.beside(), ["aura.db-shm", "aura.db-wal"]);
    assert_eq!(everything(store.conn()), had);
}

#[test]
fn something_saved_ends_the_copying_early() {
    let place = Place::new();
    let (store, _) = place.open();
    let (began, copying) = mpsc::channel();
    let copy = move |conn: &Connection, to: &Path| {
        began.send(()).expect("sent");
        endless(conn, to)
    };
    let copy = Mutex::new(copy);
    let copy = |conn: &Connection, to: &Path| (copy.lock().expect("copy"))(conn, to);
    let made = std::thread::scope(|scope| {
        let made = scope.spawn(|| {
            make(
                &place.db,
                reader(&place.db),
                &never,
                &|_| {},
                &Means {
                    copy: &copy,
                    ..Means::REAL
                },
            )
            .err()
        });
        copying.recv().expect("it copies");
        save(store.conn(), "meanwhile");
        made.join().expect("thread")
    });
    assert_eq!(made, Some(NotShrunk::Changed));
    assert!(has(store.conn(), "meanwhile"));
}

fn with_copy(
    place: &Place,
    copy: &(dyn Fn(&Connection, &Path) -> rusqlite::Result<()> + Sync),
) -> Option<NotShrunk> {
    make(
        &place.db,
        reader(&place.db),
        &never,
        &|_| {},
        &Means {
            copy,
            ..Means::REAL
        },
    )
    .err()
}

#[test]
fn a_disk_that_runs_full_ends_it_and_gets_its_room_back() {
    let place = Place::new();
    let (store, _) = place.open();
    let had = everything(store.conn());
    let full = with_copy(&place, &|_, to| {
        fs::write(to, vec![0; 512 * 1024]).expect("a part of it");
        Err(rusqlite::Error::SqliteFailure(
            ffi::Error::new(ffi::SQLITE_FULL),
            None,
        ))
    });
    assert_eq!(full, Some(NotShrunk::DiskFull));
    assert_eq!(place.beside(), ["aura.db-shm", "aura.db-wal"]);
    assert_eq!(everything(store.conn()), had);
}

#[test]
fn it_does_not_begin_without_the_room() {
    let place = Place::new();
    let (store, _) = place.open();
    let needed = fullness(store.conn()).expect("fullness").needed;
    let copied = AtomicBool::new(false);
    let with = |room: u64| {
        make(
            &place.db,
            reader(&place.db),
            &never,
            &|_| {},
            &Means {
                free: &|folder| {
                    assert_eq!(folder, place.db.parent().expect("profile"));
                    Ok(room)
                },
                copy: &|conn, to| {
                    copied.store(true, Ordering::Relaxed);
                    vacuum_into(conn, to)
                },
            },
        )
        .err()
    };
    let refused = with(needed - 1).expect("refused");
    assert_eq!(
        refused,
        NotShrunk::NoRoom {
            needed,
            room: needed - 1
        }
    );
    assert!(!copied.load(Ordering::Relaxed));
    assert_eq!(with(needed), None);
    const GB: u64 = 1024 * 1024 * 1024;
    assert_eq!(
        NotShrunk::NoRoom {
            needed: 6 * GB,
            room: 2 * GB
        }
        .to_string(),
        "This needs 6 GB on the disk for a while, and it has 2 GB. Free up 4 GB and try again. Nothing was changed."
    );
}

/// SQLite said that everything was written, and still not everything is there.
#[test]
fn a_new_file_that_lacks_something_is_never_used() {
    let place = Place::new();
    let (store, _) = place.open();
    let without = |sql: &'static str| {
        with_copy(&place, &move |conn, to| {
            vacuum_into(conn, to)?;
            Connection::open(to)?.execute_batch(sql)
        })
    };
    let lacking = Some(NotShrunk::Failed(
        "the new file did not hold everything".into(),
    ));
    assert_eq!(
        without("DELETE FROM events WHERE id='event-3-7'"),
        lacking,
        "a message"
    );
    assert_eq!(without("DROP INDEX events_turn_id"), lacking, "an index");
    assert_eq!(without("PRAGMA user_version=3"), lacking, "the version");
    assert_eq!(without(""), None);
    // Bytes that are not what was written.
    let broken = with_copy(&place, &|conn, to| {
        vacuum_into(conn, to)?;
        let mut bytes = fs::read(to).expect("new file");
        let from = bytes.len() / 2;
        bytes[from..from + 8192].fill(0x5a);
        fs::write(to, bytes).expect("written");
        Ok(())
    });
    assert_eq!(broken, lacking, "damage");
    assert_eq!(place.beside(), ["aura.db-shm", "aura.db-wal"]);
    drop(store);
}

/// The new file breaks after it was read back, so it can't be opened in its place.
#[test]
fn the_old_file_comes_back_when_the_new_one_does_not_open() {
    let place = Place::new();
    let (store, _) = place.open();
    // Only in the write-ahead file so far: the old file has to get it before it is set aside.
    save(store.conn(), "just now");
    let had = everything(store.conn());
    let made = smaller(&place).expect("made");
    fs::write(
        place.named(NEW),
        b"this is not a database at all, not even close to one",
    )
    .expect("break it");
    let (store, outcome) = store.put_in_place(made);
    assert!(matches!(outcome, Err(NotShrunk::Failed(_))), "{outcome:?}");
    let store = store.expect("open");
    assert_eq!(everything(store.conn()), had);
    save(store.conn(), "later");
    drop(store);
    assert_eq!(place.beside(), Vec::<String>::new());
    assert!(
        fs::read_dir(&place.backups).map_or(0, Iterator::count) == 0,
        "nothing was repaired"
    );
    let (store, _) = place.open();
    assert!(has(store.conn(), "later"));
}

/// Some disks give no file a second name. Then the old one is moved aside for a moment.
#[test]
fn it_works_on_a_disk_without_second_names() {
    let refuse = |_: &Path, _: &Path| Err(io::Error::from(io::ErrorKind::Unsupported));
    let place = Place::new();
    let (store, _) = place.open();
    let had = everything(store.conn());
    let bytes = place.bytes();
    let made = smaller(&place).expect("made");
    let (store, outcome) = store.put_in_place_with(made, &refuse);
    assert_eq!(outcome, Ok(()));
    let store = store.expect("open");
    assert_eq!(everything(store.conn()), had);
    assert!(place.bytes() < bytes);
    // And there, too, the old one comes back.
    let made = smaller(&place).expect("made");
    fs::write(
        place.named(NEW),
        b"this is not a database at all, not even close to one",
    )
    .expect("break it");
    let (store, outcome) = store.put_in_place_with(made, &refuse);
    assert!(outcome.is_err());
    let store = store.expect("open");
    assert_eq!(everything(store.conn()), had);
    drop(store);
    assert_eq!(place.beside(), Vec::<String>::new());
}

/// Another program holds the file, as an antivirus or a backup does on Windows.
#[cfg(windows)]
#[test]
fn a_file_another_program_holds_stays_as_it_is() {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ_AND_WRITE: u32 = 3;
    let place = Place::new();
    let (store, _) = place.open();
    let had = everything(store.conn());
    let made = smaller(&place).expect("made");
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ_AND_WRITE)
        .open(&place.db)
        .expect("held");
    let (store, outcome) = store.put_in_place(made);
    assert_eq!(outcome, Err(NotShrunk::InUse));
    let store = store.expect("open");
    assert_eq!(everything(store.conn()), had);
    drop(held);
    drop(store);
    let (store, _) = place.open();
    assert_eq!(everything(store.conn()), had);
    drop(store);
    assert_eq!(place.beside(), Vec::<String>::new());
}

#[cfg(unix)]
#[test]
fn a_database_behind_a_link_is_left_alone() {
    let place = Place::new();
    let moved = place.db.with_file_name("elsewhere.db");
    fs::rename(&place.db, &moved).expect("move");
    std::os::unix::fs::symlink(&moved, &place.db).expect("link");
    let (_store, _) = place.open();
    assert_eq!(smaller(&place).err(), Some(NotShrunk::Linked));
    assert!(!place.named(NEW).exists());
}

/// Every state a power cut can leave behind, and what the next start makes of it.
#[test]
fn whatever_a_power_cut_leaves_the_next_start_has_everything() {
    let prepared = |leave: &dyn Fn(&Place, &Path)| {
        let place = Place::new();
        let had = everything(place.open().0.conn());
        // What shrinking would have written, whole and synced as it is before it is used.
        let new = place.db.with_file_name("new");
        vacuum_into(&reader(&place.db), &new).expect("new file");
        for suffix in ["-wal", "-shm"] {
            let _ = fs::remove_file(place.named(suffix));
        }
        leave(&place, &new);
        let _ = fs::remove_file(&new);
        let (store, _) = place.open();
        assert_eq!(everything(store.conn()), had);
        save(store.conn(), "later");
        drop(store);
        assert_eq!(place.beside(), Vec::<String>::new());
        let (store, _) = place.open();
        assert!(has(store.conn(), "later"));
    };
    // While it was being written.
    prepared(&|place, new| {
        let bytes = fs::read(new).expect("new file");
        fs::write(place.named(NEW), &bytes[..bytes.len() / 2]).expect("a part of it");
    });
    // The old file has its second name, and the new one is still beside it.
    prepared(&|place, new| {
        fs::hard_link(&place.db, place.named(BEFORE)).expect("second name");
        fs::rename(new, place.named(NEW)).expect("new file");
    });
    // The new file has the database's name.
    prepared(&|place, new| {
        fs::hard_link(&place.db, place.named(BEFORE)).expect("second name");
        fs::rename(new, &place.db).expect("exchange");
    });
    // Without second names: nothing has the database's name just then.
    prepared(&|place, new| {
        fs::rename(&place.db, place.named(BEFORE)).expect("aside");
        fs::rename(new, place.named(NEW)).expect("new file");
    });
}

/// What was saved into the new file outlives an old one that would not go.
#[test]
fn an_old_file_that_stayed_never_comes_back_over_newer_messages() {
    let place = Place::new();
    let before = place.db.with_file_name("kept");
    fs::copy(&place.db, &before).expect("the old file");
    let (store, _) = place.open();
    save(store.conn(), "newer");
    drop(store);
    fs::rename(&before, place.named(BEFORE)).expect("it stayed");
    let (store, _) = place.open();
    assert!(has(store.conn(), "newer"));
    drop(store);
    assert_eq!(place.beside(), Vec::<String>::new());
}

/// The power went right after the exchange and the disk lost the new file's pages: what a repair
/// saves is used, and the old file is kept beside the damaged one.
#[test]
fn a_repair_keeps_the_old_file() {
    let place = Place::new();
    let whole = fs::read(&place.db).expect("the old file");
    fs::write(place.named(BEFORE), &whole).expect("second name");
    let mut broken = whole.clone();
    broken[..100].fill(0);
    fs::write(&place.db, broken).expect("damage");
    let (store, info) = place.open();
    assert!(matches!(
        info.outcome,
        crate::store::OpenOutcome::RecoveredFromCorruption { .. }
    ));
    drop(store);
    assert!(!place.named(BEFORE).exists());
    let kept: Vec<PathBuf> = fs::read_dir(&place.backups)
        .expect("backups")
        .map(|entry| entry.expect("entry").path())
        .filter(|path| path.extension().is_some_and(|ending| ending == "bak"))
        .collect();
    assert_eq!(kept.len(), 1, "{kept:?}");
    assert_eq!(fs::read(&kept[0]).expect("kept"), whole);
}

#[test]
fn a_database_that_waits_for_its_repair_is_not_touched() {
    let place = Place::new();
    let (store, _) = place.open();
    let made = smaller(&place).expect("made");
    recovery::mark_damaged(&place.db, "a page").expect("mark");
    let (store, outcome) = store.put_in_place(made);
    assert_eq!(outcome, Err(damaged()));
    assert!(store.is_some());
    assert_eq!(smaller(&place).err(), Some(damaged()));
}

/// By hand, with `GHOST_REHEARSAL_DIR` on a disk of its own: a few hundred megabytes, how long that
/// takes, and a disk that is really full.
#[test]
#[ignore = "writes hundreds of megabytes; run by hand"]
fn a_rehearsal_with_a_large_file() {
    let Some(folder) = std::env::var_os("GHOST_REHEARSAL_DIR") else {
        return;
    };
    let dir = tempfile::tempdir_in(folder).expect("tempdir");
    let place = Place {
        db: dir.path().join("aura.db"),
        backups: dir.path().join("backups"),
        _dir: dir,
    };
    let (mut store, _) = place.open();
    let tx = store.conn_mut().transaction().expect("begin");
    let text = "what a tool answered, line by line\n".repeat(600);
    for chat in 0..40 {
        save(&tx, &format!("chat-{chat}"));
        for seq in 0..500 {
            tx.execute(
                "INSERT INTO events (id, chat_id, seq, kind, payload, created_at, device_id) \
                 VALUES (?1, ?2, ?3, 'tool_update', ?4, 1, 'dev')",
                params![
                    format!("event-{chat}-{seq}"),
                    format!("chat-{chat}"),
                    seq,
                    format!("{chat} {seq} {text}")
                ],
            )
            .expect("event");
        }
    }
    tx.commit().expect("commit");
    store
        .conn()
        .execute(
            "DELETE FROM events WHERE CAST(substr(chat_id, 6) AS INTEGER) % 2 = 0",
            [],
        )
        .expect("delete");
    store
        .conn()
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
        .expect("fold");
    let full = fullness(store.conn()).expect("fullness");
    let free = room::free(place.db.parent().expect("folder")).expect("room");
    eprintln!(
        "{} with {} empty, {} free",
        words(full.bytes),
        words(full.empty),
        words(free)
    );
    let began = Instant::now();
    if std::env::var_os("GHOST_REHEARSAL_FULL").is_some() {
        // The disk says it has the room, and has not.
        let made = make(
            &place.db,
            reader(&place.db),
            &never,
            &|_| {},
            &Means {
                free: &|_| Ok(u64::MAX),
                ..Means::REAL
            },
        );
        assert_eq!(made.err(), Some(NotShrunk::DiskFull));
        assert_eq!(
            room::free(place.db.parent().expect("folder")).expect("room"),
            free
        );
        return;
    }
    let made = smaller(&place).expect("made");
    let copied = began.elapsed();
    let (store, outcome) = store.put_in_place(made);
    assert_eq!(outcome, Ok(()));
    eprintln!(
        "copied and read back in {copied:?}, put in place in {:?}, {} now",
        began.elapsed() - copied,
        words(
            fullness(store.expect("open").conn())
                .expect("fullness")
                .bytes
        )
    );
}
