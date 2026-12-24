import { usePrefersReducedMotion } from "@ghost/ui";
import { AgentMark, BASE_THEME_NAME, swatch, THEMES } from "@ghost/ui/graphite";
import { ArrowUp, FilePen, FolderOpen, Search, SquarePen } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ThemePreference } from "../../bindings";
import { DEFAULT_THEME, getThemePreference, subscribeTheme } from "../../lib/appearance";
import { type SetupApi, saveChange, setupApi } from "../../lib/setup";
import "./new-look.css";

/** Where the night comes from, in the drawn window's px: under the ghost that brings it. */
const NIGHT = { x: 292, y: -26 };

/**
 * The picture of Ghost's look at the head of the card that brings it, the website's opening in
 * small: one field of the ghost's blue, and the window rising out of its lower edge, in light. The
 * ghost over the card (WhatsNew.tsx) does its magic, and the night spreads through the window from
 * where it stands, as far as its middle: both looks at once. The line between them follows the
 * pointer. Still, it is that last picture. Decorative: the card's words say what is new.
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

/** A chat of the app, a step under its own sizes, in Ghost's own colours whatever the page wears. */
function DrawnWindow({ appearance }: { readonly appearance: "light" | "dark" }) {
  return (
    <span
      className="new-look-window"
      data-appearance={appearance}
      style={swatch(DEFAULT_THEME, appearance)}
    >
      <span className="new-look-side">
        <span className="new-look-create">
          <SquarePen size={12} />
          New chat
        </span>
        <span className="new-look-row">
          <Search size={12} />
          Search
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

const nameOf = (theme: ThemePreference): string =>
  THEMES.find(({ id }) => id === theme)?.name ?? BASE_THEME_NAME;

/**
 * Ghost's look, one press away for someone on another theme, and one press back. A profile that an
 * update moved to it, off the theme that was the default before, is told so and may go back. Light
 * or dark stays as it is, and whoever wears Ghost already is asked nothing.
 */
export function LookOffer({
  movedFrom,
  api = setupApi,
  onWorn,
}: {
  readonly movedFrom: ThemePreference | null;
  readonly api?: Pick<SetupApi, "snapshot" | "apply">;
  /** Ghost's look was chosen here, and the window wears it. */
  readonly onWorn?: () => void;
}) {
  const theme = useSyncExternalStore(subscribeTheme, getThemePreference, () => DEFAULT_THEME);
  // The other theme of the two is the one that was on before Ghost's look, however often it is asked.
  const [other] = useState(() => movedFrom ?? (theme === DEFAULT_THEME ? null : theme));
  const [saved, setSaved] = useState<"no" | "saving" | "yes" | "failed">("no");
  if (other === null) return null;
  const worn = theme === DEFAULT_THEME;
  const choose = async () => {
    if (saved === "saving") return;
    setSaved("saving");
    try {
      await saveChange(api, { type: "theme", value: worn ? other : DEFAULT_THEME });
      setSaved("yes");
      if (!worn) onWorn?.();
    } catch (error) {
      console.error("Ghost: could not save the theme", error);
      setSaved("failed");
    }
  };
  const chosen = saved === "yes" || saved === "saving";
  const name = worn
    ? chosen
      ? "You're on the new look."
      : "Your theme moved to the new look."
    : chosen
      ? `You're back on ${nameOf(other)}.`
      : "Ghost has a new look.";
  const line = chosen
    ? "Every theme is in Settings, under Appearance."
    : worn
      ? `${nameOf(other)} was the default until now.`
      : `You're on ${nameOf(other)}. Light or dark stays as it is.`;
  return (
    <div className="whats-new-look" data-testid="whats-new-look">
      <p aria-live="polite">
        <span className="whats-new-look-name">{name}</span>
        {saved === "failed" ? (
          <span className="ui-error" role="alert">
            It could not be saved. Try again, or choose a theme in Settings.
          </span>
        ) : (
          <span>{line}</span>
        )}
      </p>
      <button
        type="button"
        className="g-button"
        data-testid="whats-new-look-choose"
        onClick={() => void choose()}
      >
        {worn ? `Put ${nameOf(other)} back` : "Use the new look"}
      </button>
    </div>
  );
}
