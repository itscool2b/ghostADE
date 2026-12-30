import { describe, expect, it } from "vitest";
import { atTime, goesOnWords, limitStanding } from "./goesOn";

const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 11, day, hour, minute).getTime();
const time = (when: number) =>
  new Date(when).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

describe("when a chat goes on by itself", () => {
  const now = at(30, 14, 0);

  it("says the time, and the day when it is another one", () => {
    const today = at(30, 17, 32);
    expect(atTime(today, now)).toBe(`at ${time(today)}`);
    // By the calendar, not by the hours: ten hours on is tomorrow.
    const tomorrow = at(31, 0, 5);
    expect(atTime(tomorrow, now)).toBe(`tomorrow at ${time(tomorrow)}`);
    const later = at(33, 9, 2);
    const weekday = new Date(later).toLocaleDateString([], { weekday: "long" });
    expect(atTime(later, now)).toBe(`${weekday} at ${time(later)}`);
  });

  it("names the date from a week on, when the day's name would mean today's", () => {
    const last = at(36, 9, 2);
    expect(atTime(last, now)).toMatch(
      new RegExp(`^${new Date(last).toLocaleDateString([], { weekday: "long" })} `, "u"),
    );
    const week = at(37, 9, 2);
    const date = new Date(week).toLocaleDateString([], { month: "long", day: "numeric" });
    expect(atTime(week, now)).toBe(`${date} at ${time(week)}`);
  });

  it("counts a day the clocks change as one day", () => {
    // The last Sunday of March and of October, and the American ones: 23 and 25 hours long
    // wherever this runs with a clock that changes.
    for (const [month, day] of [
      [2, 7],
      [2, 28],
      [9, 24],
      [9, 31],
    ] as const) {
      const before = new Date(2026, month, day, 12, 0).getTime();
      const after = new Date(2026, month, day + 1, 12, 0).getTime();
      expect(atTime(after, before)).toMatch(/^tomorrow at /u);
    }
  });

  it("says so when the time has come and it only waits for its turn", () => {
    expect(goesOnWords(at(30, 17, 32), now)).toBe(`Goes on at ${time(at(30, 17, 32))}`);
    expect(goesOnWords(now, now)).toBe("Goes on in a moment");
    expect(goesOnWords(at(30, 13, 0), now)).toBe("Goes on in a moment");
  });
});

describe("where a chat stands after its limit", () => {
  const now = 1_000_000;
  const chat = {
    goesOn: null,
    resetsAt: now + 1,
    held: true,
    queued: true,
    status: "ready",
  } as const;

  it("offers a time to go on, and says when it is planned or the limit is over", () => {
    const at = now + 500;
    expect(limitStanding({ ...chat, goesOn: { at } }, now)).toEqual({ state: "offered", at });
    expect(limitStanding({ ...chat, goesOn: { at, planned: true } }, now)).toEqual({
      state: "planned",
      at,
    });
    expect(limitStanding({ ...chat, goesOn: { at: now } }, now)).toEqual({ state: "over" });
    // Its time has come and it waits for its turn: still planned.
    expect(limitStanding({ ...chat, goesOn: { at: now, planned: true } }, now)).toEqual({
      state: "planned",
      at: now,
    });
  });

  it("offers nothing without a time, and says why only where the agent named none", () => {
    expect(limitStanding({ ...chat, resetsAt: null }, now)).toEqual({ state: "unknown" });
    expect(limitStanding(chat, now)).toEqual({ state: "nothing" });
    expect(limitStanding({ ...chat, queued: false, held: false, resetsAt: null }, now)).toEqual({
      state: "nothing",
    });
  });

  it("follows what goes on: on its way, and what became of it", () => {
    const sent = { ...chat, held: false };
    for (const status of ["starting", "ready"] as const)
      expect(limitStanding({ ...sent, status }, now)).toEqual({ state: "going" });
    expect(limitStanding({ ...sent, status: "failed" }, now)).toEqual({ state: "failed" });
    for (const status of ["running", "stopped", "auth_required", "cancelling"] as const)
      expect(limitStanding({ ...sent, status }, now)).toEqual({ state: "nothing" });
  });
});
