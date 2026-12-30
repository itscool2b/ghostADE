import { describe, expect, it, vi } from "vitest";
import type {
  AgentEntry,
  ProjectFolder,
  ProjectSummary,
  Schedule,
  ScheduleList,
  ScheduleRun,
  ScheduleWhen,
} from "../bindings";
import {
  clockWords,
  draftOf,
  EVERY_DAY,
  going,
  inputOf,
  lastWords,
  momentWords,
  NEW_SCHEDULE,
  nameFrom,
  nextWords,
  placeOf,
  placesOf,
  previewWords,
  remark,
  rowWords,
  type SchedulesApi,
  SchedulesStore,
  skipWords,
  standsWords,
  startingAccess,
  startingAgent,
  startingFolder,
  switchedOff,
  timeOf,
  WEEKDAYS,
  whenOf,
  whenWords,
} from "./schedules";

const at = (hour: number, minute: number, days: readonly number[]): ScheduleWhen => ({
  type: "at",
  hour,
  minute,
  days: [...days],
});
const every = (minutes: number): ScheduleWhen => ({ type: "every", minutes });
/** Wednesday, 6 January 2027, 10:30 on this computer's own clock. */
const NOW = new Date(2027, 0, 6, 10, 30).getTime();
const on = (day: number, hour: number, minute = 0) =>
  new Date(2027, 0, day, hour, minute).getTime();

const run = (change: Partial<ScheduleRun> = {}): ScheduleRun => ({
  id: "run",
  due_at: NOW,
  started_at: NOW - 7_200_000,
  ended_at: NOW - 3_600_000,
  by_hand: false,
  chat_id: "chat",
  state: "done",
  error: null,
  ...change,
});

const schedule = (change: Partial<Schedule> = {}): Schedule => ({
  id: "one",
  name: "Morning triage",
  message: "Read the new issues",
  project_id: "project",
  project_name: "Ghost",
  folder_id: "folder",
  folder_name: "ghost",
  agent_id: "claude-code",
  agent_name: "Claude Code",
  model: null,
  effort: null,
  access: "auto_edit",
  when: at(9, 0, WEEKDAYS),
  chat: "new",
  worktree: true,
  enabled: true,
  next_at: on(7, 9),
  waiting: null,
  last: null,
  skipped: null,
  stopped: null,
  created_at: 0,
  updated_at: 0,
  ...change,
});

const listOf = (...schedules: Schedule[]): ScheduleList => ({
  schedules,
  most: 30,
  runs_a_day: 20,
  at_once: 3,
  without_folder: false,
});

describe("words for a time", () => {
  it("reads the clock as the person does", () => {
    expect(clockWords(9, 5, false)).toBe("09:05");
    expect(clockWords(9, 5, true)).toBe("9:05 AM");
    expect(clockWords(0, 0, true)).toBe("12:00 AM");
    expect(clockWords(12, 0, true)).toBe("12:00 PM");
    expect(clockWords(23, 59, true)).toBe("11:59 PM");
  });

  it("names the days people have names for", () => {
    expect(whenWords(at(9, 0, EVERY_DAY), false)).toBe("Every day at 09:00");
    expect(whenWords(at(9, 0, [4, 2, 0, 1, 3]), false)).toBe("Weekdays at 09:00");
    expect(whenWords(at(9, 0, [6, 5]), false)).toBe("Weekends at 09:00");
    expect(whenWords(at(9, 0, [0]), false)).toBe("Mondays at 09:00");
    expect(whenWords(at(17, 30, [4, 0, 2]), true)).toBe("Mon, Wed and Fri at 5:30 PM");
    expect(whenWords(at(9, 0, [1, 3]), false)).toBe("Tue and Thu at 09:00");
  });

  it("says how often in the largest unit that is whole", () => {
    expect(whenWords(every(15))).toBe("Every 15 minutes");
    expect(whenWords(every(60))).toBe("Every hour");
    expect(whenWords(every(90))).toBe("Every 90 minutes");
    expect(whenWords(every(1440))).toBe("Every 24 hours");
  });

  it("says a moment from today", () => {
    expect(momentWords(on(6, 17), NOW, false, false)).toBe("today at 17:00");
    expect(momentWords(on(7, 9), NOW, false, false)).toBe("tomorrow at 09:00");
    expect(momentWords(on(5, 23, 59), NOW, true, false)).toBe("yesterday at 23:59");
    expect(momentWords(on(11, 9), NOW, false, false)).toBe("Monday at 09:00");
    expect(momentWords(on(11, 9), NOW, true, false)).toBe("on Monday at 09:00");
    // The same day of another week is named by its date.
    expect(momentWords(on(13, 9), NOW, false, false)).toBe("Jan 13 at 09:00");
    expect(momentWords(on(-1, 9), NOW, true, false)).toBe("on Dec 30 at 09:00");
  });

  it("counts the minutes to what is soon", () => {
    expect(nextWords(NOW - 5, NOW)).toBe("now");
    expect(nextWords(NOW + 20_000, NOW)).toBe("in a minute");
    expect(nextWords(NOW + 11 * 60_000 + 1, NOW)).toBe("in 12 minutes");
    expect(nextWords(NOW + 59 * 60_000, NOW)).toBe("in 59 minutes");
    expect(nextWords(NOW + 60 * 60_000, NOW, false, false)).toBe("today at 11:30");
  });
});

