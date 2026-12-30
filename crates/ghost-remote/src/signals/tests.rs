//! The rules of the box, without a service, a clock or a database.

use ghost_protocol::{
    ErrorKind, PermissionDecision, PermissionRequest, ResolvedBy, StopReason, UiRequest,
    signals::{Knows, NewSignal},
};

use super::*;

const MIN: i64 = 60_000;
const H: i64 = 60 * MIN;

fn started() -> GhostEvent {
    GhostEvent::TurnStarted {
        turn_id: "t".into(),
        prompt_id: None,
        origin: None,
        sender: None,
    }
}

fn ended(recovered: bool) -> GhostEvent {
    GhostEvent::TurnEnded {
        turn_id: "t".into(),
        speed: None,
        stop_reason: if recovered {
            StopReason::Interrupted
        } else {
            StopReason::EndTurn
        },
        usage: None,
        duration_ms: None,
        recovered,
    }
}

fn asks(id: &str) -> GhostEvent {
    GhostEvent::PermissionRequested(PermissionRequest {
        request_id: id.into(),
        tool_call_id: None,
        title: "Run it?".into(),
        kind: None,
        raw_input: None,
        content: Vec::new(),
        locations: Vec::new(),
        options: Vec::new(),
        truncated: None,
    })
}

fn question(id: &str, prompt: UiPrompt) -> GhostEvent {
    GhostEvent::UiRequest(UiRequest {
        request_id: id.into(),
        prompt,
    })
}

fn answered(id: &str) -> GhostEvent {
    GhostEvent::PermissionResolved {
        request_id: id.into(),
        decision: PermissionDecision::Cancelled,
        by: ResolvedBy::User,
    }
}

fn said() -> GhostEvent {
    GhostEvent::MessageDelta {
        message_id: "m".into(),
        text: "Done.".into(),
    }
}

/// Rows numbered from `first`.
fn rows(first: u32, events: Vec<GhostEvent>) -> Vec<HistoryItem> {
    events
        .into_iter()
        .zip(first..)
        .map(|(event, seq)| HistoryItem {
            seq,
            turn_id: Some("t".into()),
            at: 1,
            event,
        })
        .collect()
}

#[test]
fn a_chat_is_settled_by_the_row_that_settled_it() {
    use CallbackEvent::{Asking, Failed, Finished};
    use SessionStatus as S;
    let persons = format!("{}1", ghost_protocol::BOT_REQUEST);
    type Case<'a> = (
        &'a str,
        S,
        bool,
        Vec<GhostEvent>,
        Option<(CallbackEvent, i64)>,
    );
    let table: Vec<Case<'_>> = vec![
        ("nothing ever happened", S::Stopped, false, vec![], None),
        ("it works", S::Running, false, vec![started(), said()], None),
        (
            "it works again after a turn",
            S::Running,
            false,
            vec![started(), ended(false), started()],
            None,
        ),
        (
            "it finished, and rows came after",
            S::Ready,
            false,
            vec![started(), said(), ended(false), said()],
            Some((Finished, 12)),
        ),
        (
            "its last turn counts",
            S::Stopped,
            false,
            vec![started(), ended(false), started(), ended(false)],
            Some((Finished, 13)),
        ),
        (
            "Ghost was closed while it worked",
            S::Stopped,
            false,
            vec![started(), said(), ended(true)],
            Some((Failed, 12)),
        ),
        (
            "its agent died",
            S::Failed,
            false,
            vec![
                started(),
                GhostEvent::Error {
                    kind: ErrorKind::AgentExited,
                    message: "gone".into(),
                    detail: None,
                    recoverable: true,
                },
            ],
            Some((Failed, 11)),
        ),
        (
            "it failed before it said a word",
            S::AuthRequired,
            false,
            vec![],
            Some((Failed, 0)),
        ),
        (
            "it asks",
            S::Running,
            true,
            vec![started(), asks("a"), said()],
            Some((Asking, 11)),
        ),
        (
            "it asks a second thing",
            S::Running,
            true,
            vec![started(), asks("a"), asks("b")],
            Some((Asking, 12)),
        ),
        (
            "the second was answered",
            S::Running,
            true,
            vec![started(), asks("a"), asks("b"), answered("b")],
            Some((Asking, 11)),
        ),
        (
            "it asks what is not on this page, so it works as far as anybody can see",
            S::Running,
            true,
            vec![said(), said()],
            None,
        ),
        (
            "what waited was answered a moment ago",
            S::Running,
            false,
            vec![started(), asks("a")],
            None,
        ),
        (
            "a notice asks nothing",
            S::Ready,
            false,
            vec![
                started(),
                question(
                    "n",
                    UiPrompt::Notify {
                        message: "hi".into(),
                    },
                ),
                ended(false),
            ],
            Some((Finished, 12)),
        ),
        (
            "a bot asked the person while nothing ran: the chat rests as it did",
            S::Ready,
            true,
            vec![started(), ended(false), asks(&persons)],
            Some((Finished, 11)),
        ),
        (
            "nothing ever ran there",
            S::Ready,
            true,
            vec![asks(&persons)],
            None,
        ),
        (
            "a bot asked the person while its agent works",
            S::Running,
            true,
            vec![started(), asks(&persons)],
            None,
        ),
        (
            "and the agent asks too",
            S::Ready,
            true,
            vec![started(), ended(false), asks("a"), asks(&persons)],
            Some((Asking, 12)),
        ),
    ];
    for (what, status, needs, events, expected) in table {
        let found = settled(status, needs, &rows(10, events));
        assert_eq!(
            found.map(|found| (found.event, found.seq)),
            expected,
            "{what}"
        );
    }
}

