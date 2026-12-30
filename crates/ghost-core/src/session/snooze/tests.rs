//! The rule, case by case. What feeds it is tested with real chats in `tests/session_snooze.rs`.

use super::*;

const DAY: Millis = 24 * HOUR;
/// When every chat here was set aside.
const SET: Millis = 1_800_000_000_000;

const QUIET: Since = Since {
    person: false,
    asks: false,
    failed: false,
    done: false,
};

fn until(time: Millis) -> Snooze {
    Snooze {
        set_at: SET,
        until: Some(time),
    }
}

const NEEDED: Snooze = Snooze {
    set_at: SET,
    until: None,
};

#[test]
fn when_a_chat_that_was_set_aside_comes_back() {
    let tomorrow = until(SET + DAY);
    let done = Since {
        done: true,
        ..QUIET
    };
    let asks = Since {
        asks: true,
        ..QUIET
    };
    let failed = Since {
        failed: true,
        ..QUIET
    };
    let person = Since {
        person: true,
        ..QUIET
    };
    let everything = Since {
        person: true,
        asks: true,
        failed: true,
        done: true,
    };
    for (what, snooze, since, now, expected) in [
        // With a time.
        ("nothing happened yet", tomorrow, QUIET, SET, None),
        ("just before its time", tomorrow, QUIET, SET + DAY - 1, None),
        ("its time", tomorrow, QUIET, SET + DAY, Some(Back::Time)),
        (
            "long after it",
            tomorrow,
            QUIET,
            SET + 40 * DAY,
            Some(Back::Time),
        ),
        // An agent that is done can wait until then: that is what the person asked for.
        ("done before its time", tomorrow, done, SET + HOUR, None),
        (
            "asks before its time",
            tomorrow,
            asks,
            SET + 1,
            Some(Back::Asks),
        ),
        (
            "failed before its time",
            tomorrow,
            failed,
            SET + 1,
            Some(Back::Failed),
        ),
        (
            "written into",
            tomorrow,
            person,
            SET + 1,
            Some(Back::Person),
        ),
        // Until it needs the person.
        (
            "nothing needs anybody",
            NEEDED,
            QUIET,
            SET + 400 * DAY,
            None,
        ),
        ("done", NEEDED, done, SET + 1, Some(Back::Done)),
        ("asks", NEEDED, asks, SET + 1, Some(Back::Asks)),
        ("failed", NEEDED, failed, SET + 1, Some(Back::Failed)),
        (
            "written into without a time",
            NEEDED,
            person,
            SET,
            Some(Back::Person),
        ),
        // Several at once: what the person did comes first, then what waits for them.
        (
            "everything",
            tomorrow,
            everything,
            SET + DAY,
            Some(Back::Person),
        ),
        (
            "asks and is due",
            tomorrow,
            asks,
            SET + DAY,
            Some(Back::Asks),
        ),
        // The clock.
        (
            "a clock put right by minutes",
            tomorrow,
            QUIET,
            SET - 10 * 60_000,
            None,
        ),
        (
            "a clock set back a day",
            tomorrow,
            QUIET,
            SET - DAY,
            Some(Back::Time),
        ),
        (
            "a clock set ahead",
            tomorrow,
            QUIET,
            SET + 365 * DAY,
            Some(Back::Time),
        ),
        (
            "a clock set back without a time",
            NEEDED,
            QUIET,
            SET - DAY,
            None,
        ),
        ("a clock at nothing", tomorrow, QUIET, 0, Some(Back::Time)),
        (
            "a row from before time",
            Snooze {
                set_at: 0,
                until: Some(0),
            },
            QUIET,
            0,
            Some(Back::Time),
        ),
        (
            "numbers that overflow",
            Snooze {
                set_at: Millis::MIN,
                until: Some(Millis::MAX),
            },
            QUIET,
            SET,
            None,
        ),
    ] {
        assert_eq!(back(&snooze, since, now), expected, "{what}");
    }
}

/// Without an agent there is only the row, as after every start of Ghost.
#[test]
fn a_chat_no_agent_runs_in_goes_by_its_row() {
    let row = |snooze, worked| Aside { snooze, worked };
    let tomorrow = until(SET + DAY);
    for (what, aside, now, expected) in [
        (
            "still waiting",
            row(tomorrow, false),
            SET + HOUR,
            Some(tomorrow),
        ),
        (
            "its time passed while Ghost was closed",
            row(tomorrow, false),
            SET + 2 * DAY,
            None,
        ),
        // Its agent was cut off, but the person said when they want it back.
        (
            "a turn that was cut off",
            row(tomorrow, true),
            SET + HOUR,
            Some(tomorrow),
        ),
        (
            "nothing ran",
            row(NEEDED, false),
            SET + 40 * DAY,
            Some(NEEDED),
        ),
        ("a turn that is over", row(NEEDED, true), SET + 1, None),
    ] {
        assert_eq!(resting(&aside, now), expected, "{what}");
    }
}

/// What the actor published stands, but nobody waits for it to say that the time has passed.
#[test]
fn a_published_snooze_ends_with_its_time() {
    let tomorrow = until(SET + DAY);
    assert_eq!(published(Some(tomorrow), SET), Some(tomorrow));
    assert_eq!(published(Some(tomorrow), SET + DAY), None);
    assert_eq!(published(Some(NEEDED), SET + 40 * DAY), Some(NEEDED));
    assert_eq!(published(None, SET), None);
}
