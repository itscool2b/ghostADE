import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SetupAction } from "../bindings";

const { invoke, turned } = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: object): Promise<unknown> => null),
  turned: { over: () => {} },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
vi.mock("./appearance", () => ({
  applySetupAppearance: () =>
    new Promise<void>((over) => {
      turned.over = over;
    }),
}));
// Two frames, or the timer that stands in for them, in one tick.
vi.mock("./ready", () => ({ afterPaint: () => Promise.resolve() }));

import { type SetupApi, saveChange, setupApi } from "./setup";

const answers = (settled: () => Promise<unknown>) =>
  invoke.mockImplementation(async (command: string) => {
    if (command === "look_settled") return settled();
    return { preferences: { revision: 1, general: {} } };
  });
const told = () => invoke.mock.calls.filter(([command]) => command === "look_settled").length;
const due = () => new Promise((later) => setTimeout(later, 0));

beforeEach(() => {
  answers(async () => null);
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

describe("the window following its page", () => {
  const look: readonly SetupAction[] = [
    { type: "appearance", value: "light" },
    { type: "theme", value: "aura" },
  ];

  it.each(look)("hears of a chosen $type once the page shows it whole", async (action) => {
    await setupApi.apply(1, action);
    await due();
    expect(told()).toBe(0);
    turned.over();
    await due();
    expect(told()).toBe(1);
  });

  it("hears of nothing else, not even of the look a profile opens in", async () => {
    await setupApi.snapshot();
    turned.over();
    await setupApi.apply(1, { type: "text_size", value: "compact" });
    turned.over();
    await due();
    expect(told()).toBe(0);
  });

  it("costs the choice nothing when it cannot be told", async () => {
    answers(async () => {
      throw new Error("no such command");
    });
    await setupApi.apply(1, { type: "appearance", value: "light" });
    turned.over();
    await due();
    expect(told()).toBe(1);
  });
});
