import { chance, type Point } from "../ink";

/** Where a wing looks when nothing asks for its attention, a glance at a time, in seconds each. */
const GLANCE = 2.3;
const GLANCES: readonly Point[] = [
  [0, 0],
  [0, 0],
  [-0.7, 0.25],
  [0, 0.1],
  [0.75, 0.2],
  [0.2, -0.3],
];

/** How far shut a wing's eyes are at a moment. Each blinks when it likes. */
const BLINKS = 3.9;
export function blink(time: number, wing = 0): number {
  const which = Math.floor(time / BLINKS);
  const at = (time - (which + 0.3 + 0.6 * chance(wing + 3, which)) * BLINKS) / 0.3;
  return at > 0 && at < 1 ? Math.sin(at * Math.PI) ** 0.6 : 0;
}

/** What the wings of one drawing look at: the pointer, something worth a moment, or nothing much. */
export function gaze(svg: SVGSVGElement, begin: number) {
  let pointer: { x: number; y: number; until: number } | undefined;
  let watched: { target: Element; until: number } | undefined;
  let now = begin;
  /** Where they have looked, as [when, across, down], for as long as the air remembers. */
  let looked: (readonly [number, number, number])[] = [[begin, 0, 0]];

  const toward = (x: number, y: number): Point => {
    const box = svg.getBoundingClientRect();
    // A full look at about a third of the window away; further than that looks the same.
    const reach = Math.max(240, window.innerWidth / 3);
    const within = (value: number) => Math.max(-1, Math.min(1, value / reach));
    return [within(x - box.left - box.width / 2), within(y - box.top - box.height * 0.3)];
  };
  const interest = (): Point => {
    if (watched && now < watched.until) {
      const box = watched.target.getBoundingClientRect();
      return toward(box.left + box.width / 2, box.top + box.height / 2);
    }
    if (pointer && now < pointer.until) return toward(pointer.x, pointer.y);
    return GLANCES[Math.floor(now / GLANCE) % GLANCES.length] as Point;
  };
  const look = (then: number): Point => {
    for (let i = looked.length - 1; i > 0; i--) {
      const [when, across, down] = looked[i] as (typeof looked)[number];
      if (when <= then) return [across, down];
    }
    const [, across, down] = looked[0] as (typeof looked)[number];
    return [across, down];
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerType !== "touch")
      pointer = { x: event.clientX, y: event.clientY, until: now + 4 };
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  return {
    /** Where they looked at a moment. */
    look,
    /** Goes on to a moment, a little of the way to what they look at now. */
    follow: (time: number) => {
      const [across, down] = look(now);
      now = time;
      const [x, y] = interest();
      looked = [
        ...looked.filter(([when]) => when > now - 4),
        [now, across + (x - across) * 0.34, down + (y - down) * 0.34],
      ];
    },
    watch: (target: Element, seconds: number) => {
      watched = { target, until: now + seconds };
    },
    stop: () => window.removeEventListener("pointermove", onMove),
  };
}
