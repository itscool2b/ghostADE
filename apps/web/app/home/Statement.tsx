import { type CSSProperties, Fragment, type ReactNode } from "react";
import { Glyph } from "./Glyph";
import { Perch } from "./Thread";

/** The sentence, in runs that each end on something of the app's own, set in the line like a word. */
const RUNS: readonly { words: string; piece: ReactNode }[] = [
  {
    words: "Give every chat its own branch,",
    piece: (
      <span className="piece piece-branch">
        <Glyph name="branch" />
        refunds
      </span>
    ),
  },
  {
    words: "every project its own memory,",
    piece: (
      <span className="piece piece-notes">
        <i />
        <i />
        <i />
      </span>
    ),
  },
  {
    words: "and every command a person to ask.",
    piece: <span className="piece piece-allow">Allow once</span>,
  },
  {
    words: "Then read what changed,",
    piece: (
      <span className="piece piece-lines">
        <b>+84</b>
        <b>−12</b>
      </span>
    ),
  },
  { words: "line by line, in one window.", piece: <Perch className="statement-perch" /> },
];

/**
 * What the app is for, as one sentence. It is read at the reader's own pace: where the browser can
 * follow the scroll by itself, each word goes from pale to ink as it comes up the window. Without
 * that, without scripts and under reduced motion it stands in ink from the start.
 */
export function Statement() {
  let place = 0;
  const ink = (key: string, children: ReactNode) => (
    <Fragment key={key}>
      {place > 0 ? " " : null}
      <span className="ink" style={{ "--i": place++ } as CSSProperties}>
        {children}
      </span>
    </Fragment>
  );
  return (
    <section className="statement wrap" aria-label="In a sentence">
      <p>
        {RUNS.map(({ words, piece }) => {
          const all = words.split(" ");
          const last = all.pop() ?? "";
          return (
            <Fragment key={words}>
              {all.map((word, index) => ink(`${words}-${index}`, word))}
              {/* What is set in the line keeps to the word it belongs to. */}
              {ink(
                `${words}-end`,
                <span className="ink-end">
                  {last}
                  <span aria-hidden="true">{piece}</span>
                </span>,
              )}
            </Fragment>
          );
        })}
      </p>
    </section>
  );
}