#[test]
fn a_request_further_up_is_looked_for_only_where_it_can_be() {
    let persons = format!("{}1", ghost_protocol::BOT_REQUEST);
    for (what, needs, events, further) in [
        ("nothing waits", false, vec![said()], false),
        ("the turn began above", true, vec![said()], true),
        ("it is here", true, vec![said(), asks("a")], false),
        (
            "the whole turn is here, and it asks nothing: a bot asked the person",
            true,
            vec![started(), said()],
            false,
        ),
        (
            "a bot's own request does not say what the agent asks",
            true,
            vec![said(), asks(&persons)],
            true,
        ),
    ] {
        assert_eq!(asks_further_up(needs, &rows(10, events)), further, "{what}");
    }
}

#[test]
fn a_reading_says_what_it_showed_and_no_more() {
    use SessionStatus as S;
    let read = |status, needs, events| shown(status, needs, &rows(10, events));
    // It rests: whoever read it knows how it ended, and has seen what came after.
    assert_eq!(
        read(S::Ready, false, vec![started(), ended(false), said()]),
        (11, 12)
    );
    assert_eq!(
        read(S::Running, true, vec![started(), asks("a"), said()]),
        (11, 12)
    );
    // It was read while it worked. That its turn ended in the same moment was not said, though the
    // row is there: it is told of still, and looked at still.
    assert_eq!(
        read(
            S::Running,
            false,
            vec![started(), ended(false), started(), ended(false)]
        ),
        (12, -1)
    );
    assert_eq!(read(S::Running, false, vec![said()]), (-1, -1));
}

#[test]
fn it_is_sent_again_for_three_days_and_then_only_waits() {
    let mut waits = Vec::new();
    let mut tries = 1;
    while let Some(wait) = again(tries, false) {
        waits.push(wait);
        tries += 1;
    }
    assert_eq!(waits[..4], [5_000, MIN, 10 * MIN, H]);
    assert!(waits[4..].iter().all(|wait| *wait == 6 * H));
    assert_eq!(waits[4..].iter().sum::<i64>(), 72 * H, "three days");
    assert_eq!(tries, 17, "in all");
    assert_eq!(again(u32::MAX, false), None);
    // An address that said no is not asked again in the same minute.
    assert_eq!(again(1, true), Some(H));
    assert_eq!(again(9, true), Some(6 * H));
    assert_eq!(again(17, true), None);
}

