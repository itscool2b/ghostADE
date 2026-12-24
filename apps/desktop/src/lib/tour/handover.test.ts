import { afterEach, describe, expect, it, vi } from "vitest";
import { leaveGhost, takeGhost } from "./handover";

afterEach(() => {
  vi.useRealTimers();
  takeGhost();
});

describe("the ghost handed from setup to the window", () => {
  it("is where it was left, and is given once", () => {
    leaveGhost({ x: 640, y: 210, size: 96 });
    expect(takeGhost()).toEqual({ x: 640, y: 210, size: 96 });
    expect(takeGhost()).toBeNull();
  });

  it("keeps the last place and not the object it was told with", () => {
    const place = { x: 10, y: 20, size: 40 };
    leaveGhost({ x: 1, y: 2, size: 3 });
    leaveGhost(place);
    place.x = 999;
    expect(takeGhost()).toEqual({ x: 10, y: 20, size: 40 });
  });

  it("forgets a place nobody came for", () => {
    vi.useFakeTimers();
    leaveGhost({ x: 640, y: 210, size: 96 });
    vi.advanceTimersByTime(3_900);
    expect(takeGhost()).not.toBeNull();
    leaveGhost({ x: 640, y: 210, size: 96 });
    vi.advanceTimersByTime(4_100);
    expect(takeGhost()).toBeNull();
  });
});
