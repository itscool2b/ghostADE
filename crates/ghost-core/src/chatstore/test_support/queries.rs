//! What the statements on a connection do, by SQLite's own account: how many steps they take, and
//! whether one reads a table from end to end. Both are the same on every machine, however busy it
//! is.
//!
//! The writer is watched in every test of this crate. Everybody waits in its line, so nothing in it
//! may read a table whole that grows with what agents write: with gigabytes of messages that takes
//! seconds. The plan says so whatever the table holds, so a test with three rows finds it. What has
//! to read that much does it beside the writer ([`crate::chatstore::background`]).

use std::cell::RefCell;
use std::collections::HashMap;

use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};

use crate::store::Store;

/// The tables that grow with every message, tool call and file.
const GROWING: [&str; 5] = [
    "events",
    "attachments",
    "line_edits",
    "message_fts",
    "message_fts_content",
];

/// Statements that may read one of them whole, by what they begin with.
const ALLOWED: [&str; 1] = [
    // The start's search for steering that was on its way, in a store that has no index for it yet
    // and holds few messages (`recover::SMALL_PROFILE_EVENTS`).
    "SELECT DISTINCT e.chat_id FROM events e  WHERE e.kind='steering_status'",
];

/// What the statements with the same words did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Did {
    /// The steps of their program, in all their runs.
    pub(crate) steps: usize,
    /// The rows they walked over in a table they had no index for.
    pub(crate) scanned: usize,
}

/// The most prepared statements with the same words whose counters are kept in mind.
const SAME_WORDS: usize = 8;

/// All statements with the same words.
#[derive(Debug, Default)]
struct Statement {
    did: Did,
    /// How often each had run, and what it had counted by then. A prepared one goes on counting from
    /// run to run, and nothing but its counters tells it from another with the same words: the
    /// search index keeps some.
    counters: Vec<(usize, Did)>,
}

impl Statement {
    /// Notes a run, the `run`th of its statement, that ended with `now` on the counters. Returns
    /// its steps.
    fn ran(&mut self, run: usize, now: Did) -> usize {
        let last = (0..self.counters.len())
            .filter(|at| {
                let (last, did) = self.counters[*at];
                last + 1 == run && did.steps <= now.steps && did.scanned <= now.scanned
            })
            .max_by_key(|at| self.counters[*at].1.steps);
        let before = match last {
            Some(at) if run > 1 => self.counters.remove(at).1,
            // It ran before anybody watched: this run took its share.
            _ => Did {
                steps: now.steps - now.steps / run.max(1),
                scanned: now.scanned - now.scanned / run.max(1),
            },
        };
        if self.counters.len() == SAME_WORDS {
            self.counters.remove(0);
        }
        self.counters.push((run, now));
        let steps = now.steps - before.steps;
        self.did.steps += steps;
        self.did.scanned += now.scanned - before.scanned;
        steps
    }
}

#[derive(Default)]
struct Seen {
    statements: HashMap<String, Statement>,
    /// Those nobody looked at yet.
    new: Vec<String>,
    /// The steps of each since [`begin`].
    piece: HashMap<String, usize>,
}

thread_local! {
    static SEEN: RefCell<Seen> = RefCell::default();
}

fn note(event: TraceEvent<'_>) {
    let TraceEvent::Profile(statement, _) = event else {
        return;
    };
    let count = |status| usize::try_from(statement.get_status(status)).unwrap_or(0);
    let now = Did {
        steps: count(StatementStatus::VmStep),
        scanned: count(StatementStatus::FullscanStep),
    };
    let run = count(StatementStatus::Run);
    let sql = statement.sql();
    SEEN.with_borrow_mut(|seen| {
        if !seen.statements.contains_key(sql.as_ref()) {
            seen.new.push(sql.clone().into_owned());
        }
        let same = seen.statements.entry(sql.clone().into_owned()).or_default();
        let steps = same.ran(run, now);
        *seen.piece.entry(sql.into_owned()).or_default() += steps;
    });
}

/// Counts what runs on this connection from now on. A thread watches one at a time.
pub(crate) fn watch(conn: &Connection) {
    // One that was prepared before went on counting.
    conn.flush_prepared_statement_cache();
    SEEN.with_borrow_mut(|seen| *seen = Seen::default());
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(note));
}

