import {
  ArrowUp,
  Bookmark,
  BookOpen,
  KeyRound,
  Paperclip,
  PenTool,
  Plus,
  Square,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FileMention, SessionStatus, SlashCommand } from "../../bindings";
import { composerPlaceholder } from "../../lib/chat/queueWait";
import type { ComposerContext, ComposerTransport } from "../../lib/composer";
import { composing } from "../../lib/composing";
import { errorMessage } from "../../lib/errors";
import { fitTextarea } from "../../lib/fitTextarea";
import { useLasting } from "../../lib/hooks";
import type { ProjectEnvApi } from "../../lib/projectEnv";
import type { PromptScope } from "../../lib/savedPrompts";
import { type SecretShape, secretShape } from "../../lib/secretShapes";
import { steady } from "../../lib/steady";
import { holdsWords } from "../../lib/typed";
import { type Pasted, takeTyping } from "../../lib/typing";
import { Kept } from "../Kept";
import { MakeRoom } from "../MakeRoom";
import { VariableDialog, type VariableDraft } from "../project/VariableForm";
import { type PromptActions, usePromptBox } from "../prompts/usePromptBox";
import { FromIssue, IssueChip } from "../pulls/FromIssue";
import type { CanvasBridge } from "./CanvasPane";
import { ContextChips, MentionMenu, useComposerContext } from "./ComposerContext";
import {
  DictationBar,
  DictationButton,
  DictationGhost,
  revealDictation,
  useDictation,
} from "./Dictation";
import { movePickerFocus } from "./PickerChoices";
import { closePopover, Popover } from "./Popover";
import { TypingAgain } from "./TypingAgain";

/** What stands in the row under the message, for the way it takes when something joins it. */
const ROW_PARTS = ".chat-composer-controls > *, .chat-composer-actions > *";

/**
 * The message box: Enter sends, Shift+Enter starts a new line; Send, and Stop while a turn runs or
 * starts (Force stop while it cancels). A leading `/` opens the agent's slash commands, filtered by
 * what follows it; choosing one inserts `/name `. Text is sent exactly as typed, and stays when
 * sending fails.
 */
