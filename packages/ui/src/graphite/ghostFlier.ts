/**
 * Moves a ghost about in a layer: it stands where it is told, and flies from there along an arc to
 * wherever it is wanted next, leaning into the way, and is set down. One driver for the app's setup
 * and its tour and for the website; ghostFlight.ts is the arc itself.
 */
import { type FrameClock, frameClock } from "../frameClock";
import type { GhostHandle } from "./Ghost";
import {
  bezierEase,
  type FlightPose,
  flightPose,
  flightTime,
  GHOST_RATIO,
  sail,
} from "./ghostFlight";

/** How a flight goes, where it should not go as every flight does. */
export interface FlyOptions {
  /** How wide the ghost is laid out on the way; the rest is scale. Default the wider of its ends. */
  readonly wide?: number;
  /** The furthest the arc bows from the straight way, in px. Default 160. */
  readonly bow?: number;
  /** Goes once round on the way. */
  readonly loop?: boolean;
  /** The longest it may take, in ms. Default 820. */
  readonly longest?: number;
  /** The way it faces once it is there, asked as it lands. Default right, as the logo does. */
  readonly faces?: () => 1 | -1;
}

export interface GhostFlier {
  /** Where it is. */
  readonly now: FlightPose;
  /** Whether it is on its way somewhere. */
  readonly flying: boolean;
  /** How much of the time its last way takes has gone, from 0 to 1. */
  readonly along: number;
  /** Puts it there. `wide` is how wide it is laid out; the rest of the way is scale. */
  stand(pose: FlightPose, wide?: number): void;
  /**
   * Flies it there and sets it down. Where it is going is asked at every step, so it may move
   * meanwhile. Answers true once it is there, or false when it was sent elsewhere on the way.
   */
  fly(to: () => FlightPose, how?: FlyOptions): Promise<boolean>;
  /** Stops where it is. */
  halt(): void;
}

/** Sent elsewhere in the middle of a flight it does not stop first: it is already moving. */
const onward = bezierEase(0.16, 0.42, 0.18, 1);
/** A way that goes less far across than this is up or down, and it does not turn for it, in px. */
const ASIDE = 24;

/**
 * `body` is the ghost's own box, at the layer's top left corner; `room` is how wide the layer is,
 * which decides the side an arc bows to.
 */
export function ghostFlier(
  body: Pick<HTMLElement, "style" | "toggleAttribute">,
  ghost: () => Pick<GhostHandle, "carry" | "face" | "land"> | null,
  room: () => number,
  clock: () => FrameClock = frameClock,
): GhostFlier {
  let now: FlightPose = { x: 0, y: 0, size: 100 };
  let width = 0;
  let along = 1;
  let stop: (() => void) | undefined;

  const stand = ({ x, y, size }: FlightPose, wide = size) => {
    if (wide !== width) {
      width = wide;
      body.style.width = `${wide.toFixed(2)}px`;
    }
    body.style.transform = `translate(${(x - wide / 2).toFixed(2)}px, ${(y - (wide * GHOST_RATIO) / 2).toFixed(2)}px) scale(${(size / wide).toFixed(4)})`;
    now = { x, y, size };
  };

  return {
    get now() {
      return now;
    },
    get flying() {
      return Boolean(stop);
    },
    get along() {
      return along;
    },
    stand: (pose, wide) => {
      stop?.();
      stand(pose, wide);
    },
    fly: (to, { wide, bow, loop, longest, faces } = {}) =>
      new Promise<boolean>((there) => {
        const ease = stop ? onward : sail;
        stop?.();
        const from = now;
        const target = to();
        const across = room();
        const time = flightTime(from, target, { loop, longest });
        const laid = wide ?? Math.max(from.size, target.size);
        let start: number | undefined;
        let last = { x: from.x, y: from.y, at: 0 };
        along = 0;
        if (Math.abs(target.x - from.x) > ASIDE) ghost()?.face(target.x > from.x ? 1 : -1);
        body.toggleAttribute("data-flying", true);
        const leave = clock().subscribe((at) => {
          // The first frame is the start: a page that is slow to come up must not cost it the way.
          if (start === undefined) {
            start = at;
            last = { ...last, at };
          }
          along = Math.min(1, (at - start) / time);
          if (along === 1) {
            end(true);
            stand(to());
            ghost()?.land();
            return;
          }
          const next = flightPose(from, to(), ease(along), across, { bow, loop });
          const passed = Math.max(1, at - last.at) / 1000;
          // The ghost reads its own box to know how fast that is for it, so it hears first.
          ghost()?.carry((next.x - last.x) / passed, (next.y - last.y) / passed);
          stand(next, laid);
          last = { x: next.x, y: next.y, at };
        });
        const end = (arrived: boolean) => {
          leave();
          stop = undefined;
          body.toggleAttribute("data-flying", false);
          ghost()?.carry(0, 0);
          ghost()?.face(faces?.() ?? 1);
          there(arrived);
        };
        stop = () => end(false);
      }),
    halt: () => stop?.(),
  };
}

/** Where something stands in the layer, and how wide it is, as it is drawn this moment. */
export function poseIn(layer: Element, node: Element): FlightPose {
  const origin = layer.getBoundingClientRect();
  const box = node.getBoundingClientRect();
  return {
    x: box.left - origin.left + box.width / 2,
    y: box.top - origin.top + box.height / 2,
    size: box.width,
  };
}

/**
 * The same from the layout alone, so a page that is still landing says where its place will be.
 * `layer` is a positioned element the place stands in.
 */
export function perchIn(layer: HTMLElement, node: HTMLElement): FlightPose {
  let x = node.offsetWidth / 2;
  let y = node.offsetHeight / 2;
  for (let at: HTMLElement | null = node; at && at !== layer; ) {
    x += at.offsetLeft;
    y += at.offsetTop;
    const parent = at.offsetParent as HTMLElement | null;
    if (parent && parent !== layer) {
      x += parent.clientLeft - parent.scrollLeft;
      y += parent.clientTop - parent.scrollTop;
    }
    at = parent;
  }
  return { x, y, size: node.offsetWidth };
}
