import { describe, expect, it } from "vitest";
import { keep, keepEach, sameData } from "./same";

describe("sameData", () => {
  it("compares what JSON can hold by what it says", () => {
    expect(sameData({ a: 1, b: [{ c: "x" }, null] }, { b: [{ c: "x" }, null], a: 1 })).toBe(true);
    expect(sameData([1, 2], [1, 2, 3])).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameData({ a: undefined }, { b: undefined })).toBe(false);
    expect(sameData([], {})).toBe(false);
    expect(sameData(null, {})).toBe(false);
    expect(sameData("1", 1)).toBe(false);
    expect(sameData(Number.NaN, Number.NaN)).toBe(true);
  });

  it("compares maps and sets by what they hold", () => {
    expect(sameData(new Map([["a", { n: 1 }]]), new Map([["a", { n: 1 }]]))).toBe(true);
    expect(sameData(new Map([["a", { n: 1 }]]), new Map([["a", { n: 2 }]]))).toBe(false);
    expect(sameData(new Map([["a", undefined]]), new Map([["b", undefined]]))).toBe(false);
    expect(sameData(new Set(["a", "b"]), new Set(["b", "a"]))).toBe(true);
    expect(sameData(new Set(["a"]), new Set(["b"]))).toBe(false);
    expect(sameData(new Map(), new Set())).toBe(false);
  });

  it("takes anything else only for itself", () => {
    const at = new Date(1);
    expect(sameData(at, at)).toBe(true);
    expect(sameData(at, new Date(2))).toBe(false);
    expect(sameData(at, new Date(1))).toBe(false);
  });
});

describe("keep", () => {
  it("keeps the identity of what says the same, and takes what does not", () => {
    const before = { list: [1, 2] };
    expect(keep(before, { list: [1, 2] })).toBe(before);
    const now = { list: [1, 2, 3] };
    expect(keep(before, now)).toBe(now);
  });
});

describe("keepEach", () => {
  const name = (one: { id: string }) => one.id;

  it("keeps a list that says the same, whoever wrote it anew", () => {
    const before = [
      { id: "a", at: 1 },
      { id: "b", at: 2 },
    ];
    expect(
      keepEach(
        before,
        [
          { id: "a", at: 1 },
          { id: "b", at: 2 },
        ],
        name,
      ),
    ).toBe(before);
    expect(keepEach(null, before, name)).toBe(before);
  });

  it("keeps each part that is the same in a list that is not", () => {
    const before = [
      { id: "a", at: 1 },
      { id: "b", at: 2 },
    ];
    const after = keepEach(
      before,
      [
        { id: "b", at: 2 },
        { id: "a", at: 3 },
      ],
      name,
    );
    expect(after).toEqual([
      { id: "b", at: 2 },
      { id: "a", at: 3 },
    ]);
    expect(after[0]).toBe(before[1]);
    expect(after[1]).not.toBe(before[0]);
  });

  it("is a new list when one came, went or changed places", () => {
    const before = [{ id: "a" }, { id: "b" }];
    expect(keepEach(before, [{ id: "a" }], name)).toEqual([{ id: "a" }]);
    expect(keepEach(before, [{ id: "a" }, { id: "b" }, { id: "c" }], name)).toHaveLength(3);
    expect(keepEach(before, [{ id: "b" }, { id: "a" }], name)).toEqual([{ id: "b" }, { id: "a" }]);
  });
});
