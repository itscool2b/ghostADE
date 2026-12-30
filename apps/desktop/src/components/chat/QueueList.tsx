import { ArrowDown, ArrowUp, Pencil, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { QueuedPrompt } from "../../bindings";
import type { QueueError } from "../../lib/chat/chatStore";
import {
  type MessageCard,
  mayHaveAttachments,
  messageWords,
  presentMessage,
} from "../../lib/chat/messageMedia";
import { queuedWords } from "../../lib/chat/projectEvent";
import { type QueueWaitView, sendWords } from "../../lib/chat/queueWait";
import { composing } from "../../lib/composing";
import { fitTextarea } from "../../lib/fitTextarea";
import { steady } from "../../lib/steady";
import { MakeRoom } from "../MakeRoom";
import { ChatImageTile, useMessageMedia } from "./ChatImages";
import { fileIcon } from "./FileLink";

function QueuedPreview({ row }: { readonly row: QueuedPrompt }) {
  const automated = queuedWords(row.preview, row.origin);
  const { media, pending } = useMessageMedia(
    automated === null ? { type: "queued", prompt_id: row.prompt_id } : undefined,
    row.preview,
  );
  // What was marked on a page is a picture here too, named by what was selected.
  const marked = (media?.annotations ?? []).flatMap(({ label, image }): MessageCard[] => {
    const picture = image === null ? undefined : media?.images[image];
    return picture ? [{ type: "image", image: { ...picture, name: label } }] : [];
  });
  const attached = presentMessage(row.preview, media, true).cards;
  const cards = [...marked, ...attached];
  const waiting = automated === null && pending && mayHaveAttachments(row.preview);
  const words =
    automated ?? (waiting ? "Loading attachments…" : messageWords(row.preview, media, true));
  const names = [
    ...(media?.annotations ?? []).map(({ label }) => label),
    ...attached.map((card) => (card.type === "file" ? card.name : card.image.name)),
  ];
  return (
    <span className="chat-queue-preview">
      {cards.slice(0, 3).map((card, index) => {
        if (card.type === "image")
          return <ChatImageTile key={JSON.stringify(card.image.source)} image={card.image} />;
        const Icon = fileIcon(card.name);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the attachment list remains fixed during message edits.
          <span key={index} title={card.name}>
            <Icon size={15} aria-label={card.name} />
          </span>
        );
      })}
      {cards.length > 3 ? <span className="ui-muted">+{cards.length - 3}</span> : null}
      <span
        className={waiting ? "g-slow" : undefined}
        title={[words, ...names].filter(Boolean).join("\n")}
        data-testid="queued-preview"
        data-ghost={automated === null ? undefined : ""}
      >
        {words.trim() ? words : names.join(", ") || "(empty)"}
      </span>
    </span>
  );
}

/** The row action that keeps focus after a move or an edit re-renders the queue. */
type RowAction = "edit" | "up" | "down";

/**
 * The prompts waiting behind the running turn (or the start), as one segment over the composer:
 * why they wait (or how many wait), then each message on its own row with its controls. Held
 * ones (queued before a stop, an error or a restart) never go on their own, and every message
 * after a held one waits behind it.
 *
 * The head says in plain words why the next message waits, with what helps: Send now while the
 * agent works or finishes its turn, Start after a failed start, Recreate folder for a missing
 * worktree, and for a held message Send it now or Discard (with Send all when several are held;
 * each later held row has its own Send). One the agent may have read already says Send it again.
 * "Send queued" shows whenever the session says some are held while something else is the reason.
 *
 * Whatever sends a message while a turn runs says what that does to the turn, on the button and in
 * the line beside it: with an agent that reads it there nothing stops, and with one that cannot the
 * button is Stop and send.
 *
 * A row's words can be edited in place (Enter saves, Esc cancels), and Move up and Move down
 * reorder it from the keyboard as well as the pointer: the controls show under the hand and
 * whenever focus is in the row. What went wrong with a message, such as a turn that did not take
 * it, stands under its words, whole.
 */
