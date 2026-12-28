import {
  type ChatImageContext,
  type ChatImagePreview,
  type ChatImageSource,
  commands,
  type MessageMedia,
} from "../bindings";
import { settle } from "./ipc";

export interface ChatImagesApi {
  list(chatId: string, context: ChatImageContext): Promise<MessageMedia>;
  preview(chatId: string, source: ChatImageSource, full: boolean): Promise<ChatImagePreview>;
}

export const chatImagesApi: ChatImagesApi = {
  list: (id, context) => settle(commands.chatMessageImages(id, context)),
  preview: (id, source, full) => settle(commands.chatImagePreview(id, source, full)),
};

export function imageSource(path: string): ChatImageSource {
  return /^aura-image:[a-f0-9]{64}$/.test(path)
    ? { type: "stored", sha256: path.slice("aura-image:".length) }
    : { type: "project", path };
}

type Preview = { readonly url: string; readonly width: number; readonly height: number };
type Entry = {
  readonly chatId: string;
  /** A file in the project, which can change behind its name. The others never do. */
  readonly file: boolean;
  users: number;
  value?: Preview;
  promise: Promise<Preview>;
};

const named = (chatId: string, source: ChatImageSource, full: boolean) =>
  JSON.stringify([chatId, source, full]);

/**
 * The pictures of every chat. The thumbnails nobody shows are kept up to a bound and the ones shown
 * longest ago go first, so a chat that is opened again has its pictures in its first frame. A
 * dialog's picture goes with its dialog.
 */
export class ImagePreviews {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly api: ChatImagesApi) {}

  /** The picture where it is here already, for the frame it is asked for in. */
  ready(chatId: string, source: ChatImageSource, full = false): Preview | undefined {
    return this.entries.get(named(chatId, source, full))?.value;
  }

  acquire(
    chatId: string,
    source: ChatImageSource,
    full = false,
  ): { promise: Promise<Preview>; release: () => void } {
    const key = named(chatId, source, full);
    let entry = this.entries.get(key);
    if (!entry) {
      const created: Entry = {
        chatId,
        file: source.type === "project",
        users: 0,
        promise: Promise.resolve(null as unknown as Preview),
      };
      created.promise = this.api
        .preview(chatId, source, full)
        .then((response) => {
          if (this.entries.get(key) !== created) throw new Error("The image preview was closed.");
          if (response.png_base64.length > (full ? 6 : 1) * 1024 * 1024)
            throw new Error("The image preview is too large.");
          const bytes = Uint8Array.from(atob(response.png_base64), (char) => char.charCodeAt(0));
          const value = {
            url: URL.createObjectURL(new Blob([bytes], { type: "image/png" })),
            width: response.width,
            height: response.height,
          };
          created.value = value;
          this.trim();
          return value;
        })
        .catch((error: unknown) => {
          if (this.entries.get(key) === created) this.entries.delete(key);
          throw error;
        });
      entry = created;
      this.entries.set(key, entry);
    }
    // Touch the entry so inactive, older images go first.
    this.entries.delete(key);
    this.entries.set(key, entry);
    entry.users += 1;
    let released = false;
    return {
      promise: entry.promise,
      release: () => {
        if (released) return;
        released = true;
        entry.users -= 1;
        if (full && entry.users === 0 && this.entries.get(key) === entry) this.remove(key, entry);
        this.trim();
      },
    };
  }

  private remove(key: string, entry: Entry): void {
    this.entries.delete(key);
    if (entry.value) URL.revokeObjectURL(entry.value.url);
  }

  private trim(): void {
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= 48) break;
      if (entry.users === 0) this.remove(key, entry);
    }
  }

  /** The chat is left: what it showed of the project's files is read anew when it is opened again. */
  leave(chatId: string): void {
    for (const [key, entry] of this.entries)
      if (entry.file && entry.chatId === chatId) this.remove(key, entry);
  }
}

/** Local references only. Rust validates the chat root, path components and image contents. */
export function localImagePath(raw: string): string | null {
  let path = raw.trim();
  if (path.startsWith("<") && path.endsWith(">")) path = path.slice(1, -1);
  if (/^aura-image:[a-f0-9]{64}$/.test(path)) return path;
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname && url.hostname !== "localhost") return null;
      path = decodeURIComponent(url.pathname);
      if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    } catch {
      return null;
    }
  } else {
    try {
      path = decodeURIComponent(path);
    } catch {
      return null;
    }
  }
  if (
    !path ||
    path.length > 4096 ||
    [...path].some((char) => char.charCodeAt(0) < 32) ||
    /^[\\/]{2}/.test(path)
  )
    return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
  return path;
}
