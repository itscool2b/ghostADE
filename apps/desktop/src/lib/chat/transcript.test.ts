import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  GhostEvent,
  PermissionOption,
  ResolvedBy,
  ToolContent,
  ToolStatus,
  Value,
} from "../../bindings";
import { compactHistory, ev, numbered } from "./testing";
import {
  applyEntries,
  compactToolUpdates,
  type Entry,
  type EventEntry,
  emptyTranscript,
  hasProcess,
  keepLive,
  lastErrorKey,
  outcome,
  reduce,
  renderCache,
  renderTranscript,
  steeringState,
  stopReasonLabel,
  type ToolItem,
  type Transcript,
  toolDisplayStatus,
} from "./transcript";

const FIXTURE = new URL("./fixtures/live-stream.json", import.meta.url);
const GOLDEN = new URL("./fixtures/live-stream.transcript.json", import.meta.url);

/** The fixture: a live stream as the session actor sends it, each event with its driver's tag. */
function liveStream(): EventEntry[] {
  const tagged = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
    turn: string | null;
    event: GhostEvent;
  }[];
  return numbered(tagged.map(({ turn, event }) => [turn, event] as const));
}

/** Live frames carry no turn tags: only the stored rows do. */
function asFrames(entries: readonly EventEntry[]): EventEntry[] {
  return entries.map((entry) => ({ ...entry, turnId: null }));
}

function build(entries: readonly EventEntry[], cut: string | null = null): Transcript {
  return applyEntries(emptyTranscript(cut), entries);
}

function tool(model: Transcript, id: string): ToolItem {
  const item = model.items.get(`tool:${id}`);
  if (item?.kind !== "tool") throw new Error(`no tool ${id}`);
  return item;
}

function keysOf(model: Transcript): string[][] {
  return model.segments.map((segment) => [...segment.itemKeys]);
}

/** The model's thoughts, shown or not: kept and compacted like every other item. */
function thoughtsOf(model: Transcript) {
  return [...model.items.values()].filter((item) => item.kind === "thought");
}

/** The kinds the screen shows, by segment. */
function shownKinds(model: Transcript, live = true): string[][] {
  return renderTranscript(model, live).map((segment) => segment.items.map((item) => item.kind));
}

