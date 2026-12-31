import type { ReactNode } from "react";
import type { RenderedItem, RenderedSegment } from "../../lib/chat/transcript";
import { changedFiles, workedLabel, workFold } from "../../lib/chat/workFold";
import { formatDuration } from "../../lib/format";
import type { DisclosureChoices } from "./DisclosureMemory";
import { ToolGroup } from "./ToolGroup";
import { type TurnActions, TurnView } from "./TurnView";
import type { TranscriptRow } from "./VirtualRows";
import { ChangedFiles, WorkedFor } from "./WorkedFor";
import type { LiveTail } from "./WorkingLine";

/** Which way each disclosure glides that the reader toggled just now, by its row. */
export type Glides = ReadonlyMap<string, "open" | "close">;

/**
 * So many rows of a fold or a stretch glide, about a tall window of them. They begin and end with no
 * height, so a thousand would all be in view, and drawn, at once; the rest are there or gone with
 * the press.
 */
const GLIDING_ROWS = 40;

type RenderedTool = Extract<RenderedItem, { kind: "tool" }>;
type RenderedThought = Extract<RenderedItem, { kind: "thought" }>;
/** What a stretch of work holds: the agent's calls and its reasoning between them. */
type WorkItem = RenderedTool | RenderedThought;

/** What a reader opens and closes in a turn. Both stay the same functions for good. */
export interface Toggles {
  readonly fold: (segmentKey: string, rowKey: string, open: boolean) => void;
  readonly group: (rowKey: string, phase: string, open: boolean) => void;
}

/** What the rows of one turn are made of, all of it: the same gives the same rows. */
export interface TurnInput {
  readonly segment: RenderedSegment;
  readonly check?: ReactNode;
  /** The agent that ran it, after the chat changed to another too. */
  readonly agentId: string;
  readonly agentName: string;
  /** It runs just now: its message is not edited meanwhile. */
  readonly active: boolean;
  /** The session has a process (tools still running may finish). */
  readonly live: boolean;
  readonly actions: TurnActions;
  /** The requests that stand in the message box's place instead. */
  readonly docked: ReadonlySet<string> | undefined;
  /** The work of a finished turn shows under its "Worked for" row. */
  readonly unfolded: boolean;
  readonly keepStepsOpen: boolean;
  readonly groups: DisclosureChoices;
  /** Of its own rows only, as the next. */
  readonly glides: Glides;
  readonly focusedKey: string | null;
  /** What its tail row says while it runs. */
  readonly tail: LiveTail | undefined;
  /** A status line stood where its tail row comes: the words change, and nothing fades. */
  readonly stood: boolean;
  readonly toggles: Toggles;
}

export interface TurnRows {
  readonly rows: readonly TranscriptRow[];
  /** The stretch of work with the focus in it, which stays open under it. */
  readonly focused: { readonly key: string; readonly phase: string } | null;
}

/** The key of a turn's row: which turn it is of, then which of its rows. */
const rowKey = (segment: RenderedSegment, ...parts: readonly string[]): string =>
  JSON.stringify([segment.key, ...parts]);

/** Whether a row with this key is of this turn. */
export const isOfTurn = (key: string, segment: RenderedSegment): boolean =>
  key.startsWith(`${JSON.stringify([segment.key]).slice(0, -1)},`);

/** About how tall words are: a line for every so many letters. */
const wordsHeight = (text: string, letters: number): number =>
  24 * Math.max(1, Math.ceil(text.length / letters));
/** A prompt in its bubble, which folds a long one. */
export const promptHeight = (text: string): number => Math.min(292, 32 + wordsHeight(text, 75));

/**
 * What each kind of row usually measures, so the rows below hold still while it is measured, and as
 * many are drawn at once as the view has room for.
 */
function estimateOf(item: RenderedItem, grouped: boolean): number {
  switch (item.kind) {
    case "user":
      return promptHeight(item.text);
    case "message":
      return wordsHeight(item.text, 100);
    case "tool":
    case "thought":
      return grouped ? 24 : 28;
    case "permission":
      // An answered one is a line; a plan stays the card it was.
      return item.resolution === null || item.request.kind === "switch_mode" ? 124 : 28;
    case "question":
      return item.resolution === null || item.request.prompt.type === "notify" ? 124 : 28;
    case "error":
      return 144;
    case "notice":
    case "gap":
      return 24;
  }
}

const merged = new WeakMap<
  WorkItem,
  { readonly work: readonly WorkItem[]; readonly thought: RenderedThought }
>();

/**
 * Reasoning with no call in it, as its one row: "Thought for" the whole of it, opening to every
 * part in order. A single piece is itself. The same pieces give the same row.
 */
