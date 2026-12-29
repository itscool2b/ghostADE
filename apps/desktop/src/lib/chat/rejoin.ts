import type { HistoryPage } from "../../bindings";
import { keep } from "../same";
import type { Entry, EventEntry, Transcript } from "./transcript";

/**
 * A chat that joins again (its session ended, or frames were lost) is answered with its newest
 * page, as at its first opening. What is on screen is mostly that same page, and often more: pages
 * the person loaded, a turn as it ran. So the page only adds what is new, and nothing else moves.
 *
 * | The page | What is shown |
 * |---|---|
 * | holds the last saved event the chat has, and no turn has ended that it saw running | what is there, and the page's events after that one |
 * | holds, from its start, the turn that ran when the chat last heard of it and has ended since | what lies before that turn, and the page from the turn's start on: an ended turn's rows are merged, so its last pieces are nowhere on their own |
 * | anything else: more was written than fits a page, rows are missing or unreadable, or the last event is another one | the page alone |
 *
 * Events are compared by their number and by what they say. A session that starts anew counts on
 * from the last saved row, so the numbers of events that are never saved are given out twice.
 */
export interface Rejoined {
  /** Every entry from now on, oldest first. */
  readonly entries: readonly Entry[];
  /** What is on screen stands and only these are new to it. `null`: `entries` make it anew. */
  readonly added: readonly Entry[] | null;
  /** What was loaded before the page stays, and the history goes on where it did. */
  readonly older: boolean;
}

export function pageEntries(page: HistoryPage): EventEntry[] {
  return page.items.map((item) => ({ seq: item.seq, turnId: item.turn_id, event: item.event }));
}

/**
 * `held`: the entries the chat has, `open`: the turn still running at their end, `stillOpen`: the
 * one that runs now.
 */
export function rejoin(
  held: readonly Entry[],
  open: string | null,
  page: HistoryPage,
  stillOpen: string | null,
): Rejoined {
  const fresh = pageEntries(page);
  if (page.unsaved_from !== null)
    return {
      entries: [...fresh, { seq: page.unsaved_from, gap: true }],
      added: null,
      older: false,
    };
  const alone: Rejoined = { entries: fresh, added: null, older: false };
  // Where a row is missing, or could not be read, only the page itself can say.
  if (page.skipped > 0 || held.some((entry) => "gap" in entry)) return alone;
  if (open !== null && open !== stillOpen) {
    const start = startOf(held, open);
    const from = startOf(fresh, open);
    if (start < 0 || from < 0) return alone;
    return { entries: [...held.slice(0, start), ...fresh.slice(from)], added: null, older: true };
  }
  const last = held.findLast(isSaved);
  if (last === undefined) return alone;
  const at = fresh.findIndex((entry) => entry.seq === last.seq);
  const there = fresh[at];
  if (there === undefined || keep(last.event, there.event) !== last.event) return alone;
  const added = fresh.slice(at + 1);
  return { entries: added.length === 0 ? held : [...held, ...added], added, older: true };
}

/** Where a turn's start is among the entries, or -1. */
function startOf(entries: readonly Entry[], turnId: string): number {
  return entries.findLastIndex(
    (entry) =>
      "event" in entry && entry.event.type === "turn_started" && entry.event.turn_id === turnId,
  );
}

/** Whether an entry is a row of the chat's history for sure (`GhostEvent::is_stored`). */
function isSaved(entry: Entry): entry is EventEntry {
  if ("gap" in entry) return false;
  switch (entry.event.type) {
    case "session_updated":
    case "prompt_lifecycle":
    case "limits_updated":
    // Saved inside a turn only, and a live frame does not say whether it was.
    case "usage_updated":
      return false;
    case "tool_update":
      return !entry.event.partial;
    default:
      return true;
  }
}

/**
 * `next`, with every part that says what it said in `before` taken from there: a turn that comes
 * back the same is not drawn again.
 */
export function reuseTranscript(before: Transcript, next: Transcript): Transcript {
  if (before === next) return before;
  const known = new Map(before.segments.map((segment) => [segment.key, segment]));
  const segments = next.segments.map((segment) => {
    const was = known.get(segment.key);
    return was === undefined ? segment : keep(was, segment);
  });
  const items = reuseEach(before.items, next.items);
  const tasks = reuseEach(before.tasks, next.tasks);
  const same =
    items === before.items &&
    tasks === before.tasks &&
    segments.length === before.segments.length &&
    segments.every((segment, index) => segment === before.segments[index]);
  return same ? before : { segments, items, tasks };
}

function reuseEach<V>(
  before: ReadonlyMap<string, V>,
  next: ReadonlyMap<string, V>,
): ReadonlyMap<string, V> {
  if (before === next) return before;
  let same = before.size === next.size;
  const reused = new Map<string, V>();
  for (const [key, value] of next) {
    const was = before.get(key);
    const kept = was === undefined ? value : keep(was, value);
    if (kept !== was) same = false;
    reused.set(key, kept);
  }
  return same ? before : reused;
}
