/**
 * An MCP server's form (MCP elicitation, form mode) while it is filled in, and the answer it
 * sends. The checks mirror `ghost_protocol::forms`, which the session runs again before anything
 * reaches the agent, so a mistake shows at its field instead of as a refused answer.
 */
import type { UiAnswer, UiField, UiFieldValue, UiTextFormat } from "../../bindings";
import { toggled } from "./questions";

interface ChoicesDraft {
  readonly kind: "choices";
  readonly selected: readonly number[];
  /** What is chosen without the words that chose "Other": see `changeField`. */
  readonly before?: readonly number[];
}

/** Text and number fields hold what was typed; a flag holds `null` until touched. */
export type FieldDraft =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "flag"; readonly value: boolean | null }
  | ChoicesDraft;

export type FormDrafts = ReadonlyMap<string, FieldDraft>;

/** `2026-11-05T08:30:00.000Z` as a `datetime-local` input shows it, in local time. */
export function localDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Each field starts at the server's default, if it gave one. */
export function initialDrafts(fields: readonly UiField[]): Map<string, FieldDraft> {
  const drafts = new Map<string, FieldDraft>();
  for (const field of fields) {
    const kind = field.kind;
    switch (kind.type) {
      case "text":
        drafts.set(field.id, {
          kind: "text",
          text:
            kind.format === "date_time" && kind.default
              ? localDateTime(kind.default)
              : (kind.default ?? ""),
        });
        break;
      case "number":
        drafts.set(field.id, {
          kind: "text",
          text: kind.default === null ? "" : String(kind.default),
        });
        break;
      case "boolean":
        drafts.set(field.id, { kind: "flag", value: kind.default });
        break;
      case "choice":
        drafts.set(field.id, { kind: "choices", selected: kind.default });
        break;
    }
  }
  return drafts;
}

/** A `datetime-local` value as the UTC moment it names; text that is no date stays as typed. */
function isoMoment(local: string): string {
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? local : date.toISOString();
}

const EMAIL = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;
const URI = /^[A-Za-z][A-Za-z0-9+.-]*:\S+$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function acceptsFormat(format: UiTextFormat, text: string): boolean {
  switch (format) {
    case "email":
      return EMAIL.test(text);
    case "uri":
      return URI.test(text);
    case "date":
      return DATE.test(text);
    case "date_time":
      return !Number.isNaN(new Date(text).getTime()) && /T\d{2}:\d{2}:\d{2}/.test(text);
  }
}

const FORMAT_WORDS: Record<UiTextFormat, string> = {
  email: "an email address",
  uri: "a web address or other URI",
  date: "a date",
  date_time: "a date and time",
};

/** One comma or more where they part the thousands, as in "1,500". */
const THOUSANDS = /^[+-]?[1-9]\d{0,2}(,\d{3})+$/;

/**
 * The number that was typed, or `NaN`. A comma parts the decimals where it can mean nothing else:
 * half the world writes them so, and many a phone's number pad has no point. "1,500" can be two
 * numbers, but only one of them is whole.
 */
export function typedNumber(typed: string, whole: boolean): number {
  const text = typed.trim();
  if (text === "") return Number.NaN;
  if (THOUSANDS.test(text)) return whole ? Number(text.replaceAll(",", "")) : Number.NaN;
  return Number(text.replace(",", "."));
}

/** What an arrow key makes of a number field: one more or one less, within its bounds. */
export function steppedNumber(
  kind: Extract<UiField["kind"], { type: "number" }>,
  typed: string,
  by: 1 | -1,
): string {
  const from = typed.trim() === "" ? 0 : typedNumber(typed, kind.integer);
  if (!Number.isFinite(from)) return typed;
  // From 1.5 up to 2 and down to 1, where only whole ones count.
  const next = kind.integer ? (by > 0 ? Math.floor(from) + 1 : Math.ceil(from) - 1) : from + by;
  const least = kind.minimum ?? Number.NEGATIVE_INFINITY;
  const most = kind.maximum ?? Number.POSITIVE_INFINITY;
  const kept = Math.min(Math.max(next, least), most);
  // Fifteen digits are what a fraction holds: 2.2 less 1 is 1.2, not 1.2000000000000002.
  return String(Number.isInteger(kept) ? kept : Number(kept.toPrecision(15)));
}

