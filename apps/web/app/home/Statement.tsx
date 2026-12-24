import { type CSSProperties, Fragment, type ReactNode } from "react";
import { Glyph } from "./Glyph";
import { LibraryArt } from "./LibraryArt";
import { Perch } from "./Thread";

/**
 * The sentence, a clause to a line. Each ends on something of the app's own, set in the line like a
 * word, and the last word of the one with a `mark` is what it all comes to.
 */
const CLAUSES: readonly { words: string; piece: ReactNode; mark?: boolean }[] = [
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
        <LibraryArt name="memory" box="62 22 116 97" />
      </span>
    ),
  },
  {
    words: "every command a person to ask.",
    piece: <span className="piece piece-allow">Allow once</span>,
  },
  {
    words: "Then read what changed,",
    piece: (
      <span className="piece piece-lines">
        <b className="adds" />
        <b className="cuts" />
      </span>
    ),
  },
  {
    // The two hold together: one word to the eye, and one stretch of the scroll.
    words: "line by line, in one\u00a0window.",
    mark: true,
    piece: <Perch className="statement-perch" />,
  },
];

/**
 * What the app is for, as one sentence, set as Attio sets its own: heavy, with small things in the
 * line and one word in blue. It is read at the reader's own pace: where the browser can follow the
 * scroll by itself, each word goes from pale to ink as it comes up the window. Without that, without
 * scripts and under reduced motion it stands in ink from the start.
 */
export function Statement() {
  let place = 0;
  return (
    <section className="statement wrap" aria-label="In a sentence">
      <p>
        {CLAUSES.map(({ words, piece, mark }) => {
          const all = words.split(" ");
          return (
            <Fragment key={words}>
              {place > 0 ? " " : null}
              <span className="clause">
                {all.map((word, index) => {
                  const last = index === all.length - 1;
                  return (
                    <Fragment key={word}>
                      {index > 0 ? " " : null}
                      <span
                        className={last && mark ? "ink ink-mark" : "ink"}
                        style={{ "--i": place++ } as CSSProperties}
                      >
                        {last ? (
                          // What is set in the line keeps to the word it belongs to.
                          <span className="ink-end">
                            {word}
                            <span aria-hidden="true">{piece}</span>
                          </span>
                        ) : (
                          word
                        )}
                      </span>
                    </Fragment>
                  );
                })}
              </span>
            </Fragment>
          );
        })}
      </p>
    </section>
  );
}
