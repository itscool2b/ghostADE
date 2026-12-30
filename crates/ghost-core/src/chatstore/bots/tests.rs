//! The books of the linked bots: kept, folded, cut, given back, and gone with their link.

use super::*;
use crate::chatstore::QueuedRow;
use crate::chatstore::rows;
use crate::chatstore::test_support::TestDb;

const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;

fn act(bot: &str, at: i64, what: &str) -> BotAct {
    BotAct {
        bot: bot.into(),
        at,
        tool: "read".into(),
        what: what.into(),
        chat: None,
        ok: true,
        detail: None,
    }
}

fn note(db: &TestDb, act: BotAct) {
    note_keeping(db, act, 100);
}

fn note_keeping(db: &TestDb, act: BotAct, keep: usize) {
    let command = Command::Note {
        act,
        fold_ms: 10 * MINUTE,
        keep,
    };
    assert_eq!(execute(db.conn(), command).unwrap(), Reply::Done);
}

fn log(db: &TestDb, bot: &str, before: Option<i64>, limit: usize) -> RemoteBotLog {
    let command = Command::Acts {
        bot: bot.into(),
        before,
        limit,
    };
    match execute(db.conn(), command).unwrap() {
        Reply::Acts(log) => log,
        other => panic!("{other:?}"),
    }
}

fn said(log: &RemoteBotLog) -> Vec<(&str, u32)> {
    log.acts
        .iter()
        .map(|act| (act.what.as_str(), act.times))
        .collect()
}

#[test]
fn a_log_is_read_newest_first_a_page_at_a_time_and_each_link_has_its_own() {
    let db = TestDb::new();
    for n in 0..5 {
        note(&db, act("grok", n * DAY, &format!("did {n}")));
    }
    note(&db, act("muse", 1, "something else"));
    let first = log(&db, "grok", None, 2);
    assert_eq!(said(&first), [("did 4", 1), ("did 3", 1)]);
    assert!(first.more);
    let before = first.acts[1].id.parse().unwrap();
    let second = log(&db, "grok", Some(before), 2);
    assert_eq!(said(&second), [("did 2", 1), ("did 1", 1)]);
    let last = log(&db, "grok", Some(second.acts[1].id.parse().unwrap()), 2);
    assert_eq!(said(&last), [("did 0", 1)]);
    assert!(!last.more);
    assert_eq!(said(&log(&db, "muse", None, 2)), [("something else", 1)]);
    assert_eq!(log(&db, "nobody", None, 2), RemoteBotLog::default());
}

#[test]
fn the_same_again_soon_after_is_one_line_with_a_count() {
    let db = TestDb::new();
    for at in [0, MINUTE, 11 * MINUTE] {
        note(&db, act("grok", at, "Read a chat"));
    }
    // Each time was within ten minutes of the one before.
    let folded = log(&db, "grok", None, 9);
    assert_eq!(said(&folded), [("Read a chat", 3)]);
    assert_eq!(folded.acts[0].at, 11 * MINUTE);
    // Later than that, or after something else, it is a line of its own.
    note(&db, act("grok", 22 * MINUTE, "Read a chat"));
    note(&db, act("grok", 23 * MINUTE, "Looked at the chats"));
    note(&db, act("grok", 24 * MINUTE, "Read a chat"));
    // So is the same that did not work, and the same of another link in between is not.
    note(&db, act("muse", 24 * MINUTE, "Read a chat"));
    note(
        &db,
        BotAct {
            ok: false,
            detail: Some("The chat was not found".into()),
            ..act("grok", 25 * MINUTE, "Read a chat")
        },
    );
    let log = log(&db, "grok", None, 9);
    assert_eq!(
        said(&log),
        [
            ("Read a chat", 1),
            ("Read a chat", 1),
            ("Looked at the chats", 1),
            ("Read a chat", 1),
            ("Read a chat", 3),
        ]
    );
    assert!(!log.acts[0].ok);
    assert_eq!(
        log.acts[0].detail.as_deref(),
        Some("The chat was not found")
    );
}

/// A clock set back does not split a line, and never takes its time back.
#[test]
fn a_clock_that_goes_back_a_little_still_counts_on_the_same_line() {
    let db = TestDb::new();
    note(&db, act("grok", 10 * MINUTE, "Read a chat"));
    note(&db, act("grok", 9 * MINUTE, "Read a chat"));
    let log = log(&db, "grok", None, 9);
    assert_eq!(said(&log), [("Read a chat", 2)]);
    assert_eq!(log.acts[0].at, 10 * MINUTE);
}