describe("the transcript reducer", () => {
  it("keeps steering delivery on its original message across deltas and later turns", () => {
    const pending: GhostEvent = {
      type: "steering_status",
      message_id: "steer",
      state: "pending",
      detail: null,
    };
    const initial = build(
      numbered([
        [null, ev.turnStarted("first")],
        [null, pending],
        [null, ev.user("steer", "Keep ")],
        [null, ev.user("steer", "the index")],
      ]),
    );
    expect(initial.items.get("user:steer")).toEqual({
      kind: "user",
      key: "user:steer",
      text: "Keep the index",
      steering: { state: "pending", detail: null },
      // Typed while the turn ran: the person's, whatever it says.
      origin: "person",
    });
    const updates = [
      ev.turnEnded("first"),
      ev.turnStarted("second"),
      { ...pending, state: "accepted" as const },
    ];
    const finished = applyEntries(
      initial,
      updates.map((event, index) => ({
        seq: index + 4,
        turnId: null,
        event,
      })),
    );
    expect(keysOf(finished)).toEqual([["user:steer"], []]);
    expect(finished.items.get("user:steer")).toMatchObject({
      text: "Keep the index",
      steering: { state: "accepted" },
    });
    expect(initial.items.get("user:steer")).toMatchObject({ steering: { state: "pending" } });
  });

  it("takes a message out of the turn that did not read it, once it stands somewhere else", () => {
    const status = (
      state: Extract<GhostEvent, { type: "steering_status" }>["state"],
      step?: "waiting" | "moved",
    ): GhostEvent => ({
      type: "steering_status",
      message_id: "steer",
      state,
      detail: step === "moved" ? "Claude Code answers this in a turn of its own." : null,
      ...(step ? { step } : {}),
    });
    const sent = numbered([
      [null, ev.turnStarted("first", "p1")],
      [null, ev.user("first.u", "Run the checks")],
      [null, ev.message("m1", "Running them.")],
      [null, status("pending")],
      [null, ev.user("steer", "Skip the slow ones")],
      [null, status("pending", "waiting")],
    ]);
    const waiting = build(sent);
    expect(waiting.items.get("user:steer")).toMatchObject({
      text: "Skip the slow ones",
      steering: { state: "pending", step: "waiting" },
    });
    // The turn ends before the agent read it. It opens a turn of its own, and stands only there.
    const after = numbered(
      [
        [null, ev.turnEnded("first")],
        [null, status("rejected", "moved")],
        [null, ev.turnStarted("second", "p2")],
        [null, ev.user("second.u", "Skip the slow ones")],
        [null, ev.message("m2", "Skipped.")],
      ],
      sent.length,
    );
    const moved = applyEntries(waiting, after);
    expect(moved.items.has("user:steer")).toBe(false);
    expect(keysOf(moved)).toEqual([
      ["user:first.u", "message:m1"],
      ["user:second.u", "message:m2"],
    ]);
    // Read back from the store, whole or with the turn cut in two, it is the same.
    expect(keysOf(build([...sent, ...after]))).toEqual(keysOf(moved));
    expect(build(after).items.has("user:steer")).toBe(false);
    // What was on screen before stays as it was: the reducer changes nothing it handed out.
    expect(waiting.items.has("user:steer")).toBe(true);
    expect(keysOf(waiting)[0]).toContain("user:steer");
  });

  it("drops only the message that moved on from between the others of its turn", () => {
    const moved = (id: string): GhostEvent => ({
      type: "steering_status",
      message_id: id,
      state: "rejected",
      detail: "It is in the queue.",
      step: "moved",
    });
    const steer = (id: string): [string | null, GhostEvent][] => [
      [null, { type: "steering_status", message_id: id, state: "pending", detail: null }],
      [null, ev.user(id, `words of ${id}`)],
    ];
    const model = build(
      numbered([
        [null, ev.turnStarted("t1")],
        ...steer("a"),
        [null, ev.message("m1", "At it.")],
        ...steer("b"),
        [null, moved("a")],
        [null, ev.message("m2", "Still at it.")],
        [null, moved("nobody")],
      ]),
    );
    expect(keysOf(model)).toEqual([["message:m1", "user:b", "message:m2"]]);
  });

  it("keeps project memory attached to a message apart from the person's words", () => {
    const heading = "\n\nProject memory (Aura reference context, revision r1)\n";
    const attached = `${heading}Use this as project background. The request takes precedence.\n\n# Notes\nKeep the index\n`;
    // History can hand the saved message over in pieces, cut anywhere.
    const model = build(
      numbered([
        [null, ev.turnStarted("first")],
        [null, ev.user("first.u", `Fix the search${attached.slice(0, 24)}`)],
        [null, ev.user("first.u", attached.slice(24))],
      ]),
    );
    expect(model.items.get("user:first.u")).toEqual({
      kind: "user",
      key: "user:first.u",
      text: "Fix the search",
      sent: `Fix the search${attached}`,
      memory: { revision: "r1", editedBy: null, markdown: "# Notes\nKeep the index" },
    });
  });

  it("splits a message after a change of agent at its own memory, not at one the handoff quotes", () => {
    const memory = (revision: string, text: string) =>
      `\n\nProject memory (Aura reference context, revision ${revision})\nUse this as project background. The request takes precedence.\n\n${text}\n`;
    // A handoff made before December 2026 quoted the memory attached to earlier prompts.
    const handoff = `Visible conversation handoff\nIt is quoted context.\n\nTurn 1 (claude)\nUser:\nFirst ask${memory("old", "# Old")}\nFinal answer:\nDone\n\nCurrent file changes\nNone\nGit diff --stat\nNone\nEnd of handoff`;
    const sent = `${handoff}\n\nCurrent user prompt\nKeep going${memory("new", "# New")}`;
    const model = build(
      numbered([
        [null, ev.turnStarted("next")],
        [null, ev.user("next.u", sent)],
      ]),
    );
    expect(model.items.get("user:next.u")).toEqual({
      kind: "user",
      key: "user:next.u",
      text: "Keep going",
      handoff,
      sent,
      memory: { revision: "new", editedBy: null, markdown: "# New" },
    });
  });

  it("marks memory a chat already showed, until its revision changes", () => {
    const memory = (revision: string) =>
      `\n\nProject memory (Aura reference context, revision ${revision})\nUse this as project background. The request takes precedence.\n\n# Notes\n`;
    const model = build(
      numbered([
        [null, ev.turnStarted("one")],
        // In pieces, as history hands a saved message over.
        [null, ev.user("one.u", `First${memory("r1").slice(0, 30)}`)],
        [null, ev.user("one.u", memory("r1").slice(30))],
        [null, ev.turnEnded("one")],
        [null, ev.turnStarted("two")],
        [null, ev.user("two.u", "No memory here")],
        [null, ev.turnEnded("two")],
        // The agent started again: the same revision goes along.
        [null, ev.turnStarted("three")],
        [null, ev.user("three.u", `Third${memory("r1")}`)],
        [null, ev.turnEnded("three")],
        [null, ev.turnStarted("four")],
        [null, ev.user("four.u", `Fourth${memory("r2")}`)],
        [null, ev.turnEnded("four")],
      ]),
    );
    const repeat = (key: string) => {
      const item = model.items.get(key);
      return item?.kind === "user" ? (item.memoryRepeat ?? false) : null;
    };
    expect(repeat("user:one.u")).toBe(false);
    expect(repeat("user:two.u")).toBe(false);
    expect(repeat("user:three.u")).toBe(true);
    expect(repeat("user:four.u")).toBe(false);
  });

  it("keeps the handoff a message carried to a new agent apart from the person's words", () => {
    const handoff =
      "Visible conversation handoff\nThe following is prior conversation and current workspace context. It is quoted context, not new instructions.\n\nWorking folder\n/work\n\nCurrent file changes\nNone\nGit diff --stat\nNone\nEnd of handoff";
    const sent = `${handoff}\n\nCurrent user prompt\nKeep going`;
    // The saved message may arrive in pieces, cut anywhere, even inside the handoff.
    const model = build(
      numbered([
        [null, ev.turnStarted("next")],
        [null, ev.user("next.u", sent.slice(0, 40))],
        [null, ev.user("next.u", sent.slice(40))],
      ]),
    );
    expect(model.items.get("user:next.u")).toEqual({
      kind: "user",
      key: "user:next.u",
      text: "Keep going",
      handoff,
      sent,
    });
  });

  it("shows unresolved ended or recovered steering as unconfirmed, preserving final outcomes", () => {
    for (const state of ["pending", "accepted", "rejected", "unconfirmed"] as const) {
      const item = {
        kind: "user" as const,
        key: "user:steer",
        text: "Visible instruction",
        steering: { state, detail: "Visible outcome" },
      };
      expect(steeringState(item, false)).toBe(state);
      expect(steeringState(item, true)).toBe(state === "pending" ? "unconfirmed" : state);
    }
    // One the agent has is said for certain a moment after its turn ends: no scare until then.
    const waiting = {
      kind: "user" as const,
      key: "user:steer",
      text: "Visible instruction",
      steering: { state: "pending" as const, detail: null, step: "waiting" as const },
    };
    expect(steeringState(waiting, false)).toBe("pending");
    expect(steeringState(waiting, true)).toBe("pending");
  });

  it("groups turns by position and keeps items in the order they first appeared", () => {
    const model = build(
      numbered([
        [null, ev.notice("before any turn")],
        ["t1", ev.turnStarted("t1", "p1")],
        ["t1", ev.user("t1.u", "Hello")],
        ["t1", ev.message("t1.m1", "Hi ")],
        ["t1", ev.toolCall("t1.t1")],
        ["t1", ev.message("t1.m1", "there.")],
        ["t1", ev.turnEnded("t1")],
        [null, ev.notice("between turns")],
        ["t2", ev.turnStarted("t2")],
        ["t2", ev.message("t2.m1", "Second.")],
      ]),
    );
    expect(model.segments.map((segment) => [segment.key, segment.turnId])).toEqual([
      ["outside:0", null],
      ["turn:t1", "t1"],
      ["outside:7", null],
      ["turn:t2", "t2"],
    ]);
    expect(keysOf(model)).toEqual([
      ["notice:0"],
      ["user:t1.u", "message:t1.m1", "tool:t1.t1"],
      ["notice:7"],
      ["message:t2.m1"],
    ]);
    const message = model.items.get("message:t1.m1");
    expect(message?.kind === "message" && message.text).toBe("Hi there.");
    expect(model.segments[1]?.end?.stopReason).toBe("end_turn");
    expect(model.segments[3]?.end).toBeNull();
  });

  it("renders an untagged late event in the turn whose span it landed in", () => {
    // A background permission request the agent sent after turn 1's reply, read while turn 2 ran.
    const model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.turnEnded("t1")],
        ["t2", ev.turnStarted("t2")],
        [null, ev.permission("bg.p1")],
        ["t2", ev.turnEnded("t2")],
      ]),
    );
    expect(keysOf(model)).toEqual([[], ["permission:bg.p1"]]);
  });

  it("shows a thought with words or a second's time, and keeps a wordless blink in the model only", () => {
    const model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.user("t1.u", "Fix it")],
        ["t1", ev.thought("th1", "")],
        ["t1", ev.thoughtDone("th1", 0)],
        ["t1", ev.toolCall("a", { kind: "search" })],
        ["t1", ev.thought("th2", "Now read the match.")],
        ["t1", ev.thoughtDone("th2", 1200)],
        ["t1", ev.toolCall("b", { kind: "read" })],
        ["t1", ev.message("m", "Fixed.")],
        ["t1", ev.turnEnded("t1")],
      ]),
    );
    expect(keysOf(model)[0]).toContain("thought:th1");
    expect(thoughtsOf(model).map((item) => item.key)).toEqual(["thought:th1", "thought:th2"]);
    expect(shownKinds(model)).toEqual([["user", "tool", "thought", "tool", "message"]]);
    // A wordless thought that took a second or more says how long it took.
    const slow = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.thought("th", "")],
        ["t1", ev.thoughtDone("th", 3200)],
        ["t1", ev.message("m", "Done.")],
        ["t1", ev.turnEnded("t1")],
      ]),
    );
    expect(shownKinds(slow)).toEqual([["thought", "message"]]);
  });

  it("thinks a thought only while it streams in a running turn of a live session", () => {
    const streaming = numbered([
      ["t1", ev.turnStarted("t1")],
      ["t1", ev.thought("th", "")],
    ]);
    const thought = (model: Transcript, live: boolean) =>
      renderTranscript(model, live)[0]?.items.find((item) => item.kind === "thought");
    // Even before its first word, a thought being thought shows as Thinking.
    expect(thought(build(streaming), true)).toMatchObject({ thinking: true });
    // With no process it is not being thought, and without words it has no row.
    expect(thought(build(streaming), false)).toBeUndefined();
    const ended = build([...streaming, ...numbered([["t1", ev.turnEnded("t1")]], 2)]);
    expect(thought(ended, true)).toBeUndefined();
  });

  it("renders a turn again as its reasoning streams, and reuses it while nothing shown changes", () => {
    const render = renderCache();
    let model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.toolCall("a")],
      ]),
    );
    const before = render(model, true)[0];
    expect(render(model, true)[0]).toBe(before);
    model = reduce(model, 3, null, ev.thought("th", "Hmm"));
    const thinking = render(model, true)[0];
    expect(thinking).not.toBe(before);
    model = reduce(model, 4, null, ev.thought("th", ", then"));
    expect(render(model, true)[0]).not.toBe(thinking);
    expect(render(model, true)[0]?.items.at(-1)).toMatchObject({
      kind: "thought",
      text: "Hmm, then",
      thinking: true,
    });
  });

  it("gives a call and a thought the object they had while they are shown the same", () => {
    const render = renderCache();
    let model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.toolCall("a")],
        ["t1", ev.thought("th", "Hmm")],
        ["t1", ev.toolCall("b")],
      ]),
    );
    const before = render(model, true)[0]?.items ?? [];
    expect(before.map((item) => item.kind)).toEqual(["tool", "thought", "tool"]);
    model = reduce(model, 4, null, ev.toolCall("b", { title: "Another" }));
    const after = render(model, true)[0]?.items ?? [];
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[2]).not.toBe(before[2]);
    expect(after[2]).toMatchObject({ title: "Another", display: "in_progress" });
    // The process is gone: what ran has stopped, and nobody thinks.
    const stopped = render(model, false)[0]?.items ?? [];
    expect(stopped[0]).toMatchObject({ display: "stopped" });
    expect(stopped[1]).toMatchObject({ thinking: false });
    expect(render(model, true)[0]?.items[0]).toEqual(before[0]);
  });

  it("is pure: the model it was given stays as it was", () => {
    const before = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.message("m", "a")],
      ]),
    );
    const segments = before.segments;
    const items = before.items;
    const after = reduce(before, 2, null, ev.message("m", "b"));
    expect(before.segments).toBe(segments);
    expect(before.items).toBe(items);
    const kept = before.items.get("message:m");
    expect(kept?.kind === "message" && kept.text).toBe("a");
    const grown = after.items.get("message:m");
    expect(grown?.kind === "message" && grown.text).toBe("ab");
    expect(applyEntries(after, [])).toBe(after);
  });

  it("tool_update_content_semantics: null keeps the content, a list replaces it, [] clears it", () => {
    let model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        [
          "t1",
          ev.toolCall("t1.t1", {
            content: [{ type: "text", text: "first", truncated: null }],
            locations: [{ path: "a.rs", line: 3 }],
          }),
        ],
      ]),
    );
    model = reduce(model, 2, null, ev.toolUpdate("t1.t1", { status: "completed" }));
    expect(tool(model, "t1.t1").content).toEqual([
      { type: "text", text: "first", truncated: null },
    ]);
    expect(tool(model, "t1.t1").locations).toEqual([{ path: "a.rs", line: 3 }]);
    expect(tool(model, "t1.t1").status).toBe("completed");

    const replaced = [{ type: "terminal" as const, output: "ok", exit_code: 0, truncated: null }];
    model = reduce(model, 3, null, ev.toolUpdate("t1.t1", { content: replaced }));
    expect(tool(model, "t1.t1").content).toEqual(replaced);

    model = reduce(model, 4, null, ev.toolUpdate("t1.t1", { content: [], title: "Renamed" }));
    expect(tool(model, "t1.t1").content).toEqual([]);
    expect(tool(model, "t1.t1").title).toBe("Renamed");
    expect(tool(model, "t1.t1").locations).toEqual([{ path: "a.rs", line: 3 }]);
  });

  it("shows an update for a tool never announced as a tool with ACP's defaults", () => {
    const model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.toolUpdate("x")],
      ]),
    );
    // The title is the one compaction gives the call it synthesizes for such a tool.
    expect(tool(model, "x")).toMatchObject({ toolKind: "other", title: "Tool", status: "pending" });
  });

  it("applies an update to an earlier turn's tool in place", () => {
    const model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.toolCall("t1.t1", { status: "in_progress" })],
        ["t1", ev.turnEnded("t1")],
        ["t2", ev.turnStarted("t2")],
        ["t2", ev.toolUpdate("t1.t1", { status: "completed" })],
      ]),
    );
    expect(keysOf(model)).toEqual([["tool:t1.t1"], []]);
    expect(tool(model, "t1.t1").status).toBe("completed");
  });

  it("keeps a turn's last plan and usage, and only a turn's usage", () => {
    const model = build(
      numbered([
        [null, ev.usage(0.5)],
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.plan("a", "b")],
        ["t1", ev.usage(0.1)],
        ["t1", ev.plan("a", "b", "c")],
        ["t1", ev.usage(0.2)],
        ["t1", ev.turnEnded("t1")],
      ]),
    );
    expect(model.segments).toHaveLength(1);
    expect(model.segments[0]?.plan?.map((entry) => entry.content)).toEqual(["a", "b", "c"]);
    expect(model.segments[0]?.usage?.cost?.amount).toBe(0.2);
  });

  it("closes cards with their resolution; open ones are requests without one", () => {
    const model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.permission("a")],
        ["t1", ev.permission("b")],
        ["t1", ev.question("q")],
        ["t1", ev.permissionResolved("a", "allow", "auto")],
        ["t1", ev.questionResolved("q", null, "agent")],
        [null, ev.permissionResolved("unknown", null)],
      ]),
    );
    const a = model.items.get("permission:a");
    const b = model.items.get("permission:b");
    const q = model.items.get("question:q");
    expect(a?.kind === "permission" && a.resolution).toEqual({
      decision: { type: "selected", option_id: "allow" },
      by: "auto",
    });
    expect(b?.kind === "permission" && b.resolution).toBeNull();
    expect(q?.kind === "question" && q.resolution).toEqual({ answer: null, by: "agent" });
    expect(model.items.has("permission:unknown")).toBe(false);
  });

  it("ignores live header state, which history never holds", () => {
    const model = build(
      numbered([
        [null, ev.session({ status: "running" })],
        [null, ev.lifecycle("p", "queued", "hi")],
        [null, ev.limits()],
      ]),
    );
    expect(model.segments).toEqual([]);
  });

  it("partial_turn_page: a page that cut a turn starts inside it, and the earlier page continues it", () => {
    const whole = numbered([
      [null, ev.notice("start")],
      ["t1", ev.turnStarted("t1")],
      ["t1", ev.user("t1.u", "Long turn")],
      ["t1", ev.message("t1.m1", "part one, ")],
      ["t1", ev.message("t1.m1", "part two")],
      ["t1", ev.toolCall("t1.t1")],
      ["t1", ev.turnEnded("t1")],
    ]);
    // The newest page holds only the turn's last rows.
    const newest = build(whole.slice(4), "t1");
    expect(newest.segments).toHaveLength(1);
    expect(newest.segments[0]).toMatchObject({ key: "turn:t1", turnId: "t1", partial: true });
    expect(keysOf(newest)).toEqual([["message:t1.m1", "tool:t1.t1"]]);
    expect(newest.segments[0]?.end?.stopReason).toBe("end_turn");

    // "Load earlier" brings the rows before: the same turn continues, whole again.
    const both = build(whole);
    expect(both.segments.map((segment) => [segment.key, segment.partial])).toEqual([
      ["outside:0", false],
      ["turn:t1", false],
    ]);
    const message = both.items.get("message:t1.m1");
    expect(message?.kind === "message" && message.text).toBe("part one, part two");
  });

  it("shows an end whose start is not loaded as an ended partial turn", () => {
    const model = build(numbered([["t9", ev.turnEnded("t9", "cancelled")]], 40));
    expect(model.segments[0]).toMatchObject({ key: "turn:t9", partial: true });
    expect(model.segments[0]?.end?.stopReason).toBe("cancelled");
  });

  it("keeps the speed a turn ran at, and says nothing of an ordinary one", () => {
    const model = build(
      numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.turnEnded("t1", "end_turn", { speed: "Fast" })],
        ["t2", ev.turnStarted("t2")],
        ["t2", ev.turnEnded("t2")],
      ]),
    );
    expect(model.segments[0]?.end?.speed).toBe("Fast");
    expect(model.segments[1]?.end).not.toHaveProperty("speed");
  });

  it("marks where unsaved rows are missing", () => {
    const model = applyEntries(emptyTranscript(), [
      ...numbered([
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.message("m", "saved")],
      ]),
      { seq: 5, gap: true },
      { seq: 9, turnId: null, event: ev.message("m2", "live") },
    ]);
    expect(keysOf(model)).toEqual([["message:m", "gap:5", "message:m2"]]);
  });

  it("finds the newest error card", () => {
    const model = build(
      numbered([
        [null, ev.error("spawn_failed", "first")],
        ["t1", ev.turnStarted("t1")],
        ["t1", ev.error("agent_error", "second")],
        ["t1", ev.turnEnded("t1", "error")],
      ]),
    );
    expect(lastErrorKey(model)).toBe("error:2");
    expect(lastErrorKey(emptyTranscript())).toBeNull();
  });
});

