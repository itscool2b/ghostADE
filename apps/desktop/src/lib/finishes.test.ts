import { describe, expect, it } from "vitest";
import type { SessionStatus } from "../bindings";
import { finishedElsewhere, onATurn } from "./finishes";

const chat = (id: string, status: SessionStatus, needs_attention = false) => ({
  id,
  status,
  needs_attention,
});

describe("an agent finishing out of sight", () => {
  const before = onATurn([chat("a", "running"), chat("b", "running"), chat("c", "starting")]);

  it("counts a turn that came to its end in a chat nobody is looking at", () => {
    expect(finishedElsewhere(before, [chat("a", "ready"), chat("b", "running")], null)).toBe(1);
    expect(finishedElsewhere(before, [chat("a", "ready"), chat("b", "stopped")], null)).toBe(2);
  });

  it("leaves out the open chat, a failure, a question, and a chat that only started", () => {
    expect(finishedElsewhere(before, [chat("a", "ready")], "a")).toBe(0);
    expect(finishedElsewhere(before, [chat("a", "failed")], null)).toBe(0);
    expect(finishedElsewhere(before, [chat("a", "ready", true)], null)).toBe(0);
    expect(finishedElsewhere(before, [chat("c", "ready")], null)).toBe(0);
    expect(finishedElsewhere(before, null, null)).toBe(0);
  });

  it("leaves out one still set aside until later, and counts one that is back because it is done", () => {
    const aside = { ...chat("a", "ready"), snoozed: { set_at: 1, until: 9 } };
    expect(finishedElsewhere(before, [aside], null)).toBe(0);
    expect(finishedElsewhere(before, [{ ...aside, snoozed: null }], null)).toBe(1);
  });
});
