import { Ghost } from "@ghost/ui/graphite";
import { type CSSProperties, memo, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "../motion";
import { after, type FeatureKey, KEYS, neighbor } from "./ecosystem";
import { FeatureMark } from "./FeatureMark";
import { Glyph } from "./Glyph";

// Share the physical edges across the whole keyboard. The top, bevel and two
// side faces have separate inks so a raised key still reads on white.
function KeyFaces() {
  return (
    <svg width="0" height="0" className="sprite" aria-hidden="true" focusable="false">
      <defs>
        <path
          id="key-face"
          d="M43 4 Q50 0 57 4 L94 24.5 Q101 28.5 94 32.5 L57 53 Q50 57 43 53 L6 32.5 Q-1 28.5 6 24.5Z"
        />
        <g id="key-housing" strokeLinejoin="round">
          <use href="#key-face" y="17" fill="var(--s-rim)" stroke="var(--s-rim)" strokeWidth="2" />
          <path
            d="M2.5 28.5 V40 Q2.5 44 6 46 L43 66.5 Q50 70.5 57 66.5 L94 46 Q97.5 44 97.5 40 V28.5Z"
            fill="var(--key-wall)"
          />
          <path
            d="M50 38V68.5 Q53 68.5 57 66.5 L94 46 Q97.5 44 97.5 40 V28.5Z"
            fill="var(--key-side)"
          />
          <path
            d="M2.5 28.5 V40 Q2.5 44 6 46 L43 66.5 Q50 70.5 57 66.5 L94 46 Q97.5 44 97.5 40 V28.5"
            stroke="var(--key-edge)"
            fill="none"
          />
          <use href="#key-face" y="2.1" fill="var(--key-wall)" />
          <use href="#key-face" fill="var(--key-face)" stroke="var(--key-edge)" strokeWidth="1.1" />
        </g>
      </defs>
    </svg>
  );
}

function Shell() {
  return (
    <svg
      className="eco-shell"
      preserveAspectRatio="none"
      viewBox="0 0 100 74"
      aria-hidden="true"
      focusable="false"
    >
      <use href="#key-housing" />
    </svg>
  );
}

const offset = (x: number, y: number) => ({ left: `${50 + x / 9.6}%`, top: `${52 + y / 6.1}%` });
const slots = KEYS.map(
  (key) =>
    ({
      ...offset(key.x, key.y),
      "--depth": key.row + key.column + 10,
      "--u": -key.x,
      "--v": -key.y / 0.74,
      "--delay": `${Math.round(36 + Math.hypot(key.column, key.row) * 148 + (key.row + key.column + 8) * 19)}ms`,
    }) as CSSProperties,
);

const Tool = memo(function Tool({ feature }: { feature: FeatureKey }) {
  return (
    <span className="eco-tile">
      <Shell />
      <span className="eco-glyph">
        <FeatureMark id={feature.id} />
      </span>
    </span>
  );
});

function Trail({ start, end }: { start: FeatureKey; end: FeatureKey }) {
  const curve = `M${start.x} ${start.y - 26} C${start.x} ${start.y - 128}, ${end.x} ${end.y - 112}, ${end.x} ${end.y - 21}`;
  return (
    <svg
      className="eco-trail"
      preserveAspectRatio="none"
      viewBox="-480 -317.2 960 610"
      aria-hidden="true"
      focusable="false"
    >
      <path d={curve} pathLength="1" />
      <path className="eco-signal" d={curve} pathLength="1" />
      <circle cx={start.x} cy={start.y - 26} r="4.5" />
      <circle cx={end.x} cy={end.y - 21} r="4.5" />
    </svg>
  );
}

function useAssembly() {
  const board = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const launch = useRef<() => void>(() => {});
  useEffect(() => {
    const el = board.current;
    if (!el || reduced || !("IntersectionObserver" in window)) return;
    let fresh = true;
    let timer = 0;
    const stop = () => {
      window.clearTimeout(timer);
      delete el.dataset.busy;
      delete el.dataset.waiting;
    };
    const play = () => {
      stop();
      fresh = false;
      void el.offsetHeight;
      el.dataset.busy = "";
      timer = window.setTimeout(stop, 2180);
    };
    const interact = () => {
      stop();
      fresh = false;
    };
    launch.current = play;
    // The keys spread from the centre. Wait for that key to enter the window.
    const threshold = 0.55;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (!entry.isIntersecting) {
          stop();
          fresh = entry.boundingClientRect.top > 0 && !el.matches(":focus-within");
          if (fresh) el.dataset.waiting = "";
        } else if (fresh && entry.intersectionRatio >= threshold && !document.hidden) {
          play();
        }
      },
      { threshold: [0, threshold] },
    );
    observer.observe(el);
    const section = el.closest("section");
    section?.addEventListener("focusin", interact);
    el.addEventListener("pointerdown", interact);
    document.addEventListener("visibilitychange", stop);
    return () => {
      stop();
      observer.disconnect();
      launch.current = () => {};
      section?.removeEventListener("focusin", interact);
      el.removeEventListener("pointerdown", interact);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [reduced]);
  return { board, replay: () => launch.current() };
}

type Props = { selected: FeatureKey; choose: (key: FeatureKey) => void };

export function FeatureBoard({ selected, choose }: Props) {
  const { board, replay } = useAssembly();
  const [hover, setHover] = useState<FeatureKey | null>(null);
  const next = after(selected);
  const label = hover ?? selected;
  return (
    <div className="eco-board" ref={board} onPointerLeave={() => setHover(null)}>
      <KeyFaces />
      {KEYS.map((feature, i) => (
        <button
          key={feature.id}
          type="button"
          data-feature={feature.id}
          className="eco-key"
          aria-label={feature.title}
          aria-pressed={feature === selected}
          tabIndex={feature === selected ? 0 : -1}
          data-family={feature.group === selected.group ? "" : undefined}
          data-next={feature === next ? "" : undefined}
          style={slots[i]}
          onClick={() => choose(feature)}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") setHover(feature);
          }}
          onPointerLeave={() => setHover(null)}
          onKeyDown={(event) => {
            if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
            event.preventDefault();
            setHover(null);
            const target = neighbor(feature, event.key);
            choose(target);
            const button = board.current?.querySelector<HTMLButtonElement>(
              `[data-feature="${target.id}"]`,
            );
            button?.focus({ preventScroll: true });
            button?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          }}
        >
          <Tool feature={feature} />
        </button>
      ))}
      <div className="eco-center">
        <Shell />
        <Ghost still />
        <button
          type="button"
          className="eco-replay"
          aria-label="Replay the ecosystem animation"
          onClick={replay}
          title="Replay the ecosystem animation"
        >
          <Glyph name="replay" />
        </button>
      </div>
      <Trail start={selected} end={next} key={`trail-${selected.id}`} />
      <div
        aria-hidden="true"
        className="eco-label"
        key={`label-${label.id}`}
        style={offset(Math.max(-366, Math.min(366, label.x)), label.y - 53)}
      >
        {label.title}
      </div>
    </div>
  );
}
