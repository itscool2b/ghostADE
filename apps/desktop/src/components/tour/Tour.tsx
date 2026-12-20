import { usePrefersReducedMotion } from "@ghost/ui";
import { Wing } from "@ghost/ui/graphite";
import { Bot, ChevronRight, FolderOpen, MessageCircle, Wrench } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { OVER_BROWSER } from "../../lib/browserOcclusion";
import {
  type Box,
  FLIGHT_MS,
  flightPose,
  flightTime,
  glide,
  type Point,
  type Pose,
  place,
  poseTransform,
  WING_RATIO,
} from "../../lib/tour/flight";
import {
  offerWords,
  TOUR_TOPICS,
  type TourOffer,
  type TourSide,
  type TourStop,
  type TourTopic,
} from "../../lib/tour/stops";
import "./wing.css";
import "./tour.css";

/** A first invitation, the topic chooser or a flight from the sidebar's foot. */
export type TourState =
  | {
      readonly phase: "offer";
      readonly offer: TourOffer;
      /** Setup just ended: the wing flies in to its place before it asks. */
      readonly arrive?: boolean;
    }
  | { readonly phase: "topics" }
  | {
      readonly phase: "flight";
      readonly stops: readonly TourStop[];
      readonly topic?: TourTopic;
      readonly keepDraft: boolean;
    };

const TOPIC_ICONS = {
  intro: MessageCircle,
  agents: Bot,
  tools: Wrench,
  organize: FolderOpen,
};

/** How long a stop's control may take to show (a pane opening, a chat loading) before it is passed. */
const SEEK_MS = 900;
/** An optional button missing from an already visible chat can be passed sooner. */
const OPTIONAL_MS = 240;
/** How often a settled stop checks that its control is still where the ring is. */
const WATCH_MS = 150;
/** The wing's width at rest, when the sidebar's own logo cannot be measured (the rail). */
const HOME_SIZE = 30;

/** The sidebar's own logo: where the wing lives between flights. */
const HOME = ".chat-sidebar-footer-logo";

function homePose(): Pose {
  const box = document.querySelector(HOME)?.getBoundingClientRect();
  if (box && box.width > 0)
    return {
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
      angle: 0,
      bank: 0,
      size: box.width,
    };
  return { x: 12 + HOME_SIZE / 2, y: innerHeight - 30, angle: 0, bank: 0, size: HOME_SIZE };
}

/**
 * The stop's control: the first element carrying its name that is actually on screen. A name set
 * on the glyph inside a menu's button (the bell, More) stands for the whole button. Where several
 * carry the name (the speaker under every answer), the first one inside the window is the stop:
 * one scrolled out of view is only taken when none is in view.
 */
function findTarget({ id, target }: TourStop): HTMLElement | null {
  let drawn: HTMLElement | null = null;
  for (const node of document.querySelectorAll<HTMLElement>(`[data-tour="${target ?? id}"]`)) {
    const control = node.closest<HTMLElement>("summary") ?? node;
    const box = control.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    if (box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth)
      return control;
    drawn ??= control;
  }
  return drawn;
}

interface Shown {
  readonly stop: string;
  readonly card: Point;
  readonly side: TourSide;
  readonly duration: number;
  readonly ring: Box & { readonly radius: number };
}

function ringOf(node: HTMLElement): Shown["ring"] {
  const box = node.getBoundingClientRect();
  const corner = Number.parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0;
  const pad = 4;
  return {
    left: box.left - pad,
    top: box.top - pad,
    width: box.width + pad * 2,
    height: box.height + pad * 2,
    radius: Math.min(corner, box.height / 2) + pad,
  };
}

/**
 * The tour: Ghost's wing lifts off from the logo at the sidebar's foot, flies to one control after
 * another and settles beside each, nose toward it, while a card says what it is. Before a flight
 * it sits on the logo and asks. Nothing dims and nothing is covered but the card's own box: the
 * window stays live under it, and the tour ends at Escape, at its last stop, or when it is told
 * to stop.
 *
 * `onPrepare` brings a stop's place into view (New chat, an open chat) before the wing looks
 * for its control; a control that never shows is passed. `onEnd` gets how the flight ended and
 * the stops it reached or passed.
 */
