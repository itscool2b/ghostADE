import { describe, expect, it } from "vitest";
import {
  bezierEase,
  type FlightOptions,
  type FlightPose,
  flightPose,
  flightTime,
  GHOST_RATIO,
  ghostPoint,
  sail,
} from "./ghostFlight";
import { LOGO_VIEWBOX } from "./logoPaths";

const WINDOW = { width: 1440, height: 900 };
const LEFT: FlightPose = { x: 300, y: 500, size: 120 };
const RIGHT: FlightPose = { x: 900, y: 500, size: 60 };

const at = (x: number, y: number, size = 44): FlightPose => ({ x, y, size });

/** Where the ghost is at so many even steps of a flight. */
const flown = (from: FlightPose, to: FlightPose, options?: FlightOptions, steps = 200) =>
  Array.from({ length: steps + 1 }, (_, step) =>
    flightPose(from, to, step / steps, WINDOW.width, options),
  );
const middle = (from: FlightPose, to: FlightPose, options?: FlightOptions) =>
  flightPose(from, to, 0.5, WINDOW.width, options);

/** The highest the ghost's drawing comes on a flight. */
const highest = (flight: readonly FlightPose[]) =>
  Math.min(...flight.map(({ y, size }) => y - (size * GHOST_RATIO) / 2));
const named = (from: FlightPose, to: FlightPose) => `${from.x},${from.y} to ${to.x},${to.y}`;

/** Every way between places all over the window, the ones along its edges too. */
const PLACES = [34, 260, 720, 1180, 1406].flatMap((x) =>
  [32, 110, 300, 620, 868].map((y) => at(x, y)),
);
const WAYS = PLACES.flatMap((from) =>
  PLACES.filter((to) => to !== from).map((to) => [from, to] as const),
);

describe("where a point of the logo is drawn", () => {
  const [across, down] = LOGO_VIEWBOX;
  /** The logo in its own units. */
  const whole = at(across / 2, down / 2, across);
  const upright = { x: 0, y: 0, lean: 0, wide: 1, tall: 1 };

  it("is where the logo has it, as far as it is from the middle and as large as the ghost is", () => {
    expect(ghostPoint([690, 520], whole, upright)).toEqual({ x: 690, y: 520 });
    const half = ghostPoint([across, 0], at(100, 100, across / 2), upright);
    expect(half.x).toBeCloseTo(100 + across / 4);
    expect(half.y).toBeCloseTo(100 - down / 4);
  });

  it("goes along as the ghost floats, leans, stretches and turns round", () => {
    // A hundred units to the right of the ghost's middle, and as much under that.
    const spot = ghostPoint([690, 520], whole, { x: 10, y: 0, lean: 90, wide: -1, tall: 1 });
    expect(spot.x).toBeCloseTo(600);
    expect(spot.y).toBeCloseTo(420);
    expect(ghostPoint([690, 620], whole, { ...upright, y: 5, wide: 0.5, tall: 2 })).toEqual({
      x: 640,
      y: 725,
    });
  });
});

describe("how long a flight takes", () => {
  it("is a moment next door, and grows with the way as far as its limit", () => {
    expect(flightTime(at(100, 100), at(112, 116))).toBe(160);
    expect(flightTime(at(100, 100), at(200, 100))).toBe(392);
    expect(flightTime(at(100, 100), at(700, 100))).toBe(552);
    expect(flightTime(at(0, 100), at(3000, 100))).toBe(820);
    expect(flightTime(at(0, 100), at(3000, 100), { longest: 1250 })).toBe(1250);
  });

  it("has time for a loop on top of that, and none next door, where there is no loop", () => {
    expect(flightTime(at(100, 100), at(700, 100), { loop: true })).toBe(552 + 520);
    expect(flightTime(at(0, 100), at(3000, 100), { loop: true })).toBe(820 + 520);
    expect(flightTime(at(100, 100), at(112, 116), { loop: true })).toBe(160);
  });
});

