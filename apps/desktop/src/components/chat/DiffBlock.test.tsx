import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DiffBlock } from "./DiffBlock";

/** The words above a change's lines, and what the lines are described by. */
function note(props: Partial<ComponentProps<typeof DiffBlock>>) {
  const html = renderToStaticMarkup(
    <DiffBlock path="a.css" oldText="}" newText={"}\n"} disclosureKey="a" {...props} />,
  );
  const [, id, words] = /<p class="chat-diff-note" id="(.*?)">(.*?)<\/p>/.exec(html) ?? [];
  expect(html.includes("aria-describedby"), "described by a note that is not there").toBe(
    words !== undefined,
  );
  if (id !== undefined) expect(html).toContain(`aria-describedby="${id}"`);
  return words?.trim() ?? null;
}

describe("a change whose two texts read the same", () => {
  const relative = "Line numbers are relative to the supplied text.";

  it("says what nobody sees, in a request and in a finished edit", () => {
    expect(note({ asked: true })).toBe(`Only line breaks change. ${relative}`);
    expect(note({})).toBe(`Only line breaks change. ${relative}`);
    expect(note({ newText: " }" })).toBe(`Only whitespace changes. ${relative}`);
    expect(note({ newText: "]" })).toBe(relative);
    expect(note({ oldText: null })).toBe(`${relative} No previous text was provided.`);
  });

  it("says it of a whole file in Changes, but not of one that came shortened", () => {
    const changes = { context: 3, wholeFile: true };
    expect(note(changes)).toBe("Only line breaks change.");
    expect(note({ ...changes, newText: "]" })).toBeNull();
    expect(note({ ...changes, wholeFile: false })).toBe(relative);
    // A new file has no other text that could read the same.
    expect(note({ ...changes, oldText: null, newText: "\n" })).toBeNull();
    expect(note({ ...changes, oldText: "", newText: "\n" })).toBe("Only whitespace changes.");
  });
});
