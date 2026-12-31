//! Measuring against a data folder made for the test.

use std::fs;

use super::*;
use crate::paths::DataRoot;
use crate::profile::{Profile, Profiles};
use crate::store::Store;

/// As large as whole blocks, so a file takes up what it is long on every disk the tests run on.
const BLOCK: u64 = 64 * 1024;

fn write(path: &Path, blocks: u64) {
    fs::create_dir_all(path.parent().expect("parent")).expect("folder");
    let bytes: Vec<u8> = (0..blocks * BLOCK).map(|at| (at % 251) as u8 + 1).collect();
    fs::write(path, bytes).expect("write");
}

struct Data {
    _dir: tempfile::TempDir,
    root: PathBuf,
    profile: Profile,
}

/// A data folder with one profile, as Ghost makes it.
fn data() -> Data {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("data");
    let profile = Profiles::new(DataRoot::at(&root))
        .open_active()
        .expect("profile");
    Data {
        _dir: dir,
        root,
        profile,
    }
}

fn places(data: &Data) -> Places {
    Places {
        root: data.root.clone(),
        elsewhere: Vec::new(),
    }
}

fn all(places: &Places) -> Usage {
    measure(places, &mut |_| true).expect("nobody stopped it")
}

fn bytes(usage: &Usage, kind: Kind) -> Option<u64> {
    let mut found = usage.parts.iter().filter(|part| part.kind == kind);
    let part = found.next().map(|part| part.bytes);
    assert!(found.next().is_none(), "one part for {kind:?}");
    part
}

#[test]
fn every_kind_is_counted_where_ghost_keeps_it() {
    let data = data();
    let (root, dir) = (&data.root, &data.profile.dir);
    for (path, blocks) in [
        (dir.join("aura.db"), 4),
        (dir.join("aura.db-wal"), 2),
        (dir.join("backups/aura.db.v26-100.bak"), 3),
        (dir.join("backups/aura.db.corrupt-100"), 5),
        (dir.join("worktrees/one/src/file"), 7),
        (dir.join("worktrees/two/file"), 1),
        (dir.join("worktrees/retired/three/file"), 2),
        (dir.join("attachments/abc"), 6),
        (dir.join("checkpoints/store/objects/aa"), 8),
        (dir.join("logs/protocol/chat/spawn.jsonl"), 1),
        (root.join("logs/ghost.log"), 1),
        (root.join("adapters/claude/index.js"), 9),
        (root.join("runtime/node/v24/node"), 3),
        (root.join("models/dictation/larger.gguf"), 10),
        (root.join("EBWebView/Default/Cache/data"), 11),
        (root.join("devices/android/sdk/emulator"), 12),
        (root.join("game/godot/4.7.2/godot"), 13),
        (root.join("clones/note"), 14),
    ] {
        write(&path, blocks);
    }
    let elsewhere = tempfile::tempdir().expect("tempdir");
    write(&elsewhere.path().join("web/store"), 15);
    let usage = all(&Places {
        root: root.clone(),
        elsewhere: vec![
            (Kind::Browser, elsewhere.path().join("web")),
            (Kind::Models, elsewhere.path().join("nothing here")),
        ],
    });
    for (kind, blocks) in [
        (Kind::Chats, 6),
        (Kind::Copies, 8),
        (Kind::Worktrees, 10),
        (Kind::Files, 6),
        (Kind::Checkpoints, 8),
        (Kind::Logs, 2),
        (Kind::Agents, 12),
        (Kind::Models, 10),
        (Kind::Browser, 26),
        (Kind::Devices, 12),
        (Kind::Games, 13),
    ] {
        assert_eq!(bytes(&usage, kind), Some(blocks * BLOCK), "{kind:?}");
    }
    // With the small files Ghost has just made.
    let other = bytes(&usage, Kind::Other).expect("the rest");
    assert!(
        (14 * BLOCK..15 * BLOCK).contains(&other),
        "the rest is there too: {other}"
    );
    let mut worktrees: Vec<(&str, u64)> = usage
        .worktrees
        .iter()
        .map(|folder| {
            let name = folder.path.rsplit(['/', '\\']).next().expect("name");
            (name, folder.bytes / BLOCK)
        })
        .collect();
    worktrees.sort_unstable();
    assert_eq!(worktrees, [("one", 7), ("three", 2), ("two", 1)]);
    assert!(usage.done);
    assert!(usage.free.is_some_and(|free| free > 0));
    assert!(
        usage
            .parts
            .iter()
            .all(|part| !part.counting && !part.unread)
    );
}

