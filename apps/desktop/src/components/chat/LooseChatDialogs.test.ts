import { describe, expect, it } from "vitest";
import { chatSummary } from "../../lib/chat/testing";
import { staysFor } from "./LooseChatDialogs";

describe("moving a chat without a folder", () => {
  it("waits while its agent works or asks, and says which", () => {
    for (const status of ["starting", "running", "cancelling", "stopping"] as const)
      expect(staysFor(chatSummary("a", { status }))).toMatch(/^It is working\./);
    expect(staysFor(chatSummary("a", { status: "running", needs_attention: true }))).toMatch(
      /^It waits for your answer\./,
    );
    for (const status of ["ready", "stopped", "failed"] as const)
      expect(staysFor(chatSummary("a", { status }))).toBeNull();
  });
});
