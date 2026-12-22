import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { clamp, ease, type Point, takeAt } from "../ink";
import { drawings, ONES, TWOS, useReducedMotion } from "../motion";
import { type Flight, ROLL, type Roll, TRAIL } from "./flight";
import { blink, gaze } from "./gaze";
import { type Route, route, wake, wingOn } from "./route";

const flip = ([x, y]: Point): Point => [1000 - x, y];
/** The same way in, from the left and from the right. */
const both = (start: Point, first: Point, second: Point, end: Point): readonly [Route, Route] => [
  route(start, [[first, second, end]]),
  route(flip(start), [[flip(first), flip(second), flip(end)]]),
];
const NEAR = both([-160, 40], [20, 250], [240, 250], [352, 128]);
const FAR = both([-160, 190], [-20, 300], [130, 270], [222, 176]);

/**
 * The one in front, which the hand draws where it stands, and the four that come to it: the way
 * each takes, how wide it is, when it sets out, and how much of its line is left when they stand still.
 */
const WINGS = [
  {
    way: route(
      [500, 96],
      [
        [
          [500, 91],
          [500, 86],
          [500, 82],
        ],
      ],
    ),
    wide: 168,
    after: 0,
    line: 0,
  },
  { way: NEAR[0], wide: 122, after: 0.55, line: 0 },
  { way: NEAR[1], wide: 122, after: 0.66, line: 0 },
  { way: FAR[0], wide: 92, after: 0.88, line: 0.48 },
  { way: FAR[1], wide: 92, after: 1, line: 0.48 },
] as const;
const DRAWN = 1.25;
const COMES = 1.75;
const THERE = 1 + COMES;
/** Each beats in its own time, this far from the one before it. */
const own = (index: number) => 2.4 + index * 0.83;
/** How long after the one in front each row goes over. */
const row = (index: number) => Math.ceil(index / 2) * 0.16;
const OVER = ROLL + TRAIL + row(4);

/** One of them, so far along its way, with its line back to `tail` behind it. */
function carried(index: number, time: number, far: number, tail: number, flight: Flight = {}) {
  const { way, wide } = WINGS[index] as (typeof WINGS)[number];
  const wing = wingOn(way, far, wide, time + own(index), {
    leaning: 1 - far ** 5,
    effort: 0.85,
    ...flight,
  });
  return {
    ...wing,
    line: index
      ? wake(way, tail, far - 0.05, { width: wide / 24, seed: 11 + index, take: flight.take })
      : "",
  };
}

/**
 * Small wings over the last words of the page. The hand draws the first; the others come in from
 * both sides and fall into formation with it. They hold it, each beating in its own time and all
 * looking at the pointer, and roll one row after the other now and then, or when a hand reaches for
 * the first link among the words. The HTML has them all in place.
 */
export function Flock({ children }: { children: ReactNode }) {
  const block = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const stills = useMemo(() => WINGS.map(({ line }, index) => carried(index, 0, 1, 1 - line)), []);
  useEffect(() => {
    const node = block.current;
    const svg = node?.querySelector<SVGSVGElement>(".flock");
    if (!node || !svg || reduced || typeof IntersectionObserver === "undefined") return;
    const flock = fly(svg, node.querySelector("a"));
    return () => flock.land(stills);
  }, [reduced, stills]);
  return (
    <div ref={block} className="close-text">
      <svg className="flock" viewBox="0 0 1000 230" aria-hidden="true" focusable="false">
        {stills.map((still, index) => (
          <g key={own(index)}>
            <path className="flock-line" d={still.line} />
            <g transform={still.transform}>
              <path className="wing-air" d={still.air} />
              <path className="wing-body" d={still.body} />
              <path d={still.ink + still.eyes} />
            </g>
          </g>
        ))}
      </svg>
      {children}
    </div>
  );
}

function fly(svg: SVGSVGElement, link: Element | null) {
  const wings = Array.from(svg.children);
  let time = 0;
  let turn = 0;
  let rolls: Roll[] = [];
  let nextRoll = THERE + 2.4;
  const eyes = gaze(svg, 0);

  const put = (index: number, now: ReturnType<typeof carried>) => {
    const [line, wing] = Array.from(wings[index]?.children ?? []);
    line?.setAttribute("d", now.line);
    wing?.setAttribute("transform", now.transform);
    const [air, body, ink] = Array.from(wing?.children ?? []);
    air?.setAttribute("d", now.air);
    body?.setAttribute("d", now.body);
    ink?.setAttribute("d", now.ink + now.eyes);
  };

  const rolling = () => rolls.some(({ at }) => time < at + OVER);
  const roll = () => {
    if (time < THERE || rolling()) return;
    rolls = [{ at: time, way: eyes.look(time)[0] < 0 ? -1 : 1 }];
    nextRoll = time + 19;
  };

  const clock = drawings(svg, (passed) => {
    time += passed;
    turn++;
    if (time > nextRoll) roll();
    eyes.follow(time);
    const quick = time < THERE || rolling();
    for (const [index, { after }] of WINGS.entries()) {
      // Holding still, they are drawn by turns.
      if (!quick && index % 2 !== turn % 2) continue;
      const at = clamp((time - after) / COMES);
      const far = 1 - (1 - at) ** 2.4;
      put(
        index,
        carried(index, time, far, ease((time - after - 0.45) / COMES), {
          take: takeAt(time + index * 0.07),
          drawn: index ? 1 : clamp(time / DRAWN),
          look: (then) => eyes.look(then - own(index)),
          shut: blink(time, index),
          rolls: rolls.map((each) => ({ ...each, at: each.at + own(index) + row(index) })),
        }),
      );
    }
    svg.setAttribute("data-drawn", "");
    return quick ? ONES : TWOS;
  });

  svg.addEventListener("click", roll);
  link?.addEventListener("pointerenter", roll);
  link?.addEventListener("focus", roll);

  return {
    /** Stops, and leaves the still in its place. */
    land: (stills: readonly ReturnType<typeof carried>[]) => {
      clock.stop();
      eyes.stop();
      svg.removeEventListener("click", roll);
      link?.removeEventListener("pointerenter", roll);
      link?.removeEventListener("focus", roll);
      for (const [index, still] of stills.entries()) put(index, still);
    },
  };
}
