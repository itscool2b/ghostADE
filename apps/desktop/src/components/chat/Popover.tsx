import { type ReactNode, startTransition, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { focusPickerChoice } from "./PickerChoices";

/** Keys that open a popover, where one sign with Ctrl or Cmd does not say them. */
export interface PopoverKeys {
  readonly are: (event: KeyboardEvent) => boolean;
  /** As `aria-keyshortcuts` writes them. */
  readonly names: string;
}

/**
 * A native disclosure with outside-click and Escape dismissal, retaining keyboard focus. `tip`
 * swaps the platform tooltip for Graphite's (4.6): a small surface-3 label that fades in after
 * 500ms of hover. `onOpenChange` lets a parent follow the open state.
 *
 * The panel grows out of its button as it opens and goes back toward it as it closes (motion.css);
 * focus moves at once, and with reduced motion it simply opens and closes.
 *
 * What it holds is drawn when the pointer or the keyboard first comes to its button, in the moment
 * before the press, and for a press that is quicker with the press itself. A chat has nine of these,
 * and a chat that opened drew them all, every model and every agent, for nobody to see. Nothing in
 * one may wait for being drawn to begin its work.
 *
 * Its button is a pill of words, or with `round` a circle with one glyph in the middle of it, like
 * the icon buttons beside it.
 *
 * It opens itself, in the click, and is whole and in its place in its first frame: the browser says
 * that it opened one only a frame later, and what was put right then was seen to jump. Whoever opens
 * one without its button uses `openPopover`.
 */
export function Popover({
  label,
  trigger,
  children,
  className = "",
  round = false,
  shortcut,
  triggerLabel,
  tip,
  onOpenChange,
  tour,
}: {
  readonly label: string;
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  /** `trigger` is one glyph, and its button is round. A count may lie over it. */
  readonly round?: boolean;
  /** One sign, pressed with Ctrl or Cmd, or keys of its own. */
  readonly shortcut?: string | PopoverKeys;
  /** The pill's name; `null` lets its own words name it, so what it shows is what it is called. */
  readonly triggerLabel?: string | null;
  readonly tip?: string;
  readonly onOpenChange?: (open: boolean) => void;
  /** The tour stop that flies to this control (`data-tour` on its pill). */
  readonly tour?: string;
}) {
  const root = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  // On a server all of it: a page without scripts opens it too.
  const [drawn, setDrawn] = useState(() => typeof document === "undefined");
  /** What `onOpenChange` was told last. */
  const told = useRef(false);
  const tell = useRef(onOpenChange);
  tell.current = onOpenChange;
  const isNow = useCallback((details: HTMLDetailsElement) => {
    if (details.open === told.current) return;
    told.current = details.open;
    if (details.open) {
      flushSync(() => setDrawn(true));
      placeByButton(details);
    }
    setOpen(details.open);
    tell.current?.(details.open);
  }, []);
  const show = useCallback(
    (details: HTMLDetailsElement) => {
      // It closed a moment ago, which the browser says only later, or it is still on its way out:
      // whoever follows it hears of both, or its list would not take the keyboard as it opens again.
      if (told.current && (!details.open || closing(details))) {
        told.current = false;
        tell.current?.(false);
      }
      stayOpen(details);
      details.open = true;
      isNow(details);
    },
    [isNow],
  );
  useEffect(() => {
    const summary = root.current?.querySelector(":scope > summary");
    if (!summary) return;
    const comes = () => startTransition(() => setDrawn(true));
    summary.addEventListener("pointerenter", comes, { once: true });
    summary.addEventListener("focus", comes, { once: true });
    return () => {
      summary.removeEventListener("pointerenter", comes);
      summary.removeEventListener("focus", comes);
    };
  }, []);
  useEffect(() => {
    const details = root.current;
    if (!details) return;
    const click = (event: MouseEvent) => {
      const summary = details.querySelector(":scope > summary");
      if (event.defaultPrevented) return;
      if (!(event.target instanceof Node) || !summary?.contains(event.target)) return;
      event.preventDefault();
      // The panel settles out instead of vanishing; a click while it does keeps it open.
      if (details.open && !closing(details)) closeDetails(details);
      else show(details);
    };
    details.addEventListener("click", click);
    return () => details.removeEventListener("click", click);
  }, [show]);
  useEffect(() => {
    if (!shortcut) return;
    const toggle = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const meant =
        typeof shortcut === "string"
          ? (event.metaKey || event.ctrlKey) && event.key === shortcut
          : shortcut.are(event);
      if (!meant) return;
      if (document.querySelector("dialog[open]")) return;
      const element = root.current;
      if (!element || element.closest('[hidden], [data-focused="false"]')) return;
      event.preventDefault();
      if (element.open && !closing(element)) {
        closeDetails(element);
        element.querySelector("summary")?.focus();
      } else {
        show(element);
        focusPickerChoice(element);
      }
    };
    document.addEventListener("keydown", toggle);
    return () => document.removeEventListener("keydown", toggle);
  }, [shortcut, show]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target) && root.current)
        closeDetails(root.current);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !root.current) return;
      if (root.current.closest("[hidden]")) return;
      // A popover already settling out leaves this Escape to the one opened since.
      if (closing(root.current)) return;
      // An open dropdown inside the popover takes this Escape for its own list.
      if (
        event.target instanceof Element &&
        event.target.closest('[role="combobox"][aria-expanded="true"]')
      )
        return;
      if (event.target instanceof Element && event.target.closest("dialog[open]")) return;
      event.preventDefault();
      closeDetails(root.current);
      root.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [open]);
  return (
    <details
      ref={root}
      className={`chat-popover ${className}`}
      data-round={round ? "" : undefined}
      // Closed, or opened by someone else.
      onToggle={(event) => isNow(event.currentTarget)}
    >
      <summary
        aria-label={triggerLabel === null ? undefined : (triggerLabel ?? label)}
        title={tip ? undefined : label}
        data-tip={tip}
        aria-keyshortcuts={
          typeof shortcut === "string" ? `Control+${shortcut} Meta+${shortcut}` : shortcut?.names
        }
        data-tour={tour}
      >
        {trigger}
      </summary>
      <section className="chat-popover-panel" aria-label={label}>
        {drawn ? children : null}
      </section>
    </details>
  );
}

