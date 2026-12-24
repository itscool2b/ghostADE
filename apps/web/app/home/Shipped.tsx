import type { CSSProperties } from "react";
import catalog from "#release-catalog";
import { Arrow } from "../ui";
import { Perch } from "./Thread";

/** Newest first. The date is the day the change merged, as CHANGELOG.md files it. */
const releases = [
  {
    title: "Model list updates",
    text: "Ghost refreshes your model choices after an agent update without interrupting the current turn.",
    pull: 304,
    date: "2026-12-22",
  },
  {
    title: "Comfortable chat text",
    text: "New profiles start with larger text and more space between lines. Ghost keeps your saved size.",
    pull: 301,
    date: "2026-12-21",
  },
  {
    title: "Remote chat",
    text: "Open photos and read attached notes on your phone. Switch agents or adjust how long they think.",
    pull: 299,
    date: "2026-12-19",
  },
  {
    title: "Project sidebar",
    text: "Open project settings, variables and secrets from the sidebar.",
    pull: 293,
    date: "2026-12-17",
  },
  {
    title: "Browser annotations",
    text: "Point to an element and send your note with a screenshot and HTML.",
    pull: 291,
    date: "2026-12-16",
  },
] as const satisfies readonly {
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

/** The latest releases, a quiet list with dates. Each row is a link to its entry in the changelog. */
export function Shipped() {
  return (
    <section className="wrap shipped" id="shipped" aria-labelledby="shipped-title">
      <div className="shipped-head">
        <h2 id="shipped-title" className="title">
          Recently shipped
        </h2>
        <Perch className="shipped-ghost" />
      </div>
      <ol className="shipped-list">
        {featured.map(({ title, text, pull, date }, i) => (
          <li
            className="release"
            key={pull}
            data-reveal="rise"
            style={{ "--i": i } as CSSProperties}
          >
            <h3 className="heading">
              <a href={`/changelog#change-${pull}`}>{title}</a>
            </h3>
            <p>{text}</p>
            <time dateTime={date}>{day.format(new Date(date))}</time>
            <Arrow />
          </li>
        ))}
      </ol>
      <a className="text-link shipped-all" href="/changelog">
        Full changelog <Arrow />
      </a>
    </section>
  );
}