describe("a curve in time", () => {
  it("is the one CSS draws", () => {
    // The keywords' own curves, at half time and at a quarter of it.
    const ease = bezierEase(0.25, 0.1, 0.25, 1);
    const easeIn = bezierEase(0.42, 0, 1, 1);
    const easeOut = bezierEase(0, 0, 0.58, 1);
    const easeInOut = bezierEase(0.42, 0, 0.58, 1);
    expect(ease(0.5)).toBeCloseTo(0.8024, 4);
    expect(ease(0.25)).toBeCloseTo(0.4085, 4);
    expect(easeIn(0.5)).toBeCloseTo(0.3154, 4);
    expect(easeOut(0.5)).toBeCloseTo(0.6846, 4);
    expect(easeInOut(0.5)).toBeCloseTo(0.5, 6);
    expect(easeInOut(0.25)).toBeCloseTo(0.1292, 4);
    for (const t of [0.1, 0.35, 0.8]) expect(bezierEase(0, 0, 1, 1)(t)).toBeCloseTo(t, 6);
  });

  it("starts at nothing, ends at one, stays there, and never goes back on the way", () => {
    expect([-1, 0, 1, 2].map(sail)).toEqual([0, 0, 1, 1]);
    let before = 0;
    for (let t = 0; t <= 1; t += 0.002) {
      expect(sail(t)).toBeGreaterThanOrEqual(before);
      before = sail(t);
    }
  });
});

describe("a flight", () => {
  it("starts and ends exactly where it should, and holds outside its time", () => {
    for (const options of [{}, { loop: true }, { bow: 34 }]) {
      for (const [k, pose] of [
        [-0.2, LEFT],
        [0, LEFT],
        [1, RIGHT],
        [1.2, RIGHT],
      ] as const) {
        const { x, y, size } = flightPose(LEFT, RIGHT, k, WINDOW.width, options);
        expect(x).toBeCloseTo(pose.x, 6);
        expect(y).toBeCloseTo(pose.y, 6);
        expect(size).toBe(pose.size);
      }
    }
  });

  it("grows or shrinks evenly on the way", () => {
    expect(flown(LEFT, RIGHT, {}, 4).map(({ size }) => size)).toEqual([120, 105, 90, 75, 60]);
  });

  it("is a straight slide next door, asked for a loop or not", () => {
    const near = { ...LEFT, x: LEFT.x + 12, y: LEFT.y + 16 };
    for (const loop of [false, true])
      expect(middle(LEFT, near, { loop })).toEqual({ x: 306, y: 508, size: 120 });
  });

  it("bows upward across the window, whichever way it goes", () => {
    // Six hundred px across: at its limit of 160 px, half of which the arc itself rises.
    expect(middle(LEFT, RIGHT)).toEqual({ x: 600, y: 420, size: 90 });
    expect(middle(RIGHT, LEFT)).toEqual({ x: 600, y: 420, size: 90 });
  });

  it("bows less on a short way, and no further than it is asked to", () => {
    expect(middle(at(300, 500), at(400, 500)).y).toBeCloseTo(486, 6);
    expect(middle(LEFT, RIGHT, { bow: 34 }).y).toBeCloseTo(483, 6);
    for (const { y } of flown(LEFT, RIGHT, { bow: 0 })) expect(y).toBeCloseTo(500, 6);
  });

  it("bows to the side with more room on a way up or down", () => {
    for (const [top, foot] of [
      [at(100, 100), at(100, 700)],
      [at(100, 700), at(100, 100)],
    ] as const)
      expect(middle(top, foot).x).toBeCloseTo(180, 6);
    for (const [top, foot] of [
      [at(1340, 100), at(1340, 700)],
      [at(1340, 700), at(1340, 100)],
    ] as const)
      expect(middle(top, foot).x).toBeCloseTo(1260, 6);
  });

  it("never leaves the window at its sides or its foot", () => {
    for (const [from, to] of WAYS) {
      const flight = flown(from, to, {}, 50);
      const sides = flight.flatMap(({ x, size }) => [x - size / 2, x + size / 2]);
      const foot = Math.max(...flight.map(({ y, size }) => y + (size * GHOST_RATIO) / 2));
      expect(Math.min(...sides), named(from, to)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...sides), named(from, to)).toBeLessThanOrEqual(WINDOW.width);
      expect(foot, named(from, to)).toBeLessThanOrEqual(WINDOW.height);
    }
  });

  it("rises over the higher of its two ends by half its bow and no more", () => {
    // What two places at the top of a window need over them, so nobody has to try it.
    for (const bow of [34, 160])
      for (const [from, to] of WAYS)
        expect(highest(flown(from, to, { bow }, 50)), named(from, to)).toBeGreaterThanOrEqual(
          Math.min(from.y, to.y) - (from.size * GHOST_RATIO) / 2 - bow / 2 - 0.001,
        );
  });
});

