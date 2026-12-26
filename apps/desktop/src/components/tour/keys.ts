/**
 * The tour's keys: Escape leaves it, Enter and Right go on, Left goes back. The window stays usable
 * under the tour, so a key is the tour's only where nothing else wants it: never while a dialog, a
 * menu or a list is open, never one that just closed something (lib/chat/turnEscape.ts), and Enter
 * and the arrows only from the tour itself or from nowhere. A key it takes goes no further, so an
 * Escape that leaves the tour does not stop an agent as well. One held down is one press: it goes on
 * by one stop, and not through a whole chapter.
 */
import { useEffect, useRef } from "react";
import { TurnEscape } from "../../lib/chat/turnEscape";
import { composing } from "../../lib/composing";

export interface TourKeys {
  readonly leave: () => void;
  readonly next?: (key: "Enter" | "ArrowRight") => void;
  readonly back?: () => void;
}

/** What is open over the window and closes at Escape itself. */
const OPEN = "dialog[open], [role=menu], .chat-popover[open]";
/** Where Escape means something of its own: leaving a field, a key for a program in a terminal. */
const FIELDS = "input, select, [contenteditable=true], .xterm";

export function useTourKeys(keys: TourKeys): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    const escapes = new TurnEscape();
    const pressed = (event: KeyboardEvent) => escapes.pressed(event);
    const answer = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target instanceof Element ? event.target : null;
      const ours = target?.closest(".tour") ?? null;
      const { leave, next, back } = latest.current;
      if (event.key === "Escape") {
        if (document.querySelector(OPEN) || (!ours && target?.closest(FIELDS))) return;
        if (!escapes.stops(event)) return;
        event.preventDefault();
        leave();
        return;
      }
      if (event.defaultPrevented || composing(event) || (!ours && target !== document.body)) return;
      // The card's own radios keep their arrows, and Enter on a button is the button's.
      if (document.querySelector("dialog[open]") || target?.closest("input")) return;
      let go: (() => void) | undefined;
      if (event.key === "ArrowRight" && next) go = () => next("ArrowRight");
      else if (event.key === "Enter" && next && !target?.closest("button"))
        go = () => next("Enter");
      else if (event.key === "ArrowLeft") go = back;
      if (!go) return;
      event.preventDefault();
      if (!event.repeat) go();
    };
    // On the document, so before the window's own listeners: the chat's Escape is one of them.
    window.addEventListener("keydown", pressed, true);
    document.addEventListener("keydown", answer);
    return () => {
      window.removeEventListener("keydown", pressed, true);
      document.removeEventListener("keydown", answer);
    };
  }, []);
}
