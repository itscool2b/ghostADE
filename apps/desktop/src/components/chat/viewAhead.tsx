import { Activity } from "react";
import { createRoot } from "react-dom/client";
import type { ChatAttach, GhostEvent, SessionLists } from "../../bindings";
import { ChatStore } from "../../lib/chat/chatStore";
import type { Transport } from "../../lib/chat/transport";
import { ChatView } from "./ChatView";

/** The chat nobody has: it is never in a list, never saved and never on the page. */
const NOBODYS = "view-ahead";

/** How long the window's own arrival is left alone, in milliseconds. */
const SETTLED_MS = 500;

/** One turn with a little of everything an ordinary one holds. */
const TURN: readonly GhostEvent[] = [
  { type: "turn_started", turn_id: "t", prompt_id: "p" },
  { type: "user_message_delta", message_id: "u", text: "Hello" },
  { type: "thought_delta", thought_id: "h", text: "A thought." },
  { type: "thought_completed", thought_id: "h", duration_ms: 1000 },
  {
    type: "tool_call",
    tool_call_id: "c",
    kind: "read",
    title: "Read a file",
    status: "completed",
    locations: [],
    raw_input: null,
    tool_name: null,
    content: [],
    truncated: null,
  },
  { type: "message_delta", message_id: "m", text: "A **word** and `code`.\n\n- One\n\n1. Two" },
  { type: "message_completed", message_id: "m" },
  {
    type: "turn_ended",
    turn_id: "t",
    stop_reason: "end_turn",
    usage: null,
    duration_ms: 1000,
    recovered: false,
  },
];

const JOINED: ChatAttach = {
  subscription_id: NOBODYS,
  next_seq: TURN.length,
  snapshot: {
    chat: {
      id: NOBODYS,
      title: "Hello",
      agent_id: "mock",
      agent_name: "Agent",
      folder: "/",
      folder_state: "ok",
      status: "stopped",
      needs_attention: false,
      created_at: 0,
      updated_at: 0,
    },
    session: {
      status: "stopped",
      detail: null,
      native_session_id: null,
      agent_name: "Agent",
      agent_version: null,
      title: null,
      model: null,
      effort: null,
      mode: null,
      autonomy: "full_auto",
      queue_held: false,
      revision: 1,
      queue_wait: null,
      sending: null,
    },
    queue: [],
    open_turn_id: null,
    usage: null,
    limits: null,
    last_error: null,
    auth: null,
    storage: { state: { state: "ok" }, unsaved_bytes: 0 },
  },
  history: {
    chat_id: NOBODYS,
    items: TURN.map((event, seq) => ({ seq, turn_id: "t", at: 0, event })),
    has_more: false,
    before_seq: null,
    cut_turn_id: null,
    unsaved_from: null,
    skipped: 0,
  },
};

const LISTS: SessionLists = {
  revision: 1,
  capabilities: null,
  options: [],
  commands: [],
  autonomy: {
    requested: "full_auto",
    native_mode: null,
    auto_answer: { type: "never" },
    note: null,
  },
};

/** All that is asked for a view that is only drawn. */
const ANSWERS: Pick<Transport, "attach" | "detach" | "lists"> = {
  attach: async () => JOINED,
  detach: async () => {},
  lists: async () => LISTS,
};

/** The view was read once in this window, and stays read. */
let read = false;

/**
 * Has the browser read the code of a chat's view before the first chat is opened.
 *
 * A browser reads a function when it is first called, and the first chat of a launch called 2,700 of
 * them for the first time, in the press: that was half of the 160 ms it took on a slow computer,
 * where every later chat took 80. So the view is drawn once ahead, for a chat nobody has, when the
 * window has arrived and in slices that a press goes between. React draws what is hidden without
 * running any of its effects, and here it never comes into the page either: nothing is asked of the
 * core, nothing listens and nothing shows.
 *
 * Answers how to leave it, for when a chat is opened first.
 */
export function readViewAhead(): () => void {
  if (read) return () => {};
  const transport = ANSWERS as Transport;
  const store = new ChatStore(NOBODYS, transport);
  const nowhere = document.createElement("div");
  // A fault in it is nobody's: the chat that is opened has its own view, and says what is wrong.
  const quiet = () => {};
  const root = createRoot(nowhere, { onCaughtError: quiet, onUncaughtError: quiet });
  let left = false;
  const leave = () => {
    if (left) return;
    left = true;
    clearTimeout(settled);
    drawn.disconnect();
    store.close();
    // A moment later: whoever opens a chat leaves from within React's own work, and it takes no root
    // away in the middle of that.
    setTimeout(() => root.unmount());
  };
  const drawn = new MutationObserver(() => {
    read = true;
    leave();
  });
  drawn.observe(nowhere, { childList: true });
  const settled = setTimeout(async () => {
    await store.open();
    if (left) return;
    root.render(
      <Activity mode="hidden">
        <ChatView
          chatId={NOBODYS}
          joined={store}
          transport={transport}
          listed={JOINED.snapshot.chat}
          storage={null}
          agents={[]}
          active={false}
        />
      </Activity>,
    );
  }, SETTLED_MS);
  return leave;
}