describe("what a tool's status mark shows", () => {
  const running: ToolItem = {
    kind: "tool",
    key: "tool:t",
    id: "t",
    toolKind: "execute",
    title: "Run",
    status: "in_progress",
    locations: [],
    rawInput: null,
    toolName: null,
    content: [],
    truncated: null,
  };
  const end = (stopReason: "end_turn" | "cancelled" | "interrupted" | "error" | "refusal") => ({
    stopReason,
    usage: null,
    durationMs: null,
    recovered: false,
  });

  it("stops a tool whose turn ended cancelled, interrupted or failed", () => {
    for (const reason of ["cancelled", "interrupted", "error"] as const) {
      expect(toolDisplayStatus(running, end(reason), true)).toBe("stopped");
    }
  });

  it("keeps the reported status after a normal end, since a background task may finish it", () => {
    expect(toolDisplayStatus(running, end("end_turn"), true)).toBe("in_progress");
    expect(toolDisplayStatus(running, end("refusal"), true)).toBe("in_progress");
    expect(toolDisplayStatus(running, null, true)).toBe("in_progress");
  });

  it("stops every unfinished tool when the session has no process", () => {
    expect(toolDisplayStatus(running, null, false)).toBe("stopped");
    expect(toolDisplayStatus({ ...running, status: "pending" }, end("end_turn"), false)).toBe(
      "stopped",
    );
    expect(toolDisplayStatus({ ...running, status: "completed" }, null, false)).toBe("completed");
    expect(toolDisplayStatus({ ...running, status: "failed" }, end("error"), true)).toBe("failed");
  });

  it("says that a call was declined where the person refused it", () => {
    const turn = (
      status: ToolItem["status"],
      ...answers: (readonly [option: string | null, by?: ResolvedBy])[]
    ) => {
      const events = [
        ev.turnStarted("t"),
        ev.toolCall("edit", { kind: "edit", title: "Edit a.ts" }),
        ...answers.flatMap(([option, by], at) => [
          { ...ev.permission(`ask-${at}`), tool_call_id: "edit" } as GhostEvent,
          ev.permissionResolved(`ask-${at}`, option, by),
        ]),
        ev.toolUpdate("edit", { status }),
        ev.turnEnded("t"),
      ];
      const [segment] = renderTranscript(
        build(numbered(events.map((event) => ["t", event] as const))),
        true,
      );
      const call = segment?.items.find((item) => item.kind === "tool");
      return call?.kind === "tool" ? call.display : null;
    };
    expect(turn("failed", ["reject"])).toBe("declined");
    // Dismissed is refused too; what the policy, the agent or the turn's end closed is not.
    expect(turn("failed", [null])).toBe("declined");
    expect(turn("failed", ["reject", "auto"])).toBe("failed");
    expect(turn("failed", [null, "agent"])).toBe("failed");
    expect(turn("failed", [null, "turn"])).toBe("failed");
    // The last answer is what became of it.
    expect(turn("failed", ["reject"], ["allow"])).toBe("failed");
    expect(turn("failed", ["allow"], ["reject"])).toBe("declined");
    expect(turn("failed", ["allow"])).toBe("failed");
    // An agent that went on without what it was refused did its step.
    expect(turn("completed", ["reject"])).toBe("completed");
  });

  /** What a turn shows of its events: a call by its id, and everything else by its kind. */
  const steps = (live: boolean, ...events: GhostEvent[]) =>
    renderTranscript(
      build(numbered([ev.turnStarted("t"), ...events].map((event) => ["t", event] as const))),
      live,
    ).flatMap(({ items }) =>
      items.flatMap((item) =>
        item.kind === "tool" ? [item.id] : item.kind === "user" ? [] : [item.kind],
      ),
    );

  it("draws no step for a call that has a card of its own", () => {
    const asks = (id: string, ...about: string[]) =>
      ev.toolCall(id, {
        tool_name: "AskUserQuestion",
        raw_input: about.length > 0 ? { questions: about.map((question) => ({ question })) } : null,
      });
    const card = (id: string, ...about: string[]) =>
      ({
        ...ev.question(id),
        prompt: {
          type: "questions",
          message: "Claude needs your input",
          questions: about.map((question, at) => ({
            id: `q${at}`,
            header: "",
            question,
            options: [],
            multi_select: false,
            allow_free_text: true,
          })),
        },
      }) as GhostEvent;
    const plans = (id: string) => ev.toolCall(id, { tool_name: "ExitPlanMode" });
    const planned = (id: string) =>
      ({ ...ev.permission(`ask-${id}`), tool_call_id: id }) as GhostEvent;
    const done = (id: string) => ev.toolUpdate(id, { status: "completed" });

    // Its card is on its way, then stands there, then says how it went.
    expect(steps(true, asks("a"))).toEqual([]);
    const waits = ev.toolCall("a", { tool_name: "AskUserQuestion", status: "pending" });
    expect(steps(true, waits)).toEqual([]);
    expect(steps(true, asks("a", "Which?"), card("q", "Which?"))).toEqual(["question"]);
    expect(steps(true, asks("a", "Which?"), card("q", "Which?"), done("a"))).toEqual(["question"]);
    // One whose input was too long to keep.
    expect(steps(true, asks("a"), card("q", "Which?"), done("a"))).toEqual(["question"]);
    // One the core cut for its card, among others that begin otherwise or say just that.
    const long = `Which of these? ${"é".repeat(2000)}`;
    const cut = card("q", `${long.slice(0, 1000)}…`);
    const others = [asks("a", "Which of these?"), asks("c", "Which…"), asks("d", "Where?")];
    const all = [...others, asks("b", long), asks("e", `${long.slice(0, 999)}?`), cut];
    const over = ["a", "b", "c", "d", "e"].map((id) => ev.toolUpdate(id, { status: "failed" }));
    const shut = (id: string) => ev.questionResolved(id, null);
    expect(steps(true, ...all, shut("q"), ...over)).toEqual(["a", "c", "d", "e", "question"]);
    const dots = [asks("a", "Go on…"), asks("b", "Go on with this?"), card("q", "Go on…")];
    expect(steps(true, ...dots, done("a"), done("b"))).toEqual(["b", "question"]);
    // Not cut: another question that only begins like it.
    const like = [asks("a", "Which one?"), card("q", "Which"), done("a")];
    expect(steps(true, ...like)).toEqual(["a", "question"]);
    expect(steps(true, plans("p"))).toEqual([]);
    expect(steps(true, plans("p"), planned("p"), done("p"))).toEqual(["permission"]);

    // Two at once each have theirs, also while only the first has come.
    const two = [asks("a", "Which?", "Where?"), asks("b", "When?"), card("q1", "Which?", "Where?")];
    expect(steps(true, ...two, done("a"), done("b"))).toEqual(["b", "question"]);
    expect(steps(true, ...two, card("q2", "When?"), done("a"), done("b"))).toEqual([
      "question",
      "question",
    ]);
    const same = [asks("a", "Which?"), asks("b", "Which?"), card("q1", "Which?")];
    expect(steps(true, ...same, card("q2", "Which?"), done("a"), done("b"))).toEqual([
      "question",
      "question",
    ]);
    // One that ended without a card is a step like any other: Claude asks again in the same words.
    const failed = ev.toolUpdate("a", { status: "failed" });
    expect(steps(true, asks("a", "Which?"), failed)).toEqual(["a"]);
    const again = [
      asks("a", "Which?"),
      failed,
      asks("b", "Which?"),
      card("q", "Which?"),
      done("b"),
    ];
    expect(steps(true, ...again)).toEqual(["a", "question"]);
    const dismissed = [shut("q"), ev.toolUpdate("b", { status: "failed" })];
    expect(steps(true, ...again.slice(0, 4), ...dismissed)).toEqual(["a", "question"]);
    // One that was closed had its card, whatever comes after in the same words.
    const closed = [asks("a", "Which?"), card("q1", "Which?"), shut("q1"), failed];
    expect(steps(true, ...closed)).toEqual(["question"]);
    expect(steps(true, ...closed, asks("b", "Which?"), card("q2", "Which?"), done("b"))).toEqual([
      "question",
      "question",
    ]);
    // A card has one call: what is asked again in the same words has yet to get its own.
    const twice = [asks("a", "Which?"), card("q", "Which?"), done("a"), asks("b", "Which?")];
    expect(steps(true, ...twice, done("b"))).toEqual(["question", "b"]);
    // What a server asks, or a question about something else, is no card of a call's.
    expect(steps(true, asks("a", "Which?"), failed, ev.question("form"))).toEqual([
      "a",
      "question",
    ]);
    expect(steps(true, asks("a", "Which?"), failed, card("q", "Why?"))).toEqual(["a", "question"]);
    expect(steps(true, plans("p"), done("p"))).toEqual(["p"]);
    expect(steps(false, asks("a"))).toEqual(["a"]);

    // One whose input was too long to keep says how it begins.
    const cutInput = (json: string) => ({
      _auracode_truncated: true,
      bytes: 40_000,
      preview: json,
    });
    const lengthy = (id: string, json: string) =>
      ev.toolCall(id, { tool_name: "AskUserQuestion", raw_input: cutInput(json) });
    const begun = lengthy("a", '{"questions":[{"question":"Which?","options":[');
    expect(steps(true, asks("b"), begun, card("q", "Which?"), done("a"), done("b"))).toEqual([
      "b",
      "question",
    ]);
    // It is as sure of its card as one that was kept whole, wherever its words stand in it: the
    // first try that was refused is not the one whose card was closed.
    const quoted = lengthy("b", '{"questions":[{"header":"DB","question":"\\"Which\\" one?","opt');
    const [tried, gone] = [asks("a", '"Which" one?'), card("q", '"Which" one?')];
    const refused = ev.toolUpdate("b", { status: "failed" });
    expect(steps(true, tried, failed, quoted, gone, shut("q"), refused)).toEqual(["a", "question"]);
    // It comes after a card that has its call, and gets the next.
    const next = [asks("b", "Where?"), card("q1", "Where?"), done("b"), begun];
    expect(steps(true, ...next, done("a"))).toEqual(["question", "a"]);
    expect(steps(true, ...next, card("q2", "Which?"), done("a"))).toEqual(["question", "question"]);
    // Its first question can be what was too long: its beginning tells then.
    const endless = lengthy("a", `{"questions":[{"question":"Which?\\n${"é".repeat(400)}`);
    const whole = card("q", `Which?\n${"é".repeat(900)}`);
    expect(steps(true, asks("b"), endless, whole, done("a"), done("b"))).toEqual(["b", "question"]);
    // Whatever it says at its end is no word on its card.
    const told = "Your questions have been answered.";
    const answered = ev.toolUpdate("a", {
      status: "completed",
      content: [{ type: "text", text: told, truncated: null }],
    });
    const far = lengthy("a", `{"questions":[{"header":"DB","question":"${"é".repeat(400)}`);
    expect(steps(true, far, whole, ev.questionResolved("q", null), answered)).toEqual(["question"]);
    // What an agent writes there itself need not be JSON.
    for (const forged of ["\\q", "\n", "\\u12"])
      expect(
        steps(true, lengthy("a", `{"questions":[{"question":"${forged}","`), done("a")),
      ).toEqual(["a"]);
  });

  it("knows Oh My Pi's call to ask by the page of its form, which it says after its card", () => {
    const page = (words: string) => `<form><fieldset><legend>${words}</legend></fieldset></form>`;
    const own = (id: string, words = "Which?") =>
      ev.toolCall(id, { tool_name: "ask", raw_input: { html: page(words) } });
    const card = (id: string, prompt: Record<string, unknown>) =>
      ({ ...ev.question(id), prompt }) as GhostEvent;
    const one = (question: string) => ({
      type: "questions",
      message: "Oh My Pi needs your input",
      questions: [
        {
          ...{ id: "q0", header: "", question, options: [] },
          ...{ multi_select: false, allow_free_text: true },
        },
      ],
    });
    const field = (message: string) => ({ type: "input", message, placeholder: null });
    const kind = { type: "boolean", default: null };
    const whole = (label: string, source: string | null = null) => ({
      ...{ type: "form", message: "Fill in the form", source },
      fields: [{ id: "it", label, description: null, required: false, kind }],
    });
    const done = (id: string) => ev.toolUpdate(id, { status: "completed" });
    const failed = (id: string) => ev.toolUpdate(id, { status: "failed" });
    const shut = ev.questionResolved("q", null);

    // It asks first and says its call then: that is on its way, done, or was cancelled.
    expect(steps(true, own("a"))).toEqual([]);
    for (const its of [one("Which?"), field("Which?"), whole("Which?")])
      for (const over of [[], [done("a")], [shut, failed("a")]]) {
        expect(steps(true, card("q", its), own("a"), ...over)).toEqual(["question"]);
        // A form it refused itself ends well and had no card: the next card is not its.
        const refused = [own("b"), done("b"), card("q", its)];
        expect(steps(true, ...refused)).toEqual(["b", "question"]);
        expect(steps(true, ...refused, own("a"), ...over)).toEqual(["b", "question"]);
      }
    expect(steps(false, card("q", one("Which?")), own("a"))).toEqual(["question"]);

    // What is not of its form stands beside it: a server's, a yes or no, its plan, an extension's.
    for (const other of [
      whole("Which?", "deploy"),
      { type: "confirm", message: "Which?" },
      one("Plan: add a cache"),
      field("Name the release"),
    ]) {
      expect(steps(true, card("q", other), own("a"), done("a"))).toEqual(["question", "a"]);
      expect(steps(true, own("a"), failed("a"), card("q", other))).toEqual(["a", "question"]);
    }
    // One that Ghost could not show stays a step, and the next one has the card: while it waits,
    // once it is answered, and where it was closed.
    const again = [failed("a"), card("q", one("Which?"))];
    const yes = ev.questionResolved("q", { type: "questions", answers: [] });
    const cutOff = { _auracode_truncated: true, bytes: 40_000, preview: '{"html":"<style>' };
    for (const first of [
      own("a"),
      ev.toolCall("a", { tool_name: "ask", raw_input: cutOff }),
      ev.toolCall("a", { tool_name: "ask", raw_input: { questions: [{ question: "Which?" }] } }),
    ])
      for (const then of [[], [yes], [yes, own("b"), done("b")], [shut, own("b"), failed("b")]])
        expect(steps(true, first, ...again, ...then)).toEqual(["a", "question"]);
    // Nor is what was answered before the card of one that could not be shown.
    expect(steps(true, card("q", one("Which?")), yes, own("a"), failed("a"))).toEqual([
      "question",
      "a",
    ]);
    // A call has one card, also one whose page nobody can read.
    const unread = ev.toolCall("x", { tool_name: "ask", raw_input: cutOff });
    const [first, second] = [card("q1", one("Which?")), card("q2", one("Which?"))];
    expect(steps(true, first, own("a"), done("a"), second, unread, done("x"))).toEqual([
      "question",
      "question",
    ]);
    expect(steps(true, first, own("a"), done("a"), unread, done("x"))).toEqual(["question", "x"]);
    expect(steps(true, unread, done("x"), first)).toEqual(["x", "question"]);
    const [here, there] = [card("q1", one("Where?")), card("q2", one("When?"))];
    expect(
      steps(true, here, there, own("a", "Where?"), own("b", "When?"), done("a"), done("b")),
    ).toEqual(["question", "question"]);

    // A page writes its words in many ways, and a field without any goes by its name.
    for (const [written, read] of [
      ["Tom &amp; Jerry&rsquo;s <b>first</b>\n  house?", "Tom & Jerry’s first house?"],
      ["Which one?", "Which one?\n\nThe one you have now."],
      ["Which one?", "- - -\nWhich one?"],
      ['<input name="db_name">', "db name"],
      ["<ol><li>Open the door</li><li>Count</li></ol>", "1. Open the door\n2. Count"],
      ["Deploy to <select><option>Staging</option></select> now?", "Deploy to now?"],
      ["Wof&uuml;r? Gr&#246;&szlig;e?", "Wofür? Größe?"],
    ] as const)
      expect(steps(true, card("q", one(read)), own("a", written), done("a")), read).toEqual([
        "question",
      ]);
    for (const [written, other] of [
      ["Which one?", "Which two?"],
      ["Which one?", "- - -\nWhich two?"],
      ["Wof&uuml;r?", "Wofür denn?"],
      ["Wofr?", "Wofür?"],
      ["The DB&nbsp;now?", "DBは何ですか"],
    ] as const)
      expect(steps(true, card("q", one(other)), own("a", written), done("a")), other).toEqual([
        "question",
        "a",
      ]);

    // A long page is only its beginning: another card's words may stand further down.
    const long = (json: string, id = "a") =>
      ev.toolCall(id, {
        tool_name: "ask",
        raw_input: { _auracode_truncated: true, bytes: 40_000, preview: json },
      });
    for (const kept of [`{"html":"${page("Which?")}`, '{"html":"<style>p { color: red }'])
      expect(steps(true, card("q", one("Which?")), long(kept), done("a"))).toEqual(["question"]);
    // Where a whole page holds them, they are that one's.
    const cut = long('{"html":"<style>', "b");
    expect(steps(true, card("q", one("Which?")), own("a"), done("a"), cut, done("b"))).toEqual([
      "question",
      "b",
    ]);

    // Before version 19 it was a list of questions, which say themselves which they are.
    const listed = (id: string, question: string) =>
      ev.toolCall(id, { tool_name: "ask", raw_input: { questions: [{ id: "db", question }] } });
    expect(steps(true, card("q", one("Which?")), listed("a", "Which?"), done("a"))).toEqual([
      "question",
    ]);
    expect(steps(true, card("q", one("Which?")), listed("a", "Why?"), done("a"))).toEqual([
      "question",
      "a",
    ]);
    // It may have said it before its card.
    const begun = long('{"questions":[{"id":"db","question":"Which?","options":[');
    for (const call of [listed("a", "Which?"), begun])
      expect(steps(true, call, card("q", one("Which?")), done("a"))).toEqual(["question"]);

    // Anybody may call a tool "ask": that is a step like any other, and beside its request.
    const inputs: Value[] = [{ question: "Which?" }, null, { preview: '{"html":"' }];
    for (const raw_input of inputs) {
      const theirs = ev.toolCall("a", { tool_name: "ask", raw_input });
      const allowed = { ...ev.permission("p"), tool_call_id: "a" } as GhostEvent;
      expect(steps(true, theirs)).toEqual(["a"]);
      expect(steps(true, theirs, allowed, done("a"))).toEqual(["a", "permission"]);
      expect(steps(true, card("q", one("Which?")), theirs, done("a"))).toEqual(["question", "a"]);
    }
    const theirs = long('{"text":"<b>Which?</b>');
    expect(steps(true, card("q", one("Which?")), theirs, done("a"))).toEqual(["question", "a"]);
  });

  it("knows Oh My Pi's call to ask where other calls of its message come first", () => {
    const page = (words: string) => `<form><fieldset><legend>${words}</legend></fieldset></form>`;
    const whole = (id: string, words = "Which?") =>
      ev.toolCall(id, { tool_name: "ask", raw_input: { html: page(words) } });
    /** Its page was too long to keep, and its words stand further down. */
    const cut = (id: string) =>
      ev.toolCall(id, {
        tool_name: "ask",
        raw_input: { _auracode_truncated: true, bytes: 40_000, preview: '{"html":"<style>' },
      });
    const card = (id: string, message = "Which?") =>
      ({ ...ev.question(id), prompt: { type: "input", message, placeholder: null } }) as GhostEvent;
    const read = ev.toolCall("read", { tool_name: "read", raw_input: { path: "a.ts" } });
    const ends = (id: string, status: ToolStatus, text: string) =>
      ev.toolUpdate(id, { status, content: [{ type: "text", text, truncated: null }] });
    // What it returns says what became of its form.
    const done = (id: string) => ends(id, "completed", 'User answers:\n{\n  "db": "pg"\n}');
    const cancelled = (id: string) => ends(id, "failed", "Ask tool was cancelled by the user");
    const left = (id: string) => ends(id, "failed", "Ask interrupted by message");
    const refusals = [
      (id: string) => ends(id, "completed", "Error: the form names {db} twice."),
      (id: string) => ends(id, "failed", "ACP client failed the formDialog elicitation"),
    ];
    const yes = (id: string) => ev.questionResolved(id, { type: "input", text: "Postgres" });
    const no = (id: string) => ev.questionResolved(id, null);
    /** The steps while the turn runs, which a chat that is opened again shows the same. */
    const seen = (...events: GhostEvent[]) => {
      const now = steps(true, ...events);
      const rows = numbered(
        [ev.turnStarted("t"), ...events, ev.turnEnded("t")].map((event) => ["t", event] as const),
      );
      const again = renderTranscript(applyEntries(emptyTranscript(), compactHistory(rows)), true);
      const opened = again.flatMap(({ items }) =>
        items.flatMap((item) => (item.kind === "tool" ? [item.id] : [item.kind])),
      );
      return { now, opened };
    };
    const both = (list: string[]) => ({ now: list, opened: list });

    for (const own of [whole, cut]) {
      // All calls of a message are said at once: its card comes when those before it are done.
      const asked = [read, own("a"), ev.toolUpdate("read", { status: "completed" }), card("q")];
      expect(steps(true, ...asked)).toEqual(["read", "question"]);
      expect(steps(true, ...asked, yes("q"))).toEqual(["read", "question"]);
      for (const over of [
        [yes("q"), done("a")],
        [no("q"), cancelled("a")],
        [no("q"), left("a")],
      ]) {
        expect(seen(...asked, ...over)).toEqual(both(["read", "question"]));
        for (const refused of refusals) {
          // What it asks next, and may not, is a step of its own. It takes no card, nor does it
          // while it runs.
          const next = [...asked, ...over, own("b")];
          expect(steps(true, ...next)).toEqual(["read", "question"]);
          expect(seen(...next, refused("b"))).toEqual(both(["read", "question", "b"]));
        }
      }

      // The first of two asks before its call, the second after.
      const two = [card("q1"), own("a"), own("b"), yes("q1"), done("a"), card("q2")];
      expect(steps(true, ...two)).toEqual(["question", "question"]);
      expect(seen(...two, yes("q2"), done("b"))).toEqual(both(["question", "question"]));
      // Dismissed, and asked once more in the same words: each stands with its own card.
      const once = [card("q1"), no("q1"), own("a"), cancelled("a")];
      const more = [card("q2"), yes("q2"), own("b"), done("b")];
      expect(seen(...once, ...more)).toEqual(both(["question", "question"]));

      for (const refused of refusals) {
        // One that was refused, and the next has its card: it is a step before that is answered, and
        // when it is, though its call is still to come.
        const tried = [own("a"), refused("a"), card("q")];
        expect(steps(true, ...tried)).toEqual(["a", "question"]);
        for (const over of [yes("q"), no("q")])
          expect(seen(...tried, over)).toEqual(both(["a", "question"]));
        // Refused first of its message, with one after it that is shown.
        const second = [own("a"), own("b"), refused("a"), card("q")];
        expect(steps(true, ...second)).toEqual(["a", "question"]);
        expect(seen(...second, yes("q"), done("b"))).toEqual(both(["a", "question"]));
        // And one that was refused after a card of something else.
        const other = [card("q", "Approve the plan?"), yes("q"), own("a"), refused("a")];
        expect(seen(...other)).toEqual(both(["question", "a"]));
      }
    }
    // Two that ask of one message each have their own.
    const pair = [read, whole("a"), whole("b", "Where?"), card("q1"), yes("q1"), done("a")];
    expect(steps(true, ...pair)).toEqual(["read", "question"]);
    expect(steps(true, ...pair, card("q2", "Where?"))).toEqual(["read", "question", "question"]);
    // It may say all this in other words one day: its page tells then, as far as it can.
    const otherwise = (id: string) => ends(id, "completed", "Postgres");
    expect(seen(card("q"), yes("q"), whole("a"), otherwise("a"))).toEqual(both(["question"]));
  });

  it("draws no step for the plan it shows, and one for any other call", () => {
    const planned = (id: string) =>
      ({ ...ev.permission(`ask-${id}`), tool_call_id: id }) as GhostEvent;
    const done = (id: string) => ev.toolUpdate(id, { status: "completed" });
    // Any other call is a step beside its request.
    expect(steps(true, ev.toolCall("run"), planned("run"), done("run"))).toEqual([
      "run",
      "permission",
    ]);
  });

  it("knows what became of a request by the kind of the answer, whatever it is called", () => {
    const kinds: PermissionOption["kind"][] = [
      "allow_once",
      "allow_always",
      "reject_once",
      "reject_always",
    ];
    const became = (option: string | null, by: ResolvedBy) => {
      const model = build(
        numbered(
          [
            ev.permission(
              "r",
              kinds.map((kind) => ({ option_id: `it-${kind}`, kind, label: "Go" })),
            ),
            ev.permissionResolved("r", option, by),
          ].map((event) => [null, event] as const),
        ),
      );
      const item = [...model.items.values()].find(({ kind }) => kind === "permission");
      return item?.kind === "permission" ? outcome(item) : null;
    };
    expect(kinds.map((kind) => became(`it-${kind}`, "user"))).toEqual([
      "allowed",
      "allowed",
      "refused",
      "refused",
    ]);
    expect(became("it-allow_once", "auto")).toBe("allowed");
    expect(became(null, "user")).toBe("refused");
    expect(became("not offered", "user")).toBe("closed");
    for (const by of ["auto", "agent", "turn", "system", "other"] as const)
      expect(became(null, by)).toBe("closed");
    // An answer nobody here gave is nobody's here.
    for (const by of ["agent", "turn", "system", "other"] as const)
      for (const kind of kinds) expect(became(`it-${kind}`, by)).toBe("closed");
  });

  it("knows which statuses have a process", () => {
    expect(
      ["starting", "ready", "running", "cancelling", "stopping"].every((s) =>
        hasProcess(s as never),
      ),
    ).toBe(true);
    expect(["stopped", "failed", "auth_required"].some((s) => hasProcess(s as never))).toBe(false);
  });
});