fn unwatch(conn: &Connection) {
    conn.trace_v2(TraceEventCodes::empty(), None);
}

/// Runs `work`, and says what each statement on this connection did meanwhile.
pub(crate) fn watched<T>(conn: &Connection, work: impl FnOnce() -> T) -> (T, HashMap<String, Did>) {
    watch(conn);
    let done = work();
    unwatch(conn);
    let seen = SEEN.with_borrow_mut(std::mem::take);
    let statements = seen.statements.into_iter();
    (
        done,
        statements.map(|(sql, same)| (sql, same.did)).collect(),
    )
}

/// Runs `work`, a test's own, on the writer's store without a look at what it does.
pub(crate) fn unwatched(store: &mut Store, work: impl FnOnce(&mut Store)) {
    check(store.conn());
    unwatch(store.conn());
    work(store);
    watch(store.conn());
}

/// What one piece of the writer's work took.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Cost {
    pub(crate) steps: usize,
    /// The statement that took most of them.
    pub(crate) mostly: String,
    /// Steps the search index took for itself. As it grows it merges its own parts, a little at a
    /// time, with whichever write comes just then.
    pub(crate) index: usize,
}

/// Begins a piece of work on this thread.
pub(crate) fn begin() {
    SEEN.with_borrow_mut(|seen| seen.piece.clear());
}

/// Ends it, and says what it took.
pub(crate) fn end() -> Cost {
    let piece = SEEN.with_borrow_mut(|seen| std::mem::take(&mut seen.piece));
    let mut cost = Cost::default();
    let mut most = 0;
    for (sql, steps) in piece {
        if sql.contains("'message_fts_data'") || sql.contains("'message_fts_idx'") {
            cost.index += steps;
            continue;
        }
        cost.steps += steps;
        if steps > most {
            (most, cost.mostly) = (steps, sql);
        }
    }
    cost
}

/// Looks at the statements that are new since the last time, and fails for one that reads all of a
/// table that grows.
pub(crate) fn check(conn: &Connection) {
    let new = SEEN.with_borrow_mut(|seen| std::mem::take(&mut seen.new));
    if new.is_empty() {
        return;
    }
    unwatch(conn);
    for sql in new {
        if ALLOWED.iter().any(|allowed| sql.starts_with(allowed)) {
            continue;
        }
        // One without a plan, or a database a test has damaged, has nothing to look at.
        let plan = plan(conn, &sql).unwrap_or_default();
        if let Some(table) = plan.iter().find_map(|step| reads_all(conn, &sql, step)) {
            panic!("the writer would read all of {table}: {sql}\n{plan:#?}");
        }
    }
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(note));
}

fn plan(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<String>> {
    conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
        .query_map([], |row| row.get(3))?
        .collect()
}

/// The growing table this step of a plan reads from end to end.
fn reads_all(conn: &Connection, sql: &str, step: &str) -> Option<&'static str> {
    let scanned = step.strip_prefix("SCAN ")?.split(' ').next()?;
    // The full-text index looks words up: then its plan names them.
    if step.contains("VIRTUAL TABLE INDEX") && !step.ends_with("INDEX 0:") {
        return None;
    }
    let words: Vec<&str> = sql
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|word| !word.is_empty())
        .collect();
    let named = |table: &str| {
        scanned == table
            || words.windows(2).any(|pair| pair == [table, scanned])
            || words.windows(3).any(|three| {
                three[0] == table && three[1].eq_ignore_ascii_case("as") && three[2] == scanned
            })
    };
    let table = GROWING.into_iter().find(|table| named(table))?;
    let index = step.split(" INDEX ").nth(1);
    let index = index.and_then(|rest| rest.split(' ').next());
    (!index.is_some_and(|index| is_partial(conn, table, index))).then_some(table)
}

/// Whether an index covers only the rows its `WHERE` names: then it is as short as they are few.
fn is_partial(conn: &Connection, table: &str, index: &str) -> bool {
    conn.query_row(
        "SELECT partial FROM pragma_index_list(?1) WHERE name=?2",
        params![table, index],
        |row| row.get(0),
    )
    .unwrap_or(false)
}

