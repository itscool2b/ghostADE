import { Folder } from "lucide-react";
import type { ProjectSummary } from "../../bindings";
import type { SelectChoice } from "../Select";

/** Whether two names read as one: a project is named after its folder unless somebody renamed it. */
const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/**
 * The folders of projects as a dropdown's rows, one a folder: the project's name, and beside it the
 * folder's own where that says more. A folder that is not on this computer is shown and not offered.
 */
export function folderChoices(
  projects: readonly Pick<ProjectSummary, "name" | "folders">[],
): SelectChoice[] {
  return projects.flatMap((project) =>
    project.folders.map((folder) => {
      const here = folder.folder_state === "ok";
      const notes = [
        project.folders.length > 1 || !same(folder.display_name, project.name)
          ? folder.display_name
          : null,
        here ? null : "not available here",
      ].filter((note) => note !== null);
      return {
        value: folder.id,
        label: project.name,
        disabled: !here,
        icon: <Folder size={16} aria-hidden="true" />,
        ...(notes.length > 0 ? { note: notes.join(", ") } : {}),
        ...(folder.path ? { title: folder.path } : {}),
      };
    }),
  );
}
