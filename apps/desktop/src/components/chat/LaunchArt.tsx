import type { GhostHandle } from "@ghost/ui/graphite";
import { useRef, useState } from "react";
import { ghostIsOnItsWay } from "../../lib/tour/handover";
import { DrawnGhost } from "../DrawnGhost";
import "./launch-art.css";

/** Whether the ghost has drawn itself since the app opened. It does so once. */
let drawn = false;

/**
 * The start screen (owner, 26 November 2026: "it should just be our logo in a really sexy way"):
 * the ghost alone in the pane. Once per launch it draws itself, is set down and twirls; from then on
 * it floats, blinks and watches the pointer (DrawnGhost.tsx). New chat, a project's New chat and
 * Ctrl+N open the composer as before, and the ghost flies up into New chat's own (flyGhost in
 * ChatsScreen.tsx). Straight after setup it waits until setup's own ghost has gone home.
 *
 * Its eyes are cut through to the pane, so it is right in every theme and both appearances.
 */
export function LaunchArt({
  quiet = false,
}: {
  /** The tour's ghost is out: one twirls at a time. */
  readonly quiet?: boolean;
}) {
  const ghost = useRef<GhostHandle>(null);
  const [whole, setWhole] = useState(drawn);
  const [after] = useState(ghostIsOnItsWay);
  return (
    <div
      className="launch-art"
      data-testid="launch-art"
      data-after={after ? "" : undefined}
      role="img"
      aria-label="Ghost"
    >
      <DrawnGhost
        className="launch-art-ghost"
        ghost={ghost}
        drawn={whole}
        twirls={!quiet}
        onDrawn={() => {
          drawn = true;
          setWhole(true);
        }}
      />
    </div>
  );
}
