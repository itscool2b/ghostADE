import { type ReactNode, useEffect, useRef, useState } from "react";
import { focusPickerChoice } from "./PickerChoices";

/**
 * A native disclosure with outside-click and Escape dismissal, retaining keyboard focus. `tip`
 * swaps the platform tooltip for Graphite's (4.6): a small surface-3 label that fades in after
 * 500ms of hover. `onOpenChange` lets a parent follow the open state.
 *
 * The panel grows out of its button as it opens and goes back toward it as it closes (motion.css);
 * focus moves at once, and with reduced motion it simply opens and closes.
 */
export function Popover({
  label,
  trigger,
  children,
  className = "",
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
  readonly shortcut?: string;
  /** The pill's name; `null` lets its own words name it, so what it shows is what it is called. */
  readonly triggerLabel?: string | null;
  readonly tip?: string;
  readonly onOpenChange?: (open: boolean) => void;
  /** The tour stop that flies to this control (`data-tour` on its pill). */
  readonly tour?: string;
}) {
  const root = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const details = root.current;
    if (!details) return;
    // The panel settles out instead of vanishing; a click while it does keeps it open.
    const click = (event: MouseEvent) => {
      const summary = details.querySelector(":scope > summary");
      if (!details.open || !(event.target instanceof Node) || !summary?.contains(event.target))
        return;
      event.preventDefault();
      if (closing(details)) stayOpen(details);
      else closeDetails(details);
    };
    details.addEventListener("click", click);
    return () => details.removeEventListener("click", click);
  }, []);
  useEffect(() => {
    if (!shortcut) return;
    const toggle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key !== shortcut)
        return;
      if (document.querySelector("dialog[open]")) return;
      const element = root.current;
      if (!element || element.closest("[hidden]")) return;
      event.preventDefault();
      if (element.open && !closing(element)) {
        closeDetails(element);
        element.querySelector("summary")?.focus();
      } else {
        stayOpen(element);
        element.open = true;
        focusPickerChoice(element);
      }
    };
    document.addEventListener("keydown", toggle);
    return () => document.removeEventListener("keydown", toggle);
  }, [shortcut]);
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
      onToggle={(event) => {
        if (event.currentTarget.open) placeByButton(event.currentTarget);
        setOpen(event.currentTarget.open);
        onOpenChange?.(event.currentTarget.open);
      }}
    >
      <summary
        aria-label={triggerLabel === null ? undefined : (triggerLabel ?? label)}
        title={tip ? undefined : label}
        data-tip={tip}
        aria-keyshortcuts={shortcut ? `Control+${shortcut} Meta+${shortcut}` : undefined}
        data-tour={tour}
      >
        {trigger}
      </summary>
      <section className="chat-popover-panel" aria-label={label}>
        {children}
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

/** Closes the enclosing popover, optionally returning focus after its selected item is hidden. */
export function closePopover(element: Element | null, restoreFocus = false): void {
  const details = element?.closest("details");
  if (details) {
    closeDetails(details);
    if (restoreFocus) details.querySelector("summary")?.focus();
  }
}