/** What stays clear between a panel that opens down and the window's foot. */
const ROOM_KEPT = 24;

/** The same over a panel that opens up, and the least it is given: it scrolls. */
const ROOM_KEPT_ABOVE = 8;
const ROOM_LEAST = 160;

/** Where what is drawn in `panel` is cut off at its top: by the window, or by a pane around it. */
function ceiling(panel: HTMLElement): number {
  for (let around = panel.parentElement; around; around = around.parentElement)
    if (getComputedStyle(around).overflowY !== "visible")
      return Math.max(0, around.getBoundingClientRect().top);
  return 0;
}

/**
 * The panel's origin is its button's middle, or the edge of the panel nearest to it.
 * `--popover-room` is the height left under the button, for a panel that opens down to stay in, and
 * `--popover-above` the height over the panel's foot, for one that opens up.
 */
function placeByButton(details: HTMLDetailsElement): void {
  const button = details.querySelector(":scope > summary")?.getBoundingClientRect();
  const panel = details.querySelector<HTMLElement>(":scope > .chat-popover-panel");
  if (!button || !panel) return;
  const room = Math.floor(window.innerHeight - button.bottom - ROOM_KEPT);
  panel.style.setProperty("--popover-room", `${room}px`);
  // Where the panel is laid out, not where its own arrival draws it.
  let [left, top] = [panel.offsetLeft, panel.offsetTop];
  if (panel.offsetParent) {
    const ground = panel.offsetParent.getBoundingClientRect();
    left += ground.left + panel.offsetParent.clientLeft;
    top += ground.top + panel.offsetParent.clientTop;
  }
  const foot = top + panel.offsetHeight;
  if (foot <= button.bottom) {
    const above = Math.max(ROOM_LEAST, Math.floor(foot - ceiling(panel) - ROOM_KEPT_ABOVE));
    panel.style.setProperty("--popover-above", `${above}px`);
    top = foot - panel.offsetHeight;
  }
  const within = (value: number, size: number) => Math.round(Math.min(Math.max(value, 0), size));
  const x = within(button.left + button.width / 2 - left, panel.offsetWidth);
  const y = within(button.top + button.height / 2 - top, panel.offsetHeight);
  panel.style.transformOrigin = `${x}px ${y}px`;
}

function closing(details: HTMLDetailsElement): boolean {
  return details.hasAttribute("data-closing");
}

/** A close on its way is called off. */
function stayOpen(details: HTMLDetailsElement): void {
  details.removeAttribute("data-closing");
}

/**
 * Closes `details` once its panel's exit animation ends, or at once where nothing animates
 * (reduced motion, or no animation support).
 */
function closeDetails(details: HTMLDetailsElement): void {
  if (!details.open || closing(details)) return;
  const panel = details.querySelector<HTMLElement>(":scope > .chat-popover-panel");
  details.setAttribute("data-closing", "");
  const animations =
    panel && typeof panel.getAnimations === "function"
      ? panel.getAnimations().filter((animation) => animation.playState !== "finished")
      : [];
  const finish = () => {
    if (!closing(details)) return;
    details.removeAttribute("data-closing");
    details.open = false;
  };
  if (!animations.length) {
    finish();
    return;
  }
  void Promise.allSettled(animations.map((animation) => animation.finished)).then(finish);
}

/** Opens a popover without its button, as a press on that would. */
export function openPopover(details: HTMLDetailsElement): void {
  stayOpen(details);
  if (!details.open) details.querySelector<HTMLElement>(":scope > summary")?.click();
}

/** Closes the enclosing popover, optionally returning focus after its selected item is hidden. */
export function closePopover(element: Element | null, restoreFocus = false): void {
  const details = element?.closest("details");
  if (details) {
    closeDetails(details);
    if (restoreFocus) details.querySelector("summary")?.focus();
  }
}
