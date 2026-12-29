import { prefersReducedMotion } from "@ghost/ui";
import { bezierEase } from "@ghost/ui/graphite";
import {
  defaultRangeExtractor,
  elementScroll,
  measureElement,
  observeElementOffset,
  observeElementRect,
  useVirtualizer,
  type VirtualItem,
} from "@tanstack/react-virtual";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import type { ChatImageContext } from "../../bindings";
import { askAgain } from "../../lib/askAgain";
import { mayHaveAttachments, messageSummary } from "../../lib/chat/messageMedia";
import { opener, type Pressed, windowEnd } from "../../lib/chat/opening";
import {
  captureReadingAnchor,
  type ReadingAnchor,
  readingAnchorOffset,
} from "../../lib/chat/readingAnchor";
import { laidOut } from "../../lib/laidOut";
import { OwnScroll } from "../../lib/ownScroll";
import type { LogMoves, StickToBottom } from "../../lib/stick";
import { useMessageMedia } from "./ChatImages";

export interface TranscriptRow {
  readonly key: string;
  readonly content: ReactNode;
  readonly estimate: number;
  readonly retain?: boolean;
  readonly prompt?: {
    readonly key: string;
    readonly text: string;
    readonly media?: ChatImageContext;
  };
  /** A disclosure the reader just opened or closed: the row glides its height in or out. */
  readonly reveal?: "open" | "close";
  /** `false`: the row never fades in as new (the person's own message appears at once). */
  readonly arrive?: boolean;
}

/** The space between rows; a row's own padding adds to it where the rhythm needs more. */
const ROW_GAP = 8;

/** The rows drawn beyond each end of what shows. */
const OVERSCAN = 3;

/** How far a browser scrolls for an arrow key, and which part of the pane it goes for a page key. */
const LINE = 40;
const PAGE = 0.875;

/**
 * The height of a row that glides open or closed. The space after it comes and goes in the same
 * measure: whole from the first frame to the last, it would move the rows below at both ends.
 */
function glidingHeight(row: HTMLDivElement): number | null {
  const { reveal } = row.dataset;
  if (reveal !== "open" && reveal !== "close") return null;
  const clip = row.querySelector(".chat-reveal-clip");
  const shown = clip?.scrollHeight ? clip.clientHeight / clip.scrollHeight : 1;
  return row.offsetHeight - Math.round(ROW_GAP * (1 - shown));
}

/** What glides open just now, in a row or as rows of its own. */
const GLIDES_OPEN = '[data-reveal="open"] > .chat-reveal';

/** How it does (chat-reveal-open): --g-dur-glide and --g-ease. */
const GLIDE_MS = 240;
const glide = bezierEase(0.2, 0, 0, 1);

/**
 * What was pressed has come to rest so long after the first frame that shows it, and once the list
 * has kept its height for some frames: a row that came into view on the way has its own only a frame
 * later, which a computer that stood still gives long after that time. An agent that writes on lets
 * it keep none, so it is asked no more than so many times.
 */
const REST_MS = 400;
const REST_FRAMES = 3;
const MOST_FRAMES = 12;

/** How long a new row keeps its arrival mark: longer than its 240ms fade, so no render cuts it. */
const ARRIVAL_MS = 400;

/** More new rows than this at once is a load (a page, a reconnect), not live output: none fade. */
const MAX_ARRIVALS = 3;

/**
 * Stable row keys retain measured heights and the reading anchor as older history is prepended.
 *
 * The list is often behind Settings, mounted and not laid out: every row then measures nothing,
 * and its scroller has no height and stands at 0. It takes none of that for true, or it would come
 * back with its rows over one another and its reader somewhere else.
 */
