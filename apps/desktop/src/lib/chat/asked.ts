import type { PermissionRequest, ToolContent, ToolKind, UiPrompt, Value } from "../../bindings";
import { changeParts, diffLines, numberLines, unseenChange } from "../diff";
import { leading } from "./toolWords";

/**
 * What a request says, and everything it would act on (docs/design/visual-language.md). A person
 * allows what they read, so what they read is what will be done: no mark leaves a command, nothing
 * is cut without saying how much there is, a character nobody would see is written out, and a value
 * stays away only where what stands beside it says it in full. The desktop and the phone's page read
 * it here; the iPhone app has the same in Swift, and a bot and a notification in Rust
 * (crates/ghost-remote/src/command.rs).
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

type Asks = Pick<PermissionRequest, "title" | "kind" | "raw_input" | "content"> &
  Partial<Pick<PermissionRequest, "locations">>;
type Held = { readonly [key in string]?: Value };

/** A longer text stands folded: at twelve lines, or at about as much in one line. */
const LINES = 12;
const CHARS = 1000;
/** A command longer than about a line is no title: the row below it holds it. */
const COMMAND_CHARS = 80;
/** A value that is no text stands on one line up to here, and set out over several beyond. */
const LINE_CHARS = 240;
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
  const below = [{ text: "Run this command", code: false }];
  const long = (text: string) => text.includes("\n") || text.length > COMMAND_CHARS;
  if (words !== "" && whole?.startsWith(words.replace(/\s*…$/, "")))
    // The command itself, or only its beginning: then the row below says all of it.
    return words !== whole || long(words) ? below : [{ text: seen(words), code: true }];
  const { rest } = leading(words);
  const held = PAIR.exec(rest)?.[1];
  if (held?.trim()) {
    const text = held === command ? held : unescaped(held);
    const before = words.slice(0, words.length - rest.length);
    if (text === command && long(text) && ["", "Run"].includes(before.trim())) return below;
    const code = { text: seen(text), code: true };
    return before === "" ? [code] : [{ text: seen(before), code: false }, code];
  }
  const named = command === null && kind !== null && NAMING.has(kind) ? naming(words) : null;
  return named ?? [{ text: seen(words), code: false }];
}

function askedRow(
  key: string,
  text: string,
  said: (text: string) => boolean = () => false,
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
  return { key: seen(key), text: words, more, said: said(words.trim()), change };
}

/** A name without its underscores and in lower case: `file_path` and `filePath` are one. */
const plain = (name: string): string => name.replaceAll("_", "").toLowerCase();

/** How agents name the file they would edit, and its texts, as {@link plain} writes them. */
const FILE: ReadonlySet<string> = new Set([
  "path",
  "file",
  "filename",
  "filepath",
  "notebookpath",
  "abspath",
  "absolutepath",
  "targetfile",
]);
const OLD: ReadonlySet<string> = new Set(["oldstring", "oldtext", "oldstr"]);
const NEW: ReadonlySet<string> = new Set(["newstring", "newtext", "newstr"]);
/** How they name their own words for a command, which they title its request with too. */
const WORDS: ReadonlySet<string> = new Set([
  "description",
  "explanation",
  "reason",
  "justification",
  "title",
  "summary",
]);
/**
 * Names that say no more than that the thing is meant, so a title that has it has all of it.
 * Another could turn that round: `keep` under "Delete `a.txt`".
 */
const NAMES: ReadonlySet<string> = new Set([
  ...FILE,
  "url",
  "uri",
  "query",
  "pattern",
  "glob",
  "prompt",
  "skill",
]);

/** Whether `old` replaced by `next`, once or everywhere, is what makes a text another. */
function makes(before: string, after: string, old: string, next: string): boolean {
  if (old === "") return before === "" && after === next;
  return (
    before.includes(old) &&
    [before.replace(old, () => next), before.replaceAll(old, () => next)].includes(after)
  );
}

/** The texts of an input by their names, and the two of them that make an edit. */
function textsOf(held: Held) {
  const texts = Object.entries(held).flatMap(([name, value]) =>
    typeof value === "string" ? [{ name, value, called: plain(name) }] : [],
  );
  const old = texts.find(({ called }) => OLD.has(called));
  const next = texts.find(({ called }) => NEW.has(called));
  return { texts, old, next };
}

/**
 * The names of an input whose values a change below it says in full: its file, the whole text it
 * leaves there, and the two that make it. A change too long to travel comes without its texts and
 * says neither of them, nor does one that shows as no change or is too long to be set out in lines.
 */
