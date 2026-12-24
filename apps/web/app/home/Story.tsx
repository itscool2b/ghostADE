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
        <ChapterList />
      </div>
      <div className="split-stage">
        <Perch className="split-perch" />
        <ChapterScenes />
      </div>
    </Chapters>
  );
}

/**
 * One story: its statement and a paragraph beside it, a stage where the app plays the scene, and
 * under it the smaller things that belong to it.
 */
export function Story({
  id,
  title,
  lead,
  stage,
  perch,
  children,
}: {
  id: string;
  title: string;
  lead: ReactNode;
  stage: ReactNode;
  /** Where on the stage's rim the ghost sits. */
  perch: "left" | "right";
  children: ReactNode;
}) {
  return (
    <section className="story wrap" id={id} aria-labelledby={`${id}-title`} data-zone="">
      <div className="story-head">
        <h2 className="title" id={`${id}-title`} data-reveal="rise">
          {title}
        </h2>
        <p className="lead" data-reveal="rise">
          {lead}
        </p>
      </div>
      <div className="stage">
        <Perch className={`stage-perch stage-perch-${perch}`} />
        {stage}
      </div>
      <div className="story-cards">{children}</div>
    </section>
  );
}

/** A smaller part of a story: a scene on a card of its own, and what it says under it. */
export function StoryCard({
  id,
  title,
  text,
  children,
}: {
  id?: string;
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <article className="story-card" id={id} data-reveal="rise">
      <div className="card-stage">{children}</div>
      <h3>{title}</h3>
      <p>{text}</p>
    </article>
  );
}
