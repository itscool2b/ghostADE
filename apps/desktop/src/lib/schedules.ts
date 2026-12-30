import { listen } from "@tauri-apps/api/event";
import {
  type AgentEntry,
  type Autonomy,
  commands,
  type ProjectFolder,
  type ProjectSummary,
  type Schedule,
  type ScheduleChat,
  type ScheduleInput,
  type ScheduleList,
  type SchedulePreview,
  type ScheduleRun,
  type ScheduleSkip,
  type ScheduleWait,
  type ScheduleWhen,
} from "../bindings";
import { agentLineup } from "./chat/agentLineup";
import { errorMessage } from "./errors";
import { cutAt } from "./format";
import { inTauri, settle } from "./ipc";
import { ago } from "./remote";
import { keep } from "./same";

/**
 * Schedules (docs/automations.md): work that starts by itself at a time. The core holds them,
 * decides when one is due and keeps every limit; the Automations page shows how each stands and
 * says what the person wants. What is here is the way there, one reading of the list for the whole
 * window, and the words for a time.
 */
export interface SchedulesApi {
  readonly list: () => Promise<ScheduleList>;
  /** When it would start next and what its place offers, while it is written. `id`: the one changed. */
  readonly preview: (
    id: string | null,
    when: ScheduleWhen,
    folderId: string | null,
    agentId: string | null,
  ) => Promise<SchedulePreview>;
  /** Makes one, or changes the one `input.id` names. Answers its id. */
  readonly save: (input: ScheduleInput) => Promise<string>;
  readonly enable: (id: string, enabled: boolean) => Promise<void>;
  /** Starts a run now. Answers the chat it works in. */
  readonly run: (id: string) => Promise<string>;
  readonly remove: (id: string) => Promise<void>;
  /** The person has seen that Ghost switched one off, or every one it did (no `id`). */
  readonly seen: (id?: string) => Promise<void>;
  /** Calls back whenever a schedule, or how one of its runs stands, changed. */
  readonly subscribe: (changed: () => void) => () => void;
}

export const schedulesApi: SchedulesApi = {
  list: () => settle(commands.schedules()),
  preview: (id, when, folderId, agentId) =>
    settle(commands.schedulePreview(id, when, folderId, agentId)),
  save: (input) => settle(commands.scheduleSave(input)),
  enable: async (id, enabled) => {
    await settle(commands.scheduleEnable(id, enabled));
  },
  run: (id) => settle(commands.scheduleRun(id)),
  remove: async (id) => {
    await settle(commands.scheduleDelete(id));
  },
  seen: async (id) => {
    await settle(commands.schedulesSeen(id ?? null));
  },
  subscribe: (changed) => {
    if (!inTauri()) return () => {};
    let stopped = false;
    let stop: (() => void) | null = null;
    void listen("ghost-schedules-changed", () => changed()).then(
      (unlisten) => {
        if (stopped) unlisten();
        else stop = unlisten;
      },
      () => {},
    );
    return () => {
      stopped = true;
      stop?.();
    };
  },
};

export interface SchedulesView {
  /** Null until it was read. */
  readonly list: ScheduleList | null;
  /** Why the last reading failed. What was read before it stays. */
  readonly error: string | null;
}

const UNREAD: SchedulesView = { list: null, error: null };
/** The waits before reading again after a failed reading; the last repeats. */
const RETRY_MS = [500, 1000, 2000, 4000, 8000] as const;

/**
 * The list as this window last read it, for the page, the sidebar's dot and the bell. It reads when
 * the first of them listens and after every change the core tells of, one reading at a time.
 */
export class SchedulesStore {
  readonly api: SchedulesApi;
  readonly #waits: readonly number[];
  readonly #listeners = new Set<() => void>();
  #view = UNREAD;
  #stop: (() => void) | null = null;
  #reading: Promise<void> | null = null;
  #again = false;
  #failures = 0;
  #retry: ReturnType<typeof setTimeout> | null = null;

  constructor(api: SchedulesApi, waits: readonly number[] = RETRY_MS) {
    this.api = api;
    this.#waits = waits;
  }

