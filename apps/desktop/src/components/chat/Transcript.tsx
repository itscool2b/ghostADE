import { prefersReducedMotion } from "@ghost/ui";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  chatActivity,
  lastToolKind,
  liveReasoning,
  streamingText,
  thinkingNow,
} from "../../lib/chat/activity";
import type { ChatState } from "../../lib/chat/chatStore";
import { findMatches, highlightRanges } from "../../lib/chat/find";
import { bringIntoSight, foldOver } from "../../lib/chat/findInSight";
import { findMarks } from "../../lib/chat/findMarks";
import { useKeepStepsOpen } from "../../lib/chat/stepsPreference";
import { renderCache } from "../../lib/chat/transcript";
import { workingContext, workingSince } from "../../lib/chat/working";
import { useSame, useStickToBottom } from "../../lib/hooks";
import { steady } from "../../lib/steady";
import type { LogMoves, LogView, StickToBottom } from "../../lib/stick";
import { ChatDrawing } from "../art/Drawings";
import { Hold, useHeld } from "../whole";
import { type DisclosureChoices, DisclosureMemory } from "./DisclosureMemory";
import { FindBar } from "./FindBar";
import type { TurnActions } from "./TurnView";
import {
  type Glides,
  isOfTurn,
  promptHeight,
  type Toggles,
  type TurnRows,
  turnRowsCache,
} from "./turnRows";
import { UserMessage } from "./UserMessage";
import { type TranscriptRow, VirtualRows } from "./VirtualRows";
import { type LiveTail, NowLine } from "./WorkingLine";

/** A disclosure the reader toggled, while its rows glide: until when, and which way. */
interface Reveal {
  readonly kind: "open" | "close";
  readonly until: number;
}

/** No disclosure glides. */
const STILL: Glides = new Map();

/** Each a little longer than its glide (--g-dur-glide 240ms, --g-dur-panel 180ms). */
const OPEN_MS = 300;
const CLOSE_MS = 240;
/**
 * The chat's turns: "Load earlier" at the top while older pages remain, a marker when the oldest
 * loaded turn was cut by a page, then every turn as it renders. Follows the bottom while content
 * grows, unless the reader scrolled up.
 *
 * A turn reads as its prompt, then the agent's text and its stretches of work, each stretch one
 * disclosure however many calls it made, then one tail row: the working line while the turn runs,
 * its footer once it ends, in the same place, so ending a turn moves nothing.
 */
