import { bezierEase } from "@ghost/ui/graphite";
import { type RefObject, useLayoutEffect, useRef } from "react";

/** How long the lettering takes from the heading into the corner, and back, in ms. */
const GOING = 560;
/** On the way back the ghost goes first: it crosses the place the lettering is coming to. */
const AFTER_IT = 180;
const STEPS = 24;
const glide = bezierEase(0.32, 0.72, 0, 1);

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

/**
 * The way of the "Ghost ADE" lettering from where it stood to where it stands, as transforms of the
 * place it has now. It goes along the top of the window, so it never passes over a word: up before
 * it goes across, and across before it comes down.
 */
export function lettersWay(from: Box, to: Box): Keyframe[] {
  const rises = to.top < from.top;
  const aside = rises ? { x: from.left, y: to.top } : { x: to.left, y: from.top };
  return Array.from({ length: STEPS + 1 }, (_, index) => {
    const k = glide(index / STEPS);
    const x = (1 - k) ** 2 * from.left + 2 * (1 - k) * k * aside.x + k * k * to.left;
    const y = (1 - k) ** 2 * from.top + 2 * (1 - k) * k * aside.y + k * k * to.top;
    const size = (from.width + (to.width - from.width) * k) / to.width;
    return {
      transform: `translate(${(x - to.left).toFixed(2)}px, ${(y - to.top).toFixed(2)}px) scale(${size.toFixed(4)})`,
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
    node.animate(lettersWay(before.box, last.current.box), {
      duration: GOING,
      delay: before.box.top < top ? AFTER_IT : 0,
      fill: "backwards",
    });
  });
}
