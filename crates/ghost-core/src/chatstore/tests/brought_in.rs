//! Chats brought in through a store as Ghost runs it: the passes make them readable and findable,
//! and the writer is never long about one.

use std::time::Instant;

use super::*;
use crate::chatstore::import::{Brought, Chat, Command, Place, Said};

fn brought(session: String, turns: Vec<Said>) -> Command {
    let folder = PathBuf::from("/work/app");
    Command::Bring(Box::new(Chat::new(Brought {
        agent: "claude".into(),
        session,
        place: Place {
            project: folder.clone(),
            folder,
        },
        title: None,
        turns,
        notice: "Brought in.".into(),
        visit: "visit".into(),
        at: 9_000,
    })))
}

fn said(prompt: String, answer: String) -> Said {
    Said {
        prompt,
        answer,
        started_at: 1_000,
        ended_at: 2_000,
        edits: vec![(1_500, 3)],
    }
}

#[tokio::test]
async fn what_was_said_is_found_once_the_passes_took_it() {
    let fixture = start(WriterConfig {
        background: true,
        settle_after: Duration::ZERO,
        ..WriterConfig::STANDARD
    });
    let store = &fixture.store;
    for chat in 0..12 {
        let turns = (0..5)
            .map(|turn| {
                said(
                    format!("about marmalade {chat} {turn}"),
                    format!("quince {chat} {turn}"),
                )
            })
            .collect();
        assert!(
            store
                .chat_import(brought(format!("s{chat}"), turns))
                .await
                .expect("brought in")
        );
    }
    let waiting = async || {
        on_store(store, |conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM turns WHERE compacted_at IS NULL",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("turns")
        })
        .await
    };
    let deadline = Instant::now() + Duration::from_secs(20);
    while waiting().await > 0 {
        assert!(Instant::now() < deadline, "never merged");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    for word in ["marmalade", "quince"] {
        let found = store.search(word.into(), false).await.expect("search");
        assert_eq!(found.chats.len(), 12, "{word}");
    }
    assert!(store.shutdown(Duration::from_secs(10)).await);
}

/// `cargo test -p ghost-core --lib -- --ignored --nocapture the_writers_time`: how long the writer
/// is about one chat, by what it holds.
#[tokio::test]
#[ignore = "measures"]
async fn the_writers_time_for_a_chat_in_numbers() {
    let fixture = start(WriterConfig {
        background: true,
        settle_after: Duration::ZERO,
        ..WriterConfig::STANDARD
    });
    let store = &fixture.store;
    for (turns, bytes) in [
        (10, 1_000),
        (170, 2_400),
        (1_000, 2_000),
        (4_000, 2_000),
        (10_000, 800),
        (8, 1 << 20),
    ] {
        let words = "a word or two ".repeat(bytes / 14 + 1);
        let chat = (0..turns)
            .map(|turn| said(format!("question {turn}"), words.clone()))
            .collect();
        let started = Instant::now();
        let command = brought(format!("{turns} {bytes}"), chat);
        let made = started.elapsed();
        let started = Instant::now();
        store.chat_import(command).await.expect("brought in");
        println!(
            "{turns} turns of {bytes} bytes: made in {} ms, saved in {} ms",
            made.as_millis(),
            started.elapsed().as_millis()
        );
    }
    assert!(store.shutdown(Duration::from_secs(60)).await);
}
