import { X } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { markEdges } from "../../lib/edges";
import { focusLeft } from "../../lib/focusReturn";
import { bringIntoView } from "../../lib/hooks";
import { Hold, useHeld } from "../whole";
import { DialogPlace } from "./dialogPlace";

/** The dialog widths (visual-language 4.6): sm 440, md 560, lg 760. */
export type ModalSize = "sm" | "md" | "lg";

/** The classes of every dialog in the app, for the few that manage their own `<dialog>`. */
export function dialogClassName(size: ModalSize, className = ""): string {
  return ["g-root", "g-dialog", size === "sm" ? "" : `g-dialog-${size}`, className]
    .filter(Boolean)
    .join(" ");
}

/** The person's last press was a key: what opens on it shows where the focus went. */
let byKey = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", () => (byKey = true), true);
  window.addEventListener("pointerdown", () => (byKey = false), true);
}

/**
 * Shows a modal dialog with focus on the control it opens for, marked `data-autofocus` (a form's
 * first field), and not on the close button, where the platform puts it as the first control in
 * the document. React's own `autoFocus` runs before the dialog is shown, so it cannot do this.
 *
 * A ring says where a key would press, so one shows only to somebody who uses keys: what a click
 * opened, or what came by itself (`byItself`), stands without one until a key is pressed.
 */
export function showDialog(node: HTMLDialogElement, byItself = false): void {
  const quiet = byItself || !byKey;
  node.toggleAttribute("data-quiet", quiet);
  // On WebKit a dialog that is reopened in the same tick can put focus back
  // on Close after .focus(). Give its native focus step the same destination.
  const first = node.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)");
  const set = first && !first.autofocus;
  if (set) first.autofocus = true;
  try {
    node.showModal();
  } finally {
    if (set) first.autofocus = false;
  }
  if (first && document.activeElement !== first) first.focus();
  if (quiet)
    window.addEventListener("keydown", () => node.removeAttribute("data-quiet"), {
      capture: true,
      once: true,
    });
}

/**
 * Where a dialog stands while it is open (dialogPlace.ts), once it is drawn. `stands` is the first
 * render's: it reads what it needs from refs.
 */
export function usePlace(
  dialog: RefObject<HTMLElement | null>,
  drawn = true,
  stands?: () => void,
): DialogPlace {
  const [place] = useState(() => new DialogPlace(dialog, stands));
  useLayoutEffect(() => {
    if (!drawn) return;
    place.settle();
    window.addEventListener("resize", place.settle);
    return () => window.removeEventListener("resize", place.settle);
  }, [place, drawn]);
  return place;
}

/**
 * The one dialog shell (visual-language 4.6, 6.19): Graphite's `.g-dialog` on a native modal
 * `<dialog>`, the title and a close button on the first line, the rest in its scrolling body.
 * Native focus containment and Escape handling; it portals outside the app root. It is drawn once
 * its first answers are there (whole.tsx), and holds its top while it is open (dialogPlace.ts).
 */
