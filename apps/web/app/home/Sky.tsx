import { useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";

/** The painted skies (scripts/sky.mjs), and their sizes. */
const HEIGHT = { sky: 1560, close: 1500 } as const;

/**
 * A painted sky: a still picture, complete by itself. Where motion is welcome one small shader
 * drifts it while it is on screen (sky-drift.ts), loaded once the page has all it needs.
 */
export function Sky({ name }: { name: keyof typeof HEIGHT }) {
  const box = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const node = box.current;
    const still = node?.querySelector("img");
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (!node || !still || reduced || connection?.saveData) return;
    let gone = false;
    let stop: (() => void) | undefined;
    const start = () =>
      Promise.all([import("./sky-drift"), still.decode()]).then(([{ drift }]) => {
        if (!gone) stop = drift(node, still);
      });
    // The one at the foot of the page asks for nothing until it is near.
    const near = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        near.disconnect();
        start().catch(() => {
          /* The still picture is already there. */
        });
      },
      { rootMargin: "50% 0px" },
    );
    near.observe(node);
    return () => {
      gone = true;
      near.disconnect();
      stop?.();
    };
  }, [reduced]);
  const first = name === "sky";
  return (
    <div className="sky" ref={box} aria-hidden="true">
      <picture>
        <source
          media="(max-width: 767px)"
          srcSet={`/art/${name}-small.webp`}
          width={1200}
          height={HEIGHT[name] / 2}
        />
        <img
          src={`/art/${name}.webp`}
          width={2400}
          height={HEIGHT[name]}
          alt=""
          decoding="async"
          loading={first ? "eager" : "lazy"}
          fetchPriority={first ? "high" : undefined}
        />
      </picture>
    </div>
  );
}
