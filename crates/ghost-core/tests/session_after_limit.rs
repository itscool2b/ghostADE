//! A chat that a usage limit stopped goes on by itself once the limit is over
//! (session/after_limit.rs): what each choice in Settings and the one press in the card do, that
//! the time outlives a closed Ghost, what calls it off, that several chats go one after another,
//! and that a session never gets the prompt it already holds a second time.
#![cfg(test)]

mod support;

use std::sync::Arc;
use std::time::Duration;

use ghost_core::agent_accounts::{AgentAccountsStore, TokenVault};
use ghost_drivers::driver::{DriverError, DriverEvent, DriverExit, LoggedCommand};
use ghost_drivers::testing::{CommandMatch, ScriptHandle, ScriptedDriver, Step};
use ghost_protocol::session::ChatSnapshot;
use ghost_protocol::{
    ErrorKind, GhostEvent, GoesOn, LimitKind, LimitWindow, Millis, NoticeLevel, PromptOrigin,
    SessionStatus, StopReason, UsageLimit,
};
use support::accounts::*;
use support::*;

const MINUTE: Millis = 60_000;
const HOUR: Millis = 60 * MINUTE;
const DAY: Millis = 24 * HOUR;
/// Ghost goes on this long after the reset an agent named.
const MARGIN: Millis = 2 * MINUTE;
/// The clock looks this often.
const ROUND: Duration = Duration::from_secs(20);

const WENT_ON: &str = "Went on after the limit.";

fn options() -> Options {
    Options {
        agents: vec![claude()],
        ..Options::default()
    }
}

/// The agent ends when Ghost asks it to.
fn closes() -> Vec<Step> {
    vec![
        Step::Expect(CommandMatch::Shutdown),
        Step::Exit(DriverExit::Closed),
    ]
}

/// An agent whose first turn a limit ends, and which then plays `rest` on the same process.
fn limited_then(rest: Vec<Step>) -> (ScriptedDriver, ScriptHandle) {
    limited_in("n1", rest)
}

/// The same with a session of this name: no two chats share one.
fn limited_in(session: &str, rest: Vec<Step>) -> (ScriptedDriver, ScriptHandle) {
    let mut turns = limit_turn();
    turns.extend(rest);
    ScriptedDriver::new(script(ready_step(session), turns))
}

/// The time of day is now this long after the limit's reset.
fn clock(h: &Harness, after_reset: Millis) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("a clock after 1970")
        .as_millis() as Millis;
    h.manager.pretend_later(RESETS + after_reset - now);
}

/// A tenth of one of the clock's rounds. The profile's writer is a thread of its own, which a
/// test's paused time does not wait for: it gets real time in between.
async fn step() {
    tokio::time::sleep(ROUND / 10).await;
    tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(2)))
        .await
        .expect("real time");
}

/// Lets this many of the clock's rounds pass.
async fn rounds(count: u32) {
    for _ in 0..count * 10 {
        step().await;
    }
}

/// Lets the clock go on until `condition` holds.
async fn until(what: &str, condition: impl Fn() -> bool) {
    for _ in 0..2_000 {
        if condition() {
            return;
        }
        step().await;
    }
    panic!("timed out waiting until {what}");
}

/// Lets the clock go on until the agent got this many prompts in all.
async fn until_sent(handle: &ScriptHandle, count: usize) {
    until(&format!("prompt {count} is sent"), || {
        sent(handle).len() >= count
    })
    .await;
    assert_eq!(sent(handle).len(), count, "{:?}", sent(handle));
}

/// The text of every prompt the agent got so far.
fn sent(handle: &ScriptHandle) -> Vec<String> {
    handle
        .commands()
        .iter()
        .filter(|command| matches!(command, LoggedCommand::Prompt { .. }))
        .map(prompt_text)
        .collect()
}

async fn look(h: &Harness, chat: &str) -> ChatSnapshot {
    let attach = h
        .manager
        .attach(chat, Sink::new("look"))
        .await
        .expect("attach");
    h.manager.detach(&attach.subscription_id);
    attach.snapshot
}

/// When the chat goes on by itself, as its row in the list says.
fn row(h: &Harness, chat: &str) -> Option<Millis> {
    h.statuses.last(chat).and_then(|update| update.goes_on_at)
}

fn planned(at: Millis) -> Option<Box<GoesOn>> {
    Some(Box::new(GoesOn { at, planned: true }))
}

fn offered(at: Millis) -> Option<Box<GoesOn>> {
    Some(Box::new(GoesOn { at, planned: false }))
}

/// A new chat that said "hello" and met the limit, and its prompt's id.
async fn stopped_by_limit(h: &Harness) -> (String, String) {
    let chat = h.chat_with("claude").await.id;
    h.status(&chat, SessionStatus::Ready).await;
    let ack = h.manager.send(&chat, "hello".into()).await.expect("send");
    held(h, &chat).await;
    (chat, ack.prompt_id)
}

async fn notices(h: &Harness, chat: &str) -> Vec<String> {
    h.stored(chat)
        .await
        .into_iter()
        .filter_map(|event| match event {
            GhostEvent::Notice { message, .. } => Some(message),
            _ => None,
        })
        .collect()
}

fn went_on(notices: &[String]) -> usize {
    notices.iter().filter(|said| *said == WENT_ON).count()
}

