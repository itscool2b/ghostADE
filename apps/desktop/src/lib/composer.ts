import {
  type ComposerAttachment,
  type ComposerDraft,
  type ComposerInput,
  commands,
  type FileMention,
  type ProjectFilePreview,
  type PromptAck,
  type SteeringAck,
} from "../bindings";
import type { ChatImagesApi } from "./chatImages";
import { type DictationApi, dictationApi } from "./dictation";
import { settle } from "./ipc";

export type ComposerContext = Pick<
  ComposerInput,
  "attachments" | "mentions" | "annotations" | "issues"
>;

/** UI orchestration only. Rust validates, stores, normalizes and resolves every context item. */
export interface ComposerTransport {
  readonly dictation?: DictationApi;
  file?(chatId: string, path: string): Promise<ProjectFilePreview>;
  draft(chatId: string): Promise<ComposerDraft>;
  saveDraft(chatId: string, input: ComposerInput): Promise<void>;
  pick(chatId: string): Promise<ComposerAttachment | string[] | null>;
  import(chatId: string, path: string): Promise<ComposerAttachment>;
  text?(chatId: string, id: string): Promise<string>;
  /** Files supplied by the clipboard or images prepared in Ghost. */
  paste(chatId: string, bytes: number[], name?: string): Promise<ComposerAttachment>;
  mentions(chatId: string, query: string): Promise<FileMention[]>;
  send(chatId: string, input: ComposerInput): Promise<PromptAck>;
  steer?(chatId: string, expectedTurnId: string, input: ComposerInput): Promise<SteeringAck>;
}

export const composerApi: ComposerTransport = {
  dictation: dictationApi,
  file: async (id, path) => settle(commands.projectFilePreview(id, path)),
  draft: async (id) => settle(commands.composerDraft(id)),
  saveDraft: async (id, input) => {
    await settle(commands.composerSaveDraft(id, input));
  },
  pick: async () => settle(commands.composerPick()),
  text: async (id, file) => settle(commands.composerText(id, file)),
  import: async (id, path) => settle(commands.composerImport(id, path)),
  paste: async (id, bytes, name) => settle(commands.composerPaste(id, bytes, name ?? null)),
  mentions: async (id, query) => settle(commands.composerMentions(id, query)),
  send: async (id, input) => settle(commands.composerSend(id, input)),
  steer: async (id, turn, input) => settle(commands.composerSteer(id, turn, input)),
};

/** The same message box, with a temporary selection until the new chat has its own id. */
export interface StagingTransport extends ComposerTransport {
  readonly images: ChatImagesApi;
  finish(chatId: string | null, id: string): Promise<ComposerAttachment | null>;
}

export const stagingApi: StagingTransport = {
  ...composerApi,
  import: async (_, path) => settle(commands.composerStage(path, null, null)),
  paste: async (_, bytes, name) => settle(commands.composerStage(null, bytes, name ?? null)),
  text: async (_, id) => settle(commands.composerText(null, id)),
  finish: async (chatId, id) => settle(commands.composerFinishStaged(chatId, id)),
  images: {
    list: async () => ({ images: [], annotations: [] }),
    preview: async (_, source, full) => {
      if (source.type !== "attachment") throw new Error("Select an image to preview.");
      return settle(commands.composerStagedPreview(source.id, full));
    },
  },
};
