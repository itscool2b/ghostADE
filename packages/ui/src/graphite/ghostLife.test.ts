import { describe, expect, it } from "vitest";
import { GHOST_TRICKS, type GhostMoment, ghostLife } from "./ghostLife";
import { GHOST_REST } from "./ghostPose";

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
    // Its back once, in the middle, with its hem thrown out by the turn.
    const back = moments.filter(({ pose }) => Math.cos(pose.turn) < -0.9);
    expect(back.length).toBeGreaterThan(2);
    expect(Math.max(...moments.map(({ pose }) => pose.turn))).toBeLessThanOrEqual(2 * Math.PI);
    expect(Math.max(...moments.map(({ pose }) => pose.flare))).toBeGreaterThan(0.4);
    expect(Math.max(...moments.map(({ pose }) => pose.glad))).toBeGreaterThan(0.95);
    const { pose } = last(live(life, 1));
    expect([pose.glad, pose.turn, pose.flare]).toEqual([0, 0, 0]);
  });

  it("twirls twice round in a ribbon, throws off stars, and is the logo again after", () => {
    const life = ghostLife(6);
    life.calm(true);
    live(life, 1);
    life.twirl();
    const moments = live(life, GHOST_TRICKS.twirl);
    let faces = 0;
    for (let i = 1; i < moments.length; i += 1) {
      const [now, before] = [moments[i] as GhostMoment, moments[i - 1] as GhostMoment];
      if (Math.cos(now.pose.turn) > 0 && Math.cos(before.pose.turn) <= 0) faces += 1;
      // As quick as it is, it is a turn and not a flicker: never half way round in a frame.
      expect(Math.abs(now.pose.turn - before.pose.turn) % (2 * Math.PI - 1e-3)).toBeLessThan(0.6);
      expect(now.quick).toBe(true);
    }
    expect(faces).toBe(2);
    expect(moments.some(({ magic }) => magic?.before && magic.behind)).toBe(true);
    expect(moments.some(({ magic }) => magic?.stars)).toBe(true);
    expect(moments.every(({ gone }) => !gone)).toBe(true);
    const after = live(life, 3).filter(({ rest }) => rest > 0);
    expect(after.length).toBeGreaterThan(0);
    const settled = last(after);
    expect(settled.magic).toBeNull();
    expect({ ...settled.pose, time: 0, look: [0, 0] }).toEqual(GHOST_REST);
  });

  it("pops out of the air in a burst of stars, stays away, and pops back in", () => {
    const life = ghostLife(8);
    live(life, 1);
    life.vanish();
    const going = live(life, GHOST_TRICKS.vanish + 0.02);
    expect(last(going).gone).toBe(true);
    expect(last(going.filter(({ gone }) => !gone)).stance.wide).toBeLessThan(0.35);
    // Its stars outlive it, and once they are out there is nothing to draw and nothing to wait for.
    expect(last(live(life, 0.2)).magic).not.toBeNull();
    const away = last(live(life, 1.5));
    expect(away.magic).toBeNull();
    expect([away.gone, away.quick]).toEqual([true, false]);
    expect(away.rest).toBeGreaterThan(60);
    // Nothing else brings it back.
    life.cheer();
    life.twirl();
    expect(last(live(life, 0.5)).gone).toBe(true);

    life.appear();
    const coming = live(life, GHOST_TRICKS.appear + 0.02);
    expect(coming[0]?.stance.wide).toBe(0);
    expect(Math.max(...coming.map(({ stance }) => stance.wide))).toBeGreaterThan(1.05);
    const { pose, stance, gone } = last(live(life, 2));
    expect(gone).toBe(false);
    expect([pose.turn, pose.flare]).toEqual([0, 0]);
    expect(stance.wide).toBeCloseTo(1, 1);
  });

  it("vanishes and appears at once where nobody sees it", () => {
    const life = ghostLife(8);
    life.vanish(true);
    const { gone, magic } = life.step(FRAME);
    expect([gone, magic]).toEqual([true, null]);
    life.appear(true);
    const back = life.step(FRAME);
    expect([back.gone, back.magic]).toEqual([false, null]);
    expect(back.stance.wide).toBeCloseTo(1, 1);
  });

  it("is through with a trick at once when nobody can see the end of it", () => {
    const leaving = ghostLife(6);
    live(leaving, 1);
    leaving.vanish();
    live(leaving, 0.3);
    expect(leaving.step(0).gone).toBe(false);
    expect(leaving.settle()).toBe(true);
    // Looked at again it is gone, with no star left of it, and not half way round.
    expect(leaving.step(0)).toMatchObject({ gone: true, magic: null });
    expect(live(leaving, 2).every(({ gone }) => gone)).toBe(true);
    const turning = ghostLife(6);
    live(turning, 1);
    turning.twirl();
    expect(last(live(turning, 0.7)).pose.turn).not.toBeCloseTo(0, 1);
    expect(turning.settle()).toBe(true);
    const after = turning.step(0);
    expect(after).toMatchObject({ gone: false, magic: null });
    expect(after.pose.turn).toBeCloseTo(0, 1);
    expect(after.pose.flare).toBe(0);
    // With no trick under way there is nothing to end.
    expect(turning.settle()).toBe(false);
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

  it("says when it is in the middle of something, and not only looking about", () => {
    const life = ghostLife(11);
    life.calm(true);
    const moments = live(life, 20);
    // A blink runs to its end, whoever wants quiet. Its eyes on their way can wait.
    expect(moments.filter(({ pose }) => pose.shut > 0).every(({ busy }) => busy)).toBe(true);
    expect(moments.some(({ quick, busy }) => quick && !busy)).toBe(true);
    expect(moments.every(({ quick, busy }) => quick || !busy)).toBe(true);
    life.cheer();
    expect(life.step(FRAME).busy).toBe(true);
    while (life.step(FRAME).busy);
    for (const trick of ["twirl", "vanish", "appear"] as const) {
      life[trick]();
      expect(live(life, GHOST_TRICKS[trick] - 0.1).every(({ busy }) => busy)).toBe(true);
      live(life, 3);
    }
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
