import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { useRef } from "react";
import { useInView, useReducedMotion } from "../motion";

/** The shared mark already handles the pointer, visibility and reduced motion. */
export function HeroGhost() {
  const ghost = useRef<GhostHandle>(null);
  const reduced = useReducedMotion();
  const button = useRef<HTMLButtonElement>(null);
  const visible = useInView(button, { rootMargin: "300px" });
  return (
    <button
      type="button"
      className="hero-ghost"
      ref={button}
      disabled={reduced || !visible}
      aria-label="Make Ghost twirl"
      onClick={() => ghost.current?.twirl()}
    >
      <Ghost ref={ghost} look />
    </button>
  );
}
