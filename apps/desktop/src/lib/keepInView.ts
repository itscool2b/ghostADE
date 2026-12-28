import { laidOut } from "./laidOut";

/** How long a page may still fill in around a row that was brought into view. */
const FILLS_MS = 10_000;

/** What somebody does when they move on. From then on the page scrolls as they say. */
const MOVES = ["pointerdown", "wheel", "touchmove", "keydown"] as const;

/**
 * Brings the row `find` finds to the middle of `scroller`, or to its top where the row is taller
 * than the view, and keeps it there while `page` fills in. A page is drawn before its answers are
 * here, and a card that comes a moment later stands above the row and pushed it out of view: in
 * WebKit always, which keeps no place by itself, and in WebView2 wherever nothing had scrolled yet.
 * A row that is not there yet is brought as it comes. It lets go as soon as somebody moves.
 *
 * `brought` hears of every look with the row it found, so the caller can mark it and give it the
 * keyboard. Returns what lets go of it at once. What a press opens on a page that is whole needs
 * less: `bringIntoView` in hooks.ts.
 */
export function keepInView(
  scroller: HTMLElement,
  page: HTMLElement,
  find: () => HTMLElement | null,
  brought: (row: HTMLElement) => void,
): () => void {
  const place = () => {
    const row = find();
    if (!row || !laidOut(row)) return;
    const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(scroller);
    const covered =
      (Number.parseFloat(scrollPaddingTop) || 0) + (Number.parseFloat(scrollPaddingBottom) || 0);
    const tall = row.offsetHeight > scroller.clientHeight - covered;
    row.scrollIntoView({ block: tall ? "start" : "center" });
    brought(row);
  };
  const size = new ResizeObserver(place);
  const parts = new MutationObserver(place);
  const release = () => {
    size.disconnect();
    parts.disconnect();
    clearTimeout(filled);
    for (const move of MOVES) document.removeEventListener(move, release, true);
  };
  const filled = setTimeout(release, FILLS_MS);
  size.observe(page);
  parts.observe(page, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "hidden"],
  });
  for (const move of MOVES)
    document.addEventListener(move, release, { capture: true, passive: true });
  place();
  return release;
}