  readonly getSnapshot = (): SchedulesView => this.#view;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (this.#stop === null) {
      this.#stop = this.api.subscribe(() => void this.read());
      void this.read();
    }
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size > 0) return;
      this.#stop?.();
      this.#stop = null;
      if (this.#retry !== null) clearTimeout(this.#retry);
      this.#retry = null;
    };
  };

  /** Reads the list. Asked while a reading is on its way, it reads once more after that one. */
  read(): Promise<void> {
    if (this.#reading !== null) {
      this.#again = true;
      return this.#reading;
    }
    if (this.#retry !== null) clearTimeout(this.#retry);
    this.#retry = null;
    this.#reading = (async () => {
      do {
        this.#again = false;
        try {
          const list = await this.api.list();
          this.#failures = 0;
          this.#publish({ list: keep(this.#view.list, list), error: null });
        } catch (failure) {
          this.#publish({ ...this.#view, error: errorMessage(failure) });
          this.#later();
        }
      } while (this.#again);
    })().finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  /** Does something to a schedule and answers once the list says so. */
  async change<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } finally {
      await this.read();
    }
  }

  /** The database may still be opening: it is asked until it answers, while somebody looks. */
  #later(): void {
    if (this.#stop === null || this.#retry !== null) return;
    const wait = this.#waits[Math.min(this.#failures, this.#waits.length - 1)] ?? 8000;
    this.#failures += 1;
    this.#retry = setTimeout(() => {
      this.#retry = null;
      void this.read();
    }, wait);
  }

  #publish(view: SchedulesView): void {
    if (view.list === this.#view.list && view.error === this.#view.error) return;
    this.#view = view;
    for (const listener of this.#listeners) listener();
  }
}

/** The window's own reading. Opening another profile loads the window anew. */
export const schedulesStore = new SchedulesStore(schedulesApi);

/** The ones Ghost switched off by itself that nobody has looked at yet. */
export function switchedOff(list: ScheduleList | null): readonly Schedule[] {
  return list?.schedules.filter((schedule) => schedule.stopped?.unseen) ?? [];
}

// Words for a time.

/** 0 is Monday, as the core counts them. */
export const DAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;
export const DAYS_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const EVERY_DAY: readonly number[] = [0, 1, 2, 3, 4, 5, 6];
export const WEEKDAYS: readonly number[] = [0, 1, 2, 3, 4];
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const MINUTE = 60_000;

/** Whether this person reads the time from a clock of twelve hours. */
const TWELVE =
  new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 === true;

/** "09:00", or "9:00 AM" for who reads it so. */
export function clockWords(hour: number, minute: number, twelve = TWELVE): string {
  const minutes = String(minute).padStart(2, "0");
  if (!twelve) return `${String(hour).padStart(2, "0")}:${minutes}`;
  return `${hour % 12 || 12}:${minutes} ${hour < 12 ? "AM" : "PM"}`;
}

const same = (days: readonly number[], others: readonly number[]): boolean =>
  days.length === others.length && others.every((day) => days.includes(day));

