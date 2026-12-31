//! Which group a pull request stands in, and why. One table, for the page and for whoever else
//! wants to know what waits for the person.

use ghost_protocol::pulls::{PullChecks, PullGroup, PullReason, PullReview};

use super::facts::{Merge, State};

/// Everything the answer depends on.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Standing {
    pub(crate) state: State,
    pub(crate) draft: bool,
    /// The person opened it, or a chat here works on its branch.
    pub(crate) mine: bool,
    /// It goes to a repository of the person's own.
    pub(crate) owned: bool,
    pub(crate) may_merge: bool,
    /// The person's review is asked for.
    pub(crate) asked: bool,
    /// The person has reviewed it as it is now.
    pub(crate) reviewed: bool,
    pub(crate) review: PullReview,
    /// `None` until GitHub said.
    pub(crate) merge: Option<Merge>,
    pub(crate) checks: PullChecks,
    /// Its chat waits for an answer.
    pub(crate) chat_asks: bool,
    /// Its chat's agent is at work.
    pub(crate) chat_works: bool,
    /// Ghost keeps its chat on it until its checks pass.
    pub(crate) kept: bool,
}

/// The group and every reason, the one that decided first.
pub(crate) fn sort(of: &Standing) -> (PullGroup, Vec<PullReason>) {
    use PullGroup::*;
    use PullReason::*;

    match of.state {
        State::Merged => return (Done, vec![Merged]),
        State::Closed => return (Done, vec![Closed]),
        State::Open => {}
    }
    // What is wrong with it, the weightiest first.
    let mut wrong = Vec::new();
    if of.merge == Some(Merge::Conflicts) {
        wrong.push(Conflicts);
    }
    if of.review == PullReview::ChangesAsked {
        wrong.push(ChangesAsked);
    }
    if of.checks.failed > 0 {
        wrong.push(ChecksFailed);
    }
    let decided = |group: PullGroup, by: PullReason| {
        let mut reasons = vec![by];
        reasons.extend(wrong.iter().copied().filter(|reason| *reason != by));
        (group, reasons)
    };
    let running = of.checks.running > 0;

    if of.chat_asks {
        return decided(NeedsYou, ChatAsks);
    }
    if of.chat_works {
        return decided(Working, AgentAtWork);
    }
    // Ghost sends what failed and what trusted people asked for; conflicts it cannot answer.
    if of.kept
        && of.merge != Some(Merge::Conflicts)
        && (running || of.checks.failed > 0 || of.review == PullReview::ChangesAsked)
    {
        return decided(Working, KeptGreen);
    }
    if of.draft {
        return match wrong.first() {
            Some(first) => decided(Drafts, *first),
            None if running => (Drafts, vec![ChecksRunning]),
            None => (Drafts, Vec::new()),
        };
    }
    if of.asked {
        return decided(NeedsYou, ReviewAsked);
    }
    if of.mine {
        if let Some(first) = wrong.first() {
            return decided(NeedsYou, *first);
        }
        if running {
            return (Working, vec![ChecksRunning]);
        }
        return match of.merge {
            None | Some(Merge::Unknown) => (Working, vec![Unsettled]),
            _ if of.review == PullReview::Required => (Waiting, vec![ReviewWaiting]),
            Some(Merge::Behind) => (NeedsYou, vec![Behind]),
            Some(Merge::Blocked) => (Waiting, vec![Blocked]),
            // Whoever may not merge there waits for somebody who does.
            _ if of.may_merge => (NeedsYou, vec![Ready]),
            _ => (Waiting, vec![ReviewWaiting]),
        };
    }
    // Somebody else's. In a repository of one's own, a new one waits for its owner.
    if of.owned {
        let whole = wrong.is_empty() && !running;
        if of.review == PullReview::Approved
            && whole
            && matches!(of.merge, Some(Merge::Clean | Merge::Unstable))
        {
            return (NeedsYou, vec![Ready]);
        }
        if !of.reviewed && of.review != PullReview::Approved && whole && of.merge.is_some() {
            return (NeedsYou, vec![ReviewAsked]);
        }
    }
    if let Some(first) = wrong.first() {
        return decided(Waiting, *first);
    }
    if running {
        return (Waiting, vec![ChecksRunning]);
    }
    let reason = match (of.review, of.merge) {
        (PullReview::Approved, Some(Merge::Clean | Merge::Unstable)) => Ready,
        (PullReview::Approved, Some(Merge::Behind)) => Behind,
        (PullReview::Approved, Some(Merge::Blocked)) => Blocked,
        (PullReview::Approved, _) => Unsettled,
        _ => ReviewWaiting,
    };
    (Waiting, vec![reason])
}

#[cfg(test)]
mod tests {
    use super::*;
    use PullGroup::*;
    use PullReason::*;

