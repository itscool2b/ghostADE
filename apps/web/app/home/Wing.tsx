import { type Ref, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { takeAt } from "../ink";
import { drawings, ONES, TWOS, useReducedMotion } from "../motion";
import { BOUNDS, type Drawing, draw, type Flight, ROLL, type Roll, STILL, TRAIL } from "./flight";
import { blink, gaze } from "./gaze";

/** Where a flight begins on that clock, and how long the hand takes to draw the wing, in seconds. */
const START = 0.6;
const DRAWN = 1.7;

/** How a wing holds itself for as long as it is shown. */
type Hold = Pick<Flight, "bank" | "effort" | "heft" | "sheds">;

export interface WingHandle {
  /** Look at something for a moment. */
  watch: (target: Element, seconds: number) => void;
}

/**
 * The wing, flying, drawn by hand while you watch (flight.ts). The HTML holds one whole drawing of
 * it. Where motion is welcome the hand draws it as it arrives, and then goes on drawing it: it
 * beats, throws curls of air off its tips, looks at the pointer, blinks, and now and then rolls
 * right over. It rolls when it is clicked too, or when the link it stands in is pointed at. It is
 * drawn only while it is on screen.
 */
export function Wing({
  bank = 0,
  effort = 1,
  heft = 1,
  sheds = true,
  drawn = false,
  ref,
}: Hold & {
  /** Whole from the start, rather than drawn as it arrives. */
  drawn?: boolean;
  ref?: Ref<WingHandle>;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const flight = useRef<ReturnType<typeof fly>>(undefined);
  const reduced = useReducedMotion();
  const still = useMemo(
    () => draw(STILL, { bank, effort, heft, sheds }),
    [bank, effort, heft, sheds],
  );
  useImperativeHandle(ref, () => ({
    watch: (target, seconds) => flight.current?.watch(target, seconds),
  }));
  useEffect(() => {
    const node = svg.current;
    if (!node || reduced || typeof IntersectionObserver === "undefined") return;
    flight.current = fly(node, { bank, effort, heft, sheds }, drawn ? START + DRAWN : START);
    return () => {
      flight.current?.land(still);
      flight.current = undefined;
    };
  }, [bank, effort, heft, sheds, drawn, reduced, still]);
  return (
    <svg ref={svg} className="wing" viewBox={BOUNDS} aria-hidden="true" focusable="false">
      <path className="wing-air" d={still.air} />
      <path className="wing-body" d={still.body} />
      <path className="wing-ink" d={still.ink + still.eyes} />
    </svg>
  );
}

function fly(svg: SVGSVGElement, hold: Hold, begin: number) {
  const [air, body, ink] = Array.from(svg.children);
  const link = svg.closest("a");
  /** Its own clock, which runs only while it is on screen. */
  let time = begin;
  let rolls: Roll[] = [];
  let nextRoll = START + DRAWN + 5.4;
  const eyes = gaze(svg, begin);

  const put = (now: Drawing) => {
    air?.setAttribute("d", now.air);
    body?.setAttribute("d", now.body);
    ink?.setAttribute("d", now.ink + now.eyes);
  };

  const roll = () => {
    const busy = rolls[rolls.length - 1];
    if (time < START + DRAWN || (busy && time < busy.at + ROLL)) return;
    rolls = [
      ...rolls.filter(({ at }) => time < at + ROLL + TRAIL + 3),
      { at: time, way: eyes.look(time)[0] < 0 ? -1 : 1 },
    ];
    nextRoll = time + 15 + ((rolls.length * 7 + Math.floor(time)) % 5);
  };

  const clock = drawings(svg, (passed) => {
    time += passed;
    if (time > nextRoll) roll();
    eyes.follow(time);
    const drawn = Math.min(1, (time - START) / DRAWN);
    put(
      draw(time, {
        ...hold,
        look: eyes.look,
        rolls,
        drawn,
        shut: drawn < 1 ? 0 : blink(time),
        take: takeAt(time),
      }),
    );
    svg.setAttribute("data-drawn", "");
    const turning = rolls[rolls.length - 1];
    const quick = drawn < 1 || (turning !== undefined && time < turning.at + ROLL + TRAIL);
    return quick ? ONES : TWOS;
  });

  body?.addEventListener("click", roll);
  link?.addEventListener("pointerenter", roll);
  link?.addEventListener("focus", roll);

  return {
    watch: eyes.watch,
    /** Stops, and leaves the still in its place. */
    land: (still: Drawing) => {
      clock.stop();
      eyes.stop();
      body?.removeEventListener("click", roll);
      link?.removeEventListener("pointerenter", roll);
      link?.removeEventListener("focus", roll);
      put(still);
    },
  };
}
