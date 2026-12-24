import { describe, expect, it } from "vitest";
import { createFrameClock } from "../frameClock";
import { ghostFlier } from "./ghostFlier";
import { type FlightPose, flightTime, GHOST_RATIO } from "./ghostFlight";

const HOME: FlightPose = { x: 200, y: 160, size: 120 };
const AWAY: FlightPose = { x: 900, y: 420, size: 90 };

/** A ghost in a layer a thousand pixels wide, on a clock the test turns by hand. */
function setUp() {
  const frames: ((time: number) => void)[] = [];
  const clock = createFrameClock({
    request: (callback) => frames.push(callback),
    cancel: () => {
      frames.length = 0;
    },
  });
  const style = {} as CSSStyleDeclaration;
  let marked = false;
  const told: string[] = [];
  const flier = ghostFlier(
    {
      style,
      toggleAttribute: (_name: string, on?: boolean) => {
        marked = Boolean(on);
        return marked;
      },
    },
    () => ({
      carry: (across, down) => told.push(across || down ? "carried" : "still"),
      face: (way) => told.push(way === 1 ? "right" : "left"),
      land: () => told.push("land"),
    }),
    () => 1000,
    () => clock,
  );
  let at = 5000;
  return {
    flier,
    style,
    told,
    marked: () => marked,
    /** Lets so many milliseconds pass, a frame every sixteen. */
    pass: (ms: number) => {
      for (let left = ms; left > 0; left -= 16) {
        at += 16;
        for (const frame of frames.splice(0)) frame(at);
      }
    },
    idle: () => frames.length === 0,
  };
}

describe("the ghost's flier", () => {
  it("stands the middle of the ghost where it is told, laid out as wide as it is drawn", () => {
    const { flier, style } = setUp();
    flier.stand(HOME);
    expect(style.width).toBe("120.00px");
    expect(style.transform).toBe(
      `translate(140.00px, ${(160 - 60 * GHOST_RATIO).toFixed(2)}px) scale(1.0000)`,
    );
    expect(flier.now).toEqual(HOME);
  });

  it("flies there, tells the ghost how it is carried, sets it down and leaves the clock", async () => {
    const { flier, told, marked, pass, idle } = setUp();
    flier.stand(HOME);
    const there = flier.fly(() => AWAY);
    expect(flier.flying).toBe(true);
    expect(marked()).toBe(true);
    pass(200);
    expect(flier.now.x).toBeGreaterThan(HOME.x);
    expect(flier.now.x).toBeLessThan(AWAY.x);
    pass(flightTime(HOME, AWAY));
    await expect(there).resolves.toBe(true);
    expect(flier.now).toEqual(AWAY);
    expect(flier.flying).toBe(false);
    expect(marked()).toBe(false);
    expect(idle()).toBe(true);
    expect(told[0]).toBe("right");
    expect(told).toContain("carried");
    expect(told.slice(-1)).toEqual(["land"]);
  });

  it("says how far along it is, and faces the way it is asked to once it is there", async () => {
    const { flier, told, pass } = setUp();
    flier.stand(HOME);
    const there = flier.fly(() => AWAY, { faces: () => -1 });
    expect(flier.along).toBe(0);
    pass(16 + flightTime(HOME, AWAY) / 2);
    expect(flier.along).toBeGreaterThan(0.4);
    expect(flier.along).toBeLessThan(0.6);
    pass(flightTime(HOME, AWAY));
    await there;
    expect(flier.along).toBe(1);
    expect(told.filter((word) => word === "right" || word === "left")).toEqual(["right", "left"]);
  });

  it("does not turn round for a way straight up or down", async () => {
    const { flier, told, pass } = setUp();
    flier.stand(HOME);
    const there = flier.fly(() => ({ ...HOME, x: HOME.x - 6, y: 500 }), { faces: () => -1 });
    pass(400);
    expect(told).not.toContain("right");
    expect(told).not.toContain("left");
    pass(600);
    await there;
    expect(told.filter((word) => word === "right" || word === "left")).toEqual(["left"]);
  });

  it("starts from its first frame, however long the page took to come up", () => {
    const { flier, pass } = setUp();
    flier.stand(HOME);
    void flier.fly(() => AWAY);
    pass(16);
    expect(flier.now).toMatchObject({ x: HOME.x, y: HOME.y });
  });

  it("follows a place that moves while it is on its way", async () => {
    const { flier, pass } = setUp();
    flier.stand(HOME);
    let place = AWAY;
    const there = flier.fly(() => place);
    pass(160);
    place = { x: 700, y: 300, size: 60 };
    pass(1000);
    await there;
    expect(flier.now).toEqual(place);
  });

  it("is sent elsewhere on the way without a jump, and the first errand hears that it failed", async () => {
    const { flier, pass } = setUp();
    flier.stand(HOME);
    const first = flier.fly(() => AWAY);
    pass(240);
    const before = flier.now;
    const second = flier.fly(() => HOME);
    expect(flier.now).toEqual(before);
    await expect(first).resolves.toBe(false);
    pass(1000);
    await expect(second).resolves.toBe(true);
    expect(flier.now).toEqual(HOME);
  });

  it("stops at once when it is stood somewhere", async () => {
    const { flier, pass, idle } = setUp();
    flier.stand(HOME);
    const there = flier.fly(() => AWAY);
    pass(100);
    flier.stand(AWAY);
    await expect(there).resolves.toBe(false);
    expect(flier.now).toEqual(AWAY);
    expect(idle()).toBe(true);
  });
});
