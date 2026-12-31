/**
 * Browser-only steering fixture. It never invokes the native transport or starts an agent.
 *
 * It sends the frames the core sends for a message into a running turn, from the message box and
 * from the queue's Send now, and its buttons decide what the agent does with it: Accept (it read
 * it), Take (it has it, and reads it once its step ends), Reject, Lose reply, End turn (what it took
 * and did not read opens a turn of its own). `&queued=2` begins with messages waiting, and
 * `&held=<cause>` holds them: all of them, or for `unconfirmed` the first, as the core does.
 */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  Capabilities,
  EventBatch,
  GhostEvent,
  HoldCause,
  QueuedPrompt,
  QueueWait,
  SessionStatus,
  SteeringAck,
  SteeringStep,
} from "../bindings";
import { ChatView } from "../components/chat/ChatView";
import {
  attachResult,
  chatSummary,
  ev,
  FakeTransport,
  frame,
  historyPage,
  items,
  lists,
  numbered,
  sessionInfo,
} from "../lib/chat/testing";
import { CommandError } from "../lib/ipc";
import { withPreviewContext } from "./previewContext";

const WAITING = [
  "Also add the changelog entry for the sidebar change",
  "Then run the layout checks at 960 pixels",
  "And tell me what is left",
];

/** A message on its way into the turn, and who waits to hear of it. */
interface Sent {
  readonly message: string;
  readonly text: string;
  /** It came from the queue, where it goes back when the turn does not take it. */
  readonly row: QueuedPrompt | null;
  readonly answer: (state: SteeringAck["state"], detail: string | null) => void;
}

