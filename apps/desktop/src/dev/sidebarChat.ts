import type { GhostEvent } from "../bindings";
import { ev } from "../lib/chat/testing";
import { REQUESTS } from "./requests";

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