/// A new copy of Ghost has next to nothing, and says nothing about what is not there.
#[test]
fn what_is_not_there_has_no_part() {
    let data = data();
    let usage = all(&places(&data));
    for kind in [
        Kind::Worktrees,
        Kind::Agents,
        Kind::Models,
        Kind::Browser,
        Kind::Devices,
        Kind::Games,
    ] {
        assert_eq!(bytes(&usage, kind), None, "{kind:?}");
    }
    assert_eq!(usage.copies, Copies::default());
    let nowhere = all(&Places {
        root: data.root.join("gone"),
        elsewhere: Vec::new(),
    });
    assert!(nowhere.parts.is_empty() && nowhere.done);
}

/// Every profile counts, and what a removed Ghost account left is only ever something else: Ghost
/// does not look into it, and never says it could tidy it.
#[test]
fn profiles_add_up_and_an_accounts_folder_is_left_alone() {
    let data = data();
    let second = Profiles::new(DataRoot::at(&data.root))
        .create("Second")
        .expect("profile");
    write(&data.profile.dir.join("aura.db"), 2);
    write(&second.dir.join("aura.db"), 3);
    let account = data
        .root
        .join("profiles/0198c5d0-0000-7000-8000-000000000001");
    fs::create_dir_all(&account).expect("folder");
    fs::write(
        account.join("profile.json"),
        r#"{"id":"0198c5d0-0000-7000-8000-000000000001","kind":"account","display_name":"A","created_at":1}"#,
    )
    .expect("write");
    write(&account.join("aura.db"), 40);
    write(&account.join("backups/aura.db.v3-1.bak"), 20);
    let usage = all(&places(&data));
    assert_eq!(bytes(&usage, Kind::Chats), Some(5 * BLOCK));
    let copies = bytes(&usage, Kind::Copies).unwrap_or_default();
    assert_eq!(copies, 0);
    assert!(bytes(&usage, Kind::Other).is_some_and(|other| other >= 60 * BLOCK));
    assert_eq!(usage.copies, Copies::default());
}

/// Whoever listens hears what is there at once, then sizes that only grow, and at the end that it is
/// done. Each kind stops counting for good.
#[test]
fn it_says_how_far_it_is() {
    let data = data();
    for folder in 0..30 {
        write(
            &data.profile.dir.join(format!("worktrees/{folder}/file")),
            1,
        );
    }
    write(&data.profile.dir.join("aura.db"), 1);
    let mut told: Vec<Usage> = Vec::new();
    let last = measure(&places(&data), &mut |usage| {
        told.push(usage.clone());
        // Longer than it waits before it says something again.
        std::thread::sleep(TELL_EVERY / 10);
        true
    })
    .expect("nobody stopped it");
    let first = told.first().expect("at once");
    assert!(
        first
            .parts
            .iter()
            .all(|part| part.bytes == 0 && part.counting)
    );
    assert_eq!(first.parts.len(), last.parts.len(), "every kind there is");
    assert_eq!(told.last(), Some(&last));
    assert!(last.done && told[..told.len() - 1].iter().all(|usage| !usage.done));
    for pair in told.windows(2) {
        for (before, after) in pair[0].parts.iter().zip(&pair[1].parts) {
            assert_eq!(before.kind, after.kind);
            assert!(before.bytes <= after.bytes, "{before:?} {after:?}");
            assert!(before.counting || !after.counting, "{before:?} {after:?}");
        }
    }
    assert_eq!(last.worktrees.len(), 30);
}

#[test]
fn it_ends_when_nobody_listens() {
    let data = data();
    write(&data.profile.dir.join("worktrees/one/file"), 1);
    let mut asked = 0;
    let stopped = measure(&places(&data), &mut |_| {
        asked += 1;
        false
    });
    assert_eq!((stopped, asked), (None, 1), "at the first word");
    let stopped = measure(&places(&data), &mut |usage| !usage.done);
    assert_eq!(stopped, None, "at the last");
}