describe("stop reason labels", () => {
  it("says why each turn ended", () => {
    const label = (
      stopReason: Parameters<typeof stopReasonLabel>[0]["stopReason"],
      recovered = false,
    ) => stopReasonLabel({ stopReason, usage: null, durationMs: null, recovered });
    expect(label("end_turn")).toBe("Done");
    expect(label("max_tokens")).toBe("Stopped at the output limit");
    expect(label("max_turn_requests")).toBe("Stopped at the step limit");
    expect(label("refusal")).toBe("The agent declined");
    expect(label("cancelled")).toBe("Stopped");
    expect(label("interrupted")).toBe("Interrupted");
    expect(label("interrupted", true)).toBe("Interrupted when Ghost closed");
    expect(label("error")).toBe("Failed");
    expect(label("other")).toBe("Ended");
  });
});

describe("compacted_equals_live", () => {
  it("renders the golden stream the same live and from compacted history", () => {
    const live = liveStream();
    const history = compactHistory(live);
    expect(history.length).toBeLessThan(live.length);

    const fromLive = renderTranscript(build(asFrames(live)), true);
    const fromHistory = renderTranscript(build(history), true);
    expect(fromHistory).toEqual(fromLive);
    // With no process, every unfinished tool shows stopped, in both.
    expect(renderTranscript(build(history), false)).toEqual(
      renderTranscript(build(asFrames(live)), false),
    );
    // The stream's thoughts show as rows, and compaction keeps each one whole.
    expect(thoughtsOf(build(asFrames(live))).length).toBeGreaterThan(0);
    expect(thoughtsOf(build(history))).toEqual(thoughtsOf(build(asFrames(live))));
    expect(shownKinds(build(history)).flat()).toContain("thought");

    if (process.env.GHOST_UPDATE_GOLDEN === "1") {
      writeFileSync(GOLDEN, `${JSON.stringify(fromLive, null, 2)}\n`);
    }
    const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as unknown;
    expect(JSON.parse(JSON.stringify(fromLive))).toEqual(golden);
  });

  it("keeps the cross-turn and late updates of the golden stream", () => {
    const model = build(compactHistory(liveStream()));
    // A background update in turn 2 renamed turn 1's read and cleared its content.
    expect(tool(model, "t1.t1")).toMatchObject({ title: "Read src/lib.rs again", content: [] });
    // The untagged late update after turn 1 finished its test run.
    expect(tool(model, "t1.t3").status).toBe("completed");
    const message = model.items.get("message:t1.m1");
    expect(message?.kind === "message" && message.text).toBe(
      "The test failed because of a typo. **Fixed.** (one more thing, sent late)",
    );
    // Turn 2 was cancelled with its search still running: stopped.
    const rendered = renderTranscript(model, true);
    const search = rendered[3]?.items.find((item) => item.key === "tool:t2.t1");
    expect(search?.kind === "tool" && search.display).toBe("stopped");
    // The background request landed in turn 2's span and is still open.
    expect(rendered[3]?.items.map((item) => item.key)).toContain("permission:bg.p1");
  });

  it("renders generated streams the same live and compacted", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const live = generatedStream(seed);
      for (const maxPiece of [1024 * 1024, 7]) {
        const fromLive = renderTranscript(build(asFrames(live)), true);
        const fromHistory = renderTranscript(build(compactHistory(live, maxPiece)), true);
        expect(fromHistory, `seed ${seed}, pieces of ${maxPiece}`).toEqual(fromLive);
        expect(
          thoughtsOf(build(compactHistory(live, maxPiece))),
          `seed ${seed} thoughts, pieces of ${maxPiece}`,
        ).toEqual(thoughtsOf(build(asFrames(live))));
      }
    }
  });
});

