import { PixelLoader, StatusDot } from "@ghost/ui/graphite";
import { Check } from "lucide-react";

/**
 * Beside a lane's title, what the lane is about (the Dashboard's board and Software Factory's): the
 * working loader while agents work there, a dot in the theme's mark while something wants the
 * person, a quiet dot for what waits, or a check for what is done.
 */
export function LaneMark({
  kind,
  busy,
}: {
  readonly kind: "waits" | "works" | "wants" | "done";
  /** The lane holds something: an empty one stays quiet. */
  readonly busy: boolean;
}) {
  return (
    <span className="dashboard-lane-mark" data-busy={busy ? "" : undefined} aria-hidden="true">
      {kind === "done" ? (
        <Check size={14} />
      ) : kind === "works" && busy ? (
        <PixelLoader size={12} tempo="tool" />
      ) : (
        <StatusDot tone={kind === "wants" && busy ? "volt" : busy ? "neutral" : "off"} size={8} />
      )}
    </span>
  );
}
