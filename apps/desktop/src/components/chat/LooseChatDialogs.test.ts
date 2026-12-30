import { describe, expect, it } from "vitest";
import { chatSummary } from "../../lib/chat/testing";
import { staysFor } from "./LooseChatDialogs";

describe("moving or deleting a chat without a folder", () => {
  it("waits while its agent works or asks, and says which", () => {
    for (const status of ["starting", "running", "cancelling", "stopping"] as const)
      expect(staysFor(chatSummary("a", { status }), "move")).toMatch(
        /^It is working\. .* then move it\.$/,
      );
    const asks = chatSummary("a", { status: "running", needs_attention: true });
    expect(staysFor(asks, "delete")).toBe("It waits for your answer. Answer it, then delete it.");
    for (const status of ["ready", "stopped", "failed"] as const)
      expect(staysFor(chatSummary("a", { status }), "move")).toBeNull();
  });
});
