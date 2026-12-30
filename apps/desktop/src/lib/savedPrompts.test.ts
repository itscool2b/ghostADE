import { describe, expect, it } from "vitest";
import cases from "../../../../crates/ghost-core/src/chatstore/prompt_cases.json";
import { fillPrompt, promptFile, promptSettings } from "./savedPrompts";

describe("saved prompts", () => {
  it("agrees with the profile store on literal text and missing blanks", () => {
    for (const [body, values, filled, missing] of cases as [
      string,
      Record<string, string>,
      string,
      string[],
    ][]) {
      const result = fillPrompt(body, values);
      expect(result.missing).toEqual(missing);
      if (!missing.length) expect(result.filled).toBe(filled);
    }
    expect(fillPrompt("{constructor} {__proto__}").missing).toEqual(["constructor", "__proto__"]);
  });
  it("imports text without choices or commands", () => {
    expect(promptFile("# Review\r\n\r\nRead {file}")).toEqual({
      name: "Review",
      text: "Read {file}",
    });
    for (const invalid of [
      "# Missing",
      "No heading",
      "# Command\n\n/exec task",
      "# Run\n!run",
      `# Huge\n${"💬".repeat(8193)}`,
    ])
      expect(() => promptFile(invalid)).toThrow();
    expect(promptSettings(null)).toEqual({});
  });
});