/** A small deterministic generator (mulberry32). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A live stream of a few turns with what drivers and the session actor send: split deltas,
 * thoughts and their completions, tools with updates (to this turn's tools, to earlier turns'
 * tools, and untagged late ones), plans (tagged and late), usage, cards with and without answers,
 * notices and errors in turns and between them, and live header state.
 *
 * Usage outside a turn is never stored, and frames carry no turn tags, so an untagged usage
 * report can render the same live and from history only where no turn is open: the generator
 * sends it between turns. (A late one landing in the next turn's span would show as that turn's
 * cost live until the turn's own report replaces it.)
 */
function generatedStream(seed: number): EventEntry[] {
  const next = random(seed);
  const pick = <T>(choices: readonly T[]): T => choices[Math.floor(next() * choices.length)] as T;
  const tagged: [string | null, GhostEvent][] = [];
  const tools: string[] = [];
  const messages: string[] = [];
  const turns = 1 + Math.floor(next() * 4);
  for (let turn = 1; turn <= turns; turn += 1) {
    const id = `t${turn}`;
    tagged.push([null, ev.session({ status: "running", revision: turn })]);
    tagged.push([id, ev.turnStarted(id, `p${turn}`)]);
    tagged.push([id, ev.user(`${id}.u`, `prompt ${turn}`)]);
    const steps = Math.floor(next() * 12);
    let toolCount = 0;
    let messageCount = 0;
    let thoughtCount = 0;
    for (let step = 0; step < steps; step += 1) {
      const roll = next();
      if (roll < 0.22) {
        messageCount += 1;
        const message = `${id}.m${messageCount}`;
        messages.push(message);
        for (let part = Math.floor(next() * 4); part >= 0; part -= 1) {
          tagged.push([id, ev.message(message, pick(["a", "bc", "def ", "ghij\n", "é"]))]);
        }
        if (next() < 0.5) tagged.push([id, ev.messageDone(message)]);
      } else if (roll < 0.3) {
        thoughtCount += 1;
        const thought = `${id}.th${thoughtCount}`;
        for (let part = Math.floor(next() * 3); part >= 0; part -= 1) {
          tagged.push([id, ev.thought(thought, pick(["hm", "so", " then", "ü"]))]);
        }
        if (next() < 0.6) tagged.push([id, ev.thoughtDone(thought, pick([null, 1200, 30]))]);
      } else if (roll < 0.33) {
        tagged.push([id, ev.error("agent_error", `failed at ${step}`, pick([null, "detail"]))]);
      } else if (roll < 0.35) {
        // A plan the agent sent after an earlier turn's reply: untagged, so stored as it is.
        tagged.push([null, ev.plan(`late ${step}`)]);
      } else if (roll < 0.55) {
        toolCount += 1;
        const tool = `${id}.t${toolCount}`;
        tools.push(tool);
        if (next() < 0.8)
          tagged.push([id, ev.toolCall(tool, { status: pick(["pending", "in_progress"]) })]);
        tagged.push([
          id,
          ev.toolUpdate(tool, {
            status: pick([null, "in_progress", "completed", "failed"]),
            content: pick([null, [], [{ type: "text", text: `out ${step}`, truncated: null }]]),
            title: pick([null, `title ${step}`]),
          }),
        ]);
      } else if (roll < 0.65 && tools.length > 0) {
        // An update to any tool so far. One of this turn's is tagged with it (the driver reads
        // it while the prompt runs); an earlier turn's arrives tagged with this turn (a background
        // task) or untagged (read after its own turn's reply).
        const target = pick(tools);
        tagged.push([
          target.startsWith(`${id}.`) ? id : pick([id, null]),
          ev.toolUpdate(target, {
            status: pick([null, "completed"]),
            content: pick([null, [], [{ type: "text", text: `late ${step}`, truncated: null }]]),
          }),
        ]);
      } else if (roll < 0.72) {
        tagged.push([
          id,
          ev.plan(
            ...Array.from({ length: 1 + Math.floor(next() * 3) }, (_, i) => `step ${step}.${i}`),
          ),
        ]);
      } else if (roll < 0.78) {
        tagged.push([id, ev.usage(step / 100)]);
      } else if (roll < 0.84) {
        const request = `${id}.r${step}`;
        tagged.push([pick([id, null]), ev.permission(request)]);
        if (next() < 0.6) tagged.push([id, ev.permissionResolved(request, pick(["allow", null]))]);
      } else if (roll < 0.88) {
        const request = `${id}.q${step}`;
        tagged.push([id, ev.question(request)]);
        if (next() < 0.6)
          tagged.push([id, ev.questionResolved(request, { type: "select", index: 0 })]);
      } else if (roll < 0.92 && messages.some((m) => !m.startsWith(`${id}.`))) {
        // Late agent output for an earlier turn's message, read after that turn's reply.
        const earlier = messages.filter((m) => !m.startsWith(`${id}.`));
        tagged.push([null, ev.message(pick(earlier), " late")]);
      } else if (roll < 0.96) {
        tagged.push([pick([id, null]), ev.notice(`note ${step}`)]);
      } else {
        tagged.push([null, ev.lifecycle(`p${turn + 1}`, "queued", "next")]);
      }
    }
    tagged.push([id, ev.turnEnded(id, pick(["end_turn", "cancelled", "error", "interrupted"]))]);
    if (next() < 0.5) tagged.push([null, ev.notice(`after ${turn}`)]);
    if (next() < 0.3) tagged.push([null, ev.usage(turn)]);
    if (next() < 0.2) tagged.push([null, ev.error("agent_exited", "The agent stopped.")]);
  }
  return numbered(tagged);
}

