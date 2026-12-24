import type { AgentBrandId } from "@ghost/ui";
import { LOGO_VIEWBOX } from "@ghost/ui/graphite";
import {
  type CSSProperties,
  memo,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useReducedMotion, useWellInView } from "../motion";
import { AppLook } from "./AppLook";
import { Glyph } from "./Glyph";
import { cheer, Perch, watch } from "./Thread";

/** The desktop's themes in its own order, and the agent each is of (packages/ui, themes.ts). */
const THEMES: readonly { id: string; name: string; agent?: AgentBrandId }[] = [
  { id: "aura", name: "Ghost" },
  { id: "void", name: "Void" },
  { id: "bone", name: "Bone" },
  { id: "obsidian", name: "Obsidian" },
  { id: "moss", name: "Moss" },
  { id: "orchid", name: "Orchid" },
  { id: "gruvbox", name: "Gruvbox" },
  { id: "claude", name: "Claude Code", agent: "claude-code" },
  { id: "codex", name: "Codex", agent: "codex" },
  { id: "grok", name: "Grok Build", agent: "grok" },
  { id: "pi", name: "Pi", agent: "pi" },
  { id: "antigravity", name: "Antigravity", agent: "antigravity" },
  { id: "cursor", name: "Cursor", agent: "cursor" },
  { id: "opencode", name: "OpenCode", agent: "opencode" },
  { id: "oh_my_pi", name: "oh-my-pi", agent: "oh-my-pi" },
  { id: "hermes", name: "Hermes", agent: "hermes" },
];
const FIRST = "aura";

/** A theme on its way in: the circle it opens from, measured on the window. */
interface Turn {
  readonly x: number;
  readonly y: number;
  readonly far: number;
}
interface Layer {
  readonly key: number;
  /** Left out until a script has said which: the stylesheet follows the wall itself until then. */
  readonly id?: string;
  readonly turn?: Turn;
}

/** The window in one theme, its light side over its dark one. */
const Wearing = memo(function Wearing({
  layer: { id, turn },
  arriving,
  onArrived,
}: {
  layer: Layer;
  arriving: boolean;
  onArrived: () => void;
}) {
  const agent = THEMES.find((theme) => theme.id === id)?.agent ?? "claude-code";
  const name = THEMES.find((theme) => theme.agent === agent)?.name ?? "";
  return (
    <div
      className="wearing"
      data-wears={id}
      data-arriving={arriving && turn ? "" : undefined}
      style={
        turn &&
        ({
          "--x": `${Math.round(turn.x)}px`,
          "--y": `${Math.round(turn.y)}px`,
          "--far": `${Math.ceil(turn.far)}px`,
        } as CSSProperties)
      }
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) onArrived();
      }}
    >
      {(["light", "dark"] as const).map((look) => (
        <div className="look" data-look={look} key={look}>
          <AppLook agent={agent} name={name} />
        </div>
      ))}
    </div>
  );
});

/** How far a finger goes before it is taken to be pushing the edge, in px. */
const PUSH = 6;

/**
 * Every theme of the app as a wall of ghosts, half in its light and half in its dark. As the reader
 * comes to it the wall opens in the middle on the app itself, in the theme that is picked, with the
 * night drawn halfway across it. They are radios and a slider, so all of it works by keyboard; the
 * radios do without scripts too.
 */
