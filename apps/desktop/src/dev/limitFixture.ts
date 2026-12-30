import type { GoesOn, QueueWait, SessionStatus, UsageLimit } from "../bindings";

/**
 * `?preview=queue-limited&limit=<case>`: what a usage limit that stopped a chat can come to, with
 * the core's part imitated (when the chat can go on, and what "Go on at …" and its Cancel save).
 *
 * - `soon` (or nothing): a session's window, over in two hours, and another account has room;
 * - `alone`: the same with no other account;
 * - `days`: the week's window, over in three days, with no other account;
 * - `later`: another limit of the account lasts longer than the one the agent named;
 * - `unknown`: the agent did not say when;
 * - `planned`: the chat goes on by itself in two hours;
 * - `over`: the reset has passed;
 * - `going`: what the limit stopped is on its way to the agent again;
 * - `failed`: the agent did not start for it;
 * - `refused`: the limit let go of the chat just before the press.
 */
const CASES = [
  "soon",
  "alone",
  "days",
  "later",
  "unknown",
  "planned",
  "over",
  "going",
  "failed",
  "refused",
] as const;
type Case = (typeof CASES)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Ghost goes on this long after a reset, as the core does. */
const MARGIN = 2 * MINUTE;

export interface LimitFixture {
  readonly limit: UsageLimit;
  /** The added accounts beside the main one, which is at its limit. */
  readonly accounts: readonly string[];
  /** Where the agent stands, whether what the limit stopped is held, and why it waits. */
  readonly status: SessionStatus;
  readonly held: boolean;
  readonly wait: QueueWait;
  goesOn(): GoesOn | null;
  /** The time the chat's row in the sidebar shows: it goes on by itself then. */
  goesOnAt(): number | null;
  /** "Go on at …" and its Cancel. */
  plan(on: boolean): void;
}

/** "5:30pm", as Claude Code writes a time. */
function claudeTime(at: number): string {
  const date = new Date(at);
  const hours = date.getHours();
  const minutes = date.getMinutes();
  return `${hours % 12 || 12}${minutes > 0 ? `:${String(minutes).padStart(2, "0")}` : ""}${hours < 12 ? "am" : "pm"}`;
}

/** Two hours from now, on a quarter of an hour. */
function soon(now: number): number {
  return Math.ceil((now + 2 * HOUR) / (15 * MINUTE)) * 15 * MINUTE;
}

/** Nine in the morning, three days from now. */
function inThreeDays(now: number): number {
  const day = new Date(now);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 3, 9).getTime();
}

export function limitFixture(now = Date.now()): LimitFixture {
  const asked = new URLSearchParams(location.search).get("limit") as Case | null;
  const kind = asked !== null && CASES.includes(asked) ? asked : "soon";
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const resets = kind === "days" ? inThreeDays(now) : kind === "over" ? now - HOUR : soon(now);
  const limit: UsageLimit =
    kind === "days"
      ? {
          message: `You've hit your weekly limit · resets ${new Date(resets).toLocaleDateString([], { weekday: "long" })} ${claudeTime(resets)} (${zone})`,
          resets_at: resets,
          kind: "week",
        }
      : kind === "unknown"
        ? { message: "You've hit your usage limit.", resets_at: null }
        : {
            message: `You've hit your 5-hour limit · resets ${claudeTime(resets)} (${zone})`,
            resets_at: resets,
            kind: "session",
          };
  const at = kind === "later" ? inThreeDays(now) + MARGIN : resets + MARGIN;
  // On its way, or never got there: nothing is held, so there is nothing to plan.
  const held = kind !== "going" && kind !== "failed";
  let planned = kind === "planned";
  return {
    limit,
    accounts: kind === "soon" || kind === "planned" ? ["Work"] : [],
    status: kind === "going" ? "starting" : kind === "failed" ? "failed" : "ready",
    held,
    wait:
      kind === "going"
        ? { reason: "starting" }
        : kind === "failed"
          ? { reason: "start_failed" }
          : { reason: "held", after: "usage_limit" },
    goesOn: () => (held && kind !== "unknown" ? { at, planned } : null),
    goesOnAt: () => (planned ? at : null),
    plan: (on) => {
      if (kind === "refused")
        throw new Error("This chat does not wait for a usage limit any more.");
      planned = on;
    },
  };
}
