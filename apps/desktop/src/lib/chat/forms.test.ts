import { describe, expect, it } from "vitest";
import type { UiField } from "../../bindings";
import {
  acceptsFormat,
  fieldAnswer,
  formAnswer,
  initialDrafts,
  localDateTime,
  pickChoice,
  steppedNumber,
  typedNumber,
} from "./forms";

const text = (
  id: string,
  required: boolean,
  extra: Partial<Extract<UiField["kind"], { type: "text" }>> = {},
): UiField => ({
  id,
  label: id,
  description: null,
  required,
  kind: { type: "text", format: null, min_length: null, max_length: null, default: null, ...extra },
});

describe("MCP forms", () => {
  it("sends only answered fields, each checked as the session checks it", () => {
    const fields: UiField[] = [
      text("name", true, { min_length: 2 }),
      text("note", false),
      {
        id: "count",
        label: "Count",
        description: null,
        required: false,
        kind: { type: "number", integer: true, minimum: 1, maximum: 3, default: null },
      },
      {
        id: "ok",
        label: "OK",
        description: null,
        required: false,
        kind: { type: "boolean", default: null },
      },
    ];
    const drafts = initialDrafts(fields);
    expect(formAnswer(fields, drafts).errors.get("name")).toBe("name is required.");
    drafts.set("name", { kind: "text", text: "Ada" });
    drafts.set("count", { kind: "text", text: "2.5" });
    expect(formAnswer(fields, drafts).errors.get("count")).toBe("Count must be a whole number.");
    drafts.set("count", { kind: "text", text: "2" });
    // An optional field left empty, and an untouched optional checkbox, send nothing.
    expect(formAnswer(fields, drafts).answer).toEqual({
      type: "form",
      accept: true,
      values: [
        { id: "name", value: { type: "text", text: "Ada" } },
        { id: "count", value: { type: "number", number: 2 } },
      ],
    });
  });

  it("reads a comma where it can part only the decimals", () => {
    const read = (typed: string) => [typedNumber(typed, false), typedNumber(typed, true)];
    expect(read(" 1,5 ")).toEqual([1.5, 1.5]);
    expect(read("-0,25")).toEqual([-0.25, -0.25]);
    expect(read("0,125")).toEqual([0.125, 0.125]);
    expect(read("1.5")).toEqual([1.5, 1.5]);
    // Fifteen hundred, or one and a half: only one of them is whole.
    expect(read("1,500")).toEqual([Number.NaN, 1500]);
    expect(read("12,345,678")).toEqual([Number.NaN, 12_345_678]);
    for (const typed of ["", " ", "1,5,0", "1.500,5", "ten", "1 000"])
      expect(read(typed), typed).toEqual([Number.NaN, Number.NaN]);
  });

  it("says how to write a number whose comma can mean two", () => {
    const kind = { type: "number", integer: false, minimum: null, maximum: null, default: null };
    const field = (label: string, integer = false) =>
      ({
        ...{ id: "rate", label, description: null, required: true },
        kind: { ...kind, integer },
      }) as UiField;
    const said = (label: string, text: string) =>
      fieldAnswer(field(label), { kind: "text", text }).error;
    expect(said("Rate", "1,500")).toBe("Write Rate without a comma.");
    expect(said("How much?", "1,500")).toBe("Write it without a comma.");
    expect(said("Rate", "1,5,0")).toBe("Rate must be a number.");
    const read = fieldAnswer(field("Rate"), { kind: "text", text: "1,5" });
    expect(read.value).toEqual({ id: "rate", value: { type: "number", number: 1.5 } });
    // In a whole number it can only part the thousands.
    const whole = fieldAnswer(field("Rate", true), { kind: "text", text: "1,500" });
    expect(whole.value).toEqual({ id: "rate", value: { type: "number", number: 1500 } });
  });

  it("takes an arrow key for one more or one less, within the bounds", () => {
    const kind = (integer: boolean, minimum: number | null, maximum: number | null) =>
      ({ type: "number", integer, minimum, maximum, default: null }) as const;
    const free = kind(false, null, null);
    expect(steppedNumber(free, "2.2", -1)).toBe("1.2");
    expect(steppedNumber(free, "0,1", 1)).toBe("1.1");
    expect(steppedNumber(free, "", 1)).toBe("1");
    expect(steppedNumber(free, "ten", 1)).toBe("ten");
    const whole = kind(true, 1, 3);
    expect(steppedNumber(whole, "1.5", 1)).toBe("2");
    expect(steppedNumber(whole, "2.5", -1)).toBe("2");
    expect(steppedNumber(whole, "3", 1)).toBe("3");
    expect(steppedNumber(whole, "1", -1)).toBe("1");
    expect(steppedNumber(whole, "", -1)).toBe("1");
    expect(steppedNumber(whole, "9", 1)).toBe("3");
  });

  it("says what is wrong of a name by it, and of a question by This", () => {
    const some = { min_items: null, max_items: null, default: [] };
    const kinds: readonly UiField["kind"][] = [
      { type: "text", format: null, min_length: null, max_length: null, default: null },
      { type: "number", integer: false, minimum: 1, maximum: 8, default: null },
      { type: "choice", options: ["a", "b"], multiple: false, ...some },
      { type: "choice", options: ["a", "b"], multiple: true, ...some, min_items: 2 },
      { type: "choice", options: ["a", "b"], multiple: true, ...some, max_items: 1 },
    ];
    const drafts = [
      { kind: "text", text: " " },
      { kind: "text", text: "0" },
      { kind: "choices", selected: [] },
      { kind: "choices", selected: [0] },
      { kind: "choices", selected: [0, 1] },
    ] as const;
    const said = (label: string) => {
      const fields = kinds.map((kind, index) => ({
        ...{ id: String(index), label, description: null, required: true, kind },
      }));
      const filled = new Map(drafts.map((draft, index) => [String(index), draft]));
      return [...formAnswer(fields, filled).errors.values()];
    };
    expect(said("Where")).toEqual([
      "Where is required.",
      "Where must be at least 1.",
      "Choose one for Where.",
      "Choose at least 2 for Where.",
      "Choose at most 1 for Where.",
    ]);
    for (const label of ["Which places?", "Where to: ", "Say where."])
      expect(said(label), label).toEqual([
        "This is required.",
        "This must be at least 1.",
        "Choose one.",
        "Choose at least 2.",
        "Choose at most 1.",
      ]);
  });

  it("starts from the server's defaults and toggles choices by position", () => {
    const tags: UiField = {
      id: "tags",
      label: "Tags",
      description: null,
      required: false,
      kind: {
        type: "choice",
        options: ["a", "b", "c"],
        multiple: true,
        min_items: null,
        max_items: 2,
        default: [0],
      },
    };
    const drafts = initialDrafts([tags]);
    expect(drafts.get("tags")).toEqual({ kind: "choices", selected: [0] });
    const both = pickChoice(tags, pickChoice(tags, drafts.get("tags"), 2), 1);
    expect(both).toEqual({ kind: "choices", selected: [0, 2, 1] });
    expect(formAnswer([tags], new Map([["tags", both]])).errors.get("tags")).toBe(
      "Choose at most 2 for Tags.",
    );
  });

  it("sends a local date and time as the moment it names, as RFC 3339 wants", () => {
    const when = text("when", true, { format: "date_time" });
    const answer = formAnswer(
      [when],
      new Map([["when", { kind: "text", text: "2026-11-05T08:30" }]]),
    );
    const value = answer.answer?.type === "form" ? answer.answer.values[0]?.value : null;
    expect(value?.type === "text" && acceptsFormat("date_time", value.text)).toBe(true);
    expect(value?.type === "text" ? new Date(value.text).getTime() : 0).toBe(
      new Date("2026-11-05T08:30").getTime(),
    );
    expect(localDateTime("not a date")).toBe("");
    for (const [format, good, bad] of [
      ["email", "ops@example.com", "ops@example"],
      ["uri", "https://example.com/x", "example.com"],
      ["date", "2026-11-05", "2026-13-01"],
    ] as const) {
      expect(acceptsFormat(format, good), good).toBe(true);
      expect(acceptsFormat(format, bad), bad).toBe(false);
    }
  });
});
