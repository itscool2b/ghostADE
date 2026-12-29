import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SetupAction } from "../bindings";

const { invoke, turns } = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: object): Promise<unknown> => null),
  /** What says that a look covers the window, for each one painted, in their order. */
  turns: [] as (() => void)[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
vi.mock("./turn", () => ({
  turn: (_to: object, change: () => void) => {
    change();
    return new Promise<void>((covers) => {
      turns.push(covers);
    });
  },
}));
// Two frames, or the timer that stands in for them, in one tick.
vi.mock("./ready", () => ({ afterPaint: () => Promise.resolve() }));
// A page that can wear a look: without one there is none to ask for.
vi.stubGlobal("document", { documentElement: { dataset: {}, style: {} } });
vi.stubGlobal("window", {
  location: { search: "" },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});

import { getAppearancePreference, returnToLook, setLook } from "./appearance";
import { newest, type SetupApi, saveChange, setupApi } from "./setup";

const saved = (appearance: string) => ({
  preferences: { revision: 1, appearance, general: {} },
});
const told = () => invoke.mock.calls.filter(([command]) => command === "look_settled").length;
const due = () => new Promise((later) => setTimeout(later, 0));

beforeEach(() => {
  turns.length = 0;
  invoke.mockImplementation(async (command) =>
    command === "look_settled" ? null : saved("light"),
  );
});
afterEach(() => {
  invoke.mockReset();
});

describe("saving one change", () => {
  const action: SetupAction = { type: "motion", value: "full" };
  /** A profile somebody else changes `races` times between the reading and the saving. */
  const profile = (races: number) => {
    let revision = 7;
    let left = races;
    const tried: number[] = [];
    const answer = () => ({ preferences: { revision } }) as Awaited<ReturnType<SetupApi["apply"]>>;
    return {
      tried,
      snapshot: async () => answer(),
      apply: async (at: number) => {
        tried.push(at);
        if (left > 0) {
          left -= 1;
          revision += 1;
        }
        if (at !== revision) throw new Error("Preferences changed. Reload and retry.");
        revision += 1;
        return answer();
      },
    };
  };

  it("saves over the newest revision, and reads again once when somebody was faster", async () => {
    const quiet = profile(0);
    await saveChange(quiet, action);
    expect(quiet.tried).toEqual([7]);
    const raced = profile(1);
    expect((await saveChange(raced, action)).preferences.revision).toBe(9);
    expect(raced.tried).toEqual([7, 8]);
  });

  it("gives up after that and says why", async () => {
    const busy = profile(5);
    await expect(saveChange(busy, action)).rejects.toThrow("Preferences changed.");
    expect(busy.tried).toHaveLength(2);
  });

  it("goes over what another page of the window has saved, and reads nothing for that", async () => {
    const at = (revision: number) =>
      ({ preferences: { revision } }) as Awaited<ReturnType<SetupApi["apply"]>>;
    const read = vi.fn(async () => at(7));
    const elsewhere = { ...profile(0), snapshot: read, last: () => at(7) };
    await saveChange(elsewhere, action, at(3));
    expect(elsewhere.tried).toEqual([7]);
    expect(read).not.toHaveBeenCalled();
    // A slower answer to what this window asked before is no news.
    expect(newest({ last: () => at(3) }, at(7))?.preferences.revision).toBe(7);
    expect(newest({ last: () => null }, at(7))?.preferences.revision).toBe(7);
    expect(newest({}, null)).toBeNull();
  });

  it("says what was read again before it tries again, and only then", async () => {
    const heard: number[] = [];
    const raced = profile(1);
    await saveChange(raced, action, null, (now) => {
      heard.push(now.preferences.revision);
      expect(raced.tried).toEqual([7]);
    });
    expect(heard).toEqual([8]);
  });

  it("does not try again what failed with nothing saved in between", async () => {
    const tried = vi.fn(async () => {
      throw new Error("The disk is full.");
    });
    const full = { ...profile(0), apply: tried };
    const heard = vi.fn();
    await expect(saveChange(full, action, null, heard)).rejects.toThrow("The disk is full.");
    // Nor when even reading fails: the first word is the one that says why.
    const gone = {
      apply: tried,
      snapshot: async () => {
        throw new Error("Nothing can be read.");
      },
      last: () => ({ preferences: { revision: 7 } }) as Awaited<ReturnType<SetupApi["apply"]>>,
    };
    await expect(saveChange(gone, action, null, heard)).rejects.toThrow("The disk is full.");
    expect(tried).toHaveBeenCalledTimes(2);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("what was last read or saved in this window", () => {
  it("is there for a page to start from, and is never what failed to save", async () => {
    await setupApi.snapshot();
    expect(setupApi.last?.()?.preferences.appearance).toBe("light");
    invoke.mockImplementation(async () => saved("dark"));
    await setupApi.apply(1, { type: "appearance", value: "dark" });
    expect(setupApi.last?.()?.preferences.appearance).toBe("dark");
    invoke.mockImplementation(async () => {
      throw new Error("Preferences changed. Reload and retry.");
    });
    await expect(setupApi.apply(1, { type: "appearance", value: "light" })).rejects.toThrow();
    expect(setupApi.last?.()?.preferences.appearance).toBe("dark");
  });
});

describe("the window following its page", () => {
  const light: SetupAction = { type: "appearance", value: "light" };

  it("hears once the page covers it in light, whether or not the disk has the choice", async () => {
    let written = () => {};
    invoke.mockImplementation(async (command) => {
      if (command !== "setup_apply") return null;
      await new Promise<void>((disk) => {
        written = disk;
      });
      return saved("light");
    });
    // Settings and setup paint a choice, then save it.
    void setLook("light");
    const save = setupApi.apply(1, light);
    await due();
    expect(told()).toBe(0);
    turns[0]?.();
    await due();
    expect(told()).toBe(1);
    // And again with the answer, should the window have started to wait only after the first.
    written();
    await save;
    turns[1]?.();
    await due();
    expect(told()).toBe(2);
  });

  it("is not told of a dark look, where it goes first", async () => {
    invoke.mockImplementation(async () => saved("dark"));
    void setLook("dark");
    await setupApi.apply(1, { type: "appearance", value: "dark" });
    for (const covers of turns) covers();
    await due();
    expect(turns).toHaveLength(2);
    expect(told()).toBe(0);
  });

  it("is asked for the saved look again when a choice could not be saved", async () => {
    const order: string[] = [];
    let answer = () => {};
    invoke.mockImplementation(async (command, look) => {
      order.push([command, ...Object.values(look ?? {})].join(" "));
      if (command === "look_coming")
        await new Promise<void>((done) => {
          answer = done;
        });
      return null;
    });
    void setLook("dark");
    returnToLook("light");
    for (const covers of turns) covers();
    await due();
    expect(getAppearancePreference()).toBe("light");
    expect(order[0]).toBe("look_coming light");
    // The page covers the window already, and the window waits for it only from now on.
    const before = told();
    answer();
    await due();
    expect(told()).toBe(before + 1);
    expect(order.at(-1)).toBe("look_settled");
    // A dark one is worn at once.
    order.length = 0;
    returnToLook("dark");
    for (const covers of turns) covers();
    answer();
    await due();
    expect(order).toEqual(["look_coming dark"]);
  });

  it("costs the choice nothing when it cannot be told", async () => {
    invoke.mockImplementation(async (command) => {
      if (command === "look_settled") throw new Error("no such command");
      return saved("light");
    });
    await setupApi.apply(1, light);
    turns[0]?.();
    await due();
    expect(told()).toBe(1);
  });
});

/** Last, for what is read here is newer than what the tests above save. */
describe("a choice on its way to the disk", () => {
  it("is left alone by an answer that brings nothing new", async () => {
    invoke.mockImplementation(async () => saved("light"));
    await setupApi.apply(1, { type: "appearance", value: "light" });
    void setLook("dark");
    await setupApi.snapshot();
    expect(getAppearancePreference()).toBe("dark");
    // Something has been saved since: that is what counts.
    const later = saved("light");
    later.preferences.revision = 2;
    invoke.mockImplementation(async () => later);
    await setupApi.snapshot();
    expect(getAppearancePreference()).toBe("light");
  });
});
