import { Ghost, type GhostHandle, GhostLine } from "@ghost/ui/graphite";
import { useEffect, useRef, useState } from "react";
import "./launch-art.css";

/** Whether the ghost has drawn itself since the app opened. It does so once. */
let drawn = false;

/**
 * The start screen (owner, 26 November 2026: "it should just be our logo in a really sexy way"):
 * the ghost alone in the pane. Once per launch its outline draws itself in a hairline, it fills with
 * its blue from the hem up and is set down; from then on it floats, blinks and watches the pointer.
 * New chat, a project's New chat and Ctrl+N open the composer as before, and the ghost flies up into
 * New chat's own (flyGhost in ChatsScreen.tsx).
 *
 * It is the shared ghost (`Ghost` in @ghost/ui), its eyes cut through to the pane, so it is right in
 * every theme and both appearances. Under reduced motion it is simply there.
 */
export function LaunchArt() {
  const root = useRef<HTMLDivElement>(null);
  const ghost = useRef<GhostHandle>(null);
  const [whole, setWhole] = useState(drawn);

  // Filled, it is let go of: a little give as it lands, and it is alive.
  useEffect(() => {
    if (!whole || drawn) return;
    drawn = true;
    ghost.current?.land();
  }, [whole]);

  // A hidden window holds the drawing where it is.
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const sync = () => node.toggleAttribute("data-hidden", document.hidden);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  return (
    <div
      ref={root}
      className="launch-art"
      data-testid="launch-art"
      data-whole={whole ? "" : undefined}
      role="img"
      aria-label="Ghost"
    >
      <div
        className="launch-art-ghost"
        onAnimationEnd={(event) => {
          if (event.animationName === "launch-art-fill") setWhole(true);
        }}
      >
        {whole ? null : <GhostLine className="launch-art-line" />}
        <Ghost ref={ghost} className="launch-art-solid" look still={!whole} />
      </div>
    </div>
  );
}
