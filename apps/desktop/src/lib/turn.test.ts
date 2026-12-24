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
  const ends: (() => void)[] = [];
  // A turn that is cut short is over at once.
  const skipTransition = vi.fn(() => ends.shift()?.());
  const root = {
    dataset: { theme: "dark", glass } as Record<string, string>,
    style: { setProperty: vi.fn(), removeProperty: vi.fn() },
    animate: vi.fn(),
  };
  const said: Record<string, string> = { "--g-dur-ink": ink, "--g-window": "#0b0d12" };
  const style = { getPropertyValue: (name: string) => said[name] ?? "ease-out" };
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
      const ready = new Promise<void>((resolve) => {
        shots.push(() => {
          update();
          resolve();
        });
      });
      const finished = new Promise<void>((resolve) => {
        ends.push(resolve);
      });
      return { ready, finished, skipTransition };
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
    finish: () => ends.shift()?.(),
  };
}

/** Whether `promise` has settled by the time everything already due has run. */
async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  await new Promise((later) => setTimeout(later, 0));
  return done;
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

  it("gives a dark page its own ground when the light window is already behind its glass", async () => {
    const ground = ["--turn-ground", "#0b0d12"];
    const choose = async (glass: string, to: ReturnType<typeof look>, ahead: boolean) => {
      const { turn, press, shoot, finish, root } = await page({ glass });
      press();
      const turned = turn(to, () => {}, ahead);
      shoot();
      finish();
      await turned;
      return root.style;
    };
    const system = await choose("mica", look("light"), true);
    expect(system.setProperty.mock.calls).toEqual([ground]);
    expect(system.removeProperty).toHaveBeenCalledWith("--turn-ground");
    // An explicit light look has the window wait, and without glass nothing is behind the page.
    expect((await choose("mica", look("light"), false)).setProperty).not.toHaveBeenCalled();
    expect((await choose("none", look("light"), true)).setProperty).not.toHaveBeenCalled();
    expect((await choose("mica", look("dark", "claude"), true)).setProperty).not.toHaveBeenCalled();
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

  it("says when the window shows the look: at once, or as the turn to it ends", async () => {
    const { turn, press, shoot, finish, root } = await page();
    expect(await settled(turn(look("light"), () => {}))).toBe(true);
    press();
    const turned = turn(look("light"), () => {
      root.dataset.theme = "light";
    });
    // The save's answer paints the look again while the window still turns to it.
    const waiting = turn(look("light"), () => {
      root.dataset.theme = "light";
    });
    shoot();
    const again = turn(look("light"), () => {});
    expect(await settled(turned)).toBe(false);
    expect(await settled(waiting)).toBe(false);
    expect(await settled(again)).toBe(false);
    finish();
    expect(await settled(turned)).toBe(true);
    expect(await settled(waiting)).toBe(true);
    expect(await settled(again)).toBe(true);
    // The next turn is its own.
    expect(root.dataset.turn).toBeUndefined();
    press();
    expect(await settled(turn(look("dark"), () => {}))).toBe(false);
  });

  it("has nobody wait for a turn that a second choice cut short", async () => {
    const { turn, press, shoot, root } = await page();
    press();
    const first = turn(look("light"), () => {
      root.dataset.theme = "light";
    });
    shoot();
    const second = turn(look("dark"), () => {
      root.dataset.theme = "dark";
    });
    expect(await settled(first)).toBe(true);
    expect(await settled(second)).toBe(true);
  });
});