#[test]
fn a_clock_that_is_set_neither_loses_nor_holds_a_signal() {
    let next = 1_000 * H;
    assert!(!due(Some(next), next - 1));
    assert!(due(Some(next), next));
    assert!(due(Some(next), next + 400 * 24 * H), "set forward");
    assert!(!due(Some(next), next - 6 * H), "the longest step");
    assert!(due(Some(next), next - 6 * H - 1), "set back");
    assert!(due(Some(i64::MAX), i64::MIN));
    assert!(!due(None, next), "it only waits for the bot to look");
}

#[test]
fn an_address_that_does_not_answer_is_left_alone_a_moment() {
    assert_eq!(patience(0), 0);
    assert_eq!(patience(1), 5_000);
    assert_eq!(patience(2), MIN);
    assert_eq!(
        patience(400),
        MIN,
        "but never longer than something new may wait"
    );
}

fn signal(id: i64, event: CallbackEvent, chat: Option<&str>, seq: Option<i64>) -> Signal {
    let title = chat.map_or(String::new(), |chat| format!("Title of {chat}"));
    let line = chat.map_or_else(
        || format!("thing {id}"),
        |chat| format!("{chat} \"{title}\" (web, Claude Code) {}.", event.word()),
    );
    Signal {
        id,
        bot: "b1".into(),
        mark: format!("m{id}"),
        event: event.word().into(),
        at: id * 1000,
        chat: chat.map(str::to_owned),
        seq,
        title,
        words: format!("Ghost: words of {id}."),
        line,
        counts: BTreeMap::new(),
        tries: 0,
        next_at: Some(id * 1000),
        taken: None,
    }
}

const RESTS: Stand = Stand {
    asks: false,
    works: false,
};
const ASKS: Stand = Stand {
    asks: true,
    works: false,
};
const WORKS: Stand = Stand {
    asks: false,
    works: true,
};

fn told(picked: &Picked) -> Vec<(i64, u32, Vec<i64>)> {
    picked
        .tell
        .iter()
        .map(|item| (item.signal.id, item.turns, item.ids.clone()))
        .collect()
}

#[test]
fn a_chat_is_told_once_as_it_last_settled() {
    use CallbackEvent::{Asking, Failed, Finished, PullRequest};
    let waiting = vec![
        signal(1, Finished, Some("c1"), Some(10)),
        signal(2, Finished, Some("c2"), Some(5)),
        signal(3, Asking, Some("c1"), Some(14)),
        signal(4, PullRequest, Some("c1"), None),
        signal(5, Failed, Some("c1"), Some(20)),
        signal(6, Finished, Some("c1"), None),
    ];
    let picked = pick(waiting, |_| Some(RESTS), |_| true);
    // What c1 asked was answered. Its two turns are one line, where the last of them belongs; its
    // pull request and what came of a request to the person are news of their own.
    assert_eq!(
        told(&picked),
        [
            (2, 1, vec![2]),
            (4, 0, vec![4]),
            (5, 2, vec![1, 5]),
            (6, 0, vec![6]),
        ]
    );
    assert_eq!(picked.over, [3]);
}

#[test]
fn a_request_is_told_only_while_it_waits() {
    let ask = |id| signal(id, CallbackEvent::Asking, Some("c1"), Some(id));
    let picked = pick(vec![ask(1), ask(2)], |_| Some(ASKS), |_| true);
    assert_eq!(told(&picked), [(2, 0, vec![1, 2])]);
    assert_eq!(picked.over, Vec::<i64>::new());
    let picked = pick(vec![ask(1), ask(2)], |_| Some(WORKS), |_| true);
    assert!(picked.tell.is_empty());
    assert_eq!(picked.over, [1, 2]);
}

