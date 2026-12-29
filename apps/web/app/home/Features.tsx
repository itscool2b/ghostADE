import { FEATURE_NAMES } from "../feature-names";
import { Arrow } from "../ui";
import { type Diagram, FeatureDiagram } from "./FeatureDiagram";

const COLUMNS: readonly {
  title: string;
  diagram: Diagram;
  tools: readonly (keyof typeof FEATURE_NAMES)[];
}[] = [
  {
    title: "Projects",
    diagram: "projects",
    tools: ["worktrees", "memory", "secrets", "coordination"],
  },
  {
    title: "Chats",
    diagram: "agents",
    tools: ["handoffs", "queue", "tasks", "tui"],
  },
  {
    title: "Testing",
    diagram: "review",
    tools: ["annotate", "phone", "games", "diffs"],
  },
  {
    title: "Personalization",
    diagram: "preferences",
    tools: ["dictation", "aloud", "canvas", "colorways"],
  },
];

/** Older bookmarks still lead to the corresponding tool, with its full description one click away. */
export function Features() {
  return (
    <section className="wrap feature-index" id="features" aria-labelledby="features-title">
      <div className="feature-head">
        <h2 className="title" id="features-title">
          Inside Ghost.
        </h2>
        <a href="/features" className="text-link">
          All features <Arrow />
        </a>
      </div>
      <div className="feature-columns">
        {COLUMNS.map(({ title, diagram, tools }) => (
          <div className="feature-column" key={diagram}>
            <FeatureDiagram name={diagram} />
            <h3 className="heading">{title}</h3>
            <ul>
              {tools.map((id) => (
                <li key={id}>
                  <a id={id} href={`/features#${id}`}>
                    {FEATURE_NAMES[id]} <Arrow />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