#[test]
fn a_link_keeps_its_newest_lines_and_the_old_ones_go() {
    let db = TestDb::new();
    for n in 0..8 {
        note_keeping(&db, act("grok", n, &format!("did {n}")), 5);
        note_keeping(&db, act("muse", n, &format!("did {n}")), 100);
    }
    let kept = log(&db, "grok", None, 99);
    assert_eq!(kept.acts.len(), 5);
    assert_eq!(kept.acts[4].what, "did 3");
    assert_eq!(log(&db, "muse", None, 99).acts.len(), 8);
}

/// A chat is named only where it can be opened: whatever a bot gives as one is not written down.
#[test]
fn a_line_names_a_chat_only_while_there_is_one() {
    let db = TestDb::new();
    let chat = db.chat("/a");
    let about = |chat: &str, what: &str| BotAct {
        chat: Some(chat.into()),
        ..act("grok", 1, what)
    };
    note(&db, about(&chat, "Read a chat"));
    note(&db, about("sk-made-up-by-the-bot", "Read a chat"));
    let named = |db: &TestDb| {
        log(db, "grok", None, 9)
            .acts
            .into_iter()
            .map(|act| act.chat)
            .collect::<Vec<_>>()
    };
    assert_eq!(named(&db), [None, Some(chat.clone())]);
    let written: i64 = db
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM bot_acts WHERE chat_id LIKE 'sk-%'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(written, 0);
    // Its project removed, and then the chat itself.
    db.conn()
        .execute("UPDATE projects SET deleted=1", [])
        .unwrap();
    assert_eq!(named(&db), [None, None]);
    db.conn()
        .execute("UPDATE projects SET deleted=0", [])
        .unwrap();
    db.conn().execute("UPDATE chats SET deleted=1", []).unwrap();
    assert_eq!(named(&db), [None, None]);
}

fn number(db: &TestDb, bot: &str, number: &str, asks: &str, at: i64) -> BotKnown {
    let command = Command::Number {
        call: BotNumber {
            bot: bot.into(),
            number: number.into(),
            asks: asks.into(),
            at,
        },
        kept_ms: DAY,
    };
    match execute(db.conn(), command).unwrap() {
        Reply::Known(known) => known,
        other => panic!("{other:?}"),
    }
}

fn answered(db: &TestDb, bot: &str, number: &str, answer: Option<&str>) {
    let command = Command::Answered {
        bot: bot.into(),
        number: number.into(),
        answer: answer.map(|text| BotAnswer {
            text: text.into(),
            error: false,
            chat: Some("c1".into()),
        }),
    };
    assert_eq!(execute(db.conn(), command).unwrap(), Reply::Done);
}

#[test]
fn a_number_is_answered_once_for_a_day_and_belongs_to_one_call_of_one_link() {
    let db = TestDb::new();
    assert_eq!(number(&db, "grok", "n1", "a", 0), BotKnown::New);
    // Ghost closed before the answer.
    assert_eq!(number(&db, "grok", "n1", "a", 1), BotKnown::Begun);
    answered(&db, "grok", "n1", Some("Started."));
    let first = BotKnown::Answered(BotAnswer {
        text: "Started.".into(),
        error: false,
        chat: Some("c1".into()),
    });
    assert_eq!(number(&db, "grok", "n1", "a", DAY), first);
    assert_eq!(number(&db, "grok", "n1", "b", DAY), BotKnown::Taken);
    // The same number of another link is another number.
    assert_eq!(number(&db, "muse", "n1", "a", 2), BotKnown::New);
    // A day later it is new again, whatever it asks.
    assert_eq!(number(&db, "grok", "n1", "b", DAY + 1), BotKnown::New);
    // Nothing came of the call: the number may be used again.
    answered(&db, "grok", "n1", None);
    assert_eq!(number(&db, "grok", "n1", "c", DAY + 2), BotKnown::New);
}

fn made_by(db: &TestDb, bot: &str) -> Vec<String> {
    let command = Command::MadeBy { bot: bot.into() };
    match execute(db.conn(), command).unwrap() {
        Reply::Chats(chats) => chats,
        other => panic!("{other:?}"),
    }
}

fn made(db: &TestDb, bot: &str, chat: &str, at: i64) {
    let command = Command::Made {
        bot: bot.into(),
        chat: chat.into(),
        at,
    };
    assert_eq!(execute(db.conn(), command).unwrap(), Reply::Done);
}

/// That chat and no other.
fn just(chat: &str) -> [String; 1] {
    [chat.to_owned()]
}

