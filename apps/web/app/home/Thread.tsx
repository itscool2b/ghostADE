import { Ghost, type GhostHandle, ghostFlier, poseIn } from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";

/** The page's one ghost, while it is awake. */
interface Traveller {
  look(target: Element, seconds: number): void;
  cheer(): void;
  settled(perch: Element): void;
}
let traveller: Traveller | null = null;

/** A ghost that keeps to a place of its own and has its own way of coming and going (HeroGhost). */
interface Resident {
  ghost(): GhostHandle | null;
  /**
   * The reader has come to it. When `there`, they were at this part as the page woke up, and it has
   * been standing here in print all along. Answers, if it likes, once it is out: until then it is
   * not sent away again.
   */
  enter(there: boolean): Promise<void> | undefined | void;
  /** The reader goes on. Answers once it is gone. */
  leave(): Promise<void>;
  /** The page woke up with the reader elsewhere: it is gone at once, and without a word. */
  hide?(): void;
}
const residents = new Map<Element, Resident>();

/** Moves a ghost into a perch of its own. Answers how it moves out. */
export function settle(perch: Element, resident: Resident): () => void {
  residents.set(perch, resident);
  traveller?.settled(perch);
  return () => {
    if (residents.get(perch) === resident) residents.delete(perch);
  };
}

/** Asks the ghost to look at something on the page for a while. */
export const watch = (target: Element, seconds: number) => traveller?.look(target, seconds);
/** Something went well. */
export const cheer = () => traveller?.cheer();

/**
 * A place for the ghost in a part of the page. The printed page has a ghost standing at each; once
 * the page is awake there is one, which twirls out of the part the reader leaves and pops up in the
 * next (Thread). An `empty` one is a place it may go to, with nobody standing there in print.
 */
export function Perch({ className = "", empty = false }: { className?: string; empty?: boolean }) {
  return (
    <span
      className={`perch ${className}`.trim()}
      data-perch=""
      data-empty={empty ? "" : undefined}
      aria-hidden="true"
    >
      <Ghost still />
    </span>
  );
}

/** How far down the window the reader is taken to be reading. */
const READING = 0.5;
/** What a perch has to be nearer than the one it is on by, in shares of the window, to be worth it. */
const NEARER = 0.2;
/** How much of the window's top and foot a perch may be in and still not be in sight. */
const HEAD = 0.1;
const FOOT = 0.06;
/** Faster than this, in windows a second, the reader is not reading but on the way somewhere. */
const RUSH = 1.6;
/** How long the page has stood still when that is over, in ms. */
const STILL = 110;

/**
 * The page's thread: one ghost. As the reader goes down the page it twirls out of the part they
 * leave and pops up in the one they come to, where they slow down. It never flies across what is
 * being read. Its layer lies over the whole page, so while it stands it scrolls with the part it is
 * in, on the browser's own time. Not under reduced motion: there each part keeps its own, standing
 * still.
 */
export function Thread() {
  const layer = useRef<HTMLDivElement>(null);
  const live = useRef<GhostHandle>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const body = layer.current?.firstElementChild;
    const page = layer.current?.parentElement;
    if (!(body instanceof HTMLElement) || !page || reduced) return;
    if (typeof IntersectionObserver === "undefined" || typeof ResizeObserver === "undefined")
      return;
    const perches = Array.from(page.querySelectorAll<HTMLElement>("[data-perch]"));
    if (!perches.length) return;
    const ghost = ghostFlier(
      body,
      () => live.current,
      () => page.clientWidth,
    );
    let gone = false;
    /** The perch it is at, the one it should be at, and whether it is between the two. */
    let on: HTMLElement | undefined;
    let want: HTMLElement | undefined;
    let moving = false;
    let rushing = false;
    const own = (perch: HTMLElement) => perch.hasAttribute("data-own");
    const residentAt = (perch?: HTMLElement) => perch && residents.get(perch);

    /** How far a perch is from where the reader is, in windows. Out of sight, no way is as far. */
    const far = (perch: HTMLElement) => {
      const { top, height, width } = perch.getBoundingClientRect();
      const at = (top + height / 2) / window.innerHeight;
      // A part a narrow window leaves without its place has no box.
      return width > 0 && at >= HEAD && at <= 1 - FOOT ? Math.abs(at - READING) : Infinity;
    };
    /** The perch in sight that is nearest to the reader. It keeps to the one it is for if it can. */
    const nearest = () => {
      let best = want;
      let least = want ? far(want) - NEARER : Infinity;
      for (const perch of perches) {
        const way = far(perch);
        if (way < least) [best, least] = [perch, way];
      }
      return best;
    };
    const stand = () => {
      if (on?.offsetWidth && !own(on)) ghost.stand(poseIn(page, on));
    };
    /** Out of the part it is in, and into the one the reader has come to by then. */
    const move = async () => {
      if (moving) return;
      moving = true;
      while (!gone && want !== on) {
        if (on) await (own(on) ? residentAt(on)?.leave() : live.current?.vanish());
        on = undefined;
        if (gone || rushing) break;
        on = want;
        if (on && own(on)) await residentAt(on)?.enter(false);
        else {
          stand();
          await live.current?.appear();
        }
      }
      moving = false;
    };
    const follow = () => {
      if (gone) return;
      want = nearest();
      void move();
    };

    let frame = 0;
    let calm: ReturnType<typeof setTimeout> | undefined;
    let last = { y: window.scrollY, at: 0 };
    const onScroll = () => {
      frame ||= requestAnimationFrame((at) => {
        frame = 0;
        const y = window.scrollY;
        const windows = Math.abs(y - last.y) / window.innerHeight;
        rushing = windows / Math.max(8, at - last.at) > RUSH / 1000;
        last = { y, at };
        clearTimeout(calm);
        if (rushing)
          calm = setTimeout(() => {
            rushing = false;
            follow();
          }, STILL);
        follow();
      });
    };
    const resized = new ResizeObserver(() => {
      stand();
      follow();
    });

    // It stands where the printed one does, if that is in sight, and otherwise is nowhere yet.
    on = want = nearest();
    stand();
    if (!on || own(on)) void live.current?.vanish(true);
    page.setAttribute("data-thread", "");
    for (const perch of perches) if (perch !== on) residentAt(perch)?.hide?.();
    void residentAt(on)?.enter(true);
    resized.observe(page);
    window.addEventListener("scroll", onScroll, { passive: true });
    const present = () => residentAt(on)?.ghost() ?? live.current;
    traveller = {
      look: (target, seconds) => present()?.watch(target, seconds),
      cheer: () => present()?.cheer(),
      settled: (perch) => {
        if (perch !== on) residents.get(perch)?.hide?.();
        else if (!moving) void residents.get(perch)?.enter(false);
      },
    };
    return () => {
      gone = true;
      ghost.halt();
      traveller = null;
      cancelAnimationFrame(frame);
      clearTimeout(calm);
      resized.disconnect();
      window.removeEventListener("scroll", onScroll);
      page.removeAttribute("data-thread");
    };
  }, [reduced]);

  return (
    <div className="thread" ref={layer} aria-hidden="true">
      <span className="thread-ghost">
        <Ghost ref={live} look />
      </span>
    </div>
  );
}
