/**
 * Schedules for development previews (docs/automations.md): kept in memory, nothing ever starts.
 * It refuses what the core refuses and counts the next start as it does, so a form can be walked.
 *
 * `?case=`: absent, a schedule in every state a row has; `empty`; `error`, the list cannot be read;
 * `most`, all there may be; `long`, names and words as long as they get. `&loose`: chats without a
 * folder are there, so a schedule needs no project. `window.schedulesFixture` says what was called
 * and plays the core's side (a run that ends, a schedule Ghost switches off).
 */
import type {
  Autonomy,
  Schedule,
  ScheduleInput,
  ScheduleList,
  ScheduleRun,
  ScheduleWhen,
} from "../bindings";
import { nameFrom, type SchedulesApi, WEEKDAYS } from "../lib/schedules";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MOST = 30;

/** The first time after now a schedule is due at, on this computer's clock. */
function nextOf(when: ScheduleWhen, from = Date.now()): number | null {
  if (when.type === "every") return from + when.minutes * MINUTE;
  for (let ahead = 0; ahead < 8; ahead += 1) {
    const day = new Date(from);
    day.setDate(day.getDate() + ahead);
    day.setHours(when.hour, when.minute, 0, 0);
    if (day.getTime() > from && when.days.includes((day.getDay() + 6) % 7)) return day.getTime();
  }
  return null;
}

function checked(when: ScheduleWhen): void {
  if (when.type === "at" && when.days.length === 0) throw new Error("Choose at least one day.");
  if (when.type === "every" && when.minutes < 15)
    throw new Error("Leave at least 15 minutes between two runs.");
  if (when.type === "every" && when.minutes > 7 * 24 * 60)
    throw new Error("Leave at most a week between two runs.");
}

const weekdays = (hour: number, minute = 0): ScheduleWhen => ({
  type: "at",
  hour,
  minute,
  days: [...WEEKDAYS],
});

const run = (id: string, change: Partial<ScheduleRun>): ScheduleRun => ({
  id: `run-${id}`,
  due_at: Date.now() - 2 * HOUR,
  started_at: Date.now() - 2 * HOUR,
  ended_at: Date.now() - 2 * HOUR + 9 * MINUTE,
  by_hand: false,
  chat_id: `chat-${id}`,
  state: "done",
  error: null,
  ...change,
});
const working = (id: string, change: Partial<ScheduleRun> = {}) =>
  run(id, { started_at: Date.now() - 4 * MINUTE, ended_at: null, state: "working", ...change });

const schedule = (id: string, name: string, change: Partial<Schedule>): Schedule => {
  const when = change.when ?? weekdays(9);
  const enabled = change.enabled ?? true;
  return {
    id,
    name,
    message: `${name}. Say what you did and what needs me.`,
    project_id: "project-web",
    project_name: "web",
    folder_id: "folder-web",
    folder_name: "web",
    agent_id: "claude",
    agent_name: "Claude Code",
    model: null,
    effort: null,
    access: "auto_edit",
    when,
    chat: "new",
    worktree: true,
    enabled,
    next_at: enabled ? nextOf(when) : null,
    waiting: null,
    last: null,
    skipped: null,
    stopped: null,
    created_at: Date.now() - 30 * DAY,
    updated_at: Date.now() - 30 * DAY,
    ...change,
  };
};

const CODEX = { agent_id: "codex", agent_name: "Codex" };
const LONG_PROJECT = "a-project-with-a-name-nobody-would-choose-on-a-good-day";
/** The folders of the preview's projects (dev/automationsPreview.tsx), as a schedule names them. */
const PLACES: Readonly<
  Record<string, Pick<Schedule, "project_id" | "project_name" | "folder_id" | "folder_name">>
> = Object.fromEntries(
  (
    [
      ["web", "web", "web", "web"],
      ["api", "server", "api", "api"],
      ["client", "client", "api", "api"],
      ["notes", "notes", "notes", "notes"],
      ["long", "packages-and-applications-of-the-whole-company", "long", LONG_PROJECT],
    ] as const
  ).map(([folder, folder_name, project, project_name]) => [
    `folder-${folder}`,
    { project_id: `project-${project}`, project_name, folder_id: `folder-${folder}`, folder_name },
  ]),
);
const API = PLACES["folder-api"];
const NOWHERE = { project_id: null, project_name: null, folder_name: null };

