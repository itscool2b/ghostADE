import type { PermissionRequest, ToolKind, Value } from "../../bindings";
import { changeParts, diffLines, numberLines } from "../diff";
import { leading } from "./toolWords";

/**
 * What a request says, and everything it would act on (docs/design/visual-language.md). A person
 * allows what they read, so what they read is what will be done: no mark leaves a command, nothing
 * is cut without saying how much there is, and a character nobody would see is written out. The
 * desktop and the phone's page read it here; the iPhone app has the same in Swift.
 */

/** A stretch of a request's title: words, or the code its agent wrote between backticks. */
export interface TitlePart {
  readonly text: string;
  readonly code: boolean;
}

/** One thing a request holds, by the name its agent gives it. */
export interface AskedRow {
  readonly key: string;
  readonly text: string;
  /** The words of the button that opens a long text; `null` for one that shows whole. */
  readonly more: string | null;
  /** The title says it already, character for character. */
  readonly said: boolean;
  /** Its lines are a change's: `+`, `-`, a space or `⋯` stands before each. */
  readonly change: boolean;
}

export interface Asked {
  readonly title: readonly TitlePart[];
  readonly rows: readonly AskedRow[];
  /** The input's size in bytes, where only its beginning came along. */
  readonly cut: number | null;
}

type Asks = Pick<PermissionRequest, "title" | "kind" | "raw_input" | "content">;

/** A longer text stands folded: at twelve lines, or at about as much in one line. */
const LINES = 12;
const CHARS = 1000;
/** A title longer than this is no title: the row below it holds the command. */
const TITLE_CHARS = 240;
/** More inputs than this are set out as the one text they came in. */
const ROWS = 12;

/**
 * Emoji are built with characters nobody sees, and so are words in Arabic and in India's scripts.
 * One of them to a sign that is seen: with any number of them a whole text could hide behind one.
 */
const EMOJI =
  "\\p{Extended_Pictographic}[\\ufe0e\\ufe0f]?(?:\\p{Emoji_Modifier}[\\ufe0e\\ufe0f]?)*";
const JOINING = "[\\u0600-\\u061b\\u061d-\\u06ff\\u0750-\\u077f\\u0870-\\u0dff]";
/** What draws nothing, or turns the letters after it around; the other branches stay as they are. */
const UNSEEN = new RegExp(
  [
    `${EMOJI}(?:\\u200d${EMOJI})*`,
    "[0-9#*]\\ufe0f\\u20e3",
    `${JOINING}[\\u200c\\u200d](?=${JOINING})`,
    "\\r\\n",
    "([\\p{Default_Ignorable_Code_Point}\\p{Cc}\\p{Zl}\\p{Zp}\\u2800\\ufff9-\\ufffb])",
  ].join("|"),
  "gu",
);

/**
 * A text with every character that would go unseen written as its number: `<U+202E>` turns what
 * follows it around, so `cat \u202Etxt.sh` would read as another file. Line breaks and tabs stay.
 */
export function seen(text: string): string {
  return text.replace(UNSEEN, (match: string, hidden: string | undefined) => {
    if (match === "\r\n") return "\n";
    if (hidden === undefined || hidden === "\n" || hidden === "\t") return match;
    return `<U+${(hidden.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}>`;
  });
}

