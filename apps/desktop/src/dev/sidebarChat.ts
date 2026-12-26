import type { GhostEvent, PermissionRequest, ResolvedBy, ToolCall, ToolUpdate } from "../bindings";
import { ev } from "../lib/chat/testing";
import { CHOICES, REQUESTS } from "./requests";

const TESTS = "pnpm test -- sidebar";

/**
 * The chat every preview opens on, "Make the sidebar easier to scan". The website shows it on the
 * computer and on a phone at once, so the phone's fixture (apps/web/app/remote/fixture.ts) plays
 * these same turns.
 */
export function sidebarTurn(): GhostEvent[] {
  return [
    ev.turnStarted("first"),
    ev.user("u1", "Make the project list easier to scan, and keep the active chat visible."),
    ev.thought("thought", "I will check the sidebar layout and its existing keyboard behavior."),
    ev.thoughtDone("thought", 2400),
    ev.toolCall("read", {
      title: "Read Sidebar.tsx",
      status: "completed",
      locations: [{ path: "src/components/Sidebar.tsx", line: 18 }],
      content: [
        {
          type: "text",
          text: 'export function Sidebar() {\n  return <nav aria-label="Projects">...</nav>;\n}',
          truncated: null,
        },
      ],
    }),
    ev.toolCall("test", {
      kind: "execute",
      title: TESTS,
      status: "completed",
      content: [
        {
          type: "terminal",
          output: "✓ keeps the selected chat visible\n✓ preserves keyboard focus\n\n2 tests passed",
          exit_code: 0,
          truncated: null,
        },
      ],
    }),
    ev.message(
      "answer",
      'The sidebar now keeps the active chat visible and gives each project a clearer heading.\n\n- **Keyboard focus** stays on the same chat when new activity arrives.\n- **Needs you** collects pending requests without duplicating chats.\n\n```tsx\n<nav aria-label="Projects">\n  <ProjectList selected={chat.id} />\n</nav>\n```\n\nBoth sidebar tests pass.',
    ),
    ev.messageDone("answer"),
    ev.turnEnded("first", "end_turn", { durationMs: 18400 }),
  ];
}

/** What the person asks next. */
export const LAYOUT_REQUEST = "Check the small window layout too.";

/**
 * The next turn: it waits for the person to allow one command, or has their answer and is done.
 * `ask` names another request to wait on (requests.ts).
 */
export function layoutTurn(answered: boolean, ask?: string | null): GhostEvent[] {
  return [
    ev.turnStarted("next"),
    ev.user("u2", LAYOUT_REQUEST),
    ev.toolCall("cmd", { kind: "execute", title: TESTS }),
    {
      ...ev.permission("permission"),
      title: `Run \`${TESTS}\``,
      raw_input: { command: TESTS },
      ...(ask ? REQUESTS[ask] : {}),
    } as GhostEvent,
    ...(answered
      ? [
          ev.permissionResolved("permission", "allow"),
          ev.toolUpdate("cmd", {
            status: "completed",
            content: [
              { type: "terminal", output: "2 tests passed", exit_code: 0, truncated: null },
            ],
          }),
          ev.message(
            "next-answer",
            "The small window holds up. At 960 pixels the open chat stays in view, and long titles keep to one line.\n\nBoth sidebar tests pass.",
          ),
          ev.messageDone("next-answer"),
          ev.turnEnded("next", "end_turn", { durationMs: 9200 }),
        ]
      : []),
  ];
}

/**
 * A turn whose agent asked before each of its steps, done: what became of every question and every
 * request (`?preview=outcomes`, and `/remote?fixture&view=chat-outcomes` on the phone's page).
 */
export function outcomesTurn(): GhostEvent[] {
  const step = (
    id: string,
    call: Partial<ToolCall>,
    request: Partial<PermissionRequest> | undefined,
    [option, by]: readonly [string | null, ResolvedBy],
    end: Partial<ToolUpdate>,
  ): GhostEvent[] => [
    ev.toolCall(id, call),
    { ...ev.permission(`ask-${id}`), ...request, tool_call_id: id } as GhostEvent,
    ev.permissionResolved(`ask-${id}`, option, by),
    ev.toolUpdate(id, end),
  ];
  const printed = (output: string): Partial<ToolUpdate> => ({
    status: "completed",
    content: [{ type: "terminal", output, exit_code: 0, truncated: null }],
  });
  return [
    ev.turnStarted("outcomes"),
    ev.user("u3", "Clear the old snapshots, then run the sidebar tests again."),
    ev.toolCall("choices", {
      kind: "other",
      title: "Ask 2 questions",
      tool_name: "AskUserQuestion",
      raw_input: { questions: CHOICES.map(({ question, header }) => ({ question, header })) },
    }),
    {
      type: "ui_request",
      request_id: "ask-choices",
      prompt: { type: "questions", message: "Claude needs your input", questions: CHOICES },
    },
    ev.questionResolved("ask-choices", {
      type: "questions",
      answers: [
        { question_id: "which", selected: [1], text: null },
        { question_id: "where", selected: [0, 1], text: null },
      ],
    }),
    ev.toolUpdate("choices", { status: "completed" }),
    ...step(
      "snapshots",
      { kind: "execute", title: "Get-ChildItem -Recurse -Filter *.snap | …" },
      REQUESTS.windows,
      ["allow", "user"],
      printed("14 files removed"),
    ),
    ...step(
      "webkit",
      { kind: "execute", title: "pnpm --filter @orbit/web exec playwright test --project=webkit" },
      REQUESTS.rule,
      ["always:0", "user"],
      printed("9 passed"),
    ),
    ...step(
      "css",
      { kind: "edit", title: "Edit src/index.css" },
      REQUESTS.ends,
      ["reject", "user"],
      {
        status: "failed",
        content: [{ type: "text", text: "The user declined this change.", truncated: null }],
      },
    ),
    ...step(
      "dist",
      { kind: "execute", title: "rm -rf dist" },
      REQUESTS.terminal,
      ["allow", "auto"],
      printed(""),
    ),
    ...step(
      "nav",
      { kind: "edit", title: "Edit src/components/Sidebar.tsx" },
      REQUESTS.edit,
      [null, "agent"],
      { status: "failed" },
    ),
    // One that says no more than its title.
    ...step(
      "fonts",
      { kind: "fetch", title: "Open fonts.example.com" },
      { title: "Open fonts.example.com", kind: "fetch", raw_input: null },
      ["allow", "user"],
      { status: "completed" },
    ),
    ev.message(
      "outcomes-answer",
      "The old snapshots are gone and the sidebar tests pass. I left `src/index.css` as it was.",
    ),
    ev.messageDone("outcomes-answer"),
    ev.turnEnded("outcomes", "end_turn", { durationMs: 42_600 }),
  ];
}
