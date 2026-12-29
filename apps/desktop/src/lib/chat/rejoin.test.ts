import { describe, expect, it } from "vitest";
import type { GhostEvent, HistoryPage, ToolUpdate } from "../../bindings";
import { rejoin, reuseTranscript } from "./rejoin";
import { compactHistory, ev, historyPage, items, numbered, sessionInfo } from "./testing";
import { applyEntries, type Entry, type EventEntry, emptyTranscript } from "./transcript";

const CHAT = "c1";
type Told = [string | null, GhostEvent][];

const page = (entries: readonly EventEntry[], extra: Partial<HistoryPage> = {}): HistoryPage =>
  historyPage(CHAT, items(entries), { before_seq: entries[0]?.seq ?? 0, ...extra });
/** As live frames bring them: no turn tag. */
const live = (entries: readonly EventEntry[]): Entry[] =>
  entries.map((entry) => ({ ...entry, turnId: null }));
const seqs = (entries: readonly Entry[] | null) => entries?.map((entry) => entry.seq);

const first: Told = [
  ["t1", ev.turnStarted("t1")],
  ["t1", ev.user("t1.u", "One")],
  ["t1", ev.message("t1.m1", "First")],
  ["t1", ev.turnEnded("t1")],
];
const second: Told = [
  ["t2", ev.turnStarted("t2")],
  ["t2", ev.user("t2.u", "Two")],
  ["t2", ev.message("t2.m1", "Se")],
  ["t2", ev.message("t2.m1", "co")],
];

describe("rejoin", () => {
  it("takes the page as it is when nothing was there", () => {
    const answer = page(numbered(first));
    expect(rejoin([], null, answer, null)).toEqual({
      entries: numbered(first),
      added: null,
      older: false,
    });
  });

  it("adds nothing when nothing happened, however little of it the page holds", () => {
    const all = numbered([...first, ...second]);
    const held = live(all);
    const same = rejoin(held, "t2", page(all.slice(4)), "t2");
    expect(same).toEqual({ entries: held, added: [], older: true });
    expect(same.entries).toBe(held);
  });

  it("adds what was written since to a turn that still runs", () => {
    const all = numbered([...first, ...second]);
    const joined = rejoin(live(all.slice(0, 7)), "t2", page(all.slice(4)), "t2");
    expect(seqs(joined.added)).toEqual([7]);
    expect(seqs(joined.entries)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(joined.older).toBe(true);
  });

  it("reads a turn that ended meanwhile again from its start, for its pieces are merged", () => {
    const all = numbered([
      ...first,
      ...second,
      ["t2", ev.message("t2.m1", "nd")],
      ["t2", ev.turnEnded("t2")],
      ["t3", ev.turnStarted("t3")],
    ]);
    const merged = compactHistory(all);
    // Its last piece has no row of its own any more: only the merged one says all of it.
    expect(merged.some((entry) => entry.seq === 8)).toBe(false);
    const held = live(all.slice(0, 7));
    const joined = rejoin(held, "t2", page(merged.slice(1)), "t3");
    expect(joined.added).toBeNull();
    expect(joined.older).toBe(true);
    const text = applyEntries(emptyTranscript(), joined.entries).items.get("message:t2.m1");
    expect(text).toMatchObject({ text: "Second" });
    expect(joined.entries.slice(0, 4)).toEqual(held.slice(0, 4));
  });

  it("goes by saved events, for a new session gives out the numbers of the others again", () => {
    const held: Entry[] = [
      ...live(numbered(first)),
      { seq: 4, turnId: null, event: { type: "session_updated", ...sessionInfo() } },
      { seq: 5, turnId: null, event: { type: "session_updated", ...sessionInfo() } },
    ];
    const joined = rejoin(held, null, page(numbered([...first, ...second])), "t2");
    expect(seqs(joined.added)).toEqual([4, 5, 6, 7]);
  });

  it("goes by saved events where a tool is at work, for what it says on the way is no row", () => {
    const wrote = (text: string, extra: Partial<ToolUpdate> = {}): GhostEvent =>
      ev.toolUpdate("t2.sh", { content: [{ type: "text", text, truncated: null }], ...extra });
    const told = numbered([
      ...second,
      ["t2", ev.toolCall("t2.sh", { kind: "execute" })],
      ["t2", wrote("1", { partial: true })],
      ["t2", wrote("1 2", { partial: true })],
      ["t2", wrote("1 2 3")],
      ["t2", wrote("1 2 3 4", { partial: true })],
      ["t2", wrote("1 2 3 4 5")],
    ]);
    const saved = told.filter(
      ({ event }) => event.type !== "tool_update" || event.partial !== true,
    );
    // Frames were lost after the first two steps on the way, and after the last one.
    for (const [heard, news] of [
      [6, [7, 9]],
      [7, [7, 9]],
      [8, [9]],
      [9, [9]],
      [10, []],
    ] as const) {
      const joined = rejoin(live(told.slice(0, heard)), "t2", page(saved), "t2");
      expect(seqs(joined.added)).toEqual(news);
      expect(applyEntries(emptyTranscript(), joined.entries).items.get("tool:t2.sh")).toMatchObject(
        {
          content: [{ text: "1 2 3 4 5" }],
        },
      );
    }
  });

  it.each<[string, HistoryPage]>([
    ["more was written than fits it", page(numbered(second, 40))],
    [
      "its rows are other ones",
      page(numbered([...first.slice(0, 3), ["t1", ev.turnEnded("t1", "cancelled")], ...second])),
    ],
    ["a row could not be read", page(numbered([...first, ...second]), { skipped: 1 })],
  ])("is the page alone when %s", (_why, answer) => {
    expect(rejoin(live(numbered(first)), null, answer, "t2")).toEqual({
      entries: answer.items.map((item) => ({
        seq: item.seq,
        turnId: item.turn_id,
        event: item.event,
      })),
      added: null,
      older: false,
    });
  });

  it("is the page alone when it starts inside the turn that ended meanwhile", () => {
    const all = numbered([...first, ...second, ["t2", ev.turnEnded("t2")]]);
    const cut = page(all.slice(6), { cut_turn_id: "t2", has_more: true });
    expect(rejoin(live(all.slice(0, 7)), "t2", cut, null).older).toBe(false);
  });

  it("marks where saving paused, and reads everything again once it goes on", () => {
    const all = numbered([...first, ...second]);
    const paused = rejoin(live(all), "t2", page(all.slice(0, 4), { unsaved_from: 4 }), "t2");
    expect(paused.older).toBe(false);
    expect(paused.entries.at(-1)).toEqual({ seq: 4, gap: true });
    expect(rejoin(paused.entries, null, page(all), "t2").older).toBe(false);
  });
});

describe("reuseTranscript", () => {
  const told = numbered([...first, ...second]);
  const before = applyEntries(emptyTranscript(), live(told));

  it("is the same transcript when a page says the same", () => {
    expect(reuseTranscript(before, applyEntries(emptyTranscript(), told))).toBe(before);
  });

  it("keeps every turn and item that did not change", () => {
    const next = applyEntries(emptyTranscript(), [
      ...told,
      { seq: 8, turnId: "t2", event: ev.message("t2.m1", "nd") },
    ]);
    const reused = reuseTranscript(before, next);
    expect(reused.segments[0]).toBe(before.segments[0]);
    expect(reused.segments[1]).toBe(before.segments[1]);
    expect(reused.items.get("message:t1.m1")).toBe(before.items.get("message:t1.m1"));
    expect(reused.items.get("message:t2.m1")).toMatchObject({ text: "Second" });
    expect(reused.tasks).toBe(before.tasks);
  });
});
