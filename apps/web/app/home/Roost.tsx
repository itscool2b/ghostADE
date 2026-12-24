import { Ghost, type GhostHandle, ghostFlier, poseIn } from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";

/** How a flight goes: hardly bowed, as there are words over most of the places it keeps to. */
const FLIGHT = { bow: 34, longest: 1250 };

/**
 * The ghost among a few things on a page: it sits on the one it is told to (`on`, a place among the
 * perches of the element this stands in) and flies over when that is another. Until it is awake,
 * and where motion is not welcome, the ghost printed on that perch stands there instead; the page
 * leaves the others empty. Whenever `glad` goes up, something went well, and it twirls.
 */
export function Roost({ on, glad = 0 }: { on: number; glad?: number }) {
  const layer = useRef<HTMLDivElement>(null);
  const live = useRef<GhostHandle>(null);
  const place = useRef(on);
  const go = useRef<() => void>(undefined);
  const reduced = useReducedMotion();
  useEffect(() => {
    const air = layer.current;
    const body = air?.firstElementChild;
    const box = air?.parentElement;
    if (!(body instanceof HTMLElement) || !box || reduced) return;
    if (typeof ResizeObserver === "undefined") return;
    const perches = Array.from(box.querySelectorAll<HTMLElement>("[data-perch]"));
    if (!perches.length) return;
    const ghost = ghostFlier(
      body,
      () => live.current,
      () => box.clientWidth,
    );
    const perched = () => {
      const perch = perches[place.current];
      return perch ? poseIn(box, perch) : ghost.now;
    };
    const resized = new ResizeObserver(() => {
      if (!ghost.flying) ghost.stand(perched());
    });
    // It starts on the first, where it was printed, and goes to the one it is for from there.
    const own = place.current;
    place.current = 0;
    ghost.stand(perched());
    box.setAttribute("data-thread", "");
    resized.observe(box);
    go.current = () => void ghost.fly(perched, FLIGHT);
    if (own) {
      place.current = own;
      go.current();
    }
    return () => {
      go.current = undefined;
      ghost.halt();
      resized.disconnect();
      box.removeAttribute("data-thread");
    };
  }, [reduced]);
  useEffect(() => {
    if (place.current === on) return;
    place.current = on;
    go.current?.();
  }, [on]);
  useEffect(() => {
    if (glad) void live.current?.twirl();
  }, [glad]);
  return (
    <div className="thread" ref={layer} aria-hidden="true">
      <span className="thread-ghost">
        <Ghost ref={live} look />
      </span>
    </div>
  );
}
