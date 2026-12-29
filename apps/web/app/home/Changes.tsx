import days from "../changelog-data";
import type { ChangelogDay } from "../changelog-types";
import { REPOSITORY } from "../repo";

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

export const months = byMonth(days);

export function Changes({ month }: { month: (typeof months)[number] }) {
  return (
    <>
      {" "}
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
    </>
  );
}