function mergeThoughts(work: readonly WorkItem[]): RenderedThought | undefined {
  const thoughts = work.filter((entry): entry is RenderedThought => entry.kind === "thought");
  const first = thoughts[0];
  if (first === undefined || thoughts.length === 1) return undefined;
  const known = merged.get(first);
  if (known?.work.length === work.length && known.work.every((entry, at) => entry === work[at]))
    return known.thought;
  const timed = thoughts.flatMap((thought) =>
    thought.durationMs === null ? [] : [thought.durationMs],
  );
  const thought: RenderedThought = {
    ...first,
    text: thoughts
      .map((thought) => thought.text.trim())
      .filter((text, index, all) => text !== "" && text !== all[index - 1])
      .join("\n\n"),
    completed: thoughts.every((thought) => thought.completed),
    durationMs: timed.length > 0 ? timed.reduce((sum, ms) => sum + ms, 0) : null,
    thinking: thoughts.some((thought) => thought.thinking),
  };
  merged.set(first, { work, thought });
  return thought;
}

/**
 * The rows one turn is drawn as: its prompt, then the agent's text and its stretches of work, each
 * stretch one disclosure however many calls it made, then one tail row: the working line while the
 * turn runs, its footer once it ends, in the same place, so ending a turn moves nothing.
 */
