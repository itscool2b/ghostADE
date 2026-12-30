/**
 * A stand-in for a paired computer, so the remote page can be looked at in development without
 * one: `/remote?fixture` on the development server, with `&appearance=light|dark` (the computer's
 * look; else it follows the phone), and `&view=` for a state other than the list: `empty` (no chats yet),
 * `away`, `offline` (no network, and nothing read yet), `unpaired`, `ended`, `pair` (the question a pairing link asks), `chat` (a turn that
 * waits on a permission), `chat-questions` (one that waits on a question; `&ask=plan` and
 * `&ask=confirm` on one of several paragraphs, `&ask=several` on two at once, one of them without
 * choices, `&ask=form` on a form with every kind of field, and `&ask=own-form` on an agent's own),
 * `chat-idle`, `chat-live`, `chat-error`, `chat-images`, `chat-empty`, and
 * `chat-asking` and `chat-answered` (the desktop preview's own chat, before and after an answer;
 * `&ask=` waits on another request, by its name in the desktop's dev/requests.ts), and
 * `chat-outcomes` (one whose agent asked before each step, with what became of every request).
 * Nothing connects anywhere, nothing is stored, and every action that would reach a computer is
 * refused. Only a chat of the list opens and closes again, made up here, so the way in and the way
 * back can be looked at. What happens on the computer meanwhile is played from
 * `window.remoteFixture`. With `&sends` it takes every message.
 *
 * What is round the page: `&installed` opens it as an app, `&offer=prompt` and `&offer=steps` offer
 * to make it one (`&computer`: not on a phone), and `&push=off|on|blocked|home` is how its
 * notifications stand (`&answer=no`: the browser refuses them, `&answer=never`: its question stands
 * unanswered), also from `window.pushFixture`.
 * The page loads this module in development only (pages/remote.tsx), so no build ships it.
 */
import type {
  ChatSummary,
  GhostEvent,
  ProjectFolder,
  ProjectSummary,
  ResolvedBy,
  SessionStatus,
  UiAnswer,
  UiField,
  UiFieldKind,
  UiPrompt,
  WorkspaceChat,
} from "../../../desktop/src/bindings";
import { LONG_CONFIRM, OWN_FORM, PLAN_QUESTION } from "../../../desktop/src/dev/requests";
import { layoutTurn, outcomesTurn, sidebarTurn } from "../../../desktop/src/dev/sidebarChat";
import { ev, numbered, snapshot } from "../../../desktop/src/lib/chat/testing";
import { applyEntries, emptyTranscript } from "../../../desktop/src/lib/chat/transcript";
import type { OpenChat, Phase, RemoteClient, State } from "./client";
import type { Home, HomeState } from "./home";
import { EVERYTHING, type Prefs } from "./kept";
import type { Push, PushState } from "./push";

const now = Date.now();

const chat = (
  id: string,
  title: string,
  agent: readonly [string, string],
  status: SessionStatus,
  minutes: number,
  needs = false,
): WorkspaceChat => {
  const summary: ChatSummary = {
    id,
    title,
    agent_id: agent[0],
    agent_host: { type: "native" },
    agent_name: agent[1],
    folder: "/Users/me/code/orbit",
    folder_state: "ok",
    status,
    needs_attention: needs,
    created_at: now - 9_000_000,
    updated_at: now - minutes * 60_000,
  };
  return {
    chat: summary,
    project_id: id.startsWith("docs") ? "docs" : "orbit",
    folder_id: null,
    pinned: false,
    archived: false,
  };
};

const folder = (projectId: string, name: string): ProjectFolder => ({
  id: `${projectId}-folder`,
  project_id: projectId,
  display_name: name,
  path: `/Users/me/code/${name}`,
  folder_state: "ok",
  unavailable_reason: null,
  kind: "git",
  git_remote_url: null,
  git_default_branch: "main",
});

const project = (id: string, name: string): ProjectSummary => ({
  id,
  name,
  color: null,
  default_agent: null,
  default_model: null,
  folders: [folder(id, name)],
  created_at: 0,
  updated_at: 0,
});

