import { usePrefersReducedMotion } from "@ghost/ui";
import type { GhostHandle } from "@ghost/ui/graphite";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { SetupApi } from "../../lib/setup";
import type { TourStop, TourTopic } from "../../lib/tour/stops";
import { useTourKeys } from "./keys";
import { StopCard, type StopView } from "./StopCard";
import {
  absent,
  aimAt,
  chatOpen,
  findControl,
  homePose,
  NO_WORDS,
  type Words,
  wordsBy,
} from "./sight";
import type { TourStage } from "./stage";
import {
  type Far,
  HOLD_MS,
  HOLD_PANE_MS,
  LATE_PANE_MS,
  opensPane,
  type PaneKeeper,
  shows,
  watcher,
} from "./tries";

/** What a flight tells the screen, and what it asks of it. */
export interface FlightCalls {
  /** Whether the first prompt was sent off, in its rehearsal. */
  readonly sent: () => boolean;
  /** Enter on the card about the first prompt: the same as Enter in it. */
  readonly onSend: () => void;
  /** Puts a pane a stop opened back as it was. */
  readonly panes: PaneKeeper;
  /** Brings a stop's place into view (New chat, an open chat) before its control is looked for. */
  readonly onPrepare: (stop: TourStop) => void;
  /** The ghost is down at a stop: whatever was set up for the one before it can go. */
  readonly onPlaced: (stop: TourStop) => void;
  /** Stops the tour has gone on from, or could not show. */
  readonly onWalk: (stops: readonly string[]) => void;
  /** It is on its way home: the window goes back to what it showed. */
  readonly onLeave: () => void;
  /** It is home. How it ended, and the stops it reached or passed. */
  readonly onEnd: (outcome: "finished" | "stopped", visited: readonly string[]) => void;
}

/** How long a stop's control may take to show (a pane opening, a chat loading) before it is passed. */
const SEEK_MS = 900;
/** An optional button missing from an already visible chat can be passed sooner. */
const OPTIONAL_MS = 240;
/** A chat that has been open this long shows every control it has (Run comes with its worktree). */
const SETTLED_MS = 300;
/** How often a stop checks that its control is still where the light is. */
const WATCH_MS = 150;
/** A control that has been away this long is not coming back. */
const GONE_MS = 600;
/** How long a card takes to go (tour.css), and a frame more. */
const OUT_MS = 140;
/** How often the ghost looks at its control again while it waits for you. */
const GLANCE_MS = 5_200;
/** When the card after this one is made, out of sight, once this one stands. */
const READY_MS = 700;

interface At {
  readonly key: number;
  readonly stop: TourStop;
  /** How much of the way was walked, by the card before. */
  readonly from: number;
}

/**
 * A flight: from the sidebar's foot to one stop after another and home again. A control that never
 * shows is passed and left out of the count, and is not tried again on the way back.
 */
