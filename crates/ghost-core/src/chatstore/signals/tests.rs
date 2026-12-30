//! The boxes of the linked bots: each event once, taken once, folded whole, read on from a number
//! that never comes back, and gone with the link or the chat.

use ghost_protocol::GhostEvent;

use super::*;
use crate::chatstore::retention::{Action, Candidate, apply};
use crate::chatstore::test_support::{TestDb, event_row};

const DAY: i64 = 24 * 60 * 60_000;

fn new(bot: &str, mark: &str, at: i64) -> NewSignal {
    NewSignal {
        bot: bot.into(),
        mark: mark.into(),
        event: "finished".into(),
        at,
        title: "Fix login".into(),
        words: format!("words of {mark}"),
        line: format!("line of {mark}"),
        next_at: Some(at),
        ..NewSignal::default()
    }
}

fn run(db: &TestDb, command: Command) -> Reply {
    execute(db.conn(), command).expect("a command")
}

fn put(db: &TestDb, signals: Vec<NewSignal>) -> Vec<Signal> {
    match run(
        db,
        Command::Put {
            signals,
            knows: Vec::new(),
        },
    ) {
        Reply::Signals(new) => new,
        other => panic!("{other:?}"),
    }
}

fn waiting(db: &TestDb, bot: &str) -> Vec<Signal> {
    match run(db, Command::Waiting { bot: bot.into() }) {
        Reply::Signals(waiting) => waiting,
        other => panic!("{other:?}"),
    }
}

fn since(db: &TestDb, bot: &str, after: i64, most: usize) -> Vec<Signal> {
    let command = Command::Since {
        bot: bot.into(),
        after,
        most,
    };
    match run(db, command) {
        Reply::Signals(since) => since,
        other => panic!("{other:?}"),
    }
}

fn known(db: &TestDb, bot: &str) -> Vec<(String, i64, i64)> {
    match run(db, Command::Known { bot: bot.into() }) {
        Reply::Known(known) => known
            .into_iter()
            .map(|one| (one.chat, one.seq, one.seen))
            .collect(),
        other => panic!("{other:?}"),
    }
}

fn marks(signals: &[Signal]) -> Vec<&str> {
    signals.iter().map(|one| one.mark.as_str()).collect()
}

fn take(db: &TestDb, bot: &str, id: i64, at: i64) {
    let changes = vec![SignalChange::Taken {
        id,
        at,
        how: "told",
    }];
    let command = Command::Change {
        bot: bot.into(),
        changes,
    };
    assert_eq!(run(db, command), Reply::Done);
}

#[test]
fn one_event_is_one_signal_of_a_link_however_often_it_is_put() {
    let db = TestDb::new();
    let first = put(&db, vec![new("grok", "a", 1), new("grok", "a", 2)]);
    assert_eq!(marks(&first), ["a"]);
    assert_eq!(first[0].at, 1, "the first to see it");
    assert!(put(&db, vec![new("grok", "a", 3)]).is_empty());
    // Another link hears of the same event itself.
    assert_eq!(marks(&put(&db, vec![new("hermes", "a", 3)])), ["a"]);
    // Taken, it is still the same event.
    take(&db, "grok", first[0].id, 5);
    assert!(put(&db, vec![new("grok", "a", 6)]).is_empty());
    assert!(waiting(&db, "grok").is_empty());
}

#[test]
fn a_signal_reads_back_as_it_was_put() {
    let db = TestDb::new();
    let chat = db.chat("app");
    let one = NewSignal {
        chat: Some(chat.clone()),
        seq: Some(41),
        counts: [("finished".to_owned(), 12), ("asking".to_owned(), 1)].into(),
        next_at: None,
        ..new("grok", "a", 7)
    };
    let kept = put(&db, vec![one.clone()]).remove(0);
    assert_eq!(
        kept,
        Signal {
            id: kept.id,
            bot: one.bot,
            mark: one.mark,
            event: one.event,
            at: one.at,
            chat: Some(chat),
            seq: Some(41),
            title: one.title,
            words: one.words,
            line: one.line,
            counts: one.counts,
            tries: 0,
            next_at: None,
            taken: None,
        }
    );
    assert_eq!(waiting(&db, "grok"), [kept]);
}

