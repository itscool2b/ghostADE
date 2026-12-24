import { describe, expect, it } from "vitest";
import { FAR, keptOrder, type Part, STRETCH, startOf, ways } from "./room";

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

describe("a pane that opens, closes or folds", () => {
  const box = (left: number, top: number, width: number, height = 100) => ({
    left,
    top,
    width,
    height,
  });

  it("lets the chat's column start where it stood", () => {
    expect(startOf("glides", box(300, 600, 792), box(396, 600, 792))).toEqual({
      x: 96,
      y: 0,
      seen: true,
    });
    // The terminal opened under it: it rides up.
    expect(startOf("glides", box(396, 320, 792), box(396, 600, 792))).toEqual({
      x: 0,
      y: 280,
      seen: true,
    });
    expect(startOf("glides", box(396, 600, 792), box(396, 600, 792))).toBeNull();
  });

  it("moves a column of another width sideways only: its words are set anew", () => {
    expect(startOf("glides", box(264, 560, 616), box(380, 600, 792))).toEqual({
      x: 116,
      y: 0,
      seen: true,
    });
  });

  it("brings the buttons at the end over the last stretch, from the side they stood on", () => {
    expect(startOf("follows", box(700, 0, 200), box(1100, 0, 200))).toEqual({
      x: STRETCH,
      y: 0,
      seen: false,
    });
    expect(startOf("follows", box(1100, 0, 200), box(700, 0, 200))?.x).toBe(-STRETCH);
    expect(startOf("follows", box(700, 0, 200), box(700, 0, 200))).toBeNull();
  });

  it("brings a pane in once, from its edge, and never moves it again", () => {
    expect(startOf("right", box(880, 8, 392), undefined)).toEqual({
      x: STRETCH,
      y: 0,
      seen: false,
    });
    // One that lies over the chat, in a narrow window, comes in whole.
    expect(startOf("over", box(672, 8, 420), undefined)).toEqual({ x: 420, y: 0, seen: true });
    expect(startOf("below", box(264, 512, 1000, 280), undefined)).toEqual({
      x: 0,
      y: 280,
      seen: true,
    });
    // Taller than it was, it rises from where its head stood.
    expect(startOf("below", box(264, 512, 1000, 280), box(264, 720, 1000, 72))).toEqual({
      x: 0,
      y: 208,
      seen: true,
    });
    // The browser's page is a window of its own over its place: its pane only fades in.
    expect(startOf("fades", box(880, 8, 392), undefined)).toEqual({ x: 0, y: 0, seen: false });
    for (const manner of ["right", "over", "below", "fades"] as const)
      expect(startOf(manner, box(880, 8, 392), box(980, 8, 292))).toBeNull();
    // What was not drawn before and is no pane is simply there.
    expect(startOf("glides", box(300, 600, 792), undefined)).toBeNull();
    expect(startOf("follows", box(300, 0, 200), undefined)).toBeNull();
  });
});