export function VirtualRows({
  rows,
  leading,
  scroller,
  stick,
  historyRevision,
  historyError,
  captureHistory,
  moves,
  focusedKey,
  onFocusKey,
  promptHost,
  running,
  revealRow = null,
}: {
  readonly rows: readonly TranscriptRow[];
  readonly leading?: ReactNode;
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly stick: RefObject<StickToBottom | null>;
  readonly historyRevision: number;
  readonly historyError: string | null;
  readonly captureHistory: RefObject<(() => void) | null>;
  /** Moves the list, with the rows it comes to drawn in the same frame. */
  readonly moves: RefObject<LogMoves | null>;
  readonly focusedKey: string | null;
  readonly onFocusKey: (key: string | null) => void;
  readonly promptHost: HTMLDivElement | null;
  /** The agent is at work, and writes on at the end. */
  readonly running: boolean;
  /**
   * A row to bring into view and keep rendered (find in chat's current match). A new `nonce`
   * scrolls to it again, even for the same row.
   */
  readonly revealRow?: { readonly key: string; readonly nonce: number } | null;
}) {
  const reading = useRef<{ anchor: ReadingAnchor; revision: number } | null>(null);
  const viewportTop = useRef<number | null>(null);
  const returningToPrompt = useRef<string | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set by a reader's scroll gesture until its scroll event arrives (see scrollToFn).
  const readerScrolling = useRef(false);
  /** What the browser scrolls for the reader, and the jumps that wait for its end. */
  const [own] = useState(() => new OwnScroll(scroller));
  /** What its reader has pressed to open, until that has come to rest. */
  const opening = useRef<
    | (Pressed & {
        readonly key: string;
        readonly loads: boolean;
        since: number | null;
        glides: boolean;
      })
    | null
  >(null);
  const openingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The frame with its next step, or 0: the list has arrived. */
  const openingFrame = useRef(0);
  const [leadingHeight, setLeadingHeight] = useState(0);
  const leadingRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const measure = () => {
      if (laidOut(node)) setLeadingHeight(node.getBoundingClientRect().height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const focused = rows.findIndex((row) => row.key === focusedKey);
  const revealed = revealRow === null ? -1 : rows.findIndex((row) => row.key === revealRow.key);
  /** The rows a key is about to bring into view. */
  const [coming, setComing] = useState<{ readonly from: number; readonly to: number } | null>(null);
  const comingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The prompt whose line stands over the list, for as long as a key scrolls it. */
  const promptLine = useRef<TranscriptRow["prompt"]>(undefined);
  const retained = rows.flatMap((row, index) =>
    row.retain ||
    index === focused ||
    index === revealed ||
    (coming !== null && index >= coming.from && index <= coming.to) ||
    row.key === reading.current?.anchor.key
      ? [index]
      : [],
  );
  const keyAt = useCallback((index: number) => rows[index]?.key ?? index, [rows]);
  // New rows of live output fade in and rise 2px; rows that only re-enter the virtual window, a
  // history page and the first content never do. A key is new once: an opened group's calls
  // arrive with their reveal instead.
  const seen = useRef<{ keys: ReadonlySet<string>; revision: number } | null>(null);
  const arrivals = useRef(new Map<string, number>());
  const now = typeof performance === "undefined" ? 0 : performance.now();
  const before = seen.current;
  if (before !== null && before.keys.size > 0 && before.revision === historyRevision) {
    const fresh = rows.filter(
      (row) =>
        row.arrive !== false &&
        row.reveal === undefined &&
        !before.keys.has(row.key) &&
        !arrivals.current.has(row.key),
    );
    if (fresh.length <= MAX_ARRIVALS) for (const row of fresh) arrivals.current.set(row.key, now);
  }
  const arrived = (key: string) => {
    const at = arrivals.current.get(key);
    return at !== undefined && now - at < ARRIVAL_MS;
  };
  // When a row has another height (it glides open, more of it is shown, a line was written), the
  // rows below move in the same frame: they are rendered as it is measured. TanStack would do so
  // after the frame, which then shows them over the row, or a hole where it was.
  const [, follow] = useReducer((count: number) => count + 1, 0);
  const follower = useRef<ResizeObserver | null>(null);
  const followed = useRef(new Set<HTMLDivElement>());
  /** The rows' places as they were last rendered: the same list for as long as none has moved. */
  const drawn = useRef<readonly VirtualItem[]>([]);
  /** The list is not laid out. What has grown meanwhile has its place before it is seen again. */
  const away = useRef(false);
  /**
   * How far from its end the list still grows upward: at the end, for whoever follows it. For a
   * reader who has let go that is a place like any other: a prompt they open there stays where it
   * is. Asked again with every row that is measured, for a picture can load between the reader's
   * press and the render that comes of it.
   */
  const endHolds = () => (stick.current?.pinned === false ? -1 : 1);
  const virtual = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => scroller.current,
    // The room for the words themselves: while the terminal comes up under them the scroller
    // reaches further down than that, in its padding (PaneRoom, chat.css).
    observeElementRect: (instance, report) =>
      observeElementRect(instance, ({ width, height }) => {
        if (width === 0 && height === 0) return;
        const beyond = instance.scrollElement
          ? Number.parseFloat(getComputedStyle(instance.scrollElement).paddingBottom) || 0
          : 0;
        report({ width, height: height - Math.round(beyond) });
      }),
    // The list begins where its scroller stands: a chat opens at its end. Not told, the virtualizer
    // takes itself to stand at 0, draws the first rows and writes that 0 over the end.
    observeElementOffset: (instance, report) => {
      const element = instance.scrollElement;
      if (element && laidOut(element)) report(element.scrollTop, false);
      return observeElementOffset(instance, (offset, scrolls) => {
        const hidden = instance.scrollElement !== null && !laidOut(instance.scrollElement);
        report(hidden ? (instance.scrollOffset ?? offset) : offset, scrolls);
        if (!scrolls) setComing(null);
        // A jump lands past the rows kept ready (the scroll bar dragged, a fast wheel). They are
        // drawn in the frame that shows them: React would do it after a blank one.
        const seen = instance.range;
        if (!scrolls || hidden || seen === null) return;
        const ready = new Set(drawn.current.map((item) => item.index));
        for (let index = seen.startIndex; index <= seen.endIndex; index += 1)
          if (!ready.has(index)) {
            flushSync(follow);
            return;
          }
      });
    },
    measureElement: (node, entry, instance) => {
      instance.options.scrollEndThreshold = endHolds();
      const shown = laidOut(node);
      const height = (shown ? glidingHeight(node) : null) ?? measureElement(node, entry, instance);
      if (shown || height > 0) return height;
      const index = instance.indexFromElement(node);
      return (
        instance.itemSizeCache.get(instance.options.getItemKey(index)) ??
        instance.options.estimateSize(index)
      );
    },
    scrollToFn: (offset, options, instance) => {
      // Size corrections, and retries of a correction the old height clamped, are computed from the
      // last scroll offset the virtualizer read. A reader's jump (Home, a scrollbar drag) can land
      // before that scroll event, which WebKit may deliver a frame late; writing then would throw
      // the reader back. Skip it: the pending scroll event re-anchors and drops the stale retry.
      const element = instance.scrollElement;
      const known = instance.scrollOffset;
      if (
        readerScrolling.current &&
        element &&
        known !== null &&
        Math.abs(element.scrollTop - known) > 2
      )
        return;
      // A retry comes with nothing but its place, one the list is not at. An answer that grew by a
      // lot in one step leaves one over: its row reached past the end of the list, which went there
      // before it was measured. The virtualizer drops it once it hears that the list has moved, and
      // the real windows of macOS and Linux say so late. A reader who has let go would be taken
      // along by as much, with every line that is written under them. Whoever follows the end is
      // taken there by `follow`: in a view that got lower meanwhile (the terminal came up under it)
      // the end is further down than the place of the retry.
      if (options.adjustments === undefined && options.behavior === undefined && offset !== known)
        return;
      elementScroll(offset, options, instance);
      stick.current?.acknowledgeAdjustment();
      if (element && !own.lately) askAgain(element);
    },
    getItemKey: keyAt,
    estimateSize: (index) => rows[index]?.estimate ?? 320,
    overscan: OVERSCAN,
    gap: ROW_GAP,
    paddingStart: 24 + (leading ? leadingHeight + 16 : 0),
    paddingEnd: 32,
    anchorTo: "end",
    // Until the list is laid out and says how tall it is and where it stands, it is taken to be as
    // tall as the window and at its end, where a chat opens. Its last rows are then drawn with it:
    // told nothing, it was drawn empty first and everything around it was laid out twice.
    initialRect: { width: 0, height: globalThis.innerHeight ?? 0 },
    initialOffset: () => rows.reduce((sum, row) => sum + row.estimate + ROW_GAP, 0),
    scrollEndThreshold: endHolds(),
    useFlushSync: false,
    rangeExtractor: useCallback(
      (range) => {
        const visible = defaultRangeExtractor(range);
        // A keyboard user's focused disclosure must survive scrolling beyond the overscan range.
        return [...new Set([...visible, ...retained])].sort((a, b) => a - b);
      },
      [retained],
    ),
  });
  /** Gives every drawn row the height it has, and draws the list with them. */
  const settleRows = useCallback(() => {
    away.current = scroller.current === null || !laidOut(scroller.current);
    if (away.current) return;
    // React renders what else was waiting with the rows' new places, a picture or an answer. A
    // row that grows by that is told of in the next frame only, so all are asked until none has.
    for (let turn = 0; turn < 4; turn += 1) {
      for (const row of followed.current) {
        if (!row.isConnected) continue;
        const index = virtual.indexFromElement(row);
        const height = glidingHeight(row) ?? row.offsetHeight;
        const known = virtual.itemSizeCache.get(virtual.options.getItemKey(index));
        // By one it can differ from what TanStack took for the same height, rounded another way.
        if (known === undefined || Math.abs(height - known) > 1) virtual.resizeItem(index, height);
      }
      if (virtual.getVirtualItems() === drawn.current) return;
      flushSync(follow);
    }
  }, [virtual, scroller]);
  const measureRow = useCallback(
    (node: HTMLDivElement | null) => {
      virtual.measureElement(node);
      // TanStack leaves a row that mounts while the list scrolls unmeasured until its
      // ResizeObserver reports, which re-renders after the frame is painted with the row's
      // estimate. Pinned to the bottom, the list scrolls on every streamed frame, so a row added
      // at the foot shorter than its estimate (the working line, empty while it waits to show)
      // painted a gap that closed a frame later, the transcript jumping up; a slow Mac showed it.
      // Measured here, in the commit that mounts it, its size is in before the paint. Every other
      // row is left to TanStack, which holds rows still while the reader scrolls through history.
      if (node?.isConnected && stick.current?.pinned) {
        const index = virtual.indexFromElement(node);
        if (
          index === virtual.options.count - 1 &&
          !virtual.itemSizeCache.has(virtual.options.getItemKey(index))
        )
          virtual.resizeItem(index, virtual.options.measureElement(node, undefined, virtual));
      }
      if (node) {
        if (!followed.current.has(node)) {
          follower.current?.observe(node);
          followed.current.add(node);
        }
        return;
      }
      for (const element of followed.current)
        if (!element.isConnected) {
          follower.current?.unobserve(element);
          followed.current.delete(element);
        }
    },
    [virtual, stick],
  );
  useLayoutEffect(() => {
    seen.current = { keys: new Set(rows.map((row) => row.key)), revision: historyRevision };
    const at = performance.now();
    for (const [key, time] of arrivals.current)
      if (at - time > ARRIVAL_MS) arrivals.current.delete(key);
  });
  // Observers report in the order they were made. TanStack makes its own once it has the scroller,
  // and what that takes a row to measure is what this one draws in the same frame: made first, it
  // would draw its own number and the frame after it TanStack's, a pixel away. Strict Mode replays
  // this after disconnecting, with the same mounted rows.
  useLayoutEffect(() => {
    if (follower.current || !virtual.scrollElement || typeof ResizeObserver === "undefined") return;
    follower.current = new ResizeObserver(settleRows);
    for (const element of followed.current) follower.current.observe(element);
  });
  useLayoutEffect(
    () => () => {
      follower.current?.disconnect();
      follower.current = null;
    },
    [],
  );
  // A partial page may grow the anchor item itself. While restoring its visible text fragment,
  // automatic row-size compensation would apply that same prefix height a second time.
  virtual.shouldAdjustScrollPositionOnItemSizeChange =
    reading.current && reading.current.revision !== historyRevision ? () => false : undefined;
  const total = virtual.getTotalSize();
  // The browser holds the scroller at its end, and at 0 where the rows fit their window, and says
  // so in an event only when that moved it. The virtualizer goes on counting from the end it knew:
  // a step opened in a short chat took the message above it off the page.
  const end = Math.max(0, total - (virtual.scrollRect?.height ?? 0));
  if (virtual.scrollOffset !== null && virtual.scrollOffset > end) virtual.scrollOffset = end;
  const visibleItems = virtual.getVirtualItems();
  useLayoutEffect(() => {
    drawn.current = visibleItems;
  });
  // Explicit prompt navigation uses the viewport itself until the header has gone and the
  // second scrollToIndex below aligns that prompt in the enlarged viewport.
  const promptInset =
    returningToPrompt.current === null ? (promptHost?.getBoundingClientRect().height ?? 0) : 0;
  // Choose the prompt from the same point in the shell whether its header reserves space or
  // not. Otherwise the header's own scroll compensation can cross a prompt boundary and hide
  // the header again, reversing the compensation on the next frame.
  const offset = (virtual.scrollOffset ?? 0) - promptInset;
  const firstVisible = visibleItems.find((item) => item.end > offset + 1);
  // While a key scrolls the list it stays as it was: the room it takes, or gives back, would stop
  // a browser's smooth scroll on its way.
  const prompt = coming === null ? rows[firstVisible?.index ?? -1]?.prompt : promptLine.current;
  const promptIndex = prompt ? rows.findIndex((row) => row.key === prompt.key) : -1;
  const showPrompt =
    prompt &&
    promptIndex >= 0 &&
    (coming !== null || (firstVisible && promptIndex < firstVisible.index));
  useLayoutEffect(() => {
    promptLine.current = showPrompt ? prompt : undefined;
  });
  const attached = showPrompt && mayHaveAttachments(prompt.text);
  const { media, pending } = useMessageMedia(attached ? prompt.media : undefined);
  const waiting = attached && pending;
  const summary = !showPrompt
    ? ""
    : waiting
      ? "Loading attachments…"
      : messageSummary(prompt.text, attached ? media : null);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (!laidOut(element)) {
      away.current = true;
      return;
    }
    const top = element.getBoundingClientRect().top;
    const previous = viewportTop.current;
    viewportTop.current = top;
    if (returningToPrompt.current !== null && !showPrompt) {
      const index = rows.findIndex((row) => row.key === returningToPrompt.current);
      returningToPrompt.current = null;
      if (index >= 0) virtual.scrollToIndex(index, { align: "start" });
    } else if (previous !== null && Math.abs(top - previous) > 0.5) {
      // A list held at its end goes on there. What the virtualizer last heard can be a scroll event
      // behind, which WebKit sends a frame late, and counting from it would leave the end.
      if (stick.current?.pinned) {
        stick.current.follow();
        return;
      }
      // Releasing the prompt header enlarges the viewport and can clamp the DOM's scrollTop
      // before this effect runs. Adjust the pre-clamp position, or the header height is
      // subtracted twice and the first visible prompt can alternate on every frame.
      virtual.scrollToOffset((virtual.scrollOffset ?? element.scrollTop) + top - previous);
      stick.current?.acknowledgeAdjustment();
    }
  });
  /**
   * Says that the list was moved. The browser does in the next frame, WebKit in the one after it:
   * told at once, the rows it came to are drawn in the frame that shows them.
   */
  const sayMoved = useCallback(() => {
    readerScrolling.current = false;
    scroller.current?.dispatchEvent(new Event("scroll"));
  }, [scroller]);
  const halt = useCallback(() => {
    cancelAnimationFrame(openingFrame.current);
    openingFrame.current = 0;
  }, []);
  /** What was pressed is open, or its reader does something else. */
  const opened = useCallback(() => {
    if (openingTimer.current !== null) clearTimeout(openingTimer.current);
    openingTimer.current = null;
    halt();
    if (opening.current === null) return;
    opening.current = null;
    stick.current?.rest();
  }, [stick, halt]);
  /** Brings what was pressed into view as it opens (lib/chat/opening.ts). */
  const goAlong = (frame?: number) => {
    halt();
    const pressed = opening.current;
    const element = scroller.current;
    const row = virtual.measurementsCache[rows.findIndex(({ key }) => key === pressed?.key)];
    // More of an output comes where the button was: whoever asked for it reads on from there.
    if (!pressed || pressed.loads || !row || !element || !laidOut(element)) return;
    let rest = 0;
    const gliding = element.querySelectorAll(GLIDES_OPEN);
    for (const reveal of gliding) {
      const clip = reveal.firstElementChild;
      rest += clip ? clip.scrollHeight - reveal.clientHeight : 0;
    }
    if (gliding.length > 0) pressed.glides = true;
    // From the first frame that shows it, by the clock its glide has: a row that comes into view on
    // the way begins later. A frame that something long has kept waiting says when it was due.
    if (pressed.since === null)
      if (prefersReducedMotion()) pressed.since = Number.NEGATIVE_INFINITY;
      else if (frame !== undefined) pressed.since = performance.now();
    const now = Number(document.timeline.currentTime);
    const time = pressed.since === null ? 0 : Math.max(0, now - pressed.since) / GLIDE_MS;
    const end = windowEnd(pressed, {
      row: row.start,
      total: virtual.getTotalSize(),
      window: element.clientHeight + (promptHost?.getBoundingClientRect().height ?? 0),
      part: glide(time),
      glides: pressed.glides,
      rest,
      running,
    });
    if (end - element.clientHeight > element.scrollTop + 0.5) {
      virtual.scrollToOffset(end - element.clientHeight);
      queueMicrotask(sayMoved);
    }
    if (time < 1) openingFrame.current = requestAnimationFrame(goAlong);
  };
  const press = (target: EventTarget) => {
    const control = opener(target);
    const element = scroller.current;
    const node = control?.closest<HTMLElement>("[data-row-key]");
    if (!control || !element || !node || !element.contains(node)) return;
    opened();
    // From the place that was asked for just before, should that still wait.
    own.hurry();
    const row = virtual.measurementsCache[Number(node.dataset.index)];
    if (!row) return;
    const box = control.getBoundingClientRect();
    const head = box.top - node.getBoundingClientRect().top;
    const foot = head + box.height;
    const pressed = {
      key: String(row.key),
      loads: control.matches("[data-more]"),
      head,
      foot,
      below: virtual.getTotalSize() - (row.start + foot),
      room: element.scrollTop + element.clientHeight - (row.start + head),
      followed: stick.current?.pinned === true,
      since: null,
      glides: false,
    };
    opening.current = pressed;
    stick.current?.hold();
    let total = 0;
    let still = 0;
    let frames = 0;
    const look = () => {
      if (opening.current !== pressed) return;
      const busy = control.isConnected && control.matches(":disabled");
      // After a long stop the timers may all come before the next frame, and the list stands
      // wherever the stop has caught it.
      const goes = openingFrame.current !== 0 || element.querySelector(GLIDES_OPEN) !== null;
      if (busy || goes) {
        openingTimer.current = setTimeout(look, 100);
        return;
      }
      const now = virtual.getTotalSize();
      still = now === total ? still + 1 : 0;
      total = now;
      frames += 1;
      if (still >= REST_FRAMES || frames >= MOST_FRAMES) opened();
      else requestAnimationFrame(look);
    };
    // A slow computer keeps that frame waiting, and all that opens with it.
    requestAnimationFrame(() => {
      if (opening.current === pressed) openingTimer.current = setTimeout(look, REST_MS);
    });
  };
  useLayoutEffect(() => {
    moves.current = {
      goTo: (place) => {
        opened();
        // Let go of the end first, and with it rendered: the next row to grow would go back there.
        if (place !== "end") flushSync(() => stick.current?.release());
        own.jump(() => {
          readerScrolling.current = false;
          flushSync(() => {
            setComing(null);
            if (place === "end") stick.current?.pin();
            // A page down that was on its way may have come to the end meanwhile.
            else stick.current?.release();
          });
          if (place !== "end") virtual.scrollToOffset(place === "start" ? 0 : place);
          // A place is among the rows there are. Told at once, the list would take what a row
          // there has just grown by, a prompt unfolded for its match, for room above the reader.
          if (typeof place === "string") sayMoved();
        });
      },
      // The browser scrolls smoothly for a key, and stops where a row it passes moves the list: one
      // drawn for the first time has another height than was thought. So they have theirs before.
      ready: (towards) => {
        // From the place that was asked for just before, should that still wait.
        if (own.hurry() && towards < 0) stick.current?.release();
        const height = virtual.scrollRect?.height ?? 0;
        if (height === 0) return;
        for (let turn = 0; turn < 3; turn += 1) {
          const top = virtual.scrollOffset ?? 0;
          const first = virtual.getVirtualItemForOffset(Math.max(0, top + towards * height));
          const last = virtual.getVirtualItemForOffset(top + (towards < 0 ? 0 : 2 * height));
          if (!first || !last) break;
          const from = Math.max(0, first.index - OVERSCAN);
          const to = Math.min(virtual.options.count - 1, last.index + OVERSCAN);
          const ready = new Set(drawn.current.map((item) => item.index));
          let missing = 0;
          for (let index = from; index <= to; index += 1) if (!ready.has(index)) missing += 1;
          if (turn > 0 && missing === 0) break;
          flushSync(() =>
            setComing((known) => (known?.from === from && known.to === to ? known : { from, to })),
          );
          if (missing === 0) break;
          settleRows();
        }
        if (comingTimer.current !== null) clearTimeout(comingTimer.current);
        comingTimer.current = setTimeout(() => setComing(null), 1000);
        own.stir();
      },
      // Not by the browser: its scroll for a key ends where the page writes a place, and on a Mac
      // the place of a jump made just before the key can come after that scroll has begun.
      goOn: (towards, by) =>
        own.goOn(() => {
          const element = scroller.current;
          if (!element) return;
          const height = element.clientHeight;
          const far = by === "line" ? LINE : Math.max(height * PAGE, height - LINE);
          if (towards < 0) flushSync(() => stick.current?.release());
          virtual.scrollToOffset(element.scrollTop + towards * far);
          sayMoved();
        }),
    };
    return () => {
      moves.current = null;
    };
  }, [moves, stick, virtual, scroller, sayMoved, settleRows, own, opened]);
  useEffect(
    () => () => {
      own.drop();
      opened();
      if (comingTimer.current !== null) clearTimeout(comingTimer.current);
    },
    [own, opened],
  );
  const revealNonce = revealRow?.nonce;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new nonce is the request; the row index is read as it is then.
  useLayoutEffect(() => {
    if (revealNonce === undefined || revealed < 0) return;
    // An End from just before gives way to it, and the row and its words are there in one frame.
    own.settle();
    opened();
    const element = scroller.current;
    const key = rows[revealed]?.key;
    const row = element
      ? [...element.querySelectorAll<HTMLElement>("[data-row-key]")].find(
          (node) => node.dataset.rowKey === key,
        )
      : undefined;
    // A row already in full view stays put, and the transcript keeps following new output.
    if (row && element) {
      const box = row.getBoundingClientRect();
      const view = element.getBoundingClientRect();
      if (box.top >= view.top && box.bottom <= view.bottom) return;
    }
    stick.current?.release();
    virtual.scrollToIndex(revealed, { align: "center" });
    // Not inside of React's commit, which cannot draw the rows there.
    queueMicrotask(sayMoved);
  }, [revealNonce]);
  useLayoutEffect(() => {
    if (historyError !== null) reading.current = null;
    captureHistory.current = () => {
      const anchor = scroller.current && captureReadingAnchor(scroller.current);
      reading.current = anchor ? { anchor, revision: historyRevision } : null;
    };
    const pending = reading.current;
    const element = scroller.current;
    if (!pending || !element || pending.revision === historyRevision) return;
    const row = [...element.querySelectorAll<HTMLElement>("[data-row-key]")].find(
      (node) => node.dataset.rowKey === pending.anchor.key,
    );
    if (!row) return;
    // Measure synchronously before restoring a fragment. A page can prepend text into the same
    // message, or remove its old page marker, without changing that item's stable key.
    for (const node of element.querySelectorAll<HTMLDivElement>("[data-row-key]"))
      virtual.measureElement(node);
    const offset = readingAnchorOffset(row, pending.anchor);
    const item = virtual.getVirtualItems().find((item) => item.key === pending.anchor.key);
    if (offset !== null && item) {
      const target = item.start + offset + element.getBoundingClientRect().top - pending.anchor.y;
      if (Math.abs(element.scrollTop - target) > 1) virtual.scrollToOffset(target);
      stick.current?.acknowledgeAdjustment();
    }
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    // WebKit may deliver a ResizeObserver batch after the scroll write's first painted frames.
    // Keep one anchor until measurements have been quiet; any reader gesture cancels it at once.
    settleTimer.current = setTimeout(() => {
      reading.current = null;
      virtual.shouldAdjustScrollPositionOnItemSizeChange = undefined;
      settleTimer.current = null;
    }, 180);
  });
  useLayoutEffect(() => {
    const cancel = () => {
      reading.current = null;
      virtual.shouldAdjustScrollPositionOnItemSizeChange = undefined;
      if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    };
    // Listen on the document: this effect runs before the parent attaches the scroller's ref, so
    // the log element may not exist yet. Each handler looks it up when the event arrives.
    const inLog = (target: EventTarget | null) =>
      target instanceof Node && scroller.current?.contains(target) === true;
    let gestureTimer: ReturnType<typeof setTimeout> | null = null;
    const settle = () => {
      readerScrolling.current = false;
      if (gestureTimer !== null) clearTimeout(gestureTimer);
      gestureTimer = null;
    };
    const scrolled = (event: Event) => {
      if (event.target !== scroller.current) return;
      own.moved();
      settle();
    };
    const ended = (event: Event) => {
      if (event.target === scroller.current) own.ended();
    };
    const gesture = (event: Event) => {
      if (!inLog(event.target)) return;
      cancel();
      opened();
      // A press scrolls only on the scrollbar, which belongs to the container itself.
      if (event.type === "pointerdown" && event.target !== scroller.current) return;
      own.letGo();
      // A key is asked for its way first, and says so itself (`ready`).
      if (event.type !== "keydown") own.hurry();
      if (event.type === "pointerdown") own.hold();
      else if (event.type !== "keydown") own.stir();
      readerScrolling.current = true;
      if (gestureTimer !== null) clearTimeout(gestureTimer);
      gestureTimer = setTimeout(settle, 250);
    };
    const letGo = () => own.letGo();
    const options = { capture: true, passive: true };
    const heard: readonly (readonly [string, (event: Event) => void])[] = [
      ["wheel", gesture],
      ["touchmove", gesture],
      ["keydown", gesture],
      ["pointerdown", gesture],
      ["pointerup", letGo],
      ["pointercancel", letGo],
      ["scroll", scrolled],
      ["scrollend", ended],
    ];
    for (const [name, hear] of heard) document.addEventListener(name, hear, options);
    return () => {
      for (const [name, hear] of heard) document.removeEventListener(name, hear, options);
      settle();
      if (settleTimer.current !== null) clearTimeout(settleTimer.current);
      captureHistory.current = null;
    };
  }, [captureHistory, scroller, virtual, own, opened]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured height changes must follow the bottom only while the reader is pinned.
  useLayoutEffect(() => {
    stick.current?.follow();
    // Nothing scrolls while the list is away. One held at its end goes on there all the same, so
    // that its last rows are drawn when it comes back, and not a frame after an empty one.
    if (!away.current || !stick.current?.pinned || virtual.scrollOffset === end) return;
    virtual.scrollOffset = end;
    follow();
  }, [total, stick]);
  useLayoutEffect(() => {
    if (opening.current !== null) goAlong();
  });
  if (typeof window === "undefined") {
    return (
      <div className="chat-transcript-inner">
        {leading}
        {rows.map((row) => (
          <div key={row.key}>{row.content}</div>
        ))}
      </div>
    );
  }
  const content = (
    <div
      className="chat-transcript-inner chat-virtual"
      style={{ height: total }}
      data-testid="virtual-transcript"
      data-row-count={rows.length}
      onClickCapture={(event) => press(event.target)}
      onFocusCapture={(event) =>
        onFocusKey(
          (event.target as HTMLElement).closest<HTMLElement>("[data-row-key]")?.dataset.rowKey ??
            null,
        )
      }
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onFocusKey(null);
      }}
    >
      {/* All of them glide together when a pane beside them opens (PaneRoom). */}
      <div className="chat-virtual-rows">
        {leading ? (
          <div className="chat-virtual-row" ref={leadingRef} style={{ top: 24 }}>
            {leading}
          </div>
        ) : null}
        {visibleItems.map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          const motion = row.reveal ?? (arrived(row.key) ? "arrive" : undefined);
          return (
            <div
              key={item.key}
              ref={measureRow}
              data-index={item.index}
              data-row-key={row.key}
              data-reveal={motion}
              inert={row.reveal === "close"}
              className="chat-virtual-row"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              {/* The reveal wraps every row, always, so a reveal never remounts what it shows. */}
              <div className="chat-reveal">
                <div className="chat-reveal-clip">{row.content}</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
  return (
    <>
      {content}
      {showPrompt && promptHost
        ? createPortal(
            <button
              type="button"
              className="chat-sticky-prompt"
              data-testid="sticky-prompt"
              title={summary}
              aria-label={`Return to prompt: ${summary}`}
              onClick={() => {
                scroller.current?.focus({ preventScroll: true });
                opened();
                stick.current?.release();
                own.jump(() => {
                  returningToPrompt.current = prompt.key;
                  virtual.scrollToIndex(promptIndex, { align: "start" });
                  sayMoved();
                });
              }}
            >
              <span aria-hidden="true">↑</span>
              <span className={waiting ? "g-slow" : undefined}>{summary}</span>
            </button>,
            promptHost,
          )
        : null}
    </>
  );
}
