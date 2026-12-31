import {
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ConfigValue } from "../../bindings";
import { isSpeedKey, otherSpeed, type SpeedView, speedLine } from "../../lib/speed";
import { isMac } from "../terminalKeys";
import { PickerChoices } from "./PickerChoices";
import { closePopover, Popover, type PopoverKeys } from "./Popover";
import "./speed.css";

/** Lucide's bolt, so it stands among the other icons as one of them. */
const BOLT =
  "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z";

/** How long the bolt is on its way on (speed.css): then it stands still. */
const TURN_MS = 420;

/** Speed's keys, as a popover takes them and as they are named. */
const KEYS: PopoverKeys = {
  are: isSpeedKey,
  names: "Control+Shift+. Meta+Shift+.",
};

export const speedKeys = (mac = isMac()): string => (mac ? "⌘ Shift ." : "Ctrl Shift .");

/**
 * The bolt: an outline at the ordinary speed, filled with ink at a faster one. On its way on it
 * draws itself once and fills from its foot up while two short strokes leave it at its side
 * (`turning`); then it stands still. Decorative: the words beside it, or its control's name, say it.
 */
export function Bolt({
  size = 16,
  filled = false,
  turning = false,
}: {
  readonly size?: number;
  readonly filled?: boolean;
  readonly turning?: boolean;
}) {
  return (
    <span
      className="speed-bolt"
      data-filled={filled ? "" : undefined}
      data-turning={turning ? "" : undefined}
      style={{ "--bolt": `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <path className="speed-bolt-line" d={BOLT} pathLength={1} />
        {turning ? <path className="speed-bolt-wind" d="M7 6.5H3.5M8 17.5H4.5" /> : null}
      </svg>
      <span className="speed-bolt-ink">
        <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
          <path d={BOLT} />
        </svg>
      </span>
    </span>
  );
}

/** What a turn that ran faster than the ordinary speed says of itself: a small bolt and its name. */
export function SpeedMark({ speed }: { readonly speed: string }) {
  return (
    <span className="speed-mark" data-testid="speed-mark" title={`Speed: ${speed}`}>
      <Bolt size={12} filled />
      {speed}
    </span>
  );
}

/**
 * Whether the bolt is on its way on: for a moment after the speed became a faster one, while the
 * same speeds were shown (`scope` and the option). A chat that opens with it on shows it standing.
 */
function useTurning(view: SpeedView | null, scope: string): boolean {
  const of = view ? `${scope}/${view.option.id}` : null;
  const fast = view?.fast ?? false;
  const [shown, setShown] = useState({ of, fast, turning: false });
  // In the render that shows it on, so it is never seen filled first.
  if (shown.of !== of || shown.fast !== fast)
    setShown({ of, fast, turning: shown.of === of && fast });
  useEffect(() => {
    if (!shown.turning) return;
    const settle = window.setTimeout(
      () => setShown((now) => (now.turning ? { ...now, turning: false } : now)),
      TURN_MS,
    );
    return () => window.clearTimeout(settle);
  }, [shown]);
  return shown.turning;
}

/**
 * The bolt beside the model: how fast the agent answers, and one press to change it. It is there
 * only where the chosen model has more than one speed.
 *
 * With two speeds a press sets the other one. With more it opens them, each with its line. Where
 * the faster one cannot be had, a press opens the reason. One that is chosen and rests (its own
 * limit was reached) is a grey bolt, and a press goes back to the ordinary speed.
 */
export function SpeedButton({
  view,
  enabled,
  onSet,
  scope = "",
  keys = true,
}: {
  readonly view: SpeedView | null;
  readonly enabled: boolean;
  readonly onSet: (optionId: string, value: ConfigValue) => void;
  /** Whose speeds these are, where one bolt shows them for several agents in turn (New chat). */
  readonly scope?: string;
  /** Whether its keys work here: not on a second bolt for the same chat. */
  readonly keys?: boolean;
}) {
  const turning = useTurning(view, scope);
  const other = view ? otherSpeed(view) : null;
  const held = view !== null && view.unavailable !== null && !view.fast;
  const presses = view !== null && other !== null && !held;
  const root = useRef<HTMLSpanElement | null>(null);
  /** The keyboard is on it. */
  const within = useRef(false);
  const hold = useCallback((element: HTMLSpanElement | null) => {
    root.current = element;
    if (!element) return;
    const note = (event: FocusEvent) => {
      within.current = event.type === "focusin";
    };
    element.addEventListener("focusin", note);
    element.addEventListener("focusout", note);
    return () => {
      root.current = null;
      element.removeEventListener("focusin", note);
      element.removeEventListener("focusout", note);
    };
  }, []);
  const press = useRef<(() => void) | null>(null);
  press.current = presses && enabled ? () => onSet(view.option.id, other.value) : null;
  useEffect(() => {
    if (!keys || !presses) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isSpeedKey(event)) return;
      if (
        document.querySelector("dialog[open]") ||
        root.current?.closest('[hidden], [data-focused="false"]')
      )
        return;
      event.preventDefault();
      if (!event.repeat) press.current?.();
    };
    // Before the model's own keys, which some boards type with the same press.
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [keys, presses]);
  // A press can turn the button into one that opens something, or back. It keeps the keyboard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: What it is now is what takes the old one out.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (within.current && (active === null || active === document.body))
      root.current?.querySelector<HTMLElement>("button, summary")?.focus();
  }, [presses]);
  if (!view) return null;
  const rests = view.unavailable !== null && view.fast;
  const name = `Speed: ${view.chosen.name}${rests ? ", paused" : ""}`;
  const line = speedLine(view);
  const tip = `${name}${keys ? ` (${speedKeys()})` : ""}${line ? `\n${line}` : ""}`;
  const bolt = <Bolt filled={view.fast} turning={turning} />;
  return (
    <span
      ref={hold}
      className="chat-speed"
      data-testid="speed"
      data-tour="speed"
      data-test-speed={view.chosen.key}
      data-test-saving={String(view.saving !== null)}
      data-fast={view.fast ? "" : undefined}
      data-rests={rests ? "" : undefined}
    >
      {presses ? (
        <button
          type="button"
          className="chat-composer-attach chat-speed-button"
          data-tip={tip}
          aria-label={name}
          aria-pressed={view.fast}
          aria-description={line ?? undefined}
          aria-keyshortcuts={keys ? KEYS.names : undefined}
          aria-busy={view.saving !== null || undefined}
          disabled={!enabled}
          onClick={() => press.current?.()}
        >
          {bolt}
        </button>
      ) : (
        <Popover
          label="Speed"
          triggerLabel={name}
          tip={tip}
          shortcut={keys ? KEYS : undefined}
          className="chat-speed-popover"
          trigger={bolt}
        >
          {view.choices.length > 2 ? (
            <PickerChoices
              label="Speed"
              choices={view.choices.map((choice) => ({
                value: choice.key,
                name: choice.name,
                description: choice.description,
              }))}
              value={view.chosen.key}
              busy={view.saving?.key ?? null}
              enabled={enabled}
              held={(key) => heldSpeed(view, key)}
              onChoose={(key) => {
                const chosen = view.choices.find((choice) => choice.key === key);
                if (!chosen) return;
                closePopover(root.current?.querySelector("summary") ?? null, true);
                if (chosen !== view.chosen) onSet(view.option.id, chosen.value);
              }}
            />
          ) : (
            <strong className="chat-speed-held">Fast is not available</strong>
          )}
          {line ? <p className="chat-speed-line">{line}</p> : null}
        </Popover>
      )}
    </span>
  );
}

/** A faster speed that cannot be had now, unless the chat is set to it. */
function heldSpeed(view: SpeedView, key: string): boolean {
  if (view.unavailable === null || view.chosen.key === key) return false;
  return view.choices.some((choice) => choice.key === key && choice.faster);
}

/**
 * The speeds in the model's menu, after Thinking: side by side, and under them in one line what the
 * faster one costs, or why it cannot be had.
 */
export function SpeedRow({
  view,
  enabled,
  onSet,
}: {
  readonly view: SpeedView | null;
  readonly enabled: boolean;
  readonly onSet: (optionId: string, value: ConfigValue) => void;
}) {
  const id = useId();
  if (!view) return null;
  const line = speedLine(view);
  return (
    <section className="chat-picker-speed" data-picker-part="speed" aria-labelledby={`${id}-speed`}>
      <h3 id={`${id}-speed`}>Speed</h3>
      <div
        className="ui-field"
        data-testid="picker-option"
        data-test-option-id={view.option.id}
        data-test-saving={String(view.saving !== null)}
        data-test-value={view.chosen.key}
        data-layout="segments"
      >
        {view.saving ? <span className="sr-only">Speed (saving…)</span> : null}
        <PickerChoices
          label="Speed"
          segments
          choices={view.choices.map((choice) => ({
            value: choice.key,
            name: choice.name,
            description: choice.description,
          }))}
          value={view.chosen.key}
          busy={view.saving?.key ?? null}
          enabled={enabled}
          held={(key) => heldSpeed(view, key)}
          describedBy={line ? `${id}-line` : undefined}
          onChoose={(key) => {
            const chosen = view.choices.find((choice) => choice.key === key);
            if (chosen && chosen !== view.chosen) onSet(view.option.id, chosen.value);
          }}
        />
        {line ? (
          <p
            id={`${id}-line`}
            className="chat-picker-line"
            data-testid="picker-speed-line"
            data-test-unavailable={String(view.unavailable !== null)}
          >
            {line}
          </p>
        ) : null}
      </div>
    </section>
  );
}
