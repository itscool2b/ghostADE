import { describe, expect, it, vi } from "vitest";
import type { WorktreeRun } from "../bindings";
import { askRun, knownRun, runLabel, type WorktreeRunApi } from "./worktreeRun";

describe("Run's name for its command", () => {
  it("names the program without its folder or .exe, then its arguments", () => {
    expect(
      runLabel({ program: "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/c", "pnpm dev"] }),
    ).toBe("cmd /d /c pnpm dev");
    expect(runLabel({ program: "/usr/local/bin/pnpm", args: ["dev"] })).toBe("pnpm dev");
    expect(runLabel({ program: "node.EXE", args: [] })).toBe("node");
    // A long script ends in an ellipsis at 80 characters.
    const long = runLabel({ program: "node", args: ["-e", "x".repeat(200)] });
    expect(long).toHaveLength(80);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("what a chat's Run starts", () => {
  const run = (port: number): WorktreeRun => ({
    command: { program: "pnpm", args: ["dev"] },
    port,
    folder: "C:/work",
  });
  /** An api whose answers come when the test says so. */
  function fixture() {
    const answers: ((run: Promise<WorktreeRun | null>) => void)[] = [];
    const info = vi.fn(() => new Promise<WorktreeRun | null>((resolve) => answers.push(resolve)));
    const answer = (run: Promise<WorktreeRun | null>) => answers.shift()?.(run);
    return { api: { info } as unknown as WorktreeRunApi, info, answer };
  }

  it("is asked for once, by whoever is first, and is known from then on", async () => {
    const { api, info, answer } = fixture();
    expect(knownRun(api, "c1")).toBeNull();
    const ahead = askRun(api, "c1");
    const view = askRun(api, "c1");
    expect(info).toHaveBeenCalledTimes(1);
    answer(Promise.resolve(run(25040)));
    expect(await ahead).toEqual(run(25040));
    expect(await view).toEqual(run(25040));
    expect(knownRun(api, "c1")).toEqual(run(25040));
    // Another chat's is another question, and so is that of another window's api.
    expect(knownRun(api, "c2")).toBeNull();
    expect(knownRun(fixture().api, "c1")).toBeNull();
  });

  it("is what was last said until the next answer comes", async () => {
    const { api, info, answer } = fixture();
    const first = askRun(api, "c1");
    answer(Promise.resolve(run(25040)));
    await first;
    const next = askRun(api, "c1");
    expect(info).toHaveBeenCalledTimes(2);
    expect(knownRun(api, "c1")).toEqual(run(25040));
    answer(Promise.resolve(null));
    expect(await next).toBeNull();
    expect(knownRun(api, "c1")).toBeNull();
  });

  it("offers nothing where the question has no answer, and is asked again", async () => {
    const { api, info, answer } = fixture();
    const refused = askRun(api, "c1");
    answer(Promise.reject(new Error("no such chat")));
    expect(await refused).toBeNull();
    const again = askRun(api, "c1");
    expect(info).toHaveBeenCalledTimes(2);
    answer(Promise.resolve(run(25041)));
    expect(await again).toEqual(run(25041));
  });
});