export function turnRows({
  segment,
  check,
  agentId,
  agentName,
  active,
  live,
  actions,
  docked,
  unfolded,
  keepStepsOpen,
  groups,
  glides,
  focusedKey,
  tail,
  stood,
  toggles,
}: TurnInput): TurnRows {
  const rows: TranscriptRow[] = [];
  let focused: TurnRows["focused"] = null;
  let prompt: TranscriptRow["prompt"];
  // A finished turn's work folds under one "Worked for" row above its final answer.
  const fold = workFold(segment);
  const foldOpen = fold !== null && unfolded;
  const foldKey = rowKey(segment, "work");
  const foldMoving = glides.get(foldKey);
  /** Where its rows begin while they glide. */
  let folded = -1;
  const addItem = (
    index: number,
    item: RenderedItem,
    inGroup?: { readonly bare: boolean; readonly reveal?: "open" | "close" },
    merged?: RenderedItem,
  ) =>
    rows.push({
      key: rowKey(segment, item.key),
      estimate: estimateOf(item, inGroup !== undefined),
      prompt,
      reveal: inGroup?.reveal,
      // The person's own message appears at once; the agent's output fades in.
      arrive: item.kind !== "user",
      retain:
        (item.kind === "question" || item.kind === "permission") &&
        item.resolution === null &&
        actions.requests.get(item.request.request_id)?.gone !== true &&
        (item.kind !== "question" || item.request.prompt.type !== "notify"),
      content: (
        <TurnView
          segment={segment}
          part={index}
          actions={actions}
          agentId={agentId}
          agentName={agentName}
          active={active}
          live={live}
          suppressByline={inGroup !== undefined}
          bareTool={inGroup?.bare === true}
          merged={merged}
        />
      ),
    });
  for (let index = 0; index < segment.items.length; index++) {
    const item = segment.items[index];
    if (!item) continue;
    if (fold !== null && index === fold.from) {
      rows.push({
        key: foldKey,
        estimate: 32,
        prompt,
        content: (
          <WorkedFor
            label={workedLabel(fold.steps, segment.end?.durationMs ?? null, formatDuration)}
            open={foldOpen}
            agentName={agentName}
            onToggle={() => toggles.fold(segment.key, foldKey, !foldOpen)}
          />
        ),
      });
      // Closing, its rows stay a moment to glide their height away.
      if (!foldOpen && foldMoving !== "close") {
        index = fold.to - 1;
        continue;
      }
      folded = rows.length;
    }
    if (folded >= 0 && index === fold?.to) {
      const inside = rows.splice(folded);
      for (const [at, row] of inside.entries())
        if (at < GLIDING_ROWS) rows.push(foldMoving ? { ...row, reveal: foldMoving } : row);
        else if (foldOpen) rows.push(row);
    }
    if (
      (item.kind === "permission" || item.kind === "question") &&
      docked?.has(item.request.request_id)
    )
      continue;
    if (item.kind === "user")
      prompt = {
        key: rowKey(segment, item.key),
        text: item.text,
        media: item.steering
          ? { type: "steering", message_id: item.key.slice("user:".length) }
          : segment.turnId
            ? { type: "turn", turn_id: segment.turnId }
            : undefined,
      };
    // Repeated status notices can arrive with every poll. Keep one copy of an identical
    // consecutive update. Warnings, errors, requests and messages each keep their own row.
    if (item.kind === "notice" && item.level === "info") {
      const previous = segment.items[index - 1];
      if (
        previous?.kind === "notice" &&
        previous.level === item.level &&
        previous.message === item.message
      )
        continue;
    }
    if (item.kind !== "tool" && item.kind !== "thought") {
      addItem(index, item);
      continue;
    }
    // A stretch of work: every call and every piece of reasoning until the agent's next text,
    // card or notice. Reasoning has no row of its own among the calls (owner, 23 November 2026:
    // the "Thought" rows between them were clutter); an opened stretch lists it in its place.
    const work: WorkItem[] = [];
    for (let next = index; next < segment.items.length; next++) {
      const candidate = segment.items[next];
      if (candidate?.kind !== "tool" && candidate?.kind !== "thought") break;
      work.push(candidate);
    }
    const tools = work.filter((entry): entry is RenderedTool => entry.kind === "tool");
    if (tools.length === 0) {
      // Reasoning alone. While the running turn may still add a call to it, the working line
      // speaks for it; once anything else follows, or the turn ends, it is one "Thought" row.
      const trailing = tail !== undefined && index + work.length >= segment.items.length;
      if (!trailing) addItem(index, item, undefined, mergeThoughts(work));
      index += work.length - 1;
      continue;
    }
    // Keyed by its first call or reasoning, so a stretch keeps its row (and its disclosure) as
    // calls join.
    const key = rowKey(segment, "tool-group", item.key);
    const failed = tools.some((tool) => tool.display === "failed");
    const phase = failed
      ? "failed"
      : tools.some((tool) => tool.display === "pending" || tool.display === "in_progress")
        ? "running"
        : "settled";
    const choice = groups.get(key);
    const ownsFocus =
      focusedKey !== null && work.some((entry) => rowKey(segment, entry.key) === focusedKey);
    if (ownsFocus) focused = { key, phase };
    // A failing command can return pages of output. Its header shows the reason immediately.
    // Never move the remaining work off screen as a side effect of a status change.
    const expanded = ownsFocus || (choice?.open ?? (failed && keepStepsOpen));
    const moving = glides.get(key);
    rows.push({
      key,
      estimate: 28,
      prompt,
      content: (
        <ToolGroup
          tools={tools}
          expanded={expanded}
          agentName={agentName}
          byline={
            !segment.partial &&
            index === segment.items.findIndex((candidate) => candidate.kind !== "user")
          }
          onToggle={() => toggles.group(key, phase, !expanded)}
        />
      ),
    });
    // Closing, the calls stay a moment to glide their height away. Opened, reasoning shows where
    // it has words to read; the reasoning being thought now is the working line's.
    if (expanded || moving === "close")
      work.forEach((entry, offset) => {
        if (entry.kind === "thought" && (entry.thinking || entry.text.trim() === "")) return;
        const glides = offset < GLIDING_ROWS;
        if (!expanded && !glides) return;
        addItem(index + offset, entry, {
          bare: entry.kind === "tool" && tools.length === 1,
          reveal: glides ? moving : undefined,
        });
      });
    index += work.length - 1;
  }
  // What the turn changed, under its answer, so a folded turn still says what it did.
  const changed = segment.end !== null ? changedFiles(segment) : [];
  if (changed.length > 0)
    rows.push({
      key: rowKey(segment, "changed"),
      estimate: 36,
      prompt,
      content: <ChangedFiles files={changed} onReview={actions.onOpenChanges} />,
    });
  if (segment.end !== null && check)
    rows.push({
      key: rowKey(segment, "checks"),
      estimate: 28,
      prompt,
      content: check,
    });
  if (segment.end !== null || (segment.plan?.length ?? 0) > 0 || tail !== undefined)
    rows.push({
      key: rowKey(segment, "footer"),
      estimate: 44,
      prompt,
      // The working line takes over from the status line: the words change, and nothing fades.
      arrive: !stood,
      content: (
        <TurnView
          segment={segment}
          part="footer"
          actions={actions}
          agentId={agentId}
          agentName={agentName}
          tail={tail}
        />
      ),
    });
  return { rows, focused };
}

/**
 * `turnRows` that gives a turn the rows it had while all they are made of is the same. A chat grows
 * at its end: with every piece of an answer the finished turns, hundreds of them, are only asked
 * whether they are the same, and React leaves alone what is the same element.
 */
export function turnRowsCache(): (input: TurnInput) => TurnRows {
  const kept = new WeakMap<RenderedSegment, readonly [TurnInput, TurnRows]>();
  return (input) => {
    const known = kept.get(input.segment);
    if (known !== undefined && sameInput(known[0], input)) return known[1];
    const made = turnRows(input);
    kept.set(input.segment, [input, made]);
    return made;
  };
}

const sameInput = (a: TurnInput, b: TurnInput): boolean =>
  (Object.keys(b) as (keyof TurnInput)[]).every((name) => a[name] === b[name]);
