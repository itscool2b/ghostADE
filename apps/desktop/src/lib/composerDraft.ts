import type { ComposerAnnotation, ComposerAttachment, ComposerInput, IssuePick } from "../bindings";
import type { ComposerTransport } from "./composer";
import { settleDictation } from "./dictation";
import { errorMessage } from "./errors";

interface DraftState {
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly annotations: readonly ComposerAnnotation[];
  readonly issues: readonly IssuePick[];
  readonly mentions: readonly string[];
  readonly ready: boolean;
  readonly error: string | null;
}

/** Keeps an editor alive across view changes; Rust owns its durable copy. Writes are serialized. */
export class ComposerDraftStore {
  #state: DraftState = {
    text: "",
    attachments: [],
    annotations: [],
    issues: [],
    mentions: [],
    ready: false,
    error: null,
  };
  readonly #listeners = new Set<() => void>();
  /** What was written before the draft was there. */
  readonly #typed: ((text: string) => string)[] = [];
  #dirty = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #saving: Promise<void> | null = null;
  #loading: Promise<void> | null = null;
  constructor(
    readonly chatId: string | undefined,
    readonly api: ComposerTransport | undefined,
  ) {
    if (!chatId || !api) this.#state = { ...this.#state, ready: true };
    else void this.load();
  }
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0) void this.flush();
    };
  };
  readonly getSnapshot = () => this.#state;
  get disposable() {
    return (
      this.#listeners.size === 0 &&
      !this.#dirty &&
      !this.#saving &&
      !this.#loading &&
      this.#typed.length === 0
    );
  }
  get saved() {
    return !this.#dirty && !this.#saving;
  }
  #emit(state: DraftState) {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  /** Settles once the draft is there, or has said why it is not. */
  load(): Promise<void> {
    if (!this.api || !this.chatId || this.#state.ready) return Promise.resolve();
    if (this.#loading) return this.#loading;
    this.#loading = this.#read(this.api, this.chatId).finally(() => {
      this.#loading = null;
    });
    return this.#loading;
  }
  async #read(api: ComposerTransport, chatId: string): Promise<void> {
    try {
      const draft = await api.draft(chatId);
      const text = this.#typed.splice(0).reduce((text, next) => next(text), draft.input.text);
      if (text !== draft.input.text) this.#save();
      this.#emit({
        text,
        attachments: draft.files,
        issues: draft.input.issues ?? [],
        mentions: draft.input.mentions,
        annotations: draft.input.annotations ?? [],
        ready: true,
        error: null,
      });
    } catch (error) {
      this.#emit({
        ...this.#state,
        error: `Could not open the saved draft. ${errorMessage(error)}`,
      });
    }
  }
  update(
    change: Partial<
      Pick<DraftState, "text" | "attachments" | "mentions" | "annotations" | "issues">
    >,
  ) {
    if (!this.#state.ready) return;
    this.#emit({ ...this.#state, ...change });
    this.#save();
  }
  #save() {
    this.#dirty = true;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.flush();
    }, 200);
  }
  /**
   * What was written for this chat while it had no message box (TypingAhead.tsx): `next` makes the
   * text that one would hold then.
   */
  type(next: (text: string) => string) {
    if (!this.#state.ready) this.#typed.push(next);
    else if (next(this.#state.text) !== this.#state.text)
      this.update({ text: next(this.#state.text) });
  }
  addAnnotation(note: ComposerAnnotation) {
    const current = this.#state;
    if (!current.ready) throw new Error("Wait for the saved draft to open.");
    if (current.attachments.length + current.annotations.length >= 8)
      throw new Error("Send up to eight attachments and selections at a time.");
    this.update({
      annotations: [...current.annotations, { ...note }],
    });
  }
  /** An initial send can fail while the editor is opening or the next message is being typed. */
  recoverFirst(
    text: string,
    files: readonly ComposerAttachment[],
    issues: readonly IssuePick[] = [],
  ) {
    if (!this.#state.ready) {
      const stop = this.subscribe(() => {
        if (!this.#state.ready) return;
        stop();
        this.recoverFirst(text, files, issues);
      });
      return;
    }
    const items = new Map([...files, ...this.#state.attachments].map((item) => [item.id, item]));
    this.update({
      text: [text, this.#state.text].filter(Boolean).join("\n\n"),
      attachments: [...items.values()],
      issues: [...issues, ...this.#state.issues],
    });
    void this.flush();
  }
  input(): ComposerInput {
    return {
      text: this.#state.text,
      attachments: this.#state.attachments.map((item) => item.id),
      mentions: [...this.#state.mentions],
      ...(this.#state.issues.length ? { issues: [...this.#state.issues] } : {}),
      ...(this.#state.annotations.length ? { annotations: [...this.#state.annotations] } : {}),
    };
  }
  /** A send may finish after the user switches chats or continues editing the draft. */
  consume(sent: ComposerInput, onlyMatching = false) {
    if (onlyMatching && JSON.stringify(this.input()) !== JSON.stringify(sent)) return;
    this.update({
      text: this.#state.text === sent.text ? "" : this.#state.text,
      issues: this.#state.issues.filter((item) => !sent.issues?.includes(item)),
      annotations: this.#state.annotations.filter((item) => !sent.annotations?.includes(item)),
      attachments: this.#state.attachments.filter((item) => !sent.attachments.includes(item.id)),
      mentions: this.#state.mentions.filter((path) => !sent.mentions.includes(path)),
    });
    void this.flush();
  }
  async flush(): Promise<void> {
    clearTimeout(this.#timer);
    if (this.#saving) return this.#saving;
    if (!this.api || !this.chatId || !this.#dirty || !this.#state.ready) return;
    this.#saving = (async () => {
      while (this.#dirty) {
        this.#dirty = false;
        const input = this.input();
        try {
          await this.api?.saveDraft(this.chatId as string, input);
          if (this.#state.error) this.#emit({ ...this.#state, error: null });
        } catch (error) {
          this.#dirty = true;
          this.#emit({ ...this.#state, error: `Draft has not been saved. ${errorMessage(error)}` });
          break;
        }
      }
    })().finally(() => {
      this.#saving = null;
    });
    return this.#saving;
  }
}

const drafts = new WeakMap<ComposerTransport, Map<string, ComposerDraftStore>>();
/**
 * Saves every draft, before the app quits or opens another profile. Words still being dictated
 * are part of one: they settle into it first.
 */
export async function flushComposerDrafts(api: ComposerTransport): Promise<boolean> {
  await settleDictation();
  const stores = [...(drafts.get(api)?.values() ?? [])];
  await Promise.all(stores.map((store) => store.flush()));
  return stores.every((store) => store.saved);
}
export function composerDraft(chatId: string | undefined, api: ComposerTransport | undefined) {
  if (!chatId || !api) return new ComposerDraftStore(chatId, api);
  let cache = drafts.get(api);
  if (!cache) {
    cache = new Map();
    drafts.set(api, cache);
  }
  const existing = cache.get(chatId);
  if (existing) return existing;
  if (cache.size >= 64)
    for (const [id, value] of cache) {
      if (value.disposable) cache.delete(id);
      if (cache.size < 64) break;
    }
  const store = new ComposerDraftStore(chatId, api);
  cache.set(chatId, store);
  return store;
}
