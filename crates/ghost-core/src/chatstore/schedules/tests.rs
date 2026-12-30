//! What the store holds of the rules, asked as the engine and the page ask it.
use super::*;
use crate::chatstore::test_support::{TestDb, event_row};
use ghost_protocol::GhostEvent;

const MINUTE: Millis = 60_000;
const START: Millis = 1_000 * limits::DAY;

/// A project with a folder and one chat in it.
struct Place {
    db: TestDb,
    project: String,
    folder: String,
    chat: String,
}

fn place() -> Place {
    let db = TestDb::new();
    let chat = db.chat("/work");
    let (project, folder) = db
        .conn()
        .query_row(
            "SELECT project_id,folder_id FROM chats WHERE id=?1",
            [&chat],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    Place {
        db,
        project,
        folder,
        chat,
    }
}

impl Place {
    fn conn(&self) -> &Connection {
        self.db.conn()
    }

    /// Every hour, in the project's folder, a new chat each time.
    fn draft(&self) -> Draft {
        Draft {
            name: "Triage".into(),
            message: "Look at the new issues.".into(),
            folder_id: Some(self.folder.clone()),
            agent: "mock".into(),
            model: None,
            effort: None,
            access: Autonomy::Ask,
            when: ScheduleWhen::Every { minutes: 60 },
            chat: ScheduleChat::New,
            worktree: false,
        }
    }

    fn go(&self, command: Command) -> Reply {
        execute_tracked(self.conn(), command).unwrap().0
    }

    /// What a write has to say to the person.
    fn told(&self, command: Command) -> Option<ScheduleStopped> {
        execute_tracked(self.conn(), command)
            .unwrap()
            .1
            .and_then(|changed| changed.stopped)
    }

    fn save(&self, id: Option<&str>, draft: Draft, now: Millis) -> Reply {
        self.go(Command::Save {
            paused_in: None,
            id: id.map(str::to_owned),
            draft: Box::new(draft),
            now,
        })
    }

    /// A schedule made at `START`.
    fn schedule(&self, draft: Draft) -> String {
        match self.save(None, draft, START) {
            Reply::Saved(id) => id,
            other => panic!("saved, not {other:?}"),
        }
    }

    fn read(&self, id: &str, now: Millis) -> Stored {
        one(self.conn(), id, now).unwrap().expect("the schedule")
    }

    fn enable(&self, id: &str, enabled: bool, now: Millis) -> Reply {
        self.go(Command::Enable {
            project: None,
            id: id.into(),
            enabled,
            now,
        })
    }

    /// Begins a run for a time it is due at, from what is stored now.
    fn begin(&self, id: &str, at: Millis) -> Reply {
        let as_read = Some(self.read(id, at).updated_at);
        self.go(Command::Begin {
            id: id.into(),
            as_read,
            due_at: at,
            now: at,
        })
    }

    fn begun(&self, id: &str, at: Millis) -> String {
        match self.begin(id, at) {
            Reply::Begun(run, _) => run,
            other => panic!("begun, not {other:?}"),
        }
    }

    fn by_hand(&self, id: &str, at: Millis) -> Reply {
        self.go(Command::Begin {
            id: id.into(),
            as_read: None,
            due_at: at,
            now: at,
        })
    }

    fn end(&self, run: &str, ending: Ending, at: Millis) -> Command {
        Command::End {
            run_id: run.into(),
            ending,
            error: (ending == Ending::Failed).then(|| "No key.".into()),
            counted: None,
            now: at,
        }
    }

    fn taken(&self, run: &str, prompt: &str, at: Millis) -> Reply {
        self.go(Command::Taken {
            run_id: run.into(),
            prompt_id: prompt.into(),
            set: None,
            counted: Some(Counted {
                from: at,
                day: None,
            }),
        })
    }

    fn in_chat(&self, run: &str, chat: &str, keep: bool) -> Reply {
        self.go(Command::Chat {
            run_id: run.into(),
            chat_id: chat.into(),
            keep,
        })
    }

    fn queue(&self, chat: &str, prompt: &str, origin: PromptOrigin, held: bool, at: Millis) {
        self.conn()
            .execute(
                "INSERT INTO queued_prompts(id,chat_id,text,held,created_at,device_id,origin) \
                 VALUES(?1,?2,'x',?3,?4,'dev',?5)",
                params![prompt, chat, held, at, origin.as_str()],
            )
            .unwrap();
    }

    /// A running turn that `prompt` began, with the row that says who sent it.
    fn turn(&self, chat: &str, prompt: &str, origin: PromptOrigin, ordinal: u32, at: Millis) {
        let turn = format!("{chat}-{ordinal}");
        let seq = ordinal * 10;
        self.db.turn(chat, &turn, ordinal, seq);
        self.conn()
            .execute(
                "UPDATE turns SET prompt_id=?2,started_at=?3 WHERE id=?1",
                params![turn, prompt, at],
            )
            .unwrap();
        self.db.append(
            chat,
            &[event_row(
                seq,
                Some(&turn),
                &GhostEvent::TurnStarted {
                    sender: None,
                    turn_id: turn.clone(),
                    prompt_id: Some(prompt.into()),
                    origin: Some(origin),
                },
            )],
        );
    }

    fn turn_is(&self, chat: &str, ordinal: u32, status: &str) {
        self.conn()
            .execute(
                "UPDATE turns SET status=?3 WHERE chat_id=?1 AND seq=?2",
                params![chat, ordinal, status],
            )
            .unwrap();
    }
}

fn refusal(reply: Reply) -> String {
    match reply {
        Reply::Refused(why) => why,
        other => panic!("refused, not {other:?}"),
    }
}

#[test]
fn a_schedule_is_kept_as_it_was_written() {
    let place = place();
    let draft = Draft {
        model: Some("opus".into()),
        effort: Some("high".into()),
        access: Autonomy::AutoEdit,
        when: ScheduleWhen::At {
            hour: 23,
            minute: 59,
            days: vec![0, 2, 6],
        },
        chat: ScheduleChat::Same,
        worktree: true,
        ..place.draft()
    };
    let id = place.schedule(draft.clone());
    let stored = place.read(&id, START);
    assert_eq!(stored.draft, draft);
    assert_eq!(stored.project_id.as_deref(), Some(place.project.as_str()));
    assert!(stored.enabled && stored.gone.is_none() && stored.run.is_none());
    assert_eq!(
        stored.counted,
        Counted {
            from: START,
            day: None
        }
    );
    let other = Draft {
        access: Autonomy::FullAuto,
        folder_id: None,
        ..place.draft()
    };
    assert!(matches!(
        place.save(Some(&id), other.clone(), START + 1),
        Reply::Saved(same) if same == id
    ));
    let stored = place.read(&id, START + 1);
    assert_eq!(stored.draft, other);
    assert_eq!((stored.project_id, stored.updated_at), (None, START + 1));
    assert!(refusal(place.save(Some("gone"), place.draft(), START)).contains("no longer here"));
}

#[test]
fn there_are_so_many_schedules_and_no_more() {
    let place = place();
    let first = place.schedule(place.draft());
    for _ in 1..limits::SCHEDULES {
        place.schedule(place.draft());
    }
    assert_eq!(
        refusal(place.save(None, place.draft(), START)),
        "You have 30 schedules, which is the most. Delete one to add another."
    );
    // One that is there can still be changed.
    assert!(matches!(
        place.save(Some(&first), place.draft(), START),
        Reply::Saved(_)
    ));
    place.go(Command::Delete { id: first });
    place.schedule(place.draft());
}

#[test]
fn only_a_folder_that_is_in_ghost_is_taken() {
    let place = place();
    let nowhere = Draft {
        folder_id: Some("nowhere".into()),
        ..place.draft()
    };
    assert!(refusal(place.save(None, nowhere, START)).contains("no longer in Ghost"));
    let id = place.schedule(place.draft());
    for (table, gone) in [
        ("project_folders", Gone::Folder),
        ("projects", Gone::Project),
    ] {
        place
            .conn()
            .execute(&format!("UPDATE {table} SET deleted=1"), [])
            .unwrap();
        assert_eq!(place.read(&id, START).gone, Some(gone));
        assert!(refusal(place.save(None, place.draft(), START)).contains("no longer in Ghost"));
    }
}

#[test]
fn a_schedule_has_one_run_at_a_time() {
    let place = place();
    let id = place.schedule(place.draft());
    let run = place.begun(&id, START + 60 * MINUTE);
    assert_eq!(
        refusal(place.begin(&id, START + 120 * MINUTE)),
        STILL_OPEN,
        "due"
    );
    assert_eq!(
        refusal(place.by_hand(&id, START + 120 * MINUTE)),
        STILL_OPEN,
        "by hand"
    );
    // Whatever asks: the table has no room for a second one.
    let forced = place.conn().execute(
        "INSERT INTO schedule_runs(id,schedule_id,due_at,started_at,state) VALUES('x',?1,1,1,'starting')",
        [&id],
    );
    assert!(forced.unwrap_err().to_string().contains("UNIQUE"));
    place.go(place.end(&run, Ending::Done, START + 121 * MINUTE));
    place.begun(&id, START + 180 * MINUTE);
}

#[test]
fn a_run_begins_from_the_schedule_as_it_was_read() {
    let place = place();
    let id = place.schedule(place.draft());
    let old = |as_read| Command::Begin {
        id: id.clone(),
        as_read: Some(as_read),
        due_at: START + 60 * MINUTE,
        now: START + 60 * MINUTE,
    };
    place.save(Some(&id), place.draft(), START + MINUTE);
    assert!(refusal(place.go(old(START))).contains("changed just now"));
    place.enable(&id, false, START + 2 * MINUTE);
    assert!(refusal(place.go(old(START + 2 * MINUTE))).contains("changed just now"));
    // Off, it still starts when the person asks for it.
    assert!(matches!(
        place.by_hand(&id, START + 60 * MINUTE),
        Reply::Begun(..)
    ));
    place.go(Command::Delete { id: id.clone() });
    assert_eq!(refusal(place.by_hand(&id, START)), NOT_HERE);
}

#[test]
fn a_schedule_starts_so_often_in_a_day_and_then_rests() {
    let place = place();
    let id = place.schedule(place.draft());
    let first = START + 60 * MINUTE;
    for start in 0..i64::from(limits::RUNS_A_DAY) {
        let at = first + start * 15 * MINUTE;
        assert_eq!(place.read(&id, at).rests_until, None);
        // Every other one by hand: they count as well.
        let run = if start % 2 == 0 {
            place.begun(&id, at)
        } else {
            match place.by_hand(&id, at) {
                Reply::Begun(run, _) => run,
                other => panic!("{other:?}"),
            }
        };
        // One that failed counts too.
        place.go(place.end(&run, Ending::Done, at + 1));
    }
    let now = first + 20 * 15 * MINUTE;
    assert_eq!(
        place.read(&id, now).rests_until,
        Some(first + limits::DAY),
        "until the first of them is a day old"
    );
    for refused in [place.begin(&id, now), place.by_hand(&id, now)] {
        assert_eq!(
            refusal(refused),
            "It has started 20 times in the last 24 hours, which is the most."
        );
    }
    assert_eq!(place.read(&id, first + limits::DAY).rests_until, None);
    place.begun(&id, first + limits::DAY);
    assert_eq!(
        place.read(&id, first + limits::DAY).rests_until,
        Some(first + 15 * MINUTE + limits::DAY)
    );
}

#[test]
fn three_failures_in_a_row_switch_a_schedule_off_and_that_is_said_once() {
    let place = place();
    let id = place.schedule(place.draft());
    let fail = |at: Millis| {
        let run = place.begun(&id, at);
        place.in_chat(&run, &place.chat, false);
        place.told(place.end(&run, Ending::Failed, at + 1))
    };
    let hour = |hours: i64| START + hours * 60 * MINUTE;
    assert_eq!(fail(hour(1)), None);
    assert_eq!(fail(hour(2)), None);
    // One that did its work starts the count again.
    let run = place.begun(&id, hour(3));
    place.go(place.end(&run, Ending::Done, hour(3)));
    assert_eq!(fail(hour(4)), None);
    assert_eq!(fail(hour(5)), None);
    let told = fail(hour(6)).expect("said");
    assert_eq!(
        told,
        ScheduleStopped {
            id: id.clone(),
            name: "Triage".into(),
            text: "Its last 3 runs failed. The last one: No key.".into(),
            chat_id: Some(place.chat.clone()),
        }
    );
    let stored = place.read(&id, hour(6));
    assert!(!stored.enabled);
    assert_eq!(
        stored.stopped,
        Some(ScheduleStop {
            why: ScheduleStopReason::Failed,
            at: hour(6) + 1,
            text: told.text,
            unseen: true
        })
    );
    // Off already: a run by hand that fails has nothing more to switch off, nor to say.
    let Reply::Begun(run, _) = place.by_hand(&id, hour(7)) else {
        panic!("begun")
    };
    assert_eq!(place.told(place.end(&run, Ending::Failed, hour(7))), None);
    place.go(Command::Seen { id: None });
    assert!(!place.read(&id, hour(7)).stopped.expect("stopped").unseen);
    // On again, it has three tries again.
    place.enable(&id, true, hour(8));
    let stored = place.read(&id, hour(8));
    assert!(stored.enabled && stored.stopped.is_none());
    assert_eq!(fail(hour(9)), None);
    assert_eq!(fail(hour(10)), None);
    assert!(fail(hour(11)).is_some());
}

#[test]
fn what_ghost_switched_off_is_seen_one_by_one_or_all_at_once() {
    let place = place();
    let [one, other, third] = [0, 1, 2].map(|_| place.schedule(place.draft()));
    for id in [&one, &other, &third] {
        place.go(Command::Stop {
            id: id.clone(),
            why: ScheduleStopReason::Agent,
            text: "Gone.".into(),
            now: START + MINUTE,
        });
    }
    let unseen = || {
        [&one, &other, &third].map(|id| {
            let stopped = place.read(id, START + MINUTE).stopped;
            stopped.expect("stopped").unseen
        })
    };
    assert_eq!(unseen(), [true, true, true]);
    place.go(Command::Seen {
        id: Some(other.clone()),
    });
    assert_eq!(unseen(), [true, false, true]);
    // Seen twice, nothing changed: nobody has to read the list again.
    let again = Command::Seen {
        id: Some(other.clone()),
    };
    assert_eq!(execute_tracked(place.conn(), again).unwrap().1, None);
    place.go(Command::Seen { id: None });
    assert_eq!(unseen(), [false, false, false]);
}

#[test]
fn a_changed_schedule_that_ghost_had_switched_off_is_on_again() {
    let place = place();
    let id = place.schedule(place.draft());
    let stop = |text: &str| Command::Stop {
        id: id.clone(),
        why: ScheduleStopReason::Agent,
        text: text.into(),
        now: START + MINUTE,
    };
    assert_eq!(
        place.told(stop("Gone.")).map(|told| told.text).as_deref(),
        Some("Gone.")
    );
    assert_eq!(place.told(stop("Again.")), None, "it is off");
    place.save(Some(&id), place.draft(), START + 200 * MINUTE);
    let stored = place.read(&id, START + 200 * MINUTE);
    assert!(stored.enabled && stored.stopped.is_none());
    assert_eq!(
        stored.counted.from,
        START + 200 * MINUTE,
        "nothing is made up for"
    );
    // One the person switched off stays off when they change it.
    place.enable(&id, false, START + 201 * MINUTE);
    place.save(Some(&id), place.draft(), START + 202 * MINUTE);
    assert!(!place.read(&id, START + 202 * MINUTE).enabled);
}

#[test]
fn a_change_of_time_counts_from_then_and_any_other_leaves_what_is_due() {
    let place = place();
    let id = place.schedule(place.draft());
    let later = START + 90 * MINUTE;
    place.save(
        Some(&id),
        Draft {
            message: "Something else.".into(),
            ..place.draft()
        },
        later,
    );
    assert_eq!(place.read(&id, later).counted.from, START);
    place.save(
        Some(&id),
        Draft {
            when: ScheduleWhen::Every { minutes: 30 },
            ..place.draft()
        },
        later,
    );
    assert_eq!(place.read(&id, later).counted.from, later);
}

#[test]
fn a_run_that_came_to_nothing_leaves_its_time_due() {
    let place = place();
    let every = place.schedule(place.draft());
    let daily = place.schedule(Draft {
        when: ScheduleWhen::At {
            hour: 9,
            minute: 0,
            days: vec![0, 1, 2, 3, 4, 5, 6],
        },
        ..place.draft()
    });
    let due = START + 60 * MINUTE;
    for id in [&every, &daily] {
        // Taken back before anybody took its message: nothing was counted yet.
        let run = place.begun(id, due);
        place.go(Command::Undo {
            run_id: run,
            due_again: false,
        });
        let stored = place.read(id, due);
        assert_eq!((stored.counted.from, stored.run), (START, None));
        // Taken back after it: its time counts again.
        let run = place.begun(id, due);
        place.go(Command::Taken {
            run_id: run.clone(),
            prompt_id: "p".into(),
            set: None,
            counted: Some(Counted {
                from: due,
                day: Some(1_000),
            }),
        });
        place.go(Command::Undo {
            run_id: run,
            due_again: true,
        });
        let stored = place.read(id, due);
        assert_eq!((stored.counted.day, stored.run), (None, None));
        let period = if id == &every { 60 * MINUTE } else { 1 };
        assert_eq!(stored.counted.from, due - period, "{id}");
    }
    // One the person asked for moves no time.
    let before = place.read(&every, due).counted;
    let Reply::Begun(run, _) = place.by_hand(&every, due + 5 * MINUTE) else {
        panic!("begun")
    };
    place.go(Command::Undo {
        run_id: run,
        due_again: true,
    });
    assert_eq!(place.read(&every, due).counted, before);
}

#[test]
fn a_time_left_out_is_said_until_the_next_run() {
    let place = place();
    let id = place.schedule(place.draft());
    let skip = ScheduleSkip {
        at: START + 60 * MINUTE,
        why: ScheduleSkipReason::Busy,
    };
    place.go(Command::Skip {
        id: id.clone(),
        skip: skip.clone(),
        counted: Counted {
            from: skip.at,
            day: None,
        },
    });
    let stored = place.read(&id, skip.at);
    assert_eq!(
        (stored.counted.from, stored.skipped),
        (skip.at, Some(skip.clone()))
    );
    let run = place.begun(&id, START + 120 * MINUTE);
    assert_eq!(
        place.read(&id, skip.at).skipped,
        Some(skip),
        "it has not run yet"
    );
    place.taken(&run, "p", START + 120 * MINUTE);
    assert_eq!(place.read(&id, START + 120 * MINUTE).skipped, None);
}

#[test]
fn a_run_nobody_wants_any_more_is_refused_at_every_step() {
    let place = place();
    let off = place.schedule(place.draft());
    let deleted = place.schedule(place.draft());
    let by_hand = place.schedule(place.draft());
    let at = START + 60 * MINUTE;
    let wanted = |run: &str| Command::Wanted { run_id: run.into() };
    let runs = [place.begun(&off, at), place.begun(&deleted, at)];
    let Reply::Begun(asked, _) = place.by_hand(&by_hand, at) else {
        panic!("begun")
    };
    for run in &runs {
        assert!(matches!(place.go(wanted(run)), Reply::Done));
    }
    place.enable(&off, false, at);
    place.enable(&by_hand, false, at);
    place.go(Command::Delete {
        id: deleted.clone(),
    });
    let reasons = ["This schedule was switched off meanwhile.", NOT_HERE];
    for (run, why) in runs.iter().zip(reasons) {
        assert_eq!(refusal(place.go(wanted(run))), why);
        assert_eq!(refusal(place.in_chat(run, &place.chat, true)), why);
        assert_eq!(refusal(place.taken(run, "p", at)), why);
    }
    // What was sent all the same is on record, so its end can be found and its message taken back.
    let run = place.read(&off, at).run.expect("the run");
    assert_eq!(
        (run.state, run.prompt_id.as_deref()),
        (RunState::Open, Some("p"))
    );
    // One the person asked for goes on, whether its schedule is on or off.
    assert!(matches!(place.go(wanted(&asked)), Reply::Done));
    assert!(matches!(place.taken(&asked, "q", at), Reply::Done));
}

#[test]
fn a_run_says_what_became_of_its_message() {
    let place = place();
    let id = place.schedule(place.draft());
    let at = START + 60 * MINUTE;
    let run = place.begun(&id, at);
    place.in_chat(&run, &place.chat, false);
    place.taken(&run, "p", at);
    let stands = || {
        let run = place.read(&id, at).run.expect("the run");
        (run.queued, run.turn)
    };
    assert_eq!(stands(), (None, None));
    place.queue(&place.chat, "p", PromptOrigin::Schedule, false, at);
    assert_eq!(stands(), (Some(Queued::Goes), None));
    // Another message before it that somebody has to send on holds it up; one after it does not.
    place.queue(&place.chat, "after", PromptOrigin::Person, true, at + 1);
    assert_eq!(stands(), (Some(Queued::Goes), None));
    place.queue(&place.chat, "before", PromptOrigin::Person, true, at - 1);
    assert_eq!(stands(), (Some(Queued::Behind), None));
    place
        .conn()
        .execute("UPDATE queued_prompts SET held=1 WHERE id='p'", [])
        .unwrap();
    assert_eq!(stands(), (Some(Queued::Held), None));
    place
        .conn()
        .execute("DELETE FROM queued_prompts", [])
        .unwrap();
    place.turn(&place.chat, "p", PromptOrigin::Schedule, 1, at);
    for (status, turn) in [
        ("running", Turn::Running),
        ("completed", Turn::Ended(Ending::Done)),
        ("failed", Turn::Ended(Ending::Failed)),
        ("interrupted", Turn::Ended(Ending::Stopped)),
    ] {
        place.turn_is(&place.chat, 1, status);
        assert_eq!(stands(), (None, Some(turn)));
    }
    // The person pressed Stop, and the agent did.
    place.turn_is(&place.chat, 1, "completed");
    place
        .conn()
        .execute("UPDATE turns SET stop_reason='cancelled'", [])
        .unwrap();
    assert_eq!(stands(), (None, Some(Turn::Ended(Ending::Stopped))));
    // After a usage limit it goes on in another turn of the same message: the newest counts.
    place.turn(&place.chat, "p", PromptOrigin::Continuation, 2, at + 1);
    assert_eq!(stands(), (None, Some(Turn::Running)));
}

#[test]
fn a_failed_run_that_goes_on_takes_its_failure_back() {
    let place = place();
    let id = place.schedule(place.draft());
    let failures = || -> u32 {
        place
            .conn()
            .query_row("SELECT failures FROM schedules", [], |row| row.get(0))
            .unwrap()
    };
    let at = START + 60 * MINUTE;
    let run = place.begun(&id, at);
    place.taken(&run, "p", at);
    place.go(place.end(&run, Ending::Failed, at + 1));
    assert_eq!(failures(), 1);
    place.go(Command::Reopen {
        run_id: run.clone(),
    });
    assert_eq!(failures(), 0);
    let stored = place.read(&id, at).run.expect("the run");
    assert_eq!(
        (stored.state, stored.ended_at, stored.error),
        (RunState::Open, None, None)
    );
    // Its schedule has another run by now: the old one stays over.
    place.go(place.end(&run, Ending::Failed, at + 2));
    let newer = place.begun(&id, at + 60 * MINUTE);
    place.go(Command::Reopen { run_id: run });
    assert_eq!(place.read(&id, at).run.expect("the run").id, newer);
    assert_eq!(failures(), 1);
}

/// Ghost ended between sending the message and writing down that it was.
#[test]
fn the_message_of_a_run_is_found_when_nobody_wrote_it_down() {
    let place = place();
    let id = place.schedule(place.draft());
    let at = START + 60 * MINUTE;
    let run = place.begun(&id, at);
    let prompt = || place.read(&id, at).run.expect("the run").prompt_id;
    place.in_chat(&run, &place.chat, false);
    assert_eq!(prompt(), None);
    // What the person wrote there meanwhile is not it.
    place.queue(&place.chat, "mine", PromptOrigin::Person, false, at + 1);
    place.turn(&place.chat, "mine-too", PromptOrigin::Person, 1, at + 1);
    assert_eq!(prompt(), None);
    // Nor is that of a run before this one.
    place.turn(&place.chat, "yesterday", PromptOrigin::Schedule, 2, at - 1);
    assert_eq!(prompt(), None);
    place.turn(&place.chat, "begun", PromptOrigin::Schedule, 3, at + 2);
    assert_eq!(prompt().as_deref(), Some("begun"));
    place.queue(&place.chat, "waits", PromptOrigin::Schedule, false, at + 3);
    assert_eq!(prompt().as_deref(), Some("waits"));
}

#[test]
fn it_goes_on_in_its_chat_while_that_is_there_and_still_its_own() {
    let place = place();
    let same = || Draft {
        chat: ScheduleChat::Same,
        ..place.draft()
    };
    let id = place.schedule(same());
    let at = START + 60 * MINUTE;
    let keep = || {
        let run = place.begun(&id, at);
        place.in_chat(&run, &place.chat, true);
        place.go(Command::Taken {
            run_id: run.clone(),
            prompt_id: "p".into(),
            set: Some(ChatSet {
                access: Autonomy::Ask,
                model: None,
                effort: None,
            }),
            counted: None,
        });
        place.go(place.end(&run, Ending::Done, at));
        place
            .conn()
            .execute("DELETE FROM schedule_runs", [])
            .unwrap();
    };
    let chat = || place.read(&id, at).chat_id;
    keep();
    assert_eq!(chat().as_deref(), Some(place.chat.as_str()));
    assert!(place.read(&id, at).chat_set.is_some());
    for (away, back) in [
        ("archived=1", "archived=0"),
        ("deleted=1", "deleted=0"),
        ("active_agent='codex'", "active_agent='mock'"),
    ] {
        place
            .conn()
            .execute(&format!("UPDATE chats SET {away}"), [])
            .unwrap();
        assert_eq!(chat(), None, "{away}");
        place
            .conn()
            .execute(&format!("UPDATE chats SET {back}"), [])
            .unwrap();
        assert!(chat().is_some(), "{back}");
    }
    // A change of what it says stays in the chat; of where or with whom it works does not.
    let keeps = Draft {
        message: "Something else.".into(),
        access: Autonomy::AutoEdit,
        ..same()
    };
    place.save(Some(&id), keeps, at);
    assert!(chat().is_some());
    for other in [
        Draft {
            agent: "codex".into(),
            ..same()
        },
        Draft {
            worktree: true,
            ..same()
        },
        Draft {
            folder_id: None,
            ..same()
        },
        place.draft(),
    ] {
        place.save(Some(&id), same(), at);
        keep();
        assert!(chat().is_some());
        place.save(Some(&id), other.clone(), at);
        assert_eq!(chat(), None, "{other:?}");
    }
}

#[test]
fn a_deleted_schedule_takes_its_runs_along_and_leaves_its_chats() {
    let place = place();
    let id = place.schedule(place.draft());
    let run = place.begun(&id, START + 60 * MINUTE);
    place.in_chat(&run, &place.chat, true);
    place.go(Command::Delete { id });
    let count = |table: &str| -> i64 {
        place
            .conn()
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    };
    assert_eq!(
        (count("schedules"), count("schedule_runs"), count("chats")),
        (0, 0, 1)
    );
    // Its end, told afterwards, is nobody's business any more.
    assert_eq!(place.told(place.end(&run, Ending::Failed, START)), None);
}

#[test]
fn a_run_knows_when_its_chat_was_put_away() {
    let place = place();
    let id = place.schedule(place.draft());
    let run = place.begun(&id, START + 60 * MINUTE);
    place.in_chat(&run, &place.chat, false);
    let stands = || {
        let run = place.read(&id, START).run.expect("the run");
        (run.chat_id.is_some(), run.chat_left)
    };
    assert_eq!(stands(), (true, false));
    place
        .conn()
        .execute("UPDATE chats SET archived=1", [])
        .unwrap();
    assert_eq!(stands(), (true, true));
    place
        .conn()
        .execute("UPDATE chats SET deleted=1", [])
        .unwrap();
    assert_eq!(stands(), (false, true));
}

#[test]
fn old_runs_are_forgotten_but_never_one_that_goes() {
    let place = place();
    let id = place.schedule(place.draft());
    for day in 0..i64::from(RUNS_KEPT) + 5 {
        let at = START + day * limits::DAY;
        let run = place.begun(&id, at);
        place.go(place.end(&run, Ending::Done, at + 1));
    }
    let count: u32 = place
        .conn()
        .query_row("SELECT COUNT(*) FROM schedule_runs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, RUNS_KEPT);
}

/// Every look reads this, in the writer's line, whose tables grow: nothing in it may walk one.
#[test]
fn every_question_has_an_index() {
    let place = place();
    let plan = |sql: &str| -> String {
        let mut query = place
            .conn()
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        let blanks = vec![rusqlite::types::Null; query.parameter_count()];
        query
            .query_map(rusqlite::params_from_iter(blanks), |row| {
                row.get::<_, String>(3)
            })
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>()
            .join("; ")
    };
    // The schedules themselves are 30 at most.
    let list = plan(&format!("{SELECT} ORDER BY s.created_at, s.id"));
    assert_eq!(list.matches("SCAN").count(), 1, "{list}");
    assert!(list.contains("SCAN s"), "{list}");
    // Removing a chat, a project or a folder asks for what points to it.
    for key in [
        "SELECT 1 FROM schedules WHERE project_id=?1",
        "SELECT 1 FROM schedules WHERE folder_id=?1",
        "SELECT 1 FROM schedules WHERE chat_id=?1",
        "SELECT 1 FROM schedule_runs WHERE chat_id=?1",
        "SELECT 1 FROM schedule_runs WHERE schedule_id=?1",
    ] {
        assert!(plan(key).starts_with("SEARCH"), "{key}: {}", plan(key));
    }
}

#[test]
fn a_bot_can_prepare_only_a_paused_ask_schedule_in_the_chosen_project() {
    let place = place();
    let create = |project: &str, access| {
        place.go(Command::Save {
            paused_in: Some(project.into()),
            id: None,
            draft: Box::new(Draft {
                access,
                ..place.draft()
            }),
            now: START,
        })
    };
    assert_eq!(refusal(create("another", Autonomy::Ask)), NOT_HERE);
    assert_eq!(
        refusal(create(&place.project, Autonomy::FullAuto)),
        NOT_HERE
    );
    let Reply::Saved(id) = create(&place.project, Autonomy::Ask) else {
        panic!("a schedule")
    };
    assert!(!place.read(&id, START).enabled);
    let switch = |project: &str, enabled| {
        place.go(Command::Enable {
            project: Some(project.into()),
            id: id.clone(),
            enabled,
            now: START + MINUTE,
        })
    };
    assert_eq!(refusal(switch(&place.project, true)), NOT_HERE);
    assert!(matches!(place.enable(&id, true, START), Reply::Done));
    assert_eq!(refusal(switch("another", false)), NOT_HERE);
    assert!(place.read(&id, START).enabled);
    assert!(matches!(switch(&place.project, false), Reply::Done));
    assert!(!place.read(&id, START).enabled);
}
