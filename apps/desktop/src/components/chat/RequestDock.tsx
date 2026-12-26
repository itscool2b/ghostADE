import { type ReactNode, type RefObject, useLayoutEffect } from "react";
import { markEdges } from "../../lib/edges";

/** What is left over the answers of a dock they fill half of: a title and the first lines. */
const ROOM = 120;

/**
 * Where a request waits, in the message box's place. It takes half the window at most and scrolls
 * inside, so its answers (`.chat-answers`) are held at its foot: a long command, or a change, never
 * pushes them out of sight. Answers that would leave no room to read it stand after the rest.
 */
export function RequestDock({
  dock,
  children,
}: {
  readonly dock: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
}) {
  useLayoutEffect(() => {
    const node = dock.current;
    if (!node) return;
    const update = () => {
      const answers = node.querySelector<HTMLElement>(".chat-answers");
      const height = node.clientHeight;
      const held = answers !== null && answers.offsetHeight <= Math.max(height / 2, height - ROOM);
      node.toggleAttribute("data-held", held);
      markEdges(node, held ? answers : null);
    };
    // A text that opens, a stored rest that comes, the next request and the window move its edges.
    const sizes = new ResizeObserver(update);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(node);
      for (const row of node.children) sizes.observe(row);
      update();
    };
    const rows = new MutationObserver(watch);
    watch();
    rows.observe(node, { childList: true });
    node.addEventListener("scroll", update, { passive: true });
    return () => {
      node.removeEventListener("scroll", update);
      rows.disconnect();
      sizes.disconnect();
    };
  }, [dock]);
  return (
    <section
      ref={dock}
      tabIndex={-1}
      className="chat-permission-dock"
      aria-label="Waiting for your response"
    >
      {children}
    </section>
  );
}