#[test]
fn what_a_link_does_not_see_any_more_is_over_untold() {
    let waiting = vec![
        signal(1, CallbackEvent::Finished, Some("hidden"), Some(1)),
        signal(2, CallbackEvent::Checks, Some("hidden"), None),
        signal(3, CallbackEvent::Finished, Some("c1"), Some(1)),
        signal(4, CallbackEvent::Failed, None, None),
    ];
    let picked = pick(
        waiting,
        |chat| (chat != "hidden").then_some(RESTS),
        |_| true,
    );
    assert_eq!(told(&picked), [(3, 1, vec![3]), (4, 0, vec![4])]);
    assert_eq!(picked.over, [1, 2]);
}

#[test]
fn only_the_newest_brief_and_open_questions_are_told() {
    use CallbackEvent::{Brief, Question};
    let waiting = vec![
        signal(1, Brief, None, None),
        signal(2, Question, Some("c1"), None),
        signal(3, Question, Some("c1"), None),
        signal(4, Brief, None, None),
    ];
    let picked = pick(waiting, |_| Some(WORKS), |signal| signal.id == 3);
    assert_eq!(told(&picked), [(3, 0, vec![3]), (4, 0, vec![4])]);
    assert_eq!(picked.over, [1, 2]);
}

#[test]
fn a_word_a_newer_ghost_wrote_is_told_as_it_stands() {
    let mut strange = signal(1, CallbackEvent::Finished, Some("c1"), Some(3));
    strange.event = "danced".into();
    let picked = pick(vec![strange], |_| Some(RESTS), |_| true);
    assert_eq!(told(&picked), [(1, 0, vec![1])]);
    let letter = letter(&picked.tell, |_| None);
    assert_eq!(
        (letter.event, letter.text.as_str()),
        (CallbackEvent::Several, "Ghost: words of 1.")
    );
}

fn at(chat: &str) -> Option<String> {
    Some(format!("https://site.example/remote#{chat}"))
}

#[test]
fn one_thing_is_told_in_its_own_words() {
    let mut waiting = vec![signal(1, CallbackEvent::Finished, Some("c1"), Some(1))];
    let picked = pick(waiting.clone(), |_| Some(RESTS), |_| true);
    let one = letter(&picked.tell, at);
    assert_eq!(
        one,
        Letter {
            event: CallbackEvent::Finished,
            chat: "c1".into(),
            title: "Title of c1".into(),
            text: "Ghost: words of 1.\nYour person opens it at https://site.example/remote#c1"
                .into(),
        }
    );
    // Three turns meanwhile, and a fourth has begun.
    waiting.push(signal(2, CallbackEvent::Finished, Some("c1"), Some(2)));
    waiting.push(signal(3, CallbackEvent::Finished, Some("c1"), Some(3)));
    let picked = pick(waiting, |_| Some(WORKS), |_| true);
    assert_eq!(
        letter(&picked.tell, |_| None).text,
        "Ghost: words of 3.\n3 turns of it ended since you last heard; this is the last of them.\nIts agent works again since then."
    );
}

#[test]
fn a_few_things_are_told_in_full_and_many_in_a_line_each() {
    let some = |n: i64| {
        let waiting = (1..=n)
            .map(|id| {
                signal(
                    id,
                    CallbackEvent::Finished,
                    Some(&format!("c{id}")),
                    Some(1),
                )
            })
            .collect();
        pick(waiting, |_| Some(RESTS), |_| true).tell
    };
    let few = letter(&some(3), at);
    assert_eq!((few.event, few.chat.as_str()), (CallbackEvent::Several, ""));
    assert_eq!(
        few.text,
        "Ghost: 3 things since you last heard, the newest last.\n\n\
         Words of 1.\nYour person opens it at https://site.example/remote#c1\n\n\
         Words of 2.\nYour person opens it at https://site.example/remote#c2\n\n\
         Words of 3.\nYour person opens it at https://site.example/remote#c3"
    );
    let many = letter(&some(6), at).text;
    assert!(many.starts_with("Ghost: 6 things since you last heard, the newest last.\n- c1 \"Title of c1\" (web, Claude Code) finished.\n- c2"), "{many}");
    assert!(
        many.ends_with("Call read with a chat for the rest of it."),
        "{many}"
    );
    // Few, but long: a line each.
    let mut long = some(3);
    long[1].signal.words = "x".repeat(5_000);
    assert!(letter(&long, at).text.len() < 500);
    // However many there are, a message has an end, and says what it left out.
    let all = letter(&some(200), at).text;
    assert_eq!(all.lines().count(), 1 + 1 + 40 + 1, "{all}");
    assert!(
        all.contains("\n- Before that: chats finished 160 times.\n- c161 "),
        "{all}"
    );
}

