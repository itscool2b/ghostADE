import type { ComponentProps, ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { ev, numbered } from "../../lib/chat/testing";
import {
  applyEntries,
  emptyTranscript,
  reduce,
  renderCache,
  type Transcript,
} from "../../lib/chat/transcript";
import { sameTurnRow, type TurnActions, type TurnView } from "./TurnView";
import { isOfTurn, type TurnInput, turnRowsCache } from "./turnRows";

const actions: TurnActions = {
  blobs: new Map(),
  onLoadBlob: () => undefined,
  requests: new Map(),
  onRespondPermission: () => undefined,
  onRespondUi: () => undefined,
  errorActions: () => ({ actions: [] }) as never,
  onStart: () => undefined,
  onShowLog: () => undefined,
  canResume: false,
};
const same = {
  agentId: "claude",
  agentName: "Claude Code",
  active: false,
  live: true,
  actions,
  docked: undefined,
  unfolded: false,
  keepStepsOpen: false,
  groups: new Map(),
  glides: new Map(),
  focusedKey: null,
  tail: undefined,
  stood: false,
  toggles: { fold: () => undefined, group: () => undefined },
} satisfies Omit<TurnInput, "segment">;
const WORKING = { kind: "waiting" } as const;

/** A finished turn, and one that runs: a word, a call, a word, two calls. */
function chat(): Transcript {
  return applyEntries(
    emptyTranscript(null),
    numbered([
      ["t1", ev.turnStarted("t1")],
      ["t1", ev.user("t1.u", "First")],
      ["t1", ev.toolCall("a")],
      ["t1", ev.message("t1.m", "Done")],
      ["t1", ev.turnEnded("t1")],
      ["t2", ev.turnStarted("t2")],
      ["t2", ev.user("t2.u", "Second")],
      ["t2", ev.message("t2.m1", "Looking")],
      ["t2", ev.toolCall("b")],
      ["t2", ev.message("t2.m2", "And")],
      ["t2", ev.toolCall("c")],
      ["t2", ev.toolCall("d")],
    ]),
  );
}

const keysOf = (rows: readonly { readonly key: string }[]) =>
  rows.map((row) => JSON.parse(row.key).slice(1).join("/"));

describe("a turn's rows", () => {
  it("are the ones they were while the turn and all around it are", () => {
    const render = renderCache();
    const rowsOf = turnRowsCache();
    let model = chat();
    const [first, second] = render(model, true);
    if (!first || !second) throw new Error("two turns");
    const finished = rowsOf({ ...same, segment: first });
    const running = rowsOf({ ...same, segment: second, tail: WORKING });
    expect(keysOf(finished.rows)).toEqual(["user:t1.u", "work", "message:t1.m", "footer"]);
    // The running turn is written on: the finished one is not drawn again.
    model = reduce(model, 12, null, ev.message("t2.m3", "More"));
    const next = render(model, true);
    expect(next[0]).toBe(first);
    expect(rowsOf({ ...same, segment: first })).toBe(finished);
    const grown = rowsOf({ ...same, segment: next[1] ?? second, tail: WORKING });
    expect(grown).not.toBe(running);
    expect(keysOf(grown.rows)).toEqual([
      "user:t2.u",
      "message:t2.m1",
      "tool-group/tool:b",
      "message:t2.m2",
      "tool-group/tool:c",
      "message:t2.m3",
      "footer",
    ]);
  });

  it("are made anew for everything they are made of", () => {
    const rowsOf = turnRowsCache();
    const segment = renderCache()(chat(), true)[0];
    if (!segment) throw new Error("a turn");
    const input: TurnInput = { ...same, segment };
    const changes: Partial<TurnInput>[] = [
      { agentId: "codex" },
      { agentName: "Codex" },
      { active: true },
      { live: false },
      { actions: { ...actions } },
      { docked: new Set() },
      { unfolded: true },
      { keepStepsOpen: true },
      { groups: new Map() },
      { glides: new Map() },
      { focusedKey: "x" },
      { tail: WORKING },
      { stood: true },
      { toggles: { ...same.toggles } },
    ];
    // Each is one of them, and none is left out.
    expect(changes.map((change) => Object.keys(change)[0]).sort()).toEqual(
      Object.keys(same).sort(),
    );
    for (const change of changes) {
      const before = rowsOf(input);
      expect(rowsOf({ ...input })).toBe(before);
      expect(rowsOf({ ...input, ...change })).not.toBe(before);
    }
  });

  it("know which of them has the focus, and which keys are of their turn", () => {
    const segments = renderCache()(chat(), true);
    const second = segments[1];
    if (!segments[0] || !second) throw new Error("two turns");
    const focusedKey = JSON.stringify([second.key, "tool:d"]);
    expect(isOfTurn(focusedKey, second)).toBe(true);
    expect(isOfTurn(focusedKey, segments[0])).toBe(false);
    expect(isOfTurn("now", second)).toBe(false);
    // One key may begin as another does.
    expect(isOfTurn(focusedKey, { ...second, key: second.key.slice(0, -1) })).toBe(false);
    const { rows, focused } = turnRowsCache()({
      ...same,
      segment: second,
      tail: WORKING,
      focusedKey,
    });
    expect(focused?.key).toBe(JSON.stringify([second.key, "tool-group", "tool:c"]));
    // The stretch stays open under it.
    expect(keysOf(rows)).toContain("tool:d");
  });
});

describe("a row of a turn that is written on", () => {
  type Row = ComponentProps<typeof TurnView>;
  const rowsOf = (model: Transcript, render = renderCache()): Map<string, Row> => {
    const segment = render(model, true)[1];
    if (!segment) throw new Error("two turns");
    const { rows } = turnRowsCache()({ ...same, segment, tail: WORKING });
    return new Map(
      rows.map((row) => [keysOf([row])[0] ?? "", (row.content as ReactElement<Row>).props]),
    );
  };
  const compare = (before: Map<string, Row>, after: Map<string, Row>, key: string) => {
    const [a, b] = [before.get(key), after.get(key)];
    if (!a || !b) throw new Error(`no row ${key}`);
    return sameTurnRow(a, b);
  };

  it("says the same while another grows", () => {
    const render = renderCache();
    const model = chat();
    const before = rowsOf(model, render);
    const after = rowsOf(reduce(model, 12, null, ev.message("t2.m2", " so on")), render);
    expect(compare(before, after, "user:t2.u")).toBe(true);
    expect(compare(before, after, "message:t2.m1")).toBe(true);
    expect(compare(before, after, "message:t2.m2")).toBe(false);
    // The working line stands under it all.
    expect(compare(before, after, "footer")).toBe(true);
  });

  it("does not once the turn has ended, or its plan is another", () => {
    const render = renderCache();
    const model = chat();
    const before = rowsOf(model, render);
    const ended = rowsOf(reduce(model, 12, null, ev.turnEnded("t2")), render);
    for (const key of ["user:t2.u", "message:t2.m1", "footer"])
      expect(compare(before, ended, key), key).toBe(false);
    const row = before.get("message:t2.m1");
    const footer = before.get("footer");
    if (!row || !footer) throw new Error("rows");
    const plan = { ...row.segment, plan: [] };
    expect(sameTurnRow(row, { ...row, segment: plan })).toBe(true);
    expect(sameTurnRow(footer, { ...footer, segment: plan })).toBe(false);
    // A footer without the working line says all that is known of its turn.
    const { tail: _tail, ...alone } = footer;
    expect(sameTurnRow(alone, { ...alone, segment: { ...row.segment } })).toBe(false);
    expect(sameTurnRow(footer, alone)).toBe(false);
  });
});
