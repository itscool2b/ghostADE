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
async function page({ glass = "none", ink = "560ms", pictures = true } = {}) {
  vi.resetModules();
  const heard = new Map<string, (event: object) => void>();
  const shots: (() => void)[] = [];
  const ends: (() => void)[] = [];
  // A turn that is cut short is over at once.
  const skipTransition = vi.fn(() => ends.shift()?.());
  const cancel = vi.fn();
  const moved: { onfinish: (() => void) | null }[] = [];
  const root = {
    dataset: { theme: "dark", glass } as Record<string, string>,
    style: { setProperty: vi.fn(), removeProperty: vi.fn() },
    animate: vi.fn((_frames: object, _timing: { duration: number; pseudoElement: string }) => {
      const animation = { cancel, onfinish: null as (() => void) | null };
      moved.push(animation);
      return animation;
    }),
  };
  const said: Record<string, string> = { "--g-dur-ink": ink, "--g-window": "#0b0d12" };
  const style = { getPropertyValue: (name: string) => said[name] ?? "ease-out" };
  // Reading a style draws the page as it is then: what the root says at each reading.
  const drawn: Record<string, string>[] = [];
  vi.stubGlobal("getComputedStyle", () => {
    drawn.push({ ...root.dataset });
    return style;
  });
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => draw());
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
    // What the page shows at a point; while pictures of it move, the root alone (watchPresses).
    elementFromPoint: vi.fn(() => null),
    startViewTransition:
      pictures &&
      ((update: () => void | Promise<void>) => {
        const ready = new Promise<void>((resolve) => {
          shots.push(() => {
            const waits = update();
            if (waits) void waits.then(resolve);
            else resolve();
          });
        });
        const finished = new Promise<void>((resolve) => {
          ends.push(resolve);
        });
        return { ready, finished, skipTransition };
      }),
  });
  const module = await import("./turn");
  module.watchPresses(window);
  return {
    ...module,
    root,
    drawn,
    moved,
    cancel,
    skipTransition,
    /** A press on `target`, or with none on the page's own ground. */
    press: (target?: object) =>
      heard.get("pointerdown")?.({ clientX: 300, clientY: 400, target: target ?? {} }),
    /** The click of that press, let go at the same point. */
    click: (target: object) => heard.get("click")?.({ clientX: 300, clientY: 400, target }),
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

  it("changes at once where nobody looks, or where the processor paints the window", async () => {
    for (const where of ["hidden", "cpu"]) {
      const { turn, press, root } = await page();
      if (where === "cpu") root.dataset.paint = where;
      else Object.assign(document, { visibilityState: where });
      press();
      const change = vi.fn();
      void turn(look("light"), change);
      expect(change).toHaveBeenCalledTimes(1);
      expect(root.dataset.turn).toBeUndefined();
    }
  });

  it("lets nothing ease to a look that simply changes, and everything again after it", async () => {
    const { turn, root, drawn } = await page();
    const change = () => {
      root.dataset.theme = "light";
    };
    const shown = turn(look("light"), change);
    // The page has taken the look while everything stood still.
    expect(drawn).toEqual([{ theme: "light", glass: "none", turning: "" }]);
    expect(await settled(shown)).toBe(true);
    expect(root.dataset).toEqual({ theme: "light", glass: "none" });
    // The same look once more, as a save's answer brings it, is no change.
    void turn(look("light"), change);
    expect(root.dataset).toEqual({ theme: "light", glass: "none" });
    expect(drawn).toHaveLength(1);
  });

  it("leaves the stillness to a turn that begins right after such a change", async () => {
    const { turn, press, shoot, finish, root } = await page();
    void turn(look("light"), () => {
      root.dataset.theme = "light";
    });
    press();
    const turned = turn(look("dark"), () => {
      root.dataset.theme = "dark";
    });
    shoot();
    expect(await settled(turned)).toBe(false);
    expect(root.dataset.turning).toBe("");
    finish();
    expect(await settled(turned)).toBe(true);
    expect(root.dataset).toEqual({ theme: "dark", glass: "none" });
  });

  it("changes at once under reduced motion, which takes the time out of every token", async () => {
    const { turn, press } = await page({ ink: "0ms" });
    press();
    const change = vi.fn();
    turn(look("light"), change);
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("grows the light look from the press once the page has changed", async () => {
    const { turn, press, shoot, finish, root } = await page();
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
    // Nothing eases on its own until the turn is over.
    expect(root.dataset.turning).toBe("");
    finish();
    await vi.waitFor(() => expect(root.dataset).toEqual({ theme: "dark", glass: "none" }));
  });

  it("takes its circle along, which would cut a picture out of the next turn", async () => {
    const { turn, press, shoot, finish, root, cancel } = await page();
    press();
    const turned = turn(look("light"), () => {});
    shoot();
    await vi.waitFor(() => expect(root.animate).toHaveBeenCalledTimes(1));
    expect(cancel).not.toHaveBeenCalled();
    finish();
    await turned;
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  // About as dark as a dark page on its glass.
  const ground = ["--turn-ground", "rgb(from #0b0d12 r g b / 85%)"];

  /** The window behind the page: `ready` once it has gone dark. */
  const windowBehind = () => {
    let ready = () => {};
    const dark = new Promise<void>((resolve) => {
      ready = resolve;
    });
    return { first: vi.fn(() => dark), ready };
  };

  it("keeps a light page on glass until the window behind it is dark", async () => {
    // With the turn, and under reduced motion or before Safari 18, where the look simply changes.
    for (const [ink, pictures] of [
      ["560ms", true],
      ["0ms", true],
      ["560ms", false],
    ] as const) {
      const { turn, press, shoot, finish, root } = await page({ glass: "mica", ink, pictures });
      root.dataset.theme = "light";
      const { first, ready } = windowBehind();
      press();
      const change = vi.fn();
      const turned = turn(look("dark"), change, first);
      // The window hears of it at once, not after the picture of the old look.
      expect(first).toHaveBeenCalledTimes(1);
      shoot();
      expect(await settled(turned)).toBe(false);
      expect(change).not.toHaveBeenCalled();
      // Whoever chooses again meanwhile gets that.
      const again = vi.fn();
      void turn(look("dark", "claude"), again, first);
      expect(first).toHaveBeenCalledTimes(1);
      ready();
      await vi.waitFor(() => expect(again).toHaveBeenCalledTimes(1));
      expect(change).not.toHaveBeenCalled();
      expect(root.dataset.turning).toBe(ink === "0ms" || !pictures ? undefined : "");
      finish();
      expect(await settled(turned)).toBe(true);
    }
  });

  it("asks nothing of the window where a dark page has nothing of it to show, or it is dark", async () => {
    const asked = async (glass: string, from: string, to: ReturnType<typeof look>, by = true) => {
      const { turn, press, shoot, root } = await page({ glass });
      root.dataset.theme = from;
      const { first } = windowBehind();
      if (by) press();
      const change = vi.fn();
      void turn(to, change, first);
      shoot();
      expect(change).toHaveBeenCalledTimes(1);
      return first.mock.calls.length;
    };
    expect(await asked("none", "light", look("dark"))).toBe(0);
    expect(await asked("mica", "dark", look("dark", "claude"))).toBe(0);
    expect(await asked("mica", "dark", look("light"))).toBe(0);
    // Nobody has just pressed anything: the window has gone before, as a profile opens.
    expect(await asked("mica", "light", look("dark"), false)).toBe(0);
  });

  it("keeps the glass behind a dark page until the light covers it, then lets the window follow", async () => {
    const { turn, press, shoot, finish, root, drawn, moved } = await page({ glass: "mica" });
    vi.useFakeTimers();
    try {
      press();
      let mayFollow = false;
      void turn(look("light"), () => {}).then(() => {
        mayFollow = true;
      });
      // The old picture is still to be taken, with the page's own ground in it.
      expect(root.dataset.turnGlass).toBeUndefined();
      shoot();
      expect(root.dataset.turnGlass).toBe("");
      await vi.advanceTimersByTimeAsync(300);
      expect(root.dataset.turnGlass).toBe("");
      expect(root.style.setProperty).not.toHaveBeenCalled();
      expect(mayFollow).toBe(false);
      await vi.advanceTimersByTimeAsync(60);
      expect(root.style.setProperty.mock.calls).toEqual([ground]);
      expect(mayFollow).toBe(true);
      // The light picture keeps the ground it brought until it covers the page.
      expect(root.dataset.turnGlass).toBe("");
      expect(root.dataset.turn).toBe("grow");
      // The pictures stay a little longer than the circle grows. Meanwhile, unseen under them, the page
      // takes its own ground, at once and while nothing eases: WebKit draws it before it says that a
      // turn is over, and without a ground the window would show through.
      const [circle, stays] = root.animate.mock.calls.map(([, timing]) => timing);
      expect(stays?.pseudoElement).toBe("::view-transition");
      expect(stays?.duration).toBeGreaterThan((circle?.duration ?? 0) + 3 * (1000 / 60));
      moved[0]?.onfinish?.();
      expect(drawn.at(-1)).toEqual({ theme: "dark", glass: "mica", turn: "grow", turning: "" });
      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(root.style.removeProperty).toHaveBeenCalledWith("--turn-ground");
      expect(root.dataset).toEqual({ theme: "dark", glass: "mica" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the window follow one light theme to another as it comes to the window's edge", async () => {
    const { turn, press, shoot, root } = await page({ glass: "mica" });
    root.dataset.theme = "light";
    vi.useFakeTimers();
    try {
      press();
      let mayFollow = false;
      void turn(look("light", "claude"), () => {}).then(() => {
        mayFollow = true;
      });
      shoot();
      await vi.advanceTimersByTimeAsync(300);
      expect(mayFollow).toBe(false);
      await vi.advanceTimersByTimeAsync(60);
      expect(mayFollow).toBe(true);
      // Both lie on a ground of their own.
      expect(root.dataset.turnGlass).toBeUndefined();
      expect(root.style.setProperty).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves nothing of a turn that a second choice cuts short", async () => {
    const { turn, press, shoot, root } = await page({ glass: "mica" });
    vi.useFakeTimers();
    try {
      press();
      void turn(look("light"), () => {
        root.dataset.theme = "light";
      });
      shoot();
      await vi.advanceTimersByTimeAsync(100);
      void turn(look("dark"), () => {
        root.dataset.theme = "dark";
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(root.dataset).toEqual({ theme: "dark", glass: "mica" });
      expect(root.style.setProperty).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /** A control of the page, inside `parent`: what it is asked and what it is sent. */
  const control = (parent: object | null = null) => {
    const self = {
      parentElement: parent,
      inside: new Set<object | null>(),
      contains: (other: object | null) => other === self || self.inside.has(other),
      focus: vi.fn(),
      closest: vi.fn(() => self),
      dispatchEvent: vi.fn(),
    };
    return self;
  };

  /** Turning to light, with `under` where the hand is; what the press ends has a click of its own. */
  async function pressed(under: ReturnType<typeof control>, up = under) {
    class Click {
      constructor(
        readonly type: string,
        readonly from: object,
      ) {}
    }
    vi.stubGlobal("MouseEvent", Click);
    const turning = await page();
    turning.press();
    void turning.turn(look("light"), () => {});
    turning.shoot();
    const at = vi.mocked(document.elementFromPoint);
    at.mockReturnValue(under as unknown as Element);
    // The webview shows pictures of the page, and the press meets the root.
    turning.press(turning.root);
    expect(turning.skipTransition).toHaveBeenCalledTimes(1);
    at.mockReturnValue(up as unknown as Element);
    turning.click(turning.root);
    return turning;
  }

  it("passes a press on the moving pictures to what lies under them, once", async () => {
    const button = control();
    const { root, click } = await pressed(button);
    expect(button.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(button.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(button.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "click", from: expect.objectContaining({ clientX: 300 }) }),
    );
    // Another click on the root is not this press's.
    click(root);
    expect(button.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("passes a press on the ghost's flight on as well, and none once it has landed", async () => {
    vi.stubGlobal("MouseEvent", class {});
    const { flies, press, click, root } = await page();
    const button = control();
    vi.mocked(document.elementFromPoint).mockReturnValue(button as unknown as Element);
    const flight = () => {
      let land = () => {};
      const finished = new Promise<undefined>((resolve) => {
        land = () => resolve(undefined);
      });
      return { finished, land: () => land(), skipTransition: vi.fn() };
    };
    const [first, second] = [flight(), flight()];
    flies(first as unknown as ViewTransition);
    flies(second as unknown as ViewTransition);
    // The one that gave way ends last, and is not the one that flies.
    first.land();
    await first.finished;
    press(root);
    click(root);
    expect(first.skipTransition).not.toHaveBeenCalled();
    expect(second.skipTransition).toHaveBeenCalledTimes(1);
    expect(button.dispatchEvent).toHaveBeenCalledTimes(1);
    second.land();
    await second.finished;
    press(root);
    click(root);
    expect(second.skipTransition).toHaveBeenCalledTimes(1);
    expect(button.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("passes a press let go elsewhere to what holds both, as any click", async () => {
    const list = control();
    const [first, second] = [control(list), control(list)];
    list.inside.add(first).add(second);
    await pressed(first, second);
    expect(first.dispatchEvent).not.toHaveBeenCalled();
    expect(second.dispatchEvent).not.toHaveBeenCalled();
    expect(list.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("leaves a press alone that met the page itself, or that no turn was in the way of", async () => {
    const { turn, press, shoot, click, root, skipTransition } = await page();
    press();
    void turn(look("light"), () => {});
    shoot();
    const button = control();
    vi.mocked(document.elementFromPoint).mockReturnValue(button as unknown as Element);
    press(button);
    click(button);
    expect(skipTransition).not.toHaveBeenCalled();
    expect(button.dispatchEvent).not.toHaveBeenCalled();
    const still = await page();
    vi.mocked(document.elementFromPoint).mockReturnValue(button as unknown as Element);
    still.press(still.root);
    still.click(still.root);
    expect(button.dispatchEvent).not.toHaveBeenCalled();
    expect(root).not.toBe(still.root);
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

  it("says when the look covers the window: at once, or as the turn to it ends", async () => {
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
