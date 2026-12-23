import { describe, expect, it } from "vitest";
import { type GhostMoment, ghostLife } from "./ghostLife";

const FRAME = 1 / 60;
/** Lives for some seconds, a frame at a time, and answers with every moment. */
const live = (life: ReturnType<typeof ghostLife>, seconds: number, frame = FRAME) =>
  Array.from({ length: Math.round(seconds / frame) }, () => life.step(frame));
const last = (moments: GhostMoment[]) => moments[moments.length - 1] as GhostMoment;

describe("how the ghost behaves", () => {
  it("floats, ripples and blinks by itself, and never jumps", () => {
    const moments = live(ghostLife(3), 14);
    const heights = moments.map(({ stance }) => stance.y);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(20);
    expect(last(moments).pose.ripple).toBeCloseTo(1, 1);
    // It blinked, and its eyes were open most of the time.
    const shut = moments.filter(({ pose }) => pose.shut > 0.5).length;
    expect(shut).toBeGreaterThan(3);
    expect(shut).toBeLessThan(moments.length * 0.1);
    for (let i = 1; i < moments.length; i += 1) {
      const [now, before] = [moments[i] as GhostMoment, moments[i - 1] as GhostMoment];
      expect(Math.abs(now.stance.y - before.stance.y)).toBeLessThan(3);
      expect(Math.abs(now.stance.lean - before.stance.lean)).toBeLessThan(0.4);
      expect(Math.abs(now.pose.look[0] - before.pose.look[0])).toBeLessThan(0.2);
    }
    // Most of that asks for no more than every other frame.
    expect(moments.filter(({ quick }) => !quick).length).toBeGreaterThan(moments.length / 3);
  });

  it("streams its feet behind it and leans in as it is carried, then settles", () => {
    const life = ghostLife(5);
    live(life, 1);
    life.carry(12, 0);
    const flying = last(live(life, 0.5));
    expect(flying.pose.wind[0]).toBeLessThan(-150);
    expect(flying.stance.lean).toBeGreaterThan(8);
    expect(flying.pose.look[0]).toBeGreaterThan(0.8);
    expect(flying.quick).toBe(true);
    life.carry(0, 0);
    life.land();
    const landing = live(life, 0.3);
    expect(Math.min(...landing.map(({ stance }) => stance.tall))).toBeLessThan(0.93);
    const settled = last(live(life, 1.6));
    expect(Math.abs(settled.pose.wind[0])).toBeLessThan(2);
    expect(settled.stance.tall).toBeCloseTo(1, 1);
  });

  it("turns round to face left, and its feet still stream behind", () => {
    const life = ghostLife(2);
    life.face(-1);
    life.carry(-12, 0);
    const flying = last(live(life, 1));
    expect(flying.stance.wide).toBeLessThan(-0.95);
    // In its own frame, turned over, the wind is the same as flying right.
    expect(flying.pose.wind[0]).toBeLessThan(-150);
    expect(flying.pose.look[0]).toBeGreaterThan(0.8);
  });

  it("looks where it is told, and about by itself again after", () => {
    const life = ghostLife(4);
    life.look([-5, 0.5]);
    const told = last(live(life, 1));
    expect(told.pose.look[0]).toBeCloseTo(-1, 1);
    expect(told.pose.look[1]).toBeCloseTo(0.5, 1);
    life.look(null);
    live(life, 6);
    const seen = new Set(live(life, 30).map(({ pose }) => Math.round(pose.look[0] * 4)));
    expect(seen.size).toBeGreaterThan(2);
  });

  it("cheers once at a time: a hop, a turn all the way round and glad eyes", () => {
    const life = ghostLife(6);
    live(life, 1);
    life.cheer();
    life.cheer();
    const moments = live(life, 1.1);
    expect(Math.min(...moments.map(({ stance }) => stance.y))).toBeLessThan(-150);
    expect(Math.min(...moments.map(({ stance }) => stance.wide))).toBeLessThan(-0.9);
    expect(Math.max(...moments.map(({ pose }) => pose.glad))).toBeGreaterThan(0.95);
    expect(last(live(life, 1)).pose.glad).toBe(0);
  });

  it("sleeps with its eyes shut, and wakes", () => {
    const life = ghostLife(7);
    life.mood("asleep");
    const asleep = last(live(life, 3)).pose;
    // Two curved lines, not two slits, and no blinking in its sleep.
    expect(asleep.glad).toBeLessThan(-0.95);
    expect(live(life, 12).every(({ pose }) => pose.shut < 0.05)).toBe(true);
    life.mood("idle");
    const awake = last(live(life, 3.5));
    expect(awake.pose.glad).toBeGreaterThan(-0.05);
  });

  it("only looks and blinks when it is calm, so a slow painter is left alone", () => {
    const life = ghostLife(8);
    life.calm(true);
    const { pose, stance } = last(live(life, 5));
    expect(pose.ripple).toBe(0);
    expect(stance.y).toBe(0);
    expect(stance.lean).toBe(0);
  });

  it("falls asleep all the way before a calm one rests", () => {
    const life = ghostLife(12);
    life.calm(true);
    life.mood("asleep");
    let moment = life.step(FRAME);
    while (moment.rest === 0) moment = life.step(FRAME);
    expect(moment.pose.glad).toBeLessThan(-0.99);
  });

  it("says how long a calm ghost will do nothing, so nothing need be drawn until then", () => {
    const life = ghostLife(11);
    life.calm(true);
    let drawn = 0;
    let slept = 0;
    let blinks = 0;
    let shut = false;
    while (drawn / 60 + slept < 60) {
      const moment = life.step(FRAME);
      drawn += 1;
      if (moment.pose.shut > 0.5 && !shut) blinks += 1;
      shut = moment.pose.shut > 0.5;
      if (moment.rest === 0) continue;
      expect(moment.quick).toBe(false);
      life.skip(moment.rest);
      slept += moment.rest;
    }
    // A minute of looking about and blinking, most of it at no cost at all.
    expect(blinks).toBeGreaterThan(6);
    expect(slept).toBeGreaterThan(30);
    // One that floats is never still.
    expect(live(ghostLife(11), 5).every(({ rest }) => rest === 0)).toBe(true);
  });

  it("ends in the same place whatever the frame rate, and survives a long one", () => {
    const at = (frame: number) => {
      const life = ghostLife(9);
      life.look([0.4, 0]);
      life.carry(10, 0);
      return last(live(life, 0.6, frame));
    };
    const [slow, fast] = [at(1 / 30), at(1 / 144)];
    expect(slow.pose.wind[0]).toBeCloseTo(fast.pose.wind[0], -1);
    expect(slow.stance.lean).toBeCloseTo(fast.stance.lean, 0);
    const life = ghostLife(10);
    life.carry(40, 0);
    const { pose } = life.step(5);
    expect(Number.isFinite(pose.wind[0])).toBe(true);
  });
});