function inTheChange(held: Held, content: readonly ToolContent[]): ReadonlySet<string> {
  const { texts, old, next } = textsOf(held);
  const names = new Set<string>();
  for (const entry of content) {
    if (entry.type !== "diff") continue;
    const { path, old_text: before, new_text: after } = entry;
    for (const { name, value, called } of texts)
      if (value === path && FILE.has(called)) names.add(name);
    const { added, removed, truncated } = diffLines(before, after);
    if (entry.truncated !== null || truncated || added + removed === 0) continue;
    if (held.content === after) names.add("content");
    if (old && next && makes(before ?? "", after, old.value, next.value))
      names.add(old.name).add(next.name);
  }
  return names;
}

/**
 * What nobody sees in the two texts of an edit that stand by their names, said in words: they read
 * the same there, and only a change below them could say how they differ.
 */
function unseenIn(
  held: Held,
  drawn: ReadonlySet<string>,
  content: readonly ToolContent[],
): AskedRow[] {
  const { old, next } = textsOf(held);
  if (!old || !next || drawn.has(old.name) || drawn.has(next.name)) return [];
  const unseen = unseenChange(old.value, next.value);
  const below = content.some(
    (entry) =>
      entry.type === "diff" &&
      entry.truncated === null &&
      unseenChange(entry.old_text, entry.new_text) !== null,
  );
  return unseen === null || below ? [] : [askedRow("note", `Only ${unseen}.`)];
}

const written = (value: Value): string => {
  if (typeof value === "string") return value === "" ? '""' : value;
  const line = JSON.stringify(value);
  return line.length > LINE_CHARS ? JSON.stringify(value, null, 2) : line;
};

/**
 * An input too long to travel comes as its beginning, under three names of Ghost's own
 * (crates/ghost-core/src/session/normalize.rs). With another beside them it is the agent's own
 * input, and nothing of it may hide behind the mark.
 */
function beginning(held: Held) {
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
  const drawn = inTheChange(held, content);
  const entries = Object.entries(held)
    .filter(([key, value]) => value !== null && !drawn.has(key))
    .sort(([a], [b]) => Number(b === "command") - Number(a === "command"));
  if (entries.length > ROWS)
    return {
      title,
      rows: [askedRow("input", JSON.stringify(Object.fromEntries(entries), null, 2))],
      cut: null,
    };
  const joined = (parts: readonly TitlePart[]) => parts.map(({ text }) => text).join("");
  const words = joined(title);
  const codes = title.filter(({ code }) => code);
  const code = codes.length === 1 ? codes[0]?.text : null;
  const verb = joined(title.filter((part) => !part.code)).trim();
  const alone = Object.values(held).filter((value) => value !== null).length === 1;
  const described = "command" in held && !(command !== null && words === seen(command.trim()));
  // A title stands for a row by the row's name, never because the two read alike: what is called
  // "true" says nothing of `dangerouslyDisableSandbox`. It says a command where it says that it is
  // run, the agent's words for one, or the only value there is: of several nobody could tell which
  // it names ("Move `a` to `b`").
  const said = (key: string) => (text: string) => {
    if (key === "command") return text === code && ["", "Run"].includes(verb);
    if (alone) return NAMES.has(plain(key)) && (text === words || text === code);
    return described && WORDS.has(plain(key)) && text === words;
  };
  const rows = entries.map(([key, value]) => askedRow(key, written(value), said(key)));
  return { title, rows: [...rows, ...unseenIn(held, drawn, content)], cut: null };
}

/**
 * How a change's lines are read. The `\r` before every line end of a Windows file is none of its
 * words, but where one line has it and another has not, the change may be nothing else.
 */
export function changedLine(before: string | null, after: string): (line: string) => string {
  const texts = [before ?? "", after].filter((text) => text !== "");
  const windows =
    texts.every((text) => text.includes("\r\n") && !/(?:^|[^\r])\n/.test(text)) &&
    new Set(texts.map((text) => text.endsWith("\n"))).size === 1;
  return (line) => seen(windows ? line.replace(/\r$/, "") : line);
}

/**
 * A change as its lines, each behind its sign, with three around it. Where nobody would see what
 * changes, words before them say it.
 */
function changed(before: string | null, after: string): string {
  const read = changedLine(before, after);
  const unseen = unseenChange(before, after);
  const { lines, added, removed, truncated } = diffLines(before, after);
  const rows = numberLines(lines);
  const parts = unseen !== null && added + removed === 0 ? [] : changeParts(rows, 3);
  const out = parts.flatMap((part) =>
    part.kind === "fold"
      ? [`⋯ ${part.to - part.from} lines as they are`]
      : rows
          .slice(part.from, part.to)
          .map(
            ({ op, text }) => `${op === "add" ? "+" : op === "remove" ? "-" : " "} ${read(text)}`,
          ),
  );
  return [
    ...(unseen === null ? [] : [`⋯ only ${unseen}`]),
    ...out,
    ...(truncated ? ["⋯ and more than can be shown here"] : []),
  ].join("\n");
}