export const Composer = steady(function Composer({
  status,
  commands,
  error,
  onSend,
  onSteer,
  preferSteer = false,
  onRedirect,
  onStop,
  onForceStop,
  controls,
  promptScope,
  agentName = "the agent",
  chatId,
  contextApi,
  blocked = false,
  away = false,
  runningTasks = 0,
  canvas,
  variables,
}: {
  readonly promptScope?: PromptScope;
  readonly status: SessionStatus;
  readonly commands: readonly SlashCommand[];
  readonly error: string | null;
  /** Answers whether the text was taken. */
  readonly onSend: (text: string, context?: ComposerContext) => Promise<boolean>;
  readonly preferSteer?: boolean;
  readonly onRedirect?: (text: string, context?: ComposerContext) => Promise<boolean>;
  readonly onSteer?: (text: string, context?: ComposerContext) => Promise<boolean>;
  readonly onStop: () => void;
  readonly onForceStop: () => void;
  readonly controls?: ReactNode;
  readonly agentName?: string;
  readonly chatId?: string;
  readonly contextApi?: ComposerTransport;
  /** Sending waits. Writing and dictating go on: what is said only goes into the draft. */
  readonly blocked?: boolean;
  /** Out of sight: a request stands in its place, or another page is in front of the chat. */
  readonly away?: boolean;
  /** Background tasks running now: Stop ends them with the turn, and says so. */
  readonly runningTasks?: number;
  /** The chat's canvas: whether it is open, its toggle, and the link it adds to the draft through. */
  readonly canvas?: {
    readonly open: boolean;
    readonly onToggle: () => void;
    readonly bridge: CanvasBridge;
  };
  /**
   * The chat's project, for its variables and secrets: "+" adds one, and a key pasted into the
   * box (an API key, a token) is offered a place there instead of in the message.
   */
  readonly variables?: {
    readonly projectId: string;
    readonly projectName: string;
    readonly api?: ProjectEnvApi;
  };
}) {
  const [active, setActive] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const ghostNode = useRef<HTMLDivElement>(null);
  const context = useComposerContext(chatId, contextApi);
  const { text, setText } = context;
  // The canvas adds its drawing and its text through this draft.
  const contextRef = useRef(context);
  contextRef.current = context;
  const canvasBridge = canvas?.bridge;
  // Something the canvas added just arrived: the capsule's rim says so for a moment.
  const [received, setReceived] = useState(0);
  useEffect(() => {
    if (!received) return;
    const settle = window.setTimeout(() => setReceived(0), 1600);
    return () => window.clearTimeout(settle);
  }, [received]);
  useEffect(() => {
    if (!canvasBridge) return;
    const bridge = canvasBridge;
    bridge.composer = {
      addImage: (bytes, replace, name = "Canvas.png") =>
        contextRef.current.pasteImage(bytes, name, replace),
      putText: (value, previous) =>
        contextRef.current.setText((current) => {
          if (previous && current.includes(previous))
            return value ? current.replace(previous, value) : current.replace(previous, "").trim();
          if (!value) return current;
          return current.trim()
            ? `${current.trimEnd()}

${value}`
            : value;
        }),
      full: () =>
        contextRef.current.attachments.length + contextRef.current.annotations.length >= 8,
      holds: (image, value) =>
        (image === null ||
          contextRef.current.attachments.some((attachment) => attachment.id === image)) &&
        (value === null || contextRef.current.text.includes(value)),
      announce: () => setReceived((count) => count + 1),
    };
    bridge.changed();
    return () => {
      bridge.composer = null;
      bridge.changed();
    };
  }, [canvasBridge]);
  // The canvas reads whether the draft still holds what it added.
  useEffect(() => {
    void text;
    void context.attachments;
    canvasBridge?.changed();
  }, [canvasBridge, text, context.attachments]);
  const dictation = useDictation({
    api: contextApi?.dictation,
    input,
    text,
    setText,
    away,
  });
  const dictating = dictation?.busy ?? false;
  // A key pasted into the box, offered a place among the project's secrets until it is saved,
  // kept, or taken out of the draft; and the variable dialog with what it starts with.
  const [pastedKey, setPastedKey] = useState<{ shape: SecretShape; pasted: string } | null>(null);
  const [variable, setVariable] = useState<{
    initial?: Partial<VariableDraft>;
    pasted?: string;
  } | null>(null);
  const keyShown =
    pastedKey && variables && text.includes(pastedKey.pasted.trim()) ? pastedKey : null;
  // The message box has focus back in the commit that takes the variable dialog out, whatever
  // opened it (the + menu's item and the pasted key's offer are both gone by then). Not in a frame
  // after the close, which can come while the dialog is still there and the box inert, and not in
  // a passive effect, which WebKit runs a frame later with focus on nothing meanwhile.
  const variableOpen = variable !== null;
  const variableWasOpen = useRef(false);
  useLayoutEffect(() => {
    if (variableWasOpen.current && !variableOpen) input.current?.focus();
    variableWasOpen.current = variableOpen;
  }, [variableOpen]);
  const offerVariable = (pasted: string) => {
    const shape = variables ? secretShape(pasted) : null;
    if (shape) setPastedKey({ shape, pasted });
  };
  // Whoever was writing in the chat that made way for this one goes on writing here.
  const takePaste = useRef<(paste: Pasted) => void>(null);
  takePaste.current = ({ text, files }) => {
    offerVariable(text);
    context.addFiles(files);
  };
  useLayoutEffect(() => {
    if (!away && context.ready && chatId && input.current)
      return takeTyping(chatId, input.current, (paste) => takePaste.current?.(paste));
  }, [context.ready, chatId, away]);
  const [mentionsFound, setMentionsFound] = useState<{
    readonly chat: string;
    readonly query: string;
    readonly items: readonly FileMention[];
  } | null>(null);
  const [mentionError, setMentionError] = useState<string | null>(null);
  const mentionQuery =
    !menuClosed && contextApi ? text.match(/(?:^|\s)@([^\s]*)$/)?.[1] : undefined;
  // Until the answer to the last letter is there, the files that still show what is typed stand:
  // the list does not blink, and Enter takes none that was found for something else (lib/typed.ts).
  const mentionItems =
    mentionQuery !== undefined && mentionsFound && mentionsFound.chat === chatId
      ? mentionsFound.items.filter(
          (item) => mentionsFound.query === mentionQuery || holdsWords(item.path, mentionQuery),
        )
      : [];
  useEffect(() => {
    setMentionError(null);
    if (!contextApi || !chatId || mentionQuery === undefined) {
      setMentionsFound(null);
      return;
    }
    let disposed = false;
    const timer = window.setTimeout(() => {
      void contextApi
        .mentions(chatId, mentionQuery)
        .then((items) => {
          if (!disposed) setMentionsFound({ chat: chatId, query: mentionQuery, items });
        })
        .catch((error) => {
          if (disposed) return;
          setMentionsFound(null);
          setMentionError(errorMessage(error));
        });
    }, 120);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [contextApi, chatId, mentionQuery]);
  const steerable = onSteer !== undefined && status === "running";
  const liveFirst = preferSteer && steerable;
  const hint = context.annotations.length
    ? "Add a message (optional)"
    : liveFirst
      ? "Steer the coordinator…"
      : composerPlaceholder(status, agentName);
  // The box grows with the draft, with dictated words still in its ghost, and, while it is empty,
  // with its hint, up to 240px; with the canvas open, up to 120px, so a long draft scrolls instead
  // of shrinking the drawing.
  const fitMax = canvas?.open ? 120 : 240;
  // biome-ignore lint/correctness/useExhaustiveDependencies: The value, the hint and the ghost change scrollHeight after React commits them.
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const ghost = ghostNode.current;
    // Once the words are set, the draft holds them itself.
    fitTextarea(field, 48, fitMax, () =>
      ghost && ghost.dataset.mode !== "set" ? ghost.scrollHeight : 0,
    );
    if (ghost) revealDictation(ghost, field);
  }, [text, hint, dictation?.layout, fitMax]);
  const fieldId = useId();
  const prompts = usePromptBox({
    input,
    scope: promptScope,
    text,
    setText,
    commands,
    disabled: away || sending || dictating,
    closeAgentMenu: () => setMenuClosed(true),
  });
  const mentionId = useId();
  const mentionOpen = mentionItems.length > 0;
  const empty =
    text.trim() === "" &&
    !context.attachments.length &&
    !context.mentions.length &&
    !context.annotations.length &&
    !context.issues.length;
  const working = status === "running" || status === "starting";
  /** What stands at the row's end: Send, Stop in its place, or Stop beside Send and its other way. */
  const ends =
    !working && status !== "cancelling" ? "send" : empty ? "stop" : `both ${status} ${steerable}`;
  /** Stop takes Send's place where it stands. Only what comes beside them makes the row move. */
  const room = ends.startsWith("both") ? ends : "one";
  const row = useRef<HTMLDivElement>(null);

  const send = async (steer = liveFirst, redirect = false): Promise<void> => {
    if (sending || dictating || context.busy || blocked || empty) return;
    if (steer && (!onSteer || status !== "running")) return;
    const outgoing = prompts.prepare();
    if (outgoing === null) return;
    setSending(true);
    try {
      const sent = {
        text: outgoing,
        attachments: context.attachments.map((item) => item.id),
        mentions: [...context.mentions],
        ...(context.issues.length ? { issues: [...context.issues] } : {}),
        ...(context.annotations.length ? { annotations: [...context.annotations] } : {}),
      };
      const submit = redirect && onRedirect ? onRedirect : steer && onSteer ? onSteer : onSend;
      const accepted =
        context.attachments.length ||
        context.mentions.length ||
        context.annotations.length ||
        context.issues.length
          ? await submit(outgoing, sent)
          : await submit(outgoing);
      if (accepted) {
        context.consume(sent, steer);
      }
    } finally {
      setSending(false);
    }
  };

  const chooseMention = (item: FileMention): void => {
    context.addMention(item.path);
    setText((value) => value.replace(/@[^\s]*$/, ""));
    setMentionsFound(null);
    setActive(0);
    input.current?.focus();
  };

  return (
    <div
      className="chat-composer"
      {...context.drop}
      data-tour="composer"
      data-working={working ? "" : undefined}
      data-received={received ? "" : undefined}
    >
      {context.issues.map((issue) => (
        <IssueChip
          key={issue.key}
          pick={issue}
          remove={() => context.setIssues(context.issues.filter((item) => item !== issue))}
        />
      ))}
      <ContextChips context={context} />
      {keyShown && variables ? (
        <div className="chat-composer-notice" role="status" data-testid="composer-secret">
          <p>
            That looks like {keyShown.shape.kind}. Keep it as a {variables.projectName} secret
            instead: agents get it in their shells, and it stays out of the chat.
          </p>
          <div className="chat-composer-notice-actions">
            <button
              type="button"
              className="g-button g-button-28"
              data-testid="composer-secret-save"
              onClick={() => {
                setVariable({
                  initial: { name: keyShown.shape.name, value: keyShown.shape.value, secret: true },
                  pasted: keyShown.pasted,
                });
                setPastedKey(null);
              }}
            >
              Save as a secret…
            </button>
            <button
              type="button"
              className="g-button g-button-ghost g-button-28"
              data-testid="composer-secret-keep"
              onClick={() => setPastedKey(null)}
            >
              Keep in message
            </button>
          </div>
        </div>
      ) : null}
      {mentionOpen ? (
        <MentionMenu
          id={mentionId}
          items={mentionItems}
          active={Math.min(active, mentionItems.length - 1)}
          onChoose={chooseMention}
        />
      ) : null}
      {prompts.view}
      <label htmlFor={fieldId} className="sr-only">
        Message
      </label>
      <div className="chat-composer-field" data-ghost={dictation?.ghost ? "" : undefined}>
        <textarea
          ref={input}
          id={fieldId}
          className="g-textarea"
          data-testid="composer-input"
          value={text}
          disabled={!context.ready}
          readOnly={dictating}
          onBlur={() => void context.flush()}
          placeholder={hint}
          title="Enter sends, Shift+Enter adds a line, / lists commands, @ mentions a file"
          aria-controls={mentionOpen ? mentionId : prompts.menu}
          onPaste={(event) => {
            offerVariable(event.clipboardData?.getData("text/plain") ?? "");
            context.onPaste(event);
          }}
          onChange={(event) => {
            dictation?.interrupt();
            setText(event.currentTarget.value);
            setMenuClosed(false);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (composing(event.nativeEvent)) return;
            // While dictating, the draft is the dictation's: Enter finishes it, as on its button.
            if (dictating) {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                dictation?.finish();
              }
              return;
            }
            if (mentionOpen) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive((value) => (value + step + mentionItems.length) % mentionItems.length);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                const item = mentionItems[Math.min(active, mentionItems.length - 1)];
                if (item) {
                  event.preventDefault();
                  chooseMention(item);
                  return;
                }
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setMenuClosed(true);
                return;
              }
            }
            if (prompts.keys(event)) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        {prompts.overlay}
        {dictation?.ghost ? (
          <DictationGhost
            key={dictation.ghost.key}
            ghost={dictation.ghost}
            node={ghostNode}
            onSettled={dictation.settled}
          />
        ) : null}
      </div>
      <MakeRoom list={row} parts={ROW_PARTS} order={room} still={dictation?.open} />
      <Kept className="chat-composer-controls" list={row} away={dictation?.open ?? false}>
        {contextApi || canvas || variables || prompts.actions ? (
          <AddMenu
            onIssue={
              contextApi
                ? (pick) => {
                    context.setIssues([pick]);
                    if (!text.trim()) setText("Work on this issue");
                  }
                : undefined
            }
            prompts={prompts.actions}
            onAttach={contextApi ? () => void context.pick() : null}
            attachDisabled={context.busy || sending}
            canvas={canvas ?? null}
            variables={
              variables
                ? { projectName: variables.projectName, onAdd: () => setVariable({}) }
                : null
            }
          />
        ) : null}
        {controls}
        <div className="chat-composer-actions" data-running={working ? "" : undefined}>
          {dictation ? (
            <DictationButton dictation={dictation} disabled={away || sending || !context.ready} />
          ) : null}
          <StopButton
            status={status}
            onStop={onStop}
            onForceStop={onForceStop}
            quiet={!empty && status !== "cancelling"}
            runningTasks={runningTasks}
          />
          {ends === "stop" ? null : (
            <SendControls
              status={status}
              steerable={steerable}
              liveFirst={liveFirst}
              onRedirect={onRedirect ? () => void send(false, true) : undefined}
              disabled={sending || dictating || context.busy || blocked || empty}
              agentName={agentName}
              onSend={() => void send()}
              onSteer={() => void send(!liveFirst)}
            />
          )}
        </div>
      </Kept>
      {dictation?.open ? <DictationBar dictation={dictation} /> : null}
      {error !== null || context.error !== null || mentionError !== null ? (
        <span role="alert" className="ui-error" data-testid="composer-error">
          {context.error ?? mentionError ?? error}
        </span>
      ) : null}
      {context.saveError && !context.ready ? (
        <TypingAgain
          chat={chatId}
          className="g-button g-button-28 chat-composer-retry"
          onClick={() => void context.retrySave()}
        >
          Retry
        </TypingAgain>
      ) : context.saveError ? (
        <button
          type="button"
          className="g-button g-button-28 chat-composer-retry"
          onClick={() => void context.retrySave()}
        >
          Retry draft save
        </button>
      ) : null}
      {variable && variables ? (
        <VariableDialog
          projectId={variables.projectId}
          projectName={variables.projectName}
          api={variables.api}
          initial={variable.initial}
          onSaved={(name) => {
            // The key leaves the draft; its name stands where it was, for the agent to use.
            const pasted = variable.pasted?.trim();
            if (pasted) setText((current) => current.replace(pasted, () => `$${name}`));
          }}
          onClose={() => setVariable(null)}
        />
      ) : null}
    </div>
  );
});

