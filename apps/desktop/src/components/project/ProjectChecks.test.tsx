import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CheckRun, CheckState } from "../../bindings";
import { turnCheckRows } from "./ProjectChecks";

const result = (state: CheckState, turn = "turn", chat = "chat"): CheckRun => ({
  id: state,
  project_id: "project",
  chat_id: chat,
  turn_id: turn,
  cause: "turn",
  state,
  reason: null,
  note: null,
  changed: null,
  needs: false,
  tries: 0,
  most: 1,
  sent: false,
  picture: null,
  started_at: 4000,
  ended_at: state === "running" ? null : 17000,
  results: [
    {
      check_id: "test",
      name: "Unit tests",
      command: "pnpm test",
      limit_minutes: 10,
      state,
      exit_code: state === "passed" ? 0 : null,
      terminal_id: null,
      started_at: 4000,
      ended_at: null,
    },
  ],
});

describe("checks at the turn that ran them", () => {
  it("keeps one result for each turn and leaves other chats and manual runs out", () => {
    const lines = turnCheckRows(
      "chat",
      [
        result("failed"),
        result("passed"),
        result("timed_out", "older"),
        result("waiting", "elsewhere", "other-chat"),
        { ...result("running"), turn_id: null, cause: "person" },
      ],
      () => {},
    );
    expect([...lines.keys()]).toEqual(["turn", "older"]);
    expect(renderToStaticMarkup(lines.get("turn"))).toContain("Checks passed · 1 of 1 · 13 s");
    expect(renderToStaticMarkup(lines.get("older"))).toContain("Checks timed out");
  });
  it("shows a command review instead of an ordinary stop, without putting the command into the transcript", () => {
    const lines = turnCheckRows("chat", [{ ...result("stopped"), reason: "command" }], () => {});
    const html = renderToStaticMarkup(lines.get("turn"));
    expect(html).toContain("Review check changes");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain("pnpm test");
  });
  it("keeps a running check free of a final duration", () => {
    const lines = turnCheckRows("chat", [result("running")], () => {});
    const html = renderToStaticMarkup(lines.get("turn"));
    expect(html).toContain("Checks running");
    expect(html).not.toContain(" ms");
  });
});
