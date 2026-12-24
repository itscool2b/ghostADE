import { useEffect } from "react";
import { useLocation } from "react-router";
// The repository's CHANGELOG.md, parsed when the site is built (scripts/changelog.ts).

import catalog from "#release-catalog";
import days from "../changelog-data";
import type { ChangelogDay } from "../changelog-types";
import { pageMeta } from "../meta";
import { REPOSITORY } from "../repo";
import { Arrow, Disclosure, Page, SectionLink } from "../ui";
import { Rail } from "./rail";

export const meta = () =>
  pageMeta({
    title: "Changelog · Ghost",
    description: "Every change merged into Ghost, newest first.",
    path: "/changelog",
  });

/** A line's text with its `code` set in the mono face. */
function Inline({ text }: { text: string }) {
  const parts = text.split("`");
  return (
    <>
      {parts.map((part, i) =>
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed line; the position is identity.
        i % 2 === 1 ? <code key={i}>{part}</code> : part,
      )}
    </>
  );
}

/** The days by the month they fell in, newest first: "December 2026" and its days. */
function byMonth(list: readonly ChangelogDay[]) {
  const months: { key: string; label: string; days: ChangelogDay[] }[] = [];
  for (const day of list) {
    const key = day.date.slice(0, 7);
    const month = months.at(-1);
    if (month?.key === key) month.days.push(day);
    else months.push({ key, label: day.label.split(" ").slice(1).join(" "), days: [day] });
  }
  return months;
}

const months = byMonth(days);
const STOPS = months.map(({ key, label }) => ({ id: `month-${key}`, label }));

/**
 * Every change merged into Ghost, by month and day, straight from CHANGELOG.md, as Aside lists its
 * own: the day at the left, and what changed on a line of its own in ink, with the reason under it
 * and its pull request in the public repository at the end. The ghost is at the month that is read.
 */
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
      <div className="archive" id="months">
        <Rail label="Months" stops={STOPS} />
        <Disclosure className="month-menu" summary="Jump to a month">
          <nav aria-label="Months">
            {STOPS.map(({ id, label }) => (
              <SectionLink key={id} href={`#${id}`}>
                {label}
              </SectionLink>
            ))}
          </nav>
        </Disclosure>
        <div className="changes">
          {months.map((month) => (
            <section
              className="release-month"
              key={month.key}
              aria-labelledby={`month-${month.key}`}
            >
              <h2 id={`month-${month.key}`}>{month.label}</h2>
              {month.days.map((day) => (
                <div className="release-entry" key={day.date}>
                  <div className="release-meta">
                    <h3>
                      <time dateTime={day.date}>{day.label.split(" ").slice(0, 2).join(" ")}</time>
                    </h3>
                    <span>
                      {day.entries.length} {day.entries.length === 1 ? "change" : "changes"}
                    </span>
                  </div>
                  <ul className="change-list">
                    {day.entries.map((entry) => (
                      <li key={entry.pull} className="change" id={`change-${entry.pull}`}>
                        <p>
                          <strong>
                            <Inline text={entry.head} />
                          </strong>
                          {entry.rest ? (
                            <>
                              {" "}
                              <span>
                                <Inline text={entry.rest} />
                              </span>
                            </>
                          ) : null}
                        </p>
                        <a className="change-pull" href={`${REPOSITORY}/pull/${entry.pull}`}>
                          <span className="sr-only">Pull request </span>#{entry.pull}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <SectionLink className="text-link month-return" href="#months">
                Back to months <Arrow direction="up-right" />
              </SectionLink>
            </section>
          ))}
        </div>
      </div>
    </Page>
  );
}
