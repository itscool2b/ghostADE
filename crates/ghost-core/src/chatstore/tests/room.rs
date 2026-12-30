//! How large the chats are, and making the database's file smaller, through a store as Ghost runs
//! it.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use super::*;
use crate::chatstore::weight::{HeavyChat, Weight};
use crate::onboarding::GeneralPreferences;
use crate::store::{NotShrunk, Shrinking, Shrunk};
use crate::time::now_millis;

const DAY: i64 = 86_400_000;

fn chat(conn: &Connection, id: &str, days_ago: i64) {
    let used = now_millis() - days_ago * DAY - 1000;
    conn.execute(
        "INSERT OR IGNORE INTO projects (id, name, created_at, updated_at, device_id) \
         VALUES ('p', 'p', 1, 1, 'dev')",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO chats (id, project_id, created_at, updated_at, device_id) \
         VALUES (?1, 'p', ?2, ?2, 'dev')",
        params![id, used],
    )
    .expect("chat");
}

/// `count` messages of a kind, of so many bytes each.
fn messages(conn: &Connection, chat: &str, kind: &str, count: usize, bytes: usize) {
    let from: i64 = conn
        .query_row(
            "SELECT coalesce(max(seq)+1,0) FROM events WHERE chat_id=?1",
            [chat],
            |row| row.get(0),
        )
        .expect("seq");
    let tx = conn.unchecked_transaction().expect("begin");
    let payload = "x".repeat(bytes);
    for at in 0..count {
        let seq = from + i64::try_from(at).expect("seq");
        tx.execute(
            "INSERT INTO events (id, chat_id, seq, kind, payload, created_at, device_id) \
             VALUES (?1, ?2, ?3, ?4, ?5, 1, 'dev')",
            params![format!("{chat}-{seq}"), chat, seq, kind, payload],
        )
        .expect("message");
    }
    tx.commit().expect("commit");
}

fn filled(fill: impl FnOnce(&Connection)) -> Fixture {
    start_in(
        tempfile::tempdir().expect("tempdir"),
        WriterConfig::STANDARD,
        |store| fill(store.conn()),
    )
}

async fn weigh(fixture: &Fixture, preferences: &GeneralPreferences) -> Vec<Weight> {
    let mut told = Vec::new();
    fixture
        .store
        .weigh(preferences, |weight| {
            told.push(weight);
            true
        })
        .await
        .expect("weighed");
    told
}

fn heavy(chat_id: &str, bytes: u64) -> HeavyChat {
    HeavyChat {
        chat_id: chat_id.into(),
        bytes,
    }
}

#[tokio::test]
async fn the_chats_are_added_up_by_who_wrote_and_how_old_they_are() {
    let fixture = filled(|conn| {
        chat(conn, "new", 0);
        messages(conn, "new", "message", 10, 100);
        messages(conn, "new", "tool_call", 3, 1000);
        messages(conn, "new", "tool_update", 2, 5000);
        chat(conn, "old", 31);
        messages(conn, "old", "tool_update", 5000, 20);
        messages(conn, "old", "user_message", 1, 7);
        // Not quite old enough.
        chat(conn, "last-month", 29);
        messages(conn, "last-month", "tool_update", 1, 11);
        // What is left of a deleted one counts nowhere.
        chat(conn, "deleted", 90);
        messages(conn, "deleted", "tool_update", 1, 1_000_000);
        conn.execute("UPDATE chats SET deleted=1 WHERE id='deleted'", [])
            .expect("delete");
        chat(conn, "empty", 5);
    });
    let told = weigh(&fixture, &GeneralPreferences::default()).await;
    let last = told.last().expect("told");
    assert_eq!((last.read, last.done), (100, true));
    assert_eq!(last.written, 1000 + 7);
    assert_eq!(last.tools, 3000 + 10_000 + 100_000 + 11);
    assert_eq!(last.old_tools, 100_000);
    assert_eq!(last.old_days, 30);
    assert_eq!(
        last.largest,
        [
            heavy("old", 100_007),
            heavy("new", 14_000),
            heavy("last-month", 11)
        ]
    );
    assert!(
        told[..told.len() - 1]
            .iter()
            .all(|weight| !weight.done && weight.read < 100),
        "it is done once"
    );
    assert!(fixture.store.shutdown(Duration::from_secs(20)).await);
}

