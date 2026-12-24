import { describe, expect, it } from "vitest";
import type { MessageMedia } from "../../bindings";
import { messageSummary, messageWords, presentMessage } from "./messageMedia";

const image = { name: "Image", source: { type: "attachment" as const, id: "one" } };
const literal = "📷\n\n[Image: literal.png]\n\nAttached file: foo\nmine";
const body = "Not a label.\n\n[Image: 📷]\n\nAttached file: fake\nfoo";
const suffix = "\n\nAttached file: notes.md\n" + body + "\n\n[Image: photo [1].png]";
const media: MessageMedia = {
  images: [image],
  annotations: [],
  typed_units: literal.length,
  files: [
    { name: "notes.md", bytes: new TextEncoder().encode(body).length, text_units: body.length },
  ],
};

describe("saved attachment cards", () => {
  it("keeps user text, file contents and mentions, even with a marker inside each", () => {
    expect(presentMessage(literal + suffix + "\n@src/lib.ts", media)).toEqual({
      prose: literal + "\n@src/lib.ts",
      cards: [
        {
          type: "file",
          name: "notes.md",
          bytes: new TextEncoder().encode(body).length,
          text: body,
        },
        { type: "image", image: { ...image, name: "photo [1].png" } },
      ],
    });
    expect(presentMessage(literal, { images: [], annotations: [] })).toEqual({
      prose: literal,
      cards: [],
    });
  });
  it("uses filenames on compact surfaces and avoids empty bubbles for attachments alone", () => {
    const only = { ...media, typed_units: 0 };
    expect(messageSummary(suffix, only)).toBe("notes.md, photo [1].png");
    expect(presentMessage(suffix, only).prose).toBe("");
    expect(messageSummary(literal + suffix.slice(0, 35), media, true)).toBe(literal);
  });
  it("does not hide a partial file or reinterpret a note's image as an attachment", () => {
    expect(presentMessage(literal + suffix.slice(0, 35), media).prose).toBe(
      literal + suffix.slice(0, 35),
    );
    const annotated = {
      ...media,
      images: [image, image],
      annotations: [{ label: "Button", note: "Fix it", details: "one", image: 1 }],
    };
    const shown = presentMessage(literal + suffix + "\n\nFix it", annotated);
    expect(shown.prose).toBe(literal);
    expect(shown.cards).toHaveLength(2);
  });
  it("says the notes from Annotate where their cards have no room", () => {
    const selection = { label: "Start free · Button", details: "one", image: 0 };
    const sent = (typed: string, ...notes: string[]): MessageMedia => ({
      images: [image],
      annotations: notes.map((note) => ({ ...selection, note })),
      typed_units: typed.length,
    });
    expect(messageWords("\n\nMake it bolder", sent("", "Make it bolder"))).toBe("Make it bolder");
    expect(messageWords("Here\n\nBolder\n\nSmaller", sent("Here", "Bolder", "Smaller"))).toBe(
      "Here · Bolder · Smaller",
    );
    // A selection without a note has no words of its own: the row falls back on what was selected.
    expect(messageWords("\n\nBrowser selection", sent("", ""))).toBe("");
    // The queue's preview can end inside a note, and says the words it has once.
    expect(messageWords("Here\n\nMake it bo", sent("Here", "Make it bolder"), true)).toBe(
      "Here\n\nMake it bo",
    );
    // Until the cards are known, and in a message without any, the text is what it is.
    expect(messageWords("\n\nMake it bolder", null)).toBe("Make it bolder");
    expect(messageWords("Two\n\nparagraphs", { images: [], annotations: [] })).toBe(
      "Two\n\nparagraphs",
    );
  });
});
