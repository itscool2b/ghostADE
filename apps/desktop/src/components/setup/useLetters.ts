import { bezierEase } from "@ghost/ui/graphite";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { send } from "../../lib/send";

/** How long the lettering takes from the heading into the corner, and back, in ms. */
const GOING = 560;
/** On the way back the ghost goes first: it crosses the place the lettering is coming to. */
const AFTER_IT = 180;
const STEPS = 28;
/** How far it keeps from the steps it passes, in px. */
const CLEAR = 8;
/** The lettering's box is 5.022 em wide; its capitals start 0.145 em down in it (Logo.tsx). */
const EMS = 5.022;
const CAPITALS = 0.145;
const glide = bezierEase(0.32, 0.72, 0, 1);

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (from: number, to: number, value: number) => {
  const k = Math.max(0, Math.min(1, (value - from) / (to - from || 1)));
  return k * k * (3 - 2 * k);
};

/**
 * Where the lettering is on its way from the heading (0) into the corner (1). It never passes over a
 * word: it rises to just under the names of the steps, goes along under them, and only once it is
 * past them does it rise into their row.
 */
export function lettersAt(
  heading: Box,
  corner: Box,
  steps: { readonly left: number; readonly bottom: number } | null,
  k: number,
): Box {
  const width = (at: number) => mix(heading.width, corner.width, at);
  const left = (at: number) => mix(heading.left, corner.left, at * at);
  if (!steps)
    return { left: left(k), top: mix(heading.top, corner.top, k * (2 - k)), width: width(k) };
  let past = 0;
  while (past < 0.96 && left(past) + width(past) > steps.left - CLEAR) past += 0.02;
  const lane = steps.bottom + CLEAR - (CAPITALS * width(k)) / EMS;
  const under = mix(heading.top, Math.max(lane, corner.top), smooth(0, Math.min(past, 0.45), k));
  return { left: left(k), top: mix(under, corner.top, smooth(past, 1, k)), width: width(k) };
}

/** The way as transforms of the place the lettering has now. */
export function lettersWay(
  from: Box,
  to: Box,
  steps: { readonly left: number; readonly bottom: number } | null,
): Keyframe[] {
  const rises = to.top < from.top;
  return Array.from({ length: STEPS + 1 }, (_, index) => {
    const k = glide(index / STEPS);
    const at = rises ? lettersAt(from, to, steps, k) : lettersAt(to, from, steps, 1 - k);
    return {
      transform: `translate(${(at.left - to.left).toFixed(2)}px, ${(at.top - to.top).toFixed(2)}px) scale(${(at.width / to.width).toFixed(4)})`,
      transformOrigin: "0 0",
    };
  });
}

/**
 * Setup shows its lettering once: in the first page's heading, and from then on in the window's
 * corner. Between the two it goes there itself.
 */
export function useLetters(
  shell: RefObject<HTMLElement | null>,
  place: string,
  still: boolean,
): void {
  const last = useRef<{ place: string; box: Box } | null>(null);
  useLayoutEffect(() => {
    const node = shell.current?.querySelector<HTMLElement>("[data-letters]");
    if (!node) return;
    const { left, top, width } = node.getBoundingClientRect();
    const before = last.current;
    last.current = { place, box: { left, top, width } };
    if (!before || before.place === place || still || !width || !node.animate) return;
    const steps = shell.current?.querySelector("nav")?.getBoundingClientRect() ?? null;
    send(node, lettersWay(before.box, last.current.box, steps), {
      duration: GOING,
      delay: before.box.top < top ? AFTER_IT : 0,
      fill: "backwards",
    });
  });
}
