import { Ghost, type GhostHandle, GhostLine, type GhostMood } from "@ghost/ui/graphite";
import { type RefObject, useEffect, useRef } from "react";
import "./drawn-ghost.css";

/** How long after it is set down it does its twirl, in ms. */
const SETTLED = 480;

/**
 * The ghost as it comes into being, on the start screen and as setup opens: its outline draws itself
 * in a hairline, its blue rises in it from the hem up, and it is let go of. From then on it is the
 * living ghost (`Ghost` in @ghost/ui), watching the pointer, and it twirls when it is poked.
 *
 * Under reduced motion it is simply there. A hidden window holds the drawing where it is.
 */
export function DrawnGhost({
  drawn,
  onDrawn,
  twirls = false,
  mood,
  ghost,
  className,
}: {
  /** It is whole. Until then it is drawing itself. */
  readonly drawn: boolean;
  /** The drawing is over. */
  readonly onDrawn: () => void;
  /** It does its twirl once it has been set down. */
  readonly twirls?: boolean;
  readonly mood?: GhostMood;
  readonly ghost: RefObject<GhostHandle | null>;
  readonly className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const first = useRef(!drawn);

  // Filled, it is let go of: a little give as it lands, and it is alive.
  useEffect(() => {
    if (!drawn || !first.current) return;
    first.current = false;
    ghost.current?.land();
    if (!twirls) return;
    const timer = setTimeout(() => void ghost.current?.twirl(), SETTLED);
    return () => clearTimeout(timer);
  }, [drawn, twirls, ghost]);

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const sync = () => node.toggleAttribute("data-hidden", document.hidden);
    let busy = false;
    const poke = () => {
      if (busy) return;
      busy = true;
      void Promise.resolve(ghost.current?.twirl()).then(() => {
        busy = false;
      });
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    node.addEventListener("pointerdown", poke);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      node.removeEventListener("pointerdown", poke);
    };
  }, [ghost]);

  return (
    <div
      ref={root}
      className={className ? `drawn-ghost ${className}` : "drawn-ghost"}
      data-drawing={drawn ? undefined : ""}
      onAnimationEnd={(event) => {
        if (event.animationName === "drawn-ghost-fill") onDrawn();
      }}
    >
      {drawn ? null : <GhostLine className="drawn-ghost-line" />}
      <Ghost ref={ghost} className="drawn-ghost-solid" mood={mood} look still={!drawn} />
    </div>
  );
}
