import { describe, expect, it } from "vitest";
import { parseBeside } from "./beside";
import { finishedElsewhere } from "./finishes";

describe("two chats", () => {
  it("restores the sides and focus together, never opening a chat twice", () => {
    const state = { left: "a", right: "b", focus: "right", share: 0.4 };
    expect(parseBeside(JSON.stringify(state))).toEqual(state);
    expect(parseBeside(JSON.stringify({ ...state, right: "a" })).right).toBeNull();
    expect(parseBeside(JSON.stringify({ ...state, left: 17 })).right).toBeNull();
    expect(parseBeside("truncated")).toEqual(parseBeside(null));
    expect(parseBeside(JSON.stringify({ ...state, share: -1 })).share).toBe(0.5);
  });
  it("counts only finishes outside the two visible chats", () => {
    const ids = ["a", "b", "c"];
    const chats = ids.map((id) => ({
      id,
      status: "ready" as const,
      needs_attention: false,
      snoozed: null,
    }));
    expect(finishedElsewhere(new Set(ids), chats, "a", "b")).toBe(1);
  });
});