/**
 * "+": what can go into a message, in one menu (owner, 23 November 2026: the message box should be
 * simpler and more intuitive), where a paperclip and a pen sat side by side. Files and images open
 * the file picker; Canvas opens the drawing pane over the transcript. Dropping a file on the box,
 * pasting an image and typing @ for a project file still work without it, and the menu says so.
 */
export function AddMenu({
  onIssue,
  prompts,
  onAttach,
  attachDisabled,
  canvas = null,
  variables = null,
  tour = "attachments",
}: {
  readonly onIssue?: (pick: import("../../bindings").IssuePick) => void;
  readonly prompts?: PromptActions;
  readonly onAttach: (() => void) | null;
  readonly attachDisabled: boolean;
  /** None in New chat: a drawing belongs to its chat. */
  readonly canvas?: { readonly open: boolean; readonly onToggle: () => void } | null;
  /** Adds a variable or secret to the chat's project, which its agents get in their shells. */
  readonly variables?: { readonly projectName: string; readonly onAdd: () => void } | null;
  /** The tour's stop at this control, or null where the tour shows it elsewhere. */
  readonly tour?: string | null;
}) {
  const attachHint = useId();
  const canvasHint = useId();
  const variableHint = useId();
  const adds = [
    "files",
    "images",
    ...(canvas ? ["a drawing"] : []),
    ...(variables ? ["a secret"] : []),
  ];
  return (
    <Popover
      label="Add to message"
      tour={tour ?? undefined}
      className="chat-add-popover"
      round
      tip={`Add ${adds.slice(0, -1).join(", ")} or ${adds.at(-1)}`}
      trigger={<Plus size={16} aria-hidden="true" />}
    >
      <fieldset className="picker-choices" aria-label="Add to message" onKeyDown={movePickerFocus}>
        {onAttach ? (
          <button
            type="button"
            data-testid="composer-attach"
            aria-label="Files and images"
            aria-describedby={attachHint}
            disabled={attachDisabled}
            onClick={(event) => {
              closePopover(event.currentTarget);
              onAttach();
            }}
          >
            <Paperclip size={16} aria-hidden="true" />
            <span className="picker-choice-copy">
              <strong>Files and images</strong>
              <small id={attachHint}>
                Paste or drop up to eight. PDFs and DOCX send text only. Type @ for a project file.
              </small>
            </span>
          </button>
        ) : null}
        <FromIssue choose={onIssue} disabled={attachDisabled} />
        {prompts ? (
          <button
            type="button"
            onClick={(event) => {
              closePopover(event.currentTarget);
              prompts.open();
            }}
          >
            <BookOpen size={16} aria-hidden="true" />
            <span className="picker-choice-copy">
              <strong>Saved prompts</strong>
            </span>
          </button>
        ) : null}
        {prompts?.save ? (
          <button
            type="button"
            onClick={(event) => {
              closePopover(event.currentTarget);
              prompts.save?.();
            }}
          >
            <Bookmark size={16} aria-hidden="true" />
            <span className="picker-choice-copy">
              <strong>Save as a prompt</strong>
            </span>
          </button>
        ) : null}
        {canvas ? (
          <button
            type="button"
            data-testid="composer-canvas"
            aria-label={canvas.open ? "Close the canvas" : "Canvas"}
            aria-describedby={canvasHint}
            onClick={(event) => {
              closePopover(event.currentTarget);
              canvas.onToggle();
            }}
          >
            <PenTool size={16} aria-hidden="true" />
            <span className="picker-choice-copy">
              <strong>{canvas.open ? "Close the canvas" : "Canvas"}</strong>
              <small id={canvasHint}>
                Draw it and talk it through, then add it to this message.
              </small>
            </span>
          </button>
        ) : null}
        {variables ? (
          <button
            type="button"
            data-testid="composer-variable"
            aria-label="Variable or secret"
            aria-describedby={variableHint}
            onClick={(event) => {
              closePopover(event.currentTarget);
              variables.onAdd();
            }}
          >
            <KeyRound size={16} aria-hidden="true" />
            <span className="picker-choice-copy">
              <strong>Variable or secret</strong>
              <small id={variableHint}>
                Saved to {variables.projectName}. Agents get it in their shells, never in the chat.
              </small>
            </span>
          </button>
        ) : null}
      </fieldset>
    </Popover>
  );
}

