import { describe, expect, it } from "vitest";
import { type Opening, type Pressed, windowEnd } from "./opening";

/**
 * A window of 600 at the end of a list of 2,000, so it ends there. The line that is pressed begins
 * at 1,710 and has 266 of the list under it: 290 of the window lie below its beginning.
 */
const pressed: Pressed = { head: 10, foot: 34, below: 266, room: 290, followed: true };

/** The list with `more` in it, all of which opens by `part`. */
function opening(more: number, part = 1, rest: Partial<Opening> = {}): Opening {
  return {
    row: 1700,
    total: 2000 + more * part,
    window: 600,
    part,
    glides: true,
    rest: more * (1 - part),
    running: false,
    ...rest,
  };
}

/** Where the pressed line stands in the window, from its top. */
const lineAt = (end: number) => 1710 - (end - 600);

describe("where the window ends while something opens", () => {
  it("leaves the line alone when what opens has room under it", () => {
    for (const part of [0, 0.3, 0.7, 1]) expect(windowEnd(pressed, opening(200, part))).toBe(2000);
  });

  it("goes along as far as it takes to show what opens, and the air under it", () => {
    // It ends at 1,734 + 300, and 16 of air: 50 beyond the window.
    expect(windowEnd(pressed, opening(300))).toBe(2050);
    expect(lineAt(2050)).toBe(260);
  });

  it("never carries the line into the upper quarter", () => {
    expect(lineAt(windowEnd(pressed, opening(900)))).toBe(150);
    expect(lineAt(windowEnd(pressed, opening(20_000)))).toBe(150);
  });

  it("moves the line one way only, by the glide's own clock", () => {
    const places = [];
    for (let part = 0; part <= 1; part += 0.05)
      places.push(lineAt(windowEnd(pressed, opening(900, part))));
    expect(places[0]).toBe(310);
    for (const [at, place] of places.entries())
      if (at > 0) expect(place).toBeLessThanOrEqual(places[at - 1] as number);
    // All of the time what opens takes, however long it is: halfway there it has gone half the way.
    for (const more of [900, 20_000])
      expect(lineAt(windowEnd(pressed, opening(more, 0.5)))).toBe((310 + 150) / 2);
  });

  it("does not move down to make room above a line that stands low already", () => {
    // Pressed 20 under the window's top: it is in the upper quarter as it is.
    const high: Pressed = { ...pressed, below: 0, room: 580 };
    expect(windowEnd(high, opening(900))).toBe(1710 + 580);
  });

  it("leaves a reader alone when something below their window opens", () => {
    // From code: Find opens a fold, a screen reader a step.
    expect(windowEnd({ ...pressed, room: -300, followed: false }, opening(900))).toBe(1410);
  });

  it("goes with a line that something above it moves", () => {
    // The rows above came to their real heights meanwhile: 40 more.
    const end = windowEnd(pressed, { ...opening(200), row: 1740, total: 2240 });
    expect(end).toBe(2040);
  });

  it("keeps the last lines of a chat in view for whoever follows its end", () => {
    const last: Pressed = { ...pressed, below: 90, room: 114 };
    // 100 more: the list's end, not only the end of what opened.
    expect(windowEnd(last, { ...opening(100), row: 1876, total: 2100 })).toBe(2100);
    // Whoever does not follow it sees what they opened, and 16 of air.
    const reader: Pressed = { ...last, followed: false };
    expect(windowEnd(reader, { ...opening(100), row: 1876, total: 2100 })).toBe(2026);
  });

  it("goes on following an agent at work past something small", () => {
    const small = opening(60, 1, { running: true });
    expect(windowEnd(pressed, small)).toBe(2060);
    // Known from the first frame on, from what is still to come of it.
    expect(windowEnd(pressed, opening(60, 0.5, { running: true }))).toBe(2030);
    // Something long is there to be read, whatever the agent writes under it.
    expect(windowEnd(pressed, opening(200, 1, { running: true }))).toBe(2000);
    expect(windowEnd(pressed, opening(200, 0.1, { running: true }))).toBe(2000);
    // And it is not followed for a reader who has let go of the end, nor with nobody at work.
    expect(windowEnd({ ...pressed, followed: false }, small)).toBe(2000);
    expect(windowEnd(pressed, opening(60))).toBe(2000);
  });

  it("takes its time where what opens is there at once", () => {
    const at = (part: number) =>
      windowEnd(pressed, { ...opening(300), part, glides: false, rest: 0 });
    expect(at(0)).toBe(2000);
    expect(at(0.5)).toBeGreaterThan(2000);
    expect(at(0.5)).toBeLessThan(2050);
    expect(at(1)).toBe(2050);
  });
});