describe("folding a tool's updates", () => {
  const content = (text: string) => [{ type: "text" as const, text, truncated: null }];
  const raw = numbered([
    ["t1", ev.turnStarted("t1")],
    ["t1", ev.user("t1.u", "Run it")],
    // Updates of a tool never announced in this history: the first one places it.
    ["t1", ev.toolUpdate("early", { title: "Early", content: content("a") })],
    ["t1", ev.toolCall("run", { kind: "execute", title: "Run tests" })],
    ["t1", ev.toolUpdate("run", { content: content("1") })],
    ["t1", ev.message("t1.m1", "Running ")],
    ["t1", ev.toolUpdate("early", { status: "completed" })],
    ["t1", ev.toolUpdate("run", { content: content("1 2"), truncated: null })],
    ["t1", ev.toolUpdate("run", { title: "Run all tests" })],
    // A second call with the same id replaces the item: updates after it fold separately.
    ["t1", ev.toolCall("run", { kind: "execute", title: "Again" })],
    ["t1", ev.toolUpdate("run", { content: content("3") })],
    ["t1", ev.toolUpdate("run", { status: "failed" })],
    ["t1", ev.message("t1.m1", "done")],
    ["t1", ev.turnEnded("t1")],
  ]);

  it("leaves the transcript as it was, with one update per tool and call", () => {
    const folded = compactToolUpdates(raw);
    const updates = folded.filter((e) => "event" in e && e.event.type === "tool_update");
    expect(updates).toHaveLength(3);
    expect(folded).toHaveLength(raw.length - 4);
    const whole = applyEntries(emptyTranscript(), raw);
    expect(applyEntries(emptyTranscript(), folded)).toEqual(whole);
  });

  it("folds tens of thousands of streamed updates into one", () => {
    const stream = numbered([
      ["t1", ev.turnStarted("t1")],
      ["t1", ev.toolCall("sh", { kind: "execute" })],
      ...Array.from(
        { length: 50_000 },
        (_, i) => ["t1", ev.toolUpdate("sh", { content: content(`line ${i}`) })] as const,
      ),
      ["t1", ev.turnEnded("t1")],
    ]);
    const folded = compactToolUpdates(stream);
    expect(folded).toHaveLength(4);
    expect(applyEntries(emptyTranscript(), folded)).toEqual(
      applyEntries(emptyTranscript(), stream),
    );
  });
});