/**
 * The send control. Idle: the send disc. While a turn runs, a typed message goes in one pill: an
 * agent that reads messages in its turn (Claude Code, Codex, Pi) offers "Steer" beside the Queue
 * disc, and nothing stops for it; one that takes them only between turns (every ACP agent) says
 * "After this turn" there instead, calm text and no dead control. The Queue disc is what Enter
 * does with both. While the agent starts, the same calm words say the message goes once it has
 * started, not that it is queued.
 *
 * A project's coordinator is there to be told things, so Enter steers it and Queue is the other
 * way. One that cannot be steered offers "Stop and send", which says what it ends.
 */
export function SendControls({
  status,
  steerable,
  liveFirst = false,
  onRedirect,
  disabled,
  agentName,
  onSend,
  onSteer,
}: {
  readonly status: SessionStatus;
  readonly liveFirst?: boolean;
  readonly onRedirect?: () => void;
  readonly steerable: boolean;
  readonly disabled: boolean;
  readonly agentName: string;
  readonly onSend: () => void;
  readonly onSteer: () => void;
}) {
  const after = useId();
  const working = status === "running" || status === "starting";
  const afterTurn = status === "running" && !steerable;
  const afterStart = status === "starting";
  return (
    <span
      className="chat-send-group"
      data-split={steerable || afterTurn || afterStart ? "" : undefined}
    >
      {afterStart ? (
        <span
          id={after}
          className="chat-after-turn"
          data-testid="composer-after-start"
          title={`${agentName} is starting. Your message goes once it is ready.`}
        >
          Once started
        </span>
      ) : steerable ? (
        <button
          type="button"
          className="chat-steer"
          data-testid="composer-steer"
          disabled={disabled}
          onClick={onSteer}
          title={
            liveFirst
              ? "Queue after this turn"
              : "Send this message into the running turn. Nothing stops."
          }
        >
          {liveFirst ? "Queue" : "Steer"}
        </button>
      ) : afterTurn && onRedirect ? (
        <button
          id={after}
          type="button"
          className="chat-steer"
          disabled={disabled}
          data-testid="composer-redirect"
          onClick={onRedirect}
          title={`Stops the turn and what ${agentName} runs in the background, then sends this message. Enter queues it instead.`}
        >
          Stop and send
        </button>
      ) : afterTurn ? (
        <span
          id={after}
          className="chat-after-turn"
          data-testid="composer-after-turn"
          title={`${agentName} takes messages after the current turn, not during it.`}
        >
          After this turn
        </span>
      ) : null}
      <button
        type="button"
        className="g-button g-button-accent g-button-icon chat-send"
        data-testid="composer-send"
        disabled={disabled}
        onClick={onSend}
        aria-label={
          liveFirst
            ? "Steer coordinator"
            : afterStart
              ? "Send once started"
              : working
                ? "Queue message"
                : "Send message"
        }
        aria-describedby={(afterTurn && !onRedirect) || afterStart ? after : undefined}
        title={
          liveFirst
            ? "Steer the running coordinator. Nothing stops. (Enter)"
            : afterStart
              ? `Send once ${agentName} has started (Enter)`
              : afterTurn
                ? `Queue for ${agentName} after this turn (Enter)`
                : working
                  ? "Queue message (Enter)"
                  : "Send message (Enter)"
        }
      >
        <ArrowUp size={16} strokeWidth={2.25} />
      </button>
    </span>
  );
}