describe("a loop", () => {
  /** What a loop adds to the way, at every step of it. */
  const loops = (from: FlightPose, to: FlightPose) => {
    const plain = flown(from, to);
    return flown(from, to, { loop: true }).map(({ x, y }, step) => ({
      x: x - (plain[step]?.x ?? 0),
      y: y - (plain[step]?.y ?? 0),
    }));
  };

  it("goes once round a circle, and is back on its way after it", () => {
    const added = loops(LEFT, RIGHT);
    const radius = Math.max(...added.map(({ x }) => x));
    expect(radius).toBeCloseTo(72, 0);
    let round = 0;
    let before = Math.PI / 2;
    for (const { x, y } of added) {
      expect(Math.hypot(x, y + radius)).toBeCloseTo(radius, 0);
      const angle = Math.atan2(y + radius, x);
      const step = angle - before;
      round += step - 2 * Math.PI * Math.round(step / (2 * Math.PI));
      before = angle;
    }
    expect(Math.abs(round)).toBeCloseTo(2 * Math.PI, 3);
    for (const step of [0, 1, -1]) {
      const { x, y } = added.at(step) ?? { x: 1, y: 1 };
      expect(Math.hypot(x, y)).toBeLessThan(0.01);
    }
  });

  it("goes on ahead before it comes back over, whichever way it flies", () => {
    expect(loops(LEFT, RIGHT).find(({ x }) => Math.abs(x) > 1)?.x).toBeGreaterThan(0);
    expect(loops(RIGHT, LEFT).find(({ x }) => Math.abs(x) > 1)?.x).toBeLessThan(0);
  });

  it("climbs where there is room over it, and dives where the window's top is in the way", () => {
    for (const { y } of loops(LEFT, RIGHT)) expect(y).toBeLessThanOrEqual(0);
    for (const { y } of loops(at(300, 60), at(900, 60))) expect(y).toBeGreaterThanOrEqual(0);
  });

  it("is one or the other for a whole flight, so the ghost never jumps", () => {
    // The last is a way home to the window's top left corner, where it once changed its mind.
    for (const [from, to] of [...WAYS, [at(700, 500), at(26, 26, 22)] as const])
      for (const loop of [false, true]) {
        const steps = flown(from, to, { loop }, 400).map(({ x, y }, step, flight) => {
          const before = flight[step - 1] ?? { x, y };
          return Math.hypot(x - before.x, y - before.y);
        });
        expect(Math.max(...steps), named(from, to)).toBeLessThan(12);
      }
  });

  it("never takes it out at the window's top", () => {
    // Two px are what can lie between two of the moments it is asked at.
    for (const [from, to] of WAYS)
      expect(highest(flown(from, to, { loop: true }, 100)), named(from, to)).toBeGreaterThanOrEqual(
        Math.min(0, highest(flown(from, to, {}, 100))) - 2,
      );
  });
});
