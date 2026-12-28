import { describe, expect, it } from "vitest";
import type { UiField } from "../../bindings";
import {
  acceptsFormat,
  changeField,
  type FieldDraft,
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
    // An id or an account's number is whole, to its last digit.
    expect(steppedNumber(free, "1234567890123456", 1)).toBe("1234567890123457");
    expect(steppedNumber(kind(true, null, null), "9007199254740990", -1)).toBe("9007199254740989");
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

  it("leaves out an optional group that nothing is chosen of, whatever its least number", () => {
    const some = (required: boolean): UiField => ({
      ...{ id: "tags", label: "Tags", description: null, required },
      kind: {
        ...{ type: "choice", options: ["a", "b", "c"], multiple: true },
        ...{ min_items: 2, max_items: null, default: [0, 1] },
      },
    });
    const told = (required: boolean, ...selected: number[]) => {
      const { value, error } = fieldAnswer(some(required), { kind: "choices", selected });
      return error ?? (value === null ? "nothing" : selected);
    };
    expect(told(false)).toBe("nothing");
    expect(told(false, 1)).toBe("Choose at least 2 for Tags.");
    expect(told(false, 1, 2)).toEqual([1, 2]);
    expect(told(true)).toBe("Choose at least 2 for Tags.");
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

  describe("an answer of one's own beside a group of choices", () => {
    const group = (multiple: boolean, start: number[], ...options: string[]): UiField => ({
      ...{ id: "db", label: "Which?", description: null, required: false },
      kind: { type: "choice", options, multiple, min_items: null, max_items: null, default: start },
    });
    const own: UiField = { ...text("db__other", false), label: "Other answer" };
    const chosen = (...selected: number[]): FieldDraft => ({ kind: "choices", selected });
    const typed = (words: string): FieldDraft => ({ kind: "text", text: words });
    /** What stands in both after these changes, one after the other. */
    const stands = (fields: UiField[], ...changes: (FieldDraft | [string, FieldDraft])[]) => {
      let drafts = initialDrafts(fields);
      for (const change of changes) {
        const id = "kind" in change ? (change.kind === "text" ? "db__other" : "db") : change[0];
        drafts = changeField(fields, drafts, id, "kind" in change ? change : change[1]);
      }
      const [choice, words] = [drafts.get("db"), drafts.get("db__other")];
      return [
        choice?.kind === "choices" ? choice.selected : null,
        words?.kind === "text" ? words.text : null,
      ];
    };

    it("is chosen as it is written, whatever the agent chose for a start", () => {
      const fields = [group(false, [0], "Postgres", "SQLite", "Other"), own];
      expect(stands(fields)).toEqual([[0], ""]);
      expect(stands(fields, typed("M"), typed("My"))).toEqual([[2], "My"]);
      // Another choice leaves no words that nobody would hear of.
      expect(stands(fields, typed("My"), chosen(1))).toEqual([[1], ""]);
      // Without its words what stood there is back: the agent's choice, or the person's own.
      expect(stands(fields, typed("My"), typed(""))).toEqual([[0], ""]);
      expect(stands(fields, chosen(1), typed("M"), typed("My"), typed(""))).toEqual([[1], ""]);
      const twice = [typed("My"), chosen(1), typed("No"), typed(" ")];
      expect(stands(fields, ...twice)).toEqual([[1], " "]);
      // "Other" that they chose themselves is an answer alone as well.
      expect(stands(fields, chosen(2), typed(" "), typed(""))).toEqual([[2], ""]);
      expect(stands(fields, chosen(2), typed("My"), typed(""))).toEqual([[2], ""]);
      // The agent's own choice of that name is it as well.
      const its = [group(false, [], "A", "other"), own];
      expect(stands(its, typed("My"))).toEqual([[1], "My"]);
      expect(stands(its, typed("My"), typed(""))).toEqual([[], ""]);
    });

    it("goes with the others where several can be chosen", () => {
      const fields = [group(true, [0], "Home", "Shop", "Other", "None"), own];
      expect(stands(fields, typed("Garage"))).toEqual([[0, 2], "Garage"]);
      expect(stands(fields, typed("Garage"), chosen(0, 2, 1))).toEqual([[0, 2, 1], "Garage"]);
      expect(stands(fields, typed("Garage"), chosen(0))).toEqual([[0], ""]);
      expect(stands(fields, typed("Garage"), typed(""))).toEqual([[0], ""]);
      expect(stands(fields, chosen(1), typed("Garage"), typed(""))).toEqual([[1], ""]);
      expect(stands(fields, chosen(3), typed("Garage"))).toEqual([[2], "Garage"]);
      expect(stands(fields, chosen(3), typed("Garage"), typed(""))).toEqual([[3], ""]);
      // What was chosen beside the words stays without them, and "Other" where it was chosen.
      expect(stands(fields, typed("Garage"), chosen(0, 2, 1), typed(""))).toEqual([[0, 1], ""]);
      expect(stands(fields, typed("Garage"), chosen(2), typed(""))).toEqual([[], ""]);
      expect(stands(fields, chosen(0, 2), typed("Garage"), typed(""))).toEqual([[0, 2], ""]);
      expect(stands(fields, chosen(2), typed("Garage"), chosen(2, 1), typed(""))).toEqual([
        [2, 1],
        "",
      ]);
    });

    it("is found by its name and Ghost's words for it", () => {
      const choices = group(false, [0], "A", "Other");
      const more = { ...own, id: "db__other__" };
      // One of the form's own has that name.
      const its = [choices, text("db__other", false), more];
      const words = (fields: UiField[], id: string) =>
        changeField(fields, initialDrafts(fields), id, typed("B")).get("db");
      expect(words(its, "db__other__")).toMatchObject(chosen(1));
      expect(words(its, "db__other")).toEqual(chosen(0));
      const others = [
        [choices, { ...own, id: "db__others" }],
        [choices, { ...own, id: "x__other" }],
        [choices, { ...choices, id: own.id, label: own.label }],
        [group(false, [0], "A", "B"), own],
        [text("db", false), own],
      ];
      for (const fields of others) {
        const [first, second] = [fields[0], fields[1]] as [UiField, UiField];
        expect(changeField(fields, initialDrafts(fields), second.id, typed("B")).get("db")).toEqual(
          initialDrafts([first]).get("db"),
        );
      }
    });
  });

  it("leaves nothing beside a choice of a form that says none of the others", () => {
    const kind = { type: "choice", multiple: true, min_items: null, max_items: null } as const;
    const field: UiField = {
      ...{ id: "x", label: "X", description: null, required: false },
      kind: { ...kind, options: ["A", "None"], default: [0] },
    };
    const none = pickChoice(field, { kind: "choices", selected: [0] }, 1);
    expect(none).toEqual({ kind: "choices", selected: [1] });
    expect(pickChoice(field, none, 0)).toEqual({ kind: "choices", selected: [0] });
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
    // The input shows no seconds, and the server's own moment keeps them where it is left alone.
    const its = "2026-11-05T08:30:15.250Z";
    const given = text("when", true, { format: "date_time", default: its });
    const sent = (words: string) => {
      const { value } = fieldAnswer(given, { kind: "text", text: words });
      return value?.value.type === "text" ? value.value.text : null;
    };
    expect(sent(localDateTime(its))).toBe(its);
    expect(sent("2026-11-06T09:00")).toBe(new Date("2026-11-06T09:00").toISOString());
    expect(formAnswer([given], initialDrafts([given])).answer).toMatchObject({
      values: [{ value: { text: its } }],
    });
    // A text of any other kind stays as it was typed, whatever moment it could name.
    const year = text("year", true, { default: "2026" });
    expect(formAnswer([year], initialDrafts([year])).answer).toMatchObject({
      values: [{ value: { text: "2026" } }],
    });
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
