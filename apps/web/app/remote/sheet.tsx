import { type ReactNode, useCallback, useEffect, useId, useRef } from "react";
import { useLayer } from "./back";

/**
 * A sheet that rises from the bottom: a modal dialog, closed by Escape, Back or a tap outside. What
 * closes it from inside (Cancel, Done) calls the `leave` it is given, so the sheet goes back down
 * before it is gone; `onClose` alone takes it away at once.
 */
export function Sheet({
  busy = false,
  onClose,
  children,
}: {
  readonly busy?: boolean;
  readonly onClose: () => void;
  readonly children: (titleId: string, leave: () => void) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const closing = useRef({ busy, onClose });
  closing.current = { busy, onClose };
  /** Whether it goes. A busy one stays. */
  const leave = useCallback(() => {
    const node = dialog.current;
    if (!node || closing.current.busy) return false;
    if (node.dataset.closing !== undefined) return true;
    node.dataset.closing = "";
    // The way down is the stylesheet's (remote.css); without motion there is none to wait for.
    const moving = node.getAnimations?.().map((motion) => motion.finished) ?? [];
    void Promise.allSettled(moving).then(() => {
      // Closed while it is still on the page, so the focus goes back to what opened it.
      dialog.current?.close();
      closing.current.onClose();
    });
    return true;
  }, []);
  useLayer(true, leave);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    // The sheet itself is what opened, so a reader hears its name, and no field takes the keyboard
    // (or a ring) before it is wanted. Tab goes on to the first one.
    node?.focus({ preventScroll: true });
    // A tap on the backdrop, outside the sheet. Escape closes it from the keyboard (onCancel).
    const tapped = (event: MouseEvent) => {
      if (event.target === node) leave();
    };
    node?.addEventListener("click", tapped);
    return () => {
      node?.removeEventListener("click", tapped);
      node?.close();
    };
  }, [leave]);
  useEffect(() => {
    // A keyboard that comes up makes the sheet shorter (remote.css): the field it types into stays
    // in sight. Zoomed in with two fingers, the reader chose what they see.
    const area = window.visualViewport;
    const reveal = () => {
      const field = document.activeElement;
      if (area && area.scale <= 1.01 && field !== dialog.current && dialog.current?.contains(field))
        field?.scrollIntoView({ block: "nearest" });
    };
    area?.addEventListener("resize", reveal);
    return () => area?.removeEventListener("resize", reveal);
  }, []);
  return (
    <dialog
      ref={dialog}
      className="remote-dialog"
      tabIndex={-1}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        leave();
      }}
    >
      {children(id, leave)}
    </dialog>
  );
}
