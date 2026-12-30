import {
  Folder,
  FolderOpen,
  FolderPlus,
  type LucideIcon,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type { Autonomy, GeneralPreferences, ProjectSummary } from "../bindings";
import type { RowMenuItem } from "../components/RowMenu";
import type { InterfaceStorage } from "./chatInterface";

/** What stands in a project's place for a chat without a folder. */
export const NO_FOLDER = "No folder";

/** "No folder" as a choice of New chat's, beside the ids of folders, which are never this word. */
export const LOOSE = "loose";

const PLACE = "ghost.new-chat-place.";

/**
 * Where the last chat New chat made on this device works, per profile: a project folder's id, or
 * `LOOSE`. New chat opens there again, and the very first time without a folder. A project that was
 * just added counts as well: whoever adds one means to work in it. A storage that fails keeps
 * nothing, which is the first time again.
 */
export class LastPlace {
  readonly #storage: InterfaceStorage | null;

  constructor(storage: InterfaceStorage | null) {
    this.#storage = storage;
  }

  of(profile: string): string {
    try {
      return this.#storage?.getItem(PLACE + profile) || LOOSE;
    } catch {
      return LOOSE;
    }
  }

  set(profile: string, place: string): void {
    try {
      if (place === LOOSE) this.#storage?.removeItem(PLACE + profile);
      else this.#storage?.setItem(PLACE + profile, place);
    } catch {
      /* Full or blocked: New chat opens without a folder. */
    }
  }

  /** This project was just added, or chosen as the first one in setup. */
  added(profile: string, project: Pick<ProjectSummary, "folders">): void {
    const folder = project.folders[0];
    if (folder) this.set(profile, folder.id);
  }
}

export const lastPlace = new LastPlace(typeof localStorage === "undefined" ? null : localStorage);

/**
 * The access a new chat starts on, as the core sets it: what the person chose for new chats, and
 * for a chat without a folder "Allow edits" for as long as they never chose.
 */
export function startingAccess(
  general: Pick<GeneralPreferences, "default_autonomy" | "default_autonomy_chosen">,
  withoutFolder: boolean,
): Autonomy {
  return withoutFolder && !general.default_autonomy_chosen ? "auto_edit" : general.default_autonomy;
}

/** What a chat without a folder can do beside what every chat can (LooseChatDialogs.tsx). */
export type LooseAct = "move" | "project" | "files" | "delete";

interface LooseEntry {
  readonly act: LooseAct;
  readonly label: string;
  /** What it does, where there is room to say so. */
  readonly detail: string;
  readonly icon: LucideIcon;
}

const MOVE: LooseEntry = {
  act: "move",
  label: "Move to a project…",
  detail: "The chat goes on there and remembers everything",
  icon: FolderOpen,
};

const HERE: readonly LooseEntry[] = [
  {
    act: "project",
    label: "Make it a project…",
    detail: "Its folder becomes a project, with this chat in it",
    icon: FolderPlus,
  },
  {
    act: "files",
    label: "Show its files",
    detail: "The folder Ghost made for this chat",
    icon: Folder,
  },
];

/**
 * The two ways such a chat turns into real work, and its files: in its row's menu, in the open
 * chat's More menu and in the palette. Moving is offered while there is a project to move to.
 */
export function looseActs(projects: number): readonly LooseEntry[] {
  return projects > 0 ? [MOVE, ...HERE] : HERE;
}

/**
 * Its row's menu: those, what every chat has (its name, pin and archive are one entry), and deleting
 * it after a line.
 */
export function looseChatItems(
  /** How many projects it could move to. */
  projects: number,
  act: (what: LooseAct) => void,
  /** Opens "Chat options". */
  options?: () => void,
): RowMenuItem[] {
  return [
    ...looseActs(projects).map((entry) => ({
      label: entry.label,
      icon: entry.icon,
      testId: `loose-${entry.act}`,
      onSelect: () => act(entry.act),
    })),
    ...(options
      ? [
          {
            label: "Chat options…",
            icon: SlidersHorizontal,
            testId: "loose-options",
            onSelect: options,
          },
        ]
      : []),
    { label: "delete", separator: true },
    {
      label: "Delete chat…",
      icon: Trash2,
      testId: "loose-delete",
      danger: true,
      onSelect: () => act("delete"),
    },
  ];
}