describe("how one stands", () => {
  it("says how its last run went, or stands", () => {
    expect(lastWords(run(), NOW)).toBe("Done 1 hour ago");
    expect(lastWords(run({ state: "failed" }), NOW)).toBe("Failed 1 hour ago");
    expect(lastWords(run({ state: "stopped" }), NOW)).toBe("Stopped 1 hour ago");
    const open = { ended_at: null };
    expect(lastWords(run({ ...open, state: "starting" }), NOW)).toBe("Starting");
    expect(lastWords(run({ ...open, state: "queued" }), NOW)).toBe("Waits in its chat");
    expect(lastWords(run({ ...open, state: "working" }), NOW)).toBe("Working");
    expect(lastWords(run({ ...open, state: "needs_you" }), NOW)).toBe("Needs you");
  });

  it("says which time went by without it", () => {
    expect(skipWords({ at: on(5, 9), why: "missed" }, NOW, false)).toBe(
      "Missed yesterday at 09:00: this computer was off or asleep, or Ghost was closed.",
    );
    expect(skipWords({ at: on(6, 9), why: "busy" }, NOW, false)).toBe(
      "Left out today at 09:00: the run before it was still going.",
    );
  });

  it("asks for a look at the most pressing thing alone", () => {
    expect(remark(schedule({ last: run() }), NOW)).toBeNull();
    const failed = run({ state: "failed", error: "The agent did not start." });
    const skipped = { at: on(5, 9), why: "missed" } as const;
    expect(remark(schedule({ skipped }), NOW)?.text).toContain("Missed yesterday");
    expect(remark(schedule({ skipped, last: failed }), NOW)).toEqual({
      tone: "red",
      text: "The agent did not start.",
    });
    const waiting = schedule({ skipped, last: failed, waiting: "others" });
    expect(remark(waiting, NOW)?.tone).toBe("amber");
    const stopped = {
      why: "failed",
      at: NOW,
      text: "Its last three runs failed.",
      unseen: true,
    } as const;
    expect(remark({ ...waiting, stopped }, NOW)).toEqual({
      tone: "red",
      text: "Ghost switched it off. Its last three runs failed.",
    });
    expect(switchedOff(listOf(schedule(), schedule({ id: "two", stopped })))).toHaveLength(1);
    expect(switchedOff(listOf(schedule({ stopped: { ...stopped, unseen: false } })))).toHaveLength(
      0,
    );
    expect(switchedOff(null)).toHaveLength(0);
  });
});