const CLAUDE = ["claude", "Claude Code"] as const;
const CODEX = ["codex", "Codex"] as const;
const PI = ["pi", "Pi"] as const;

const CHATS = [
  chat("a", "Ship the frame pacing fix", CLAUDE, "running", 2, true),
  chat("b", "Tighten the hero spacing", CODEX, "running", 4),
  chat("c", "Update the changelog", PI, "ready", 180),
  chat("d", "Find what blocks a frame", CLAUDE, "failed", 1500),
  chat("e", "Inspect the preference panel", PI, "ready", 2300),
  chat("docs-a", "Rewrite the queue runbook", CODEX, "stopped", 4000),
];

/**
 * A Software Factory worker's chat, open: Ghost sent its assignment, and after a usage limit the
 * short carry-on. Both are Ghost's own words, folded to one quiet line each, never the person's.
 */
function factoryChat(): OpenChat {
  const summary = CHATS[1]?.chat as ChatSummary;
  const started = (turnId: string, origin: "project" | "continuation"): GhostEvent => ({
    type: "turn_started",
    turn_id: turnId,
    prompt_id: null,
    origin,
  });
  const events: GhostEvent[] = [
    started("t1", "project"),
    ev.user(
      "t1.u",
      '[auracode project event] Assignment for worker "hero"\n\nTighten the hero\'s spacing to the 8px grid and check it at 960 by 640.',
    ),
    ev.message("a1", "The hero now sits on the grid: its gaps are 32, 24 and 16."),
    ev.turnEnded("t1"),
    started("t2", "continuation"),
    ev.user(
      "t2.u",
      "Your usage limit stopped the last turn. The session continues now. Carry on with the request above from where you stopped.",
    ),
    ev.message("a2", "Picking up at the 960 by 640 check: the title wraps once, as it should."),
    ev.turnEnded("t2"),
  ];
  const entries = numbered(events.map((event) => [null, event] as const));
  return {
    id: summary.id,
    snapshot: snapshot(summary.id, { chat: summary, open_turn_id: null }),
    transcript: applyEntries(emptyTranscript(null), entries),
    hasMore: false,
    loadingEarlier: false,
  };
}

/** The chat the desktop's preview opens on, which the website shows on both screens at once. */
function sidebarChat(answered: boolean, next: readonly GhostEvent[]): OpenChat {
  const { chat: summary } = chat(
    "sidebar",
    "Make the sidebar easier to scan",
    CLAUDE,
    answered ? "ready" : "running",
    1,
    !answered,
  );
  const events = [...sidebarTurn(), ...next];
  return {
    id: summary.id,
    snapshot: snapshot(summary.id, { chat: summary, open_turn_id: answered ? null : "next" }),
    transcript: applyEntries(
      emptyTranscript(null),
      numbered(events.map((event) => [null, event] as const)),
    ),
    hasMore: false,
    loadingEarlier: false,
  };
}

/** The first chat, open: a turn that ran its steps, had a question answered, and now waits. */
function openChat(empty: boolean): OpenChat {
  const summary = CHATS[0]?.chat as ChatSummary;
  const events: GhostEvent[] = empty
    ? []
    : [
        ev.turnStarted("t1"),
        ev.user("u1", prompt),
        ev.toolCall("read", {
          kind: "read",
          title: "Read FramePacer.ts",
          status: "completed",
          tool_name: "Read",
        }),
        ev.toolCall("grep", {
          kind: "search",
          title: "Search requestAnimationFrame",
          status: "completed",
          tool_name: "Grep",
        }),
        ev.message(
          "m1",
          "The settings page schedules **two** animation frames per scroll event, so the pacer drops every other frame. One `requestAnimationFrame` per event fixes it.",
        ),
        ev.messageDone("m1"),
        {
          type: "ui_request",
          request_id: "q1",
          prompt: { type: "confirm", message: "Run the frame tests after the fix?" },
        },
        ev.questionResolved("q1", { type: "confirm", yes: true }),
        ev.toolCall("edit", {
          kind: "edit",
          title: "Edit FramePacer.ts",
          status: "completed",
          tool_name: "Edit",
        }),
        ev.toolCall("test", {
          kind: "execute",
          title: "pnpm test -- frame",
          status: "pending",
          tool_name: "Bash",
        }),
        {
          type: "permission_requested",
          request_id: "p1",
          tool_call_id: "test",
          title: "pnpm test -- frame",
          kind: "execute",
          raw_input: { command: "pnpm test -- frame" },
          content: [],
          locations: [],
          options: [
            { option_id: "once", kind: "allow_once", label: "Allow once" },
            { option_id: "always", kind: "allow_always", label: "Always allow" },
            { option_id: "reject", kind: "reject_once", label: "Reject" },
          ],
          truncated: null,
        },
      ];
  const entries = numbered(events.map((event) => [empty ? null : "t1", event] as const));
  return {
    id: summary.id,
    snapshot: snapshot(summary.id, { chat: summary, open_turn_id: empty ? null : "t1" }),
    transcript: applyEntries(emptyTranscript(null), entries),
    hasMore: false,
    loadingEarlier: false,
  };
}