#[tokio::test]
async fn it_says_what_deleting_archived_chats_would_take() {
    let archived = |conn: &Connection, id: &str, days: i64, by_ghost: bool| {
        chat(conn, id, days);
        messages(conn, id, "tool_update", 1, 1000);
        let at = now_millis() - days * DAY - 1000;
        conn.execute(
            "UPDATE chats SET archived=1, auto_archived_at=?2 WHERE id=?1",
            params![id, by_ghost.then_some(at)],
        )
        .expect("archive");
    };
    let fixture = filled(|conn| {
        archived(conn, "a", 100, true);
        archived(conn, "b", 40, true);
        archived(conn, "c", 20, true);
        // One the person archived is never deleted by itself.
        archived(conn, "d", 100, false);
        chat(conn, "e", 100);
        messages(conn, "e", "tool_update", 1, 1000);
    });
    let after = async |archive: u16, delete: u16| {
        let preferences = GeneralPreferences {
            auto_archive_days: archive,
            auto_delete_days: delete,
            ..GeneralPreferences::default()
        };
        let told = weigh(&fixture, &preferences).await;
        let archiving = told.last().expect("told").archiving;
        assert_eq!(
            (archiving.archive_days, archiving.delete_days),
            (archive, delete)
        );
        (archiving.chats, archiving.bytes)
    };
    // It never deletes: then what thirty days would do.
    assert_eq!(after(10, 0).await, (2, 2000));
    assert_eq!(after(10, 60).await, (1, 1000));
    assert_eq!(after(0, 14).await, (3, 3000));
    assert!(fixture.store.shutdown(Duration::from_secs(20)).await);
}

#[tokio::test]
async fn it_ends_when_nobody_listens_and_names_ten_chats() {
    let fixture = filled(|conn| {
        for at in 0..12 {
            let id = format!("chat-{at:02}");
            chat(conn, &id, 0);
            messages(conn, &id, "message", 1, 100 + at);
        }
    });
    let told = weigh(&fixture, &GeneralPreferences::default()).await;
    let largest: Vec<&str> = told
        .last()
        .expect("told")
        .largest
        .iter()
        .map(|chat| chat.chat_id.as_str())
        .collect();
    assert_eq!(largest.len(), 10);
    assert_eq!((largest[0], largest[9]), ("chat-11", "chat-02"));
    let mut times = 0;
    fixture
        .store
        .weigh(&GeneralPreferences::default(), |_| {
            times += 1;
            false
        })
        .await
        .expect("ended");
    assert_eq!(times, 1);
    assert!(fixture.store.shutdown(Duration::from_secs(20)).await);
}

/// A database half of which is empty.
fn half_empty() -> Fixture {
    filled(|conn| {
        for id in ["kept", "gone"] {
            chat(conn, id, 0);
            // Make the chat payload dominate the fixed schema and indexes as they grow.
            messages(conn, id, "tool_update", 400, 6000);
        }
        conn.execute("DELETE FROM events WHERE chat_id='gone'", [])
            .expect("delete");
    })
}

async fn shrink(
    store: &ChatStore,
    tell: impl Fn(Shrinking) + Send + Sync + 'static,
) -> Result<Shrunk, NotShrunk> {
    store
        .shrink(Arc::default(), Arc::new(tell), || Ok(()))
        .await
}

/// Saves something on the writer's own connection, and waits until it is saved.
fn save_now(store: &ChatStore, id: String) {
    let (saved, done) = std::sync::mpsc::channel();
    store.with_store(move |store| {
        chat(store.conn(), &id, 0);
        saved.send(()).expect("sent");
    });
    done.recv_timeout(Duration::from_secs(20)).expect("saved");
}

async fn ids(store: &ChatStore) -> Vec<String> {
    let mut ids: Vec<String> = store
        .chats()
        .await
        .expect("chats")
        .into_iter()
        .map(|chat| chat.id)
        .collect();
    ids.sort();
    ids
}