/// Ghost's own folders may be on another disk, behind a link. A link anywhere else in them leads out.
#[test]
fn a_link_leads_ghost_only_to_its_own_folders() {
    let data = data();
    let elsewhere = tempfile::tempdir().expect("tempdir");
    write(&elsewhere.path().join("moved/spawn.jsonl"), 3);
    write(&elsewhere.path().join("theirs/large"), 50);
    let logs = data.profile.logs_dir();
    fs::remove_dir_all(&logs).expect("make room for the link");
    link(&elsewhere.path().join("moved"), &logs);
    let theirs = elsewhere.path().join("theirs");
    link(&theirs, &data.root.join("something"));
    link(&theirs, &data.profile.dir.join("something"));
    fs::create_dir_all(data.profile.worktrees_dir()).expect("folder");
    link(&theirs, &data.profile.worktrees_dir().join("linked"));
    let usage = all(&places(&data));
    assert_eq!(bytes(&usage, Kind::Logs), Some(3 * BLOCK));
    assert_eq!(bytes(&usage, Kind::Worktrees), None);
    assert!(bytes(&usage, Kind::Other).is_none_or(|other| other < BLOCK * 10));
}

#[cfg(unix)]
fn link(target: &Path, link: &Path) {
    std::os::unix::fs::symlink(target, link).expect("link");
}

#[cfg(windows)]
fn link(target: &Path, link: &Path) {
    let made = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .expect("mklink");
    assert!(made.status.success(), "{made:?}");
}

/// A copy as an update leaves it.
fn copy(profile: &Profile, version: u32, millis: i64) -> PathBuf {
    let path = profile
        .backups_dir()
        .join(format!("aura.db.v{version}-{millis}.bak"));
    let conn = rusqlite::Connection::open(&path).expect("copy");
    conn.execute_batch(&format!(
        "CREATE TABLE t (x); INSERT INTO t VALUES (zeroblob(100000)); PRAGMA user_version = {version};"
    ))
    .expect("fill");
    path
}

/// The button takes every copy but the newest good one, while Ghost has the database open.
#[test]
fn old_copies_go_and_the_newest_good_one_stays() {
    let data = data();
    let (store, _) = Store::open(&data.profile).expect("store");
    let old = copy(&data.profile, 24, 100);
    let older = copy(&data.profile, 23, 50);
    let newest = copy(&data.profile, 25, 200);
    let cut_off = data.profile.backups_dir().join("aura.db.v26-300.bak");
    fs::write(&cut_off, b"not a database at all, only named like one").expect("write");
    let damaged = data.profile.backups_dir().join("aura.db.corrupt-400");
    write(&damaged, 1);
    let sizes: u64 = [&old, &older, &cut_off]
        .iter()
        .map(|path| fs::metadata(path).expect("size").len())
        .sum();
    let before = all(&places(&data)).copies;
    assert_eq!(
        before,
        Copies {
            count: 3,
            old: 3,
            old_bytes: sizes
        }
    );
    let gone = remove_old_copies(&data.root).expect("removed");
    assert_eq!(
        gone,
        Copies {
            count: 1,
            old: 3,
            old_bytes: sizes
        }
    );
    assert!(newest.exists() && damaged.exists());
    assert!(!old.exists() && !older.exists() && !cut_off.exists());
    let again = remove_old_copies(&data.root).expect("nothing to do");
    assert_eq!((again.count, again.old, again.old_bytes), (1, 0, 0));
    assert!(newest.exists());
    drop(store);
}

/// Without a good copy nothing goes: what looks broken may be all there is.
#[test]
fn without_a_good_copy_nothing_goes() {
    let data = data();
    let broken = data.profile.backups_dir().join("aura.db.v24-100.bak");
    fs::write(&broken, b"cut off").expect("write");
    assert_eq!(
        remove_old_copies(&data.root).expect("nothing"),
        Copies::default()
    );
    assert!(broken.exists());
}