/** Every kind of field there is, as an MCP server asks for them. */
function everyField(): UiPrompt {
  const text = { type: "text", format: null, min_length: null, max_length: null, default: null };
  const number = { type: "number", integer: false, minimum: null, maximum: null, default: null };
  const choice = { type: "choice", multiple: false, min_items: null, max_items: null, default: [] };
  const field = (
    id: string,
    label: string,
    kind: object,
    more: Partial<Pick<UiField, "description" | "required">> = {},
  ): UiField => ({
    id,
    label,
    description: null,
    required: false,
    ...more,
    kind: kind as UiFieldKind,
  });
  return {
    type: "form",
    message: "Set up the preview",
    source: "deploy",
    fields: [
      field(
        "name",
        "Project name",
        { ...text, min_length: 2, max_length: 40 },
        { description: "Lowercase letters and dashes.", required: true },
      ),
      field(
        "region",
        "Region",
        { ...choice, options: ["Ireland", "Virginia", "Tokyo"] },
        { required: true },
      ),
      field("copies", "Copies", { ...number, integer: true, minimum: 1, maximum: 5, default: 2 }),
      field("memory", "Memory in GB", { ...number, minimum: 0.5 }),
      field("offset", "Hours from UTC", number),
      field(
        "tell",
        "Email me when it is live",
        { type: "boolean", default: null },
        { description: "One message, and no more." },
      ),
      field("mail", "Email", { ...text, format: "email" }),
      field(
        "hook",
        "Which address should it call once the preview is live and every one of its checks has passed?",
        { ...text, format: "uri" },
      ),
      field("until", "Take it down on", { ...text, format: "date" }),
      field("at", "Publish at", {
        ...text,
        format: "date_time",
        default: "2026-11-05T08:30:00.000Z",
      }),
      field(
        "watch",
        "What should it watch?",
        {
          ...choice,
          options: ["Errors", "Load times", "Visits"],
          multiple: true,
          min_items: 1,
          max_items: 2,
          default: [0],
        },
        { description: "One or two.", required: true },
      ),
      field(
        "words",
        "Words for the team",
        {
          ...text,
          default: "The preview is up.\nIt goes away on Friday.\n\nSay so if you need it longer.",
        },
        { required: true },
      ),
    ],
  };
}

