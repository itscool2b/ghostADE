import { type ComponentProps, type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Sets every entrance in an element to its end: what is in it is there, and does not arrive. What
 * goes on for as long as it shows (a breathing mark) goes on.
 */
function atRest(element: Element): void {
  for (const animation of element.getAnimations({ subtree: true }))
    if (
      "animationName" in animation &&
      animation.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY
    )
      animation.finish();
}

/**
 * For a part of the page that stays mounted while something else has its place. A browser starts
 * every CSS entrance in it again the moment it has a box, as if all of it had just come; here they
 * are at their end before that first frame is painted. The first time it shows, they play.
 */
export function useComeBack(ref: RefObject<HTMLElement | null>, shown: boolean): void {
  const seen = useRef(false);
  const away = useRef(false);
  useLayoutEffect(() => {
    if (!shown) {
      away.current = seen.current;
      return;
    }
    if (away.current && ref.current) atRest(ref.current);
    away.current = false;
    seen.current = true;
  }, [ref, shown]);
}

/** Such a part: the chats behind Settings, a page of Settings behind another. */
export function Kept({
  away,
  list,
  ...props
}: Omit<ComponentProps<"div">, "ref" | "hidden"> & {
  readonly away: boolean;
  /** For who else needs its element: what makes room among its parts (MakeRoom). */
  readonly list?: RefObject<HTMLDivElement | null>;
}) {
  const own = useRef<HTMLDivElement>(null);
  const ref = list ?? own;
  useComeBack(ref, !away);
  return <div {...props} ref={ref} hidden={away} />;
}
