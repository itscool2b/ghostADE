import { Ghost, type GhostHandle, type GhostMood } from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";
import { settle } from "./Thread";

/**
 * A ghost with a place of its own in a part of the page. In print, and where motion is not welcome,
 * it stands there. Awake, it pops up when the reader comes to the part and twirls away when they go
 * on, or while it is wanted elsewhere (`away`). Unlike the page's own ghost, which only passes
 * through (Thread), it can be told what it is up to there. Its box may reach further down than it
 * does: the middle of that is where the reader has to be for it.
 */
export function Sitter({
  className,
  mood,
  small,
  away = false,
}: {
  className: string;
  mood?: GhostMood;
  small?: boolean;
  away?: boolean;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const ghost = useRef<GhostHandle>(null);
  /** Whether the reader is at this part, and whether it is out all the same. */
  const here = useRef(false);
  const out = useRef(away);
  const reduced = useReducedMotion();
  useEffect(() => {
    const node = box.current;
    if (!node || reduced) return;
    const stop = settle(node, {
      ghost: () => (out.current ? null : ghost.current),
      enter: (there) => {
        here.current = true;
        if (!out.current && !there) return ghost.current?.appear();
      },
      leave: async () => {
        here.current = false;
        if (!out.current) await ghost.current?.vanish();
        // Half way through it may have been scrolled out of sight, where its time stands still.
        if (!here.current) void ghost.current?.vanish(true);
      },
      hide: () => void ghost.current?.vanish(true),
    });
    return () => {
      here.current = false;
      stop();
    };
  }, [reduced]);
  useEffect(() => {
    if (out.current === away) return;
    out.current = away;
    if (here.current) void (away ? ghost.current?.vanish() : ghost.current?.appear());
  }, [away]);
  return (
    <span className={`perch ${className}`} ref={box} data-perch="" data-own="" aria-hidden="true">
      <Ghost ref={ghost} mood={mood} small={small} look />
    </span>
  );
}