#[test]
fn a_link_s_chats_are_known_until_the_chat_or_the_link_goes() {
    let db = TestDb::new();
    let (a, b) = (db.chat("/a"), db.chat("/b"));
    made(&db, "grok", &a, 1);
    made(&db, "grok", &a, 2);
    made(&db, "grok", &b, 3);
    made(&db, "grok", "no such chat", 4);
    made(&db, "muse", &b, 5);
    assert_eq!(made_by(&db, "grok"), [a.clone(), b.clone()]);
    db.conn()
        .execute("UPDATE chats SET deleted=1 WHERE id=?1", [&a])
        .unwrap();
    assert_eq!(made_by(&db, "grok"), just(&b));
    execute(db.conn(), Command::Forget { bot: "grok".into() }).unwrap();
    assert!(made_by(&db, "grok").is_empty());
    assert_eq!(made_by(&db, "muse"), [b]);
}

#[test]
fn everything_of_a_link_goes_with_it_and_what_is_old_goes_by_itself() {
    let db = TestDb::new();
    let chat = db.chat("/a");
    for bot in ["grok", "muse", "gone"] {
        note(&db, act(bot, 0, "old"));
        note(&db, act(bot, 90 * DAY, "new"));
        number(&db, bot, "old", "a", 0);
        number(&db, bot, "new", "a", 90 * DAY);
        made(&db, bot, &chat, 1);
    }
    let rows = |table: &str, bot: &str| -> i64 {
        db.conn()
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE bot=?1"),
                [bot],
                |row| row.get(0),
            )
            .unwrap()
    };
    execute(db.conn(), Command::Forget { bot: "grok".into() }).unwrap();
    for table in ["bot_acts", "bot_once", "bot_chats"] {
        assert_eq!(rows(table, "grok"), 0, "{table}");
        assert!(rows(table, "muse") > 0, "{table}");
    }
    // A link removed while its workspace was closed is found later, by who is left.
    let tidy = Command::Tidy {
        bots: vec!["muse".into(), "never wrote a line".into()],
        acts_before: DAY,
        numbers_before: 89 * DAY,
    };
    execute(db.conn(), tidy).unwrap();
    assert_eq!(said(&log(&db, "muse", None, 9)), [("new", 1)]);
    assert_eq!(rows("bot_once", "muse"), 1);
    assert_eq!(made_by(&db, "muse"), [chat]);
    for table in ["bot_acts", "bot_once", "bot_chats"] {
        assert_eq!(rows(table, "gone"), 0, "{table}");
    }
}

#[test]
fn a_waiting_message_keeps_who_sent_it_and_older_rows_read_as_the_persons() {
    let db = TestDb::new();
    let (a, b) = (db.chat("/a"), db.chat("/b"));
    let row = |id: &str, chat: &str, sender: Option<ghost_protocol::PromptSender>| QueuedRow {
        speed: None,
        parts: Vec::new(),
        id: id.into(),
        chat_id: chat.into(),
        text: "x".into(),
        held: false,
        created_at: 1,
        origin: ghost_protocol::PromptOrigin::Person,
        sender,
    };
    let grok = ghost_protocol::PromptSender {
        id: "grok".into(),
        name: "Grok \"Bot\"".into(),
        kind: "grok".into(),
    };
    for row in [
        row("1", &a, Some(grok.clone())),
        row("2", &a, None),
        row("3", &b, None),
    ] {
        rows::queue_put(db.conn(), "dev", &row).unwrap();
    }
    let senders = |chat: &str| {
        rows::queued(db.conn(), chat)
            .unwrap()
            .into_iter()
            .map(|row| row.sender)
            .collect::<Vec<_>>()
    };
    assert_eq!(senders(&a), [Some(grok), None]);
    let waiting = |senders: &[&str]| {
        let command = Command::Waiting {
            senders: senders.iter().map(ToString::to_string).collect(),
        };
        match execute(db.conn(), command).unwrap() {
            Reply::Chats(chats) => chats,
            other => panic!("{other:?}"),
        }
    };
    assert_eq!(waiting(&["muse", "grok"]), just(&a));
    assert!(waiting(&["muse"]).is_empty());
    assert!(waiting(&[]).is_empty());
    // A row written by an older Ghost has none, and one nobody can read says nothing.
    db.conn()
        .execute(
            "UPDATE queued_prompts SET sender='{\"id\":3' WHERE id='1'",
            [],
        )
        .unwrap();
    assert_eq!(senders(&a), [None, None]);
    assert!(waiting(&["grok"]).is_empty());
}
