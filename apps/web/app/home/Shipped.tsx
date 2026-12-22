import catalog from "#release-catalog";
import { Shot } from "./Shot";

const releases = [
  {
    name: "models",
    title: "Model list updates",
    text: "Ghost refreshes your model choices after an agent update without interrupting the current turn.",
    pull: 304,
  },
  {
    name: "chat",
    title: "Comfortable chat text",
    text: "New profiles start with larger text and more space between lines. Ghost keeps your saved size.",
    pull: 301,
  },
  {
    name: "remote-chat",
    title: "Remote chat",
    text: "Open photos and read attached notes on your phone. Switch agents or adjust how long they think.",
    pull: 299,
  },
  {
    name: "sidebar",
    title: "Project sidebar",
    text: "Open project settings, variables and secrets from the sidebar.",
    pull: 293,
  },
  {
    name: "browser",
    title: "Browser annotations",
    text: "Point to an element and send your note with a screenshot and HTML.",
    pull: 291,
  },
] as const;

// The website can deploy before the signed installers and their download catalog.
const first = !catalog.release?.macos_notarized
  ? 2
  : catalog.release.version.localeCompare("0.29.2", "en", { numeric: true }) >= 0
    ? 0
    : 1;
const featured = releases.slice(first, first + 3);
export const announcement = first === 2 ? "Photos and files in remote chat" : releases[first].title;

export function Shipped() {
  return (
    <section className="wrap shipped" id="shipped" aria-labelledby="shipped-title">
      <h2 id="shipped-title" className="title">
        Recently shipped
      </h2>
      <div className="releases">
        {featured.map(({ name, title, text, pull }) => (
          <a
            key={name}
            className="release-card"
            data-preview={name}
            href={`/changelog#change-${pull}`}
          >
            <div aria-hidden="true" className="release-art">
              <Shot name={name} alt="" />
            </div>
            <div className="release-copy">
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