/**
 * Whether a note that came along says nothing, or only again what stands above it: the title, or a
 * value beside its name (Codex sends `reason: …` with an input that holds the reason).
 */
export function repeated(request: Asks): (entry: ToolContent) => boolean {
  const title = seen(request.title.trim());
  const { rows } = asked(request);
  return (entry) => {
    if (entry.type === "diff" || entry.truncated !== null) return false;
    const text = seen((entry.type === "text" ? entry.text : entry.output).trim());
    return (
      ["", title].includes(text) ||
      rows.some(({ key, text: value }) => [value.trim(), `${key}: ${value.trim()}`].includes(text))
    );
  };
}

/** Whether a text names the place at `path`: all of it, and not as a part of a longer one. */
function placed(text: string, path: string): boolean {
  const words = seen(text).replaceAll("\\", "/");
  const place = seen(path).replaceAll("\\", "/");
  for (let at = words.indexOf(place); at >= 0; at = words.indexOf(place, at + 1))
    if (
      !/[\p{Alphabetic}\p{N}/_.~-]$/u.test(words.slice(0, at)) &&
      !/^[\p{Alphabetic}\p{N}/_.~-]/u.test(words.slice(at + place.length))
    )
      return true;
  return false;
}

/**
 * What the agent sent along to be read, for a page that draws no cards of its own for it: its
 * notes, a change's lines, and the places it names that nothing else does.
 */
export function askedContent(request: Asks): readonly AskedRow[] {
  const again = repeated(request);
  const rows = request.content.flatMap((entry) => {
    const bytes = entry.truncated?.total_bytes.toLocaleString();
    const cut = bytes === undefined ? [] : [`⋯ cut here, ${bytes} bytes in all`];
    const whole = (text: string) => [...(text.trim() ? [text] : []), ...cut].join("\n");
    if (entry.type === "diff") {
      const lines = whole(changed(entry.old_text, entry.new_text));
      return [askedRow(entry.path, lines, undefined, true)];
    }
    const text = whole(entry.type === "text" ? entry.text : entry.output);
    return text ? [askedRow("note", text, () => again(entry))] : [];
  });
  const above = asked(request).rows;
  for (const { path, line } of request.locations ?? []) {
    const told = [request.title, ...[...above, ...rows].flatMap(({ key, text }) => [key, text])];
    if (path !== "" && !told.some((text) => placed(text, path)))
      rows.push(askedRow("path", line === null ? path : `${path}:${line}`));
  }
  return rows;
}

/**
 * A question's first paragraph, and what follows it. Agents put a heading, an empty line and what
 * it is about (a plan, a file) into one text: the first is what is asked, the rest is read under it.
 * Empty lines around either say nothing and go.
 */
export function askedParts(words: string): readonly [string, string | null] {
  const said = words.trimEnd();
  if (said === "") return ["", null];
  const lines = said.split("\n");
  const empty = (line: string | undefined) => line?.trim() === "";
  const start = lines.findIndex((line) => !empty(line));
  const end = lines.findIndex((line, at) => at > start && empty(line));
  if (end < 0) return [lines.slice(start).join("\n"), null];
  const next = lines.findIndex((line, at) => at > end && !empty(line));
  return [lines.slice(start, end).join("\n"), lines.slice(next).join("\n")];
}

/**
 * A question as it is read, every character nobody would see written out. What its answer goes by
 * (ids, positions, a field's limits and its first value) stays as it came.
 */
export function askedPrompt(prompt: UiPrompt): UiPrompt {
  const message = seen(prompt.message);
  const maybe = (text: string | null) => (text === null ? null : seen(text));
  switch (prompt.type) {
    case "confirm":
    case "notify":
      return { ...prompt, message };
    case "select":
      return { ...prompt, message, options: prompt.options.map((option) => seen(option)) };
    case "input":
      return { ...prompt, message, placeholder: maybe(prompt.placeholder) };
    case "link":
      return { ...prompt, message, source: maybe(prompt.source) };
    case "questions":
      return {
        ...prompt,
        message,
        questions: prompt.questions.map((question) => ({
          ...question,
          header: seen(question.header),
          question: seen(question.question),
          options: question.options.map(({ label, description }) => ({
            label: seen(label),
            description: seen(description),
          })),
        })),
      };
    case "form":
      return {
        ...prompt,
        message,
        source: maybe(prompt.source),
        fields: prompt.fields.map((field) => ({
          ...field,
          label: seen(field.label),
          description: maybe(field.description),
          kind:
            field.kind.type === "choice"
              ? { ...field.kind, options: field.kind.options.map((option) => seen(option)) }
              : field.kind,
        })),
      };
  }
}
