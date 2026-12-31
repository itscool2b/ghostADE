//! Chats set aside until later: when they leave, and what brings them back, with scripted agents,
//! through restarts and crashes. The rule itself is tested case by case beside it
//! (`session::snooze`).
#![cfg(test)]

mod support;

use std::sync::Arc;
use std::time::Duration;

use ghost_core::session::SessionError;
use ghost_core::time::now_millis;
use ghost_drivers::driver::{DriverError, DriverEvent, DriverExit};
use ghost_drivers::testing::{CommandMatch, ScriptHandle, ScriptedDriver, Step};
use ghost_protocol::session::{ChatStatusUpdate, ChatSummary};
use ghost_protocol::workspace::{Snooze, WorkspaceFilter};
use ghost_protocol::{
    ErrorKind, Millis, PromptOrigin, SessionStatus, StopReason, ToolKind, UiAnswer, UiPrompt,
    UiRequest,
};
use support::*;

const HOUR: Millis = 3_600_000;

fn tomorrow() -> Option<Millis> {
    Some(now_millis() + 24 * HOUR)
}

/// An agent that takes a prompt and works until it is told otherwise. Two chats never share a
/// session of their agent's, so each is given its name.
fn working(session: &str) -> (ScriptedDriver, ScriptHandle) {
    ScriptedDriver::new(vec![
        ready_step(session),
        Step::Expect(CommandMatch::Prompt),
        Step::Wait(Duration::from_secs(36_000)),
    ])
}

/// An agent that answers each of `turns` prompts a second after it came.
fn answering(session: &str, turns: usize) -> ScriptedDriver {
    let mut steps = vec![ready_step(session)];
    for _ in 0..turns {
        steps.extend([
            Step::Expect(CommandMatch::Prompt),
            Step::Wait(Duration::from_secs(1)),
            Step::EndTurn {
                stop_reason: StopReason::EndTurn,
                usage: None,
                error: None,
            },
        ]);
    }
    steps.push(Step::Wait(Duration::from_secs(36_000)));
    ScriptedDriver::new(steps).0
}

fn asks(id: &str) -> DriverEvent {
    DriverEvent::Permission {
        turn: None,
        request: permission(id, Some(ToolKind::Execute)),
    }
}

fn question(id: &str) -> DriverEvent {
    DriverEvent::UiRequest {
        turn: None,
        request: UiRequest {
            request_id: id.into(),
            prompt: UiPrompt::Confirm {
                message: "It takes an hour. Shall I?".into(),
            },
        },
    }
}

/// A chat whose agent is at work.
async fn at_work(h: &Harness) -> ChatSummary {
    let chat = h.chat().await;
    h.status(&chat.id, SessionStatus::Ready).await;
    h.manager.send(&chat.id, "work".into()).await.expect("send");
    h.status(&chat.id, SessionStatus::Running).await;
    chat
}

/// The chat as every list reads it.
async fn listed(h: &Harness, chat: &str) -> ChatSummary {
    let chats = h.manager.chats().await.expect("the chats");
    let found = chats.into_iter().find(|entry| entry.id == chat);
    found.expect("a chat that is set aside is still listed")
}

/// Says the same in every place: the list, the workspace and the last update.
async fn snoozed(h: &Harness, chat: &str) -> Option<Snooze> {
    let snoozed = listed(h, chat).await.snoozed;
    let workspace = h
        .manager
        .workspace_snapshot(WorkspaceFilter::default())
        .await
        .expect("the workspace");
    let entry = workspace
        .chats
        .iter()
        .find(|entry| entry.chat.id == chat)
        .expect("in the workspace");
    assert_eq!(entry.chat.snoozed, snoozed);
    assert_eq!(entry.marks.snoozed, snoozed);
    snoozed
}

