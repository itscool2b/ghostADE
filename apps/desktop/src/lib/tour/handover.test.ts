import { afterEach, describe, expect, it, vi } from "vitest";
import { ghostIsOnItsWay, leaveGhost, takeGhost } from "./handover";

afterEach(() => {
  takeGhost();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the ghost handed from setup to the window", () => {
  it("is where it was left, and is given once", () => {
    leaveGhost({ x: 640, y: 210, size: 96 });
    expect(takeGhost()).toEqual({ x: 640, y: 210, size: 96 });
    expect(takeGhost()).toBeNull();
  });

  it("keeps the last place and not the object it was told with", () => {
    const place = { x: 10, y: 20, size: 40 };
    leaveGhost({ x: 1, y: 2, size: 3 });
    leaveGhost(place);
    place.x = 999;
    expect(takeGhost()).toEqual({ x: 10, y: 20, size: 40 });
  });

  it("forgets a place nobody came for", () => {
    vi.useFakeTimers();
    leaveGhost({ x: 640, y: 210, size: 96 });
    vi.advanceTimersByTime(3_900);
    expect(takeGhost()).not.toBeNull();
    leaveGhost({ x: 640, y: 210, size: 96 });
    vi.advanceTimersByTime(4_100);
    expect(takeGhost()).toBeNull();
  });

  it("is on its way for a moment, taken over or not", () => {
    vi.useFakeTimers();
    vi.advanceTimersByTime(60_000);
    expect(ghostIsOnItsWay()).toBe(false);
    leaveGhost({ x: 640, y: 210, size: 96 });
    takeGhost();
    expect(ghostIsOnItsWay()).toBe(true);
    vi.advanceTimersByTime(1_300);
    expect(ghostIsOnItsWay()).toBe(false);
  });
});

describe("the ghost that stays in the window meanwhile", () => {
  const here = { x: 1006, y: 494, size: 118 };
  const home = { x: 24, y: 870, size: 24 };

  /** As much of a page as it stands on: what is in it, and the root's attributes. */
  function page() {
    vi.useFakeTimers();
    const inside = new Set<object>();
    const marks = new Set<string>();
    const mark = (name: string, on: boolean) => {
      if (on) marks.add(name);
      else marks.delete(name);
    };
    const leans: string[] = [];
    const body = {
      cloneNode: () => {
        const node = {
          firstElementChild: {
            style: { setProperty: (_: string, by: string) => leans.push(by) },
          },
          style: {} as Record<string, string>,
          dataset: { testid: "setup-ghost" } as Record<string, string>,
          className: "setup-ghost",
          toggleAttribute: () => true,
          remove: () => inside.delete(node),
        };
        return node;
      },
    };
    vi.stubGlobal("window", {
      innerWidth: 1440,
      setTimeout: globalThis.setTimeout,
      requestAnimationFrame: (draw: (at: number) => void) =>
        setTimeout(() => draw(performance.now()), 16),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      body: { append: (node: object) => inside.add(node) },
      documentElement: { toggleAttribute: mark },
    });
    return {
      inside,
      marks,
      leans,
      ghost: { body: body as unknown as HTMLElement, home: () => home },
    };
  }

  it("stands where setup had it until the tour takes it", () => {
    const { inside, marks, ghost } = page();
    leaveGhost(here, ghost);
    expect(inside.size).toBe(1);
    const [node] = inside as Set<{ className: string; dataset: object; style: { width: string } }>;
    expect(node?.className).toBe("ghost-left");
    expect(node?.dataset).toEqual({});
    expect(node?.style.width).toBe("118.00px");
    // The sidebar's own ghost waits for as long as this one is on the page.
    expect([...marks]).toEqual(["data-ghost-left", "data-arriving"]);
    expect(takeGhost()).toEqual(here);
    expect(inside.size).toBe(0);
    expect([...marks]).toEqual(["data-arriving"]);
    vi.advanceTimersByTime(1_300);
    expect(marks.size).toBe(0);
  });

  it("goes home by itself where nobody comes for it, and is found there", async () => {
    const { inside, marks, leans, ghost } = page();
    leaveGhost(here, ghost);
    await vi.advanceTimersByTimeAsync(700);
    expect(inside.size).toBe(1);
    expect(marks.has("data-ghost-left")).toBe(true);
    // On its way to the left its head goes first, and it stands straight again at home.
    expect(Math.min(...leans.map(Number.parseFloat))).toBeLessThan(-4);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(leans.at(-1)).toBe("0.00deg");
    expect(inside.size).toBe(0);
    expect(marks.has("data-ghost-left")).toBe(false);
    expect(takeGhost()).toEqual(home);
  });

  it("is taken over in the middle of its way", async () => {
    const { inside, ghost } = page();
    leaveGhost(here, ghost);
    await vi.advanceTimersByTimeAsync(800);
    const there = takeGhost();
    expect(inside.size).toBe(0);
    expect(there?.x).toBeLessThan(here.x);
    expect(there?.x).toBeGreaterThan(home.x);
  });
});
