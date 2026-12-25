/**
 * How many frames in a row a place is asked for before it is let be: half a second. An answer to a
 * place that was heard comes back within a frame or two.
 */
const ASKS = 30;

/** The places not known to be heard yet, and how often each has been asked for. */
const waiting = new WeakMap<HTMLElement, { place: number; asks: number }>();

/**
 * Asks again, frame by frame, for the place a scroller was just moved to, until the system says it
 * is there. On a Mac the system scrolls and a page only asks it to: WebKit on macOS 26 loses what
 * is asked while the content changes as well, once the page has scrolled by itself before. The page
 * then goes on from the new place while the window shows the old one, for seconds, until something
 * else moves it. `scrollend` is the system's answer; one that does not send it is asked twice more.
 */
export function askAgain(
  scroller: HTMLElement,
  mac = document.documentElement.dataset.os === "macos",
): void {
  if (!mac) return;
  const known = waiting.get(scroller);
  if (known) {
    known.place = scroller.scrollTop;
    known.asks = 0;
    return;
  }
  const wait = { place: scroller.scrollTop, asks: 0 };
  waiting.set(scroller, wait);
  const answers = "onscrollend" in scroller;
  const done = (): void => {
    waiting.delete(scroller);
    scroller.removeEventListener("scrollend", done);
    scroller.removeEventListener("wheel", done);
  };
  const ask = (): void => {
    if (waiting.get(scroller) !== wait) return;
    // Its reader has moved it since, or it is let be.
    if (scroller.scrollTop !== wait.place || wait.asks >= (answers ? ASKS : 2)) {
      done();
      return;
    }
    wait.asks += 1;
    // The same place is no news to the system: it takes a step beside it, in the same frame.
    scroller.scrollTop = wait.place > 0 ? wait.place - 1 : 1;
    scroller.scrollTop = wait.place;
    requestAnimationFrame(ask);
  };
  scroller.addEventListener("scrollend", done);
  scroller.addEventListener("wheel", done, { passive: true });
  requestAnimationFrame(ask);
}
