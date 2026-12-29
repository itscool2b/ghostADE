import { AGENT_BRANDS, type AgentBrandId } from "@ghost/ui";
import { type CSSProperties, type PointerEvent, useRef, useState } from "react";
import { SectionLink } from "../ui";
import { useFan } from "./fan";
import { Glyph } from "./Glyph";
import { PassArt } from "./PassArt";
import { PLANS } from "./Subscriptions";

type Agent = Exclude<AgentBrandId, "generic">;
const PASSES: { agent: Agent; account: string }[] = [
  ...PLANS.flatMap(({ agent, name }) =>
    agent === "generic"
      ? []
      : [
          {
            agent,
            account: agent === "opencode" || agent === "grok" ? `Use ${name}` : `Your ${name} plan`,
          },
        ],
  ),
  { agent: "pi", account: "Choose a provider" },
  { agent: "oh-my-pi", account: "Run /login" },
  { agent: "hermes", account: "Connect a profile" },
];

const count = PASSES.length;
const wrap = (n: number) => (n + count) % count;
const side = Math.floor(count / 2);

/** Offsets wrap behind the hand. All nine prints keep their identity as the front changes. */
export function Plans() {
  const [index, setIndex] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const { replay, settle } = useFan(track);
  const drag = useRef<{ x: number; id: number } | null>(null);
  const swiped = useRef(false);
  const selected = PASSES[index];
  if (!selected) return null;
  const step = (distance: number) => {
    settle();
    setIndex((i) => wrap(i + distance));
  };
  const begin = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    settle();
    swiped.current = false;
    drag.current = { x: event.clientX, id: event.pointerId };
    if (event.target instanceof Element) event.target.setPointerCapture(event.pointerId);
  };
  const pull = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    const distance = event.clientX - drag.current.x;
    if (Math.abs(distance) < 6 && !swiped.current) return;
    swiped.current = true;
    const fan = event.currentTarget;
    fan.dataset.dragging = "";
    fan.style.setProperty("--pull", String(Math.tanh(distance / 122)));
  };
  const reset = () => {
    drag.current = null;
    if (!track.current) return;
    delete track.current.dataset.dragging;
    track.current.style.removeProperty("--pull");
  };
  const release = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    const distance = event.clientX - drag.current.x;
    reset();
    if (Math.abs(distance) > 32) {
      swiped.current = true;
      step(distance < 0 ? 1 : -1);
    }
  };

  return (
    <section className="plans" id="subscriptions" aria-labelledby="plans-title">
      <div className="plans-copy wrap">
        <h2 className="title" id="plans-title">
          Bring your own subscriptions
        </h2>
        <p>Use Claude, ChatGPT, Cursor and more in one project. Ghost is free and open source.</p>
      </div>
      <fieldset
        className="plans-gallery"
        aria-label="Agents and accounts"
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          step(event.key === "ArrowRight" ? 1 : -1);
          if (event.target instanceof Element && event.target.closest(".pass-hit"))
            requestAnimationFrame(() =>
              track.current
                ?.querySelector<HTMLElement>('.pass-slot[data-slot="0"] .pass-hit')
                ?.focus({ preventScroll: true }),
            );
        }}
      >
        <div
          className="pass-fan"
          ref={track}
          data-brand={selected.agent}
          onPointerDown={begin}
          onPointerMove={pull}
          onPointerUp={release}
          onPointerCancel={reset}
        >
          {PASSES.map(({ agent, account }, i) => {
            const slot = wrap(i - index + side) - side;
            const active = slot === 0;
            const name = AGENT_BRANDS[agent].name;
            return (
              <div
                className="pass-slot"
                key={agent}
                data-slot={slot}
                data-side={Math.sign(slot)}
                style={
                  {
                    "--slot": slot,
                    "--distance": Math.abs(slot),
                  } as CSSProperties
                }
              >
                <div className="agent-pass">
                  <div className="pass-print" aria-hidden="true">
                    <div className="pass-signature">
                      <svg width="32" height="32" aria-hidden="true" focusable="false">
                        <use href={`#agent-logo-${agent}`} />
                      </svg>
                      <span>{name}</span>
                    </div>
                    <PassArt agent={agent} />
                    <div className="pass-account">{account}</div>
                  </div>
                  <button
                    className="pass-hit"
                    type="button"
                    tabIndex={active ? 0 : -1}
                    aria-label={active ? "Replay the agent animation" : `Show ${name}`}
                    title={active ? "Replay the agent animation" : name}
                    onClick={(e) => {
                      if (swiped.current && e.detail) return;
                      if (active) replay();
                      else step(slot);
                    }}
                  >
                    {active && <Glyph name="replay" />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        <div className="pass-controls">
          <button type="button" onClick={() => step(-1)} aria-label="Previous agent">
            <Glyph name="left" />
          </button>
          <span aria-live="polite" aria-atomic="true">
            <SectionLink
              href="#agents"
              onClick={() => document.getElementById(`pick-${selected.agent}`)?.click()}
            >
              <span className="sr-only">{selected.account}. </span>
              See {AGENT_BRANDS[selected.agent].name} in Ghost <Glyph name="right" />
            </SectionLink>
          </span>
          <button type="button" onClick={() => step(1)} aria-label="Next agent">
            <Glyph name="right" />
          </button>
        </div>
      </fieldset>
    </section>
  );
}