/** A field's answer, or why it cannot be sent. An empty optional field sends nothing. */
export function fieldAnswer(
  field: UiField,
  draft: FieldDraft | undefined,
): { readonly value: UiFieldValue | null; readonly error: string | null } {
  // A mistake calls its field by its name. A question is none: "Anything else? is required."
  const question = /[?!.:]\s*$/.test(field.label);
  const name = question ? "This" : field.label;
  const forIt = question ? "" : ` for ${field.label}`;
  const none = (error: string | null = null) => ({ value: null, error });
  const some = (value: UiFieldValue["value"]) => ({ value: { id: field.id, value }, error: null });
  const kind = field.kind;
  switch (kind.type) {
    case "text": {
      const raw = draft?.kind === "text" ? draft.text : "";
      if (raw.trim() === "") return none(field.required ? `${name} is required.` : null);
      // A datetime-local input has no zone or seconds: it is sent as the moment it names, and
      // the server's own, left as it was, to the second.
      const its = kind.default;
      const moment = its !== null && raw === localDateTime(its) ? its : raw;
      const text = kind.format === "date_time" ? isoMoment(moment) : raw;
      const length = [...text].length;
      if (kind.min_length !== null && length < kind.min_length)
        return none(`${name} needs at least ${kind.min_length} characters.`);
      if (kind.max_length !== null && length > kind.max_length)
        return none(`${name} takes at most ${kind.max_length} characters.`);
      if (kind.format !== null && !acceptsFormat(kind.format, text))
        return none(`${name} must be ${FORMAT_WORDS[kind.format]}.`);
      return some({ type: "text", text });
    }
    case "number": {
      const raw = draft?.kind === "text" ? draft.text.trim() : "";
      if (raw === "") return none(field.required ? `${name} is required.` : null);
      const number = typedNumber(raw, kind.integer);
      if (!Number.isFinite(number))
        return none(
          THOUSANDS.test(raw)
            ? `Write ${question ? "it" : field.label} without a comma.`
            : `${name} must be a number.`,
        );
      if (kind.integer && !Number.isInteger(number)) return none(`${name} must be a whole number.`);
      if (kind.minimum !== null && number < kind.minimum)
        return none(`${name} must be at least ${kind.minimum}.`);
      if (kind.maximum !== null && number > kind.maximum)
        return none(`${name} must be at most ${kind.maximum}.`);
      return some({ type: "number", number });
    }
    case "boolean": {
      const value = draft?.kind === "flag" ? draft.value : null;
      // A required checkbox left alone is a no; an optional one left alone says nothing.
      if (value === null) return field.required ? some({ type: "boolean", value: false }) : none();
      return some({ type: "boolean", value });
    }
    case "choice": {
      const selected = draft?.kind === "choices" ? [...draft.selected] : [];
      if (!kind.multiple) {
        if (selected.length === 0) return none(field.required ? `Choose one${forIt}.` : null);
        return some({ type: "choices", selected: selected.slice(0, 1) });
      }
      if (selected.length === 0 && !field.required) return none();
      if (kind.min_items !== null && selected.length < kind.min_items)
        return none(`Choose at least ${kind.min_items}${forIt}.`);
      if (kind.max_items !== null && selected.length > kind.max_items)
        return none(`Choose at most ${kind.max_items}${forIt}.`);
      return some({ type: "choices", selected });
    }
  }
}

/** The submitted form, or each field's problem by id when it cannot be sent yet. */
export function formAnswer(
  fields: readonly UiField[],
  drafts: FormDrafts,
): { readonly answer: UiAnswer | null; readonly errors: ReadonlyMap<string, string> } {
  const values: UiFieldValue[] = [];
  const errors = new Map<string, string>();
  for (const field of fields) {
    const { value, error } = fieldAnswer(field, drafts.get(field.id));
    if (error !== null) errors.set(field.id, error);
    else if (value !== null) values.push(value);
  }
  return {
    answer: errors.size === 0 ? { type: "form", accept: true, values } : null,
    errors,
  };
}

/** A choice field after the person picks `index`: one choice replaces another, many toggle. */
export function pickChoice(
  field: UiField,
  draft: FieldDraft | undefined,
  index: number,
): ChoicesDraft {
  const selected = draft?.kind === "choices" ? draft.selected : [];
  if (field.kind.type !== "choice" || !field.kind.multiple)
    return { kind: "choices", selected: [index] };
  return { kind: "choices", selected: toggled(field.kind.options, selected, index) };
}

/**
 * A group of choices and the field for an answer of one's own beside it, found from either. Oh My
 * Pi names the field `<group>__other`, with more underscores where its form has one of that name;
 * Ghost's driver calls it "Other answer" and puts the choice that stands for it, "Other", there.
 */
export function ownAnswer(fields: readonly UiField[], id: string) {
  for (const group of fields) {
    if (group.kind.type !== "choice") continue;
    const own = fields.find(
      (field) =>
        field.kind.type === "text" &&
        field.label === "Other answer" &&
        field.id.startsWith(`${group.id}__other`) &&
        /^_*$/.test(field.id.slice(group.id.length + "__other".length)),
    );
    const other = group.kind.options.findIndex((label) => label.toLowerCase() === "other");
    if (own !== undefined && other !== -1 && (id === group.id || id === own.id))
      return { group, own, other };
  }
  return null;
}

/**
 * The form once the person changed one field of it. Words written as an answer of one's own choose
 * "Other": where the agent made a choice for a start both would be sent, and one of them lost. Once
 * "Other" is not chosen any more none are left there. Once they are gone it is not chosen either,
 * unless the person chose it: what they or the agent had chosen until then stands again.
 */
export function changeField(
  fields: readonly UiField[],
  drafts: FormDrafts,
  id: string,
  draft: FieldDraft,
): Map<string, FieldDraft> {
  const changed = new Map(drafts).set(id, draft);
  const pair = ownAnswer(fields, id);
  if (pair === null) return changed;
  const { group, own, other } = pair;
  const chosen = changed.get(group.id);
  if (chosen?.kind !== "choices") return changed;
  const stands = chosen.selected.includes(other);
  if (id === group.id) {
    if (!stands) return changed.set(own.id, { kind: "text", text: "" });
    // The words still hold it there, beside what else is chosen now.
    const last = drafts.get(id);
    if (last?.kind !== "choices" || last.before === undefined) return changed;
    return changed.set(id, { ...chosen, before: chosen.selected.filter((at) => at !== other) });
  }
  const written = draft.kind === "text" && draft.text.trim() !== "";
  if (written && !stands)
    return changed.set(group.id, { ...pickChoice(group, chosen, other), before: chosen.selected });
  if (!written && stands && chosen.before !== undefined)
    return changed.set(group.id, { kind: "choices", selected: chosen.before });
  return changed;
}