/** The same chat, waiting on a question with choices instead, after five that wait no longer. */
function questionsChat(ask: string | null): OpenChat {
  const summary = CHATS[0]?.chat as ChatSummary;
  const asked = (id: string, what: string | UiPrompt, ...end: [UiAnswer | null, ResolvedBy]) => {
    const prompt = typeof what === "string" ? { type: "confirm", message: what } : what;
    return [
      { type: "ui_request", request_id: id, prompt } as GhostEvent,
      ev.questionResolved(id, ...end),
    ];
  };
  const form: UiPrompt = {
    type: "form",
    message: "Where should the preview go?",
    source: "deploy",
    fields: [
      {
        id: "name",
        label: "Project name",
        description: null,
        required: true,
        kind: { type: "text", format: null, min_length: null, max_length: null, default: null },
      },
      {
        id: "mail",
        label: "Email me when it is live",
        description: null,
        required: false,
        kind: { type: "boolean", default: null },
      },
    ],
  };
  const link: UiPrompt = {
    type: "link",
    message: "Sign in to publish the preview.",
    source: "deploy",
    url: "https://example.com/login/device",
  };
  const several: UiPrompt = {
    type: "questions",
    message: "Two things before I start",
    questions: [
      {
        id: "name",
        header: "Name",
        question: "What should the package be called?",
        options: [],
        multi_select: false,
        allow_free_text: true,
      },
      {
        id: "where",
        header: "Places",
        question: "Where should it be used?",
        options: [
          { label: "In the app", description: "" },
          { label: "On the site", description: "" },
        ],
        multi_select: true,
        allow_free_text: true,
      },
    ],
  };
  const filled: UiAnswer = {
    type: "form",
    accept: true,
    values: [{ id: "name", value: { type: "text", text: "orbit" } }],
  };
  const events: GhostEvent[] = [
    ev.turnStarted("t1"),
    ev.user("u1", prompt),
    ...asked("tests", "Run the frame tests after the fix?", { type: "confirm", yes: true }, "user"),
    ...asked("bar", "Change the scroll bar as well?", null, "user"),
    ...asked("pace", "Keep the old pacer beside it?", null, "agent"),
    ...asked("form", form, filled, "user"),
    ...asked("link", link, { type: "confirm", yes: false }, "user"),
    {
      type: "ui_request",
      request_id: "q1",
      prompt: {
        plan: PLAN_QUESTION,
        confirm: LONG_CONFIRM,
        several,
        form: everyField(),
        "own-form": OWN_FORM,
      }[ask ?? ""] ?? {
        type: "questions",
        message: "One choice before I start",
        questions: [
          {
            id: "where",
            header: "Pacer",
            question: "Where should the pacer live?",
            options: [
              { label: "In the scroll handler", description: "The smallest change." },
              { label: "In a shared clock", description: "Every surface takes its frames there." },
            ],
            multi_select: false,
            allow_free_text: true,
          },
        ],
      },
    } as GhostEvent,
  ];
  return {
    id: summary.id,
    snapshot: snapshot(summary.id, { chat: summary, open_turn_id: "t1" }),
    transcript: applyEntries(
      emptyTranscript(null),
      numbered(events.map((event) => ["t1", event] as const)),
    ),
    hasMore: false,
    loadingEarlier: false,
  };
}

const prompt = "The frame pacing regressed on the settings page. Find why and fix it.";
const brief = "Reproduce with a trackpad. Compare the number of frames before and after the fix.";
const marker = `![Frame pacing](<aura-image:${"a".repeat(64)}>)`;

/** A local timing chart, so zoom and the image inside a tool step can be tried offline. */
function sampleChart() {
  const chart = document.createElement("canvas");
  chart.width = 840;
  chart.height = 420;
  const ctx = chart.getContext("2d");
  if (!ctx) throw new Error("Preview unavailable");
  const palette = getComputedStyle(document.querySelector(".remote") ?? document.documentElement);
  const ink = (key: string) => palette.getPropertyValue("--g-" + key).trim();
  ctx.fillStyle = ink("window");
  ctx.fillRect(0, 0, 840, 420);
  ctx.fillStyle = ink("fg-1");
  ctx.font = "500 28px system-ui";
  ctx.fillText("Time per frame", 42, 58);
  ctx.font = "20px system-ui";
  for (const y of [100, 180, 260, 340]) {
    ctx.fillStyle = ink("fg-2");
    ctx.fillText(`${(340 - y) / 10} ms`, 42, y + 6);
    ctx.fillStyle = ink("line");
    ctx.fillRect(120, y, 676, 1);
  }
  ctx.strokeStyle = ink("fg-1");
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let i = 0; i <= 112; i++) {
    const duration = (i < 56 ? 15 + (i % 9 === 0 ? 8 : 1) : 8) + Math.sin(i) * 0.8;
    ctx.lineTo(120 + i * 6, 340 - duration * 10);
  }
  ctx.stroke();
  ctx.fillStyle = ink("fg-2");
  ctx.fillText("Before", 120, 384);
  ctx.fillText("After", 470, 384);
  return {
    mime: "image/png",
    width: chart.width,
    height: chart.height,
    data: chart.toDataURL().split(",")[1],
  };
}

