import {
  type FlightPose,
  flightPose,
  flightTime,
  frameClock,
  GHOST_RATIO,
  type GhostHandle,
  sail,
} from "@ghost/ui/graphite";

/** The longest flight there is, in ms, and how far its arc bows, in px. */
const LONGEST = 1250;
const BOW = 260;

/** A ghost that is moved about in a layer over the page. */
export interface Flier {
  /** Where it is. */
  readonly now: FlightPose;
  /** Whether it is on its way somewhere. */
  readonly flying: boolean;
  /** Puts it there. `wide` is how wide it is drawn; the rest of the way is scale. */
  stand(pose: FlightPose, wide?: number): void;
  /**
   * Flies it there along an arc, leaning into the way, and sets it down. Where it is going is asked
   * at every step, so it may move meanwhile.
   */
  fly(to: () => FlightPose, how?: { wide?: number; bow?: number }): Promise<void>;
  /** Goes along with something that moves, for this long. */
  ride(on: () => FlightPose, seconds: number): void;
  halt(): void;
}

/** `body` is the ghost's own box in the layer, and `room` how wide the layer is. */
export function flier(
  body: HTMLElement,
  ghost: () => GhostHandle | null,
  room: () => number,
): Flier {
  let now: FlightPose = { x: 0, y: 0, size: 100 };
  let width = 0;
  let stop: (() => void) | undefined;

  const stand = ({ x, y, size }: FlightPose, wide = size) => {
    if (wide !== width) {
      width = wide;
      body.style.width = `${wide.toFixed(2)}px`;
    }
    body.style.transform = `translate(${(x - wide / 2).toFixed(2)}px, ${(y - (wide * GHOST_RATIO) / 2).toFixed(2)}px) scale(${(size / wide).toFixed(4)})`;
    now = { x, y, size };
  };
  /** Stands it at the pose of every frame, and tells it how fast it is carried. */
  const carry = (pose: (at: number) => FlightPose | null, wide?: number) => {
    let last = { ...now, at: performance.now() };
    return frameClock().subscribe((at) => {
      const next = pose(at);
      if (!next) return;
      stand(next, wide);
      const passed = Math.max(1, at - last.at) / 1000;
      ghost()?.carry((next.x - last.x) / passed, (next.y - last.y) / passed);
      last = { ...next, at };
    });
  };
  return {
    get now() {
      return now;
    },
    get flying() {
      return Boolean(stop);
    },
    stand,
    fly: (to, { wide, bow = BOW } = {}) =>
      new Promise<void>((there) => {
        stop?.();
        const from = now;
        const target = to();
        const across = room();
        const time = flightTime(from, target, { longest: LONGEST });
        const start = performance.now();
        ghost()?.face(target.x >= from.x ? 1 : -1);
        body.toggleAttribute("data-flying", true);
        const leave = carry((at) => {
          const k = Math.min(1, (at - start) / time);
          if (k < 1) return flightPose(from, to(), sail(k), across, { bow });
          stop?.();
          stand(to());
          ghost()?.land();
          there();
          return null;
        }, wide ?? Math.max(from.size, target.size));
        stop = () => {
          leave();
          stop = undefined;
          body.toggleAttribute("data-flying", false);
          ghost()?.carry(0, 0);
          ghost()?.face(1);
        };
      }),
    ride: (on, seconds) => {
      const until = performance.now() + seconds * 1000;
      const leave = carry((at) => {
        const pose = on();
        if (at < until) return pose;
        stop?.();
        stand(pose);
        return null;
      });
      stop = () => {
        leave();
        stop = undefined;
        ghost()?.carry(0, 0);
      };
    },
    halt: () => stop?.(),
  };
}

/** Where something stands in the layer, and how wide it is. */
export function poseIn(layer: Element, node: Element): FlightPose {
  const origin = layer.getBoundingClientRect();
  const box = node.getBoundingClientRect();
  return {
    x: box.left - origin.left + box.width / 2,
    y: box.top - origin.top + box.height / 2,
    size: box.width,
  };
}