#[test]
fn a_question_is_whole_among_many() {
    let mut waiting: Vec<Signal> = (1..=9)
        .map(|id| {
            signal(
                id,
                CallbackEvent::Finished,
                Some(&format!("c{id}")),
                Some(1),
            )
        })
        .collect();
    waiting.push(signal(10, CallbackEvent::Question, Some("c1"), None));
    let picked = pick(waiting, |_| Some(RESTS), |_| true);
    let text = letter(&picked.tell, |_| None).text;
    assert!(text.contains("\nGhost: words of 10.\n"), "{text}");
}

#[test]
fn what_is_too_much_becomes_one_that_says_how_much_it_was() {
    use CallbackEvent::{Asking, Checks, Failed, Finished, PullRequest, Question};
    let many = |n: i64, event| -> Vec<Signal> {
        (1..=n)
            .map(|id| signal(id, event, Some("c1"), None))
            .collect()
    };
    assert!(too_many(&many(200, Finished)).is_empty());
    let waiting = many(203, Finished);
    let old = too_many(&waiting);
    assert_eq!(old.len(), 4, "four make room for three and for the one");
    let one = fold(&old).expect("one");
    assert_eq!((one.mark.as_str(), one.at), ("fold:4", 4_000));
    assert_eq!(
        one.line,
        "Longer ago, told as one because it was so much: chats finished 4 times. chats lists how each stands."
    );
    // What stands for many counts for as many, however often it is folded again.
    let mut folded = signal(5, CallbackEvent::Several, None, None);
    folded.counts = one.counts;
    let mut old = vec![folded];
    for (id, event) in [
        (6, Failed),
        (7, Failed),
        (8, Asking),
        (9, Checks),
        (10, PullRequest),
        (11, Finished),
    ] {
        old.push(signal(id, event, Some("c1"), None));
    }
    let mut strange = signal(12, Finished, None, None);
    strange.event = "danced".into();
    old.push(strange);
    assert!(
        fold(&old).expect("one").line.contains(
            "chats finished 5 times, failed twice and asked once, checks failed once, pull requests changed once and one other thing."
        ),
        "{}",
        fold(&old).expect("one").line
    );
    assert_eq!(fold(&[]), None);
    // A question is not among them: its code would be lost.
    let mut waiting = many(203, Finished);
    waiting[0] = signal(1, Question, Some("c1"), None);
    let old: Vec<i64> = too_many(&waiting).iter().map(|old| old.id).collect();
    assert_eq!(old, [2, 3, 4, 5]);
}

