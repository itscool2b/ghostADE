import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askAgain, letBe } from "./askAgain";

/** A scroller that notes what it is asked for, and holds a place to what its content allows. */
class Log extends EventTarget {
  readonly clientHeight = 400;
  scrollHeight = 2_000;
  onscrollend: null | undefined = null;
  readonly asked: number[] = [];
  #top = 0;

  get scrollTop(): number {
    return this.#top;
  }

  set scrollTop(value: number) {
    this.#top = Math.min(Math.max(0, value), this.scrollHeight - this.clientHeight);
    this.asked.push(this.#top);
  }

  /** What it was asked for since the last look. */
  take(): number[] {
    return this.asked.splice(0);
  }
}

describe("askAgain", () => {
  let log: Log;
  let frames: (() => void)[];

  const again = (mac = true) => askAgain(log as unknown as HTMLElement, mac);
  const frame = () => {
    for (const run of frames.splice(0)) run();
    return log.take();
  };
  const answer = () => log.dispatchEvent(new Event("scrollend"));

  beforeEach(() => {
    log = new Log();
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
    log.scrollTop = 1_600;
    log.take();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks nothing where a page scrolls by itself", () => {
    again(false);
    expect(frames).toEqual([]);
  });

  it("asks nothing of a chat that is all in view", () => {
    log.scrollHeight = log.clientHeight;
    log.scrollTop = 0;
    log.take();
    again();
    expect(frame()).toEqual([]);
    expect(frames).toEqual([]);

    // Grown past its pane, it is asked for as any other.
    log.scrollHeight = 900;
    log.scrollTop = 500;
    log.take();
    again();
    expect(frame()).toEqual([499, 500]);
  });

  it("asks in every frame until the system answers", () => {
    again();
    expect(frame()).toEqual([1_599, 1_600]);
    expect(frame()).toEqual([1_599, 1_600]);
    expect(frame()).toEqual([1_599, 1_600]);
    answer();
    expect(frame()).toEqual([]);
    expect(frames).toEqual([]);
  });

  it("asks for the very start by a step the other way", () => {
    log.scrollTop = 0;
    log.take();
    again();
    expect(frame()).toEqual([1, 0]);
  });

  it("does not take the answer to an earlier place for its own", () => {
    again();
    frame();
    frame();
    log.scrollHeight = 2_032;
    log.scrollTop = 1_632;
    again();
    log.take();
    answer(); // to 1600
    expect(frame()).toEqual([1_631, 1_632]);
    answer(); // to 1600 still, on a busy computer
    expect(frame()).toEqual([1_631, 1_632]);
    answer();
    expect(frame()).toEqual([]);
  });

  it("goes on at the new end when there is less to show", () => {
    again();
    frame();
    log.scrollHeight = 1_968;
    log.scrollTop = 1_600; // as a browser holds it to what is left
    log.take();
    expect(frame()).toEqual([1_567, 1_568]);
    expect(frame()).toEqual([1_567, 1_568]);
    answer();
    expect(frame()).toEqual([]);
  });

  it("leaves a place its reader has gone to", () => {
    again();
    frame();
    log.scrollTop = 900;
    log.take();
    expect(frame()).toEqual([]);
    expect(frames).toEqual([]);
  });

  it("asks no more from the moment its reader moves it", () => {
    again();
    frame();
    letBe(log as unknown as HTMLElement); // a key, before it has moved anything
    expect(frame()).toEqual([]);
    expect(frames).toEqual([]);
    answer();
    letBe(log as unknown as HTMLElement); // nothing is asked for

    // The next place is asked for as any other, whatever was left of the last one.
    again();
    letBe(log as unknown as HTMLElement);
    again();
    expect(frame()).toEqual([1_599, 1_600]);
    answer();
    expect(frame()).toEqual([1_599, 1_600]);
    answer();
    expect(frame()).toEqual([]);
  });

  it("lets be after half a second", () => {
    again();
    let asks = 0;
    while (frame().length) asks += 1;
    expect(asks).toBe(30);
  });

  it("asks twice where no answer can come", () => {
    Reflect.deleteProperty(log, "onscrollend");
    again();
    expect([frame().length, frame().length, frame().length]).toEqual([2, 2, 0]);
  });

  it("has one asker for a scroller, whose count begins again with a new place", () => {
    again();
    again();
    expect(frames).toHaveLength(1);
    for (let turn = 0; turn < 20; turn += 1) frame();
    again(); // the same place
    for (let turn = 0; turn < 10; turn += 1) expect(frame()).toHaveLength(2);
    expect(frame()).toEqual([]);

    again();
    for (let turn = 0; turn < 20; turn += 1) frame();
    log.scrollTop = 1_000;
    again();
    log.take();
    for (let turn = 0; turn < 30; turn += 1) expect(frame()).toEqual([999, 1_000]);
    expect(frame()).toEqual([]);
  });
});
