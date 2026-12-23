import { afterEach, describe, expect, it, vi } from "vitest";
import { turnKind, turnReach } from "./turn";

const look = (appearance: string, theme = "aura") => ({ appearance, theme });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("how one look gives way to the next", () => {
  it("keeps the opaque look on top, so nothing shows through a dark window on glass", () => {
    expect(turnKind(look("dark"), look("light"), true)).toBe("grow");
    expect(turnKind(look("light"), look("dark"), true)).toBe("shrink");
    expect(turnKind(look("light"), look("dark"), false)).toBe("shrink");
  });

  it("lets a theme grow over another where it covers it, and fades it over glass", () => {
    expect(turnKind(look("light"), look("light", "claude"), true)).toBe("grow");
    expect(turnKind(look("dark"), look("dark", "claude"), false)).toBe("grow");
    expect(turnKind(look("dark"), look("dark", "claude"), true)).toBe("fade");
  });

  it("does nothing when the look stays", () => {
    expect(turnKind(look("dark"), look("dark"), false)).toBeNull();
  });

  it("reaches the furthest corner from wherever the hand is", () => {
    expect(turnReach({ x: 0, y: 0 }, 300, 400)).toBe(500);
    expect(turnReach({ x: 300, y: 400 }, 300, 400)).toBe(500);
    expect(turnReach({ x: 150, y: 200 }, 300, 400)).toBe(250);
  });
});

/** A page that can turn: the webview takes its picture when `shoot` is called. */
async function page({ glass = "none", ink = "560ms" } = {}) {
  vi.resetModules();
  const heard = new Map<string, (event: object) => void>();
  const shots: (() => void)[] = [];
  const skipTransition = vi.fn();
  const root = {
    dataset: { theme: "dark", glass } as Record<string, string>,
    animate: vi.fn(),
  };
  const style = {
    getPropertyValue: (name: string) => (name === "--g-dur-ink" ? ink : "ease-out"),
  };
  vi.stubGlobal("getComputedStyle", () => style);
  vi.stubGlobal("window", {
    innerWidth: 300,
    innerHeight: 400,
    addEventListener: (type: string, listener: (event: object) => void) =>
      heard.set(type, listener),
  });
  vi.stubGlobal("document", {
    documentElement: root,
    visibilityState: "visible",
    activeElement: null,
    startViewTransition: (update: () => void) => {
      let done = () => {};
      const ready = new Promise<void>((resolve) => {
        shots.push(() => {
          update();
          resolve();
        });
      });
      const finished = new Promise<void>((resolve) => {
        done = resolve;
      });
      return { ready, finished, skipTransition, done: () => done() };
    },
  });
  const module = await import("./turn");
  module.watchPresses(window);
  return {
    ...module,
    root,
    skipTransition,
    press: () => heard.get("pointerdown")?.({ clientX: 300, clientY: 400 }),
    shoot: () => shots.shift()?.(),
  };
}

describe("the window turning", () => {
  it("changes at once when nobody has just pressed anything", async () => {
    const { turn, root } = await page();
    const change = vi.fn();
    turn(look("light"), change);
    expect(change).toHaveBeenCalledTimes(1);
    expect(root.dataset.turn).toBeUndefined();
  });

  it("changes at once under reduced motion, which takes the time out of every token", async () => {
    const { turn, press } = await page({ ink: "0ms" });
    press();
    const change = vi.fn();
    turn(look("light"), change);
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("grows the light look from the press once the page has changed", async () => {
    const { turn, press, shoot, root } = await page();
    press();
    const change = vi.fn();
    turn(look("light"), change);
    // The webview takes its picture of the old look first.
    expect(change).not.toHaveBeenCalled();
    expect(root.dataset.turn).toBe("grow");
    shoot();
    expect(change).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(root.animate).toHaveBeenCalledTimes(1));
    expect(root.animate).toHaveBeenCalledWith(
      { clipPath: ["circle(0px at 300px 400px)", "circle(500px at 300px 400px)"] },
      expect.objectContaining({ duration: 560, pseudoElement: "::view-transition-new(root)" }),
    );
    // Controls ease again once the new look has been drawn.
    expect(root.dataset.turning).toBeUndefined();
  });

  it("uncovers the last look asked for before the page changed", async () => {
    const { turn, press, shoot } = await page();
    press();
    const [first, last] = [vi.fn(), vi.fn()];
    turn(look("light"), first);
    turn(look("light", "claude"), last);
    shoot();
    expect(first).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledTimes(1);
  });

  it("shows a second choice at once while the window still turns to the first", async () => {
    const { turn, press, shoot, root, skipTransition } = await page();
    press();
    turn(look("light"), () => {
      root.dataset.theme = "light";
    });
    shoot();
    const change = vi.fn();
    turn(look("dark"), change);
    expect(skipTransition).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledTimes(1);
  });
});
