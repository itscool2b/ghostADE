import { describe, expect, it } from "vitest";
import { holdFirstMessage, takeFirstMessage } from "./firstMessage";

describe("New chat's first message", () => {
  it("reaches its own chat once, and blank words hold nothing", async () => {
    holdFirstMessage("chat-a", "Fix the header spacing");
    holdFirstMessage("chat-b", "   ");
    expect(takeFirstMessage("chat-b")).toBeNull();
    expect(await takeFirstMessage("chat-a")).toEqual({
      text: "Fix the header spacing",
      attachments: [],
    });
    // Taken once: a view that mounts twice (React's strict mode) sends nothing the second time.
    expect(takeFirstMessage("chat-a")).toBeNull();
  });
  it("transfers an image-only first message to the created chat, in selection order", async () => {
    const file = { id: "one", image: true, name: "Photo.png", bytes: 32, mime: "image/png" };
    const files = [file, { ...file, id: "two" }];
    holdFirstMessage("chat", "", {
      files,
      api: { finish: async (chat, id) => ({ ...file, id: `${chat}/${id}` }) },
    });
    const pending = takeFirstMessage("chat");
    expect(takeFirstMessage("chat")).toBeNull();
    expect((await pending)?.attachments.map((item) => item.id)).toEqual(["chat/one", "chat/two"]);
  });
  it("keeps a partial selection for review when any file cannot be transferred", async () => {
    const file = { id: "one", image: false, name: "Notes.txt", bytes: 10, mime: "text/plain" };
    holdFirstMessage("chat", "Read both", {
      files: [file, { ...file, id: "two", name: "other.txt" }],
      api: { finish: async (_, id) => (id === "two" ? null : file) },
    });
    const result = await takeFirstMessage("chat");
    expect(result?.text).toBe("Read both");
    expect(result?.attachments).toEqual([file]);
    expect(result?.error).toContain("other.txt");
  });
});

it("keeps the chosen issue separate from instructions and uses it once", async () => {
  const issue = { source: "github", key: "fixture/ui#12", title: "Title with **formatting**" };
  holdFirstMessage("issue-draft", "Look at the test", {
    issue,
    files: [],
    api: { finish: async () => null },
  });
  expect(await takeFirstMessage("issue-draft")).toEqual({
    text: "Look at the test",
    attachments: [],
    issues: [issue],
  });
  expect(takeFirstMessage("issue-draft")).toBeNull();
});
