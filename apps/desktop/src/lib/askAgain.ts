/**
 * How many frames in a row a place is asked for before it is let be: half a second. An answer to a
 * place that was heard comes back within a frame or two.
 */
const ASKS = 30;

/** Asks before an answer counts: one that comes sooner is to a place that was asked for before. */
const FIRST_ANSWER = 2;

/** The places not known to be heard yet, how often each has been asked for, and its end. */
const waiting = new WeakMap<HTMLElement, { place: number; asks: number; done: () => void }>();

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
    if (known.place !== scroller.scrollTop) known.asks = 0;
    known.place = scroller.scrollTop;
    return;
  }
  const answers = "onscrollend" in scroller;
  const done = (): void => {
    waiting.delete(scroller);
    scroller.removeEventListener("scrollend", answered);
  };
  const wait = { place: scroller.scrollTop, asks: 0, done };
  waiting.set(scroller, wait);
  const answered = (): void => {
    if (wait.asks >= FIRST_ANSWER) done();
  };
  const ask = (): void => {
    if (waiting.get(scroller) !== wait) return;
    const place = scroller.scrollTop;
    const end = scroller.scrollHeight - scroller.clientHeight;
    // All of it is in view: there is no other place, and no answer would come.
    if (end < 1) {
      done();
      return;
    }
    if (place !== wait.place) {
      // Its reader has moved it since.
      if (place > wait.place || end - place > 1) {
        done();
        return;
      }
      // Its content grew shorter and the browser has put it at the new end: a new place to ask for.
      wait.place = place;
      wait.asks = 0;
    }
    if (wait.asks >= (answers ? ASKS : 2)) {
      done();
      return;
    }
    wait.asks += 1;
    // The same place is no news to the system: it takes a step beside it, in the same frame.
    scroller.scrollTop = place > 0 ? place - 1 : 1;
    scroller.scrollTop = place;
    requestAnimationFrame(ask);
  };
  scroller.addEventListener("scrollend", answered);
  requestAnimationFrame(ask);
}

/**
 * Asks no more: its reader moves it now, by a key, the wheel or a finger. Until the page hears of
 * that it still stands at the old place, and one more ask for it would take the reader back.
 */
export function letBe(scroller: HTMLElement): void {
  waiting.get(scroller)?.done();
}