describe("the row and the page's head", () => {
  it("says when, where and when that is next", () => {
    expect(rowWords(schedule(), false, NOW, false)).toBe(
      "Weekdays at 09:00 · Ghost · next tomorrow at 09:00",
    );
    expect(rowWords(schedule({ next_at: on(11, 9) }), true, NOW, false)).toBe(
      "Weekdays at 09:00 · Ghost / ghost · next on Monday at 09:00",
    );
    // Off, it has no next time; one whose project is gone has no place.
    expect(rowWords(schedule({ enabled: false, next_at: null }), false, NOW, false)).toBe(
      "Weekdays at 09:00 · Ghost",
    );
    const gone = { project_name: null, folder_name: null, next_at: null };
    expect(rowWords(schedule(gone), true, NOW, false)).toBe("Weekdays at 09:00");
    // One that is due and waits says so in its remark, not as a time gone by.
    expect(
      rowWords(schedule({ next_at: NOW - 60_000, waiting: "others" }), false, NOW, false),
    ).toBe("Weekdays at 09:00 · Ghost");
  });

  it("knows which run is still going", () => {
    expect(going(schedule())).toBe(false);
    for (const state of ["starting", "queued", "working", "needs_you"] as const)
      expect(going(schedule({ last: run({ state, ended_at: null }) })), state).toBe(true);
    for (const state of ["done", "failed", "stopped"] as const)
      expect(going(schedule({ last: run({ state }) })), state).toBe(false);
  });

  it("names the one that starts next", () => {
    const later = schedule({ id: "later", name: "Later", next_at: on(8, 9) });
    expect(standsWords(listOf(later, schedule()), NOW, false)).toBe(
      "Next: tomorrow at 09:00, Morning triage",
    );
    // One that is due and waits for another to be done does not start next at a time.
    const waits = schedule({ id: "waits", name: "Waits", next_at: on(6, 10), waiting: "others" });
    expect(standsWords(listOf(waits, later), NOW, false)).toBe("Next: Friday at 09:00, Later");
    const off = schedule({ enabled: false, next_at: null });
    expect(standsWords(listOf(off), NOW)).toBe("Every schedule is off.");
    const none = "Work that starts by itself: at a time, or when something is sent.";
    expect(standsWords(listOf(waits, off), NOW)).toBe(none);
    expect(standsWords(listOf(), NOW)).toBe(none);
    expect(standsWords(null, NOW)).toBe(none);
  });
});

