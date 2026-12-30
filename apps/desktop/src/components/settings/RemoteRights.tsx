import type { ReactNode } from "react";
import type { RemoteBotRights } from "../../bindings";
import {
  FIRST_RIGHTS,
  has,
  missing,
  projectsLabel,
  type RightId,
  right,
  rightLine,
  withRight,
} from "../../lib/botRights";
import type { RemoteProject } from "../../lib/remote";
import { Select } from "../Select";
import { Switch } from "./SettingsRow";

/** One row of a card in a dialog: a name, its line, and what it is changed with. */
export function RightRow({
  name,
  line,
  children,
}: {
  readonly name: string;
  readonly line: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="g-card-row">
      <div className="g-card-text">
        <div>
          <span className="g-card-name">{name}</span>
          <span className="g-card-line">{line}</span>
        </div>
      </div>
      {children}
    </div>
  );
}

/**
 * What a bot link may do, as switches (lib/botRights.ts has their names, their order and their
 * words). One that is nothing without another says so and waits for it, and keeps what was chosen.
 */
export function RemoteRights({
  rights,
  projects,
  ids = FIRST_RIGHTS,
  onChange,
  children,
}: {
  readonly rights: RemoteBotRights;
  readonly projects: readonly RemoteProject[];
  readonly ids?: readonly RightId[];
  readonly onChange: (rights: RemoteBotRights) => void;
  /** Rows of its own under them. */
  readonly children?: ReactNode;
}) {
  return (
    <div className="g-card bot-rights" data-testid="bot-rights">
      {ids.map((id) => (
        <RightRow key={id} name={right(id).name} line={rightLine(rights, id)}>
          <Switch
            label={right(id).name}
            checked={has(rights, id)}
            disabled={missing(rights, id) !== null}
            testId={`bot-right-${id}`}
            onChange={(on) => onChange(withRight(rights, id, on))}
          />
        </RightRow>
      ))}
      {projects.length > 0 ? (
        <RightRow name="Projects" line="Which ones it can see.">
          <ProjectsPick
            chosen={rights.projects}
            projects={projects}
            onChange={(chosen) => onChange({ ...rights, projects: chosen })}
          />
        </RightRow>
      ) : null}
      {children}
    </div>
  );
}

/** Every project, new ones too, or the ones that were picked. */
export function ProjectsPick({
  chosen,
  projects,
  onChange,
}: {
  /** The picked ones, by id; none for every project. */
  readonly chosen: readonly string[] | null;
  readonly projects: readonly RemoteProject[];
  readonly onChange: (chosen: string[] | null) => void;
}) {
  return (
    <Select
      className="g-button g-button-28 bot-projects"
      aria-label="Projects"
      data-testid="bot-projects"
      value=""
      many={{ values: chosen ?? [""], says: projectsLabel(chosen, projects) }}
      onChange={(event) => {
        const id = event.currentTarget.value;
        if (!id) return onChange(chosen === null ? [] : null);
        const picked = chosen ?? [];
        onChange(picked.includes(id) ? picked.filter((one) => one !== id) : [...picked, id]);
      }}
    >
      <option value="">All projects, new ones too</option>
      {projects.map((project) => (
        <option key={project.id} value={project.id}>
          {project.name}
        </option>
      ))}
    </Select>
  );
}
