import { usePrefersReducedMotion } from "@ghost/ui";
import { AgentMark, swatch } from "@ghost/ui/graphite";
import { ArrowUp, FilePen, FolderOpen, LayoutDashboard, SquarePen } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useRef } from "react";
import type { ResolvedAppearance } from "../../lib/appearance";
import "./new-look.css";

/** Where the night comes from, in the drawn window's px: under the ghost that brings it. */
const NIGHT = { x: 292, y: -26 };

/**
 * The picture of Ghost's look at the head of the card that brings it: one field of the ghost's
 * blue, and the window rising out of its lower edge, in light. The ghost over the card
 * (WhatsNew.tsx) does its magic, and the night spreads through the window from where it stands, as
 * far as its middle: both looks at once. The line between them follows the pointer. Still, it is
 * that last picture. Decorative: the card's words say what is new.
 */
export function NewLookPicture({ turned }: { readonly turned: boolean }) {
  const reduced = usePrefersReducedMotion();
  const windows = useRef<HTMLDivElement>(null);
  const whole = turned || reduced;
  const follow = (event: ReactPointerEvent) => {
    const node = windows.current;
    if (!node || !whole || event.pointerType === "touch") return;
    const box = node.getBoundingClientRect();
    const reach = Math.hypot(event.clientX - box.left - NIGHT.x, event.clientY - box.top - NIGHT.y);
    node.style.setProperty("--night", `${Math.round(reach)}px`);
  };
  return (
    <div
      className="new-look"
      aria-hidden="true"
      onPointerMove={follow}
      onPointerLeave={() => windows.current?.style.removeProperty("--night")}
    >
      <div ref={windows} className="new-look-windows" data-turned={whole ? "" : undefined}>
        <DrawnWindow appearance="light" />
        <DrawnWindow appearance="dark" />
      </div>
    </div>
  );
}

/** A chat of the app, a step under its own sizes, in light or in dark whichever the page wears. */
function DrawnWindow({ appearance }: { readonly appearance: ResolvedAppearance }) {
  return (
    <span className="new-look-window" data-appearance={appearance} style={swatch(appearance)}>
      <span className="new-look-side">
        <span className="new-look-row">
          <SquarePen size={12} />
          New chat
        </span>
        <span className="new-look-row">
          <LayoutDashboard size={12} />
          Dashboard
        </span>
        <span className="new-look-row">
          <FolderOpen size={12} />
          storefront
        </span>
        <span className="new-look-row" data-chat="" data-on="">
          Checkout total
        </span>
        <span className="new-look-row" data-chat="">
          Search page
        </span>
      </span>
      <span className="new-look-pane">
        <span className="new-look-said">Why is the total a cent off?</span>
        <span className="new-look-answer">Each line was rounded before tax.</span>
        <span className="new-look-step">
          <FilePen size={12} />
          Edited <span>checkout.ts</span>
          <span data-part="add">+4</span>
          <span data-part="del">-2</span>
        </span>
        <span className="new-look-box">
          <AgentMark agent="claude-code" size={14} />
          Message Claude Code
          <span className="new-look-send">
            <ArrowUp size={12} strokeWidth={2.25} />
          </span>
        </span>
      </span>
    </span>
  );
}
