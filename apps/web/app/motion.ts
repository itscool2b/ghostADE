/**
 * Small, dependency-free motion helpers for the website. Every moving thing here pauses while it is
 * offscreen or the tab is hidden, and stops for prefers-reduced-motion. Measured timings live in
 * docs/design/visual-language.md and the shared motion tokens.
 */
import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";

const REDUCED = "(prefers-reduced-motion: reduce)";

function subscribeReduced(onChange: () => void): () => void {
  const media = window.matchMedia(REDUCED);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** The OS reduced-motion preference. False on the server, which renders the full-motion markup. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReduced,
    () => window.matchMedia(REDUCED).matches,
    () => false,
  );
}

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/** Whether the tab is visible. True on the server. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(
    subscribeVisibility,
    () => document.visibilityState === "visible",
    () => true,
  );
}

/** Whether an element intersects the viewport (with a margin), updated live. */
export function useInView(
  ref: RefObject<Element | null>,
  { rootMargin = "0px", threshold = 0 }: { rootMargin?: string; threshold?: number } = {},
): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setInView(entry.isIntersecting);
      },
      { rootMargin, threshold },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, rootMargin, threshold]);
  return inView;
}

/**
 * Track a section as it enters from below. Measure the stationary section, never the
 * moving artwork. One frame per scroll tick, with no listeners off screen.
 * CSS scales the distance left to travel for each layer, easing to zero at the top.
 */
export function useScrollEntrance(ref: RefObject<HTMLElement | null>) {
  const reduced = useReducedMotion();
  useEffect(() => {
    const target = ref.current;
    const field = target?.closest("section");
    if (reduced || !target || !field || !("IntersectionObserver" in window)) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const distance = Math.max(
        0,
        Math.min(1, field.getBoundingClientRect().top / window.innerHeight),
      );
      target.style.setProperty("--arrival", (distance * distance).toFixed(4));
    };
    const move = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const pause = () => {
      window.removeEventListener("scroll", move);
      window.removeEventListener("resize", move);
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        move();
        window.addEventListener("scroll", move, { passive: true });
        window.addEventListener("resize", move);
      } else pause();
    });
    observer.observe(field);
    return () => {
      pause();
      observer.disconnect();
      target.style.removeProperty("--arrival");
    };
  }, [reduced, ref]);
}

const TWENTIETHS = Array.from({ length: 21 }, (_, step) => step / 20);

/**
 * Whether something is well on screen: this share of it shows, or what shows of it fills most of
 * the window, which is as much as a low window can give. It stays so until half of that is gone.
 */
export function useWellInView(ref: RefObject<Element | null>, share: number): boolean {
  const [well, setWell] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      setWell(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const { intersectionRatio, intersectionRect, rootBounds } = entry;
        const filled = intersectionRect.height / (rootBounds?.height || window.innerHeight);
        const shown = Math.max(intersectionRatio / share, filled / 0.6);
        setWell((was) => shown >= (was ? 0.5 : 1));
      },
      { threshold: TWENTIETHS },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, share]);
  return well;
}

/** Where a scene is before it has begun, and once all of it has happened. */
export interface Beats {
  /** How many beats have gone by. The page is printed, and rests, with all of them gone. */
  readonly beat: number;
  /** Whether it has begun to play by itself or by hand. Until then it is the printed page. */
  readonly started: boolean;
  /** Whether it stands at its end. */
  readonly done: boolean;
  /** Whether time goes by in it right now. */
  readonly runs: boolean;
  /** From the beginning. */
  readonly replay: () => void;
  /** From one of them. */
  readonly from: (beat: number) => void;
}

/**
 * A scene in beats: `times` says how long each one lasts, in ms. It plays once by itself when it is
 * well on screen, holds where it is while it is off screen, the tab is hidden or it is not `ready`,
 * and stays at its end. A new `turn` is a new beginning, in the same frame, and a scene that is made
 * for one begins there (home/Chapters.tsx). The printed page has every beat gone; a page with
 * scripts keeps what is to come unseen until then ([data-started] in the stylesheet), and one that
 * `waits` stands at its beginning. Where motion is not welcome it never plays by itself.
 */
export function useBeats(
  scene: RefObject<Element | null>,
  times: readonly number[],
  {
    share = 0.6,
    ready = true,
    turn = 0,
    waits = false,
    progress,
  }: {
    share?: number;
    ready?: boolean;
    turn?: number;
    waits?: boolean;
    progress?: (to: number, ms: number, from?: number) => void;
  } = {},
): Beats {
  const end = times.length;
  const reduced = useReducedMotion();
  const [beat, setBeat] = useState(turn > 0 && !reduced ? 0 : end);
  const [started, setStarted] = useState(turn > 0 && !reduced);
  const [begun, setBegun] = useState(turn);
  if (turn !== begun) {
    setBegun(turn);
    if (!reduced) {
      setBeat(0);
      setStarted(true);
    }
  }
  const visible = usePageVisible();
  const near = useWellInView(scene, share);
  useEffect(() => {
    if (reduced || started) return;
    const begins = near && ready;
    if (waits || begins) setBeat(0);
    if (begins) setStarted(true);
  }, [reduced, started, near, ready, waits]);
  // The preference is known only once the page has scripts, after a scene that `waits` has gone to
  // its beginning. So it decides here, and not where the beats are kept.
  const at = reduced ? end : beat;
  const plays = started && !reduced;
  const runs = plays && beat < end && visible && near && ready;
  // Keep the progress bar and the next beat on the same clock across pauses and tab changes.
  const clock = useRef({ turn: -1, beat: -1, left: 0 });
  useEffect(() => {
    if (beat >= times.length || reduced) return;
    const current = clock.current;
    const same = current.turn === turn && current.beat === beat;
    const left = same ? current.left : (times[beat] ?? 0);
    if (progress) {
      const sum = (all: readonly number[]) => all.reduce((total, ms) => total + ms, 0);
      const total = sum(times);
      const next = sum(times.slice(0, beat + 1));
      const here = (next - left) / total;
      if (!runs) progress(here, 0);
      else progress(next / total, left, beat > 0 && beat === current.beat + 1 ? undefined : here);
    }
    if (!runs) return;
    const until = performance.now() + left;
    const timer = setTimeout(() => setBeat(beat + 1), left);
    return () => {
      clearTimeout(timer);
      clock.current = { turn, beat, left: Math.max(0, until - performance.now()) };
    };
  }, [runs, beat, times, turn, progress, reduced]);
  const from = (next: number) => {
    // A step taken by hand where motion is not welcome is the finished picture at once.
    if (reduced) return;
    setStarted(true);
    setBeat(next);
  };
  return { beat: at, started: plays, done: at >= end, runs, replay: () => from(0), from };
}