#[test]
fn what_is_taken_waits_no_more_and_stays_taken_as_it_was() {
    let db = TestDb::new();
    let ids: Vec<i64> = put(&db, vec![new("grok", "a", 1), new("grok", "b", 2)])
        .iter()
        .map(|one| one.id)
        .collect();
    run(
        &db,
        Command::Change {
            bot: "grok".into(),
            changes: vec![
                SignalChange::Tried {
                    id: ids[0],
                    tries: 3,
                    next_at: Some(99),
                },
                SignalChange::Taken {
                    id: ids[1],
                    at: 9,
                    how: "looked",
                },
            ],
        },
    );
    let left = waiting(&db, "grok");
    assert_eq!(marks(&left), ["a"]);
    assert_eq!((left[0].tries, left[0].next_at), (3, Some(99)));
    // The answer to an old try, or another link's hand, moves nothing that is over.
    take(&db, "grok", ids[1], 50);
    take(&db, "hermes", ids[0], 50);
    let all = since(&db, "grok", 0, 10);
    assert_eq!(
        all[1].taken,
        Some(SignalTaken {
            at: 9,
            how: "looked".into()
        })
    );
    assert_eq!(all[0].taken, None);
}

#[test]
fn a_fold_takes_the_place_of_what_it_stands_for_in_one_step() {
    let db = TestDb::new();
    let ids: Vec<i64> = put(
        &db,
        (0..4).map(|n| new("grok", &format!("{n}"), n)).collect(),
    )
    .iter()
    .map(|one| one.id)
    .collect();
    let one = NewSignal {
        counts: [("finished".to_owned(), 3)].into(),
        ..new("grok", "fold", 9)
    };
    let folded = match run(
        &db,
        Command::Fold {
            ids: ids[..3].to_vec(),
            one,
        },
    ) {
        Reply::Signals(new) => new,
        other => panic!("{other:?}"),
    };
    assert_eq!(marks(&folded), ["fold"]);
    assert_eq!(marks(&waiting(&db, "grok")), ["3", "fold"]);
    assert_eq!(
        since(&db, "grok", 0, 10)
            .iter()
            .filter(|one| one
                .taken
                .as_ref()
                .is_some_and(|taken| taken.how == "folded"))
            .count(),
        3
    );
}

#[test]
fn whoever_reads_on_from_a_number_misses_nothing_when_the_newest_goes() {
    let db = TestDb::new();
    let first = put(&db, vec![new("grok", "a", 1)]).remove(0);
    take(&db, "grok", first.id, 2);
    // The newest row of the table goes: its number must not come back for the next one.
    run(
        &db,
        Command::Tidy {
            bots: vec!["grok".into()],
            before: 3,
        },
    );
    assert!(since(&db, "grok", 0, 10).is_empty());
    let next = put(&db, vec![new("grok", "b", 4)]).remove(0);
    assert!(next.id > first.id, "{} after {}", next.id, first.id);
    assert_eq!(marks(&since(&db, "grok", first.id, 10)), ["b"]);
}

#[test]
fn signals_are_read_on_a_page_at_a_time_and_only_the_link_s_own() {
    let db = TestDb::new();
    put(
        &db,
        (0..5).map(|n| new("grok", &format!("{n}"), n)).collect(),
    );
    put(&db, vec![new("hermes", "other", 1)]);
    let page = since(&db, "grok", 0, 2);
    assert_eq!(marks(&page), ["0", "1"]);
    let page = since(&db, "grok", page[1].id, 10);
    assert_eq!(marks(&page), ["2", "3", "4"]);
    assert_eq!(marks(&waiting(&db, "hermes")), ["other"]);
}