/// The last prompt the agent got is the short continuation, without the words it stands for.
fn is_continuation(handle: &ScriptHandle) {
    let sent = sent(handle);
    let last = sent.last().expect("a prompt");
    assert!(last.contains(CONTINUATION), "{last}");
    assert!(!last.contains("hello"), "never asked twice: {last}");
}

/// "Wait and go on": the limit plans it, a little after the reset the agent named, and the chat's
/// row says when. Then the chat goes on where it stopped, once, and says so.
#[tokio::test(start_paused = true)]
async fn a_chat_waits_for_the_reset_and_goes_on_where_it_stopped() {
    let (driver, handle) = limited_then(done_turn());
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, prompt) = stopped_by_limit(&h).await;
    let waits = look(&h, &chat).await;
    assert_eq!(waits.session.goes_on, planned(RESETS + MARGIN));
    assert_eq!(waits.session.usage_limit, Some(Box::new(limit())));
    assert_eq!(row(&h, &chat), Some(RESETS + MARGIN));

    // The agent's clock and this computer's differ: a minute after the reset is too early.
    clock(&h, MINUTE);
    rounds(4).await;
    assert_eq!(sent(&handle).len(), 1);
    assert_eq!(row(&h, &chat), Some(RESETS + MARGIN));

    clock(&h, 3 * MINUTE);
    until_sent(&handle, 2).await;
    is_continuation(&handle);
    assert_eq!(h.factory.setups().len(), 1, "on the same process");
    h.status(&chat, SessionStatus::Ready).await;
    let after = look(&h, &chat).await;
    assert_eq!(after.session.usage_limit, None);
    assert_eq!(after.session.goes_on, None);
    assert!(after.queue.is_empty());
    assert_eq!(row(&h, &chat), None);

    // The chat says it once, right before the turn it began.
    let stored = h.stored(&chat).await;
    let said = stored
        .iter()
        .position(|event| matches!(event, GhostEvent::Notice { message, .. } if message == WENT_ON))
        .expect("the chat says so");
    let began = stored
        .iter()
        .position(|event| matches!(event, GhostEvent::TurnStarted { prompt_id: Some(id), origin: Some(PromptOrigin::Continuation), .. } if *id == prompt))
        .expect("the continuation's turn");
    assert!(said < began, "{said} {began}");
    assert_eq!(notices(&h, &chat).await, [WENT_ON]);

    // And that was it.
    clock(&h, DAY);
    rounds(4).await;
    assert_eq!(sent(&handle).len(), 2);
}

/// "Ask me", as for everybody who never chose anything: the card says when it can go on, and
/// nothing goes by itself.
#[tokio::test(start_paused = true)]
async fn without_the_setting_the_chat_waits_for_the_person() {
    let (driver, handle) = limited_then(done_turn());
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(false);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    assert_eq!(
        look(&h, &chat).await.session.goes_on,
        offered(RESETS + MARGIN)
    );
    assert_eq!(row(&h, &chat), None);
    clock(&h, HOUR);
    rounds(5).await;
    assert_eq!(sent(&handle).len(), 1);
    // The card stays, and says that the chat can go on now.
    let later = look(&h, &chat).await;
    assert_eq!(later.session.usage_limit, Some(Box::new(limit())));
    assert_eq!(later.session.goes_on, offered(RESETS + MARGIN));

    h.manager.resume_queue(&chat).await.expect("Go on now");
    until_sent(&handle, 2).await;
    is_continuation(&handle);
    assert_eq!(
        went_on(&notices(&h, &chat).await),
        0,
        "the person did, not Ghost"
    );
}

/// "Go on at 14:05" is for one chat, whatever the setting says; its Cancel takes it back, and it
/// can be asked for again.
#[tokio::test(start_paused = true)]
async fn the_person_asks_for_one_chat_alone() {
    let (first, first_handle) = limited_in("n1", done_turn());
    let (second, second_handle) = limited_in("n2", done_turn());
    let h = Harness::with(vec![first, second], options());
    h.manager.set_wait_for_limit_reset(false);
    clock(&h, -HOUR);
    let (asked, _) = stopped_by_limit(&h).await;
    let (other, _) = stopped_by_limit(&h).await;

    h.manager
        .go_on_after_limit(&asked, true)
        .await
        .expect("Go on at");
    assert_eq!(row(&h, &asked), Some(RESETS + MARGIN));
    h.manager
        .go_on_after_limit(&asked, false)
        .await
        .expect("Cancel");
    assert_eq!(row(&h, &asked), None);
    assert_eq!(
        look(&h, &asked).await.session.goes_on,
        offered(RESETS + MARGIN)
    );
    h.manager
        .go_on_after_limit(&asked, true)
        .await
        .expect("Go on at, again");

    clock(&h, 3 * MINUTE);
    until_sent(&first_handle, 2).await;
    is_continuation(&first_handle);
    rounds(3).await;
    assert_eq!(sent(&second_handle).len(), 1);
    assert_eq!(
        look(&h, &other).await.session.goes_on,
        offered(RESETS + MARGIN)
    );

    // Nothing holds the first chat any more.
    let refused = h
        .manager
        .go_on_after_limit(&asked, true)
        .await
        .expect_err("nothing to go on with");
    assert!(
        refused
            .to_string()
            .contains("does not wait for a usage limit"),
        "{refused}"
    );
}

