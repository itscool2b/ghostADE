import {
  type FlightPose,
  flightPose,
  flightTime,
  frameClock,
  GHOST_RATIO,
  Ghost,
  type GhostHandle,
  sail,
} from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";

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
 * the page is awake there is one, and it flies from place to place with the reader (Thread).
 */
export function Perch({ className = "" }: { className?: string }) {
  return (
    <span className={`perch ${className}`.trim()} data-perch="" aria-hidden="true">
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
/** The longest flight between two parts, in ms, and how far its arc bows, in px. */
const LONGEST = 1250;
const BOW = 260;
/** The same for a hop beside something that is being read. */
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
    let now: FlightPose = { x: 0, y: 0, size: 100 };
    let width = 0;
    let stop: (() => void) | undefined;
    /** Out delivering something. The page's own flights wait for it. */
    let away = false;

    const stand = ({ x, y, size }: FlightPose, wide = size) => {
      if (wide !== width) {
        width = wide;
        body.style.width = `${wide.toFixed(2)}px`;
      }
      body.style.transform = `translate(${(x - wide / 2).toFixed(2)}px, ${(y - (wide * GHOST_RATIO) / 2).toFixed(2)}px) scale(${(size / wide).toFixed(4)})`;
      now = { x, y, size };
    };
    const placeOf = (node: Element): FlightPose => {
      const origin = page.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return {
        x: box.left - origin.left + box.width / 2,
        y: box.top - origin.top + box.height / 2,
        size: box.width,
      };
    };
    const measure = () => {
      const origin = page.getBoundingClientRect().top;
      places = perches.map((perch) => {
        // A part a narrow window leaves without its place has no box.
        if (!perch.offsetWidth) return null;
        const part = perch.closest("[data-ground]") ?? perch.closest("section") ?? perch;
        return { ...placeOf(perch), top: part.getBoundingClientRect().top - origin };
      });
    };
    /** Flies there along an arc, leaning into it, and is set down. */
    const fly = (to: () => FlightPose, { wide, bow = BOW }: { wide?: number; bow?: number } = {}) =>
      new Promise<void>((there) => {
        stop?.();
        const from = now;
        const target = to();
        const across = page.clientWidth;
        const time = flightTime(from, target, { longest: LONGEST });
        const start = performance.now();
        let last = { x: from.x, y: from.y, at: start };
        const drawn = wide ?? Math.max(from.size, target.size);
        live.current?.face(target.x >= from.x ? 1 : -1);
        body.toggleAttribute("data-flying", true);
        const leave = frameClock().subscribe((at) => {
          const k = Math.min(1, (at - start) / time);
          const pose = flightPose(from, to(), sail(k), across, { bow });
          stand(pose, drawn);
          const passed = Math.max(1, at - last.at) / 1000;
          live.current?.carry((pose.x - last.x) / passed, (pose.y - last.y) / passed);
          last = { x: pose.x, y: pose.y, at };
          if (k < 1) return;
          stop?.();
          stand(to());
          live.current?.land();
          there();
        });
        stop = () => {
          leave();
          stop = undefined;
          body.toggleAttribute("data-flying", false);
          live.current?.carry(0, 0);
          live.current?.face(1);
        };
      });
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
      const tall = now.size * GHOST_RATIO;
      const y = Math.max(top - tall, Math.min(top + window.innerHeight + tall, now.y));
      if (y !== now.y) stand({ ...now, y });
    };
    /** Where the perch it is for is now: one of them moves. */
    const perched = (): FlightPose => {
      const perch = perches[on];
      return perch?.offsetWidth ? placeOf(perch) : now;
    };
    const follow = () => {
      if (gone || away || on < 0) return;
      const next = reading();
      if (next === on || !places[next]) return;
      on = next;
      enter();
      void fly(perched);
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
      else if (!stop && !away) stand(place);
    });

    // It takes the headline's place once that ghost has come down between the words.
    const down = first.getAnimations({ subtree: true }).map((animation) => animation.finished);
    Promise.allSettled(down).then(() => {
      if (gone) return;
      measure();
      on = reading();
      const place = places[on];
      if (!place) return;
      stand(place);
      page.setAttribute("data-thread", "");
      resized.observe(page);
      window.addEventListener("scroll", onScroll, { passive: true });
      traveller = {
        look: (target, seconds) => live.current?.watch(target, seconds),
        cheer: () => live.current?.cheer(),
        ride: (seconds) => {
          // In the air it is on its way there already, wherever that has got to.
          if (away || stop) return;
          const until = performance.now() + seconds * 1000;
          let last = { ...now, at: performance.now() };
          const leave = frameClock().subscribe((at) => {
            const pose = perched();
            const passed = Math.max(1, at - last.at) / 1000;
            stand(pose);
            live.current?.carry((pose.x - last.x) / passed, (pose.y - last.y) / passed);
            last = { ...pose, at };
            if (at >= until) stop?.();
          });
          stop = () => {
            leave();
            stop = undefined;
            live.current?.carry(0, 0);
          };
        },
        hop: (perch) => {
          if (!away && perches[on] === perch) void fly(perched, { bow: HOP });
        },
        errand: async (from, to) => {
          if (away || document.hidden) return false;
          away = true;
          const small = (node: Element) => () => ({ ...placeOf(node), size: SMALL });
          await fly(small(from));
          if (!gone) await fly(small(to), { wide: SMALL });
          if (!gone)
            setTimeout(() => {
              if (gone) return;
              away = false;
              on = reading();
              if (places[on]) void fly(perched);
            }, 900);
          return !gone;
        },
      };
    });
    return () => {
      gone = true;
      stop?.();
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