export function Modal({
  title,
  onClose,
  children,
  className = "",
  size = "sm",
  closeLabel = "Close",
  closeDisabled = false,
  scroll = "body",
  waits = false,
  byItself = false,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly className?: string;
  readonly size?: ModalSize;
  /** The close button's accessible name. */
  readonly closeLabel?: string;
  readonly closeDisabled?: boolean;
  /**
   * What scrolls when the dialog is taller than the window: its body, under the title (the
   * default), or a part the dialog lays out itself (the palette's list, a document's text), which
   * then takes the children as they are.
   */
  readonly scroll?: "body" | "own";
  /** What it opens with is still being read: it is not drawn yet, for a moment at most. */
  readonly waits?: boolean;
  /** Nobody asked for it: it came by itself (`showDialog`). */
  readonly byItself?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  const held = useHeld(!waits);
  // A dialog that lays out its own room (the palette, a plan) has its place from its style.
  const placed = scroll === "body";
  const place = usePlace(dialog, placed && !held.waits);
  useEffect(() => {
    const node = dialog.current;
    // The control it opened from gets focus back when it goes. A <dialog> closed in place does
    // this itself; one taken out of the page while open (React unmounts it before this cleanup)
    // leaves focus on nothing, and the keyboard would start again from the top of the window.
    const active = document.activeElement;
    const opener = active instanceof HTMLElement && active !== document.body ? active : null;
    if (node) {
      showDialog(node, byItself);
      if (placed) place.settle();
    }
    return () => {
      node?.close();
      const now = document.activeElement;
      const lost = now === null || now === document.body || (node?.contains(now) ?? false);
      if (!lost) return;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      // What it did took the control it opened from away: a chat's row, for one.
      else focusLeft();
    };
  }, [place, placed, byItself]);
  return createPortal(
    <dialog
      ref={dialog}
      className={dialogClassName(size, className)}
      data-waits={held.waits ? "" : undefined}
      aria-labelledby={label}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!closeDisabled) onClose();
      }}
    >
      <header className="g-dialog-header">
        <h2 id={label} className="g-dialog-title">
          {title}
        </h2>
        <DialogClose label={closeLabel} onClick={onClose} disabled={closeDisabled} />
      </header>
      <Hold.Provider value={held.hold}>
        {scroll === "body" ? <DialogBody onRows={place.changed}>{children}</DialogBody> : children}
      </Hold.Provider>
    </dialog>,
    document.body,
  );
}

/** A dialog body's action row, as Graphite holds it: the body's last row, or its form's. */
const FOOT =
  ":scope > :is(.g-dialog-actions, footer):last-child, :scope > :last-child > :is(.g-dialog-actions, footer):last-child";

/**
 * Everything in a dialog under its title (Graphite's `.g-dialog-body`): what scrolls when the
 * dialog is taller than the window, with its action row (its last row, or its form's) held at the
 * foot. It marks which of its edges has more of it behind, for the hairline there, and brings what
 * went wrong into view: in a small window it comes under the last row, out of sight of the press it
 * answers.
 */
export function DialogBody({
  children,
  onRows,
}: {
  readonly children: ReactNode;
  /** What it holds has changed size: the dialog finds its place (`usePlace`). */
  readonly onRows?: () => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = body.current;
    const dialog = node?.parentElement;
    if (!node || !dialog) return;
    const update = () => {
      // On its way to another height, it is measured where it arrives.
      if (dialog.hasAttribute("data-gliding")) return;
      markEdges(node, node.querySelector<HTMLElement>(FOOT));
    };
    // Its rows (a step, an error, a list that grows) and the window move its edges. Its own size
    // follows from those, and is not watched: the dialog changes it from here, before the frame.
    const sizes = new ResizeObserver(() => {
      onRows?.();
      update();
    });
    const watch = () => {
      sizes.disconnect();
      for (const row of node.children) sizes.observe(row);
    };
    const rows = new MutationObserver(() => {
      watch();
      update();
    });
    const arrived = new MutationObserver(update);
    const failed = new MutationObserver((changes) => {
      for (const { addedNodes } of changes)
        for (const added of addedNodes)
          if (added instanceof HTMLElement && added.matches('[role="alert"]')) bringIntoView(added);
    });
    watch();
    update();
    rows.observe(node, { childList: true });
    arrived.observe(dialog, { attributeFilter: ["data-gliding"] });
    failed.observe(node, { childList: true, subtree: true });
    window.addEventListener("resize", update);
    node.addEventListener("scroll", update, { passive: true });
    return () => {
      node.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      failed.disconnect();
      arrived.disconnect();
      rows.disconnect();
      sizes.disconnect();
    };
  }, [onRows]);
  return (
    <div ref={body} className="g-dialog-body">
      {children}
    </div>
  );
}

/** The dialog's close button: a 28px ghost icon button, the same in every dialog. */
export function DialogClose({
  label,
  onClick,
  disabled = false,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="g-button g-button-ghost g-button-icon g-button-28"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      <X size={16} aria-hidden="true" />
    </button>
  );
}