export const Transcript = steady(function Transcript({
  state,
  live,
  actions,
  onLoadEarlier,
  dockedRequests,
  checks,
  findRequest = 0,
}: {
  readonly state: ChatState;
  /** The session has a process (tools still running may finish). */
  readonly live: boolean;
  readonly actions: TurnActions;
  readonly checks?: ReadonlyMap<string, ReactNode>;
  readonly onLoadEarlier: () => void;
  readonly dockedRequests?: ReadonlySet<string>;
  /** Each new value opens find in chat, or focuses its field again (Ctrl+F). */
  readonly findRequest?: number;
}) {
  const [render] = useState(renderCache);
  const [rowsOf] = useState(turnRowsCache);
  const [disclosures] = useState<DisclosureChoices>(() => new Map());
  const [groups, setGroups] = useState<DisclosureChoices>(() => new Map());
  // Finished turns whose "Worked for" row was opened or closed, by segment; every other one
  // follows Settings > Chats > Keep steps open (folded unless it is on).
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const keepStepsOpen = useKeepStepsOpen();
  const [reveals, setReveals] = useState<ReadonlyMap<string, Reveal>>(() => new Map());
  const toggles = useMemo((): Toggles => {
    const glide = (key: string, open: boolean) => {
      if (prefersReducedMotion()) return;
      const until = performance.now() + (open ? OPEN_MS : CLOSE_MS);
      const reveal: Reveal = { kind: open ? "open" : "close", until };
      setReveals((current) => new Map(current).set(key, reveal));
    };
    return {
      fold: (segmentKey, rowKey, open) => {
        setFolds((current) => new Map(current).set(segmentKey, open));
        glide(rowKey, open);
      },
      group: (rowKey, phase, open) => {
        setGroups((current) => new Map(current).set(rowKey, { phase, open }));
        glide(rowKey, open);
      },
    };
  }, []);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const segments = useMemo(() => render(state.transcript, live), [render, state.transcript, live]);
  // Find in chat: the query, the match shown, and a count of requests to bring it into view.
  const [find, setFind] = useState<{
    readonly query: string;
    readonly index: number;
    readonly nonce: number;
  } | null>(null);
  useEffect(() => {
    if (findRequest > 0) setFind((current) => current ?? { query: "", index: 0, nonce: 0 });
  }, [findRequest]);
  const query = find?.query ?? "";
  const matches = useMemo(() => findMatches(segments, query), [segments, query]);
  const shown =
    find && matches.length > 0
      ? ((find.index % matches.length) + matches.length) % matches.length
      : 0;
  const current = find ? (matches[shown] ?? null) : null;
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef<StickToBottom | null>(null);
  const captureHistory = useRef<(() => void) | null>(null);
  const moves = useRef<LogMoves | null>(null);
  const [view, setView] = useState<LogView>("end");
  const followRef = useStickToBottom<HTMLDivElement>(state.transcript, stick, setView, moves);
  const scrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      scroller.current = node;
      return followRef(node);
    },
    [followRef],
  );
  // Their own words go in at the end, and take whoever sent them there, however far up they read.
  const said = useRef(state.said);
  useLayoutEffect(() => {
    if (said.current === state.said) return;
    said.current = state.said;
    moves.current?.goTo("end");
  }, [state.said]);
  const first = segments[0];
  const last = segments.at(-1);
  const status = state.session?.status ?? state.chat?.status ?? "stopped";
  const activity = chatActivity(state);
  const chatAgentId = state.chat?.agent_id ?? "generic";
  const chatAgentName = state.session?.agent_name ?? state.chat?.agent_name ?? "Agent";
  const at = typeof performance === "undefined" ? 0 : performance.now();
  // The turn still running at the end: its tail row shows the working line.
  const tailTurn =
    last !== undefined &&
    last.turnId !== null &&
    last.end === null &&
    (status === "running" || status === "cancelling" || status === "stopping")
      ? last
      : null;
  // A message on its way (its folder checkpoint saving) shows as sent, with "Sending" under it.
  const sending = state.sending;
  /** Words of theirs wait for the agent. Held ones wait for the person. */
  const wordsWait = state.queue.some((row) => !row.held);
  // Nothing was sent here yet. Whatever the agent does meanwhile (it starts as soon as a chat is
  // opened, it stops, it wants a sign-in) the header or a card says, and the page stays as it is.
  const untouched = segments.length === 0 && sending === null && !wordsWait && status !== "running";
  const line = useStatusLine(
    untouched || (tailTurn !== null && sending === null)
      ? null
      : sending !== null
        ? "Sending"
        : activity === "waiting"
          ? "Waiting on you"
          : status === "running"
            ? "Working"
            : status === "starting" && wordsWait
              ? "Starting session"
              : null,
  );
  /** A status line stood at the end as the chat was last drawn. */
  const stood = useRef(false);
  useLayoutEffect(() => {
    stood.current = line !== null;
  }, [line]);
  const tail = useSame<LiveTail | undefined>(
    tailTurn === null
      ? undefined
      : status !== "running"
        ? { kind: "stopping" }
        : activity === "waiting"
          ? { kind: "waiting" }
          : {
              kind: "working",
              seed: tailTurn.key,
              // While the agent thinks, the words are thinking words, whatever it ran before.
              context: thinkingNow(tailTurn) ? null : workingContext(lastToolKind(tailTurn)),
              visible: !streamingText(tailTurn),
              reasoning: liveReasoning(tailTurn),
              since: workingSince(`${state.chatId}:${tailTurn.key}`, Date.now()),
              model: state.session?.model ?? null,
              speed: state.session?.speed ?? null,
            },
  );
  const rows: TranscriptRow[] = [];
  let focusedGroup: TurnRows["focused"] = null;
  let leading: ReactNode = null;
  if (state.hasMore || first?.partial || state.skipped > 0)
    leading = (
      <div className="chat-segment">
        {state.hasMore ? (
          <div className="ui-row">
            <button
              type="button"
              className="g-button g-button-ghost"
              data-testid="load-earlier"
              disabled={state.loadingEarlier}
              onClick={() => {
                captureHistory.current?.();
                onLoadEarlier();
              }}
            >
              {state.loadingEarlier ? "Loading…" : "Load earlier"}
            </button>
            {state.earlierError !== null ? (
              <span role="alert" className="ui-error">
                {state.earlierError}
              </span>
            ) : null}
          </div>
        ) : null}
        {first?.partial ? (
          <p className="chat-marker">Earlier part of this turn not loaded</p>
        ) : null}
        {state.skipped > 0 ? (
          <p className="chat-marker">
            {state.skipped === 1
              ? "1 entry was written by a newer Ghost and can't be shown."
              : `${state.skipped} entries were written by a newer Ghost and can't be shown.`}
          </p>
        ) : null}
      </div>
    );
  const moving = [...reveals].filter(([, reveal]) => reveal.until > at);
  for (const segment of segments) {
    // Each turn keeps the agent that ran it, after the chat switches agents too.
    const turnAgent = segment.turnId === null ? undefined : state.turnAgents.get(segment.turnId);
    const glides = moving.filter(([key]) => isOfTurn(key, segment));
    const turn = rowsOf({
      segment,
      check: segment.turnId ? checks?.get(segment.turnId) : undefined,
      agentId: turnAgent?.agent_id ?? chatAgentId,
      agentName:
        turnAgent === undefined || turnAgent.agent_id === chatAgentId
          ? chatAgentName
          : turnAgent.agent_name,
      active: status === "running" && segment === last && segment.end === null,
      live,
      actions,
      docked: dockedRequests,
      unfolded:
        (folds.get(segment.key) ?? keepStepsOpen) ||
        (current?.folded === true && current.segmentKey === segment.key),
      keepStepsOpen,
      groups,
      glides:
        glides.length === 0 ? STILL : new Map(glides.map(([key, reveal]) => [key, reveal.kind])),
      focusedKey: focusedKey !== null && isOfTurn(focusedKey, segment) ? focusedKey : null,
      tail: segment === tailTurn ? tail : undefined,
      stood: segment === tailTurn && stood.current,
      toggles,
    });
    if (turn.focused !== null) focusedGroup = turn.focused;
    for (const row of turn.rows) rows.push(row);
  }
  if (sending !== null)
    rows.push({
      key: `sending:${sending.prompt_id}`,
      estimate: promptHeight(sending.text),
      arrive: false,
      content: (
        <div
          className="chat-segment chat-sending"
          data-testid="sending-message"
          data-test-prompt-id={sending.prompt_id}
        >
          <UserMessage
            item={{
              kind: "user",
              key: `sending:${sending.prompt_id}`,
              text: sending.text,
              ...(sending.origin ? { origin: sending.origin } : {}),
            }}
            images={{ type: "queued", prompt_id: sending.prompt_id }}
          />
          {sending.parts.some((part) => part.type === "mention") ? (
            <ul aria-label="Message attachments">
              {sending.parts.flatMap((part) =>
                part.type === "mention" ? (
                  <li key={`mention:${part.path}`}>Mentioned file: {part.path}</li>
                ) : (
                  []
                ),
              )}
            </ul>
          ) : null}
        </div>
      ),
    });
  // One line whose words change, under one key: a line for each word would leave and come again.
  if (line !== null)
    rows.push({
      key: "now",
      estimate: 28,
      content: (
        <NowLine agentId={chatAgentId} agentName={chatAgentName} label={line} state={activity} />
      ),
    });
  // Joined once, it stays through every status and through joining again.
  const empty = untouched && state.session !== null;
  if (empty)
    rows.push({
      key: "empty",
      estimate: 200,
      content: (
        <div className="chat-empty">
          <ChatDrawing />
          <p className="chat-centered">Nothing here yet. Send a message to start.</p>
        </div>
      ),
    });
  // A reveal ends with a render, so the rows it kept or marked settle as they are.
  useEffect(() => {
    if (reveals.size === 0) return;
    const soonest = Math.min(...[...reveals.values()].map((reveal) => reveal.until));
    const timer = setTimeout(
      () =>
        setReveals((current) => {
          const now = performance.now();
          const kept = new Map([...current].filter(([, reveal]) => reveal.until > now));
          return kept.size === current.size ? current : kept;
        }),
      Math.max(0, soonest - performance.now()) + 16,
    );
    return () => clearTimeout(timer);
  }, [reveals]);
  const focusedGroupKey = focusedGroup?.key;
  const focusedGroupPhase = focusedGroup?.phase;
  useLayoutEffect(() => {
    if (focusedGroupKey === undefined || focusedGroupPhase === undefined) return;
    const key = focusedGroupKey;
    // A new group may form around a focused call. Keep it open when focus moves to its header,
    // so the header does not collapse before the user's subsequent click can toggle it.
    setGroups((current) =>
      current.get(key)?.open === true
        ? current
        : new Map(current).set(key, { phase: focusedGroupPhase, open: true }),
    );
  }, [focusedGroupKey, focusedGroupPhase]);
  const [promptHost, setPromptHost] = useState<HTMLDivElement | null>(null);
  // A message's pictures and files are known a moment after its words, and stand over them.
  const { waits, hold } = useHeld();
  // Paints the matches that are rendered, and says where the one shown is.
  const paintFind = useRef<(() => Range | null) | null>(null);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const marks = findMarks(element);
    if (!query.trim() || matches.length === 0) {
      marks.clear();
      return;
    }
    const rowsWith = new Set(matches.map((match) => match.rowKey));
    // Rows come and go as the reader scrolls; each change paints the rendered ones again.
    const paint = (): Range | null => {
      const all: Range[] = [];
      let shownRange: Range | null = null;
      for (const row of element.querySelectorAll<HTMLElement>("[data-row-key]")) {
        const key = row.dataset.rowKey;
        if (!key || !rowsWith.has(key)) continue;
        const content = row.querySelector(".chat-user-text, .chat-message") ?? row;
        const ranges = highlightRanges(content, query);
        all.push(...ranges);
        if (current?.rowKey === key)
          shownRange = ranges[Math.min(current.occurrence, ranges.length - 1)] ?? null;
      }
      marks.paint(all, shownRange);
      return shownRange;
    };
    paint();
    paintFind.current = paint;
    let pending = 0;
    // A frame that was asked for stays: an answer whose words come with every frame would put it
    // off for as long as it is written.
    const again = () => {
      pending ||= requestAnimationFrame(() => {
        pending = 0;
        paint();
      });
    };
    const observer = new MutationObserver(again);
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    const leave = marks.follow(again);
    return () => {
      cancelAnimationFrame(pending);
      observer.disconnect();
      leave();
      marks.clear();
      paintFind.current = null;
    };
  }, [query, matches, current]);
  // Once for each request, the row is in view and its words are brought there, a long answer's
  // included. An answer that goes on being written asks for nothing: what the reader folds or
  // scrolls meanwhile stays theirs.
  const findNonce = find?.nonce;
  const matched = current !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new nonce is the request.
  useLayoutEffect(() => {
    if (!matched) return;
    const frame = requestAnimationFrame(() => {
      const element = scroller.current;
      let range = paintFind.current?.() ?? null;
      const fold = range && foldOver(range);
      if (fold) {
        flushSync(() => fold.click());
        range = paintFind.current?.() ?? null;
      }
      if (!element || !range) return;
      const by = bringIntoSight(range, element);
      if (fold || by !== 0) moves.current?.goTo(element.scrollTop + by);
    });
    return () => cancelAnimationFrame(frame);
  }, [matched, findNonce]);
  const closeFind = () => {
    setFind(null);
    scroller.current?.focus({ preventScroll: true });
  };
  return (
    <div className="chat-transcript-shell" data-waits={waits ? "" : undefined}>
      <div ref={setPromptHost} />
      {find ? (
        <FindBar
          query={find.query}
          onQuery={(next) =>
            setFind((value) => ({ query: next, index: 0, nonce: (value?.nonce ?? 0) + 1 }))
          }
          index={shown}
          count={matches.length}
          limited={state.hasMore}
          onStep={(step) =>
            setFind((value) =>
              value ? { ...value, index: shown + step, nonce: value.nonce + 1 } : value,
            )
          }
          onClose={closeFind}
          focusRequest={findRequest}
        />
      ) : null}
      <div className="chat-transcript-frame">
        <div
          ref={scrollRef}
          className="chat-transcript"
          data-empty={empty ? "" : undefined}
          role="log"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Scroll regions need keyboard navigation and a focus target after jumping to latest.
          tabIndex={0}
          aria-label="Transcript"
          data-testid="transcript"
        >
          <Hold.Provider value={hold}>
            <DisclosureMemory.Provider value={disclosures}>
              <VirtualRows
                promptHost={promptHost}
                running={tailTurn !== null}
                rows={rows}
                leading={leading}
                scroller={scroller}
                stick={stick}
                historyRevision={state.historyRevision}
                historyError={state.earlierError}
                captureHistory={captureHistory}
                moves={moves}
                focusedKey={focusedKey}
                onFocusKey={setFocusedKey}
                revealRow={current && find ? { key: current.rowKey, nonce: find.nonce } : null}
              />
            </DisclosureMemory.Provider>
          </Hold.Provider>
        </div>
      </div>
      {view === "away" ? (
        <button
          type="button"
          className="chat-latest"
          data-testid="jump-latest"
          onClick={() => {
            scroller.current?.focus({ preventScroll: true });
            moves.current?.goTo("end");
          }}
        >
          <span aria-hidden="true">↓</span> Latest
        </button>
      ) : null}
    </div>
  );
});

/** A gap between two turns this short stays quiet. */
const QUIET_GAP_MS = 1200;

/**
 * What the status line says now, if there is one. "Working" outside a turn is mostly the moment
 * between two of them, so on its own it comes only after a while; a line that stands there already
 * changes its words at once.
 */
function useStatusLine(label: string | null): string | null {
  const [stands, setStands] = useState(false);
  const quiet = label === "Working" && !stands;
  if (!quiet && stands !== (label !== null)) setStands(label !== null);
  useEffect(() => {
    if (!quiet) return;
    const timer = setTimeout(() => setStands(true), QUIET_GAP_MS);
    return () => clearTimeout(timer);
  }, [quiet]);
  return quiet ? null : label;
}
