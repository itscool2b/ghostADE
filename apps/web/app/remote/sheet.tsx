import { type ReactNode, useEffect, useId, useRef } from "react";

/** A sheet that rises from the bottom: a modal dialog, closed by Escape or a tap outside. */
export function Sheet({
  busy = false,
  onClose,
  children,
}: {
  readonly busy?: boolean;
  readonly onClose: () => void;
  readonly children: (titleId: string) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const closing = useRef({ busy, onClose });
  closing.current = { busy, onClose };
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    // A tap on the backdrop, outside the sheet. Escape closes it from the keyboard (onCancel).
    const tapped = (event: MouseEvent) => {
      if (event.target === node && !closing.current.busy) closing.current.onClose();
    };
    node?.addEventListener("click", tapped);
    return () => {
      node?.removeEventListener("click", tapped);
      node?.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="remote-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      {children(id)}
    </dialog>
  );
}