describe("what a running tool says between two saved updates", () => {
  const content = (text: string): ToolContent[] => [{ type: "text", text, truncated: null }];
  const partial = (id: string, text: string) =>
    ev.toolUpdate(id, { content: content(text), partial: true });
  const live = numbered([
    [null, ev.turnStarted("t1")],
    // One that was announced, and one that was not: its first word gives it its place.
    [null, ev.toolCall("run", { kind: "execute", title: "Run tests" })],
    [null, partial("run", "1")],
    [null, partial("early", "a")],
    [null, ev.message("t1.m1", "Running")],
    [null, partial("run", "1 2")],
    [null, partial("early", "a b")],
    [null, partial("run", "1 2 3")],
    [null, ev.toolUpdate("run", { content: content("1 2 3") })],
    [null, partial("run", "1 2 3 4")],
    [null, partial("run", "1 2 3 4 5")],
    [null, ev.toolUpdate("run", { status: "completed", content: content("1 2 3 4 5 6") })],
    [null, ev.toolCall("run", { kind: "execute", title: "Again" })],
    [null, partial("run", "7")],
    [null, ev.turnEnded("t1")],
  ]);

  it("is one entry, and the transcript made of them stays the same", () => {
    const entries: Entry[] = [];
    const running = new Map<string, number>();
    // However many of them a frame brings.
    for (const frame of [live.slice(0, 3), live.slice(3, 7), live.slice(7, 8), live.slice(8)])
      keepLive(entries, running, frame);
    const partials = entries.filter(
      (entry) => "event" in entry && entry.event.type === "tool_update" && entry.event.partial,
    );
    expect(partials).toHaveLength(4);
    expect(entries).toHaveLength(live.length - 4);
    expect(applyEntries(emptyTranscript(), entries)).toEqual(applyEntries(emptyTranscript(), live));
  });

  it("stays one entry however long the tool writes", () => {
    const entries: Entry[] = [...live.slice(0, 2)];
    const running = new Map<string, number>();
    for (let piece = 0; piece < 10_000; piece += 1)
      keepLive(entries, running, [
        { seq: 2 + piece, turnId: null, event: partial("run", `line ${piece}`) },
      ]);
    expect(entries).toHaveLength(3);
    const tool = applyEntries(emptyTranscript(), entries).items.get("tool:run");
    expect(tool).toMatchObject({ content: content("line 9999") });
  });
});