#[test]
fn a_plan_that_reads_a_growing_table_whole_is_recognized() {
    let db = super::TestDb::new();
    let found = |sql: &str| {
        let plan = plan(db.conn(), sql).expect("plan");
        plan.iter().find_map(|step| reads_all(db.conn(), sql, step))
    };
    for whole in [
        "SELECT 1 FROM events WHERE payload LIKE '%x%'",
        "SELECT 1 FROM chats c JOIN events AS e WHERE instr(e.payload, c.id)",
        "SELECT count(*) FROM events",
        "DELETE FROM events WHERE kind='notice'",
    ] {
        assert_eq!(found(whole), Some("events"), "{whole}");
    }
    assert_eq!(
        found("SELECT 1 FROM attachments a WHERE tool_blob IS NULL"),
        Some("attachments")
    );
    assert_eq!(
        found("DELETE FROM message_fts WHERE chat_id='c'"),
        Some("message_fts")
    );
    for narrow in [
        "SELECT 1 FROM events WHERE chat_id='c' AND seq<9",
        "SELECT chat_id FROM events e INDEXED BY events_steering WHERE e.kind='steering_status'",
        "SELECT 1 FROM message_fts WHERE message_fts MATCH 'word'",
        "SELECT 1 FROM chats WHERE title LIKE '%x%'",
    ] {
        assert_eq!(found(narrow), None, "{narrow}");
    }
}

/// Counts add up over runs, whether a statement is prepared once or anew each time, and what a test
/// does itself is left out.
#[test]
fn every_run_of_a_statement_is_counted_once() {
    let mut db = super::TestDb::new();
    let once = |conn: &Connection| {
        conn.prepare_cached("SELECT count(*) FROM chats")
            .and_then(|mut count| count.query_row([], |row| row.get::<_, i64>(0)))
            .expect("count");
    };
    let anew = |conn: &Connection| {
        conn.query_row("SELECT count(*) FROM turns", [], |row| row.get::<_, i64>(0))
            .expect("count");
    };
    let of = |runs: usize, run: &dyn Fn(&Connection)| {
        let (_, did) = watched(db.conn(), || (0..runs).for_each(|_| run(db.conn())));
        assert_eq!(did.len(), 1, "{did:?}");
        did.into_values().next().expect("one statement").steps
    };
    let (kept, new) = (of(1, &once), of(1, &anew));
    assert!(kept > 0 && new > 0);
    assert_eq!(of(5, &once), 5 * kept);
    assert_eq!(of(5, &anew), 5 * new);
    watch(db.conn());
    begin();
    once(db.conn());
    unwatched(&mut db.store, |store| once(store.conn()));
    assert_eq!(end().steps, 0, "it begins again after a test's own work");
    begin();
    once(db.conn());
    let cost = end();
    assert_eq!(cost.steps, kept);
    assert_eq!(cost.mostly, "SELECT count(*) FROM chats");
}

/// The search index keeps several statements with the same words. Each has counters of its own, and
/// they went on while nobody watched.
#[test]
fn statements_with_the_same_words_are_told_apart() {
    const UP_TO: &str = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) \
         SELECT count(*) FROM n";
    let db = super::TestDb::new();
    let conn = db.conn();
    let run = |statement: &mut rusqlite::Statement<'_>, up_to: i64| {
        statement
            .query_row([up_to], |row| row.get::<_, i64>(0))
            .expect("count");
    };
    let steps = |work: &mut dyn FnMut()| {
        let (_, did) = watched(conn, work);
        did.into_values().map(|did| did.steps).sum::<usize>()
    };
    let prepare = || conn.prepare(UP_TO).expect("prepare");
    let (short, long) = (
        steps(&mut || run(&mut prepare(), 3)),
        steps(&mut || run(&mut prepare(), 400)),
    );
    assert!(long > 10 * short, "{short} {long}");
    let (mut one, mut other) = (prepare(), prepare());
    let both = steps(&mut || {
        for _ in 0..20 {
            run(&mut one, 3);
            run(&mut other, 400);
        }
    });
    assert_eq!(both, 20 * (short + long));
    assert_eq!(steps(&mut || run(&mut other, 400)), long, "it ran before");
}
