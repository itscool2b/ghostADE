//! When a schedule is due. The one place that reads this computer's calendar: its own clock and
//! days, across a clock change and a time zone the computer moves to.
//!
//! - A time the clock jumps over in spring is the moment it jumped: 02:30 runs at 03:00.
//! - A time the clock shows twice in autumn is the first of the two, so it runs once.
//! - A day runs once, also when the computer moves to a zone where that day's time is still to come.
//! - "Every 45 minutes" is counted in minutes that pass and knows no clock and no zone.

use crate::chatstore::schedules::Counted;
use ghost_protocol::Millis;
use ghost_protocol::schedules::ScheduleWhen;

const MINUTE: Millis = 60_000;
const HOUR_SECONDS: i64 = 3600;
const DAY_SECONDS: i64 = 24 * HOUR_SECONDS;
/// Days looked through for one that fits: a week, and another for a week whose day was left out
/// (a computer moved over the date line).
const DAYS: i64 = 15;

/// How far a computer's clock is ahead of UTC at a moment, in seconds.
pub(crate) trait Zone {
    fn offset(&self, at: Millis) -> i64;
}

/// A time a schedule is due at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Slot {
    pub(super) at: Millis,
    /// The day it belongs to on the computer's calendar, counted from 1970. None for a schedule
    /// that only counts minutes.
    pub(super) day: Option<i64>,
}

impl Counted {
    /// As of `now`, for a clock that was put back since: a time that has not come yet cannot be
    /// behind the schedule, nor can a day after tomorrow (a zone moves the day by one at most).
    fn as_of(self, now: Millis, today: i64) -> Counted {
        Counted {
            from: self.from.min(now),
            day: self.day.filter(|day| *day <= today + 1),
        }
    }

    fn leaves(self, slot: Slot) -> bool {
        slot.at > self.from
            && match (slot.day, self.day) {
                (Some(slot), Some(done)) => slot > done,
                _ => true,
            }
    }
}

/// The newest time up to `now` that `counted` leaves: what is due, or None. One, however many
/// times went by while the computer slept.
pub(super) fn due(
    when: &ScheduleWhen,
    counted: Counted,
    now: Millis,
    zone: &dyn Zone,
) -> Option<Slot> {
    let today = day_of(zone, now);
    let counted = counted.as_of(now, today);
    match when {
        ScheduleWhen::Every { minutes } => {
            let period = Millis::from(*minutes).max(1) * MINUTE;
            let times = (now - counted.from) / period;
            (times > 0).then(|| Slot {
                at: counted.from + times * period,
                day: None,
            })
        }
        ScheduleWhen::At { hour, minute, days } => (0..DAYS)
            .map(|back| today - back)
            .filter(|day| falls_on(days, *day))
            .filter_map(|day| slot(zone, day, *hour, *minute))
            .find(|slot| slot.at <= now)
            .filter(|slot| counted.leaves(*slot)),
    }
}

/// The first time after `now` that `counted` leaves.
pub(super) fn next(
    when: &ScheduleWhen,
    counted: Counted,
    now: Millis,
    zone: &dyn Zone,
) -> Option<Slot> {
    let today = day_of(zone, now);
    let counted = counted.as_of(now, today);
    match when {
        ScheduleWhen::Every { minutes } => {
            let period = Millis::from(*minutes).max(1) * MINUTE;
            let times = (now - counted.from) / period + 1;
            Some(Slot {
                at: counted.from + times * period,
                day: None,
            })
        }
        ScheduleWhen::At { hour, minute, days } => (0..=DAYS)
            .map(|ahead| today + ahead)
            .filter(|day| falls_on(days, *day))
            .filter_map(|day| slot(zone, day, *hour, *minute))
            .find(|slot| slot.at > now && counted.leaves(*slot)),
    }
}

/// The day a moment falls on, on the computer's calendar, counted from 1970.
pub(super) fn day_of(zone: &dyn Zone, at: Millis) -> i64 {
    (at.div_euclid(1000) + zone.offset(at)).div_euclid(DAY_SECONDS)
}

/// Whether a day is one of `days` (0 is Monday). 1970 began on a Thursday.
fn falls_on(days: &[u8], day: i64) -> bool {
    let weekday = (day + 3).rem_euclid(7);
    days.iter().any(|named| i64::from(*named) == weekday)
}

fn slot(zone: &dyn Zone, day: i64, hour: u8, minute: u8) -> Option<Slot> {
    let at = moment(zone, day, i64::from(hour) * 60 + i64::from(minute))? * 1000;
    Some(Slot { at, day: Some(day) })
}