/// Lets the real clock reach `time` while everything goes on on the test's own. A chat is set aside
/// by the real one, and the test's would run through any patience before it.
async fn reach(time: Millis) {
    while now_millis() < time {
        std::thread::sleep(Duration::from_millis(5));
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Waits for the update that brings the chat back; returns it.
async fn back(h: &Harness, chat: &str) -> ChatStatusUpdate {
    let statuses = Arc::clone(&h.statuses);
    let id = chat.to_owned();
    eventually("the chat is back", move || {
        statuses
            .last(&id)
            .is_some_and(|update| update.snoozed.is_none())
    })
    .await;
    assert_eq!(snoozed(h, chat).await, None);
    let updates = h.statuses.all(chat);
    let last_aside = updates
        .iter()
        .rposition(|update| update.snoozed.is_some())
        .expect("it was set aside");
    updates[last_aside + 1].clone()
}

/// Lets some of the agents' time pass, less than it takes until one that idles is stopped. The wall
/// clock, which snoozes go by, stands still.
async fn a_while() {
    tokio::time::sleep(Duration::from_secs(240)).await;
}

#[tokio::test(start_paused = true)]
async fn a_chat_leaves_when_it_is_set_aside_and_its_agent_goes_on() {
    let (driver, handle) = working("a");
    let h = Harness::new(vec![driver]);
    let chat = h.chat().await;
    h.status(&chat.id, SessionStatus::Ready).await;
    h.manager.send(&chat.id, "one".into()).await.expect("send");
    h.status(&chat.id, SessionStatus::Running).await;
    // Keep both turns under our control. Paused Tokio time can advance during a store read.
    let turn_id = prompt_turn(&handle).await;
    let until = tomorrow();
    let before = listed(&h, &chat.id).await.updated_at;
    let answer = h
        .manager
        .chat_snooze(&chat.id, until)
        .await
        .expect("set aside");
    assert_eq!(answer.marks.snoozed.and_then(|snooze| snooze.until), until);
    assert_eq!(answer.chat.snoozed, answer.marks.snoozed);
    assert_eq!(answer.chat.updated_at, before, "nothing new is in it");
    assert_eq!(
        h.statuses.last(&chat.id).and_then(|update| update.snoozed),
        answer.chat.snoozed,
        "whoever listens hears of it without asking"
    );
    // Its agent is done. The person said when they want to look.
    handle.emit(ended(&turn_id, StopReason::EndTurn));
    h.status(&chat.id, SessionStatus::Ready).await;
    a_while().await;
    assert_eq!(snoozed(&h, &chat.id).await, answer.chat.snoozed);
    // What Ghost sends by itself does not count as the person's.
    h.manager
        .send_from(&chat.id, "It is nine.".into(), PromptOrigin::Schedule)
        .await
        .expect("send");
    let turn_id = prompt_turn(&handle).await;
    handle.emit(ended(&turn_id, StopReason::EndTurn));
    h.status(&chat.id, SessionStatus::Ready).await;
    a_while().await;
    assert_eq!(snoozed(&h, &chat.id).await, answer.chat.snoozed);
}

#[tokio::test(start_paused = true)]
async fn until_it_needs_me_ends_with_the_last_thing_the_agent_had_to_do() {
    let h = Harness::new(vec![answering("a", 2)]);
    let chat = at_work(&h).await;
    h.manager
        .send(&chat.id, "and then this".into())
        .await
        .expect("send");
    h.manager
        .chat_snooze(&chat.id, None)
        .await
        .expect("set aside");
    let update = back(&h, &chat.id).await;
    assert_eq!(update.status, SessionStatus::Ready);
    // One update says both, so whoever tells the person that it is done need not wait for another.
    let updates = h.statuses.all(&chat.id);
    let last_aside = updates.iter().rfind(|update| update.snoozed.is_some());
    assert_eq!(
        last_aside.map(|update| update.status),
        Some(SessionStatus::Running)
    );
    assert!(now_millis() - update.updated_at < 60_000);
    let turns = h.stored(&chat.id).await;
    assert_eq!(
        kinds(&turns)
            .iter()
            .filter(|kind| **kind == "turn_ended")
            .count(),
        2,
        "it waited for what stood in the queue"
    );
}

#[tokio::test(start_paused = true)]
async fn a_chat_that_does_nothing_waits_until_something_happens() {
    let h = Harness::new(vec![answering("a", 1)]);
    let chat = h.chat().await;
    h.status(&chat.id, SessionStatus::Ready).await;
    h.manager
        .chat_snooze(&chat.id, None)
        .await
        .expect("set aside");
    a_while().await;
    assert!(snoozed(&h, &chat.id).await.is_some());
    // A comment on its pull request, say: its agent works, and what it did is news.
    h.manager
        .send_from(
            &chat.id,
            "A comment came.".into(),
            PromptOrigin::PullRequest,
        )
        .await
        .expect("send");
    let update = back(&h, &chat.id).await;
    assert_eq!(update.status, SessionStatus::Ready);
}

#[tokio::test(start_paused = true)]
async fn it_comes_back_when_its_agent_asks_something_new() {
    for event in [asks("new"), question("new")] {
        let (driver, handle) = working("a");
        let h = Harness::new(vec![driver]);
        let chat = at_work(&h).await;
        // One question is open, and the person sets the chat aside with it.
        handle.emit(asks("old"));
        let statuses = Arc::clone(&h.statuses);
        let id = chat.id.clone();
        eventually("it asks", move || {
            statuses
                .last(&id)
                .is_some_and(|update| update.needs_attention)
        })
        .await;
        h.manager
            .chat_snooze(&chat.id, tomorrow())
            .await
            .expect("set aside with a question");
        a_while().await;
        assert!(snoozed(&h, &chat.id).await.is_some(), "it is known");
        handle.emit(event);
        let update = back(&h, &chat.id).await;
        assert!(update.needs_attention);
    }
}

#[tokio::test(start_paused = true)]
async fn it_comes_back_when_its_agent_cannot_go_on() {
    let error = |kind| DriverError {
        kind,
        message: "That did not work.".into(),
        detail: None,
    };
    let turn = |kind| {
        vec![
            ready_step("n1"),
            Step::Expect(CommandMatch::Prompt),
            Step::Wait(Duration::from_secs(60)),
            Step::EndTurn {
                stop_reason: StopReason::Error,
                usage: None,
                error: Some(error(kind)),
            },
            // Only one that needs a sign-in is stopped.
            Step::Expect(CommandMatch::Shutdown),
            Step::Exit(DriverExit::Closed),
        ]
    };
    let crash = vec![
        ready_step("n1"),
        Step::Expect(CommandMatch::Prompt),
        Step::Wait(Duration::from_secs(60)),
        Step::Exit(DriverExit::Crashed {
            exit: None,
            stderr_tail: String::new(),
        }),
    ];
    for (what, steps) in [
        ("an error", turn(ErrorKind::AgentError)),
        ("a usage limit", turn(ErrorKind::UsageLimit)),
        ("a sign-in", turn(ErrorKind::AuthRequired)),
        ("a crash", crash),
    ] {
        let h = Harness::new(vec![ScriptedDriver::new(steps).0]);
        let chat = at_work(&h).await;
        h.manager
            .chat_snooze(&chat.id, tomorrow())
            .await
            .expect("set aside");
        back(&h, &chat.id).await;
        // It is back once. Set aside as it is now, it stays away.
        h.manager
            .chat_snooze(&chat.id, tomorrow())
            .await
            .unwrap_or_else(|error| panic!("{what}: {error}"));
        a_while().await;
        assert!(snoozed(&h, &chat.id).await.is_some(), "{what}");
    }
}

#[tokio::test(start_paused = true)]
async fn what_the_person_does_in_it_brings_it_back() {
    let (driver, handle) = working("a");
    let h = Harness::new(vec![driver]);
    let chat = at_work(&h).await;
    let again = async || {
        h.manager
            .chat_snooze(&chat.id, tomorrow())
            .await
            .expect("set aside");
        a_while().await;
        assert!(snoozed(&h, &chat.id).await.is_some());
    };
    again().await;
    h.manager.send(&chat.id, "also".into()).await.expect("send");
    back(&h, &chat.id).await;

    // Reading it is not enough.
    again().await;
    h.queue(&chat.id).await;
    h.history(&chat.id).await;
    a_while().await;
    assert!(snoozed(&h, &chat.id).await.is_some());

    handle.emit(question("q"));
    back(&h, &chat.id).await;
    again().await;
    h.manager
        .respond_ui(&chat.id, "q", Some(UiAnswer::Confirm { yes: true }))
        .await
        .expect("answer");
    back(&h, &chat.id).await;

    handle.emit(asks("p"));
    let statuses = Arc::clone(&h.statuses);
    let id = chat.id.clone();
    eventually("it asks", move || {
        statuses
            .last(&id)
            .is_some_and(|update| update.needs_attention)
    })
    .await;
    again().await;
    h.manager
        .respond_permission(&chat.id, "p", Some("once".into()))
        .await
        .expect("answer");
    back(&h, &chat.id).await;

    again().await;
    let woken = h.manager.chat_wake(&chat.id).await.expect("by hand");
    assert_eq!(woken.marks.snoozed, None);
    assert_eq!(snoozed(&h, &chat.id).await, None);
    let on_top = listed(&h, &chat.id).await.updated_at;
    assert!(now_millis() - on_top < 60_000, "it stands on top");
    // Bringing back what is here already changes nothing.
    h.manager.chat_wake(&chat.id).await.expect("by hand");
    assert_eq!(listed(&h, &chat.id).await.updated_at, on_top);
}

#[tokio::test(start_paused = true)]
async fn pinning_and_archiving_bring_it_back_and_renaming_does_not() {
    let h = Harness::new(vec![answering("a", 1)]);
    let chat = h.chat().await;
    h.status(&chat.id, SessionStatus::Ready).await;
    let aside = async || {
        h.manager
            .chat_snooze(&chat.id, tomorrow())
            .await
            .expect("set aside")
    };
    aside().await;
    h.manager
        .chat_rename(&chat.id, "A better name")
        .await
        .expect("rename");
    assert!(snoozed(&h, &chat.id).await.is_some());
    h.manager.chat_pin(&chat.id, true).await.expect("pin");
    assert_eq!(snoozed(&h, &chat.id).await, None);
    let pinned = aside().await;
    assert!(pinned.pinned, "it comes back pinned");
    h.manager
        .chat_archive(&chat.id, true)
        .await
        .expect("archive");
    assert_eq!(
        h.statuses.last(&chat.id).and_then(|update| update.snoozed),
        None
    );
    let refusal = h.manager.chat_snooze(&chat.id, None).await;
    assert!(
        matches!(&refusal, Err(error) if error.to_string().contains("Restore it")),
        "{refusal:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_time_that_makes_no_sense_is_refused() {
    let h = Harness::new(vec![answering("a", 1)]);
    let chat = h.chat().await;
    h.status(&chat.id, SessionStatus::Ready).await;
    for (until, words) in [
        (now_millis() - 1, "has passed"),
        (0, "has passed"),
        (Millis::MIN, "has passed"),
        (now_millis() + 400 * 24 * HOUR, "within a year"),
        (Millis::MAX, "within a year"),
    ] {
        let refusal = h.manager.chat_snooze(&chat.id, Some(until)).await;
        assert!(
            matches!(&refusal, Err(SessionError::Organization(message)) if message.contains(words)),
            "{until}: {refusal:?}"
        );
    }
    assert_eq!(snoozed(&h, &chat.id).await, None);
    assert!(h.manager.chat_snooze("no such chat", None).await.is_err());
    assert!(h.manager.chat_wake("no such chat").await.is_err());
}

/// Ghost stops an agent that idles for long. That is no news for anybody.
#[tokio::test(start_paused = true)]
async fn an_agent_that_is_put_to_rest_brings_nothing_back() {
    for until in [None, tomorrow()] {
        let (driver, _) = ScriptedDriver::new(vec![
            ready_step("n1"),
            Step::Expect(CommandMatch::Shutdown),
            Step::Exit(DriverExit::Closed),
        ]);
        let h = Harness::new(vec![driver]);
        let chat = h.chat().await;
        h.status(&chat.id, SessionStatus::Ready).await;
        h.manager
            .chat_snooze(&chat.id, until)
            .await
            .expect("set aside");
        h.manager.stop(&chat.id).await.expect("stop");
        h.status(&chat.id, SessionStatus::Stopped).await;
        a_while().await;
        assert!(snoozed(&h, &chat.id).await.is_some());
    }
}

/// "Until it needs me" makes no sense where it does already. A time does.
#[tokio::test(start_paused = true)]
async fn a_chat_that_needs_the_person_is_only_set_aside_until_a_time() {
    let (driver, handle) = working("a");
    let h = Harness::new(vec![driver]);
    let chat = at_work(&h).await;
    handle.emit(question("q"));
    let statuses = Arc::clone(&h.statuses);
    let id = chat.id.clone();
    eventually("it asks", move || {
        statuses
            .last(&id)
            .is_some_and(|update| update.needs_attention)
    })
    .await;
    let refusal = h.manager.chat_snooze(&chat.id, None).await;
    assert!(
        matches!(&refusal, Err(error) if error.to_string().contains("needs you already")),
        "{refusal:?}"
    );
    assert_eq!(snoozed(&h, &chat.id).await, None);
    h.manager
        .chat_snooze(&chat.id, tomorrow())
        .await
        .expect("until a time");
    assert!(snoozed(&h, &chat.id).await.is_some());
}

/// The clock is the computer's, so this waits a moment of real time.
#[tokio::test(start_paused = true)]
async fn it_comes_back_at_its_time() {
    let h = Harness::new(vec![answering("a", 1), answering("b", 1)]);
    let first = h.chat().await;
    let second = h.chat().await;
    h.status(&first.id, SessionStatus::Ready).await;
    h.status(&second.id, SessionStatus::Ready).await;
    h.manager.follow_snoozes();
    h.manager.follow_snoozes();
    // Nothing was set aside when it began to look, and the later one was set first.
    h.manager
        .chat_snooze(&second.id, tomorrow())
        .await
        .expect("set aside");
    let until = now_millis() + 400;
    h.manager
        .chat_snooze(&first.id, Some(until))
        .await
        .expect("set aside");
    reach(until).await;
    let update = back(&h, &first.id).await;
    assert!(
        update.updated_at >= until,
        "not before, and on top, like one that got something"
    );
    assert!(snoozed(&h, &second.id).await.is_some());
    // It is told once.
    a_while().await;
    let told = h.statuses.all(&first.id);
    let last_aside = told.iter().rposition(|update| update.snoozed.is_some());
    assert_eq!(last_aside.map(|at| told.len() - at - 1), Some(1));
}

#[tokio::test(start_paused = true)]
async fn a_time_that_passed_while_ghost_was_closed_brings_it_back_at_the_start() {
    let h = Harness::new(vec![answering("a", 1), answering("b", 1)]);
    let due = h.chat().await;
    let later = h.chat().await;
    h.status(&due.id, SessionStatus::Ready).await;
    h.status(&later.id, SessionStatus::Ready).await;
    let until = now_millis() + 300;
    h.manager
        .chat_snooze(&due.id, Some(until))
        .await
        .expect("set aside");
    let kept = h
        .manager
        .chat_snooze(&later.id, tomorrow())
        .await
        .expect("set aside")
        .marks
        .snoozed;
    let h = h.restart(Vec::new(), Options::default()).await;
    reach(until).await;
    // Before anything looked at the clock the lists are right already.
    assert_eq!(snoozed(&h, &due.id).await, None);
    assert_eq!(snoozed(&h, &later.id).await, kept);
    h.manager.follow_snoozes();
    let statuses = Arc::clone(&h.statuses);
    let id = due.id.clone();
    eventually("it stands on top", move || {
        statuses
            .last(&id)
            .is_some_and(|update| update.updated_at >= until)
    })
    .await;
    assert_eq!(snoozed(&h, &later.id).await, kept);
    // And for good: the next start finds nothing of it.
    let h = h.restart(Vec::new(), Options::default()).await;
    assert_eq!(snoozed(&h, &due.id).await, None);
    assert_eq!(snoozed(&h, &later.id).await, kept);
}

/// However Ghost ended in the middle of the turn, the agent is not going on with it. Nothing else
/// would ever bring that chat back.
#[tokio::test(start_paused = true)]
async fn until_it_needs_me_ends_with_the_turn_ghost_was_closed_in() {
    for crash in [false, true] {
        let h = Harness::new(vec![answering("a", 0), working("b").0, working("c").0]);
        let idle = h.chat().await;
        h.status(&idle.id, SessionStatus::Ready).await;
        let working = at_work(&h).await;
        let timed = at_work(&h).await;
        // What the actors saved reached the store.
        tokio::time::sleep(Duration::from_secs(1)).await;
        for (chat, until) in [(&idle, None), (&working, None), (&timed, tomorrow())] {
            h.manager
                .chat_snooze(&chat.id, until)
                .await
                .expect("set aside");
        }
        let h = if crash {
            h.crash_and_restart(Vec::new(), Options::default()).await
        } else {
            h.restart(Vec::new(), Options::default()).await
        };
        assert_eq!(snoozed(&h, &working.id).await, None, "crash: {crash}");
        h.manager.follow_snoozes();
        a_while().await;
        let update = h.statuses.last(&working.id).expect("told");
        assert_eq!(update.snoozed, None);
        assert!(now_millis() - update.updated_at < 60_000, "on top");
        assert!(snoozed(&h, &idle.id).await.is_some(), "nothing happened");
        assert!(
            snoozed(&h, &timed.id).await.is_some(),
            "the person said when they want it back"
        );
    }
}

/// Another time takes the place of the first, also while the first is due.
#[tokio::test(start_paused = true)]
async fn it_can_be_set_aside_for_longer() {
    let h = Harness::new(vec![answering("a", 1)]);
    let chat = h.chat().await;
    h.status(&chat.id, SessionStatus::Ready).await;
    h.manager.follow_snoozes();
    h.manager
        .chat_snooze(&chat.id, Some(now_millis() + 200))
        .await
        .expect("set aside");
    let until = tomorrow();
    h.manager
        .chat_snooze(&chat.id, until)
        .await
        .expect("for longer");
    std::thread::sleep(Duration::from_millis(300));
    a_while().await;
    assert_eq!(
        snoozed(&h, &chat.id).await.and_then(|snooze| snooze.until),
        until
    );
}