/// Ghost offers nothing it cannot keep: an agent that did not say when its limit ends.
#[tokio::test(start_paused = true)]
async fn a_limit_without_a_reset_is_left_to_the_person() {
    let (driver, handle) = ScriptedDriver::new(script(
        ready_step("n1"),
        vec![
            Step::Expect(CommandMatch::Prompt),
            Step::Emit(DriverEvent::UsageLimit(UsageLimit {
                resets_at: None,
                ..limit()
            })),
            limit_end(),
        ],
    ));
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(true);
    let (chat, _) = stopped_by_limit(&h).await;
    assert_eq!(look(&h, &chat).await.session.goes_on, None);
    assert_eq!(row(&h, &chat), None);
    let refused = h
        .manager
        .go_on_after_limit(&chat, true)
        .await
        .expect_err("Ghost cannot know when");
    assert!(
        refused
            .to_string()
            .contains("Claude Code did not say when its usage limit ends"),
        "{refused}"
    );
    clock(&h, DAY);
    rounds(4).await;
    assert_eq!(sent(&handle).len(), 1);
}

/// The time is the last reset of what is used up: a five-hour window that resets at noon does not
/// help while the week is full until Friday.
#[tokio::test(start_paused = true)]
async fn a_full_week_is_waited_for_too() {
    let week = RESETS + 2 * DAY;
    let window = |kind, resets_at| LimitWindow {
        label: "a window".into(),
        used_percent: 100.0,
        resets_at: Some(resets_at),
        kind,
        model: None,
        active: true,
        severity: ghost_protocol::LimitSeverity::Critical,
    };
    let mut turns = vec![
        Step::Expect(CommandMatch::Prompt),
        Step::Emit(DriverEvent::Event {
            turn: None,
            event: GhostEvent::LimitsUpdated {
                windows: vec![
                    window(LimitKind::Session, RESETS),
                    window(LimitKind::Week, week),
                ],
            },
        }),
        Step::Emit(DriverEvent::UsageLimit(limit())),
        limit_end(),
    ];
    turns.extend(done_turn());
    let (driver, handle) = ScriptedDriver::new(script(ready_step("n1"), turns));
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    assert_eq!(row(&h, &chat), Some(week + MARGIN));
    clock(&h, HOUR);
    rounds(4).await;
    assert_eq!(sent(&handle).len(), 1);
    clock(&h, 2 * DAY + 3 * MINUTE);
    until_sent(&handle, 2).await;
    is_continuation(&handle);
}