/** The last Friday at four in the afternoon before this week's. */
function lastFriday(): number {
  const day = new Date();
  day.setDate(day.getDate() - (((day.getDay() + 6) % 7) + 3));
  day.setHours(16, 0, 0, 0);
  return day.getTime();
}

/** A row in every state, in the order they were made. */
const EVERY = (): Schedule[] => [
  schedule("triage", "Morning triage", { last: run("triage", {}) }),
  schedule("deps", "Update the dependencies", {
    ...CODEX,
    ...API,
    when: { type: "at", hour: 18, minute: 30, days: [0, 2, 4] },
    last: working("deps"),
  }),
  schedule("flaky", "Look for flaky tests", {
    when: { type: "every", minutes: 180 },
    last: working("flaky", { state: "needs_you" }),
  }),
  schedule("inbox", "Sort the support inbox", {
    when: { type: "every", minutes: 30 },
    chat: "same",
    last: working("inbox", { state: "queued" }),
  }),
  schedule("links", "Check the links in the docs", {
    ...CODEX,
    last: run("links", {
      state: "failed",
      error: "Codex reached its usage limit. It resets at 14:00.",
    }),
  }),
  schedule("notes", "Write the release notes", {
    when: { type: "at", hour: 16, minute: 0, days: [4] },
    skipped: { at: lastFriday(), why: "missed" },
    last: run("notes", {
      started_at: lastFriday() - 7 * DAY,
      ended_at: lastFriday() - 7 * DAY + 9 * MINUTE,
    }),
  }),
  schedule("report", "Sum up the day", {
    when: { type: "at", hour: 20, minute: 0, days: [0, 1, 2, 3, 4, 5, 6] },
    next_at: Date.now() - MINUTE,
    waiting: "others",
  }),
  schedule("tidy", "Tidy the old branches", { ...API, enabled: false }),
  schedule("bench", "Run the benchmarks", {
    ...CODEX,
    enabled: false,
    when: { type: "every", minutes: 360 },
    last: run("bench", {
      state: "failed",
      ended_at: Date.now() - 3 * HOUR,
      error: "The benchmarks need a GPU, and none was found.",
    }),
    stopped: {
      why: "failed",
      at: Date.now() - 3 * HOUR,
      text: "Its last 3 runs failed. The last one: The benchmarks need a GPU, and none was found.",
      unseen: true,
    },
  }),
];

const LONG = "Read every message in the support channel since yesterday and sort them by what";
const LONGER = `${LONG} they are about, then answer the ones that only need a link to the documentation.`;
const WORD = "pneumonoultramicroscopicsilicovolcanoconiosis".repeat(2).slice(0, 80);
const LENGTHY = (): Schedule[] => [
  schedule("long", LONG, {
    message: LONGER,
    ...PLACES["folder-long"],
    when: { type: "at", hour: 23, minute: 59, days: [0, 1, 2, 4, 5, 6] },
    last: run("long", {
      state: "failed",
      error: `${LONGER} ${LONGER}`,
    }),
  }),
  schedule("word", WORD, {
    enabled: false,
    stopped: { why: "agent", at: Date.now() - HOUR, text: `${WORD} ${LONGER}`, unseen: true },
  }),
];

