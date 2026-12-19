import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ChatImageContext } from "../../../desktop/src/bindings";
import type { RemoteClient } from "./client";
import { Markdown } from "./markdown";
import {
  type Draft,
  type DraftValue,
  IMAGE_TYPES,
  type PreviewSource,
  previewUrl,
} from "./messages";
import { Sheet } from "./sheet";

export function PhotoPicker({ draft, disabled }: { draft: Draft; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        accept={IMAGE_TYPES.join(",")}
        multiple
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length) draft.edit({ files: [...draft.read().files, ...files] });
        }}
      />
      <button
        type="button"
        className="g-button g-button-ghost g-button-icon g-button-44"
        aria-label="Add images"
        title="Add images"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="18" height="18" rx="4" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="m4 18 5-5 3 3 4-5 5 5" />
        </svg>
      </button>
    </>
  );
}

function LocalPhoto({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const reader = new FileReader();
    reader.onload = () => setUrl(String(reader.result));
    reader.readAsDataURL(file);
    return () => reader.abort();
  }, [file]);
  return url ? <img src={url} alt={file.name} /> : <span>Image</span>;
}

export function PhotoStrip({ draft, value }: { draft: Draft; value: DraftValue }) {
  if (!value.files.length) return null;
  return (
    <ul className="remote-photos" aria-label="Attached images">
      {value.files.map((file, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the same file may be selected twice
        <li key={`${file.name}:${file.lastModified}:${index}`}>
          <LocalPhoto file={file} />
          <button
            type="button"
            className="g-button g-button-icon g-button-28"
            aria-label={`Remove ${file.name}`}
            disabled={value.pending}
            onClick={() => draft.edit({ files: value.files.filter((_, at) => at !== index) })}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M6 18 18 6" />
            </svg>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function UploadProgress({ value }: { value: DraftValue }) {
  if (!value.pending) return null;
  const total = value.files.reduce((sum, file) => sum + file.size, 0);
  return (
    <p className="remote-notice" role="status">
      {value.uploaded < total
        ? `Uploading images · ${Math.round((100 * value.uploaded) / total)}%`
        : "Sending…"}
    </p>
  );
}

interface ChatMedia {
  readonly client: RemoteClient;
  readonly chatId: string;
}

/** Leave capacity for typing and request cards even in a transcript full of pictures. */
const reading = new WeakMap<RemoteClient, Promise<void>>();
function read<T>(client: RemoteClient, work: () => Promise<T>) {
  const result = (reading.get(client) ?? Promise.resolve()).then(work);
  reading.set(
    client,
    result.then(
      () => {},
      () => {},
    ),
  );
  return result;
}

function useNear() {
  const node = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!node.current || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        setNear(true);
      },
      { rootMargin: "400px" },
    );
    observer.observe(node.current);
    return () => observer.disconnect();
  }, []);
  return { node, near };
}

interface Picture extends ChatMedia {
  source: PreviewSource;
  name: string;
  full?: boolean;
}

function Preview(props: Picture) {
  const key = JSON.stringify([
    props.client.getState().deviceId,
    props.chatId,
    props.source,
    props.full,
  ]);
  return <Photo key={key} {...props} />;
}

function Photo({ client, chatId, source, name, full = false }: Picture) {
  const { node, near } = useNear();
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const key = JSON.stringify(source);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt retries a failed preview
  useEffect(() => {
    if (!near && !full) return;
    let live = true;
    setError("");
    setUrl("");
    void read(client, async () => {
      if (!live) return;
      const image = await client.image(chatId, JSON.parse(key) as PreviewSource, full);
      if (live) setUrl(previewUrl(image));
    }).catch((reason) => {
      if (live) setError(reason instanceof Error ? reason.message : "Image unavailable.");
    });
    return () => {
      live = false;
    };
  }, [client, chatId, key, full, attempt, near]);
  const picture = url ? (
    <img src={url} alt={name} decoding="async" onError={() => setError("Image unavailable.")} />
  ) : null;
  return (
    <span className="remote-preview" data-full={full || undefined} ref={node}>
      {error ? (
        <span role="status">
          {error}{" "}
          <button
            type="button"
            className="g-button g-button-outline g-button-44"
            onClick={() => setAttempt(attempt + 1)}
          >
            Retry
          </button>
        </span>
      ) : !picture ? (
        <span>Loading image…</span>
      ) : full ? (
        picture
      ) : (
        <button
          className="remote-photo"
          type="button"
          aria-label={`Open ${name}`}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          {picture}
        </button>
      )}
      {open && (
        <Sheet onClose={() => setOpen(false)}>
          {(title) => (
            <div className="remote-image-sheet">
              <h2 id={title}>{name}</h2>
              <Preview client={client} chatId={chatId} source={source} name={name} full />
              <button
                className="g-button g-button-primary g-button-44"
                type="button"
                onClick={() => setOpen(false)}
              >
                Done
              </button>
            </div>
          )}
        </Sheet>
      )}
    </span>
  );
}

/** A message has no paths. Ask for a bounded count, then address each photo by context. */
export function MessageImages(props: ChatMedia & { context: ChatImageContext }) {
  const key = JSON.stringify([props.client.getState().deviceId, props.chatId, props.context]);
  return <MessagePhotos key={key} {...props} />;
}

function MessagePhotos({ client, chatId, context }: ChatMedia & { context: ChatImageContext }) {
  const { node, near } = useNear();
  const [count, setCount] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify(context);
  useEffect(() => {
    if (!near || count !== null || failed) return;
    let live = true;
    void read(client, async () => {
      if (!live) return;
      const length = await client.messageImages(chatId, JSON.parse(key) as ChatImageContext);
      if (live) setCount(length);
    }).catch(() => {
      if (live) setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [client, chatId, key, near, count, failed]);
  return (
    <span ref={node} className="remote-inline-images">
      {failed && (
        <button
          type="button"
          className="g-button g-button-ghost g-button-44"
          onClick={() => setFailed(false)}
        >
          Retry images
        </button>
      )}
      {Array.from({ length: count ?? 0 }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: message photos are addressed by their index
        <Preview
          key={index}
          client={client}
          chatId={chatId}
          source={{ type: "message", context, index }}
          name={`Image ${index + 1}`}
        />
      ))}
    </span>
  );
}

/** Only Ghost's persisted, chat-scoped image references become preview requests. */
export const AgentMessage = memo(function AgentMessage({
  client,
  chatId,
  text,
  images,
}: ChatMedia & {
  text: string;
  images: boolean;
}) {
  const parts = useMemo(() => {
    const pictures: { name: string; hash: string }[] = [];
    const body = text.replace(
      /!\[([^\]\n]*)\]\(aura-image:([a-f0-9]{64})\)/g,
      (_all, name: string, hash: string) => {
        pictures.push({ name: name || "Image", hash });
        return images ? "" : "[Image saved on the computer]";
      },
    );
    return { body, pictures };
  }, [text, images]);
  return (
    <>
      {parts.body.trim() && <Markdown text={parts.body} />}
      {images &&
        parts.pictures.map(({ name, hash }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: streamed entries only append
          <Preview
            key={`${hash}:${index}`}
            client={client}
            chatId={chatId}
            name={name}
            source={{ type: "stored", sha256: hash }}
          />
        ))}
    </>
  );
});