export function Flight({
  stage,
  ghost,
  stops,
  first,
  topic,
  over,
  setup,
  panes,
  ...calls
}: FlightCalls & {
  readonly stage: TourStage;
  readonly ghost: RefObject<GhostHandle | null>;
  readonly stops: readonly TourStop[];
  /** Which of them it begins at: a chapter goes on where it was left. */
  readonly first: number;
  readonly topic?: TourTopic;
  /** Something real began meanwhile (a chat was created): the tour makes way at once. */
  readonly over: boolean;
  readonly setup: SetupApi;
}) {
  const reduced = usePrefersReducedMotion();
  const latest = useRef(calls);
  latest.current = calls;
  /** Left out of the count: the stops this window has no control for, as far as that is known. */
  const [passed, setPassed] = useState<readonly string[]>(() => absent(stops).map(({ id }) => id));
  const [at, setAt] = useState<At>(() => {
    const here = stops.filter((stop) => !passed.includes(stop.id));
    const stop =
      stops.slice(first).find((stop) => here.includes(stop)) ?? here[0] ?? (stops[0] as TourStop);
    return { key: 0, stop, from: Math.max(0, here.indexOf(stop)) / Math.max(1, here.length) };
  });
  const [target, setTarget] = useState(at.stop.id);
  const [placed, setPlaced] = useState(false);
  const [far, setFar] = useState<Far | null>(at.stop.try ? "todo" : null);
  const [gone, setGone] = useState<{ readonly key: number; readonly view: StopView } | null>(null);
  /** The key of the card that is made already, for the stop after this one. */
  const [ready, setReady] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const card = useRef<HTMLElement>(null);
  const direction = useRef<1 | -1>(1);
  const visited = useRef(new Set<string>());
  /** Since when the open chat is there, or null while none is. */
  const opened = useRef<number | null>(null);
  const tried = useRef(new Set<string>());
  const watching = useRef<(() => Far) | null>(null);
  /** What can be read round the control: looked at before a flight and once the ghost is down. */
  const words = useRef<Words>(NO_WORDS);
  /** The ghost is down beside the control. */
  const landed = useRef(false);
  /** Your hand is somewhere in the window since the last stop, so the keyboard stays there. */
  const busy = useRef(false);

  // Counts and navigation use exactly the same list, even if the first or the last candidate was
  // absent.
  const visible = stops.filter((stop) => !passed.includes(stop.id));
  const position = visible.indexOf(at.stop) + 1;
  const view: StopView = {
    stop: at.stop,
    target,
    position: Math.max(1, position),
    total: Math.max(1, visible.length),
    from: at.from,
    far,
  };

  // The control the light is on carries `data-tour-on`, so one shown only under the hand (a
  // project's plus) shows while its stop names it.
  const marked = useRef<HTMLElement | null>(null);
  const mark = useCallback((node: HTMLElement | null) => {
    if (marked.current === node) return;
    marked.current?.removeAttribute("data-tour-on");
    node?.setAttribute("data-tour-on", "");
    marked.current = node;
  }, []);
  useEffect(() => () => mark(null), [mark]);

  const ended = useRef(false);
  const end = (outcome: "finished" | "stopped") => {
    if (ended.current) return;
    ended.current = true;
    mark(null);
    setLeaving(true);
    latest.current.onLeave();
    stage.home(
      homePose,
      () => latest.current.onEnd(outcome, [...visited.current]),
      // A chapter walked to its end: once round on the way.
      outcome === "finished" && topic !== undefined,
    );
  };

  /** There is nothing to fly to here: these count as seen and are left out. */
  const pass = (missing: readonly TourStop[]) => {
    if (missing.length === 0) return;
    const ids = missing.map((stop) => stop.id);
    for (const id of ids) visited.current.add(id);
    latest.current.onWalk(ids);
    setPassed((before) => [...new Set([...before, ...ids])]);
  };
  /** What the open chat has no control for, of all that is still to come or was never met. */
  const passAbsent = () => pass(absent(visible.filter((stop) => !visited.current.has(stop.id))));
  /**
   * In the air the keyboard is the tour's own. The card that had it is on its way out, and what had
   * it before the tour would get it back (lib/focusReturn.ts), where a second Enter sends a draft. A
   * hand that is somewhere in the window keeps it there.
   */
  const hold = () => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest(".tour")) return;
    card.current?.closest<HTMLElement>(".tour")?.focus({ preventScroll: true });
  };
  /** What a stop asks, as far as it is known before the tour is there. */
  const asked = (stop: TourStop): Far | null =>
    !stop.try ? null : tried.current.has(stop.id) ? "done" : "todo";
  /** On to `stop`, the card that stands there going away. */
  const turn = (stop: TourStop) => {
    hold();
    if (placed && !reduced) setGone({ key: at.key, view });
    watching.current = null;
    landed.current = false;
    busy.current = false;
    panes.leave(stop.id);
    setAt({ key: at.key + 1, stop, from: placed ? view.position / view.total : at.from });
    setTarget(stop.id);
    setPlaced(false);
    setFar(asked(stop));
  };
  /** The title is where a reader goes on. */
  const read = () => {
    if (!busy.current) card.current?.querySelector("h2")?.focus({ preventScroll: true });
  };
  const move = (by: 1 | -1) => {
    if (ended.current) return;
    direction.current = by;
    if (by > 0) latest.current.onWalk([at.stop.id]);
    const next = visible[position - 1 + by];
    if (next) turn(next);
    else if (by > 0) {
      hold();
      end("finished");
    }
  };
  const now = useRef({ end, move, pass, passAbsent, turn });
  now.current = { end, move, pass, passAbsent, turn };

  // The button that began the flight went with its card. What an open chat has no control for is out
  // of the count already, and counts as seen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once, as it begins.
  useLayoutEffect(() => {
    hold();
    if (chatOpen()) opened.current = 0;
    pass(stops.filter((stop) => passed.includes(stop.id)));
  }, []);

  // A stop: bring its place into view, wait for its control, then fly to it. A control that never
  // shows is passed, in the direction you were going.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once for each stop.
  useEffect(() => {
    if (leaving) return;
    const { stop } = at;
    let live = true;
    let timer = 0;
    mark(null);
    stage.hold();
    latest.current.onPrepare(stop);
    const began = performance.now();
    const seek = () => {
      if (!live) return;
      const found = findControl(stop);
      const body = card.current;
      if (chatOpen()) opened.current ??= performance.now();
      /** The tour has just opened this chat, and it may not show all it has yet. */
      const settling = () => performance.now() - (opened.current ?? 0) < SETTLED_MS;
      // With less motion the card is there at once, so it waits for what it is going to count.
      if (found && reduced && stop.place === "chat" && settling()) {
        timer = window.setTimeout(seek, 45);
        return;
      }
      if (found && body) {
        found.node.scrollIntoView({ block: "nearest", inline: "nearest" });
        visited.current.add(stop.id);
        mark(found.node);
        watching.current = tried.current.has(stop.id)
          ? null
          : watcher(stop.id, () => latest.current.sent());
        // What it really asks is on the card before that is measured.
        flushSync(() => {
          setTarget(found.name);
          setFar(tried.current.has(stop.id) ? "done" : (watching.current?.() ?? null));
        });
        stage.card = body;
        words.current = wordsBy(stop);
        stage.go(
          () => aimAt(stop, body, words.current),
          () => {
            if (!live) return;
            panes.arrive(stop.id);
            setPlaced(true);
            // With the card that says the count, never after it.
            if (stop.place === "chat" && !settling()) now.current.passAbsent();
          },
          // The rest waits until the ghost is down. Focus lays the window out, and what a stop
          // sets up draws New chat or the chat again: in the air either would hold it still.
          () => {
            if (!live) return;
            landed.current = true;
            latest.current.onPlaced(stop);
            words.current = wordsBy(stop);
            read();
          },
        );
        return;
      }
      const ready =
        stop.place === "window" ||
        (stop.place === "chat" && document.querySelector('[data-tour="composer"]'));
      if (performance.now() - began < (ready ? OPTIONAL_MS : SEEK_MS)) {
        timer = window.setTimeout(seek, 45);
        return;
      }
      now.current.pass([stop]);
      let next = visible[position - 1 + direction.current];
      if (!next && direction.current === -1) {
        direction.current = 1;
        next = visible[position];
      }
      if (next) now.current.turn(next);
      else now.current.end("finished");
    };
    // The window draws the place just asked for in a frame of its own, and it is read in the next.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(seek);
    });
    const elsewhere = ({ target }: Event) => {
      if (target instanceof Element && target !== document.body && !target.closest(".tour"))
        busy.current = true;
    };
    // New chat puts the keyboard in its message box as it opens, also where the tour opened it.
    const taken = ({ target }: Event) => {
      if (landed.current || busy.current || !(target instanceof Element)) return;
      if (target.closest(".tour, dialog")) return;
      card.current?.closest<HTMLElement>(".tour")?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", elsewhere, true);
    document.addEventListener("keydown", elsewhere, true);
    document.addEventListener("focusin", taken, true);
    return () => {
      live = false;
      document.removeEventListener("pointerdown", elsewhere, true);
      document.removeEventListener("keydown", elsewhere, true);
      document.removeEventListener("focusin", taken, true);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [at.key, leaving]);

  // Standing: everything keeps to its control, and what was asked is seen the moment it is done.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once for each stop that stands.
  useEffect(() => {
    if (!placed || leaving) return;
    let since = 0;
    /** How far you are with what was asked. Done is done, whatever is opened or closed after it. */
    const note = () => {
      const state = watching.current?.();
      if (state) setFar(state);
      if (state === "done") watching.current = null;
    };
    const look = () => {
      const found = findControl(at.stop);
      if (found) {
        since = 0;
        mark(found.node);
        setTarget(found.name);
      } else {
        since ||= performance.now();
        if (performance.now() - since > GONE_MS) {
          now.current.end("stopped");
          return;
        }
      }
      // In the air what was read before it holds.
      if (landed.current) words.current = wordsBy(at.stop, words.current);
      stage.look();
      note();
    };
    let frame = 0;
    const soon = () => {
      // At once as well: a list opened and closed again within a frame was opened all the same.
      note();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    };
    const used = (event: Event) => panes.touch(event.target);
    const resize = () => {
      words.current = wordsBy(at.stop);
      stage.snap();
    };
    const timer = setInterval(look, WATCH_MS);
    document.addEventListener("click", soon, true);
    document.addEventListener("keyup", soon, true);
    document.addEventListener("toggle", soon, true);
    document.addEventListener("pointerdown", used, true);
    document.addEventListener("keydown", used, true);
    window.addEventListener("resize", resize);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("click", soon, true);
      document.removeEventListener("keyup", soon, true);
      document.removeEventListener("toggle", soon, true);
      document.removeEventListener("pointerdown", used, true);
      document.removeEventListener("keydown", used, true);
      window.removeEventListener("resize", resize);
    };
  }, [placed, leaving, at.key]);

  // A chat that was slow to come is looked at once more: nothing is left for the way there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once for each stop that stands.
  useEffect(() => {
    if (!placed || leaving || at.stop.place !== "chat") return;
    const timer = setTimeout(() => now.current.passAbsent(), SEEK_MS);
    return () => clearTimeout(timer);
  }, [placed, leaving, at.key]);

  // With less motion the ghost is there before the card can be read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once for each stop that stands.
  useLayoutEffect(() => {
    if (placed && landed.current) read();
  }, [placed, at.key]);

  // The next card is made while you read this one, so that going on has only to show it.
  useEffect(() => {
    if (!placed || leaving) return;
    const timer = setTimeout(() => setReady(at.key + 1), READY_MS);
    return () => clearTimeout(timer);
  }, [placed, leaving, at.key]);

  // Done: the ghost is glad, and after a moment to look at it the tour goes on, unless you have
  // begun something else by then.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once, as it is done.
  useEffect(() => {
    if (!placed || leaving) return;
    if (far !== "done") {
      if (far === null) return;
      const glance = setInterval(() => stage.glance(1.3), GLANCE_MS);
      return () => clearInterval(glance);
    }
    if (tried.current.has(at.stop.id)) return;
    tried.current.add(at.stop.id);
    ghost.current?.cheer();
    const opened = performance.now();
    let timer = 0;
    const hold = () => {
      const late = !shows(at.stop.id) && performance.now() - opened < LATE_PANE_MS;
      timer = window.setTimeout(late ? hold : on, late ? WATCH_MS : moment);
    };
    const moment = opensPane(at.stop.id) ? HOLD_PANE_MS : HOLD_MS;
    const on = () => {
      if (!document.querySelector("dialog[open]")) now.current.move(1);
    };
    hold();
    const stay = (event: Event) => {
      if (!(event instanceof KeyboardEvent && event.repeat)) clearTimeout(timer);
    };
    document.addEventListener("pointerdown", stay, true);
    document.addEventListener("keydown", stay, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", stay, true);
      document.removeEventListener("keydown", stay, true);
    };
  }, [far, placed, leaving, at.key]);

  useEffect(() => {
    if (!gone) return;
    const timer = setTimeout(() => setGone(null), OUT_MS);
    return () => clearTimeout(timer);
  }, [gone]);

  useEffect(() => {
    if (over) now.current.end("stopped");
  }, [over]);

  useTourKeys({
    leave: () => end("stopped"),
    next: (key) => {
      if (key === "Enter" && at.stop.id === "first-message" && far === "todo" && placed)
        latest.current.onSend();
      else move(1);
    },
    back: () => {
      if (position > 1) move(-1);
    },
  });

  const after = ready === at.key + 1 && !leaving ? visible[position] : undefined;
  const cards: readonly {
    readonly key: number;
    readonly view: StopView;
    readonly is: "gone" | "here" | "next";
  }[] = [
    ...(gone && gone.key !== at.key ? [{ ...gone, is: "gone" as const }] : []),
    { key: at.key, view, is: "here" },
    ...(after
      ? [
          {
            key: ready,
            view: {
              stop: after,
              target: after.id,
              position: view.position + 1,
              total: view.total,
              from: view.position / view.total,
              far: asked(after),
            },
            is: "next" as const,
          },
        ]
      : []),
  ];
  return cards.map(({ key, view, is }) => (
    <StopCard
      key={key}
      ref={is === "here" ? card : undefined}
      view={view}
      current={is === "here" && !leaving}
      placed={is === "here" ? placed : is === "gone"}
      leaving={is === "gone" || leaving}
      last={topic ? "Topics" : "Done"}
      setup={setup}
      onBack={() => move(-1)}
      onNext={() => move(1)}
      onEnd={() => {
        hold();
        end("stopped");
      }}
    />
  ));
}