#[test]
fn a_link_that_goes_on_hears_all_of_it_in_one_line() {
    use CallbackEvent::{Asking, Brief, Failed, Finished, Question};
    let picked = |waiting| {
        pick(
            waiting,
            |chat| Some(if chat == "c3" { ASKS } else { RESTS }),
            |_| true,
        )
        .tell
    };
    // One thing is told as it is.
    assert_eq!(
        gone_on(&picked(vec![signal(1, Finished, Some("c1"), Some(1))]), 9),
        None
    );
    let waiting = vec![
        signal(1, Finished, Some("c1"), Some(1)),
        signal(2, Finished, Some("c2"), Some(1)),
        signal(3, Asking, Some("c3"), Some(1)),
        signal(4, Finished, Some("c1"), Some(9)),
        signal(5, Failed, Some("c4"), Some(1)),
        signal(6, Question, Some("c1"), None),
        signal(7, Brief, None, None),
    ];
    let (ids, one) = gone_on(&picked(waiting), 77).expect("one");
    assert_eq!(
        ids,
        [2, 3, 1, 4, 5],
        "the question and the brief stay themselves"
    );
    assert_eq!(
        one.line,
        "You were paused, and go on. Meanwhile 2 chats finished, 1 chat failed and 1 chat waits for an answer: c4 \"Title of c4\" failed; c1 \"Title of c1\" finished; c3 \"Title of c3\" waits for an answer; c2 \"Title of c2\" finished. Call read with a chat for the rest of it."
    );
    assert_eq!(one.words, format!("Ghost: {}", one.line));
    assert_eq!((one.at, one.next_at), (77, Some(77)));
    assert_eq!(one.mark, "resumed:5");
    // However much it was, the line has an end.
    let much = (1..=150)
        .map(|id| signal(id, Finished, Some(&format!("c{id}x")), Some(1)))
        .collect();
    let (ids, one) = gone_on(&picked(much), 1).expect("one");
    assert_eq!(ids.len(), 150);
    assert!(
        one.line.contains("150 chats finished: c150x"),
        "{}",
        one.line
    );
    assert!(
        one.line
            .contains("c141x \"Title of c141x\" finished; and 140 more, which chats lists."),
        "{}",
        one.line
    );
}

#[tokio::test]
async fn boxes_without_a_database_keep_the_same_rules() {
    let boxes = Boxes::new(Arc::new(InMemory::default()));
    let new = |bot: &str, mark: &str| NewSignal {
        bot: bot.into(),
        mark: mark.into(),
        event: "finished".into(),
        chat: Some("c1".into()),
        seq: Some(4),
        next_at: Some(1),
        ..NewSignal::default()
    };
    let knows = |seq, seen| Knows {
        bot: "b1".into(),
        chat: "c1".into(),
        seq,
        seen,
    };
    let first = boxes
        .put(vec![new("b1", "x"), new("b1", "x"), new("b2", "x")], vec![])
        .await
        .expect("put");
    assert_eq!(first.len(), 2, "one event is one signal of a link");
    assert!(
        boxes
            .put(vec![new("b1", "x")], vec![])
            .await
            .expect("put")
            .is_empty()
    );

    boxes.put(vec![], vec![knows(9, 1)]).await.expect("put");
    boxes.put(vec![], vec![knows(4, 2)]).await.expect("put");
    assert_eq!(boxes.known("b1").await.expect("known")["c1"], knows(9, 2));
    boxes.begin(knows(-1, 3)).await.expect("begin");
    assert_eq!(boxes.known("b1").await.expect("known")["c1"], knows(-1, 3));

    boxes
        .take("b2", [first[0].id], 5, "looked")
        .await
        .expect("take");
    assert_eq!(
        boxes.waiting("b1").await.expect("waiting").len(),
        1,
        "not another's"
    );
    boxes
        .take("b1", [first[0].id], 5, "told")
        .await
        .expect("take");
    boxes
        .take("b1", [first[0].id], 6, "looked")
        .await
        .expect("take");
    assert!(boxes.waiting("b1").await.expect("waiting").is_empty());
    let kept = boxes.since("b1", 0, 10).await.expect("since");
    assert_eq!(
        kept[0]
            .taken
            .as_ref()
            .map(|taken| (taken.at, taken.how.as_str())),
        Some((5, "told"))
    );
    assert!(
        boxes
            .put(vec![new("b1", "x")], vec![])
            .await
            .expect("put")
            .is_empty(),
        "told once, whatever sees it again"
    );
    boxes
        .tidy(vec!["b1".into()], 5 + KEPT_MS + 1)
        .await
        .expect("tidy");
    assert!(boxes.since("b1", 0, 10).await.expect("since").is_empty());
    assert!(
        boxes.waiting("b2").await.expect("waiting").is_empty(),
        "no such link"
    );
}
