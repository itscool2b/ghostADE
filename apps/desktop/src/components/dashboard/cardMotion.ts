import { springs } from "@ghost/ui";

/**
 * How a board's card moves (the Dashboard's and Software Factory's): it arrives in its lane, rising
 * into place as the lane makes room, and leaves its old lane by fading while the cards below close
 * up. It never crosses the board over the others. Reduced motion places it at once.
 */
export function cardMotion(reduced: boolean) {
  if (reduced) return {};
  return {
    layout: "position" as const,
    initial: { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, transition: { duration: 0.12, ease: "easeOut" as const } },
    transition: springs.smooth,
  };
}
