import { Wing, Wordmark } from "@ghost/ui/graphite";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { FLIGHT_MS, flightPose, glide } from "../../lib/tour/flight";
import "../tour/wing.css";

export type IntroMode = "pending" | "live" | "still";

/**
 * The first launch's opening: the wing flies in from below, nose first, and levels out over the
 * name. Later launches and reduced motion hold the formed mark. It keeps setup's timing and skip.
 */
export function SetupIntro({
  mode,
  target,
  handoff,
  onLanded,
}: {
  readonly mode: IntroMode;
  readonly target: RefObject<HTMLSpanElement | null>;
  readonly handoff: boolean;
  readonly onLanded: () => void;
}) {
  const mark = useRef<HTMLSpanElement>(null);
  // The same arc as the tour. Measure both ends, including a resumed step and compact layouts.
  useLayoutEffect(() => {
    if (!handoff) return;
    if (!target.current || !mark.current) {
      onLanded();
      return;
    }
    const start = mark.current.getBoundingClientRect();
    const end = target.current.getBoundingClientRect();
    const from = {
      x: start.left + start.width / 2,
      y: start.top + start.height / 2,
      angle: 0,
      size: start.width,
      bank: 0,
    };
    const to = {
      x: end.left + end.width / 2,
      y: end.top + end.height / 2,
      angle: 90,
      size: target.current.offsetWidth,
      bank: 0,
    };
    const frames = Array.from({ length: 33 }, (_, index) => {
      const { x, y, angle, size, bank } = flightPose(from, to, glide(index / 32));
      return {
        transform: `translate3d(${x - from.x}px, ${y - from.y}px, 0) rotate(${angle}deg) scale(${size / from.size}) scaleX(${1 - bank})`,
      };
    });
    const flight = mark.current.animate(frames, { duration: FLIGHT_MS, fill: "forwards" });
    // A busy renderer may start the flight several frames after the component mounted.
    // Paint the final pose before revealing the stationary wing at the same point.
    let frame = 0;
    flight.onfinish = () => {
      frame = requestAnimationFrame(onLanded);
    };
    flight.oncancel = onLanded;
    return () => {
      cancelAnimationFrame(frame);
      flight.onfinish = null;
      flight.oncancel = null;
      flight.cancel();
    };
  }, [handoff, target, onLanded]);

  return (
    <div
      className="setup-intro"
      data-mode={mode}
      data-cinematic={handoff ? undefined : ""}
      data-leaving={handoff || undefined}
      aria-hidden="true"
    >
      {mode === "pending" ? null : (
        <div className="setup-intro-stage">
          <span ref={mark} className="setup-intro-mark">
            <Wing />
          </span>
          <span className="setup-intro-word">
            <Wordmark size={32} mark={false} />
          </span>
        </div>
      )}
    </div>
  );
}