export const QueueList = steady(function QueueList({
  queue,
  held,
  wait = null,
  error = null,
  onRemove,
  onSendQueued,
  onSendNow,
  onStart,
  onRecreate,
  onSetup,
  onLoadText,
  onEdit,
  onMove,
}: {
  readonly queue: readonly QueuedPrompt[];
  /** Some queued prompts are held (`SessionInfo.queue_held`). */
  readonly held: boolean;
  /** Why the next message waits (`SessionInfo.queue_wait` in words). */
  readonly wait?: QueueWaitView | null;
  /** What went wrong with one of the messages, said on its row. */
  readonly error?: QueueError | null;
  readonly onRemove: (promptId: string) => void;
  readonly onSendQueued: () => void;
  /** "Send now" for the next message, and Send for one held message. */
  readonly onSendNow?: (promptId: string) => void;
  /** Starts the agent (after a failed start, or a stopped one). */
  readonly onStart?: () => void;
  /** Reviews recreating this chat's missing worktree folder. */
  readonly onRecreate?: () => void;
  readonly onSetup?: () => void;
  /** The prompt's words as typed; `null` when it is gone or could not be read. */
  readonly onLoadText?: (promptId: string) => Promise<string | null>;
  /** Saves new words; answers why they were not saved, or `null`. */
  readonly onEdit?: (promptId: string, text: string) => Promise<string | null>;
  /** Moves the prompt to `index` (0 goes next). */
  readonly onMove?: (promptId: string, index: number) => Promise<void>;
}) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const lineId = useId();
  const list = useRef<HTMLUListElement>(null);
  const refocus = useRef<{ id: string; action: RowAction } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Focus returns after the queue or the editor changes.
  useLayoutEffect(() => {
    const wanted = refocus.current;
    if (!wanted || !list.current) return;
    const row = [...list.current.querySelectorAll<HTMLElement>("[data-test-prompt-id]")].find(
      (item) => item.dataset.testPromptId === wanted.id,
    );
    if (!row) return;
    refocus.current = null;
    const button = (action: RowAction) =>
      row.querySelector<HTMLButtonElement>(`[data-queue-action="${action}"]`);
    const target = button(wanted.action);
    // A row moved to an end has that direction disabled; the other one keeps the keyboard there.
    const usable =
      target && !target.disabled ? target : button(wanted.action === "up" ? "down" : "up");
    (usable && !usable.disabled ? usable : button("edit"))?.focus();
  }, [queue, editing]);
  if (queue.length === 0 && !held) return null;
  const startEditing = async (promptId: string) => {
    const text = await onLoadText?.(promptId);
    if (text !== null && text !== undefined) setEditing({ id: promptId, text });
  };
  const move = (promptId: string, index: number, action: RowAction) => {
    refocus.current = { id: promptId, action };
    void onMove?.(promptId, index);
  };
  // A reason that already says the messages are held does not say it twice.
  const heldNote = held && wait?.reason !== "held" ? " · held" : "";
  const count = queue.length === 0 ? "Nothing queued" : `${queue.length} queued${heldNote}`;
  const next = queue.find((row) => !row.held)?.prompt_id ?? null;
  const action = wait?.action ?? null;
  // Held at the head: everything waits behind that message until the person sends or discards it.
  const heldHead =
    action === "send_held" ? (queue.find((row) => row.held) ?? queue[0] ?? null) : null;
  const heldCount = Math.max(1, queue.filter((row) => row.held).length);
  const { sends = "next", sendTip = null, sendLine = null } = wait ?? {};
  const describedBy = sendLine === null ? undefined : lineId;
  return (
    <section className="chat-queue-list" aria-label="Queued messages" data-testid="queue">
      <div className="chat-queue-head">
        {wait ? (
          <div className="chat-queue-said">
            <span
              className="chat-queue-reason"
              data-testid="queue-reason"
              data-test-reason={wait.reason}
              data-failed={wait.failed ? "" : undefined}
              title={wait.detail ?? undefined}
              role="status"
            >
              <span className="chat-queue-dot" aria-hidden="true" />
              <span className="chat-queue-why">
                {wait.text}
                {queue.length > 0 ? <span className="chat-queue-count"> · {count}</span> : null}
              </span>
            </span>
            {sendLine === null ? null : (
              <span className="chat-queue-does" id={lineId} data-testid="queue-does">
                {sendLine}
              </span>
            )}
          </div>
        ) : (
          <span>{count}</span>
        )}
        <span className="chat-queue-head-actions">
          {action === "send_now" && next !== null && onSendNow ? (
            <button
              type="button"
              className="g-button g-button-24"
              data-testid="queue-send-now"
              title={sendTip ?? "Send the next message now"}
              aria-describedby={describedBy}
              onClick={() => onSendNow(next)}
            >
              {sendWords(sends, "Send now")}
            </button>
          ) : null}
          {action === "start" && onStart ? (
            <button
              type="button"
              className="g-button g-button-24"
              data-testid="queue-start"
              onClick={onStart}
            >
              {wait?.reason === "start_failed" ? "Retry" : "Start"}
            </button>
          ) : null}
          {action === "recreate" && onRecreate ? (
            <button
              type="button"
              className="g-button g-button-24"
              data-testid="queue-recreate"
              onClick={onRecreate}
            >
              Recreate folder
            </button>
          ) : null}
          {action === "setup" && onSetup ? (
            <button type="button" className="g-button g-button-24" onClick={onSetup}>
              Retry setup
            </button>
          ) : null}
          {heldHead !== null ? (
            <>
              {onSendNow ? (
                <button
                  type="button"
                  className="g-button g-button-24"
                  data-testid="queue-send-held"
                  title={sendTip ?? "Send the held message now; the messages after it follow"}
                  aria-describedby={describedBy}
                  onClick={() => onSendNow(heldHead.prompt_id)}
                >
                  {sendWords(sends, wait?.again ? "Send it again" : "Send it now")}
                </button>
              ) : null}
              <button
                type="button"
                className="g-button g-button-ghost g-button-24"
                data-testid="queue-discard-held"
                title="Remove the held message; the next one goes"
                onClick={() => onRemove(heldHead.prompt_id)}
              >
                Discard
              </button>
              {heldCount > 1 ? (
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-24"
                  data-testid="send-queued"
                  title="Send every held message, in order"
                  onClick={onSendQueued}
                >
                  Send all
                </button>
              ) : null}
            </>
          ) : held ? (
            <button
              type="button"
              className="g-button g-button-24"
              data-testid="send-queued"
              title="Held messages wait for you after a stop, an error or a restart."
              onClick={onSendQueued}
            >
              Send queued
            </button>
          ) : null}
        </span>
      </div>
      <MakeRoom
        list={list}
        parts=".chat-queue > li"
        order={queue.map((row) => row.prompt_id).join()}
      />
      {queue.length > 0 ? (
        <ul className="chat-queue" ref={list}>
          {queue.map((row, index) => (
            <li
              key={row.prompt_id}
              data-testid="queued-prompt"
              data-test-prompt-id={row.prompt_id}
              data-test-held={String(row.held)}
              data-editing={editing?.id === row.prompt_id ? "" : undefined}
              data-failed={error?.promptId === row.prompt_id ? "" : undefined}
            >
              {editing?.id === row.prompt_id && onEdit ? (
                <QueueEditor
                  initial={editing.text}
                  onCancel={() => {
                    refocus.current = { id: row.prompt_id, action: "edit" };
                    setEditing(null);
                  }}
                  onSave={async (text) => {
                    const error = await onEdit(row.prompt_id, text);
                    if (error === null) {
                      refocus.current = { id: row.prompt_id, action: "edit" };
                      setEditing(null);
                    }
                    return error;
                  }}
                />
              ) : (
                <>
                  <QueuedPreview row={row} />
                  {row.held ? <span className="chat-held">held</span> : null}
                  {onEdit || onMove ? (
                    <span className="chat-queue-actions">
                      {onEdit && onLoadText && !row.origin ? (
                        <button
                          type="button"
                          className="g-button g-button-ghost g-button-icon g-button-24"
                          data-testid="queued-edit"
                          data-queue-action="edit"
                          aria-label="Edit queued message"
                          title="Edit"
                          onClick={() => void startEditing(row.prompt_id)}
                        >
                          <Pencil size={14} />
                        </button>
                      ) : null}
                      {onMove ? (
                        <>
                          <button
                            type="button"
                            className="g-button g-button-ghost g-button-icon g-button-24"
                            data-testid="queued-up"
                            data-queue-action="up"
                            aria-label="Move up in the queue"
                            title="Move up"
                            disabled={index === 0}
                            onClick={() => move(row.prompt_id, index - 1, "up")}
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            type="button"
                            className="g-button g-button-ghost g-button-icon g-button-24"
                            data-testid="queued-down"
                            data-queue-action="down"
                            aria-label="Move down in the queue"
                            title="Move down"
                            disabled={index === queue.length - 1}
                            onClick={() => move(row.prompt_id, index + 1, "down")}
                          >
                            <ArrowDown size={14} />
                          </button>
                        </>
                      ) : null}
                    </span>
                  ) : null}
                  {row.held && onSendNow && row !== heldHead ? (
                    <button
                      type="button"
                      className="g-button g-button-ghost g-button-24 chat-queue-send"
                      data-testid="queued-send"
                      aria-label={
                        sends === "stops_turn"
                          ? "Stop and send this message"
                          : "Send this message now"
                      }
                      title={sendTip ?? "Send this message now; the others stay held"}
                      aria-describedby={describedBy}
                      onClick={() => onSendNow(row.prompt_id)}
                    >
                      {sendWords(sends, "Send")}
                    </button>
                  ) : row === heldHead && heldCount > 1 && onSendNow ? (
                    <span
                      className="g-button g-button-24 chat-queue-send chat-queue-send-room"
                      aria-hidden="true"
                    >
                      {sendWords(sends, "Send")}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="g-button g-button-ghost g-button-icon g-button-24"
                    data-testid="queued-remove"
                    aria-label="Remove from the queue"
                    title="Remove from the queue"
                    onClick={() => onRemove(row.prompt_id)}
                  >
                    <X size={14} />
                  </button>
                  {error?.promptId === row.prompt_id ? (
                    <p
                      className="ui-error chat-queue-error"
                      role="alert"
                      data-testid="queued-error"
                    >
                      {error.message}
                    </p>
                  ) : null}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {held && wait?.reason !== "held" ? (
        <p className="chat-queue-note">
          Held messages wait for you after a stop, an error or a restart.
        </p>
      ) : null}
    </section>
  );
});

/** A queued message's words in a field: Enter saves, Shift+Enter adds a line, Esc cancels. */
export function QueueEditor({
  initial,
  onSave,
  onCancel,
}: {
  readonly initial: string;
  /** Answers why the words were not saved, or `null`. */
  readonly onSave: (text: string) => Promise<string | null>;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: The value changes scrollHeight after React commits the textarea.
  useLayoutEffect(() => {
    if (!field.current) return;
    fitTextarea(field.current, 36, 160);
  }, [text]);
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, []);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      setError(await onSave(text));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="chat-queue-editor">
      <textarea
        ref={field}
        className="g-textarea"
        data-testid="queued-edit-input"
        aria-label="Queued message"
        aria-invalid={error !== null}
        aria-describedby={error !== null ? errorId : undefined}
        value={text}
        readOnly={saving}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (composing(event.nativeEvent)) return;
          if (event.key === "Escape") {
            // Esc here only closes the editor; it never reaches the chat, where it stops a turn.
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void save();
          }
        }}
      />
      {error !== null ? (
        <p id={errorId} className="ui-error chat-queue-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="chat-queue-editor-actions">
        <button
          type="button"
          className="g-button g-button-ghost g-button-24"
          disabled={saving}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="g-button g-button-24"
          data-testid="queued-edit-save"
          disabled={saving}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}
