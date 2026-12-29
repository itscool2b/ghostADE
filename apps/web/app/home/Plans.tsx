import { AGENT_BRANDS } from "@ghost/ui";
import { type PointerEvent, useRef, useState } from "react";
import { useScrollEntrance } from "../motion";
import { SectionLink } from "../ui";
import { Glyph } from "./Glyph";
import { AgentTile } from "./Sprite";
import { PLANS } from "./Subscriptions";

/** The same set of contours is printed on each pass, turned and inked for the provider. */
const LINES = Array.from({ length: 72 }, (_, i) => i);
function Foil() {
  return (
    <svg
      viewBox="0 0 300 468"
      className="pass-foil"
      aria-hidden="true"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id="pass-ink" x1="0" y1="0.2" x2="1" y2="0.8">
          <stop stopColor="var(--pass-c)" />
          <stop offset=".28" stopColor="var(--pass-a)" />
          <stop offset=".48" stopColor="var(--pass-b)" />
          <stop offset=".61" stopColor="var(--pass-a)" />
          <stop offset=".84" stopColor="var(--pass-c)" />
          <stop offset="1" stopColor="var(--pass-b)" />
        </linearGradient>
        <path
          id="pass-loop"
          d="M-4 196 C-98 18 222 59 244 161 S396 247 284 327 S82 464 58 334 S18 245 -4 196Z"
        />
      </defs>
      <g fill="none" stroke="url(#pass-ink)" strokeWidth="1.5">
        {LINES.map((i) => (
          <use
            key={i}
            href="#pass-loop"
            transform={`rotate(${i * 1.18} 150 234) translate(${i * 1.7} ${i * 2.6}) scale(${(1 - i * 0.011).toFixed(3)})`}
          />
        ))}
      </g>
    </svg>
  );
}

export function Plans() {
  const stage = useRef<HTMLDivElement>(null);
  const touch = useRef<number | null>(null);
  const [{ index, direction }, setCard] = useState({ index: 0, direction: 1 });
  const plan = PLANS[index];
  useScrollEntrance(stage);
  if (!plan) return null;
  const { agent, name } = plan;
  const brand = AGENT_BRANDS[agent].name;
  const step = (delta: number) =>
    setCard(({ index }) => ({
      index: (index + delta + PLANS.length) % PLANS.length,
      direction: delta,
    }));
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.pointerType === "mouse") return;
    touch.current = event.clientX;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (touch.current === null || !event.isPrimary) return;
    const distance = event.clientX - touch.current;
    touch.current = null;
    if (Math.abs(distance) > 38) step(distance > 0 ? -1 : 1);
  };
  return (
    <section className="plans" id="subscriptions" aria-labelledby="plans-title">
      <div className="plans-sticky" ref={stage}>
        <div className="wrap plans-in">
          <h2 id="plans-title" className="title">
            Bring your own subscriptions
          </h2>
          <div className="pass-deck">
            <button
              className="pass-arrow"
              type="button"
              onClick={() => step(-1)}
              aria-label="Previous subscription"
            >
              <Glyph name="left" />
            </button>
            <div
              className="pass-motion"
              onPointerDown={start}
              onPointerUp={finish}
              onPointerCancel={() => {
                touch.current = null;
              }}
            >
              <div
                className="pass"
                data-brand={agent}
                data-back={direction < 0 ? "" : undefined}
                key={agent}
                aria-hidden="true"
              >
                <Foil />
                <AgentTile agent={agent} />
                <span className="pass-name">{name}</span>
                <span className="pass-agent">{brand}</span>
              </div>
            </div>
            <button
              className="pass-arrow"
              type="button"
              onClick={() => step(1)}
              aria-label="Next subscription"
            >
              <Glyph name="right" />
            </button>
          </div>
          <div className="plans-copy">
            <p>
              Connect Claude, ChatGPT, Cursor and more. Ghost is free and open source. Your
              providers handle billing.
            </p>
            <div className="plan-live" aria-live="polite" aria-atomic="true">
              <p className="sr-only">
                {name} with {brand}, {index + 1} of {PLANS.length}.
              </p>
              <SectionLink
                className="btn btn-lg btn-quiet"
                href="#agents"
                onClick={() => document.getElementById(`pick-${agent}`)?.click()}
              >
                See {brand} in Ghost <Glyph name="right" />
              </SectionLink>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