    /// The person's own, reviewed by nobody, with nothing in its way.
    fn plain() -> Standing {
        Standing {
            state: State::Open,
            draft: false,
            mine: true,
            owned: true,
            may_merge: true,
            asked: false,
            reviewed: false,
            review: PullReview::None,
            merge: Some(Merge::Clean),
            checks: checks(5, 0, 0),
            chat_asks: false,
            chat_works: false,
            kept: false,
        }
    }

    fn checks(passed: u32, failed: u32, running: u32) -> PullChecks {
        PullChecks {
            total: passed + failed + running,
            passed,
            failed,
            running,
        }
    }

    /// Takes one standing and says what it changes in it.
    macro_rules! with {
        ($base:expr; $($field:ident: $value:expr),* $(,)?) => {{
            let mut standing = $base;
            $(standing.$field = $value;)*
            standing
        }};
    }

    #[test]
    fn ones_own_pull_requests_stand_where_they_say_what_to_do() {
        let base = plain();
        for (what, standing, group, reasons) in [
            ("nothing in its way", base, NeedsYou, vec![Ready]),
            (
                "approved",
                with!(base; review: PullReview::Approved),
                NeedsYou,
                vec![Ready],
            ),
            (
                "a check that need not pass is missing",
                with!(base; merge: Some(Merge::Unstable)),
                NeedsYou,
                vec![Ready],
            ),
            (
                "no checks at all",
                with!(base; checks: checks(0, 0, 0)),
                NeedsYou,
                vec![Ready],
            ),
            (
                "conflicts",
                with!(base; merge: Some(Merge::Conflicts)),
                NeedsYou,
                vec![Conflicts],
            ),
            (
                "changes asked",
                with!(base; review: PullReview::ChangesAsked),
                NeedsYou,
                vec![ChangesAsked],
            ),
            (
                "failed",
                with!(base; checks: checks(3, 2, 0)),
                NeedsYou,
                vec![ChecksFailed],
            ),
            (
                "failed while others run",
                with!(base; checks: checks(3, 1, 2)),
                NeedsYou,
                vec![ChecksFailed],
            ),
            (
                "everything at once",
                with!(base; merge: Some(Merge::Conflicts), review: PullReview::ChangesAsked, checks: checks(0, 1, 0)),
                NeedsYou,
                vec![Conflicts, ChangesAsked, ChecksFailed],
            ),
            (
                "running",
                with!(base; checks: checks(3, 0, 2)),
                Working,
                vec![ChecksRunning],
            ),
            (
                "running and blocked by them",
                with!(base; checks: checks(3, 0, 2), merge: Some(Merge::Blocked)),
                Working,
                vec![ChecksRunning],
            ),
            (
                "not worked out",
                with!(base; merge: Some(Merge::Unknown)),
                Working,
                vec![Unsettled],
            ),
            (
                "not asked yet",
                with!(base; merge: None),
                Working,
                vec![Unsettled],
            ),
            (
                "a review is needed",
                with!(base; review: PullReview::Required, merge: Some(Merge::Blocked)),
                Waiting,
                vec![ReviewWaiting],
            ),
            (
                "behind",
                with!(base; merge: Some(Merge::Behind)),
                NeedsYou,
                vec![Behind],
            ),
            (
                "held by a rule",
                with!(base; merge: Some(Merge::Blocked), review: PullReview::Approved),
                Waiting,
                vec![Blocked],
            ),
            (
                "green, but somebody else merges there",
                with!(base; may_merge: false, owned: false),
                Waiting,
                vec![ReviewWaiting],
            ),
            ("a draft", with!(base; draft: true), Drafts, vec![]),
            (
                "a draft that fails",
                with!(base; draft: true, checks: checks(1, 1, 0)),
                Drafts,
                vec![ChecksFailed],
            ),
            (
                "a draft that runs",
                with!(base; draft: true, checks: checks(1, 0, 1)),
                Drafts,
                vec![ChecksRunning],
            ),
            (
                "merged",
                with!(base; state: State::Merged, draft: true, chat_asks: true),
                Done,
                vec![Merged],
            ),
            (
                "closed",
                with!(base; state: State::Closed, checks: checks(0, 3, 0)),
                Done,
                vec![Closed],
            ),
        ] {
            assert_eq!(sort(&standing), (group, reasons), "{what}");
        }
    }