#[tokio::test]
async fn the_store_goes_on_in_the_smaller_file() {
    let fixture = half_empty();
    let store = &fixture.store;
    let Shrunk { before, after } = shrink(store, |_| {}).await.expect("shrunk");
    assert!(after < before * 2 / 3, "{after} of {before}");
    assert_eq!(store.fullness().await.expect("fullness").empty, 0);
    let chat = new_chat(store).await;
    send(
        store,
        Op::AppendEvents {
            chat_id: chat.id.clone(),
            rows: vec![notice(0, "after it")],
        },
    )
    .await;
    assert_eq!(page_seqs(&page(store, &chat.id, 9).await), [0]);
    let kept: i64 = store
        .beside("Couldn't count", |conn| {
            conn.query_row(
                "SELECT count(*) FROM events WHERE chat_id='kept'",
                [],
                |row| row.get(0),
            )
        })
        .await
        .expect("count");
    assert_eq!(kept, 400);
    assert_eq!(store.status().borrow().state, StorageState::Ok);
    assert!(store.shutdown(Duration::from_secs(20)).await);
    let (_, info) = Store::open(&fixture.profile).expect("open");
    assert!(!info.unclean_shutdown);
    assert!(dead_letters(&fixture.profile).is_empty());
}

/// Ghost keeps something for itself now and then: that only makes it begin again.
#[tokio::test]
async fn it_begins_again_when_something_was_saved_meanwhile() {
    let fixture = half_empty();
    let store = &fixture.store;
    let tries = Arc::new(AtomicUsize::new(0));
    let tell = {
        let (store, tries) = (Arc::downgrade(store), Arc::clone(&tries));
        move |how_far: Shrinking| {
            if how_far == Shrinking::Checking && tries.fetch_add(1, Ordering::Relaxed) == 0 {
                save_now(&store.upgrade().expect("store"), "meanwhile".into());
            }
        }
    };
    shrink(store, tell).await.expect("shrunk");
    assert_eq!(tries.load(Ordering::Relaxed), 2);
    assert_eq!(ids(store).await, ["gone", "kept", "meanwhile"]);
    assert!(store.shutdown(Duration::from_secs(20)).await);
}

#[tokio::test]
async fn it_gives_up_when_something_is_saved_all_the_time() {
    let fixture = half_empty();
    let store = &fixture.store;
    let tries = Arc::new(AtomicUsize::new(0));
    let tell = {
        let (store, tries) = (Arc::downgrade(store), Arc::clone(&tries));
        move |how_far: Shrinking| {
            if how_far == Shrinking::Checking {
                let at = tries.fetch_add(1, Ordering::Relaxed);
                save_now(&store.upgrade().expect("store"), format!("saved-{at}"));
            }
        }
    };
    let before = store.fullness().await.expect("fullness").bytes;
    assert_eq!(shrink(store, tell).await, Err(NotShrunk::Changed));
    assert_eq!(tries.load(Ordering::Relaxed), 3);
    assert_eq!(
        ids(store).await,
        ["gone", "kept", "saved-0", "saved-1", "saved-2"]
    );
    assert!(store.fullness().await.expect("fullness").bytes >= before);
    assert!(store.shutdown(Duration::from_secs(20)).await);
}

#[tokio::test]
async fn it_asks_before_every_try_whether_it_may() {
    let fixture = half_empty();
    let store = &fixture.store;
    let asked = AtomicUsize::new(0);
    let tell = {
        let store = Arc::downgrade(store);
        move |how_far: Shrinking| {
            if how_far == Shrinking::Checking {
                save_now(&store.upgrade().expect("store"), "an agent".into());
            }
        }
    };
    let refused = store
        .shrink(Arc::default(), Arc::new(tell), || {
            if asked.fetch_add(1, Ordering::Relaxed) == 0 {
                Ok(())
            } else {
                Err(NotShrunk::Busy("An agent works.".into()))
            }
        })
        .await;
    assert_eq!(refused, Err(NotShrunk::Busy("An agent works.".into())));
    assert!(store.shutdown(Duration::from_secs(20)).await);
}

