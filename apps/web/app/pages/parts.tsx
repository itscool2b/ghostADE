import type { ReactNode } from "react";

/**
 * A part of an inner page, laid out as Jack & Jill's: its heading and what it says about itself at
 * the left, and its rows beside them.
 */
export function Part({
  id,
  title,
  lead,
  children,
}: {
  id: string;
  title: ReactNode;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="page-part" aria-labelledby={id}>
      <div className="part-head">
        <h2 id={id}>{title}</h2>
        {lead}
      </div>
      <div className="part-body">{children}</div>
    </section>
  );
}

/** A row of a part: a small mark, what it is about in ink, and what there is to say. */
export function Row({
  mark,
  title,
  children,
}: {
  mark: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="page-row">
      <span className="row-mark" aria-hidden="true">
        {mark}
      </span>
      <strong>{title}</strong>
      <div className="row-text">{children}</div>
    </li>
  );
}

/** A tick in a disc of the ghost's blue. */
export function Tick() {
  return (
    <svg className="tick-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9.5" />
      <path d="m8 12.4 2.8 2.8L16 9.4" />
    </svg>
  );
}

/** What there is, one line each. */
export function Ticks({ lines }: { lines: readonly string[] }) {
  return (
    <ul className="ticks">
      {lines.map((line) => (
        <li key={line}>
          <Tick />
          {line}
        </li>
      ))}
    </ul>
  );
}
