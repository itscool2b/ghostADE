import { useEffect } from "react";
import { useLocation } from "react-router";
// The repository's CHANGELOG.md, parsed when the site is built (scripts/changelog.ts).

import catalog from "#release-catalog";
import { Changes, months } from "../home/Changes";
import { pageMeta } from "../meta";
import { Arrow, Page, SectionLink } from "../ui";
import { Index } from "./rail";

export const meta = () =>
  pageMeta({
    title: "Changelog · Ghost",
    description: "Every change merged into Ghost, newest first.",
    path: "/changelog",
  });

const STOPS = months.map(({ key, label }) => ({ id: `month-${key}`, label }));

/** Months, dates and individual pull requests have a column each. */
export default function Changelog() {
  const { hash } = useLocation();
  useEffect(() => {
    // A late font swap can change thousands of line breaks above an early jump. Use the
    // native anchor again once the text settles, unless the reader has moved on.
    if (!/^#(?:month|change)-/.test(hash) || document.fonts.status !== "loading") return;
    let moved = false;
    const cancel = () => {
      moved = true;
    };
    const events = ["pointerdown", "touchstart", "wheel", "keydown"];
    for (const event of events) window.addEventListener(event, cancel, { passive: true });
    const cleanup = () => {
      cancel();
      for (const event of events) window.removeEventListener(event, cancel);
    };
    void document.fonts.ready.then(() => {
      if (!moved && hash === location.hash) {
        document.getElementById(hash.slice(1))?.scrollIntoView();
      }
      cleanup();
    });
    return cleanup;
  }, [hash]);
  const release = catalog.release;
  return (
    <Page
      wide
      title="Changelog."
      lead={
        <>
          {release
            ? `Version ${release.version} is available.`
            : "No public installer is available yet."}{" "}
          <a className="text-link" href="/download">
            Download <Arrow />
          </a>
        </>
      }
    >
      <Index id="months" label="Months" summary="Jump to a month" stops={STOPS}>
        {months.map((month) => (
          <section className="release-month" key={month.key} aria-labelledby={`month-${month.key}`}>
            <h2 id={`month-${month.key}`}>{month.label}</h2>
            <Changes month={month} />
            <SectionLink className="text-link index-return" href="#months">
              Back to months <Arrow direction="up-right" />
            </SectionLink>
          </section>
        ))}
      </Index>
    </Page>
  );
}