#[test]
fn what_a_link_knows_of_a_chat_only_grows_until_it_begins_anew() {
    let db = TestDb::new();
    let chat = db.chat("app");
    let knows = |seq: i64, seen: i64| Knows {
        bot: "grok".into(),
        chat: chat.clone(),
        seq,
        seen,
    };
    let put = |knows: Knows| {
        run(
            &db,
            Command::Put {
                signals: Vec::new(),
                knows: vec![knows],
            },
        )
    };
    put(knows(10, 11));
    // A slow reading that ends late takes nothing back.
    put(knows(7, 8));
    assert_eq!(known(&db, "grok"), [(chat.clone(), 10, 11)]);
    run(&db, Command::Begin { knows: knows(3, 4) });
    assert_eq!(known(&db, "grok"), [(chat.clone(), 3, 4)]);
    // Nothing is kept of a chat this workspace does not have.
    let made_up = Knows {
        chat: "no such chat".into(),
        ..knows(1, 1)
    };
    put(made_up.clone());
    run(&db, Command::Begin { knows: made_up });
    assert_eq!(known(&db, "grok").len(), 1);
}

#[test]
fn a_link_is_not_told_of_a_row_it_knows() {
    let db = TestDb::new();
    let chat = db.chat("app");
    let about = |mark: &str, seq: Option<i64>| NewSignal {
        chat: Some(chat.clone()),
        seq,
        ..new("grok", mark, 1)
    };
    let knows = Knows {
        bot: "grok".into(),
        chat: chat.clone(),
        seq: 10,
        seen: 12,
    };
    // What a put says the link knows is known after its own signals.
    let command = Command::Put {
        signals: vec![about("ten", Some(10))],
        knows: vec![knows],
    };
    assert!(matches!(run(&db, command), Reply::Signals(new) if new.len() == 1));
    // Two looks at once, the slower one with what the bot has read itself meanwhile.
    let new = put(
        &db,
        vec![
            about("nine", Some(9)),
            about("ten again", Some(10)),
            about("eleven", Some(11)),
            about("no row", None),
        ],
    );
    assert_eq!(marks(&new), ["eleven", "no row"]);
    // Another link does not know it.
    let other = NewSignal {
        bot: "hermes".into(),
        ..about("nine", Some(9))
    };
    assert_eq!(marks(&put(&db, vec![other])), ["nine"]);
}

#[test]
fn a_chat_with_rows_after_the_last_look_is_looked_at_again() {
    let db = TestDb::new();
    let (moved, still, empty) = (db.chat("app"), db.chat("web"), db.chat("site"));
    let said = GhostEvent::MessageDelta {
        message_id: "m".into(),
        text: "hi".into(),
    };
    for chat in [&moved, &still] {
        db.append(
            chat,
            &[event_row(0, None, &said), event_row(1, None, &said)],
        );
    }
    let look = |chat: &str, seen: i64| Knows {
        bot: "grok".into(),
        chat: chat.to_owned(),
        seq: -1,
        seen,
    };
    run(
        &db,
        Command::Put {
            signals: Vec::new(),
            knows: vec![look(&moved, 0), look(&still, 1), look(&empty, -1)],
        },
    );
    let unseen = |bot: &str| match run(&db, Command::Unseen { bot: bot.into() }) {
        Reply::Chats(chats) => chats,
        other => panic!("{other:?}"),
    };
    assert_eq!(unseen("grok"), [moved.as_str()]);
    assert!(unseen("hermes").is_empty());
    // A chat this link just began to follow has everything ahead of it.
    run(
        &db,
        Command::Begin {
            knows: look(&still, -1),
        },
    );
    assert_eq!(unseen("grok").len(), 2);
}

#[test]
fn a_mark_s_beginning_is_counted_for_a_chat_whoever_it_was_put_for() {
    let db = TestDb::new();
    let (chat, other) = (db.chat("app"), db.chat("web"));
    let about = |bot: &str, mark: &str, chat: &str| NewSignal {
        chat: Some(chat.to_owned()),
        ..new(bot, mark, 1)
    };
    put(
        &db,
        vec![
            about("grok", "question:20261230:1", &chat),
            about("hermes", "question:20261230:2", &chat),
            about("grok", "question:20261229:1", &chat),
            about("grok", "question:20261230:3", &other),
        ],
    );
    let count = |mark: &str| match run(
        &db,
        Command::Count {
            chat: chat.clone(),
            mark: mark.into(),
        },
    ) {
        Reply::Count(count) => count,
        other => panic!("{other:?}"),
    };
    assert_eq!(count("question:20261230:"), 2);
    assert_eq!(count("question:20261229:"), 1);
    // The beginning is words, not a pattern.
    assert_eq!(count("question:%"), 0);
}

