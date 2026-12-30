/**
 * Back, as a phone means it. What was opened last closes first: a sheet, the menu, the chat. Opened
 * as an app the page has no browser bars, and Back is a swipe from the edge or the phone's own
 * button, which would else close the app from inside a chat.
 *
 * What is open is a stack of layers, and each has an entry in the browser's history at the same
 * address: no address ever says which chat was read. An entry knows how many layers lie under it.
 * Back leads to an entry with fewer, and the layers above it close; a layer closed on the page
 * takes its own entry with it.
 */

import { useEffect, useRef } from "react";

/** Closes it. It returns false when it stays for now: a sheet that is sending. */
type Leave = () => unknown;

const layers: { readonly leave: Leave }[] = [];
/** A step back this asked of the browser, which happens a little later: one at a time. */
let step: ReturnType<typeof setTimeout> | null = null;
/** The browser drew the way back itself (a swipe): what it uncovered comes in no second time. */
let drawn = false;

/** How many layers lie under the history's entry. The router's own part of the entry stays. */
const depth = (): number => Number((history.state as { layers?: unknown } | null)?.layers) || 0;

/** Brings the history in line with what is open. */
function settle() {
  if (step !== null) return;
  if (depth() > layers.length) {
    // One the browser swallowed is asked for again.
    step = setTimeout(() => {
      step = null;
      settle();
    }, 1_000);
    history.back();
    return;
  }
  for (let at = depth() + 1; at <= layers.length; at++)
    history.pushState({ ...history.state, layers: at }, "");
}

/** Once for all that closes and opens in one go: one thing in another's place is no step. */
let waiting = false;
function soon() {
  if (waiting) return;
  waiting = true;
  queueMicrotask(() => {
    waiting = false;
    settle();
  });
}

function went(event: PopStateEvent) {
  // A pairing link that arrived is an entry of its own (link.ts takes it), and no way back.
  if (location.hash !== "") return;
  if (step === null) {
    drawn = (event as { hasUAVisualTransition?: boolean }).hasUAVisualTransition === true;
    while (layers.length > depth()) {
      if (layers.at(-1)?.leave() === false) break;
      layers.pop();
    }
  } else {
    clearTimeout(step);
    step = null;
  }
  settle();
}

/** Whether the browser drew the last way back itself. */
export const broughtBack = (): boolean => drawn;

/** Follows Back while the page is up. An entry left by an earlier visit has no layers any more. */
export function useBack() {
  useEffect(() => {
    if (depth() > 0) history.replaceState({ ...history.state, layers: 0 }, "");
    // Before the router hears of it: that makes React finish what it put off, and a sheet that has
    // just gone would settle the history while the way back is still unread.
    window.addEventListener("popstate", went, true);
    return () => window.removeEventListener("popstate", went, true);
  }, []);
}

/** While it is `open`, Back does `leave`. */
export function useLayer(open: boolean, leave: Leave) {
  const last = useRef(leave);
  last.current = leave;
  useEffect(() => {
    if (!open) return;
    const layer = { leave: () => last.current() };
    layers.push(layer);
    drawn = false;
    soon();
    return () => {
      const at = layers.indexOf(layer);
      if (at >= 0) layers.splice(at, 1);
      soon();
    };
  }, [open]);
}