/// The first moment of `day` at which the computer's clock shows `minute` of the day or later, in
/// seconds since 1970. None for a day the computer's calendar left out.
fn moment(zone: &dyn Zone, day: i64, minute: i64) -> Option<i64> {
    let offset = |seconds: i64| zone.offset(seconds * 1000);
    let clock = day * DAY_SECONDS + minute * 60;
    // Clocks are at most 14 hours ahead of UTC and 12 behind it: the moment is between these two,
    // and so is a change of the clock that matters for it.
    let (mut before, mut after) = (clock - 15 * HOUR_SECONDS, clock + 13 * HOUR_SECONDS);
    let (old, new) = (offset(before), offset(after));
    if old == new {
        return Some(clock - old);
    }
    // As the clock went before a change, which is also the first of two moments it shows a time
    // twice; else as it goes after one.
    for (ahead, moment) in [(old, clock - old), (new, clock - new)] {
        if offset(moment) == ahead {
            return Some(moment);
        }
    }
    // The clock jumped over the time: the moment it did.
    while after - before > 1 {
        let middle = before + (after - before) / 2;
        if offset(middle) == old {
            before = middle;
        } else {
            after = middle;
        }
    }
    (day_of(zone, after * 1000) == day).then_some(after)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A zone as its changes: UTC seconds at which the clock went to another offset.
    struct Changes {
        first: i64,
        then: &'static [(i64, i64)],
    }

    impl Zone for Changes {
        fn offset(&self, at: Millis) -> i64 {
            let seconds = at.div_euclid(1000);
            self.then
                .iter()
                .rev()
                .find(|(change, _)| *change <= seconds)
                .map_or(self.first, |(_, offset)| *offset)
        }
    }

    const UTC: Changes = Changes {
        first: 0,
        then: &[],
    };
    /// Summer time from 29 March 2026 01:00 UTC to 25 October 2026 01:00 UTC.
    const BERLIN: Changes = Changes {
        first: 3600,
        then: &[(1_774_746_000, 7200), (1_792_890_000, 3600)],
    };
    /// Summer time from 8 March 2026 07:00 UTC to 1 November 2026 06:00 UTC.
    const NEW_YORK: Changes = Changes {
        first: -18_000,
        then: &[(1_772_953_200, -14_400), (1_793_512_800, -18_000)],
    };
    /// Half an hour of summer time: 5 April 2026 and 4 October 2026, both at 15:00/15:30 UTC the
    /// day before.
    const LORD_HOWE: Changes = Changes {
        first: 39_600,
        then: &[(1_775_314_800, 37_800), (1_791_041_400, 39_600)],
    };
    /// Midnight is left out: 26 April 2024 begins at 01:00 (Cairo, 25 April 22:00 UTC).
    const CAIRO: Changes = Changes {
        first: 7200,
        then: &[(1_714_082_400, 10_800)],
    };
    /// 30 December 2011 is left out: Samoa went over the date line at its midnight.
    const APIA: Changes = Changes {
        first: -36_000,
        then: &[(1_325_239_200, 50_400)],
    };
    const KATHMANDU: Changes = Changes {
        first: 20_700,
        then: &[],
    };

    /// Days since 1970 of a date (Howard Hinnant's civil calendar).
    fn days(year: i64, month: i64, day: i64) -> i64 {
        let year = if month <= 2 { year - 1 } else { year };
        let era = year.div_euclid(400);
        let of_era = year.rem_euclid(400);
        let of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
        era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
    }

    /// A UTC time as "2026-03-29 01:00", in milliseconds.
    fn utc(text: &str) -> Millis {
        let number = |from: usize, to: usize| text[from..to].parse::<i64>().expect("a number");
        (days(number(0, 4), number(5, 7), number(8, 10)) * DAY_SECONDS
            + number(11, 13) * HOUR_SECONDS
            + number(14, 16) * 60)
            * 1000
    }

    fn at(hour: u8, minute: u8, days: &[u8]) -> ScheduleWhen {
        ScheduleWhen::At {
            hour,
            minute,
            days: days.to_vec(),
        }
    }

    const EVERY_DAY: &[u8] = &[0, 1, 2, 3, 4, 5, 6];
    const WEEKDAYS: &[u8] = &[0, 1, 2, 3, 4];

    fn from(at: &str) -> Counted {
        Counted {
            from: utc(at),
            day: None,
        }
    }

    /// The next `count` starts after `start`, each counted as it comes.
    fn starts(when: &ScheduleWhen, start: &str, zone: &dyn Zone, count: usize) -> Vec<Millis> {
        let mut now = utc(start);
        let mut counted = from(start);
        (0..count)
            .map(|_| {
                let slot = next(when, counted, now, zone).expect("a next time");
                assert!(slot.at > now);
                assert_eq!(
                    due(when, counted, slot.at, zone),
                    Some(slot),
                    "what is next is due when it comes"
                );
                assert_eq!(
                    due(when, counted, slot.at - 1, zone),
                    None,
                    "and not a moment earlier"
                );
                now = slot.at;
                counted = Counted {
                    from: slot.at,
                    day: slot.day,
                };
                slot.at
            })
            .collect()
    }

    #[test]
    fn the_next_times_of_a_schedule() {
        type Case<'a> = (&'a str, ScheduleWhen, &'a str, &'a dyn Zone, &'a [&'a str]);
        let table: &[Case<'_>] = &[
            (
                "every day at nine, in winter time and in summer time",
                at(9, 0, EVERY_DAY),
                "2026-03-27 12:00",
                &BERLIN,
                &["2026-03-28 08:00", "2026-03-29 07:00", "2026-03-30 07:00"],
            ),
            (
                "weekdays: Friday, then Monday",
                at(9, 0, WEEKDAYS),
                "2026-12-31 12:00",
                &UTC,
                &["2027-01-01 09:00", "2027-01-04 09:00", "2027-01-05 09:00"],
            ),
            (
                "chosen days: Tuesday and Saturday",
                at(18, 45, &[1, 5]),
                "2026-12-30 00:00",
                &KATHMANDU,
                &["2027-01-02 13:00", "2027-01-05 13:00", "2027-01-09 13:00"],
            ),
            (
                "one day of the week, asked on that day after its time",
                at(7, 30, &[2]),
                "2026-12-30 07:30",
                &UTC,
                &["2027-01-06 07:30", "2027-01-13 07:30"],
            ),
            (
                "an hour left out in spring runs at the next there is",
                at(2, 30, EVERY_DAY),
                "2026-03-28 12:00",
                &BERLIN,
                &["2026-03-29 01:00", "2026-03-30 00:30"],
            ),
            (
                "the same, west of UTC",
                at(2, 0, EVERY_DAY),
                "2026-03-07 12:00",
                &NEW_YORK,
                &["2026-03-08 07:00", "2026-03-09 06:00"],
            ),
            (
                "an hour that comes twice in autumn runs once, the first time",
                at(2, 30, EVERY_DAY),
                "2026-10-24 12:00",
                &BERLIN,
                &["2026-10-25 00:30", "2026-10-26 01:30"],
            ),
            (
                "the same, west of UTC",
                at(1, 0, EVERY_DAY),
                "2026-10-31 12:00",
                &NEW_YORK,
                &["2026-11-01 05:00", "2026-11-02 06:00"],
            ),
            (
                "a clock that changes by half an hour, back",
                at(1, 45, EVERY_DAY),
                "2026-04-04 00:00",
                &LORD_HOWE,
                &["2026-04-04 14:45", "2026-04-05 15:15"],
            ),
            (
                "a clock that changes by half an hour, forward",
                at(2, 15, EVERY_DAY),
                "2026-10-03 00:00",
                &LORD_HOWE,
                &["2026-10-03 15:30", "2026-10-04 15:15"],
            ),
            (
                "a midnight that is left out",
                at(0, 0, EVERY_DAY),
                "2024-04-25 12:00",
                &CAIRO,
                &["2024-04-25 22:00", "2024-04-26 21:00"],
            ),
            (
                "a day that is left out",
                at(9, 0, EVERY_DAY),
                "2011-12-29 12:00",
                &APIA,
                &["2011-12-29 19:00", "2011-12-30 19:00"],
            ),
            (
                "a weekly day that is left out waits for the next week",
                at(9, 0, &[4]),
                "2011-12-29 12:00",
                &APIA,
                &["2012-01-05 19:00"],
            ),
            (
                "a leap day",
                at(12, 0, EVERY_DAY),
                "2028-02-28 13:00",
                &UTC,
                &["2028-02-29 12:00", "2028-03-01 12:00"],
            ),
            (
                "a year that is not a leap year",
                at(12, 0, EVERY_DAY),
                "2027-02-28 13:00",
                &UTC,
                &["2027-03-01 12:00"],
            ),
            (
                "every 45 minutes, across a clock change",
                ScheduleWhen::Every { minutes: 45 },
                "2026-03-29 00:00",
                &BERLIN,
                &["2026-03-29 00:45", "2026-03-29 01:30", "2026-03-29 02:15"],
            ),
            (
                "every week",
                ScheduleWhen::Every { minutes: 7 * 1440 },
                "2026-12-30 10:20",
                &UTC,
                &["2027-01-06 10:20", "2027-01-13 10:20"],
            ),
        ];
        for (what, when, start, zone, expected) in table {
            let expected: Vec<Millis> = expected.iter().map(|text| utc(text)).collect();
            assert_eq!(
                starts(when, start, *zone, expected.len()),
                expected,
                "{what}"
            );
        }
    }

    #[test]
    fn times_slept_through_are_due_once_and_the_newest_of_them() {
        let daily = at(9, 0, EVERY_DAY);
        let counted = Counted {
            from: utc("2026-12-21 09:00"),
            day: Some(days(2026, 12, 21)),
        };
        assert_eq!(
            due(&daily, counted, utc("2026-12-24 10:00"), &UTC).map(|slot| slot.at),
            Some(utc("2026-12-24 09:00"))
        );
        // Friday's, on a Sunday: older than a day, which is the caller's to say.
        assert_eq!(
            due(
                &at(9, 0, WEEKDAYS),
                Counted {
                    from: utc("2026-12-24 09:00"),
                    day: Some(days(2026, 12, 24)),
                },
                utc("2026-12-27 12:00"),
                &UTC
            )
            .map(|slot| slot.at),
            Some(utc("2026-12-25 09:00"))
        );
        assert_eq!(
            due(
                &ScheduleWhen::Every { minutes: 45 },
                from("2026-12-21 00:00"),
                utc("2026-12-21 02:20"),
                &UTC
            )
            .map(|slot| slot.at),
            Some(utc("2026-12-21 02:15"))
        );
    }

    #[test]
    fn a_day_runs_once_when_the_computer_moves_to_another_zone() {
        let daily = at(9, 0, EVERY_DAY);
        // Monday, 15 June 2026: nine in Berlin is over. Six hours further west nine comes again.
        let monday = days(2026, 6, 15);
        let counted = Counted {
            from: utc("2026-06-15 07:00"),
            day: Some(monday),
        };
        let landed = utc("2026-06-15 13:30");
        assert_eq!(day_of(&NEW_YORK, landed), monday);
        assert_eq!(due(&daily, counted, landed, &NEW_YORK), None);
        assert_eq!(
            next(&daily, counted, landed, &NEW_YORK).map(|slot| slot.at),
            Some(utc("2026-06-16 13:00"))
        );
        // East: nine of that day went by on the way, so it is due once, late.
        let counted = Counted {
            from: utc("2026-06-14 13:00"),
            day: Some(monday - 1),
        };
        assert_eq!(
            due(&daily, counted, utc("2026-06-15 10:00"), &BERLIN),
            Some(Slot {
                at: utc("2026-06-15 07:00"),
                day: Some(monday)
            })
        );
    }

    #[test]
    fn a_clock_put_back_does_not_hold_a_schedule_up() {
        // It ran while the clock stood a year ahead.
        let counted = Counted {
            from: utc("2027-12-30 09:00"),
            day: Some(days(2027, 12, 30)),
        };
        let now = utc("2026-12-30 10:00");
        let daily = at(9, 0, EVERY_DAY);
        assert_eq!(due(&daily, counted, now, &UTC), None, "not at once");
        assert_eq!(
            next(&daily, counted, now, &UTC).map(|slot| slot.at),
            Some(utc("2026-12-31 09:00"))
        );
        let every = ScheduleWhen::Every { minutes: 60 };
        assert_eq!(due(&every, counted, now, &UTC), None);
        assert_eq!(
            next(&every, counted, now, &UTC).map(|slot| slot.at),
            Some(utc("2026-12-30 11:00"))
        );
        // An hour back on the day it ran: that day is done.
        let counted = Counted {
            from: utc("2026-12-30 09:00"),
            day: Some(days(2026, 12, 30)),
        };
        assert_eq!(
            next(&daily, counted, utc("2026-12-30 08:10"), &UTC).map(|slot| slot.at),
            Some(utc("2026-12-31 09:00"))
        );
    }

    #[test]
    fn a_schedule_for_no_day_is_never_due() {
        let never = at(9, 0, &[]);
        let now = utc("2026-12-30 10:00");
        assert_eq!(due(&never, from("2026-12-01 00:00"), now, &UTC), None);
        assert_eq!(next(&never, from("2026-12-01 00:00"), now, &UTC), None);
    }
}