export function Themes() {
  const wall = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const keys = useRef(0);
  const touch = useRef<{ x: number; y: number; pushes: boolean } | null>(null);
  const reduced = useReducedMotion();
  const near = useWellInView(wall, 0.62);
  const [open, setOpen] = useState(false);
  const [layers, setLayers] = useState<readonly Layer[]>([{ key: 0 }]);
  const [split, setSplit] = useState(50);
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (near) setOpen(true);
  }, [near]);
  // Whatever was picked before the page woke stays picked.
  useEffect(() => {
    const picked = wall.current?.querySelector<HTMLInputElement>("input:checked")?.value ?? FIRST;
    setLayers([{ key: 0, id: picked }]);
  }, []);

  /** The window takes the theme from the tile that was pressed, in a circle that opens from it. */
  const pick = (radio: HTMLInputElement) => {
    const id = radio.value;
    const tile = radio.closest("label")?.getBoundingClientRect();
    const box = stage.current?.getBoundingClientRect();
    keys.current += 1;
    const layer: Layer = { key: keys.current, id };
    if (reduced || !open || !tile || !box) {
      setLayers([layer]);
      return;
    }
    const x = tile.left + tile.width / 2 - box.left;
    const y = tile.top + tile.height / 2 - box.top;
    const far = Math.hypot(
      Math.max(Math.abs(x), Math.abs(box.width - x)),
      Math.max(Math.abs(y), Math.abs(box.height - y)),
    );
    // Picked quickly one after another, only the last two still turn.
    setLayers((all) => [...all.slice(-2), { ...layer, turn: { x, y, far } }]);
    if (radio.parentElement) watch(radio.parentElement, 1.6);
    if (id === FIRST) cheer();
  };
  /** One that has opened all the way covers those under it. */
  const settle = useCallback((key: number) => {
    setLayers((all) => {
      const at = all.findIndex((layer) => layer.key === key);
      return at > 0 ? all.slice(at) : all;
    });
  }, []);

  /** The edge between light and dark goes where the pointer is held. A finger may still scroll. */
  const draw = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setHeld(true);
    setSplit(Math.max(0, Math.min(100, ((event.clientX - box.left) / box.width) * 100)));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.pointerType === "touch") {
      touch.current = { x: event.clientX, y: event.clientY, pushes: false };
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    draw(event);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const finger = touch.current;
    if (event.pointerType === "touch") {
      if (!finger) return;
      const across = Math.abs(event.clientX - finger.x);
      if (!finger.pushes && across > PUSH && across > Math.abs(event.clientY - finger.y))
        finger.pushes = true;
      if (finger.pushes) draw(event);
    } else if (event.currentTarget.hasPointerCapture(event.pointerId)) draw(event);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    // A tap brings the edge to the finger.
    if (event.pointerType === "touch" && touch.current && !touch.current.pushes) draw(event);
    touch.current = null;
  };

  return (
    <section className="themes" id="themes" aria-labelledby="themes-title" data-zone="">
      <div className="wrap themes-in">
        <div className="themes-head">
          <h2 className="title" id="themes-title" data-reveal="rise">
            <span className="title-line">Sixteen themes.</span>{" "}
            <span className="title-line">Light and dark.</span>
          </h2>
          <div className="themes-say">
            <Perch className="themes-perch" />
            <p className="lead" data-reveal="rise">
              Six of Ghost’s own, nine to match your agents, and Gruvbox. Pick one and the whole
              window wears it.
            </p>
          </div>
        </div>
        <div className="wall" ref={wall} data-open={open ? "" : undefined}>
          <div
            className="wall-tiles"
            role="radiogroup"
            aria-label="Themes"
            onFocus={() => setOpen(true)}
          >
            {THEMES.map(({ id, name }, index) => (
              <label className="theme" key={id} style={{ "--i": index % 8 } as CSSProperties}>
                <input
                  className="sr-only"
                  type="radio"
                  name="theme"
                  value={id}
                  defaultChecked={id === FIRST}
                  onChange={(event) => pick(event.currentTarget)}
                />
                <span className="theme-tile" data-wears={id} aria-hidden="true">
                  {(["light", "dark"] as const).map((look) => (
                    <span className="theme-half" data-look={look} key={look}>
                      <svg
                        viewBox={`0 0 ${LOGO_VIEWBOX[0]} ${LOGO_VIEWBOX[1]}`}
                        aria-hidden="true"
                        focusable="false"
                      >
                        <use href="#ghost-mark" />
                      </svg>
                    </span>
                  ))}
                </span>
                {name}
              </label>
            ))}
          </div>
          <div className="wall-ground" aria-hidden="true" />
          {/* biome-ignore lint/a11y/noStaticElementInteractions: The slider in it does the same by keyboard. */}
          <div
            className="wall-stage"
            ref={stage}
            data-held={held ? "" : undefined}
            style={{ "--split": `${split.toFixed(2)}%` } as CSSProperties}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              touch.current = null;
            }}
          >
            <p className="sr-only">
              Ghost with its chats, a chat with an agent about a download button, and that chat’s
              changes above a terminal. The left of the picture is light and the right is dark.
            </p>
            {layers.map((layer, at) => (
              <Wearing
                key={layer.key}
                layer={layer}
                arriving={at > 0}
                onArrived={() => settle(layer.key)}
              />
            ))}
            <input
              className="sr-only wall-range"
              type="range"
              min={0}
              max={100}
              value={Math.round(split)}
              aria-label="How much of the window is light"
              onFocus={() => setOpen(true)}
              onChange={(event) => {
                setHeld(true);
                setSplit(Number(event.currentTarget.value));
              }}
            />
            <span className="wall-seam" aria-hidden="true">
              <span className="wall-knob">
                <Glyph name="sides" />
              </span>
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
