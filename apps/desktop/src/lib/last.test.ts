import { describe, expect, it } from "vitest";
import { Last } from "./last";

describe("what was last read", () => {
  it("is kept by name, and apart for every source", () => {
    const last = new Last<number>(4);
    const [app, check] = [{}, {}];
    last.set(app, "one", 1);
    expect(last.get(app, "one")).toBe(1);
    expect(last.get(app, "two")).toBeUndefined();
    expect(last.get(check, "one")).toBeUndefined();
    last.forget(app, "one");
    expect(last.get(app, "one")).toBeUndefined();
  });

  it("keeps the few that were set last", () => {
    const last = new Last<number>(2);
    const app = {};
    last.set(app, "one", 1);
    last.set(app, "two", 2);
    // Read again, so it is not the oldest any more.
    last.set(app, "one", 3);
    last.set(app, "three", 4);
    expect([last.get(app, "one"), last.get(app, "two"), last.get(app, "three")]).toEqual([
      3,
      undefined,
      4,
    ]);
  });
});
