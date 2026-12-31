import { describe, expect, it } from "vitest";
import type { ProjectFolder } from "../../bindings";
import { folderChoices } from "./folderChoices";

const folder = (id: string, name: string, more: Partial<ProjectFolder> = {}): ProjectFolder => ({
  id,
  project_id: "project",
  display_name: name,
  path: `/code/${name}`,
  folder_state: "ok",
  unavailable_reason: null,
  kind: "local",
  git_remote_url: null,
  git_default_branch: null,
  ...more,
});
const shown = (projects: Parameters<typeof folderChoices>[0]) =>
  folderChoices(projects).map(({ value, label, note, disabled, title }) => ({
    value,
    words: note ? `${label} / ${note}` : label,
    disabled,
    title,
  }));

describe("projects' folders as rows", () => {
  it("says the folder's name only where it tells more than the project's", () => {
    expect(
      shown([
        { name: "Shop", folders: [folder("a", "shop")] },
        { name: "Harbor", folders: [folder("b", "harbor-app")] },
        { name: "Atlas", folders: [folder("c", "atlas"), folder("d", "docs")] },
      ]),
    ).toEqual([
      { value: "a", words: "Shop", disabled: false, title: "/code/shop" },
      { value: "b", words: "Harbor / harbor-app", disabled: false, title: "/code/harbor-app" },
      { value: "c", words: "Atlas / atlas", disabled: false, title: "/code/atlas" },
      { value: "d", words: "Atlas / docs", disabled: false, title: "/code/docs" },
    ]);
  });

  it("shows a folder that is not here and offers none of it", () => {
    expect(
      shown([
        { name: "Shop", folders: [folder("a", "shop", { folder_state: "missing", path: null })] },
        { name: "Harbor", folders: [folder("b", "app", { folder_state: "missing" })] },
        { name: "Empty", folders: [] },
      ]),
    ).toEqual([
      { value: "a", words: "Shop / not available here", disabled: true, title: undefined },
      { value: "b", words: "Harbor / app, not available here", disabled: true, title: "/code/app" },
    ]);
  });
});
