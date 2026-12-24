import { Keycap, Meter } from "@ghost/ui/graphite";
import { X } from "lucide-react";
import { type Ref, useEffect, useId, useRef } from "react";
import type { AppearancePreference } from "../../bindings";
import { OVER_BROWSER } from "../../lib/browserOcclusion";
import type { SetupApi } from "../../lib/setup";
import type { TourStop, TourTry } from "../../lib/tour/stops";
import { commandKey } from "../chat/Keys";
import { usePreferences } from "../settings/preferences";
import { SCENES, ScenePlayer } from "./scenes";
import type { Far } from "./tries";

/** A stop as its card shows it. */
export interface StopView {
  readonly stop: TourStop;
  /** The name its control was found by (`data-tour`). */
  readonly target: string;
  readonly position: number;
  readonly total: number;
  /** How much of the way the card before this one said was walked, from 0 to 1. */
  readonly from: number;
  /** How far you are with what it asks, or null where it asks nothing. */
  readonly far: Far | null;
}

/**
 * One stop: its scene, the seam that says how far along the tour is, what the control is, what to
 * try on it, and the way back and on. The stage places it (stage.ts), and it comes in from the
 * ghost's side once the ghost is nearly there.
 */
export function StopCard({
  ref,
  view,
  current,
  placed,
  leaving,
  last,
  setup,
  onBack,
  onNext,
  onEnd,
}: {
  readonly ref?: Ref<HTMLElement>;
  readonly view: StopView;
  /** The tour is at this stop, and neither past it nor before it. */
  readonly current: boolean;
  /** It stands where it belongs. Until then it is only measured. */
  readonly placed: boolean;
  /** The tour has gone on from it: it is on its way out and answers to nothing. */
  readonly leaving: boolean;
  /** What its last card's button says. */
  readonly last: string;
  readonly setup: SetupApi;
  readonly onBack: () => void;
  readonly onNext: () => void;
  readonly onEnd: () => void;
}) {
  const id = useId();
  const { stop, position, total, from, far } = view;
  const scene = SCENES[stop.id];
  return (
    <section
      ref={ref}
      className="tour-card tour-stop"
      role="dialog"
      aria-modal="false"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      data-testid={current ? "tour-card" : undefined}
      data-stop={stop.id}
      data-target={view.target}
      data-placed={placed ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
      inert={leaving || !placed}
      // Over a browser page only where it can be seen (lib/browserOcclusion.ts).
      {...(placed ? { [OVER_BROWSER]: "" } : {})}
    >
      {scene ? <ScenePlayer scene={scene} playing={placed && !leaving} /> : null}
      <Meter share={placed ? position / total : from} className="tour-seam" />
      <progress className="sr-only" value={position} max={total} aria-label="Tour progress" />
      <div className="tour-words">
        <div className="tour-head">
          <h2
            id={`${id}-title`}
            tabIndex={-1}
            className="tour-title"
            aria-describedby={`${id}-body ${id}-step ${id}-count`}
          >
            {stop.title}
          </h2>
          <button
            type="button"
            className="g-button g-button-ghost g-button-icon g-button-24"
            aria-label="End tour"
            title="End tour (Esc)"
            onClick={onEnd}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        <p id={`${id}-body`} className="tour-body">
          {stop.body}
        </p>
        {stop.try && far ? <Step id={`${id}-step`} step={stop.try} far={far} /> : null}
        {stop.id === "themes" ? <Appearance setup={setup} /> : null}
        <div className="tour-foot">
          <span id={`${id}-count`} className="tour-count">
            {position} of {total}
          </span>
          <button
            type="button"
            className="g-button g-button-ghost g-button-28"
            disabled={position <= 1}
            onClick={onBack}
          >
            Back
          </button>
          <button
            type="button"
            className="g-button g-button-primary g-button-28"
            data-testid={current ? "tour-next" : undefined}
            onClick={onNext}
          >
            {position === total ? last : "Next"}
          </button>
        </div>
      </div>
    </section>
  );
}

/** What you do here, on the real control. Its circle ticks itself once it is done. */
function Step({
  id,
  step,
  far,
}: {
  readonly id: string;
  readonly step: TourTry;
  readonly far: Far;
}) {
  const words = far === "todo" ? step.ask : (step.next ?? step.ask);
  return (
    <p id={id} className="tour-step" data-done={far === "done" ? "" : undefined} role="status">
      <svg className="tour-tick" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <circle cx="8" cy="8" r="7" />
        <path d="M5 8.3 7.2 10.5 11.2 5.8" pathLength={1} />
      </svg>
      <span key={words} className="tour-ask">
        <Keyed words={words} />
      </span>
      {far === "done" ? <span className="sr-only">Done.</span> : null}
    </p>
  );
}

/** The keys a step may name, as they are drawn and as they are said. */
const KEYS: Readonly<Record<string, () => readonly [shown: string, said?: string]>> = {
  mod: () => (commandKey() === "⌘" ? ["⌘"] : ["Ctrl", "Control"]),
  Enter: () => ["↵"],
  Esc: () => ["Esc", "Escape"],
};

/** Words in which `[Esc]` is a key. */
function Keyed({ words }: { readonly words: string }) {
  return words.split(/\[(.+?)\]/).map((part, i) => {
    if (i % 2 === 0) return part;
    const [shown, said] = KEYS[part]?.() ?? [part];
    return (
      <Keycap key={part} label={said}>
        {shown}
      </Keycap>
    );
  });
}

const APPEARANCES: readonly (readonly [AppearancePreference, string])[] = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/** Settings' own choice of appearance, on the card that is about it: it applies at once. */
function Appearance({ setup }: { readonly setup: SetupApi }) {
  const name = useId();
  const { saved, shown, error, change, reload } = usePreferences(setup);
  // Another view may have saved something in the meantime, and then a choice is refused: it is
  // read again and made once more.
  const wanted = useRef<AppearancePreference | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once for each answer.
  useEffect(() => {
    if (error) {
      reload();
      return;
    }
    const value = wanted.current;
    if (!saved || value === null) return;
    wanted.current = null;
    if (saved.preferences.appearance !== value) change({ type: "appearance", value });
  }, [saved, error]);
  return (
    <fieldset className="g-segmented tour-appearance" disabled={!shown}>
      <legend className="sr-only">Appearance</legend>
      {APPEARANCES.map(([value, words]) => (
        <label key={value} className="g-segment">
          <input
            type="radio"
            name={name}
            value={value}
            checked={shown?.appearance === value}
            onChange={() => {
              wanted.current = value;
              change({ type: "appearance", value });
            }}
          />
          {words}
        </label>
      ))}
    </fieldset>
  );
}
