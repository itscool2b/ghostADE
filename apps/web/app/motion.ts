/**
 * Small, dependency-free motion helpers for the website. Every moving thing here pauses while it is
 * offscreen or the tab is hidden, and stops for prefers-reduced-motion. Measured timings live in
 * docs/design/visual-language.md and the shared motion tokens.
 */
import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";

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

/**
 * Plays a scene once by itself, when it is well on screen and has its pictures, and answers with
 * the way to play it again. Each time it stands still for a moment first, to be read. Where motion
 * is not welcome it never plays by itself.
 */
export function useScene(
  scene: RefObject<Element | null>,
  play: RefObject<(() => void) | undefined>,
  reduced: boolean,
): () => void {
  const [plays, setPlays] = useState(0);
  const near = useInView(scene, { threshold: 0.45 });
  useEffect(() => {
    if (!near || plays > 0 || reduced) return;
    let gone = false;
    const pictures = Array.from(scene.current?.querySelectorAll("img") ?? []);
    Promise.all(pictures.map((picture) => picture.decode().catch(() => undefined))).then(() => {
      if (!gone) setPlays(1);
    });
    return () => {
      gone = true;
    };
  }, [scene, near, plays, reduced]);
  useEffect(() => {
    if (!plays) return;
    const timer = setTimeout(() => play.current?.(), 600);
    return () => clearTimeout(timer);
  }, [play, plays]);
  return () => setPlays(plays + 1);
}

/** Where a scene is before it has begun, and once all of it has happened. */
export interface Beats {
  /** How many beats have gone by. The page is printed, and rests, with all of them gone. */
  readonly beat: number;
  /** Whether it has begun to play by itself or by hand. Until then it is the printed page. */
  readonly started: boolean;
  /** Whether it stands at its end. */
  readonly done: boolean;
  /** From the beginning. */
  readonly replay: () => void;
  /** From one of them. */
  readonly from: (beat: number) => void;
}

/**
 * A scene in beats: `times` says how long each one lasts, in ms. It plays once by itself when it is
 * well on screen, holds where it is while it is off screen or the tab is hidden, and stays at its
 * end. The printed page has every beat gone; a page with scripts keeps what is to come unseen until
 * then ([data-started] in the stylesheet). Where motion is not welcome it never plays by itself.
 */
export function useBeats(
  scene: RefObject<Element | null>,
  times: readonly number[],
  { share = 0.6, ready = true }: { share?: number; ready?: boolean } = {},
): Beats {
  const end = times.length;
  const [beat, setBeat] = useState(end);
  const [started, setStarted] = useState(false);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const near = useWellInView(scene, share);
  useEffect(() => {
    if (reduced || started || !near || !ready) return;
    setBeat(0);
    setStarted(true);
  }, [reduced, started, near, ready]);
  useEffect(() => {
    if (!started || beat >= end || !visible || !near) return;
    const timer = setTimeout(() => setBeat(beat + 1), times[beat]);
    return () => clearTimeout(timer);
  }, [started, beat, end, visible, near, times]);
  const from = (at: number) => {
    // A step taken by hand where motion is not welcome is the finished picture at once.
    if (reduced) return;
    setStarted(true);
    setBeat(at);
  };
  return { beat, started, done: beat >= end, replay: () => from(0), from };
}

/** Drawings a second: on twos, as animation is, and on ones where it is quick. */
export const TWOS = 12;
export const ONES = 24;

/**
 * Something drawn by hand, a drawing at a time, for as long as `node` is on screen (it carries
 * `data-flying` meanwhile). `step` hears how many seconds went by and answers how many drawings a
 * second it wants from here; after a 0 it rests until `wake`. A hidden tab draws nothing.
 */
export function drawings(node: Element, step: (passed: number) => number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let last = 0;
  let onScreen = false;
  let resting = false;
  const queue = () => {
    frame = requestAnimationFrame((at) => {
      // A frame is stamped when it began, which can be before the moment it was asked for.
      const rate = step(Math.max(0, Math.min(0.12, (at - last) / 1000)));
      last = at;
      resting = !rate;
      if (!resting) timer = setTimeout(queue, 1000 / rate - 9);
    });
  };
  const halt = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  };
  const wake = () => {
    halt();
    resting = false;
    last = performance.now();
    if (onScreen) queue();
  };
  const observer = new IntersectionObserver((entries) => {
    const here = entries[entries.length - 1]?.isIntersecting ?? false;
    if (here === onScreen) return;
    onScreen = here;
    node.toggleAttribute("data-flying", here);
    if (!here) halt();
    else if (!resting) wake();
  });
  observer.observe(node);
  return {
    wake,
    stop: () => {
      halt();
      observer.disconnect();
      node.removeAttribute("data-flying");
    },
  };
}

/**
 * Points something's eyes at the pointer, as the desktop app's own wing looks (packages/ui,
 * Wing.tsx, the same measures): sets `--look-x` and `--look-y`, each from -1 to 1, on the element,
 * eased so the eyes follow instead of snapping. Does nothing for touch, where motion is not
 * welcome, or while the element is offscreen.
 */
export function useLook(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const node = ref.current;
    if (
      !node ||
      typeof IntersectionObserver === "undefined" ||
      window.matchMedia(REDUCED).matches ||
      !window.matchMedia("(hover: hover)").matches
    )
      return;
    let frame = 0;
    let visible = true;
    const target = { x: 0, y: 0 };
    const now = { x: 0, y: 0 };
    const step = () => {
      frame = 0;
      now.x += (target.x - now.x) * 0.14;
      now.y += (target.y - now.y) * 0.14;
      node.style.setProperty("--look-x", now.x.toFixed(3));
      node.style.setProperty("--look-y", now.y.toFixed(3));
      if (Math.abs(target.x - now.x) + Math.abs(target.y - now.y) > 0.004)
        frame = requestAnimationFrame(step);
    };
    const onMove = (event: PointerEvent) => {
      if (!visible || event.pointerType === "touch") return;
      const box = node.getBoundingClientRect();
      // A full look at about a third of the window away; further than that looks the same.
      const reach = Math.max(240, window.innerWidth / 3);
      const clamp = (value: number) => Math.max(-1, Math.min(1, value));
      target.x = clamp((event.clientX - (box.left + box.width / 2)) / reach);
      target.y = clamp((event.clientY - (box.top + box.height / 2)) / reach);
      if (!frame) frame = requestAnimationFrame(step);
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]?.isIntersecting ?? true;
    });
    observer.observe(node);
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [ref]);
}
