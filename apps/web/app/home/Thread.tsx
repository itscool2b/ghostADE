import { type FlightPose, GHOST_RATIO, Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";
import { flier, poseIn } from "./flier";

/** The page's one ghost, while it is awake. */
interface Traveller {
  look(target: Element, seconds: number): void;
  cheer(): void;
  errand(from: Element, to: Element): Promise<boolean>;
  ride(seconds: number): void;
  hop(perch: Element): void;
}
let traveller: Traveller | null = null;

/** Asks the ghost to look at something on the page for a while. */
export const watch = (target: Element, seconds: number) => traveller?.look(target, seconds);
/** Something went well. */
export const cheer = () => traveller?.cheer();
/** The perch it is on moves for this long, and it goes along: it is the player of the game there. */
export const ride = (seconds: number) => traveller?.ride(seconds);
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
 * the page is awake there is one, and it flies from place to place with the reader (Thread). An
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

/** A place on the page: where the ghost stands, and from where to where its part goes. */
interface Place extends FlightPose {
  readonly top: number;
}

/** How far down the window the reader is taken to be reading. */
const READING = 0.56;
/** How far a hop beside something that is being read bows, in px. */
const HOP = 34;
/** How wide it is with something to deliver, in px. */
const SMALL = 46;

/**
 * The page's thread: one ghost, which leaves the headline as the reader scrolls and turns up in
 * each part. Its layer lies over the whole page, so while it rests it scrolls with the part it is
 * in, on the browser's own time; it is only moved while it flies. Not under reduced motion: there
 * each part keeps its own, standing still.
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
    const first = perches[0];
    if (!first) return;
    let gone = false;
    let places: (Place | null)[] = [];
    /** The perch it is on, or on its way to. */
    let on = -1;
    const ghost = flier(
      body,
      () => live.current,
      () => page.clientWidth,
    );
    /** Out delivering something. The page's own flights wait for it. */
    let away = false;

    const placeOf = (node: Element) => poseIn(page, node);
    const measure = () => {
      const origin = page.getBoundingClientRect().top;
      places = perches.map((perch) => {
        // A part a narrow window leaves without its place has no box.
        if (!perch.offsetWidth) return null;
        const part = perch.closest("[data-ground]") ?? perch.closest("section") ?? perch;
        return { ...placeOf(perch), top: part.getBoundingClientRect().top - origin };
      });
    };
    /** The perch of the part being read. */
    const reading = () => {
      const line = -page.getBoundingClientRect().top + window.innerHeight * READING;
      let found = -1;
      for (const [index, place] of places.entries()) if (place && place.top <= line) found = index;
      return found < 0 ? places.findIndex(Boolean) : found;
    };
    /** From where it is, or from just outside the window when that is far away. */
    const enter = () => {
      const top = -page.getBoundingClientRect().top;
      const { now } = ghost;
      const tall = now.size * GHOST_RATIO;
      const y = Math.max(top - tall, Math.min(top + window.innerHeight + tall, now.y));
      if (y !== now.y) ghost.stand({ ...now, y });
    };
    /** Where the perch it is for is now: one of them moves. */
    const perched = (): FlightPose => {
      const perch = perches[on];
      return perch?.offsetWidth ? placeOf(perch) : ghost.now;
    };
    const follow = () => {
      if (gone || away || on < 0) return;
      const next = reading();
      if (next === on || !places[next]) return;
      on = next;
      enter();
      void ghost.fly(perched);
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
      if (on < 0) return;
      measure();
      const place = places[on];
      if (!place) follow();
      else if (!ghost.flying && !away) ghost.stand(place);
    });

    // It takes the headline's place once that ghost has come down between the words.
    const down = first.getAnimations({ subtree: true }).map((animation) => animation.finished);
    Promise.allSettled(down).then(() => {
      if (gone) return;
      measure();
      on = reading();
      const place = places[on];
      if (!place) return;
      ghost.stand(place);
      page.setAttribute("data-thread", "");
      resized.observe(page);
      window.addEventListener("scroll", onScroll, { passive: true });
      traveller = {
        look: (target, seconds) => live.current?.watch(target, seconds),
        cheer: () => live.current?.cheer(),
        ride: (seconds) => {
          // In the air it is on its way there already, wherever that has got to.
          if (!away && !ghost.flying) ghost.ride(perched, seconds);
        },
        hop: (perch) => {
          if (!away && perches[on] === perch) void ghost.fly(perched, { bow: HOP });
        },
        errand: async (from, to) => {
          if (away || document.hidden) return false;
          away = true;
          const small = (node: Element) => () => ({ ...placeOf(node), size: SMALL });
          await ghost.fly(small(from));
          if (!gone) await ghost.fly(small(to), { wide: SMALL });
          if (!gone)
            setTimeout(() => {
              if (gone) return;
              away = false;
              on = reading();
              if (places[on]) void ghost.fly(perched);
            }, 900);
          return !gone;
        },
      };
    });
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
