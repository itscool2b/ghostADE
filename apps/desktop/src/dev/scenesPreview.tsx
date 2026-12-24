/**
 * Development-only: every scene of the tour at once (`?preview=scenes`), each under its stop's
 * title. `&only=a,b` shows some of them; `&at=<moment>` holds each at that moment of its own, or
 * at its still one with `&at=still`.
 */
import "../styles.css";
import "../ui-tokens.css";
import "../shell.css";
import "../chat.css";
import "../art.css";
import { createRoot } from "react-dom/client";
import { INVITATION, SCENES, type Scene, ScenePlayer } from "../components/tour/scenes";
import { TOUR_STOPS } from "../lib/tour/stops";

const params = new URLSearchParams(location.search);
const only = params.get("only")?.split(",");
const held = params.get("at");

/** The scene stopped at one of its moments: those before it in no time, itself for good. */
function stopped(scene: Scene): Scene {
  if (!held) return scene;
  const name = held === "still" ? scene.still : held;
  const index = scene.moments.findIndex((moment) => moment.name === name);
  if (index < 0) return scene;
  const moments = scene.moments.map((moment, i) =>
    i > index ? moment : { ...moment, ms: i < index ? 0 : 1e9 },
  );
  return { ...scene, moments };
}

const titles: Readonly<Record<string, string>> = Object.fromEntries(
  TOUR_STOPS.map((stop) => [stop.id, stop.title]),
);
const shown = Object.entries({ invitation: INVITATION, ...SCENES }).filter(
  ([id]) => !only || only.includes(id),
);

function ScenesPreview() {
  return (
    <main
      className="chat-app"
      data-testid="scenes-preview"
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, 312px)",
        gap: 24,
        justifyContent: "center",
        height: "auto",
        padding: 32,
        background: "var(--g-bg)",
      }}
    >
      {shown.map(([id, scene]) => (
        <figure key={id} data-scene={id} style={{ margin: 0 }}>
          <div style={{ borderRadius: 14, overflow: "hidden" }}>
            <ScenePlayer scene={stopped(scene)} />
          </div>
          <figcaption style={{ marginTop: 8, color: "var(--g-fg-3)", fontSize: 12 }}>
            {titles[id] ?? id}
          </figcaption>
        </figure>
      ))}
    </main>
  );
}

export function mountScenesPreview(container: HTMLElement) {
  document.documentElement.classList.add("g-root");
  // An app window does not scroll; this page of it does.
  document.body.style.overflow = "auto";
  createRoot(container).render(<ScenesPreview />);
}
