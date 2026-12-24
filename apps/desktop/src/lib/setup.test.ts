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

import { setLook } from "./appearance";
import { type SetupApi, saveChange, setupApi } from "./setup";

const saved = (appearance: string) => ({
  preferences: { revision: 1, appearance, theme: "aura", general: {} },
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
  const action: SetupAction = { type: "theme", value: "aura" };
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
    void setLook("light", "aura");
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
    void setLook("dark", "aura");
    await setupApi.apply(1, { type: "appearance", value: "dark" });
    for (const covers of turns) covers();
    await due();
    expect(turns).toHaveLength(2);
    expect(told()).toBe(0);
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
