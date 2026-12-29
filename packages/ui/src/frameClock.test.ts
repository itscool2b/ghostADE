import { describe, expect, it } from "vitest";
import { createStepClock } from "./frameClock";

/** A page whose time, timers and frames go as the test says. */
function page() {
  let now = 0;
  let id = 0;
  const timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  const frames = new Map<number, (time: number) => void>();
  const clock = createStepClock({
    now: () => now,
    wait: (run, ms) => {
      timers.set(++id, { at: now + ms, run });
      return id;
    },
    leave: (id) => timers.delete(id),
    request: (run) => {
      frames.set(++id, run);
      return id;
    },
    cancel: (id) => frames.delete(id),
  });
  return {
    clock,
    timers,
    frames,
    /** Frames drawn so far. */
    drawn: 0,
    /** Goes on to `until`, a screen's refresh at a time. */
    run(until: number) {
      while (now < until) {
        now += 16;
        for (const [id, timer] of [...timers])
          if (timer.at <= now) {
            timers.delete(id);
            timer.run();
          }
        const due = [...frames.values()];
        frames.clear();
        if (due.length > 0) this.drawn += 1;
        for (const run of due) run(now);
      }
    },
  };
}

describe("the step clock", () => {
  it("draws one frame for each step, and none between", () => {
    const h = page();
    const steps: number[] = [];
    h.clock.subscribe(110, (step) => steps.push(step));
    h.run(1100);
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(h.drawn).toBe(10);
  });

  it("moves all of one pace at once, whenever they came, and asks once for them", () => {
    const h = page();
    const seen: string[] = [];
    h.clock.subscribe(100, (step) => seen.push(`a${step}`));
    h.run(150);
    h.clock.subscribe(100, (step) => seen.push(`b${step}`));
    expect(h.timers.size + h.frames.size).toBe(1);
    h.run(310);
    expect(seen).toEqual(["a1", "a2", "b2", "a3", "b3"]);
    h.clock.subscribe(90, () => undefined);
    expect(h.timers.size + h.frames.size).toBe(2);
  });

  it("asks for nothing once nobody listens, whatever was on its way", () => {
    const h = page();
    const off = h.clock.subscribe(100, () => undefined);
    off();
    expect(h.timers.size + h.frames.size).toBe(0);
    let calls = 0;
    const last = h.clock.subscribe(100, () => {
      calls += 1;
      last();
    });
    h.run(400);
    expect(calls).toBe(1);
    expect(h.timers.size + h.frames.size).toBe(0);
    off();
    last();
    expect(h.timers.size + h.frames.size).toBe(0);
  });

  it("leaves out whoever went during the step", () => {
    const h = page();
    let calls = 0;
    let removeSecond = () => {};
    h.clock.subscribe(100, () => removeSecond());
    removeSecond = h.clock.subscribe(100, () => {
      calls += 1;
    });
    h.run(400);
    expect(calls).toBe(0);
  });

  it("asks again when its timer was early, and says no step twice", () => {
    let now = 99.4;
    const waits: number[] = [];
    const queue: (() => void)[] = [];
    const steps: number[] = [];
    createStepClock({
      now: () => now,
      wait: (run, ms) => {
        waits.push(ms);
        queue.push(run);
        return 1;
      },
      leave: () => undefined,
      request: (run) => {
        run(now);
        return 1;
      },
      cancel: () => undefined,
    }).subscribe(100, (step) => steps.push(step));
    // Early by less than it had to wait: the step it already said is not said again.
    queue.shift()?.();
    expect(steps).toEqual([0]);
    queue.shift()?.();
    expect(steps).toEqual([0]);
    now = 100.1;
    queue.shift()?.();
    expect(steps).toEqual([0, 1]);
    expect(waits.map((ms) => Math.round(ms * 10) / 10)).toEqual([0.6, 0.6, 0.6, 99.9]);
  });
});