/// In the moment itself the account is looked at again: what another chat used up meanwhile is
/// waited for, and nothing is sent into a full account.
#[tokio::test(start_paused = true)]
async fn an_account_that_filled_up_meanwhile_moves_the_time() {
    let (first, handle) = limited_then(done_turn());
    let (second, other) = ScriptedDriver::new(script(ready_step("n2"), Vec::new()));
    let h = Harness::with(vec![first, second], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    assert_eq!(row(&h, &chat), Some(RESETS + MARGIN));

    let neighbour = h.chat_with("claude").await.id;
    h.status(&neighbour, SessionStatus::Ready).await;
    other.emit(DriverEvent::Event {
        turn: None,
        event: GhostEvent::LimitsUpdated {
            windows: vec![LimitWindow {
                label: "Week".into(),
                used_percent: 100.0,
                resets_at: Some(RESETS + DAY),
                kind: LimitKind::Week,
                model: None,
                active: true,
                severity: ghost_protocol::LimitSeverity::Critical,
            }],
        },
    });
    clock(&h, 3 * MINUTE);
    until("the time has moved", || {
        row(&h, &chat) == Some(RESETS + DAY + MARGIN)
    })
    .await;
    rounds(3).await;
    assert_eq!(sent(&handle).len(), 1, "no room yet");
    clock(&h, DAY + 3 * MINUTE);
    until_sent(&handle, 2).await;
    is_continuation(&handle);
    assert_eq!(went_on(&notices(&h, &chat).await), 1);
}

/// Ghost closed and opened before the time: the row says when before anybody opens the chat, and
/// the agent that starts for it resumes the session and gets the continuation.
#[tokio::test(start_paused = true)]
async fn the_time_outlives_a_restart() {
    let (first, _) = limited_then(closes());
    let h = Harness::with(vec![first], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;

    let (second, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    let h = h.restart(vec![second], options()).await;
    clock(&h, -HOUR / 2);
    h.manager.set_wait_for_limit_reset(true);
    eventually("the row says when", || {
        row(&h, &chat) == Some(RESETS + MARGIN)
    })
    .await;
    let listed = h.manager.chats().await.expect("chats");
    assert_eq!(listed[0].goes_on_at, Some(RESETS + MARGIN));
    rounds(3).await;
    assert!(
        h.factory.setups().is_empty(),
        "nothing starts before its time"
    );

    clock(&h, 3 * MINUTE);
    until_sent(&handle, 1).await;
    assert_eq!(h.factory.setups()[0].resume.as_deref(), Some("n1"));
    is_continuation(&handle);
    assert_eq!(notices(&h, &chat).await, [WENT_ON]);
}

/// The time passed while Ghost was closed (or the computer slept): the chat goes on once, and not
/// in the first moment, since the person may be about to.
#[tokio::test(start_paused = true)]
async fn a_time_that_passed_while_ghost_was_closed_goes_on_once() {
    let (first, _) = limited_then(closes());
    let h = Harness::with(vec![first], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;

    let (second, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    let h = h.restart(vec![second], options()).await;
    clock(&h, 9 * HOUR);
    h.manager.set_wait_for_limit_reset(true);
    eventually("the row says what waits", || {
        row(&h, &chat) == Some(RESETS + MARGIN)
    })
    .await;
    assert!(h.factory.setups().is_empty(), "not in the first moment");
    // The card is still there, though the reset has passed: the session holds the prompt.
    let waits = look(&h, &chat).await;
    assert_eq!(waits.session.usage_limit, Some(Box::new(limit())));
    assert_eq!(waits.session.goes_on, planned(RESETS + MARGIN));

    until_sent(&handle, 1).await;
    is_continuation(&handle);
    rounds(6).await;
    assert_eq!(sent(&handle).len(), 1, "once");
    assert_eq!(went_on(&notices(&h, &chat).await), 1);
}

/// Without the setting a chat whose reset passed while Ghost was closed still knows what holds it:
/// the person's Send goes on with the continuation and never with the prompt the session holds.
#[tokio::test(start_paused = true)]
async fn a_passed_reset_never_sends_the_prompt_again() {
    let (first, _) = limited_then(closes());
    let h = Harness::with(vec![first], options());
    let (chat, _) = stopped_by_limit(&h).await;
    let (second, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    let h = h.restart(vec![second], options()).await;
    clock(&h, 9 * HOUR);
    h.manager.set_wait_for_limit_reset(false);
    assert_eq!(
        look(&h, &chat).await.session.goes_on,
        offered(RESETS + MARGIN)
    );
    h.manager.resume_queue(&chat).await.expect("Send");
    until_sent(&handle, 1).await;
    is_continuation(&handle);
}

/// Ghost ended between going on and the agent's answer: the prompt the limit stopped is still
/// saved, the try is counted, and the next start goes on where that one was cut off.
#[tokio::test(start_paused = true)]
async fn a_crash_on_the_way_loses_nothing() {
    let (first, _) = limited_then(closes());
    let h = Harness::with(vec![first], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, prompt) = stopped_by_limit(&h).await;

    // An agent that never comes up, three times: each start is a try.
    let mut h = h;
    for tries in 1..=3 {
        let (hangs, _) = ScriptedDriver::new(vec![Step::Spawn(launch()), Step::Hang]);
        h = h.crash_and_restart(vec![hangs], options()).await;
        clock(&h, 3 * MINUTE);
        h.manager.set_wait_for_limit_reset(true);
        until("it went on", || h.factory.setups().len() == 1).await;
        // An agent takes its time to come up: the rounds that pass meanwhile change nothing.
        rounds(3).await;
        assert_eq!(saved(&h, &chat), Some((RESETS + MARGIN, tries)));
    }
    // Whoever ends Ghost every time does not do so for ever: the fourth time the chat is the
    // person's, with the card and the prompt it holds.
    let (last, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    let h = h.crash_and_restart(vec![last], options()).await;
    clock(&h, 3 * MINUTE);
    h.manager.set_wait_for_limit_reset(true);
    until("nothing is left of it", || saved(&h, &chat).is_none()).await;
    rounds(3).await;
    assert!(h.factory.setups().is_empty(), "three tries, no more");
    let waits = look(&h, &chat).await;
    assert_eq!(waits.queue.len(), 1);
    assert_eq!(waits.queue[0].prompt_id, prompt);
    assert_eq!(waits.queue[0].preview, "hello");
    assert!(waits.queue[0].held);
    assert_eq!(waits.session.goes_on, offered(RESETS + MARGIN));
    assert!(
        notices(&h, &chat)
            .await
            .iter()
            .any(|said| said.starts_with("Ghost went on 3 times")),
        "{:?}",
        notices(&h, &chat).await
    );
    h.manager.resume_queue(&chat).await.expect("Go on now");
    until_sent(&handle, 1).await;
    is_continuation(&handle);
}

/// A session that did not come back does not hold the prompt: the prompt itself goes, once.
#[tokio::test(start_paused = true)]
async fn a_new_session_gets_the_prompt_itself() {
    let (first, _) = limited_then(closes());
    let h = Harness::with(vec![first], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    let (second, handle) = ScriptedDriver::new(script(ready_step("n2"), done_turn()));
    let h = h.restart(vec![second], options()).await;
    clock(&h, 3 * MINUTE);
    h.manager.set_wait_for_limit_reset(true);
    until_sent(&handle, 1).await;
    let sent = sent(&handle);
    assert!(sent[0].contains("hello"), "{sent:?}");
    assert!(!sent[0].contains(CONTINUATION), "{sent:?}");
    assert_eq!(went_on(&notices(&h, &chat).await), 1);
}

/// The chat is the person's as soon as they do anything with it, and it stays theirs: nothing goes
/// by itself afterwards, and the card offers it again where it still can.
#[tokio::test(start_paused = true)]
async fn whatever_the_person_does_calls_it_off() {
    #[derive(Debug, Clone, Copy, PartialEq)]
    enum Act {
        Writes,
        Stops,
        StopsHard,
        Archives,
        RemovesTheMessage,
        Cancels,
    }
    for act in [
        Act::Writes,
        Act::Stops,
        Act::StopsHard,
        Act::Archives,
        Act::RemovesTheMessage,
        Act::Cancels,
    ] {
        let (driver, handle) = limited_then(closes());
        let h = Harness::with(vec![driver], options());
        h.manager.set_wait_for_limit_reset(true);
        clock(&h, -HOUR);
        let (chat, prompt) = stopped_by_limit(&h).await;
        assert_eq!(row(&h, &chat), Some(RESETS + MARGIN), "{act:?}");
        match act {
            Act::Writes => drop(
                h.manager
                    .send(&chat, "and this".into())
                    .await
                    .expect("send"),
            ),
            Act::Stops => h.manager.stop(&chat).await.expect("stop"),
            Act::StopsHard => h.manager.force_stop(&chat).await.expect("force stop"),
            Act::Archives => {
                drop(h.manager.chat_archive(&chat, true).await.expect("archive"));
                assert_eq!(row(&h, &chat), None, "{act:?}");
                drop(h.manager.chat_archive(&chat, false).await.expect("back"));
            }
            Act::RemovesTheMessage => h
                .manager
                .cancel_queued(&chat, &prompt)
                .await
                .expect("remove"),
            Act::Cancels => h
                .manager
                .go_on_after_limit(&chat, false)
                .await
                .expect("cancel"),
        }
        eventually("the row says nothing", || row(&h, &chat).is_none()).await;
        clock(&h, HOUR);
        rounds(5).await;
        assert_eq!(sent(&handle).len(), 1, "{act:?}");
        assert_eq!(h.factory.setups().len(), 1, "{act:?}");
        let after = look(&h, &chat).await.session.goes_on;
        if act == Act::RemovesTheMessage {
            assert_eq!(after, None, "nothing waits any more");
        } else {
            assert_eq!(after, offered(RESETS + MARGIN), "{act:?}");
        }
    }
}

/// Ghost closing stops every agent, and that is not the person's word on one chat: what waited
/// goes on at the next start (its own tests close and open Ghost the ordinary way). While the gate
/// is closed nothing goes on.
#[tokio::test(start_paused = true)]
async fn closing_ghost_calls_nothing_off() {
    let (driver, handle) = limited_then(closes());
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    let closing = h.manager.close_gate().expect("the gate");
    clock(&h, 3 * MINUTE);
    rounds(4).await;
    assert_eq!(sent(&handle).len(), 1, "nothing goes on while Ghost closes");
    h.manager
        .stop_all(ghost_core::session::StopScope::All, Duration::from_secs(5))
        .await;
    assert_eq!(row(&h, &chat), Some(RESETS + MARGIN));

    let (second, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    h.factory.push(second);
    drop(closing);
    until_sent(&handle, 1).await;
    is_continuation(&handle);
}

/// Several chats whose time passed go a few at a time, not all in one second, and not in the round
/// right after the computer woke up.
#[tokio::test(start_paused = true)]
async fn five_chats_go_a_few_at_a_time() {
    let (drivers, handles): (Vec<_>, Vec<_>) = (0..5)
        .map(|chat| limited_in(&format!("n{chat}"), done_turn()))
        .unzip();
    let h = Harness::with(drivers, options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    for _ in 0..5 {
        stopped_by_limit(&h).await;
    }
    let gone = || {
        handles
            .iter()
            .filter(|handle| sent(handle).len() == 2)
            .count()
    };
    clock(&h, 8 * HOUR);
    rounds(1).await;
    assert_eq!(gone(), 0, "the computer has just woken up");
    until("the first go", || gone() >= 3).await;
    assert_eq!(gone(), 3);
    until("the others go", || gone() == 5).await;
    for handle in &handles {
        is_continuation(handle);
    }
}

/// Every agent slot is taken by one that works: the chat waits for one, and says so by keeping its
/// time.
#[tokio::test(start_paused = true)]
async fn a_chat_waits_for_a_free_agent_slot() {
    let (first, _) = limited_then(closes());
    let h = Harness::with(vec![first], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;

    let (busy, busy_handle) = ScriptedDriver::new(script(
        ready_step("n2"),
        vec![
            Step::Expect(CommandMatch::Prompt),
            Step::Expect(CommandMatch::Shutdown),
            Step::Exit(DriverExit::Closed),
        ],
    ));
    let (second, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    let mut one = options();
    one.limits.max_live_agents = 1;
    let h = h.restart(vec![busy, second], one).await;
    clock(&h, -HOUR);
    h.manager.set_wait_for_limit_reset(true);
    let works = h.chat_with("claude").await.id;
    h.status(&works, SessionStatus::Ready).await;
    h.manager.send(&works, "work".into()).await.expect("send");
    command(&busy_handle, CommandMatch::Prompt).await;

    clock(&h, 3 * MINUTE);
    rounds(6).await;
    assert_eq!(h.factory.setups().len(), 1);
    assert_eq!(row(&h, &chat), Some(RESETS + MARGIN));
    assert_eq!(sent(&handle).len(), 0);

    // The other chat's agent has ended.
    busy_handle.exit(DriverExit::Closed);
    until_sent(&handle, 1).await;
    is_continuation(&handle);
}

/// The agent still names the limit each time: Ghost goes on three times, ten minutes apart, and
/// then says that the chat waits for the person. The prompt the person wrote is what waits.
#[tokio::test(start_paused = true)]
async fn three_tries_that_get_nowhere_are_the_last() {
    let turns = (0..3).flat_map(|_| limit_turn()).chain(done_turn());
    let (driver, handle) = limited_then(turns.collect());
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, prompt) = stopped_by_limit(&h).await;
    clock(&h, 3 * MINUTE);
    until_sent(&handle, 2).await;
    // The reset has passed, so the next try is a while later, not at once.
    until("another try is planned", || {
        row(&h, &chat).is_some_and(|at| at > RESETS + MARGIN)
    })
    .await;
    let next = row(&h, &chat).expect("another try");
    assert!(
        next > RESETS + 12 * MINUTE && next < RESETS + 15 * MINUTE,
        "{}",
        next - RESETS
    );
    rounds(3).await;
    assert_eq!(sent(&handle).len(), 2);
    clock(&h, 14 * MINUTE);
    until_sent(&handle, 3).await;
    clock(&h, 26 * MINUTE);
    until_sent(&handle, 4).await;
    for _ in 0..4 {
        clock(&h, DAY);
        rounds(4).await;
    }
    assert_eq!(sent(&handle).len(), 4, "no fourth try");
    assert_eq!(row(&h, &chat), None);

    let waits = look(&h, &chat).await;
    assert_eq!(waits.queue.len(), 1);
    assert_eq!(waits.queue[0].prompt_id, prompt);
    assert_eq!(waits.queue[0].preview, "hello");
    assert!(waits.queue[0].held);
    assert_eq!(waits.queue[0].origin, None, "the person's words");
    assert_eq!(waits.session.goes_on, offered(RESETS + MARGIN));
    let warned: Vec<_> = h
        .stored(&chat)
        .await
        .into_iter()
        .filter_map(|event| match event {
            GhostEvent::Notice {
                level: NoticeLevel::Warning,
                message,
            } => Some(message),
            _ => None,
        })
        .collect();
    assert_eq!(
        warned,
        ["Ghost went on 3 times and the usage limit was still reached. The chat waits for you."]
    );
    // The person's own press still goes, with the continuation.
    h.manager.resume_queue(&chat).await.expect("Go on now");
    until_sent(&handle, 5).await;
    is_continuation(&handle);
}

/// A go-on that worked for a while and then met the next window's limit is not one that got
/// nowhere: the chat waits for that window, with all its tries.
#[tokio::test(start_paused = true)]
async fn the_next_window_is_waited_for_with_all_tries() {
    let later = UsageLimit {
        resets_at: Some(RESETS + 5 * HOUR),
        ..limit()
    };
    let mut turns = vec![
        Step::Expect(CommandMatch::Prompt),
        Step::Wait(Duration::from_secs(300)),
        Step::Emit(DriverEvent::UsageLimit(later)),
        limit_end(),
    ];
    turns.extend(done_turn());
    let (driver, handle) = limited_then(turns);
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    clock(&h, 3 * MINUTE);
    until_sent(&handle, 2).await;
    let next = Some((RESETS + 5 * HOUR + MARGIN, 0));
    until("the next window is planned", || saved(&h, &chat) == next).await;
    assert_eq!(row(&h, &chat), Some(RESETS + 5 * HOUR + MARGIN));
    clock(&h, 5 * HOUR + 3 * MINUTE);
    until_sent(&handle, 3).await;
    is_continuation(&handle);
    until("nothing is left of it", || saved(&h, &chat).is_none()).await;
    assert_eq!(went_on(&notices(&h, &chat).await), 2);
}

/// The saved time and how often it was tried.
fn saved(h: &Harness, chat: &str) -> Option<(Millis, i64)> {
    use rusqlite::OptionalExtension;
    rusqlite::Connection::open(h.profile.db_path())
        .expect("the profile's database")
        .query_row(
            "SELECT at, tries FROM chat_goes_on WHERE chat_id = ?1",
            [chat],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .expect("read")
}

/// Turning the setting off keeps to no plan it made, and says so in the chats; turning it on again
/// brings them back. The person's own press counts either way.
#[tokio::test(start_paused = true)]
async fn the_setting_counts_when_the_time_comes() {
    let (first, by_setting) = limited_in("n1", done_turn());
    let (second, by_person) = limited_in("n2", done_turn());
    let h = Harness::with(vec![first, second], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    let (asked, _) = stopped_by_limit(&h).await;
    h.manager
        .go_on_after_limit(&asked, true)
        .await
        .expect("Go on at");
    h.manager.set_wait_for_limit_reset(false);
    eventually("the row says nothing", || row(&h, &chat).is_none()).await;
    assert_eq!(
        look(&h, &chat).await.session.goes_on,
        offered(RESETS + MARGIN)
    );
    assert_eq!(row(&h, &asked), Some(RESETS + MARGIN));

    clock(&h, 3 * MINUTE);
    until_sent(&by_person, 2).await;
    rounds(3).await;
    assert_eq!(sent(&by_setting).len(), 1);

    h.manager.set_wait_for_limit_reset(true);
    until_sent(&by_setting, 2).await;
    is_continuation(&by_setting);
}

/// The person changed the words that wait: the session holds the earlier ones, so the new ones go
/// themselves, in full.
#[tokio::test(start_paused = true)]
async fn edited_words_go_themselves() {
    let (driver, handle) = limited_then(done_turn());
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, prompt) = stopped_by_limit(&h).await;
    h.manager
        .edit_queued(&chat, &prompt, "good morning".into())
        .await
        .expect("edit");
    assert_eq!(row(&h, &chat), Some(RESETS + MARGIN));
    clock(&h, 3 * MINUTE);
    until_sent(&handle, 2).await;
    let sent = sent(&handle);
    assert!(sent[1].contains("good morning"), "{sent:?}");
    assert!(!sent[1].contains(CONTINUATION), "{sent:?}");
    assert_eq!(went_on(&notices(&h, &chat).await), 1);
}

/// A snoozed chat is left alone until its snooze ends. One snoozed until its agent is done has to
/// go on for that.
#[tokio::test(start_paused = true)]
async fn a_snooze_with_a_time_is_waited_for() {
    let (first, timed) = limited_in("n1", done_turn());
    let (second, until_done) = limited_in("n2", done_turn());
    let h = Harness::with(vec![first, second], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (morning, _) = stopped_by_limit(&h).await;
    let (done, _) = stopped_by_limit(&h).await;
    {
        let db = rusqlite::Connection::open(h.profile.db_path()).expect("the profile's database");
        db.busy_timeout(Duration::from_secs(5)).expect("patience");
        db.execute(
            "INSERT INTO chat_snoozes (chat_id, set_at, until) VALUES (?1, 1, ?2), (?3, 1, NULL)",
            rusqlite::params![morning, RESETS + HOUR, done],
        )
        .expect("snooze");
    }
    clock(&h, 3 * MINUTE);
    until_sent(&until_done, 2).await;
    rounds(3).await;
    assert_eq!(sent(&timed).len(), 1);
    clock(&h, HOUR + MINUTE);
    until_sent(&timed, 2).await;
    is_continuation(&timed);
}

/// Work's session window, full until `resets_at`, in the book a local profile keeps.
fn work_is_full_until(h: &Harness, work: &str, resets_at: Millis) {
    let book = h.profile.dir.join("agent-usage.json");
    std::fs::write(
        &book,
        serde_json::json!({
            "version": 1,
            "entries": [{
                "agent_id": "claude",
                "account_id": work,
                "windows": [{
                    "label": "5 hours", "used_percent": 100.0, "resets_at": resets_at,
                    "kind": "session", "model": null, "active": true
                }],
                "observed_at": 1
            }]
        })
        .to_string(),
    )
    .expect("book");
    h.manager.persist_agent_usage(&book);
}

/// "Use another account, then wait": with an account that has room the chat moves at once, and
/// nothing is left waiting.
#[tokio::test(start_paused = true)]
async fn another_account_with_room_goes_before_waiting() {
    let (first, _) = limited_then(closes());
    let (second, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    let h = Harness::with(vec![first, second], options());
    let vault = Arc::new(Vault::default());
    let work = with_work(&h, &vault).await;
    h.manager.set_continue_on_another_account(true);
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let chat = h.chat_with("claude").await.id;
    h.status(&chat, SessionStatus::Ready).await;
    h.manager.send(&chat, "hello".into()).await.expect("send");
    until_sent(&handle, 1).await;
    is_continuation(&handle);
    h.status(&chat, SessionStatus::Ready).await;
    let after = look(&h, &chat).await;
    assert_eq!(after.session.account_id.as_deref(), Some(work.as_str()));
    assert_eq!(after.session.goes_on, None);
    assert_eq!(saved(&h, &chat), None);
    assert_eq!(went_on(&notices(&h, &chat).await), 0);
}

/// With every account full the chat waits for the first that has room again, and goes on there.
#[tokio::test(start_paused = true)]
async fn the_first_account_with_room_again_is_the_one() {
    let (first, _) = limited_then(closes());
    let (second, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    let h = Harness::with(vec![first, second], options());
    let vault = Arc::new(Vault::default());
    let work = with_work(&h, &vault).await;
    work_is_full_until(&h, &work, RESETS - HOUR);
    h.manager.set_continue_on_another_account(true);
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -2 * HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    assert_eq!(
        row(&h, &chat),
        Some(RESETS - HOUR + MARGIN),
        "Work comes first"
    );
    clock(&h, -HOUR + 3 * MINUTE);
    until_sent(&handle, 1).await;
    is_continuation(&handle);
    let after = look(&h, &chat).await;
    assert_eq!(after.session.account_id.as_deref(), Some(work.as_str()));
    assert_eq!(after.session.goes_on, None);
    let said = notices(&h, &chat).await;
    assert!(
        said.iter()
            .any(|line| line == "Continued on Work after the usage limit."),
        "{said:?}"
    );
}

/// "Use another account, then ask me", what the earlier switch did: with every account full the
/// chat waits for the person.
#[tokio::test(start_paused = true)]
async fn another_account_alone_does_not_wait() {
    let (first, handle) = limited_then(done_turn());
    let h = Harness::with(vec![first], options());
    let vault = Arc::new(Vault::default());
    let work = with_work(&h, &vault).await;
    work_is_full_until(&h, &work, RESETS + HOUR);
    h.manager.set_continue_on_another_account(true);
    h.manager.set_wait_for_limit_reset(false);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    assert_eq!(row(&h, &chat), None);
    clock(&h, DAY);
    rounds(4).await;
    assert_eq!(sent(&handle).len(), 1);
}

/// An agent that does not come up when the time comes: that was the try, the reason is in the chat,
/// and from there the person goes on, still without the prompt the session holds.
#[tokio::test(start_paused = true)]
async fn a_start_that_fails_is_the_one_try() {
    let refuses = DriverExit::StartFailed(DriverError {
        kind: ErrorKind::SpawnFailed,
        message: "Claude Code would not start.".into(),
        detail: None,
    });
    let crashes = DriverExit::Crashed {
        exit: None,
        stderr_tail: String::new(),
    };
    for exit in [refuses, crashes] {
        let (first, _) = limited_then(closes());
        let h = Harness::with(vec![first], options());
        h.manager.set_wait_for_limit_reset(true);
        clock(&h, -HOUR);
        let (chat, prompt) = stopped_by_limit(&h).await;
        let (fails, _) = ScriptedDriver::new(vec![Step::Spawn(launch()), Step::Exit(exit)]);
        let (third, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
        let h = h.restart(vec![fails, third], options()).await;
        clock(&h, 3 * MINUTE);
        h.manager.set_wait_for_limit_reset(true);
        until("it was tried", || h.factory.setups().len() == 1).await;
        rounds(5).await;
        assert_eq!(h.factory.setups().len(), 1, "one try");
        assert_eq!(row(&h, &chat), None);
        assert_eq!(saved(&h, &chat), None);
        let failed = look(&h, &chat).await;
        assert!(failed.last_error.is_some());
        assert_eq!(failed.session.usage_limit, Some(Box::new(limit())));
        assert_eq!(failed.queue[0].prompt_id, prompt);
        assert_eq!(failed.queue[0].origin, Some(PromptOrigin::Continuation));

        h.manager.start(&chat, false).await.expect("Try again");
        if failed.session.queue_held {
            // What an agent that ended left behind waits for Send, as after any crash. Until then
            // the card offers to go on again.
            assert_eq!(failed.session.goes_on, offered(RESETS + MARGIN));
            h.manager.resume_queue(&chat).await.expect("Send");
        } else {
            assert_eq!(
                failed.session.goes_on, None,
                "the failed start is what holds it"
            );
        }
        until_sent(&handle, 1).await;
        is_continuation(&handle);
    }
}

/// Something the agent asks while it goes on waits for the person, as always, with the chat's own
/// access: going on answers nothing for them.
#[tokio::test(start_paused = true)]
async fn an_approval_waits_for_the_person() {
    let (driver, handle) = limited_then(vec![
        Step::Expect(CommandMatch::Prompt),
        Step::EmitInTurn(DriverEvent::Permission {
            turn: None,
            request: permission("p1", None),
        }),
        Step::Expect(CommandMatch::RespondPermission {
            request_id: Some("p1".into()),
        }),
        Step::EndTurn {
            stop_reason: StopReason::EndTurn,
            usage: None,
            error: None,
        },
    ]);
    let h = Harness::with(vec![driver], options());
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    clock(&h, 3 * MINUTE);
    until_sent(&handle, 2).await;
    is_continuation(&handle);
    rounds(30).await;
    let asks = h.statuses.last(&chat).expect("status");
    assert_eq!(asks.status, SessionStatus::Running);
    assert!(asks.needs_attention);
    assert!(
        !handle
            .commands()
            .iter()
            .any(|command| matches!(command, LoggedCommand::RespondPermission { .. }))
    );
}

/// The accounts store has to be there again after a restart, as the app sets it.
#[tokio::test(start_paused = true)]
async fn a_restarted_chat_waits_on_the_account_it_chose() {
    let (first, _) = limited_then(closes());
    let h = Harness::with(vec![first], options());
    let vault = Arc::new(Vault::default());
    let work = with_work(&h, &vault).await;
    h.manager
        .use_agent_account("claude", Some(work.clone()))
        .await
        .expect("use");
    h.manager.set_wait_for_limit_reset(true);
    clock(&h, -HOUR);
    let (chat, _) = stopped_by_limit(&h).await;
    assert_eq!(
        look(&h, &chat).await.session.account_id.as_deref(),
        Some(work.as_str())
    );

    let (second, handle) = ScriptedDriver::new(script(resumed_step("n1"), done_turn()));
    let h = h.restart(vec![second], options()).await;
    let shared: Arc<dyn TokenVault> = vault.clone();
    h.manager
        .set_agent_accounts(Some(Arc::new(AgentAccountsStore::open(
            &h.profile.dir,
            Ok(shared),
        ))));
    clock(&h, 3 * MINUTE);
    h.manager.set_wait_for_limit_reset(true);
    until_sent(&handle, 1).await;
    is_continuation(&handle);
    assert_eq!(
        look(&h, &chat).await.session.account_id.as_deref(),
        Some(work.as_str())
    );
}
