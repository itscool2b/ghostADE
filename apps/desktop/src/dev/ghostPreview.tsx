/** The ghost by eye: the lockups and sizes, its moods and what it does, and every drawing it is in. */
import "../styles.css";
import "../ui-tokens.css";
import "../art.css";
import { Ghost, type GhostHandle, Logo, Wordmark } from "@ghost/ui/graphite";
import { type CSSProperties, type ReactNode, useRef } from "react";
import { createRoot } from "react-dom/client";
import * as Drawings from "../components/art/Drawings";

const SIZES = [12, 16, 18, 20, 24, 28, 32, 48, 64, 96] as const;

const grid = (width: number): CSSProperties => ({
  display: "grid",
  gridTemplateColumns: `repeat(auto-fill, minmax(${width}px, 1fr))`,
  gap: 24,
  alignItems: "end",
});

function Cell({ name, children }: { name: string; children: ReactNode }) {
  return (
    <figure style={{ margin: 0, display: "grid", justifyItems: "center", gap: 12 }}>
      {children}
      <figcaption style={{ color: "var(--g-fg-3)", fontSize: 12 }}>{name}</figcaption>
    </figure>
  );
}

function Acts() {
  const ghost = useRef<GhostHandle>(null);
  const act = (name: string, does: (handle: GhostHandle) => void) => (
    <button
      key={name}
      type="button"
      className="g-button g-button-md"
      onClick={() => ghost.current && does(ghost.current)}
    >
      {name}
    </button>
  );
  return (
    <div style={{ display: "flex", gap: 24, alignItems: "center" }}>
      <span style={{ width: 160 }} data-testid="ghost-acts">
        <Ghost ref={ghost} look />
      </span>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {act("Cheer", (one) => one.cheer())}
        {act("Land", (one) => one.land())}
        {act("Twirl", (one) => void one.twirl())}
        {act("Out and in", (one) => {
          void one.vanish();
          setTimeout(() => void one.appear(), 900);
        })}
        {act("Turn left", (one) => one.face(-1))}
        {act("Turn right", (one) => one.face(1))}
        {act("Fly", (one) => {
          one.carry(1400, -300);
          setTimeout(() => one.carry(0, 0), 900);
        })}
      </div>
    </div>
  );
}

function GhostPreview() {
  return (
    <main
      data-testid="ghost-preview"
      style={{
        display: "grid",
        gap: 48,
        padding: 40,
        minHeight: "100vh",
        boxSizing: "border-box",
        background: "var(--g-bg)",
        color: "var(--g-fg-1)",
        font: "14px/20px var(--g-sans)",
      }}
    >
      <section style={{ display: "flex", flexWrap: "wrap", gap: 72, alignItems: "center" }}>
        <Wordmark size={72} />
        <Wordmark size={48} stacked />
        <Wordmark size={24} />
        <Wordmark size={14} />
      </section>
      <section style={grid(72)}>
        {SIZES.map((size) => (
          <Cell key={size} name={`${size}`}>
            <Logo size={size} />
          </Cell>
        ))}
        <Cell name="ink">
          <Logo size={48} tone="ink" />
        </Cell>
      </section>
      <section style={grid(160)}>
        {(["idle", "wait", "asleep"] as const).map((mood) => (
          <Cell key={mood} name={mood}>
            <span style={{ width: 96 }}>
              <Ghost mood={mood} />
            </span>
          </Cell>
        ))}
        <Cell name="calm">
          <span style={{ width: 96 }}>
            <Ghost calm look />
          </span>
        </Cell>
      </section>
      <Acts />
      <section style={grid(200)}>
        {Object.entries(Drawings)
          .filter(([name]) => name !== "RemoteDrawing")
          .map(([name, Drawn]) => {
            const Drawing = Drawn as () => ReactNode;
            return (
              <Cell key={name} name={name.replace("Drawing", "")}>
                <Drawing />
              </Cell>
            );
          })}
      </section>
      <section style={grid(300)}>
        {(["off", "on", "live"] as const).map((state) => (
          <Cell key={state} name={`Remote, ${state}`}>
            <Drawings.RemoteDrawing state={state} />
          </Cell>
        ))}
      </section>
      <style>{".remote-drawing { width: 280px; }"}</style>
    </main>
  );
}

export function mountGhostPreview(container: HTMLElement) {
  document.documentElement.classList.add("g-root");
  // An app window does not scroll; this page of it does.
  document.body.style.overflow = "auto";
  createRoot(container).render(<GhostPreview />);
}