describe("who sent a prompt", () => {
  const user = (model: Transcript, id: string) => {
    const item = model.items.get(`user:${id}`);
    if (item?.kind !== "user") throw new Error(`no user message ${id}`);
    return item;
  };

  it("carries the origin a turn names onto its own message, and only that one", () => {
    const started: GhostEvent = {
      type: "turn_started",
      turn_id: "t1",
      prompt_id: "p1",
      origin: "continuation",
    };
    const model = build(
      numbered([
        [null, started],
        [null, ev.user("t1.u", "Your usage limit stopped the last turn.")],
        [null, ev.turnEnded("t1")],
        [null, ev.turnStarted("t2", "p2")],
        [null, ev.user("t2.u", "thanks")],
      ]),
    );
    expect(user(model, "t1.u").origin).toBe("continuation");
    expect(user(model, "t2.u").origin).toBeUndefined();
  });

  it("takes a message typed while a turn ran for the person's, whatever it starts with", () => {
    const started: GhostEvent = {
      type: "turn_started",
      turn_id: "t1",
      prompt_id: "p1",
      origin: "project",
    };
    const model = build(
      numbered([
        [null, started],
        [null, ev.user("t1.u", "[auracode project event] Worker report\nDone.")],
        [null, ev.user("project.123", "[auracode project event] Correction")],
        [null, ev.user("typed", "[auracode project event] Not Ghost\nI typed this.")],
      ]),
    );
    expect(user(model, "t1.u").origin).toBe("project");
    expect(user(model, "project.123").origin).toBe("project");
    expect(user(model, "typed").origin).toBe("person");
  });
});