export function schedulesFixture(): SchedulesApi {
  const search = new URLSearchParams(location.search);
  const kind = search.get("case");
  let schedules =
    kind === "empty" || kind === "error"
      ? []
      : kind === "long"
        ? LENGTHY()
        : kind === "most"
          ? Array.from({ length: MOST }, (_, index) =>
              schedule(`many-${index}`, `Schedule ${index + 1}`, {
                when: weekdays(index % 24, (index * 7) % 60),
              }),
            )
          : EVERY();
  let broken = kind === "error";
  /** What the next press is refused with. */
  let refusal: string | null = null;
  /** The access levels an agent has, for one that has said so. */
  const levels: Record<string, Autonomy[]> = { grok: ["full_auto"], pi: ["ask", "full_auto"] };
  const calls: string[] = [];
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const set = (id: string, change: Partial<Schedule>) => {
    schedules = schedules.map((one) => (one.id === id ? { ...one, ...change } : one));
    changed();
  };
  const asked = (call: string) => {
    calls.push(call);
    const why = refusal;
    refusal = null;
    if (why !== null) throw new Error(why);
  };
  const find = (id: string): Schedule => {
    const found = schedules.find((one) => one.id === id);
    if (!found) throw new Error("This schedule is no longer there.");
    return found;
  };
  Object.assign(window, {
    schedulesFixture: {
      calls: () => [...calls],
      list: () => structuredClone(schedules),
      set,
      refuse: (why: string) => {
        refusal = why;
      },
      /** The list can be read again, or not any more. */
      breaks: (on: boolean) => {
        broken = on;
        changed();
      },
      says: (agent: string, access: Autonomy[]) => {
        levels[agent] = access;
      },
    },
  });
  return {
    list: async (): Promise<ScheduleList> => {
      if (broken) throw new Error("The database is busy.");
      return structuredClone({
        schedules,
        most: MOST,
        runs_a_day: 20,
        at_once: 3,
        without_folder: search.has("loose"),
      });
    },
    preview: async (id, when, folderId, agentId) => {
      checked(when);
      const own = schedules.find((one) => one.id === id && one.enabled);
      const same = own && JSON.stringify(own.when) === JSON.stringify(when);
      return {
        next_at: same ? own.next_at : nextOf(when),
        rests: when.type === "every" && when.minutes * 20 < 24 * 60,
        // The notes are not in Git.
        git: folderId !== null && folderId !== "folder-notes",
        access: (agentId && levels[agentId]) || ["ask", "auto_edit", "full_auto"],
      };
    },
    save: async (input: ScheduleInput) => {
      asked(`save:${JSON.stringify(input)}`);
      checked(input.when);
      if (!input.message.trim()) throw new Error("Say what it does.");
      const old = input.id === null ? null : find(input.id);
      if (!old && schedules.length >= MOST)
        throw new Error("You have 30 schedules, which is the most. Delete one to add another.");
      const id = old?.id ?? `made-${schedules.length + 1}`;
      // One that Ghost switched off starts again; one the person switched off stays off.
      const enabled = old ? old.enabled || old.stopped !== null : true;
      const next = schedule(id, input.name.trim() || nameFrom(input.message), {
        ...old,
        name: input.name.trim() || nameFrom(input.message),
        message: input.message,
        folder_id: input.folder_id,
        ...(PLACES[input.folder_id ?? ""] ?? NOWHERE),
        agent_id: input.agent_id,
        agent_name:
          { claude: "Claude Code", codex: "Codex", mock: "Demo agent" }[input.agent_id] ??
          input.agent_id,
        model: input.model,
        effort: input.effort,
        access: input.access ?? "auto_edit",
        when: input.when,
        chat: input.chat,
        worktree: input.worktree,
        enabled,
        next_at: enabled ? nextOf(input.when) : null,
        stopped: null,
        updated_at: Date.now(),
      });
      schedules = old ? schedules.map((one) => (one.id === id ? next : one)) : [...schedules, next];
      changed();
      return id;
    },
    enable: async (id, enabled) => {
      asked(`enable:${id}:${enabled}`);
      const one = find(id);
      set(id, {
        enabled,
        next_at: enabled ? nextOf(one.when) : null,
        waiting: null,
        stopped: enabled ? null : one.stopped,
      });
    },
    run: async (id) => {
      asked(`run:${id}`);
      set(id, { last: working(id, { by_hand: true, started_at: Date.now() }), skipped: null });
      return `chat-${id}`;
    },
    remove: async (id) => {
      asked(`remove:${id}`);
      schedules = schedules.filter((one) => one.id !== id);
      changed();
    },
    seen: async (id) => {
      calls.push(id === undefined ? "seen" : `seen:${id}`);
      schedules = schedules.map((one) =>
        one.stopped && (id === undefined || id === one.id)
          ? { ...one, stopped: { ...one.stopped, unseen: false } }
          : one,
      );
      changed();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
