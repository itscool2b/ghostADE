import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { useRef } from "react";
import { useReducedMotion } from "../motion";

/** The shared mark already handles the pointer, visibility and reduced motion. */
export function HeroGhost() {
  const ghost = useRef<GhostHandle>(null);
  const reduced = useReducedMotion();
  return (
    <button
      type="button"
      className="hero-ghost"
      disabled={reduced}
      aria-label="Make Ghost twirl"
      onClick={() => ghost.current?.twirl()}
    >
      <Ghost ref={ghost} look />
    </button>
  );
}
