/**
 * Which terminals each chat's docked panel had open, kept so that after Ghost restarts the
 * panel can offer them back. Only the shell, the tab's name and whether Run was going are kept:
 * never a command, never output (the panel says output is not saved, and it is not).
 */
import type { ProjectShell, ProjectShellChoice } from "../bindings";

/** A shell as the New terminal menu names it. What it runs is for Rust to say, every time. */
export type OfferedShell = Pick<ProjectShellChoice, "id" | "label">;

export type RememberedTab =
  | {
      readonly kind: "shell";
      readonly shell: ProjectShell;
      readonly title: string;
      /** The person named it; otherwise the shell's own numbered name comes back. */
      readonly named: boolean;
    }
  | { readonly kind: "run" };

export interface RememberedPanel {
  readonly tabs: readonly RememberedTab[];
  /** The panel was showing, so it shows again with the offer. */
  readonly open: boolean;
  readonly savedAt: number;
}

export interface TerminalMemory {
  read(chatId: string): RememberedPanel | null;
  /** `null` forgets the chat's panel. */
  write(chatId: string, panel: RememberedPanel | null): void;
  /**
   * The shells this computer had when a terminal was last opened. A panel shows its menu from the
   * start with them, and has them from Rust again with its first terminal.
   */
  shells(): readonly OfferedShell[];
  keepShells(shells: readonly OfferedShell[]): void;
}

const PREFIX = "auracode.terminals.";
const SHELLS_KEY = "ghost.terminal-shells";
/** An offer older than this is no longer what anyone expects back. */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const SHELLS: ReadonlySet<string> = new Set([
  "login",
  "power_shell",
  "command_prompt",
  "zsh",
  "bash",
  "git_bash",
  "pwsh",
  "wsl",
]);
const MAX_TABS = 8;
const MAX_TITLE = 40;

/** A stored panel, checked field by field: anything malformed or stale reads as nothing. */
export function parseRemembered(text: string | null, now: number): RememberedPanel | null {
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { tabs, open, savedAt } = value as Record<string, unknown>;
  if (!Array.isArray(tabs) || typeof savedAt !== "number" || now - savedAt > MAX_AGE_MS)
    return null;
  const kept: RememberedTab[] = [];
  for (const tab of tabs.slice(0, MAX_TABS)) {
    if (typeof tab !== "object" || tab === null) continue;
    const entry = tab as Record<string, unknown>;
    if (entry.kind === "run") kept.push({ kind: "run" });
    else if (
      entry.kind === "shell" &&
      typeof entry.shell === "string" &&
      SHELLS.has(entry.shell) &&
      typeof entry.title === "string" &&
      entry.title.length > 0 &&
      entry.title.length <= MAX_TITLE
    )
      kept.push({
        kind: "shell",
        shell: entry.shell as ProjectShell,
        title: entry.title,
        named: entry.named === true,
      });
  }
  return kept.length > 0 ? { tabs: kept, open: open === true, savedAt } : null;
}

/** The stored shells, checked field by field like the panels: what this build does not know is left out. */
export function parseShells(text: string | null): readonly OfferedShell[] {
  if (!text) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const kept = new Map<string, OfferedShell>();
  for (const entry of value.slice(0, SHELLS.size)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, label } = entry as Record<string, unknown>;
    if (
      typeof id === "string" &&
      SHELLS.has(id) &&
      typeof label === "string" &&
      label.length > 0 &&
      label.length <= MAX_TITLE
    )
      kept.set(id, { id: id as ProjectShell, label });
  }
  return [...kept.values()];
}

/** The window's own storage; a page without one (tests, a locked-down webview) remembers nothing. */
export const localTerminalMemory: TerminalMemory = {
  read: (chatId) => {
    try {
      return parseRemembered(window.localStorage.getItem(PREFIX + chatId), Date.now());
    } catch {
      return null;
    }
  },
  write: (chatId, panel) => {
    try {
      if (panel === null || panel.tabs.length === 0)
        window.localStorage.removeItem(PREFIX + chatId);
      else window.localStorage.setItem(PREFIX + chatId, JSON.stringify(panel));
    } catch {
      // Storage full or unavailable: the next run simply has nothing to offer.
    }
  },
  shells: () => {
    try {
      return parseShells(window.localStorage.getItem(SHELLS_KEY));
    } catch {
      return [];
    }
  },
  keepShells: (shells) => {
    try {
      window.localStorage.setItem(
        SHELLS_KEY,
        JSON.stringify(shells.map(({ id, label }) => ({ id, label }))),
      );
    } catch {
      // The menu comes with the first terminal then, as it does on a new computer.
    }
  },
};

/** "PowerShell, Tests and Run": what the offer names. */
export function rememberedNames(tabs: readonly RememberedTab[]): string {
  const names = tabs.map((tab) => (tab.kind === "run" ? "Run" : tab.title));
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