/** How long a stop may take before the same button offers to force it. */
const FORCE_AFTER_MS = 1000;

/**
 * Stop while a turn runs or the agent starts; Force stop, in the same place, once stopping takes
 * longer than a moment (so the second press of a double click never forces it). Stop is the solid
 * circle while the message box is empty, and steps back to a soft one once there is a message to
 * queue, so the solid circle is always the next thing Enter does.
 */
export function StopButton({
  status,
  onStop,
  onForceStop,
  quiet = false,
  runningTasks = 0,
}: {
  readonly status: SessionStatus;
  readonly onStop: () => void;
  readonly onForceStop: () => void;
  readonly quiet?: boolean;
  /** Claude Code ends its background tasks when its turn is stopped: the button says so. */
  readonly runningTasks?: number;
}) {
  const ends =
    runningTasks > 0
      ? `Also ends ${runningTasks} background ${runningTasks === 1 ? "task" : "tasks"}.`
      : undefined;
  const stopping = status === "cancelling";
  // A chat that opens while its agent is being stopped offers it at once.
  const [opened] = useState(stopping);
  const lasts = useLasting(stopping, FORCE_AFTER_MS) || (stopping && opened);
  if (!stopping && status !== "running" && status !== "starting") return null;
  const look = lasts ? "g-button-danger" : quiet || stopping ? "" : "g-button-primary";
  return (
    <button
      type="button"
      className={`g-button g-button-icon chat-send ${look}`}
      data-testid={lasts ? "composer-force-stop" : stopping ? "composer-stopping" : "composer-stop"}
      data-quiet={look === "" ? "" : undefined}
      aria-disabled={stopping && !lasts ? true : undefined}
      onClick={lasts ? onForceStop : stopping ? undefined : onStop}
      aria-label={lasts ? "Force stop" : stopping ? "Stopping" : "Stop"}
      aria-description={stopping ? undefined : ends}
      title={
        lasts
          ? "Force stop (Esc)"
          : stopping
            ? "Stopping…"
            : ends
              ? `Stop (Esc). ${ends}`
              : "Stop (Esc)"
      }
    >
      <Square size={10} fill="currentColor" strokeWidth={0} />
    </button>
  );
}