#[tokio::test]
async fn one_at_a_time_and_stop_ends_it() {
    let fixture = half_empty();
    let store = &fixture.store;
    let stop = Arc::new(AtomicBool::new(false));
    let (began, mut runs) = tokio::sync::mpsc::unbounded_channel();
    let (go_on, wait) = std::sync::mpsc::channel::<()>();
    let wait = Mutex::new(wait);
    let tell = move |how_far: Shrinking| {
        if how_far == Shrinking::Checking {
            let _ = began.send(());
            let _ = wait
                .lock()
                .expect("wait")
                .recv_timeout(Duration::from_secs(20));
        }
    };
    let first = tokio::spawn({
        let (store, stop) = (Arc::clone(store), Arc::clone(&stop));
        async move { store.shrink(stop, Arc::new(tell), || Ok(())).await }
    });
    runs.recv().await.expect("it runs");
    assert_eq!(shrink(store, |_| {}).await, Err(NotShrunk::Underway));
    stop.store(true, Ordering::Relaxed);
    go_on.send(()).expect("sent");
    assert_eq!(first.await.expect("task"), Err(NotShrunk::Stopped));
    // Another one may begin then.
    shrink(store, |_| {}).await.expect("shrunk");
    assert!(store.shutdown(Duration::from_secs(20)).await);
}

#[tokio::test]
async fn what_deleted_chats_left_goes_first() {
    let fixture = half_empty();
    let store = &fixture.store;
    on_store(store, |conn| {
        conn.execute("UPDATE chats SET deleted=1 WHERE id='kept'", [])
            .expect("delete");
    })
    .await;
    assert_eq!(shrink(store, |_| {}).await, Err(NotShrunk::Clearing));
    assert!(store.shutdown(Duration::from_secs(20)).await);
}

/// Nothing that reads beside the writer is torn from its file: a read that goes on for long keeps
/// it from happening, and the store works on.
#[tokio::test]
async fn a_long_read_keeps_the_file() {
    let fixture = half_empty();
    let store = &fixture.store;
    let reading = store
        .shared
        .readers
        .open(&fixture.profile.db_path())
        .expect("reader");
    let refused = shrink(store, |_| {}).await.expect_err("a read goes on");
    assert_eq!(
        refused.to_string(),
        "Ghost was still reading in the chats. Try again in a moment. Nothing was changed."
    );
    drop(reading);
    new_chat(store).await;
    shrink(store, |_| {}).await.expect("shrunk");
    assert!(store.shutdown(Duration::from_secs(20)).await);
}

/// Quitting never waits for it, and leaves a whole database that was closed as it should be.
#[tokio::test]
async fn closing_ends_it() {
    let fixture = half_empty();
    let store = &fixture.store;
    let (began, mut runs) = tokio::sync::mpsc::unbounded_channel();
    let tell = {
        let shared = Arc::clone(&store.shared);
        move |how_far: Shrinking| {
            if matches!(how_far, Shrinking::Writing { bytes: 0, .. }) {
                let _ = began.send(());
                let until = Instant::now() + Duration::from_secs(20);
                while !shared.readers.is_closing() && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(1));
                }
            }
        }
    };
    let under_way = tokio::spawn({
        let store = Arc::clone(store);
        async move { shrink(&store, tell).await }
    });
    runs.recv().await.expect("it runs");
    assert!(store.shutdown(Duration::from_secs(20)).await);
    let ended = under_way.await.expect("task").expect_err("it ended");
    assert!(
        matches!(ended, NotShrunk::Stopped | NotShrunk::Closing),
        "{ended:?}"
    );
    let folder = fixture.profile.db_path();
    let folder = folder.parent().expect("profile");
    let left: Vec<String> = std::fs::read_dir(folder)
        .expect("folder")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .filter(|name| name.starts_with("aura.db") && name != "aura.db" && name != "aura.db.lock")
        .collect();
    assert_eq!(left, Vec::<String>::new());
    let (_, info) = Store::open(&fixture.profile).expect("open");
    assert!(!info.unclean_shutdown);
}

/// A store that can't save does not begin to move its file.
#[tokio::test]
async fn a_damaged_store_keeps_its_file() {
    let fixture = half_empty();
    let store = &fixture.store;
    crate::store::check_integrity(&fixture.profile.db_path()).expect("whole");
    let marked = std::fs::write(
        fixture.profile.db_path().with_file_name("aura.db.damaged"),
        "{}",
    );
    marked.expect("mark");
    let refused = shrink(store, |_| {})
        .await
        .expect_err("it waits for its repair");
    assert!(refused.to_string().contains("Restart Ghost"), "{refused}");
    assert!(store.shutdown(Duration::from_secs(20)).await);
}
