import type { ReactNode } from "react";
import { Perch } from "./Thread";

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
