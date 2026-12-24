import { describe, expect, it } from "vitest";
import { leaveAsTyped } from "./oneLine";

const field = (tagName: string, has: Record<string, string> = {}) => {
  const attributes = { ...has };
  return {
    tagName,
    attributes,
    hasAttribute: (name: string) => name in attributes,
    setAttribute: (name: string, value: string) => {
      attributes[name] = value;
    },
  };
};

describe("a field of one line", () => {
  it("is left as it was typed", () => {
    const search = field("INPUT", { type: "text" });
    leaveAsTyped(search);
    expect(search.attributes).toEqual({
      type: "text",
      spellcheck: "false",
      autocorrect: "off",
      autocapitalize: "off",
    });
  });

  it("keeps what it says itself", () => {
    const name = field("INPUT", { autocapitalize: "characters" });
    leaveAsTyped(name);
    expect(name.attributes.autocapitalize).toBe("characters");
    const prose = field("INPUT", { spellcheck: "true" });
    leaveAsTyped(prose);
    expect(prose.attributes).toEqual({ spellcheck: "true" });
  });

  it("leaves a box of several lines to the person's own settings", () => {
    const message = field("TEXTAREA");
    leaveAsTyped(message);
    expect(message.attributes).toEqual({});
  });
});