    #[test]
    fn a_chat_on_it_comes_before_what_github_says() {
        let failed = with!(plain(); checks: checks(1, 1, 0));
        for (what, standing, group, reasons) in [
            (
                "its agent asks",
                with!(failed; chat_asks: true, chat_works: true),
                NeedsYou,
                vec![ChatAsks, ChecksFailed],
            ),
            (
                "its agent is at work",
                with!(failed; chat_works: true),
                Working,
                vec![AgentAtWork, ChecksFailed],
            ),
            ("nobody is at work", failed, NeedsYou, vec![ChecksFailed]),
            (
                "Ghost keeps at it",
                with!(failed; kept: true),
                Working,
                vec![KeptGreen, ChecksFailed],
            ),
            (
                "Ghost waits for the checks",
                with!(plain(); kept: true, checks: checks(1, 0, 1)),
                Working,
                vec![KeptGreen],
            ),
            (
                "Ghost keeps at it and all is green",
                with!(plain(); kept: true),
                NeedsYou,
                vec![Ready],
            ),
            (
                "Ghost cannot answer conflicts",
                with!(failed; kept: true, merge: Some(Merge::Conflicts)),
                NeedsYou,
                vec![Conflicts, ChecksFailed],
            ),
            (
                "a draft its agent works on",
                with!(plain(); draft: true, chat_works: true),
                Working,
                vec![AgentAtWork],
            ),
        ] {
            assert_eq!(sort(&standing), (group, reasons), "{what}");
        }
    }

    #[test]
    fn somebody_elses_waits_for_the_person_only_when_it_does() {
        let theirs = with!(plain(); mine: false, owned: false, may_merge: false);
        let here = with!(plain(); mine: false);
        for (what, standing, group, reasons) in [
            (
                "asked to review",
                with!(theirs; asked: true),
                NeedsYou,
                vec![ReviewAsked],
            ),
            (
                "asked to review while it fails",
                with!(theirs; asked: true, checks: checks(0, 1, 0)),
                NeedsYou,
                vec![ReviewAsked, ChecksFailed],
            ),
            ("in their repository", theirs, Waiting, vec![ReviewWaiting]),
            (
                "in their repository, approved",
                with!(theirs; review: PullReview::Approved),
                Waiting,
                vec![Ready],
            ),
            (
                "in their repository, not asked yet",
                with!(theirs; review: PullReview::Approved, merge: None),
                Waiting,
                vec![Unsettled],
            ),
            (
                "in their repository, failing",
                with!(theirs; checks: checks(0, 1, 0)),
                Waiting,
                vec![ChecksFailed],
            ),
            ("in my repository, new", here, NeedsYou, vec![ReviewAsked]),
            (
                "in my repository, nothing known yet",
                with!(here; merge: None),
                Waiting,
                vec![ReviewWaiting],
            ),
            (
                "in my repository, reviewed as it is",
                with!(here; reviewed: true),
                Waiting,
                vec![ReviewWaiting],
            ),
            (
                "in my repository, approved",
                with!(here; review: PullReview::Approved, reviewed: true),
                NeedsYou,
                vec![Ready],
            ),
            (
                "in my repository, failing",
                with!(here; checks: checks(0, 2, 0)),
                Waiting,
                vec![ChecksFailed],
            ),
            (
                "in my repository, running",
                with!(here; checks: checks(0, 0, 2)),
                Waiting,
                vec![ChecksRunning],
            ),
            (
                "a draft of theirs",
                with!(theirs; draft: true),
                Drafts,
                vec![],
            ),
        ] {
            assert_eq!(sort(&standing), (group, reasons), "{what}");
        }
    }

    /// Whatever GitHub says one day, a row has a group, and an open one is never filed as done.
    #[test]
    fn every_standing_has_one_group_and_open_ones_have_a_reason() {
        let mut seen = 0;
        for bits in 0..512u32 {
            let on = |bit: u32| bits & (1 << bit) != 0;
            for review in [
                PullReview::None,
                PullReview::Required,
                PullReview::Approved,
                PullReview::ChangesAsked,
            ] {
                for merge in [
                    None,
                    Some(Merge::Clean),
                    Some(Merge::Unstable),
                    Some(Merge::Behind),
                    Some(Merge::Blocked),
                    Some(Merge::Conflicts),
                    Some(Merge::Unknown),
                ] {
                    let standing = Standing {
                        state: State::Open,
                        draft: on(0),
                        mine: on(1),
                        owned: on(2),
                        may_merge: on(3),
                        asked: on(4),
                        reviewed: on(5),
                        review,
                        merge,
                        checks: checks(1, u32::from(on(6)), u32::from(on(6) != on(1))),
                        chat_asks: on(7),
                        chat_works: on(8),
                        kept: on(5),
                    };
                    let (group, reasons) = sort(&standing);
                    assert_ne!(group, Done);
                    assert!(group == Drafts || !reasons.is_empty(), "{standing:?}");
                    let mut once = reasons.clone();
                    once.dedup();
                    assert_eq!(once, reasons, "{standing:?}");
                    if group == NeedsYou && !(standing.mine || standing.owned || standing.asked) {
                        assert_eq!(reasons[0], ChatAsks, "{standing:?}");
                    }
                    seen += 1;
                }
            }
        }
        assert_eq!(seen, 512 * 4 * 7);
    }
}
