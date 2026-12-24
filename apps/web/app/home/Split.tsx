import type { ReactNode } from "react";
import { type Chapter, ChapterList, ChapterScenes, Chapters } from "./Chapters";
import { Perch } from "./Thread";

/**
 * A part on one screen: its statement, a line about it and three chapters at one side, and the
 * stage the chosen one plays on at the other. The ghost sits on the stage's rim.
 */
export function Split({
  id,
  title,
  lead,
  chapters,
  mirrored = false,
}: {
  id: string;
  title: string;
  lead: ReactNode;
  chapters: readonly Chapter[];
  /** The stage comes first. */
  mirrored?: boolean;
}) {
  return (
    <Chapters
      id={id}
      chapters={chapters}
      className={mirrored ? "split split-mirrored wrap" : "split wrap"}
      fresh
    >
      <div className="split-copy">
        <div>
          <h2 className="title" id={`${id}-title`} data-reveal="rise">
            {title}
          </h2>
          <p className="lead" data-reveal="rise">
            {lead}
          </p>
        </div>
        <ChapterList again />
      </div>
      <div className="split-stage">
        <Perch className="split-perch" />
        <ChapterScenes />
      </div>
    </Chapters>
  );
}
