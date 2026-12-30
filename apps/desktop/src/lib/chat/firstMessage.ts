import type { ComposerAttachment, IssuePick } from "../../bindings";
import type { StagingTransport } from "../composer";
import { errorMessage } from "../errors";

interface FirstMessage {
  readonly text: string;
  readonly attachments: ComposerAttachment[];
  readonly issues?: IssuePick[];
  readonly error?: string;
}

const held = new Map<string, Promise<FirstMessage>>();

/** Transfer reviewed bytes only after Create succeeds. Never send a partial selection. */
async function transfer(
  chatId: string,
  text: string,
  staged: readonly ComposerAttachment[],
  api: Pick<StagingTransport, "finish">,
): Promise<FirstMessage> {
  const attachments: ComposerAttachment[] = [];
  const failed: string[] = [];
  for (const file of staged) {
    try {
      const saved = await api.finish(chatId, file.id);
      if (!saved) throw new Error("Attach the original file again.");
      if (!attachments.some((item) => item.id === saved.id)) attachments.push(saved);
    } catch (error) {
      failed.push(`${file.name}. ${errorMessage(error)}`);
      void api.finish(null, file.id).catch(() => {});
    }
  }
  return failed.length
    ? { text, attachments, error: `Message kept as a draft. Could not attach ${failed.join(" ")}` }
    : { text, attachments };
}

export function holdFirstMessage(
  chatId: string,
  text: string,
  selection?: {
    issue?: IssuePick | null;
    files: readonly ComposerAttachment[];
    api: Pick<StagingTransport, "finish">;
  },
): void {
  const issue = selection?.issue;
  if (!text.trim() && !selection?.files.length && !issue) return;
  const first = selection?.files.length
    ? transfer(chatId, text, selection.files, selection.api)
    : Promise.resolve({ text, attachments: [] });
  held.set(chatId, issue ? first.then((message) => ({ ...message, issues: [issue] })) : first);
}

/** The words held for `chatId`, once: a second call answers null. */
export function takeFirstMessage(chatId: string): Promise<FirstMessage> | null {
  const text = held.get(chatId) ?? null;
  held.delete(chatId);
  return text;
}
