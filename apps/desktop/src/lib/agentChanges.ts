import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri } from "./ipc";

/** The window event Rust sends when an agent's entry may read differently (commands.rs). */
export const AGENTS_CHANGED = "auracode-agents-changed";

export function onAgentsChanged(changed: () => void): () => void {
  if (!inTauri()) return () => {};
  let disposed = false;
  let stop: UnlistenFn | null = null;
  void listen(AGENTS_CHANGED, () => {
    if (!disposed) changed();
  })
    .then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    })
    .catch(() => {});
  return () => {
    disposed = true;
    stop?.();
    stop = null;
  };
}