/** What one pair of backticks holds, where it holds all of a text; one of the text's own is `\``. */
const PAIR = /^`((?:\\`|[^`])+)`$/;
const unescaped = (text: string): string => text.replaceAll("\\`", "`");

/** Work that only names a file or a pattern. Anything else may run what its title says. */
const NAMING: ReadonlySet<ToolKind> = new Set([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "fetch",
  "think",
  "switch_mode",
]);

/**
 * A sentence that names things between backticks ("Move `a.ts` to `b.ts`"), as its words and its
 * code; `null` when a mark in it could mean anything else, and then every one of them stays.
 */
function naming(words: string): TitlePart[] | null {
  if (!/^\p{Lu}\p{Ll}*\s/u.test(words)) return null;
  const pieces = words.split(/(`(?:\\`|[^`])+`)/);
  const parts: TitlePart[] = [];
  for (const [at, piece] of pieces.entries()) {
    if (at % 2 === 0) {
      if (piece.includes("`")) return null;
      if (piece !== "") parts.push({ text: seen(piece), code: false });
      continue;
    }
    const code = unescaped(piece.slice(1, -1));
    const before = pieces[at - 1] ?? "";
    const after = pieces[at + 1] ?? "";
    const opens = before === "" ? at === 1 : /[\s([{"'“‘«]$/u.test(before);
    const closes = after === "" ? at === pieces.length - 2 : /^[\s)\]}"'”’».,;:!?…]/u.test(after);
    if (!opens || !closes || code !== code.trim()) return null;
    parts.push({ text: seen(code), code: true });
  }
  return parts;
}

/**
 * A request's title, character for character. Its agent's backticks say where a command begins and
 * ends, and are left out only where they can mean nothing else: one pair around everything after
 * the verb. A command holds backticks of its own (`` rm -rf `pwd` `` is not `rm -rf pwd`), so any
 * other title of something to be run keeps every one of them.
 */
function titleParts({ title, kind }: Asks, command: string | null): readonly TitlePart[] {
  const words = title.trim();
  const whole = command?.trim();
  if (words !== "" && whole?.startsWith(words.replace(/\s*…$/, "")))
    // The command itself, or only its beginning: then the row below says all of it.
    return words !== whole || words.includes("\n") || words.length > TITLE_CHARS
      ? [{ text: "Run this command", code: false }]
      : [{ text: seen(words), code: true }];
  const { rest } = leading(words);
  const held = PAIR.exec(rest)?.[1];
  if (held?.trim()) {
    const code = { text: seen(held === command ? held : unescaped(held)), code: true };
    const before = words.slice(0, words.length - rest.length);
    return before === "" ? [code] : [{ text: seen(before), code: false }, code];
  }
  const named = command === null && kind !== null && NAMING.has(kind) ? naming(words) : null;
  return named ?? [{ text: seen(words), code: false }];
}

function askedRow(
  key: string,
  text: string,
  title: ReadonlySet<string> = new Set(),
  change = false,
): AskedRow {
  const words = seen(text);
  const lines = words.trimEnd().split("\n").length;
  const more =
    lines > LINES
      ? `Show all ${lines.toLocaleString()} lines`
      : words.length > CHARS
        ? `Show all ${words.length.toLocaleString()} characters`
        : null;
  return { key: seen(key), text: words, more, said: title.has(words.trim()), change };
}

/** Beside a command: what its agent files the request under, and the answers drawn as buttons. */
const FILED =
  /^(?:(?:thread|turn|item|call|request|session|approval)_?id|uuid|startedAtMs|availableDecisions|commandActions|proposedExecpolicyAmendment)$/i;
/** An edit's texts, where the request also carries the change they make. */
const IN_THE_CHANGE = /^(?:old_string|new_string|old_text|new_text|content|edits)$/;

const written = (value: Value): string => {
  if (typeof value === "string") return value === "" ? '""' : value;
  const line = JSON.stringify(value);
  return line.length > TITLE_CHARS ? JSON.stringify(value, null, 2) : line;
};

/**
 * An input too long to travel comes as its beginning, under three names of Ghost's own
 * (crates/ghost-core/src/session/normalize.rs). With another beside them it is the agent's own
 * input, and nothing of it may hide behind the mark.
 */
function beginning(held: { readonly [key in string]?: Value }) {
  const { _auracode_truncated: mark, preview, bytes, ...own } = held;
  return mark === true &&
    typeof preview === "string" &&
    typeof bytes === "number" &&
    Object.keys(own).length === 0
    ? { preview, bytes }
    : null;
}

/** What a request says it would do, and its whole input by the agent's own names, a command first. */
export function asked(request: Asks): Asked {
  const { raw_input: input, content } = request;
  const held = input !== null && typeof input === "object" && !Array.isArray(input) ? input : null;
  const command = typeof held?.command === "string" ? held.command : null;
  const title = titleParts(request, command);
  if (input === null) return { title, rows: [], cut: null };
  if (held === null) return { title, rows: [askedRow("input", written(input))], cut: null };
  const cut = beginning(held);
  if (cut !== null) return { title, rows: [askedRow("input", `${cut.preview}…`)], cut: cut.bytes };
  const saying = new Set([
    title.map((part) => part.text).join(""),
    ...title.flatMap((part) => (part.code ? [part.text] : [])),
  ]);
  // What the agent says beside its input, and the file it would change, stand below the rows.
  const beside = new Set(
    content.flatMap((entry) =>
      entry.type === "text" ? [entry.text.trim()] : entry.type === "diff" ? [entry.path] : [],
    ),
  );
  const changes = content.some((entry) => entry.type === "diff");
  const runs = "command" in held;
  const entries = Object.entries(held)
    .filter(([key, value]) => {
      if (value === null) return false;
      if (key === "command") return true;
      if (runs && FILED.test(key)) return false;
      if (changes && IN_THE_CHANGE.test(key)) return false;
      return !(beside.has(written(value).trim()) || beside.has(`${key}: ${written(value)}`));
    })
    .sort(([a], [b]) => Number(b === "command") - Number(a === "command"));
  const rows =
    entries.length > ROWS
      ? [askedRow("input", JSON.stringify(Object.fromEntries(entries), null, 2))]
      : entries.map(([key, value]) => askedRow(key, written(value), saying));
  return { title, rows, cut: null };
}

/** A change as its lines, each behind its sign, with three around it. */
function changed(before: string | null, after: string): string {
  const { lines, truncated } = diffLines(before, after);
  const rows = numberLines(lines);
  const out = changeParts(rows, 3).flatMap((part) =>
    part.kind === "fold"
      ? [`⋯ ${part.to - part.from} lines as they are`]
      : rows
          .slice(part.from, part.to)
          .map(({ op, text }) => `${op === "add" ? "+" : op === "remove" ? "-" : " "} ${text}`),
  );
  return [...out, ...(truncated ? ["⋯ and more than can be shown here"] : [])].join("\n");
}

/** What the agent sent along to be read, for a page that draws no cards of its own for it. */
export function askedContent(request: Asks): readonly AskedRow[] {
  const saying = new Set([seen(request.title.trim())]);
  return request.content.flatMap((entry) => {
    const end = entry.truncated
      ? `\n⋯ cut here, ${entry.truncated.total_bytes.toLocaleString()} bytes in all`
      : "";
    if (entry.type === "diff")
      return [askedRow(entry.path, changed(entry.old_text, entry.new_text) + end, undefined, true)];
    const text = entry.type === "text" ? entry.text : entry.output;
    return text.trim() ? [askedRow("note", text + end, saying)] : [];
  });
}
