/** The places asked for in this frame, each to be asked for once more in the next. */
const asked = new WeakMap<HTMLElement, number>();

/**
 * Asks once more, in the next frame, for the place a scroller was just moved to. On a Mac the
 * system scrolls, and a page only asks it to: WebKit on macOS 26 loses what is asked in a frame in
 * which the content grows as well, once the page has scrolled by itself before. The page then goes
 * on from the new place while the window shows the old one, for seconds, until something else moves
 * it. A wheel or a trackpad never brings that about. Asked in a frame of its own, it is heard.
 */
export function askAgain(
  scroller: HTMLElement,
  mac = document.documentElement.dataset.os === "macos",
): void {
  if (!mac) return;
  const waits = asked.has(scroller);
  asked.set(scroller, scroller.scrollTop);
  if (waits) return;
  requestAnimationFrame(() => {
    const place = asked.get(scroller);
    asked.delete(scroller);
    // Its reader, or a later write, has moved it since.
    if (place === undefined || scroller.scrollTop !== place) return;
    // The same place is no news to the system: it takes a step beside it, in the same frame.
    scroller.scrollTop = place > 0 ? place - 1 : 1;
    scroller.scrollTop = place;
  });
}