function Preview() {
  const [fixture] = useState(() => {
    const params = new URLSearchParams(location.search);
    const scenario = params.get("case");
    let status: SessionStatus = scenario === "idle" ? "ready" : "running";
    let turn: string | null =
      scenario === "unknown-turn" || scenario === "idle" ? null : "fixture-turn";
    // Claude Code reads a message in its turn; no ACP agent does, and the unsupported case is one.
    const agent =
      scenario === "unsupported"
        ? { agent_id: "grok", agent_name: "Grok Build" }
        : { agent_id: "claude", agent_name: "Claude Code" };
    const chat = chatSummary("steering-chat", { ...agent, status });
    const events: GhostEvent[] = [
      ev.turnStarted("fixture-turn"),
      ev.user("original", "Review this change"),
    ];
    if (scenario === "idle") events.push(ev.turnEnded("fixture-turn"));
    if (scenario === "remote-history") {
      events.push(ev.turnEnded("fixture-turn"));
      status = "stopped";
      turn = null;
    }
    if (scenario === "missing-native") {
      events.push(
        ev.turnEnded("fixture-turn"),
        ev.error("agent_exited", "The saved native transcript is unavailable."),
      );
      status = "failed";
      turn = null;
    }
    if (scenario === "recovered") {
      events.push(
        { type: "steering_status", message_id: "recovered-steer", state: "pending", detail: null },
        ev.user("recovered-steer", "Keep this visible after recovery"),
        ev.turnEnded("fixture-turn", "interrupted", { recovered: true }),
      );
      status = "stopped";
      turn = null;
    }
    let receive: ((batch: EventBatch) => void) | null = null;
    let sent: Sent | null = null;
    /** What the agent has and has not read: its turn ends before it does. */
    let taken: Sent | null = null;
    const calls = { steer: 0, send: 0, expected: "", sendNow: [] as string[], interrupts: 0 };
    let cause = params.get("held") as HoldCause | null;
    const held = (index: number) => cause !== null && (cause !== "unconfirmed" || index === 0);
    let queue: QueuedPrompt[] = WAITING.slice(0, Number(params.get("queued") ?? 0)).map(
      (preview, index) => ({
        prompt_id: `waiting-${index + 1}`,
        preview,
        held: held(index),
        created_at: index + 1,
      }),
    );
    const words = new Map(queue.map((row) => [row.prompt_id, row.preview]));
    const recovery = { starts: 0, previews: [] as string[], applied: 0 };
    const publish = (updates: GhostEvent[]) => {
      const seq = events.length;
      events.push(...updates);
      receive?.(frame(chat.id, seq, updates));
    };
    const shown = () => queue.map((row) => ({ ...row }));
    const waits = (): QueueWait | null => {
      const [next] = queue;
      if (!next) return null;
      if (next.held) return { reason: "held", after: cause ?? "stop" };
      if (status === "cancelling") return { reason: "stopping" };
      return turn === null ? null : { reason: "working" };
    };
    const session = () =>
      sessionInfo({
        status,
        agent_name: agent.agent_name,
        queue_held: queue.some((row) => row.held),
        queue_wait: waits(),
      });
    const delivery = (id: string, state: SteeringAck["state"], detail: string | null) => ({
      type: "steering_status" as const,
      message_id: id,
      state,
      detail,
    });
    /** Shows a message in the turn, on its way to the agent. */
    const into = (message: string, text: string, row: QueuedPrompt | null, before: GhostEvent[]) =>
      new Promise<SteeringAck>((resolve) => {
        publish([...before, delivery(message, "pending", null), ev.user(message, text)]);
        sent = {
          message,
          text,
          row,
          answer: (state, detail) => resolve({ message_id: message, state, detail }),
        };
      });
    const capabilities: Capabilities = {
      steer: scenario !== "unsupported",
      images: true,
      interrupt: true,
      resume: true,
      fork: false,
      rewind: false,
      set_model: false,
      set_effort: false,
      permissions: false,
      plans: false,
      usage: false,
      limits: false,
      slash_commands: false,
      add_dirs: false,
      plan_edits: false,
      autonomy_levels: ["full_auto"],
    };
    const transport = withPreviewContext(
      new FakeTransport({
        lists: async () => lists(1, { capabilities }),
        start: async () => {
          recovery.starts++;
        },
        attach: async (_id, onFrame) => {
          receive = onFrame;
          return attachResult(
            chat.id,
            events.length,
            historyPage(chat.id, items(numbered(events.map((event) => [null, event])))),
            { chat, session: session(), queue: shown(), open_turn_id: turn },
          );
        },
        interrupt: async () => {
          calls.interrupts++;
          status = "cancelling";
          publish([ev.session(session())]);
        },
        sendNow: async (_id, promptId) => {
          calls.sendNow.push(promptId);
          const row = queue.find((item) => item.prompt_id === promptId);
          if (!row) throw new CommandError("request_not_pending", "It already went.");
          const next = { ...row, held: false };
          const rest = queue.filter((item) => item !== row);
          if (turn === null || !capabilities.steer) {
            // It goes next. An agent that takes nothing in its turn is stopped for it.
            queue = [next, ...rest];
            if (turn !== null) {
              calls.interrupts++;
              status = "cancelling";
            }
            publish([ev.session(session())]);
            return shown();
          }
          queue = rest;
          const message = `now-${calls.sendNow.length}`;
          const answer = await into(message, words.get(promptId) ?? next.preview, next, [
            ev.lifecycle(promptId, "cancelled"),
            ev.session(session()),
          ]);
          if (answer.state === "accepted") return shown();
          throw new CommandError("option_invalid", answer.detail ?? "");
        },
        resumeQueue: async () => {
          queue = queue.map((row) => ({ ...row, held: false }));
          publish([ev.session(session())]);
        },
        send: async (_id, text) => {
          calls.send++;
          if (status !== "running") return { prompt_id: "queued", queued: true };
          // While the turn runs a message waits in the queue, which can be edited and reordered.
          const prompt_id = `queued-${calls.send}`;
          words.set(prompt_id, text);
          queue.push({
            prompt_id,
            preview: text.slice(0, 256),
            held: false,
            created_at: calls.send,
          });
          publish([ev.lifecycle(prompt_id, "queued", text.slice(0, 256)), ev.session(session())]);
          return { prompt_id, queued: true };
        },
        queuedText: async (_id, promptId) => words.get(promptId) ?? "",
        editQueued: async (_id, promptId, text) => {
          const row = queue.find((item) => item.prompt_id === promptId);
          if (row && text.trim()) {
            words.set(promptId, text);
            row.preview = text.slice(0, 256);
          }
          if (!text.trim()) throw new Error("The message is empty.");
          return shown();
        },
        moveQueued: async (_id, promptId, index) => {
          const from = queue.findIndex((item) => item.prompt_id === promptId);
          const [row] = queue.splice(from, 1);
          if (row) queue.splice(Math.min(index, queue.length), 0, row);
          return shown();
        },
        cancelQueued: async (_id, promptId) => {
          const index = queue.findIndex((item) => item.prompt_id === promptId);
          if (index >= 0) queue.splice(index, 1);
          publish([ev.lifecycle(promptId, "cancelled"), ev.session(session())]);
        },
      }),
    );
    transport.composer.steer = (_id, expected, input) => {
      calls.steer++;
      calls.expected = expected;
      const text = [
        input.text,
        ...input.mentions.map((path) => `@${path}`),
        ...input.attachments.map(() => "[File: interface-notes.md]"),
      ].join("\n");
      return into(`steer-${calls.steer}`, text, null, []);
    };
    const originalPreview = transport.conversation.preview;
    const originalTurns = transport.conversation.turns;
    transport.conversation.turns = async (id, before) => ({
      ...(await originalTurns(id, before)),
      can_continue_here: scenario === "remote-history",
    });
    transport.conversation.preview = async (id, action) => {
      recovery.previews.push(action.type);
      const preview = await originalPreview(id, action);
      return action.type === "fresh_session" || action.type === "continue_here"
        ? { ...preview, agent_id: chat.agent_id }
        : preview;
    };
    const originalPending = transport.conversation.pending;
    transport.conversation.pending = async (id) => {
      const pending = await originalPending(id);
      return pending && ["fresh_session", "continue_here"].includes(recovery.previews.at(-1) ?? "")
        ? { ...pending, agent_id: chat.agent_id }
        : pending;
    };
    const originalApply = transport.conversation.apply;
    transport.conversation.apply = (id, token) => {
      recovery.applied++;
      return originalApply(id, token);
    };
    Object.assign(window, { steeringCalls: calls, sessionRecoveryCalls: recovery });
    /** The turn did not read it: it stands somewhere else now, and its bubble goes. */
    const moved = (message: string, detail: string): GhostEvent => ({
      ...delivery(message, "rejected", detail),
      step: "moved" satisfies SteeringStep,
    });
    return {
      chat,
      transport,
      /** The agent has it and reads it at its next step: its sender is done with it. */
      take() {
        if (!sent) return;
        publish([{ ...delivery(sent.message, "pending", null), step: "waiting" }]);
        sent.answer("accepted", null);
        taken = sent;
        sent = null;
      },
      answer(state: SteeringAck["state"]) {
        const of = sent ?? taken;
        if (!of) return;
        const { message, row } = of;
        sent = taken = null;
        if (state === "accepted") {
          publish([delivery(message, "accepted", null)]);
          return of.answer("accepted", null);
        }
        if (row === null) {
          const detail = `Fixture ${state}; your draft is kept.`;
          publish([delivery(message, state, detail)]);
          return of.answer(state, detail);
        }
        // From the queue it goes back there: first, or held when the agent may have read it.
        const lost = state === "unconfirmed";
        if (lost) cause = "unconfirmed";
        queue = [{ ...row, held: lost }, ...queue];
        const why = lost
          ? "The agent did not confirm that it has this message."
          : "The turn had just ended.";
        const back: GhostEvent = {
          type: "prompt_lifecycle",
          prompt_id: row.prompt_id,
          state: "queued",
          preview: row.preview,
          held: lost,
          place: 0,
        };
        const stays = `${why} It waits in the queue and is not sent again by itself.`;
        publish([
          lost
            ? delivery(message, "unconfirmed", stays)
            : moved(message, `${why} It is in the queue.`),
          back,
          ev.session(session()),
        ]);
        of.answer(
          state,
          lost
            ? `${why} It is held in the queue, so it is not sent twice: send it again, or remove it.`
            : `${agent.agent_name} did not take this message into its turn, so it is first in the queue. ${why}`,
        );
      },
      end() {
        const ends = ev.turnEnded(turn ?? "fixture-turn");
        const next = taken;
        taken = null;
        if (next) {
          turn = `${next.message}-turn`;
          publish([
            ends,
            moved(next.message, `${agent.agent_name} answers this in a turn of its own.`),
            ev.turnStarted(turn, next.row?.prompt_id ?? next.message),
            ev.user(`${turn}.u`, next.text),
            ev.session(session()),
          ]);
          return;
        }
        turn = null;
        status = "ready";
        publish([ends, ev.session(session())]);
      },
    };
  });
  return (
    <main className="chat-app" style={{ display: "flex", flexDirection: "column" }}>
      <h1 className="sr-only">Steering verification</h1>
      <nav
        aria-label="Fixture outcomes"
        style={{ position: "relative", display: "flex", flexShrink: 0, gap: 12, padding: 12 }}
      >
        <button type="button" className="g-button" onClick={() => fixture.answer("accepted")}>
          Accept
        </button>
        <button type="button" className="g-button" onClick={() => fixture.take()}>
          Take
        </button>
        <button type="button" className="g-button" onClick={() => fixture.answer("rejected")}>
          Reject
        </button>
        <button type="button" className="g-button" onClick={() => fixture.answer("unconfirmed")}>
          Lose reply
        </button>
        <button type="button" className="g-button" onClick={() => fixture.end()}>
          End turn
        </button>
      </nav>
      <div className="chat-main" style={{ flex: 1, minHeight: 0 }}>
        <ChatView
          chatId={fixture.chat.id}
          transport={fixture.transport}
          listed={fixture.chat}
          storage={null}
          agents={[]}
        />
      </div>
    </main>
  );
}

export function mountSteeringPreview(container: HTMLElement) {
  createRoot(container).render(<Preview />);
}
