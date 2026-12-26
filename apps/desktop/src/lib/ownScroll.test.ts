import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnScroll } from "./ownScroll";

describe("OwnScroll", () => {
  let log: { scrollTop: number };
  let own: OwnScroll;
  let time: number;
  let frames: Map<number, () => void>;
  /** The places jumped to, and when. */
  let made: { from: number; at: number }[];

  const jump = () => own.jump(() => made.push({ from: log.scrollTop, at: time }));
  /** The next frame, `ms` later: the browser's step, what it says of it, then the page. */
  const frame = (by = 0, ms = 16, said: "" | "ended" = "") => {
    time += ms;
    log.scrollTop += by;
    if (by !== 0) own.moved();
    if (said) own.ended();
    const due = [...frames.values()];
    frames.clear();
    for (const run of due) run();
  };

  beforeEach(() => {
    time = 10_000;
    made = [];
    frames = new Map();
    let last = 0;
    vi.stubGlobal("performance", { now: () => time });
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
      last += 1;
      frames.set(last, run);
      return last;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    log = { scrollTop: 5_000 };
    own = new OwnScroll({ current: log as HTMLElement });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("makes a jump at once in a log that nothing has set going", () => {
    jump();
    expect(made).toEqual([{ from: 5_000, at: 10_000 }]);

    own.stir();
    time += 2_000; // long over
    jump();
    expect(made).toHaveLength(2);
    expect(frames.size).toBe(0);
  });

  it("lets a key's scroll come to its end first", () => {
    own.stir(); // PageUp
    frame();
    frame(-20);
    jump(); // End, 32 ms later
    for (const step of [-90, -110, -110, -110, -100, -60]) frame(step);
    expect(made).toEqual([]);
    frame(0, 16, "ended");
    expect(made).toEqual([]);
    frame();
    frame();
    expect(made).toEqual([{ from: 4_400, at: time }]);
    for (let turn = 0; turn < 20; turn += 1) frame();
    expect(made).toHaveLength(1);
  });

  it("makes it in the next frame once the browser has said that it is done", () => {
    own.stir();
    for (const step of [-200, -300, -100]) frame(step);
    frame(0, 16, "ended");
    time += 100;
    jump();
    expect(made).toEqual([]);
    frame();
    expect(made).toHaveLength(1);
  });

  it("knows the last step Chromium tells of after it has said that it is done", () => {
    own.stir();
    for (const step of [-200, -300]) frame(step);
    log.scrollTop -= 100;
    own.ended();
    own.moved();
    jump();
    frame();
    frame();
    expect(made).toHaveLength(1);
  });

  it("does not take what is said of a place the page has written for the key's end", () => {
    own.stir();
    jump();
    frame(0, 16, "ended"); // of an answer followed until then
    frame();
    frame();
    expect(made).toEqual([]);
    frame(-200);
    frame(-200, 16, "ended"); // of one written on the way
    frame(-150);
    frame(-50);
    expect(made).toEqual([]);
    frame(0, 16, "ended");
    frame();
    frame();
    expect(made).toEqual([{ from: 4_400, at: time }]);
  });

  it("waits for a busy computer to begin", () => {
    own.stir();
    jump();
    frame(0, 90);
    frame(0, 90);
    frame(0, 90);
    expect(made).toEqual([]);
    for (const step of [-400, -200]) frame(step, 90);
    frame(0, 90, "ended");
    frame(0, 90);
    expect(made).toEqual([{ from: 4_400, at: time }]);
  });

  it("goes by its rest where nothing is said, and after a key that moves nothing", () => {
    own.stir();
    for (const step of [-400, -200]) frame(step);
    const rested = time;
    jump();
    while (made.length === 0) frame();
    expect(time - rested).toBeGreaterThanOrEqual(150);
    expect(time - rested).toBeLessThan(180);

    own.stir(); // at an end
    const pressed = time;
    jump();
    while (made.length === 1) frame();
    expect(time - pressed).toBeLessThan(180);
  });

  it("waits no longer than a second for what goes on moving", () => {
    own.stir();
    jump();
    const asked = time;
    while (made.length === 0) frame(-3);
    expect(time - asked).toBeLessThanOrEqual(1_016);
  });

  it("makes a jump that waits before what its reader does next", () => {
    expect(own.hurry()).toBe(false);
    own.stir();
    frame(-100);
    jump();
    expect(own.hurry()).toBe(true);
    expect(made).toEqual([{ from: 4_900, at: time }]);
    expect(own.hurry()).toBe(false);
    for (let turn = 0; turn < 40; turn += 1) frame();
    expect(made).toHaveLength(1);
  });

  it("goes on from a jump that waits, in the same step", () => {
    const page = () => made.push({ from: -1, at: time });
    expect(own.goOn(page)).toBe(false);
    own.stir(); // PageUp
    frame(-100);
    jump(); // End
    expect(own.goOn(page)).toBe(true); // PageUp, twice
    expect(own.goOn(page)).toBe(true);
    frame(-100);
    expect(made).toEqual([]);
    for (let turn = 0; turn < 40; turn += 1) frame();
    expect(made.map(({ from }) => from)).toEqual([4_800, -1, -1]);
    expect(new Set(made.map(({ at }) => at)).size).toBe(1);
    expect(own.goOn(page)).toBe(false);

    // A later jump leaves out the one before it and what went on from there.
    own.stir();
    jump();
    own.goOn(page);
    jump();
    for (let turn = 0; turn < 40; turn += 1) frame();
    expect(made.map(({ from }) => from)).toEqual([4_800, -1, -1, 4_800]);
  });

  it("has the steps of the page's own in one frame, once a scroll from before them is over", () => {
    own.stir(); // the wheel
    frame(-100);
    frame(0, 16, "ended");
    time += 20;
    own.settle();
    log.scrollTop = 9_000; // the first step, and what the browser says of it
    own.moved();
    own.ended();
    jump();
    expect(made).toEqual([{ from: 9_000, at: time }]);

    const end = vi.fn();
    own.stir();
    own.jump(end);
    frame(-100);
    own.settle(); // still under way
    jump();
    frame(-100);
    expect(made).toHaveLength(1);
    frame(0, 16, "ended");
    frame();
    frame();
    expect(made).toHaveLength(2);
    expect(end).not.toHaveBeenCalled();
  });

  it("makes the last of two jumps, and none that is left out", () => {
    const first = vi.fn();
    own.stir();
    own.jump(first);
    jump();
    for (let turn = 0; turn < 40; turn += 1) frame();
    expect(first).not.toHaveBeenCalled();
    expect(made).toHaveLength(1);

    own.stir();
    jump();
    own.drop();
    for (let turn = 0; turn < 40; turn += 1) frame();
    expect(made).toHaveLength(1);
    expect(frames.size).toBe(0);
  });

  it("knows that it was set going a moment ago, until a jump has been made", () => {
    expect(own.lately).toBe(false);
    own.stir();
    time += 200;
    expect(own.lately).toBe(true);
    time += 100;
    expect(own.lately).toBe(false);

    own.stir();
    jump();
    own.hurry();
    expect(own.lately).toBe(false);
  });

  it("is moved by its scroll bar until the reader lets go, however long they stand still", () => {
    own.hold();
    time += 5_000;
    expect(own.lately).toBe(true);
    own.letGo();
    expect(own.lately).toBe(false);

    // A click beside the words is a press as well: a jump asked for right after it is made.
    own.hold();
    own.letGo();
    expect(own.lately).toBe(true);
    jump();
    for (let turn = 0; turn < 12; turn += 1) frame();
    expect(made).toHaveLength(1);
  });
});
