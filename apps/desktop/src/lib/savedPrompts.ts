import { useEffect, useState } from "react";
import {
  type ConfigValue,
  commands,
  type PromptCommand,
  type SavedPrompt,
  type SessionLists,
  type StartChoices,
} from "../bindings";
import { errorMessage } from "./errors";
import { inTauri, settle } from "./ipc";

export type SavePrompt = Extract<PromptCommand, { type: "save" }>;
export type PromptScope = {
  project: string | null;
  projectName: string | null;
  agent: string | null;
  choices: StartChoices;
  apply?: (agent: string, choices: StartChoices) => Promise<string | null> | string | null;
  fresh?: boolean;
  capture?: () => StartChoices;
};

export const suggestions = [
  {
    name: "Review my changes",
    text: "Review my changes to {file}. Start with the most serious bug and explain how to reproduce it.",
  },
  {
    name: "Explain this repository",
    text: "Walk me through how {feature} works in this repository. Point to the files I should read first.",
  },
  {
    name: "Write release notes",
    text: "Write release notes since {tag}. Group related changes and flag anything that needs a migration.",
  },
];

export interface Blank {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

/** Parse once. Replacement text, including another {name}, stays literal. See saved_prompts.rs. */
export function fillPrompt(text: string, values: Readonly<Record<string, string>> = {}) {
  const blanks: Blank[] = [];
  const missing = new Set<string>();
  let filled = "";
  for (let i = 0; i < text.length; ) {
    if (text.startsWith("{{", i)) {
      const end = text.indexOf("}}", i + 2);
      if (end < 0) {
        filled += "{";
        i += 2;
      } else {
        filled += text.slice(i + 1, end + 1);
        i = end + 2;
      }
      continue;
    }
    if (text[i] === "{" && text[i - 1] !== "$") {
      const end = text.indexOf("}", i + 1);
      const name = end < 0 ? "" : text.slice(i + 1, end);
      if (name === name.trim() && /^[\p{L}\p{N} _.-]{1,40}$/u.test(name)) {
        blanks.push({ name, start: i, end: end + 1 });
        const value = Object.hasOwn(values, name) ? values[name] : undefined;
        if (value?.trim()) filled += value;
        else missing.add(name);
        i = end + 1;
        continue;
      }
    }
    filled += text[i++];
  }
  return { filled, blanks, missing: [...missing] };
}

export function promptSettings(lists: SessionLists | null): StartChoices {
  if (!lists) return {};
  const options: Record<string, ConfigValue> = {};
  for (const { id, category, kind, pending } of lists.options) {
    if (!["model", "effort", "speed"].includes(category)) continue;
    options[id] =
      pending ??
      (kind.type === "select"
        ? { type: "choice", value: kind.current }
        : { type: "toggle", value: kind.current });
  }
  return {
    options,
    access: lists.controls?.access?.requested ?? `legacy:${lists.autonomy.requested}`,
  };
}

export function promptFile(markdown: string) {
  const lines = markdown
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const first = lines[0]?.trim();
  const name = first?.startsWith("# ") ? first.slice(2).trim() : "";
  const text = lines.slice(1).join("\n").replace(/^\n/, "");
  if (
    !name ||
    [...name].length > 60 ||
    !text.trim() ||
    text.includes("\0") ||
    new TextEncoder().encode(text).length > 32768
  ) {
    throw new Error("Choose a Markdown file with a # heading and up to 32 KB of text.");
  }
  if (/^\s*[!/]/.test(text))
    throw new Error("Import a message that starts with words, without a command.");
  return { name, text };
}

let preview: SavedPrompt[] = [];
const changed = "ghost-saved-prompts-changed";

/** Browser fixtures stay in memory. Only the native app can write to the active profile. */
export async function promptAction(command: PromptCommand): Promise<SavedPrompt[]> {
  if (inTauri()) {
    const rows = await settle(commands.savedPrompts(command));
    if (command.type === "save" || command.type === "delete")
      window.dispatchEvent(new Event(changed));
    return rows;
  }
  if (command.type === "list")
    return preview.filter(
      (p) => command.all || !p.project_id || p.project_id === command.project_id,
    );
  if (command.type === "used") {
    preview = preview
      .map((p) => (p.id === command.id ? { ...p, uses: p.uses + 1 } : p))
      .sort((a, b) => b.uses - a.uses);
    return [];
  }
  const previous = preview.find((p) => p.id === command.id);
  preview = preview.filter((p) => p.id !== command.id);
  if (command.type === "save") {
    preview.unshift({
      ...command,
      id: command.id ?? crypto.randomUUID(),
      uses: previous?.uses ?? 0,
    });
    preview.sort((a, b) => b.uses - a.uses);
  }
  window.dispatchEvent(new Event(changed));
  return preview;
}

export async function exportPrompt(prompt: SavedPrompt) {
  if (inTauri()) return settle(commands.savedPromptExport(prompt.id));
  const file = new Blob([`# ${prompt.name}\n\n${prompt.text}`], { type: "text/markdown" });
  const anchor = document.createElement("a");
  const url = URL.createObjectURL(file);
  anchor.href = url;
  anchor.download = "ghost-prompt.md";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return anchor.download;
}

export function useSavedPrompts(project: string | null, all = false, enabled = true) {
  const [state, set] = useState<{
    scope: string | null;
    all: boolean;
    rows: SavedPrompt[];
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let revision = 0;
    const load = () => {
      const turn = ++revision;
      void promptAction({ type: "list", project_id: project, all }).then(
        (rows) => {
          if (turn === revision) set({ scope: project, all, rows });
        },
        (err) => {
          if (turn === revision) set({ scope: project, all, rows: [], error: errorMessage(err) });
        },
      );
    };
    load();
    window.addEventListener(changed, load);
    return () => {
      revision++;
      window.removeEventListener(changed, load);
    };
  }, [project, all, enabled]);
  // Never show the previous project's rows, even for the frame before the next answer.
  return enabled && state?.scope === project && state.all === all
    ? state
    : { rows: [], error: undefined };
}
