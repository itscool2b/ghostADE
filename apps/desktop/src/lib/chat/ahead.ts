import type { StorageStatus } from "../../bindings";
import { composerDraft } from "../composerDraft";
import { atMost, ChatStore } from "./chatStore";
import type { Transport } from "./transport";

/**
 * How long what stands in the pane stays for a chat that has not answered: as long as anything may
 * take before it is said to be coming (`--g-wait`, tokens.css). The chat then opens and says so.
 */
export const AHEAD_MS = 300;

/** New chat stays longer for the chat it has made: its own Send says that it is starting. */
export const MADE_MS = 3000;

/**
 * Joins a chat before its view is drawn, and asks for what its message box holds: the view is then
 * whole from its first frame. A view that joined its chat itself stood empty until the answer came,
 * two or three frames at every change of chat and a quarter of a second on a slow Mac. `ready`
 * settles once the chat can be drawn, or was waited for long enough.
 */
export function openAhead(
  chatId: string,
  transport: Transport,
  storage: StorageStatus | null,
  ms = AHEAD_MS,
): { readonly store: ChatStore; readonly ready: Promise<void> } {
  const store = new ChatStore(chatId, transport);
  const opening = store.open();
  // As its view would say it at once: a change of it is what a failed join is tried again for.
  if (storage !== null) store.storageChanged(storage);
  const draft = composerDraft(chatId, transport.composer).load();
  return { store, ready: atMost(Promise.all([opening, draft]), ms) };
}
