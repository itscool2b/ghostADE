import { Disclosure, SectionLink } from "../ui";
import { Goal } from "./Goal";
import { Shot } from "./Shot";

const beats = [
  {
    name: "routes",
    title: "Match each task to an agent.",
    copy: "Choose an agent and model for each kind of work, or let Ghost balance cost and quality.",
    alt: "Implementation runs on Claude Code, design and infrastructure on Codex, and writing on Grok Build. Three are the person’s rules and one is Ghost’s own pick.",
  },
  {
    name: "report",
    title: "Read what’s left.",
    copy: "The runbook is ready. The diagram still needs the final topic names. Ask for a revision or queue it for later.",
    alt: "The documentation worker’s report describes the rollback steps it checked and the missing diagram.",
  },
] as const;

export function Factory() {
  return (
    <section className="story factory wrap" id="factory" aria-labelledby="factory-title">
      <h2 className="title" id="factory-title">
        Put your agents to work together.
      </h2>
      <div className="story-grid">
        <Goal />
        <div className="story-copy">
          <p>
            <strong>Give Software Factory one goal.</strong> A coordinator splits it into tasks. You
            decide what’s ready.
          </p>
          <ul>
            <li>
              <SectionLink href="#worktrees">Parallel worktrees</SectionLink>
            </li>
            <li>
              <SectionLink href="#routes">Model routing</SectionLink>
            </li>
            <li>
              <SectionLink href="#report">Worker reports</SectionLink>
            </li>
            <li>
              <SectionLink href="#report">Review and revisions</SectionLink>
            </li>
          </ul>
        </div>
      </div>
      <Disclosure className="expand" summary="Explore the Software Factory experiment">
        <p>
          Turn on Software Factory in Settings under Experiments. Give it a goal, like moving
          billing to a new queue with no downtime, and the coordinator breaks the job into tasks.
        </p>
        <div className="worker-examples">
          {beats.map(({ name, title, copy, alt }) => (
            <article key={name} id={name}>
              <h3>{title}</h3>
              <p>{copy}</p>
              <Shot name={name} detail={`${name}-detail`} alt={alt} />
            </article>
          ))}
        </div>
      </Disclosure>
    </section>
  );
}
