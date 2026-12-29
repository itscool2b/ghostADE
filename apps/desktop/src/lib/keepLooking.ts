/**
 * Looks again and again at something that no event tells about: where an element stands and what
 * lies in front of it. Ghost's browser needs both outside the page, for its own view is laid over
 * the panel (BrowserPanel.tsx).
 *
 * It looked in every frame. So for as long as the browser was open the engine was asked for sixty
 * frames a second, each of which it styled, painted and handed on, for a page that stood still
 * (December 2026). What moves begins because somebody did something, and goes on once it has begun.
 * So this looks in every frame for a moment after each press, key, drag or change of the window, and
 * for as long as a look finds something new. Otherwise it looks ten times a second, and asks for
 * no frame.
 */
export interface LookHost {
  now(): number;
  /** Calls `go` in the next frame, unless taken back. None comes while the window is hidden. */
  frame(go: () => void): () => void;
  /** Calls `go` after `ms`, unless taken back. */
  later(go: () => void, ms: number): () => void;
  /** The window is hidden or minimized: there is nothing to see, and nothing to look at. */
  hidden(): boolean;
  /** Calls `stir` whenever the person does something that may move things, until taken back. */
  listen(stir: () => void): () => void;
}

export interface Looking {
  /** Something may have changed: looks in the next frame, and in those of the next moment. */
  again(): void;
  stop(): void;
}

/** Longer than anything takes to move here, from the press that begins it. */
export const MOMENT_MS = 600;
export const REST_MS = 100;

/** Looks at once in the next frame, and goes on until stopped. `look` answers whether it found news. */
export function keepLooking(look: () => boolean, host: LookHost = pageHost()): Looking {
  let until = host.now() + MOMENT_MS;
  let resting = false;
  let stopped = false;
  let cancel = () => {};
  const go = () => {
    if (stopped) return;
    if (look()) until = host.now() + MOMENT_MS;
    if (!stopped) next();
  };
  const next = () => {
    // A frame that waits for the window to be seen again looks at once then.
    resting = host.now() >= until && !host.hidden();
    cancel = resting ? host.later(go, REST_MS) : host.frame(go);
  };
  const again = () => {
    until = host.now() + MOMENT_MS;
    if (stopped || !resting) return;
    cancel();
    next();
  };
  const deaf = host.listen(again);
  next();
  return {
    again,
    stop() {
      stopped = true;
      deaf();
      cancel();
    },
  };
}

/** What a person does that may move things: a dialog takes the focus, a menu says that it opened. */
const STIRS = ["pointerdown", "pointerup", "keydown", "focusin", "toggle"] as const;

function pageHost(): LookHost {
  return {
    now: () => performance.now(),
    frame(go) {
      const id = requestAnimationFrame(go);
      return () => cancelAnimationFrame(id);
    },
    later(go, ms) {
      const id = window.setTimeout(go, ms);
      return () => window.clearTimeout(id);
    },
    hidden: () => document.visibilityState !== "visible",
    listen(stir) {
      const heard = new AbortController();
      const options = { capture: true, passive: true, signal: heard.signal };
      for (const type of STIRS) document.addEventListener(type, stir, options);
      // Only a drag moves anything; a pointer that passes by does not.
      document.addEventListener(
        "pointermove",
        (event) => {
          if (event.buttons !== 0) stir();
        },
        options,
      );
      window.addEventListener("resize", stir, options);
      return () => heard.abort();
    },
  };
}