describe("the form", () => {
  it("reads a time as the field gives it and as a person types it", () => {
    expect(timeOf("09:00")).toEqual({ hour: 9, minute: 0 });
    expect(timeOf(" 21.30 ")).toEqual({ hour: 21, minute: 30 });
    expect(timeOf("09:00:00")).toEqual({ hour: 9, minute: 0 });
    expect(timeOf("9 pm")).toEqual({ hour: 21, minute: 0 });
    expect(timeOf("9:30 P.M.")).toEqual({ hour: 21, minute: 30 });
    expect(timeOf("12 am")).toEqual({ hour: 0, minute: 0 });
    expect(timeOf("12:15pm")).toEqual({ hour: 12, minute: 15 });
    for (const wrong of ["", "9", "24:00", "09:60", "13 pm", "0 am", "09:00 m", "noon", "9:5"])
      expect(timeOf(wrong), wrong).toBeNull();
  });

  it("says when from what is chosen, and nothing while that is not said", () => {
    expect(whenOf(NEW_SCHEDULE)).toEqual(at(9, 0, WEEKDAYS));
    expect(whenOf({ ...NEW_SCHEDULE, often: "daily" })).toEqual(at(9, 0, EVERY_DAY));
    expect(whenOf({ ...NEW_SCHEDULE, often: "days", days: [6] })).toEqual(at(9, 0, [6]));
    expect(whenOf({ ...NEW_SCHEDULE, often: "hours", hours: "3" })).toEqual(every(180));
    expect(whenOf({ ...NEW_SCHEDULE, often: "minutes", minutes: "45" })).toEqual(every(45));
    expect(whenOf({ ...NEW_SCHEDULE, time: "" })).toBeNull();
    expect(whenOf({ ...NEW_SCHEDULE, often: "hours", hours: "1.5" })).toBeNull();
    expect(whenOf({ ...NEW_SCHEDULE, often: "minutes", minutes: "" })).toBeNull();
  });

  it("opens on what was saved and saves the same again", () => {
    for (const when of [
      at(9, 5, WEEKDAYS),
      at(23, 0, EVERY_DAY),
      at(7, 0, [1, 5]),
      every(120),
      every(45),
    ]) {
      const saved = schedule({ when, model: "opus", effort: "high", chat: "same" });
      expect(inputOf(draftOf(saved), true)).toEqual({
        id: "one",
        name: "Morning triage",
        message: "Read the new issues",
        folder_id: "folder",
        agent_id: "claude-code",
        model: "opus",
        effort: "high",
        access: "auto_edit",
        when,
        chat: "same",
        worktree: true,
      });
    }
  });

  it("asks for a worktree only where there can be one", () => {
    const draft = draftOf(schedule());
    expect(inputOf(draft, true)?.worktree).toBe(true);
    expect(inputOf(draft, false)?.worktree).toBe(false);
    expect(inputOf({ ...draft, agentId: null }, true)).toBeNull();
  });

  it("makes a copy that is a schedule of its own", () => {
    const copy = draftOf(schedule({ name: "a".repeat(80) }), true);
    expect(copy.id).toBeNull();
    expect(copy.name).toHaveLength(80);
    expect(copy.name.endsWith(" copy")).toBe(true);
    expect(copy.message).toBe("Read the new issues");
  });

  it("names one after the start of what it does, as the core does", () => {
    expect(nameFrom("\n  Look at   the new issues.\nThen label them.")).toBe(
      "Look at the new issues.",
    );
    expect(
      nameFrom("Read every message in the support channel since yesterday and sort them"),
    ).toBe("Read every message in the support channel since");
    expect(nameFrom("a".repeat(200))).toHaveLength(80);
    expect(nameFrom("  \n ")).toBe("");
  });

  it("never starts with full access by itself", () => {
    const all = ["ask", "auto_edit", "full_auto"] as const;
    expect(startingAccess("full_auto", all)).toBe("auto_edit");
    expect(startingAccess("auto_edit", all)).toBe("auto_edit");
    expect(startingAccess("ask", all)).toBe("ask");
    expect(startingAccess("full_auto", ["ask", "full_auto"])).toBe("ask");
    expect(startingAccess("full_auto", ["full_auto"])).toBeNull();
    // More than was chosen for new chats is the person's to give, too.
    expect(startingAccess("ask", ["auto_edit", "full_auto"])).toBeNull();
  });

  it("says what will happen", () => {
    const morning = { next_at: on(7, 9), rests: false };
    const about = { agentName: "Claude Code", runsADay: 20 };
    expect(previewWords(morning, about, NOW, false)).toBe(
      "Next: tomorrow at 09:00. Uses your Claude Code account.",
    );
    expect(
      previewWords(
        { next_at: NOW + 15 * 60_000, rests: true },
        { ...about, agentName: "Codex" },
        NOW,
        false,
      ),
    ).toBe("Next: in 15 minutes. Uses your Codex account. It rests after 20 runs in 24 hours.");
    // One the person switched off stays off when it is saved, and the line does not promise a start.
    expect(
      previewWords({ ...morning, next_at: on(11, 9) }, { ...about, off: true }, NOW, false),
    ).toBe(
      "It is off. Switched on now, it would start on Monday at 09:00. Uses your Claude Code account.",
    );
    // The demo has no account.
    expect(previewWords(morning, { ...about, agentName: null }, NOW, false)).toBe(
      "Next: tomorrow at 09:00.",
    );
  });
});