function activity(view: string): OpenChat {
  const live = view === "chat-live";
  const failed = view === "chat-error";
  const photos = view === "chat-images";
  const summary: ChatSummary = {
    ...(CHATS[0]?.chat as ChatSummary),
    needs_attention: false,
    status: live ? "running" : failed ? "failed" : "ready",
  };
  const events: GhostEvent[] = [
    ev.turnStarted("t1"),
    ev.user(
      "u1",
      photos ? prompt + "\n\n[Image: Frames.png]\n\nAttached file: Notes.txt\n" + brief : prompt,
    ),
    ...(photos
      ? [
          ev.toolCall("image", {
            kind: "read",
            title: "View Frames.png",
            status: "completed",
            tool_name: "view_image",
            content: [{ type: "text", truncated: null, text: marker }],
          }),
        ]
      : []),
    ev.thought(
      "thought",
      "I’ll check whether the scroll handler requests more than one frame per event.",
    ),
    ev.thoughtDone("thought", 3500),
    ev.toolCall("read", {
      kind: "read",
      title: "Read FramePacer.ts",
      status: "completed",
      tool_name: "Read",
    }),
    ev.toolCall("edit", {
      kind: "edit",
      title: "Edit FramePacer.ts",
      status: "completed",
      tool_name: "Edit",
    }),
    ev.toolCall("test", {
      kind: "execute",
      title: "Run frame pacing tests",
      tool_name: "Bash",
      status: live ? "in_progress" : failed ? "failed" : "completed",
      content: [
        {
          type: "text",
          truncated: null,
          text: failed ? "Test runner exited before collecting any tests." : "pnpm test -- frame",
        },
      ],
    }),
  ];
  if (failed) {
    events.push(
      ev.error(
        "spawn_failed",
        "The test runner couldn’t start.",
        "Check that pnpm is installed in the project folder and try again.",
      ),
      ev.turnEnded("t1", "error"),
    );
  } else if (!live) {
    const preview = photos ? "\n\n" + marker : "";
    events.push(
      ev.message(
        "m1",
        `The settings page scheduled two animation frames per scroll event. It now requests **one frame** per event. All six frame pacing tests passed.${preview}`,
      ),
      ev.turnEnded("t1", "end_turn", { durationMs: 12000 }),
    );
  }
  return {
    id: summary.id,
    snapshot: snapshot(summary.id, { chat: summary, open_turn_id: live ? "t1" : null }),
    transcript: applyEntries(
      emptyTranscript(null),
      numbered(events.map((event) => ["t1", event] as const)),
    ),
    hasMore: false,
    loadingEarlier: false,
  };
}

function phaseOf(view: string | null): Phase {
  switch (view) {
    case "unpaired":
      return { name: "empty" };
    case "offline":
      return { name: "connecting" };
    case "away":
      return { name: "away" };
    case "ended":
      return {
        name: "ended",
        reason: "This link was already used. Pair again from Ghost on your computer.",
        why: "spent",
        back: "fixture",
      };
    default:
      return { name: "ready" };
  }
}

/** One of the list's chats, open: the first waits on a permission, the rest have had their answer. */
function listed(id: string): OpenChat {
  if (id === CHATS[0]?.chat.id) return openChat(false);
  const summary = CHATS.find((entry) => entry.chat.id === id)?.chat as ChatSummary;
  return { ...activity("chat-idle"), id, snapshot: snapshot(id, { chat: summary }) };
}

/** A store that is changed by hand. */
function held<S>(first: S) {
  let state = first;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (tell: () => void) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    change: (next: Partial<S>) => {
      state = { ...state, ...next };
      for (const tell of listeners) tell();
    },
  };
}