export function Tour({
  state,
  available,
  onTake,
  onDecline,
  onPrepare,
  onEnd,
}: {
  readonly state: TourState;
  readonly available: readonly TourStop[];
  readonly onTake: (topic?: TourTopic) => void;
  readonly onDecline: () => void;
  readonly onPrepare: (stop: TourStop) => void;
  readonly onEnd: (outcome: "finished" | "stopped", visited: readonly string[]) => void;
}) {
  const reduced = usePrefersReducedMotion();
  const wing = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pose = useRef<Pose | null>(null);
  const frame = useRef(0);
  const titleId = useId();
  const bodyId = useId();
  const countId = useId();
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const [settled, setSettled] = useState(false);
  const [home, setHome] = useState<Pose | null>(null);
  const [leaving, setLeaving] = useState(false);
  const direction = useRef<1 | -1>(1);
  const visited = useRef<string[]>([]);
  // Stops whose control never showed (a chat without a browser, a worktree without Run): the
  // count at the card's foot leaves them out.
  const [passed, setPassed] = useState<readonly string[]>([]);
  // The latest callbacks, so a parent's re-render never restarts a flight.
  const calls = useRef({ onPrepare, onEnd });
  calls.current = { onPrepare, onEnd };
  const reducedNow = useRef(reduced);
  reducedNow.current = reduced;

  const draw = useCallback((next: Pose) => {
    pose.current = next;
    const node = wing.current;
    if (!node) return;
    node.style.width = `${next.size.toFixed(2)}px`;
    node.style.transform = poseTransform(next);
  }, []);
  const fly = useCallback(
    (to: Pose, ms: number, done?: () => void) => {
      cancelAnimationFrame(frame.current);
      const from = pose.current ?? homePose();
      if (ms <= 0 || reducedNow.current) {
        draw(to);
        done?.();
        return;
      }
      const started = performance.now();
      const step = (now: number) => {
        const t = reducedNow.current ? 1 : Math.min(1, (now - started) / ms);
        draw(flightPose(from, to, glide(t)));
        if (t < 1) frame.current = requestAnimationFrame(step);
        else done?.();
      };
      frame.current = requestAnimationFrame(step);
    },
    [draw],
  );
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // Before the first paint the wing stands exactly on the sidebar's logo, which hides while the
  // wing is out; arriving from setup, it starts large and high and flies down to it.
  const arrive = state.phase === "offer" && state.arrive === true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Placed once, when the tour mounts.
  useLayoutEffect(() => {
    if (arrive && !reducedNow.current) {
      draw({ x: innerWidth * 0.5, y: innerHeight * 0.28, angle: 205, bank: 0, size: 96 });
      fly(homePose(), FLIGHT_MS, () => setHome(homePose()));
    } else {
      draw(homePose());
      setHome(homePose());
    }
  }, []);

  const phase = state.phase;
  const stops = state.phase === "flight" ? state.stops : null;
  const stop = stops?.[index] ?? null;

  // The control the ring is on carries `data-tour-on`, so a control shown only under the hand
  // (a project's plus) shows while its stop names it.
  const marked = useRef<HTMLElement | null>(null);
  const mark = useCallback((node: HTMLElement | null) => {
    if (marked.current === node) return;
    marked.current?.removeAttribute("data-tour-on");
    node?.setAttribute("data-tour-on", "");
    marked.current = node;
  }, []);
  useEffect(() => () => mark(null), [mark]);

  const end = useCallback(
    (outcome: "finished" | "stopped") => {
      mark(null);
      setShown(null);
      setSettled(false);
      setLeaving(true);
      const destination = homePose();
      fly(destination, flightTime(pose.current ?? destination, destination), () =>
        calls.current.onEnd(outcome, visited.current),
      );
    },
    [fly, mark],
  );
  // Once a control has been skipped it is not retried on Back. Counts and navigation use
  // exactly the same list, even if the first or the last candidate was absent.
  const visible = stops?.filter((item) => !passed.includes(item.id)) ?? [];
  const position = stop ? visible.indexOf(stop) + 1 : 0;
  const move = (by: 1 | -1) => {
    if (!stops) return;
    direction.current = by;
    const next = visible[position - 1 + by];
    if (next) setIndex(stops.indexOf(next));
    else if (by > 0) end("finished");
  };

  /** Puts the ring, the card and the wing at `node`; `glideThere` flies, otherwise it jumps. */
  const settle = useCallback(
    (at: TourStop, node: HTMLElement, glideThere: boolean) => {
      const box = node.getBoundingClientRect();
      const size = card.current
        ? { width: card.current.offsetWidth, height: card.current.offsetHeight }
        : { width: 320, height: 160 };
      const placed = place(box, at.side, size, { width: innerWidth, height: innerHeight });
      mark(node);
      const duration = flightTime(pose.current ?? homePose(), placed.wing);
      setShown({ stop: at.id, card: placed.card, ring: ringOf(node), side: placed.side, duration });
      if (glideThere) {
        setSettled(false);
        fly(placed.wing, duration, () => setSettled(true));
      } else {
        cancelAnimationFrame(frame.current);
        draw(placed.wing);
        setSettled(true);
      }
    },
    [draw, fly, mark],
  );

  // A stop: bring its place into view, wait for its control, then fly to it. A control that
  // never shows is passed, in the direction the person was going.
  // biome-ignore lint/correctness/useExhaustiveDependencies: A flight advances by its index alone.
  useEffect(() => {
    if (phase !== "flight" || !stop || leaving) return;
    let live = true;
    let seeking = 0;
    let timer = 0;
    mark(null);
    setSettled(false);
    setShown(null);
    calls.current.onPrepare(stop);
    const started = performance.now();
    const seek = () => {
      if (!live) return;
      const node = findTarget(stop);
      if (node) {
        node.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (!visited.current.includes(stop.id)) visited.current.push(stop.id);
        settle(stop, node, true);
        return;
      }
      const ready =
        stop.place === "window" ||
        (stop.place === "chat" && document.querySelector('[data-tour="composer"]'));
      if (performance.now() - started < (ready ? OPTIONAL_MS : SEEK_MS)) {
        timer = window.setTimeout(seek, 45);
        return;
      }
      if (!visited.current.includes(stop.id)) visited.current.push(stop.id);
      setPassed((ids) => (ids.includes(stop.id) ? ids : [...ids, stop.id]));
      if (direction.current === -1 && position === 1) direction.current = 1;
      move(direction.current);
    };
    // One frame first, for the place just asked for to render.
    seeking = requestAnimationFrame(seek);
    return () => {
      live = false;
      cancelAnimationFrame(seeking);
      clearTimeout(timer);
    };
  }, [phase, index, leaving]);

  // Settled: the ring and the card follow their control when the window or a pane changes.
  useEffect(() => {
    if (phase !== "flight" || !stop || !settled || shown?.stop !== stop.id) return;
    const follow = (force = false) => {
      const node = findTarget(stop);
      if (!node) {
        end("stopped");
        return;
      }
      const ring = ringOf(node);
      if (
        force ||
        Math.abs(ring.left - shown.ring.left) > 1 ||
        Math.abs(ring.top - shown.ring.top) > 1 ||
        Math.abs(ring.width - shown.ring.width) > 1 ||
        Math.abs(ring.height - shown.ring.height) > 1
      )
        settle(stop, node, false);
    };
    const timer = setInterval(follow, WATCH_MS);
    const resize = () => follow(true);
    addEventListener("resize", resize);
    return () => {
      clearInterval(timer);
      removeEventListener("resize", resize);
    };
  }, [phase, stop, settled, shown, settle, end]);

  // Keep both the wing and the invitation attached to the real sidebar logo.
  const asking = home !== null && phase !== "flight";
  useEffect(() => {
    if (!asking) return;
    const align = () => {
      const destination = homePose();
      draw(destination);
      setHome(destination);
    };
    const sidebar = document.querySelector(".chat-sidebar");
    const observer = new ResizeObserver(align);
    if (sidebar) observer.observe(sidebar);
    addEventListener("resize", align);
    return () => {
      observer.disconnect();
      removeEventListener("resize", align);
    };
  }, [asking, draw]);

  // A requested topic or stop is read out. The automatic offer never takes focus.
  const placed = phase === "topics" && asking ? "topics" : shown?.stop;
  useEffect(() => {
    if (placed) heading.current?.focus({ preventScroll: true });
  }, [placed]);

  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || leaving) return;
    const onButton = event.target instanceof HTMLElement && event.target.closest("button") !== null;
    if (event.key === "Escape") {
      if (phase === "flight") end("stopped");
      else onDecline();
    } else if (phase !== "flight") return;
    else if (event.key === "ArrowRight" || (event.key === "Enter" && !onButton)) move(1);
    else if (event.key === "ArrowLeft") move(-1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  // Escape also works in the brief gap between stops. Let open controls own their own key.
  useEffect(() => {
    if (leaving) return;
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector("dialog[open], details[open] > summary:focus, [role=menu]") ||
        (event.target instanceof Element &&
          event.target.closest("input, textarea, select, [contenteditable=true], details[open]"))
      )
        return;
      event.preventDefault();
      if (phase === "flight") end("stopped");
      else onDecline();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [phase, leaving, end, onDecline]);

  const over = { [OVER_BROWSER]: "" };
  const atHome = home
    ? {
        left: Math.max(12, home.x - home.size / 2),
        bottom: innerHeight - (home.y - (home.size * WING_RATIO) / 2) + 12,
      }
    : undefined;
  const words = state.phase === "offer" ? offerWords(state.offer) : null;
  const last = position === visible.length;
  return (
    <div
      className="tour"
      data-phase={phase}
      data-side={shown?.side}
      data-testid="tour"
      style={shown ? ({ "--tour-flight": `${shown.duration}ms` } as CSSProperties) : undefined}
    >
      {shown && stop && shown.stop === stop.id ? (
        <div
          key={`ring-${stop.id}`}
          className="tour-ring"
          aria-hidden="true"
          style={
            {
              left: shown.ring.left,
              top: shown.ring.top,
              width: shown.ring.width,
              height: shown.ring.height,
              "--tour-radius": `${shown.ring.radius}px`,
            } as CSSProperties
          }
        />
      ) : null}
      <div
        ref={wing}
        className="tour-wing"
        data-settled={settled || asking ? "" : undefined}
        data-testid="tour-wing"
        aria-hidden="true"
        {...over}
      >
        <span className="tour-wing-float">
          <Wing small />
        </span>
      </div>
      {words && asking && !leaving ? (
        <section
          className="tour-card tour-offer"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          data-testid="tour-offer"
          data-placed=""
          style={atHome}
          {...over}
        >
          <h2 id={titleId} className="tour-title g-statement">
            {words.title}
          </h2>
          <p id={bodyId} className="tour-body">
            {words.body}
          </p>
          <div className="tour-actions">
            <button
              type="button"
              className="g-button g-button-primary g-button-28"
              onClick={() => onTake()}
            >
              {words.take}
            </button>
            <button
              type="button"
              className="g-button g-button-ghost g-button-28"
              onClick={onDecline}
            >
              Not now
            </button>
          </div>
        </section>
      ) : null}
      {phase === "topics" && asking ? (
        <section
          className="tour-card tour-topics"
          data-placed=""
          data-testid="tour-topics"
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          onKeyDown={keys}
          style={atHome}
          {...over}
        >
          <h2 ref={heading} id={titleId} tabIndex={-1} className="tour-title g-statement">
            Explore Ghost
          </h2>
          <p id={bodyId} className="tour-body">
            Choose a topic or replay the tour later in Settings under General.
          </p>
          <div className="g-card">
            {TOUR_TOPICS.map(({ id, title, detail }) => {
              const Icon = TOPIC_ICONS[id];
              const enabled = available.some((item) => item.topic === id);
              return (
                <button
                  type="button"
                  key={id}
                  className="g-card-open"
                  disabled={!enabled}
                  data-testid={`tour-topic-${id}`}
                  onClick={() => onTake(id)}
                >
                  <span className="g-card-text">
                    <Icon size={16} aria-hidden="true" />
                    <span>
                      <strong className="g-card-name">{title}</strong>
                      <span className="g-card-line">
                        {enabled ? detail : "Start a chat to explore these tools."}
                      </span>
                    </span>
                  </span>
                  <span className="g-card-open-end">
                    <ChevronRight size={14} aria-hidden="true" />
                  </span>
                </button>
              );
            })}
          </div>
          <div className="tour-actions">
            <button type="button" className="g-button g-button-primary" onClick={onDecline}>
              Done
            </button>
          </div>
        </section>
      ) : null}
      {stop && stops && !leaving ? (
        <section
          key={`card-${stop.id}`}
          ref={card}
          className="tour-card"
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          data-testid="tour-card"
          data-stop={stop.id}
          data-target={stop.target ?? stop.id}
          data-placed={shown?.stop === stop.id ? "" : undefined}
          style={shown?.stop === stop.id ? { left: shown.card.x, top: shown.card.y } : undefined}
          onKeyDown={keys}
          {...over}
        >
          <h2
            id={titleId}
            ref={heading}
            tabIndex={-1}
            className="tour-title"
            aria-describedby={`${bodyId} ${countId}`}
          >
            {stop.title}
          </h2>
          <p id={bodyId} className="tour-body">
            {stop.body}
          </p>
          <div className="tour-progress">
            <progress
              className="g-meter"
              value={position}
              max={visible.length}
              aria-label="Tour progress"
            />
            <span className="tour-count" id={countId}>
              {position} of {visible.length}
            </span>
          </div>
          <div className="tour-actions">
            <button
              type="button"
              className="g-button g-button-ghost g-button-28"
              onClick={() => end("stopped")}
            >
              End tour
            </button>
            <button
              type="button"
              className="g-button g-button-ghost g-button-28"
              disabled={position <= 1}
              onClick={() => move(-1)}
            >
              Back
            </button>
            <button
              type="button"
              className="g-button g-button-primary g-button-28"
              data-testid="tour-next"
              onClick={() => move(1)}
            >
              {last ? (state.phase === "flight" && state.topic ? "Topics" : "Done") : "Next"}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
