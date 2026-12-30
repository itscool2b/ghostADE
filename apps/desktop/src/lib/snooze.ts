import type { ChatSummary, Snooze } from "../bindings";
import { localDateTime } from "./chat/forms";

/**
 * Setting a chat aside until later. The core decides when it comes back and says so with the chat's
 * own state (`ChatSummary.snoozed`); this file only offers times in the person's own clock and puts
 * one into words.
 */

/** One of the times offered by name. `until: null` waits until the chat needs somebody. */
export interface SnoozeChoice {
  readonly id: "today" | "tomorrow" | "week" | "needed";
  readonly label: string;
  /** What it comes to: "Tomorrow, 9:00 AM". */
  readonly when: string;
  readonly until: number | null;
}

/** A day of work begins here, in local time. */
const MORNING = 9;
/** Before this hour the day before is not over yet: "this morning" is still ahead. */
const NIGHT_ENDS = 5;
/** "Later today" is the full hour at least this many hours on. */
const LATER = 3;

/** The morning of the day `days` after `at`'s. */
const morning = (at: Date, days: number) =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate() + days, MORNING);

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** The day after `at`'s, `days` on: midnight, so that days are counted and not hours. */
const dayAfter = (at: Date, days: number) =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate() + days);

/** The next Monday that is not tomorrow: on a Sunday, "next week" is the one after. */
function nextWeek(at: Date): Date {
  const days = (8 - at.getDay()) % 7 || 7;
  return morning(at, days < 2 ? days + 7 : days);
}

/** The choices at `now`. Late in the evening nothing is "later today". */
export function snoozeChoices(now: number): readonly SnoozeChoice[] {
  const at = new Date(now);
  const night = at.getHours() < NIGHT_ENDS;
  const later = night
    ? morning(at, 0)
    : new Date(
        at.getFullYear(),
        at.getMonth(),
        at.getDate(),
        at.getHours() + LATER + (at.getMinutes() > 0 ? 1 : 0),
      );
  const timed = (id: SnoozeChoice["id"], label: string, date: Date): SnoozeChoice => ({
    id,
    label,
    when: whenText(date.getTime(), now),
    until: date.getTime(),
  });
  return [
    ...(sameDay(later, at) ? [timed("today", night ? "This morning" : "Later today", later)] : []),
    timed("tomorrow", "Tomorrow morning", morning(at, 1)),
    timed("week", "Next week", nextWeek(at)),
    {
      id: "needed",
      label: "Until it needs me",
      when: "When it asks, fails or is done",
      until: null,
    },
  ];
}

const clock = (at: Date) => at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The day of `at` as somebody would say it on `now`'s: "Tomorrow", "Monday", "Jan 12". */
function dayText(at: Date, now: Date, weekday: "long" | "short"): string {
  if (sameDay(at, now)) return "Today";
  if (sameDay(at, dayAfter(now, 1))) return "Tomorrow";
  if (at >= now && at < dayAfter(now, 7)) return at.toLocaleDateString([], { weekday });
  const far = Math.abs(at.getTime() - now.getTime()) > 300 * 86_400_000;
  return at.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(far ? { year: "numeric" } : {}),
  });
}

/** "Today, 6:00 PM", "Tomorrow, 9:00 AM", "Monday, 9:00 AM", "Jan 12, 9:00 AM". */
export function whenText(until: number, now: number): string {
  const at = new Date(until);
  return `${dayText(at, new Date(now), "long")}, ${clock(at)}`;
}

/** The same in a row's end, where a chat's age stands: "6:00 PM", "Tomorrow", "Mon", "Jan 12". */
export function shortWhen(snooze: Snooze, now: number): string {
  if (snooze.until === null) return "Until needed";
  const [at, today] = [new Date(snooze.until), new Date(now)];
  return sameDay(at, today) ? clock(at) : dayText(at, today, "short");
}

/** "Set aside until tomorrow, 9:00 AM", "Set aside until it needs you". */
export function asideText(snooze: Snooze, now: number): string {
  if (snooze.until === null) return "Set aside until it needs you";
  const at = new Date(snooze.until);
  if (sameDay(at, new Date(now))) return `Set aside until ${clock(at)}`;
  return `Set aside until ${whenText(snooze.until, now).replace(/^Tomorrow/, "tomorrow")}`;
}

/** The order of the snoozed chats: what comes back first, then those that wait for no time. */
export function soonestFirst(chats: readonly ChatSummary[]): ChatSummary[] {
  const at = (chat: ChatSummary) => chat.snoozed?.until ?? Number.POSITIVE_INFINITY;
  return [...chats].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
}

/** A time as a `datetime-local` field holds it, in the person's own clock. */
export const fieldTime = (at: number) => localDateTime(new Date(at).toISOString());

/**
 * What such a field holds, or `null` while it holds no time. An engine without one (WebKit on some
 * systems) shows plain text in its place, where a space is as good as the T.
 */
export function timeOfField(value: string): number | null {
  const [, day, clock] = /^(\d{4}-\d{2}-\d{2})[T ]+(\d{2}:\d{2})/.exec(value.trim()) ?? [];
  // Without a zone the text is read in the person's own clock.
  const at = new Date(`${day}T${clock}`).getTime();
  return Number.isFinite(at) ? at : null;
}