/** The days it runs on: "Every day", "Weekdays", "Mondays", "Mon, Wed and Fri". */
function daysWords(days: readonly number[]): string {
  if (same(days, EVERY_DAY)) return "Every day";
  if (same(days, WEEKDAYS)) return "Weekdays";
  if (same(days, [5, 6])) return "Weekends";
  const [only] = days;
  if (days.length === 1 && only !== undefined) return `${DAYS[only]}s`;
  const names = [...days].sort((a, b) => a - b).map((day) => DAYS_SHORT[day]);
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** When it starts, as its row says it: "Weekdays at 09:00", "Every 2 hours". */
export function whenWords(when: ScheduleWhen, twelve = TWELVE): string {
  if (when.type === "at")
    return `${daysWords(when.days)} at ${clockWords(when.hour, when.minute, twelve)}`;
  if (when.minutes % 60 !== 0) return `Every ${when.minutes} minutes`;
  return when.minutes === 60 ? "Every hour" : `Every ${when.minutes / 60} hours`;
}

/** The day of a moment on this computer's calendar, counted so that days can be told apart. */
function dayOf(at: number): number {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

/**
 * A moment as it is said today: "tomorrow at 09:00", "Monday at 09:00", "Jan 9 at 09:00". `on`: in
 * a sentence, where a day needs its word ("next on Monday").
 */
export function momentWords(at: number, now: number, on: boolean, twelve = TWELVE): string {
  const date = new Date(at);
  const apart = dayOf(at) - dayOf(now);
  const near = apart === 0 ? "today" : apart === 1 ? "tomorrow" : apart === -1 ? "yesterday" : null;
  const far = Math.abs(apart) < 7 ? (DAYS[(date.getDay() + 6) % 7] ?? "") : MONTH_DAY.format(date);
  const day = near ?? (on ? `on ${far}` : far);
  return `${day} at ${clockWords(date.getHours(), date.getMinutes(), twelve)}`;
}

/** When it starts next: a count of minutes when that is soon, else the day and the time. */
export function nextWords(at: number, now: number, on = false, twelve = TWELVE): string {
  const minutes = Math.ceil((at - now) / MINUTE);
  if (minutes < 1) return "now";
  if (minutes === 1) return "in a minute";
  if (minutes < 60) return `in ${minutes} minutes`;
  return momentWords(at, now, on, twelve);
}

/** How its last run went, or stands. */
export function lastWords(run: ScheduleRun, now: number): string {
  const since = ago(run.ended_at ?? run.started_at, now);
  switch (run.state) {
    case "starting":
      return "Starting";
    case "queued":
      return "Waits in its chat";
    case "working":
      return "Working";
    case "needs_you":
      return "Needs you";
    case "done":
      return `Done ${since}`;
    case "failed":
      return `Failed ${since}`;
    case "stopped":
      return `Stopped ${since}`;
  }
}

/** The last time it was due and did not run. */
export function skipWords(skip: ScheduleSkip, now: number, twelve = TWELVE): string {
  const at = momentWords(skip.at, now, true, twelve);
  return skip.why === "missed"
    ? `Missed ${at}: this computer was off or asleep, or Ghost was closed.`
    : `Left out ${at}: the run before it was still going.`;
}

/** Why one that is due has not started. */
export function waitWords(wait: ScheduleWait): string {
  return wait === "others"
    ? "It is due, and starts when another one is done."
    : "It is due, and starts when its chat is done: that works with more access than this has.";
}

/**
 * The one thing about a schedule that asks for a look, the most pressing of them: that Ghost
 * switched it off, that it waits, why its last run failed, or that a time went by without it.
 */
export function remark(
  schedule: Schedule,
  now: number,
): { readonly tone: "red" | "amber" | "off"; readonly text: string } | null {
  if (schedule.stopped)
    return { tone: "red", text: `Ghost switched it off. ${schedule.stopped.text}` };
  if (schedule.waiting) return { tone: "amber", text: waitWords(schedule.waiting) };
  if (schedule.last?.state === "failed" && schedule.last.error)
    return { tone: "red", text: schedule.last.error };
  if (schedule.skipped) return { tone: "off", text: skipWords(schedule.skipped, now) };
  return null;
}

/** Whether a run of it goes on now: another one cannot start beside it. */
export function going(schedule: Schedule): boolean {
  const state = schedule.last?.state;
  return state !== undefined && state !== "done" && state !== "failed" && state !== "stopped";
}

/** When it starts, where it works and when that is next, in its row's one line. */
export function rowWords(
  schedule: Schedule,
  /** Its project has more than one folder it could be. */
  several: boolean,
  now: number,
  twelve = TWELVE,
): string {
  const { project_name: project, folder_name: folder } = schedule;
  const next =
    schedule.next_at === null || schedule.waiting !== null
      ? null
      : `next ${nextWords(schedule.next_at, now, true, twelve)}`;
  return [
    whenWords(schedule.when, twelve),
    several && project && folder ? `${project} / ${folder}` : project,
    next,
  ]
    .filter((one) => one !== null)
    .join(" · ");
}

/**
 * How the schedules stand, in the line under the page's title: which one is next. One that is due
 * and waits is not: its row says what for.
 */
export function standsWords(list: ScheduleList | null, now: number, twelve = TWELVE): string {
  const schedules = list?.schedules ?? [];
  let next: { readonly at: number; readonly name: string } | null = null;
  for (const { next_at, waiting, name } of schedules)
    if (next_at !== null && waiting === null && (next === null || next_at < next.at))
      next = { at: next_at, name };
  if (next !== null) return `Next: ${nextWords(next.at, now, false, twelve)}, ${next.name}`;
  if (schedules.length > 0 && !schedules.some((schedule) => schedule.enabled))
    return "Every schedule is off.";
  return "Work that starts by itself: at a time, or when something is sent.";
}

// What the form holds while it is written.

export type Often = "daily" | "weekdays" | "days" | "hours" | "minutes";

/** A schedule as its form holds it: every field as it was typed. */
export interface ScheduleDraft {
  readonly id: string | null;
  readonly name: string;
  readonly message: string;
  /** Null: no project. Undefined while nobody chose: where a new one starts. */
  readonly folderId: string | null | undefined;
  /** Null while nobody chose: who a new chat there starts with. */
  readonly agentId: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  /** Null while nobody chose. */
  readonly access: Autonomy | null;
  readonly often: Often;
  /** What the time field holds, "09:00". */
  readonly time: string;
  readonly days: readonly number[];
  readonly hours: string;
  readonly minutes: string;
  readonly chat: ScheduleChat;
  /** Wanted; it only has one where its folder has Git. */
  readonly worktree: boolean;
}

export const NEW_SCHEDULE: ScheduleDraft = {
  id: null,
  name: "",
  message: "",
  folderId: undefined,
  agentId: null,
  model: null,
  effort: null,
  access: null,
  often: "weekdays",
  time: "09:00",
  days: WEEKDAYS,
  hours: "2",
  minutes: "30",
  chat: "new",
  worktree: true,
};

/** A schedule in its form again. `copy`: as the start of another one. */
export function draftOf(schedule: Schedule, copy = false): ScheduleDraft {
  const { when } = schedule;
  // A name has at most 80 characters.
  const name = copy ? `${cutAt(schedule.name, 75)} copy` : schedule.name;
  const draft: ScheduleDraft = {
    ...NEW_SCHEDULE,
    id: copy ? null : schedule.id,
    name,
    message: schedule.message,
    folderId: schedule.folder_id,
    agentId: schedule.agent_id,
    model: schedule.model,
    effort: schedule.effort,
    access: schedule.access,
    chat: schedule.chat,
    worktree: schedule.worktree,
  };
  if (when.type === "every")
    return when.minutes % 60 === 0
      ? { ...draft, often: "hours", hours: String(when.minutes / 60) }
      : { ...draft, often: "minutes", minutes: String(when.minutes) };
  return {
    ...draft,
    often: same(when.days, EVERY_DAY) ? "daily" : same(when.days, WEEKDAYS) ? "weekdays" : "days",
    days: when.days,
    time: clockWords(when.hour, when.minute, false),
  };
}

/**
 * The time a field holds. The browser's own time field gives "21:30"; where the engine has none
 * (WebKit on Linux) a person types one, "9:30 pm" or "21.30" as well.
 */
export function timeOf(text: string): { readonly hour: number; readonly minute: number } | null {
  const match = /^\s*(\d{1,2})(?:[:.](\d{2})(?::\d{2})?)?\s*(?:([ap])\.?(?:m\.?)?)?\s*$/i.exec(
    text,
  );
  if (!match) return null;
  const half = match[3]?.toLowerCase();
  // "9" alone is no time yet; "9 pm" is.
  if (match[2] === undefined && half === undefined) return null;
  const shown = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (minute > 59 || (half ? shown < 1 || shown > 12 : shown > 23)) return null;
  const hour = half ? (shown % 12) + (half === "p" ? 12 : 0) : shown;
  return { hour, minute };
}

const whole = (text: string): number | null => (/^\s*\d{1,5}\s*$/.test(text) ? Number(text) : null);

/** When it starts, from the form; null while that is not said yet. */
export function whenOf(draft: ScheduleDraft): ScheduleWhen | null {
  if (draft.often === "hours" || draft.often === "minutes") {
    const count = whole(draft.often === "hours" ? draft.hours : draft.minutes);
    if (count === null) return null;
    return { type: "every", minutes: draft.often === "hours" ? count * 60 : count };
  }
  const time = timeOf(draft.time);
  if (time === null) return null;
  const days =
    draft.often === "daily" ? EVERY_DAY : draft.often === "weekdays" ? WEEKDAYS : draft.days;
  return { type: "at", ...time, days: [...days] };
}

/** What is still to be said about when, for a field that says nothing the core could judge. */
export function whenMissing(draft: ScheduleDraft): string {
  if (draft.often === "hours") return "Say every how many hours it starts.";
  if (draft.often === "minutes") return "Say every how many minutes it starts.";
  return "Choose a time of the day.";
}

/** The schedule to save. `git`: whether its folder can have a worktree. Null while `when` is not said. */
export function inputOf(draft: ScheduleDraft, git: boolean): ScheduleInput | null {
  const when = whenOf(draft);
  if (when === null || draft.agentId === null) return null;
  return {
    id: draft.id,
    name: draft.name,
    message: draft.message,
    folder_id: draft.folderId ?? null,
    agent_id: draft.agentId,
    model: draft.model,
    effort: draft.effort,
    access: draft.access,
    when,
    chat: draft.chat,
    worktree: draft.worktree && git,
  };
}

/** A project a schedule can work in, and its folders: none of them a worktree Ghost made. */
export interface Place {
  readonly project: ProjectSummary;
  readonly folders: readonly ProjectFolder[];
}

export function placesOf(projects: readonly ProjectSummary[]): readonly Place[] {
  return projects
    .filter((project) => !project.loose)
    .map((project) => ({
      project,
      folders: project.folders.filter((folder) => !folder.worktree_of),
    }))
    .filter((place) => place.folders.length > 0);
}

/** The project and folder an id names, where they are still in Ghost. */
export function placeOf(
  places: readonly Place[],
  folderId: string | null,
): { readonly project: ProjectSummary; readonly folder: ProjectFolder } | null {
  for (const { project, folders } of places)
    for (const folder of folders) if (folder.id === folderId) return { project, folder };
  return null;
}

/** Where a new schedule works until something else is chosen: the project looked at, else the first. */
export function startingFolder(places: readonly Place[], projectId: string | null): string | null {
  const usable = places.flatMap(({ folders }) =>
    folders.filter((folder) => folder.folder_state === "ok"),
  );
  const own = usable.find((folder) => folder.project_id === projectId);
  return (own ?? usable[0])?.id ?? null;
}

/** Who a new schedule's work goes to: the project's own agent, the one for new chats, else the first. */
export function startingAgent(
  agents: readonly AgentEntry[],
  wanted: readonly (string | null | undefined)[],
): string | null {
  const { products } = agentLineup(agents);
  const known = wanted.find((id) => products.some((agent) => agent.id === id));
  return known ?? products[0]?.id ?? null;
}

/** The name the core gives a schedule that got none: the start of what it does. */
export function nameFrom(message: string): string {
  const line = message
    .split("\n")
    .map((one) => one.trim().split(/\s+/).join(" "))
    .find((one) => one !== "");
  let name = "";
  for (const word of line?.split(" ") ?? []) {
    if (name !== "" && [...name].length + [...word].length >= 48) break;
    name = name === "" ? word : `${name} ${word}`;
  }
  return [...name].slice(0, 80).join("");
}

/**
 * The access a new schedule starts with: what the person chose for new chats, but never full
 * access, which is for this schedule to be given. Null for an agent that has nothing less.
 */
export function startingAccess(usual: Autonomy, levels: readonly Autonomy[]): Autonomy | null {
  const wanted: Autonomy = usual === "ask" ? "ask" : "auto_edit";
  if (levels.includes(wanted)) return wanted;
  return levels.includes("ask") ? "ask" : null;
}

/** What will happen, in the line under the form: when, and on whose account. */
export function previewWords(
  preview: Pick<SchedulePreview, "next_at" | "rests">,
  about: {
    /** Null for an agent without an account, the demo. */
    readonly agentName: string | null;
    readonly runsADay: number;
    /** The person switched it off, and saving leaves it so. */
    readonly off?: boolean;
  },
  now: number,
  twelve = TWELVE,
): string {
  const next = preview.next_at === null ? null : nextWords(preview.next_at, now, about.off, twelve);
  return [
    next === null
      ? null
      : about.off
        ? `It is off. Switched on now, it would start ${next}.`
        : `Next: ${next}.`,
    about.agentName === null ? null : `Uses your ${about.agentName} account.`,
    preview.rests ? `It rests after ${about.runsADay} runs in 24 hours.` : null,
  ]
    .filter((one) => one !== null)
    .join(" ");
}
