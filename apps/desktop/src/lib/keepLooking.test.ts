import { describe, expect, it } from "vitest";
import { keepLooking, type LookHost, MOMENT_MS, REST_MS } from "./keepLooking";

/** A page whose time passes by hand: a frame is 16 ms, and none comes while it is hidden. */
function fakePage() {
  let now = 0;
  let hidden = false;
  let stir = () => {};
  let frame: (() => void) | null = null;
  let timer: { go: () => void; at: number } | null = null;
  const host: LookHost = {
    now: () => now,
    frame(go) {
      expect(frame, "one frame at a time").toBeNull();
      frame = go;
      return () => {
        frame = null;
      };
    },
    later(go, ms) {
      expect(timer, "one timer at a time").toBeNull();
      timer = { go, at: now + ms };
      return () => {
        timer = null;
      };
    },
    hidden: () => hidden,
    listen(heard) {
      stir = heard;
      return () => {
        stir = () => {};
      };
    },
  };
  return {
    host,
    act: () => stir(),
    hide(value: boolean) {
      hidden = value;
    },
    idle: () => frame === null && timer === null,
    /** Lets `ms` pass, and says how many frames were asked for and came. */
    pass(ms: number): number {
      let frames = 0;
      for (const end = now + ms; now < end; ) {
        now += 16;
        const due = timer && timer.at <= now ? timer.go : null;
        if (due) {
          timer = null;
          due();
        }
        const drawn = hidden ? null : frame;
        if (drawn) {
          frame = null;
          frames += 1;
          drawn();
        }
      }
      return frames;
    },
  };
}

describe("looking at what no event tells about", () => {
  it("looks in every frame for a moment, then ten times a second without a frame", () => {
    const page = fakePage();
    let looks = 0;
    keepLooking(() => {
      looks += 1;
      return false;
    }, page.host);
    page.pass(MOMENT_MS + 32);
    expect(looks).toBeGreaterThan(30);
    looks = 0;
    expect(page.pass(1000)).toBe(0);
    expect(looks).toBeGreaterThanOrEqual(8);
    expect(looks).toBeLessThanOrEqual(1000 / REST_MS);
  });

  it("follows what moves for as long as it moves", () => {
    const page = fakePage();
    let moving = false;
    keepLooking(() => moving, page.host);
    page.pass(2000);
    moving = true;
    // Found at the next look of the ten, and followed frame by frame from then on.
    page.pass(REST_MS + 16);
    expect(page.pass(1600)).toBe(100);
    moving = false;
    page.pass(MOMENT_MS + 32);
    expect(page.pass(1000)).toBe(0);
  });

  it("looks in the next frame when somebody does something, or when it is asked to", () => {
    const page = fakePage();
    let looks = 0;
    const looking = keepLooking(() => {
      looks += 1;
      return false;
    }, page.host);
    for (const stir of [page.act, looking.again]) {
      page.pass(2000);
      looks = 0;
      stir();
      expect(page.pass(16)).toBe(1);
      expect(looks).toBe(1);
      // A second press in the same moment asks for nothing more.
      stir();
      expect(page.pass(16)).toBe(1);
    }
  });

  it("rests while the window is hidden, and looks at once when it is seen again", () => {
    const page = fakePage();
    let looks = 0;
    keepLooking(() => {
      looks += 1;
      return false;
    }, page.host);
    page.pass(2000);
    page.hide(true);
    page.pass(REST_MS + 16);
    looks = 0;
    page.pass(5000);
    expect(looks).toBe(0);
    page.hide(false);
    page.pass(16);
    expect(looks).toBe(1);
  });

  it("stops for good, also from within a look", () => {
    const page = fakePage();
    let looks = 0;
    const looking = keepLooking(() => {
      looks += 1;
      if (looks === 3) looking.stop();
      return true;
    }, page.host);
    page.pass(1000);
    expect(looks).toBe(3);
    page.act();
    looking.again();
    expect(page.idle()).toBe(true);
  });
});
