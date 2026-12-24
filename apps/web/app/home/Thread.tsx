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
 * A place for the ghost in a part of the page. The printed page has a ghost standing at each. Where
 * scripts are on their way only the opening's is to be seen (base.css): once the page is awake there
 * is one, which twirls out of the part the reader leaves and pops up in the next (Thread). An
 * `empty` one is a place it may go to, with nobody standing there in print.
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

/**
 * How far down the window the reader is taken to be reading, as a share of it and at most in px. Two
 * parts are often in one window, and a link to a part puts it at the top: it is that one they read.
 */
const READING = 0.42;
const DEEPEST = 460;
/** The page's bar, in px (`--s-nav-h`): a ghost under it is not in sight. */
const BAR = 56;
/** How much further in than just in sight a perch has to be for the ghost to come to it, in px. */
const IN = 20;
/** What a perch has to be nearer than the one it is on by, in shares of the window, to be worth it. */
const NEARER = 0.15;
/** Faster than this, in windows a second, the reader is not reading but on the way somewhere. */
const RUSH = 1.2;
/** How long the page has stood still when that is over, in ms. */
const STILL = 110;

const frame = () => new Promise<number>(requestAnimationFrame);
/** The ghost that stands at a perch, whose own box may reach further than that (Sitter). */
const standing = (perch: HTMLElement) =>
  (perch.querySelector(".g-ghost") ?? perch).getBoundingClientRect();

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

    /**
     * How far a perch is from the reader, in windows: from the line they are reading, and twice as
     * far as its part is from it, so that the part being read comes first. No way is as far as to
     * one whose ghost is not all in sight.
     */
    const far = (perch: HTMLElement) => {
      const { top, height, width } = perch.getBoundingClientRect();
      const middle = top + height / 2;
      const ghost = standing(perch);
      // At the top of the page there is no further in.
      const room = perch === want ? 0 : Math.min(IN, window.scrollY);
      // A part a narrow window leaves without its place has no box.
      if (!width || ghost.top < BAR + room) return Infinity;
      if (Math.max(ghost.bottom, middle) > window.innerHeight - room) return Infinity;
      const line = Math.min(window.innerHeight * READING, DEEPEST);
      const part = perch.closest("section")?.getBoundingClientRect();
      const beside = part ? Math.max(0, part.top - line, line - part.bottom) : 0;
      return (Math.abs(middle - line) + 2 * beside) / window.innerHeight;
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
    /** Waits for a trick at a perch. Once it has been scrolled out of sight, the rest is for nobody. */
    const seen = async (perch: HTMLElement, trick: Promise<void> | undefined | void) => {
      let over = false;
      const lost = async () => {
        while (!over && !gone) {
          const { top, bottom } = standing(perch);
          if (bottom < BAR || top > window.innerHeight) return;
          await frame();
        }
      };
      await Promise.race([trick, lost()]);
      over = true;
    };
    /** Out of the part it is in, and into the one the reader has come to by then. */
    const move = async () => {
      if (moving) return;
      moving = true;
      while (!gone && want !== on) {
        if (on && own(on)) await seen(on, residentAt(on)?.leave());
        else if (on) {
          await seen(on, live.current?.vanish());
          void live.current?.vanish(true);
        }
        on = undefined;
        if (gone || rushing) break;
        on = want;
        if (on && own(on)) await seen(on, residentAt(on)?.enter(false));
        else if (on) {
          stand();
          // The browser tells it that it is in sight a frame later. Unseen, it would not pop up but be there.
          await frame();
          await frame();
          await seen(on, live.current?.appear());
        }
      }
      moving = false;
    };
    const follow = () => {
      if (gone) return;
      want = nearest();
      void move();
    };

    let turn = 0;
    let calm: ReturnType<typeof setTimeout> | undefined;
    let last = { y: window.scrollY, at: performance.now() };
    const onScroll = () => {
      turn ||= requestAnimationFrame((at) => {
        turn = 0;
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

    // The opening's has been standing there in print. Anywhere else it pops up now.
    want = nearest();
    if (want === perches[0]) on = want;
    void live.current?.vanish(true);
    page.setAttribute("data-thread", "");
    for (const perch of perches) if (perch !== on) residentAt(perch)?.hide?.();
    if (on) void residentAt(on)?.enter(true);
    else void move();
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
      cancelAnimationFrame(turn);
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