#[test]
fn everything_goes_with_the_link() {
    let db = TestDb::new();
    let chat = db.chat("app");
    for bot in ["grok", "hermes", "muse"] {
        run(
            &db,
            Command::Put {
                signals: vec![new(bot, "a", 1)],
                knows: vec![Knows {
                    bot: bot.into(),
                    chat: chat.clone(),
                    seq: 1,
                    seen: 1,
                }],
            },
        );
    }
    run(&db, Command::Forget { bot: "grok".into() });
    assert!(waiting(&db, "grok").is_empty() && known(&db, "grok").is_empty());
    // One that went while Ghost could not write is found later.
    run(
        &db,
        Command::Tidy {
            bots: vec!["hermes".into()],
            before: 0,
        },
    );
    assert_eq!(marks(&waiting(&db, "hermes")), ["a"]);
    assert_eq!(known(&db, "hermes").len(), 1);
    assert!(waiting(&db, "muse").is_empty() && known(&db, "muse").is_empty());
}

#[test]
fn only_what_was_taken_long_ago_is_let_go() {
    let db = TestDb::new();
    let ids: Vec<i64> = put(
        &db,
        vec![
            new("grok", "old and waiting", 1),
            new("grok", "old and taken", 1),
            new("grok", "new and taken", 8 * DAY),
        ],
    )
    .iter()
    .map(|one| one.id)
    .collect();
    take(&db, "grok", ids[1], 2);
    take(&db, "grok", ids[2], 9 * DAY);
    run(
        &db,
        Command::Tidy {
            bots: vec!["grok".into()],
            before: 3 * DAY,
        },
    );
    assert_eq!(
        marks(&since(&db, "grok", 0, 10)),
        ["old and waiting", "new and taken"]
    );
}

#[test]
fn a_chat_deleted_for_good_takes_what_was_said_of_it_along() {
    let db = TestDb::new();
    let (chat, kept) = (db.chat("app"), db.chat("web"));
    let about = |chat: &str| NewSignal {
        chat: Some(chat.to_owned()),
        ..new("grok", chat, 1)
    };
    let knows = |chat: &str| Knows {
        bot: "grok".into(),
        chat: chat.to_owned(),
        seq: 1,
        seen: 1,
    };
    run(
        &db,
        Command::Put {
            signals: vec![about(&chat), about(&kept)],
            knows: vec![knows(&chat), knows(&kept)],
        },
    );
    db.conn()
        .execute("UPDATE chats SET archived=1 WHERE id=?1", [&chat])
        .unwrap();
    let gone = Candidate {
        id: chat,
        updated_at: 1,
        action: Action::Manual,
    };
    assert!(apply(db.conn(), "dev", 2, &gone, None).unwrap());
    assert_eq!(marks(&waiting(&db, "grok")), [kept.as_str()]);
    assert_eq!(known(&db, "grok"), [(kept, 1, 1)]);
}

#[test]
fn a_box_of_thousands_is_read_by_its_index() {
    let db = TestDb::new();
    db.conn().execute_batch("BEGIN").unwrap();
    for bot in 0..20 {
        put(
            &db,
            (0..500)
                .map(|n| new(&format!("bot {bot}"), &format!("{n}"), n))
                .collect(),
        );
    }
    db.conn().execute_batch("COMMIT").unwrap();
    assert_eq!(waiting(&db, "bot 7").len(), 500);
    let plan: Vec<String> = db
        .conn()
        .prepare(
            "EXPLAIN QUERY PLAN SELECT id FROM bot_signals \
             WHERE bot='bot 7' AND taken_at IS NULL ORDER BY id",
        )
        .unwrap()
        .query_map([], |row| row.get(3))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert!(
        plan.iter().any(|step| step.contains("bot_signals_waiting"))
            && !plan.iter().any(|step| step.contains("TEMP B-TREE")),
        "{plan:?}"
    );
}
