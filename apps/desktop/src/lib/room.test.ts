import { describe, expect, it } from "vitest";
import { FAR, keptOrder, type Part, ways } from "./room";

const part = (y: number, within: number | null = null): Part => ({ x: 0, y, within });

describe("a list that makes room", () => {
  it("starts what stays where it stood", () => {
    expect(ways([part(0), part(-32), part(-32)])).toEqual([
      null,
      { x: 0, y: -32 },
      { x: 0, y: -32 },
    ]);
  });

  it("lets a row go along with its project, and moves it only by what is its own", () => {
    // The project glides down 32 with its rows, and one row makes room for a new one in it.
    expect(ways([part(-32), part(-32, 0), part(-64, 0)])).toEqual([
      { x: 0, y: -32 },
      null,
      { x: 0, y: -32 },
    ]);
  });

  it("does not streak across a long list, and then its rows do not either", () => {
    const gone = -(FAR + 1);
    expect(ways([part(gone), part(gone, 0)])).toEqual([null, null]);
  });

  it("knows the rows that kept their order from the one that jumped", () => {
    expect([...keptOrder([0, 1, 2, 3])].sort()).toEqual([0, 1, 2, 3]);
    // The last one is pinned and goes first: it jumped, the others only make room.
    expect([...keptOrder([3, 0, 1, 2])].sort()).toEqual([1, 2, 3]);
    // The first one goes last.
    expect([...keptOrder([1, 2, 3, 0])].sort()).toEqual([0, 1, 2]);
    expect([...keptOrder([])]).toEqual([]);
  });
});
