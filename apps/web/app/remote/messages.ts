import type {
  ChatImageSource,
  ChatSnapshot,
  GhostEvent,
  MessageFile,
} from "../../../desktop/src/bindings";

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 8;

export type MessageAttachments = { count: number; files?: MessageFile[]; typed_units?: number };

/** The only inline image reference a remote transcript may resolve. Keep every other URL as text. */
export function storedPictures(text: string) {
  const pictures: { name: string; hash: string }[] = [];
  const body = text.replace(
    /!\[([^\]\n]*)\]\((?:<aura-image:([a-f0-9]{64})>|aura-image:([a-f0-9]{64}))\)/g,
    (all: string, name: string, wrapped?: string, plain?: string) => {
      const hash = wrapped ?? plain;
      if (!hash) return all;
      const label = name || "Image";
      // Drivers can repeat the same saved preview in their progress and result blocks.
      if (pictures.some((item) => item.hash === hash && item.name === label)) return "";
      if (pictures.length >= MAX_IMAGES) return "[Additional image saved on the computer]";
      pictures.push({ name: label, hash });
      return "";
    },
  );
  return { body, pictures };
}

export type PreviewSource = Exclude<ChatImageSource, { type: "project" }>;
export interface Preview {
  readonly mime: "image/png" | "image/jpeg";
  readonly data: string;
  readonly width: number;
  readonly height: number;
}

/** No network or project URLs, including images embedded in an agent's Markdown. */
export function previewUrl(preview: Preview): string {
  if (
    !["image/png", "image/jpeg"].includes(preview.mime) ||
    typeof preview.data !== "string" ||
    !preview.data.length ||
    preview.data.length > 420 * 1024 ||
    !/^[A-Za-z0-9+/]+=*$/.test(preview.data) ||
    ![preview.width, preview.height].every((n) => Number.isInteger(n) && n > 0 && n <= 2048)
  )
    throw new Error("The computer returned an invalid image.");
  return `data:${preview.mime};base64,${preview.data}`;
}

export function validatePhotos(files: readonly File[]) {
  if (files.length > MAX_IMAGES) throw new Error("Choose up to 8 images.");
  if (files.some((file) => !IMAGE_TYPES.includes(file.type) || file.size === 0))
    throw new Error("Choose a PNG, JPEG, GIF or WebP image.");
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES)
    throw new Error("Choose images totalling 8 MB or less.");
}

/** The caller pins request to the original sealed session for the entire upload and send. */
export async function withPhotos<T>(
  files: readonly File[],
  request: (body: Record<string, unknown>) => Promise<unknown>,
  send: (ids: string[]) => Promise<T>,
  progress: (sent: number) => void,
): Promise<T> {
  validatePhotos(files);
  const ids: string[] = [];
  let sent = 0;
  try {
    for (const file of files) {
      const bytes = await file.arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const sha256 = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
      const { upload_id, chunk } = (await request({
        op: "upload_begin",
        name: file.name,
        mime: file.type,
        size: bytes.byteLength,
        sha256,
      })) as { upload_id: string; chunk: number };
      if (!upload_id) throw new Error("The computer could not start the upload.");
      ids.push(upload_id);
      if (!Number.isInteger(chunk) || chunk < 1 || chunk > 48 * 1024)
        throw new Error("Update Ghost on this computer and try again.");
      for (let offset = 0; offset < bytes.byteLength; offset += chunk) {
        const end = Math.min(bytes.byteLength, offset + chunk);
        const slice = new Uint8Array(bytes, offset, end - offset);
        const data = btoa(String.fromCharCode(...slice));
        const answer = (await request({
          op: "upload_chunk",
          upload_id,
          index: offset / chunk,
          data,
        })) as {
          received: number;
          complete: boolean;
        };
        if (answer.received !== end || answer.complete !== (end === bytes.byteLength))
          throw new Error("The photo did not arrive intact. Try sending it again.");
        sent += slice.length;
        progress(sent);
      }
    }
    return await send(ids);
  } finally {
    // An acknowledgement replayed after a lost reply leaves the retry's staged photos unused.
    for (const upload_id of ids) void request({ op: "upload_abort", upload_id }).catch(() => {});
  }
}

export interface DraftValue {
  readonly text: string;
  readonly files: readonly File[];
  readonly folder: string;
  readonly agent: string;
  readonly error: string;
  readonly pending: boolean;
  readonly uploaded: number;
  readonly messageId?: string;
}

const blank: DraftValue = {
  text: "",
  files: [],
  folder: "",
  agent: "",
  error: "",
  pending: false,
  uploaded: 0,
};

/** Kept in this tab, scoped to one pairing and chat. Never persist a prompt or photo. */
export class Draft {
  #value = blank;
  readonly #listeners = new Set<() => void>();
  readonly read = () => this.#value;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  #publish(next: DraftValue) {
    this.#value = next;
    for (const listener of this.#listeners) listener();
  }
  edit(update: Partial<Pick<DraftValue, "text" | "files" | "folder" | "agent">>) {
    if (this.#value.pending) return;
    if (update.files) {
      try {
        validatePhotos(update.files);
      } catch (error) {
        this.fail(error);
        return;
      }
    }
    this.#publish({ ...this.#value, ...update, messageId: undefined, error: "" });
  }
  begin(): DraftValue | null {
    const value = this.#value;
    if (value.pending || (!value.text.trim() && !value.files.length)) return null;
    this.#publish({
      ...value,
      pending: true,
      error: "",
      uploaded: 0,
      messageId: value.messageId ?? crypto.randomUUID(),
    });
    return this.#value;
  }
  readonly progress = (uploaded: number) => this.#publish({ ...this.#value, uploaded });
  fail(reason: unknown) {
    const error = reason instanceof Error ? reason.message : String(reason);
    this.#publish({ ...this.#value, error, pending: false, uploaded: 0 });
  }
  clear() {
    this.#publish(blank);
  }
}

const drafts = new WeakMap<object, Map<string, Draft>>();
export function draftFor(client: object, device: string, chat: string | null): Draft {
  const book = drafts.get(client) ?? new Map<string, Draft>();
  drafts.set(client, book);
  const key = JSON.stringify([device, chat]);
  const draft = book.get(key) ?? new Draft();
  book.set(key, draft);
  return draft;
}

/**
 * Follow the host's queue ids. Identical messages, photos and edits remain distinct. A message that
 * came back from the agent or its turn waits where the host says, not behind the others.
 */
export function updateQueue(snapshot: ChatSnapshot, event: GhostEvent): ChatSnapshot {
  if (event.type !== "prompt_lifecycle" && event.type !== "turn_started") return snapshot;
  if (!event.prompt_id) return snapshot;
  const queue = [...snapshot.queue];
  const index = queue.findIndex((row) => row.prompt_id === event.prompt_id);
  if (event.type === "prompt_lifecycle" && event.state === "queued") {
    const previous = queue[index];
    if (index !== -1) queue.splice(index, 1);
    queue.splice(event.place ?? (index < 0 ? queue.length : index), 0, {
      prompt_id: event.prompt_id,
      preview: event.preview ?? previous?.preview ?? "",
      held: event.held ?? previous?.held ?? false,
      created_at: previous?.created_at ?? Date.now(),
      origin: event.origin,
    });
  } else if (index !== -1) queue.splice(index, 1);
  else return snapshot;
  return { ...snapshot, queue };
}
