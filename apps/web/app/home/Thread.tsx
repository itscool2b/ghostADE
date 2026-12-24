import { type FlightPose, Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";
import { flier, poseIn } from "./flier";

/** The page's one ghost, while it is awake. */
interface Traveller {
  look(target: Element, seconds: number): void;
  cheer(): void;
  errand(from: Element, to: Element): Promise<boolean>;
  hop(perch: Element): void;
  settled(perch: Element): void;
}
let traveller: Traveller | null = null;

/** A ghost that keeps to a place of its own and has its own way of coming and going (HeroGhost). */
interface Resident {
  ghost(): GhostHandle | null;
  enter(): void;
  leave(): Promise<void>;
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
/** This perch stands somewhere else now, or is on its way there: the ghost on it flies after. */
export const hop = (perch: Element) => traveller?.hop(perch);
/**
 * Sends the ghost from one thing to another, small, with something to deliver. Answers whether it
 * went, once it is there: it does not where there is no ghost awake, and nobody should wait.
 */
export const errand = (from: Element, to: Element): Promise<boolean> =>
  traveller?.errand(from, to) ?? Promise.resolve(false);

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
/** How far a hop beside something that is being read bows, in px. */
const HOP = 34;
/** How wide it is with something to deliver, in px. */
const SMALL = 46;

/**
 * The page's thread: one ghost. As the reader goes down the page it twirls out of the part they
 * leave and pops up in the one they come to. Its layer lies over the whole page, so while it rests
 * it scrolls with the part it is in, on the browser's own time; it is only moved while it flies: on
 * an errand, or a hop beside what is being read. Not under reduced motion: there each part keeps
 * its own, standing still.
 */
export function Thread() {
  const layer = useRef<HTMLDivElement>(null);
  const live = useRef<GhostHandle>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const air = layer.current;
    const body = air?.firstElementChild;
    const page = air?.parentElement;
    if (!air || !(body instanceof HTMLElement) || !page || reduced) return;
    if (typeof IntersectionObserver === "undefined" || typeof ResizeObserver === "undefined")
      return;
    const perches = Array.from(page.querySelectorAll<HTMLElement>("[data-perch]"));
    if (!perches.length) return;
    let gone = false;
    let places: (FlightPose | null)[] = [];
    /** The perch it is at, the one it should be at, and whether it is between the two. */
    let on = -1;
    let want = -1;
    let moving = false;
    /** Out delivering something. The page's own moves wait for it. */
    let away = false;
    const ghost = flier(
      body,
      () => live.current,
      () => page.clientWidth,
    );
    const residentAt = (index: number) => residents.get(perches[index] as Element);
    const own = (index: number) => perches[index]?.hasAttribute("data-own") ?? false;

    const placeOf = (node: Element) => poseIn(page, node);
    const measure = () => {
      // A part a narrow window leaves without its place has no box.
      places = perches.map((perch) => (perch.offsetWidth ? placeOf(perch) : null));
    };
    /** The perch in sight that is nearest to where the reader is. It keeps to its own if it can. */
    const nearest = () => {
      const top = -page.getBoundingClientRect().top;
      const tall = window.innerHeight;
      const far = (index: number) => {
        const place = places[index];
        if (!place) return Number.POSITIVE_INFINITY;
        const at = (place.y - top) / tall;
        return at < HEAD || at > 1 - FOOT ? Number.POSITIVE_INFINITY : Math.abs(at - READING);
      };
      let best = -1;
      for (const index of places.keys())
        if (far(index) < Number.POSITIVE_INFINITY && (best < 0 || far(index) < far(best)))
          best = index;
      if (best < 0 || (want >= 0 && far(want) - far(best) < NEARER)) return want;
      return best;
    };
    /** Where the perch it is for is now: one of them moves. */
    const perched = (): FlightPose => {
      const perch = perches[on];
      return perch?.offsetWidth ? placeOf(perch) : ghost.now;
    };
    /** Out of the part it is in, and into the one the reader has come to by then. */
    const move = async () => {
      if (moving) return;
      moving = true;
      while (!gone && !away && want !== on) {
        const resident = residentAt(on);
        if (resident) await resident.leave();
        else if (on >= 0) await live.current?.vanish();
        if (gone || away) break;
        on = want;
        const next = residentAt(on);
        if (next) next.enter();
        else if (!own(on)) {
          ghost.stand(perched());
          await live.current?.appear();
        }
      }
      moving = false;
    };
    const follow = () => {
      if (gone || away) return;
      want = nearest();
      if (want >= 0) void move();
    };

    let frame = 0;
    const onScroll = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          follow();
        });
    };
    const resized = new ResizeObserver(() => {
      measure();
      if (on >= 0 && !own(on) && places[on] && !ghost.flying && !away) ghost.stand(perched());
      follow();
    });

    measure();
    // It stands where the printed one does, if that is in sight, and otherwise is nowhere yet.
    on = nearest();
    want = on;
    if (on >= 0 && !own(on)) ghost.stand(perched());
    else void live.current?.vanish(true);
    page.setAttribute("data-thread", "");
    resized.observe(page);
    window.addEventListener("scroll", onScroll, { passive: true });
    traveller = {
      look: (target, seconds) => (residentAt(on)?.ghost() ?? live.current)?.watch(target, seconds),
      cheer: () => (residentAt(on)?.ghost() ?? live.current)?.cheer(),
      hop: (perch) => {
        if (!away && !moving && perches[on] === perch) void ghost.fly(perched, { bow: HOP });
      },
      settled: (perch) => {
        if (!moving && perches[on] === perch) residentAt(on)?.enter();
      },
      errand: async (from, to) => {
        if (away || moving || document.hidden || own(on)) return false;
        away = true;
        const small = (node: Element) => () => ({ ...placeOf(node), size: SMALL });
        await ghost.fly(small(from));
        if (!gone) await ghost.fly(small(to), { wide: SMALL });
        if (!gone)
          setTimeout(() => {
            if (gone) return;
            away = false;
            const back = nearest();
            // Home again, unless the reader has gone on: then it pops up where they are.
            if (back === on && places[on]) void ghost.fly(perched);
            else follow();
          }, 900);
        return !gone;
      },
    };
    residentAt(on)?.enter();
    return () => {
      gone = true;
      ghost.halt();
      traveller = null;
      cancelAnimationFrame(frame);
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
