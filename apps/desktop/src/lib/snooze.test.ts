import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSummary, Snooze } from "../bindings";
import {
  asideText,
  fieldTime,
  shortWhen,
  snoozeChoices,
  soonestFirst,
  timeOfField,
  whenText,
} from "./snooze";

// A clock that is set forward and back again: the days around it have 23 and 25 hours.
beforeEach(() => vi.stubEnv("TZ", "America/New_York"));
afterEach(() => vi.unstubAllEnvs());

/** A time in the person's own clock; months from 1. */
const at = (year: number, month: number, day: number, hour = 0, minute = 0) =>
  new Date(year, month - 1, day, hour, minute).getTime();

/** Where the choices come out, as "day.month hour:minute". */
const offered = (now: number) =>
  Object.fromEntries(
    snoozeChoices(now).map((choice) => [
      choice.label,
      choice.until === null ? null : fieldTime(choice.until),
    ]),
  );

const until = (time: number | null): Snooze => ({ set_at: 0, until: time });
const chat = (id: string, snoozed?: Snooze) => ({ id, snoozed }) as ChatSummary;
const plain = (text: string) => text.replace(/\u202f/g, " ");

describe("the times a chat can be set aside to", () => {
  it("names them on an ordinary day", () => {
    // A Wednesday, 14:20.
    expect(offered(at(2026, 12, 30, 14, 20))).toEqual({
      "Later today": "2026-12-30T18:00",
      "Tomorrow morning": "2026-12-31T09:00",
      "Next week": "2027-01-04T09:00",
      "Until it needs me": null,
    });
  });

  it("keeps a full hour as it is", () => {
    expect(offered(at(2026, 12, 30, 14, 0))["Later today"]).toBe("2026-12-30T17:00");
    expect(offered(at(2026, 12, 30, 14, 1))["Later today"]).toBe("2026-12-30T18:00");
  });

  it("offers nothing later today once that is tomorrow", () => {
    expect(offered(at(2026, 12, 30, 20, 0))["Later today"]).toBe("2026-12-30T23:00");
    expect(Object.keys(offered(at(2026, 12, 30, 20, 1)))).toEqual([
      "Tomorrow morning",
      "Next week",
      "Until it needs me",
    ]);
  });

  it("knows that the night belongs to the day before", () => {
    expect(offered(at(2026, 12, 31, 1, 40))).toMatchObject({
      "This morning": "2026-12-31T09:00",
      "Tomorrow morning": "2027-01-01T09:00",
    });
    expect(offered(at(2026, 12, 31, 4, 59))).toHaveProperty("This morning");
    expect(offered(at(2026, 12, 31, 5, 0))).toMatchObject({ "Later today": "2026-12-31T08:00" });
  });

  it("means the week after when tomorrow is Monday, and a whole week on a Monday", () => {
    const weekOf = (day: number) => offered(at(2027, 1, day, 12))["Next week"];
    expect(weekOf(1)).toBe("2027-01-04T09:00"); // Friday
    expect(weekOf(2)).toBe("2027-01-04T09:00"); // Saturday
    expect(weekOf(3)).toBe("2027-01-11T09:00"); // Sunday
    expect(weekOf(4)).toBe("2027-01-11T09:00"); // Monday
    expect(weekOf(5)).toBe("2027-01-11T09:00"); // Tuesday
  });

  it("stays at nine when the clocks change", () => {
    // 14 March 2027, 02:00 becomes 03:00; 7 November 2027, 02:00 becomes 01:00.
    const spring = snoozeChoices(at(2027, 3, 13, 14));
    expect(spring[1]?.until).toBe(at(2027, 3, 14, 9));
    expect((spring[1]?.until ?? 0) - at(2027, 3, 13, 9)).toBe(23 * 3_600_000);
    const autumn = snoozeChoices(at(2027, 11, 6, 14));
    expect(autumn[1]?.until).toBe(at(2027, 11, 7, 9));
    expect((autumn[1]?.until ?? 0) - at(2027, 11, 6, 9)).toBe(25 * 3_600_000);
    // And the words count days, not hours.
    expect(plain(whenText(at(2027, 3, 14, 9), at(2027, 3, 13, 23, 30)))).toBe("Tomorrow, 9:00 AM");
    expect(plain(whenText(at(2027, 11, 8, 0, 15), at(2027, 11, 7, 0, 5)))).toBe(
      "Tomorrow, 12:15 AM",
    );
  });

  it("never offers a time that has passed", () => {
    for (let hour = 0; hour < 24 * 8; hour++) {
      const now = at(2027, 3, 10, hour, 30);
      for (const choice of snoozeChoices(now)) {
        if (choice.until !== null) expect(choice.until).toBeGreaterThan(now);
      }
    }
  });
});

describe("a time in words", () => {
  const words = (time: number | null) => {
    const now = at(2026, 12, 30, 14, 20);
    return [
      time === null ? "" : plain(whenText(time, now)),
      plain(shortWhen(until(time), now)),
      plain(asideText(until(time), now)),
    ] as const;
  };

  it.each([
    [[2026, 12, 30, 18], "Today, 6:00 PM", "6:00 PM", "Set aside until 6:00 PM"],
    [[2026, 12, 31, 9], "Tomorrow, 9:00 AM", "Tomorrow", "Set aside until tomorrow, 9:00 AM"],
    [[2027, 1, 4, 9], "Monday, 9:00 AM", "Mon", "Set aside until Monday, 9:00 AM"],
    // A week on is the same weekday again: the date says which.
    [[2027, 1, 6, 9], "Jan 6, 9:00 AM", "Jan 6", "Set aside until Jan 6, 9:00 AM"],
    [[2027, 12, 1, 9], "Dec 1, 2027, 9:00 AM", "Dec 1, 2027", null],
  ] as const)("says when it is %s", ([year, month, day, hour], long, short, aside) => {
    const [saidLong, saidShort, saidAside] = words(at(year, month, day, hour));
    expect(saidLong).toBe(long);
    expect(saidShort).toBe(short);
    if (aside) expect(saidAside).toBe(aside);
  });

  it("says that it waits for no time", () => {
    expect(words(null)).toEqual(["", "Until needed", "Set aside until it needs you"]);
  });
});

describe("the list of what is set aside", () => {
  it("shows what comes back first at the top, and what waits for no time last", () => {
    const chats = [
      chat("needed", until(null)),
      chat("monday", until(300)),
      chat("later", until(100)),
      chat("needed too", until(null)),
      chat("tomorrow", until(200)),
    ];
    expect(soonestFirst(chats).map((item) => item.id)).toEqual([
      "later",
      "tomorrow",
      "monday",
      "needed",
      "needed too",
    ]);
  });
});

describe("a time of one's own", () => {
  it("goes through its field unchanged, to the minute", () => {
    const time = at(2027, 1, 4, 9, 5);
    expect(fieldTime(time)).toBe("2027-01-04T09:05");
    expect(timeOfField(fieldTime(time))).toBe(time);
  });

  it("is nothing while the field holds none", () => {
    expect(timeOfField("")).toBeNull();
    expect(timeOfField("2027-13-40T99:00")).toBeNull();
    // Typed by hand: a day alone is no time, and would be read in another clock.
    expect(timeOfField("2027-01-04")).toBeNull();
    expect(timeOfField("tomorrow")).toBeNull();
    expect(timeOfField(" 2027-01-04 09:05 ")).toBe(at(2027, 1, 4, 9, 5));
  });
});