describe("where a new one works, and who does it", () => {
  const folder = (id: string, project: string, change: Partial<ProjectFolder> = {}) =>
    ({ id, project_id: project, display_name: id, folder_state: "ok", ...change }) as ProjectFolder;
  const project = (id: string, folders: ProjectFolder[], change: Partial<ProjectSummary> = {}) =>
    ({ id, name: id, folders, ...change }) as ProjectSummary;
  const projects = [
    project("loose", [folder("alone", "loose")], { loose: true }),
    project("ghost", [
      folder("gone", "ghost", { folder_state: "missing" }),
      folder("app", "ghost"),
      folder("tree", "ghost", { worktree_of: "app" }),
    ]),
    project("notes", [folder("notes-folder", "notes")]),
    project("empty", []),
  ];

  it("offers projects, and no worktree Ghost made", () => {
    const places = placesOf(projects);
    expect(places.map((place) => place.project.id)).toEqual(["ghost", "notes"]);
    expect(places[0]?.folders.map((one) => one.id)).toEqual(["gone", "app"]);
    expect(placeOf(places, "notes-folder")?.project.id).toBe("notes");
    expect(placeOf(places, "tree")).toBeNull();
    expect(placeOf(places, null)).toBeNull();
  });

  it("starts in the project looked at, else in the first that is there", () => {
    const places = placesOf(projects);
    expect(startingFolder(places, "notes")).toBe("notes-folder");
    expect(startingFolder(places, null)).toBe("app");
    expect(startingFolder(places, "a project of another profile")).toBe("app");
    expect(startingFolder([], "ghost")).toBeNull();
  });

  it("goes to the agent chosen for it that can work", () => {
    const agent = (id: string, state = "ready") =>
      ({ id, name: id, availability: { state } }) as AgentEntry;
    const agents = [agent("mock"), agent("claude-code"), agent("codex"), agent("grok", "missing")];
    expect(startingAgent(agents, ["codex", "claude-code"])).toBe("codex");
    expect(startingAgent(agents, [null, "codex"])).toBe("codex");
    expect(startingAgent(agents, ["grok", null])).toBe("claude-code");
    // The demo only where nothing real can work.
    expect(startingAgent(agents, ["mock"])).toBe("claude-code");
    expect(startingAgent([agent("mock"), agent("codex", "missing")], ["codex"])).toBe("mock");
    expect(startingAgent([agent("codex", "missing")], ["codex"])).toBeNull();
  });
});

describe("the window's reading of the list", () => {
  const fake = (answers: (() => Promise<ScheduleList>)[]) => {
    let changed: (() => void) | null = null;
    let reads = 0;
    const api = {
      list: () => {
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        if (!answer) throw new Error("no answer");
        return answer();
      },
      subscribe: (listener: () => void) => {
        changed = listener;
        return () => {
          changed = null;
        };
      },
    } as unknown as SchedulesApi;
    return { api, change: () => changed?.(), heard: () => changed !== null, reads: () => reads };
  };

  it("reads once for all who listen, and again after a change", async () => {
    const first = listOf(schedule());
    const second = listOf(schedule({ enabled: false }));
    const { api, change, heard, reads } = fake([async () => first, async () => second]);
    const store = new SchedulesStore(api);
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    const stopOther = store.subscribe(() => {});
    await store.read();
    // Two were asked for while the first was on its way: one more reading answers both.
    expect(reads()).toBe(2);
    expect(store.getSnapshot().list).toBe(second);
    change();
    await vi.waitFor(() => expect(reads()).toBe(3));
    stop();
    expect(heard()).toBe(true);
    stopOther();
    expect(heard()).toBe(false);
  });

  it("does not draw again for a list that says the same", async () => {
    const { api } = fake([async () => listOf(schedule())]);
    const store = new SchedulesStore(api);
    const listener = vi.fn();
    store.subscribe(listener);
    await store.read();
    const before = store.getSnapshot();
    listener.mockClear();
    await store.read();
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(before);
  });

  it("asks again until the database answers, and says why meanwhile", async () => {
    const list = listOf(schedule());
    const { api } = fake([() => Promise.reject(new Error("Opening")), async () => list]);
    const store = new SchedulesStore(api, [1]);
    const said: (string | null)[] = [];
    store.subscribe(() => said.push(store.getSnapshot().error));
    await vi.waitFor(() => expect(store.getSnapshot()).toEqual({ list, error: null }));
    expect(said).toEqual(["Opening", null]);
  });

  it("answers a change once the list says so, whether it was refused or not", async () => {
    const { api, reads } = fake([async () => listOf(schedule())]);
    const store = new SchedulesStore(api);
    await expect(store.change(async () => "chat")).resolves.toBe("chat");
    expect(reads()).toBe(1);
    await expect(store.change(() => Promise.reject(new Error("No")))).rejects.toThrow("No");
    expect(reads()).toBe(2);
  });
});
