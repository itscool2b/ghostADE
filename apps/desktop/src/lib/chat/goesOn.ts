import type { GoesOn, SessionStatus } from "../../bindings";

/**
 * When a chat goes on by itself after its usage limit, in words and in the person's own clock. The
 * core decides the time (`SessionInfo.goes_on`, `ChatSummary.goes_on_at`).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar days from one time to another: 0 on the same day, 1 for tomorrow. */
function daysApart(from: number, to: number): number {
  const midnight = (time: number) => {
    const day = new Date(time);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  };
  // Rounded: a day the clocks change has 23 or 25 hours.
  return Math.round((midnight(to) - midnight(from)) / DAY_MS);
}

/** "at 5:32 PM", "tomorrow at 9:02 AM", "Tuesday at 2:05 PM", "January 12 at 2:05 PM". */
export function atTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = daysApart(now, at);
  if (days <= 0) return `at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  // A week ahead, the day's name would mean today's.
  const day =
    days < 7
      ? date.toLocaleDateString([], { weekday: "long" })
      : date.toLocaleDateString([], { month: "long", day: "numeric" });
  return `${day} at ${time}`;
}

/** A row's words for a chat that goes on by itself: "Goes on at 5:32 PM". */
export function goesOnWords(at: number, now = Date.now()): string {
  return at > now ? `Goes on ${atTime(at, now)}` : "Goes on in a moment";
}

/** Where a chat that a usage limit stopped stands. */
export type LimitStanding =
  /** Nothing the limit stopped waits any more. */
  | { readonly state: "nothing" }
  /** The agent did not say when the limit ends. */
  | { readonly state: "unknown" }
  /** The limit ends at `at`: the person may ask that the chat goes on by itself then. */
  | { readonly state: "offered"; readonly at: number }
  /** The chat goes on by itself at `at`. */
  | { readonly state: "planned"; readonly at: number }
  /** The limit is over: the chat can go on now. */
  | { readonly state: "over" }
  /** What was held is on its way to the agent. */
  | { readonly state: "going" }
  /** What was held was to go, and the agent did not start. */
  | { readonly state: "failed" };

export function limitStanding(
  chat: {
    readonly goesOn: GoesOn | null;
    /** The reset the agent named with the limit. */
    readonly resetsAt: number | null;
    /** What waits in the queue is held. */
    readonly held: boolean;
    readonly queued: boolean;
    readonly status: SessionStatus;
  },
  now = Date.now(),
): LimitStanding {
  if (!chat.queued) return { state: "nothing" };
  if (!chat.held) {
    if (chat.status === "failed") return { state: "failed" };
    return chat.status === "starting" || chat.status === "ready"
      ? { state: "going" }
      : { state: "nothing" };
  }
  if (chat.goesOn === null) return { state: chat.resetsAt === null ? "unknown" : "nothing" };
  const { at, planned } = chat.goesOn;
  if (planned) return { state: "planned", at };
  return at > now ? { state: "offered", at } : { state: "over" };
}