/** The page as an app: `installed` opens it as one, and `offer` is how it can become one. */
function fixtureHome(search: URLSearchParams): Home {
  const installed = search.has("installed");
  const offer = search.get("offer");
  const store = held<HomeState>({
    installed,
    way: !installed && (offer === "prompt" || offer === "steps") ? offer : null,
    settled: false,
    device: search.has("computer") ? "computer" : offer === "prompt" ? "android" : "apple",
  });
  const settle = async () => store.change({ settled: true });
  const stub = { ...store, install: settle, settle, wake: () => {}, stop: () => {} };
  return stub as unknown as Home;
}

/**
 * Notifications as `push` says: `off`, `on`, `blocked`, or `home` in an iPhone's browser. Without
 * it the computer offers none. Turned on, the browser answers as `answer` says.
 */
function fixturePush(search: URLSearchParams): Push {
  const how = search.get("push");
  const store = held<PushState>({
    offer: how === "home" ? how : how ? "here" : null,
    blocked: how === "blocked",
    on: how === "on",
    prefs: EVERYTHING,
    busy: false,
    waiting: false,
    error: "",
    asking: false,
  });
  Object.assign(window, { pushFixture: store });
  const stub = {
    ...store,
    turnOn: async () => {
      store.change({ busy: true, error: "" });
      await new Promise((done) => setTimeout(done, 80));
      if (search.get("answer") === "never") return store.change({ waiting: true });
      const no = search.get("answer") === "no";
      store.change({ busy: false, on: !no, blocked: no });
    },
    turnOff: async () => store.change({ on: false }),
    choose: async (patch: Partial<Prefs>) =>
      store.change({ prefs: { ...store.getState().prefs, ...patch } }),
    test: async () => true,
    sent: async () => {
      const { offer, on, blocked } = store.getState();
      if (offer === "here" && !on && !blocked) store.change({ asking: true });
    },
    close: async () => store.change({ asking: false, error: "" }),
    wake: () => {},
    stop: () => {},
  };
  return stub as unknown as Push;
}

/** The whole page without a computer: its session, itself as an app, and its notifications. */
export function fixturePage(search: URLSearchParams) {
  return {
    client: fixtureClient(search),
    home: fixtureHome(search),
    push: fixturePush(search),
  };
}

