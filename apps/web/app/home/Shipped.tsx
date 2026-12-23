import { type CSSProperties, useRef } from "react";
import catalog from "#release-catalog";
import { useLook } from "../motion";
import { Arrow } from "../ui";
import { type PictureName, Shot } from "./Shot";

/** Newest first. The date is the day the change merged, as CHANGELOG.md files it. */
const releases = [
  {
    name: "models",
    title: "Model list updates",
    text: "Ghost refreshes your model choices after an agent update without interrupting the current turn.",
    pull: 304,
    date: "2026-12-22",
  },
  {
    name: "chat",
    title: "Comfortable chat text",
    text: "New profiles start with larger text and more space between lines. Ghost keeps your saved size.",
    pull: 301,
    date: "2026-12-21",
  },
  {
    name: "remote-chat",
    title: "Remote chat",
    text: "Open photos and read attached notes on your phone. Switch agents or adjust how long they think.",
    pull: 299,
    date: "2026-12-19",
  },
  {
    name: "sidebar",
    title: "Project sidebar",
    text: "Open project settings, variables and secrets from the sidebar.",
    pull: 293,
    date: "2026-12-17",
  },
  {
    name: "annotations",
    title: "Browser annotations",
    text: "Point to an element and send your note with a screenshot and HTML.",
    pull: 291,
    date: "2026-12-16",
  },
] as const satisfies readonly {
  name: PictureName;
  title: string;
  text: string;
  pull: number;
  date: string;
}[];

// The website can deploy before the signed installers and their download catalog.
const first = !catalog.release?.macos_notarized
  ? 2
  : catalog.release.version.localeCompare("0.29.2", "en", { numeric: true }) >= 0
    ? 0
    : 1;
const featured = releases.slice(first);
export const announcement = first === 2 ? "Photos and files in remote chat" : releases[first].title;

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Enough empty frames that the deck runs out of sight whichever release is in front. */
const WAKE = Array.from({ length: 7 }, (_, i) => featured.length + i);

/**
 * The latest releases, and the window each one changed standing behind the next, newest in front.
 * Choosing an older one flies the newer ones past the reader (home.css, --sel). The radios do all
 * of it, so it works by keyboard and without scripts; the windows are labels for the same radios.
 */
export function Shipped() {
  const stage = useRef<HTMLDivElement>(null);
  useLook(stage);
  return (
    <section className="wrap shipped" id="shipped" aria-labelledby="shipped-title">
      <h2 id="shipped-title" className="title">
        Recently shipped
      </h2>
      <div className="releases" role="radiogroup" aria-labelledby="shipped-title">
        {featured.map(({ name, title, text, pull, date }, i) => (
          <div className="release" key={name} data-preview={name}>
            <label className="release-name" id={`name-${name}`}>
              <input
                type="radio"
                name="release"
                id={`release-${name}`}
                value={name}
                defaultChecked={i === 0}
                aria-labelledby={`name-${name}`}
                aria-describedby={`about-${name}`}
              />
              {title}
              <time dateTime={date}>{day.format(new Date(date))}</time>
            </label>
            <div className="release-more">
              <div>
                <p id={`about-${name}`}>{text}</p>
                <a className="text-link" href={`/changelog#change-${pull}`}>
                  Read the change <Arrow />
                </a>
              </div>
            </div>
          </div>
        ))}
      </div>
      <a className="text-link releases-all" href="/changelog">
        Full changelog <Arrow />
      </a>
      <div className="deck-stage" ref={stage} aria-hidden="true" data-reveal="">
        <div className="deck">
          {featured.map(({ name }, i) => (
            // A second, silent way to the radio its name labels.
            <label
              className="deck-window"
              key={name}
              htmlFor={`release-${name}`}
              style={{ "--i": i } as CSSProperties}
            >
              <Shot name={name} detail={`${name}-detail`} alt="" />
            </label>
          ))}
          {WAKE.map((i) => (
            <span className="deck-window" key={i} style={{ "--i": i } as CSSProperties}>
              <span className="shot" />
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
