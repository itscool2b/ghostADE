import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { Settings } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { commandKey } from "./Keys";

/**
 * The foot of the sidebar: the ghost, the notifications bell and one Settings button, with Update
 * before them while a newer Ghost is on offer and Remote access's light while it is on. Profiles,
 * agents and diagnostics live in Settings and the command palette.
 *
 * This is where the ghost lives. It blinks now and then, looks at a pointer that comes near, and is
 * glad for a moment when an agent finishes in a chat you are not looking at.
 */
export function SidebarFooter({
  onSettings,
  notifications,
  update,
  remote,
  ghostAway = false,
  finished = 0,
}: {
  readonly onSettings?: () => void;
  /** The Update pill (`AppUpdate`), which draws nothing while the app is current. */
  readonly update?: ReactNode;
  /** The notifications bell (`Notifications`), beside Settings. */
  readonly notifications?: ReactNode;
  /** Remote access's light (`RemoteLight`), which draws nothing while it is off. */
  readonly remote?: ReactNode;
  /**
   * The ghost is out with the tour: it left from here and draws itself until it is back, so its
   * place is kept and it is not drawn twice.
   */
  readonly ghostAway?: boolean;
  /** How many times an agent has finished out of sight since the app opened. */
  readonly finished?: number;
}) {
  const ghost = useRef<GhostHandle>(null);
  const seen = useRef(finished);
  useEffect(() => {
    if (finished > seen.current) ghost.current?.cheer();
    seen.current = finished;
  }, [finished]);
  // Home again: it is set down.
  const wasAway = useRef(ghostAway);
  useEffect(() => {
    if (wasAway.current && !ghostAway) ghost.current?.land();
    wasAway.current = ghostAway;
  }, [ghostAway]);
  return (
    <div
      className="chat-sidebar-footer"
      data-ghost-near=""
      data-ghost-away={ghostAway ? "" : undefined}
    >
      <span className="chat-sidebar-footer-logo">
        <Ghost ref={ghost} calm look="near" small />
      </span>
      <div className="chat-sidebar-footer-actions">
        {update}
        {remote}
        {notifications}
        {onSettings ? (
          <button
            type="button"
            className="g-button g-button-ghost g-button-icon g-button-28 chat-sidebar-settings"
            aria-label="Open settings"
            aria-keyshortcuts="Control+, Meta+,"
            data-tip={`Settings (${commandKey()} ,)`}
            data-testid="sidebar-settings"
            data-tour="settings"
            onClick={onSettings}
          >
            {/* Two more of the tour's stops stand here, for what is done in Settings: choosing
                Ghost's theme (the glyph's box) and linking an assistant (the glyph). */}
            <span data-tour="themes">
              <Settings size={16} aria-hidden="true" data-tour="assistants" />
            </span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