function fixtureClient(search: URLSearchParams): RemoteClient {
  const appearance = search.get("appearance");
  const view = search.get("view");
  const open =
    view === "chat" || view === "chat-empty"
      ? openChat(view === "chat-empty")
      : view === "chat-factory"
        ? factoryChat()
        : view === "chat-questions"
          ? questionsChat(search.get("ask"))
          : view === "chat-asking" || view === "chat-answered"
            ? sidebarChat(
                view === "chat-answered",
                layoutTurn(view === "chat-answered", search.get("ask")),
              )
            : view === "chat-outcomes"
              ? sidebarChat(true, outcomesTurn())
              : view?.startsWith("chat-")
                ? activity(view)
                : null;
  if (open && view === "chat-empty") {
    open.snapshot.chat = { ...open.snapshot.chat, status: "ready", needs_attention: false };
  }
  let state: State = {
    phase: phaseOf(view),
    deviceId: "fixture-device",
    hosts: [
      { hostId: "fixture", hostName: "Studio" } as State["hosts"][number],
      { hostId: "another", hostName: "MacBook Pro" } as State["hosts"][number],
    ],
    host: { id: "fixture", name: "Studio" },
    unreachable: view === "offline",
    overview:
      view === "offline"
        ? null
        : {
            host_name: "Studio",
            projects: [project("orbit", "orbit"), project("docs", "orbit-docs")],
            chats: view === "empty" ? [] : CHATS,
            agents: [
              { id: "claude", name: "Claude Code", available: true },
              { id: "codex", name: "Codex", available: true },
              { id: "pi", name: "Pi", available: false },
            ],
            default_agent: "claude",
          },
    opening: null,
    chat: open,
    features: [
      "pickers",
      "attachments",
      "chat_images_v1",
      "chat_accounts_v1",
      "message_ids_v1",
      "speed_v1",
    ],
    look:
      view === "unpaired"
        ? null
        : { appearance: appearance === "light" || appearance === "dark" ? appearance : "system" },
  };
  const refuse = async (): Promise<never> => {
    throw new Error("This is a fixture: no computer is connected.");
  };
  const nothing = () => {};
  const listeners = new Set<() => void>();
  const change = (next: Partial<State>) => {
    state = { ...state, ...next };
    for (const tell of listeners) tell();
  };
  /** A chat that was open opens again as it was left. */
  const left = new Map<string, OpenChat>();
  const show = (chat: OpenChat | null) => {
    if (state.chat) left.set(state.chat.id, state.chat);
    change({ chat });
  };
  let seq = 1000;
  const hears = (event: GhostEvent) => {
    const chat = state.chat;
    if (!chat) return;
    const transcript = applyEntries(chat.transcript, numbered([["t1", event]], seq++));
    change({ chat: { ...chat, transcript } });
  };
  /** What happens on the computer, by hand, and what it was told. */
  const computer = {
    answers: [] as { request: string; answer: UiAnswer | null }[],
    says: (text: string) => hears(ev.message(`said-${seq}`, text)),
    asks: (prompt: UiPrompt) => hears({ type: "ui_request", request_id: `asked-${seq}`, prompt }),
    settles: (request: string, answer: UiAnswer | null) =>
      hears(ev.questionResolved(request, answer)),
    away: (away: boolean) => change({ phase: { name: away ? "away" : "ready" } }),
    /** The network goes from under the page, or comes back. */
    gone: (unreachable: boolean) =>
      change({ unreachable, phase: { name: unreachable ? "connecting" : "ready" } }),
  };
  Object.assign(window, { remoteFixture: computer });
  const stub = {
    getState: () => state,
    subscribe: (tell: () => void) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    start: async () => {},
    pair: async () => {},
    stop: nothing,
    wake: nothing,
    use: nothing,
    forget: async () => {
      change({ phase: { name: "empty" }, host: null, hosts: [], overview: null, chat: null });
      return true;
    },
    discard: refuse,
    open: async (id: string) => show(left.get(id) ?? listed(id)),
    close: () => show(null),
    create: refuse,
    // With `sends` the computer takes every message.
    send: search.has("sends") ? async () => ({}) : refuse,
    options: async () => ({
      models: [
        { value: "default", name: "Default" },
        { value: "fast", name: "Fast" },
      ],
      model: "default",
      thinking: [
        { value: "normal", name: "Medium" },
        { value: "high", name: "High" },
      ],
      thinking_level: "normal",
      speed: {
        choices: [
          { value: "standard", name: "Standard" },
          { value: "fast", name: "Fast" },
        ],
        current: "standard",
        note: "Fast may use more of your allowance.",
        unavailable: null,
        faster: ["fast"],
      },
    }),
    accounts: async () => ({
      accounts: [
        { value: "own", name: "Claude’s own sign-in" },
        { value: "work", name: "Work" },
      ],
      current: "work",
    }),
    messageImages: async () =>
      view === "chat-images"
        ? {
            count: 1,
            typed_units: prompt.length,
            files: [{ name: "Notes.txt", bytes: brief.length, text_units: brief.length }],
          }
        : { count: 0 },
    image: async () => sampleChart(),
    switchAccount: refuse,
    switchAgent: refuse,
    setModel: refuse,
    setSpeed: refuse,
    setThinking: refuse,
    refresh: refuse,
    follow: async (id: string) => show(left.get(id) ?? listed(id)),
    newest: async (id: string) => listed(id).transcript,
    interrupt: refuse,
    permission: refuse,
    answer: async (_chat: string, request: string, answer: UiAnswer | null) => {
      computer.answers.push({ request, answer });
      return refuse();
    },
    loadEarlier: refuse,
  };
  // The page only calls the methods above; the client's sealed channel is never built.
  return stub as unknown as RemoteClient;
}
