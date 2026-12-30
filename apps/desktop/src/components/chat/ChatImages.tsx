import { CopyButton } from "@ghost/ui/graphite";
import {
  CodeXml,
  ImageOff,
  Maximize2,
  MousePointer2,
  Pencil,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ChatImage, ChatImageContext, ChatImageSource, MessageMedia } from "../../bindings";
import type { MessageCard } from "../../lib/chat/messageMedia";
import { type ChatImagesApi, ImagePreviews } from "../../lib/chatImages";
import { composing } from "../../lib/composing";
import { formatBytes } from "../../lib/dataCleanup";
import { errorMessage } from "../../lib/errors";
import { Last } from "../../lib/last";
import { AnnotationDetails } from "../browser/AnnotationDetails";
import { useWhole } from "../whole";
import { fileIcon } from "./FileLink";
import { Modal } from "./Modal";

const Context = createContext<{
  api: ChatImagesApi;
  chatId: string;
  previews: ImagePreviews;
} | null>(null);

/** One store of pictures for the whole app: it outlives the chat that shows them. */
const stores = new WeakMap<ChatImagesApi, ImagePreviews>();
function previewsOf(api: ChatImagesApi): ImagePreviews {
  const store = stores.get(api) ?? new ImagePreviews(api);
  stores.set(api, store);
  return store;
}

/** What each message holds, as it was last read: a chat opened again is whole and is read behind that. */
const lastMedia = new Last<MessageMedia>(400);

export function ChatImagesProvider({
  chatId,
  api,
  children,
}: {
  readonly chatId: string;
  readonly api?: ChatImagesApi;
  readonly children: ReactNode;
}) {
  const value = useMemo(
    () => (api ? { api, chatId, previews: previewsOf(api) } : null),
    [api, chatId],
  );
  useEffect(() => () => value?.previews.leave(value.chatId), [value]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

function Preview({
  source,
  name,
  size,
  full = false,
  zoomable = false,
}: {
  readonly source: ChatImageSource;
  readonly name: string;
  /** How large the picture itself is, where that is known: its place has its shape before it is here. */
  readonly size?: Pick<ChatImage, "width" | "height">;
  readonly full?: boolean;
  readonly zoomable?: boolean;
}) {
  const context = useContext(Context);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{
    url?: string;
    width?: number;
    height?: number;
    error?: string;
  }>(() => context?.previews.ready(context.chatId, source, full) ?? {});
  const key = JSON.stringify(source);
  // Taken before the first paint, and before a chat on its way out lets go of its own.
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly invalidates a failed read.
  useLayoutEffect(() => {
    if (!context) {
      setState({ error: "Image previews are unavailable here." });
      return;
    }
    const wanted = JSON.parse(key) as ChatImageSource;
    setState(context.previews.ready(context.chatId, wanted, full) ?? {});
    let active = true;
    const preview = context.previews.acquire(context.chatId, wanted, full);
    void preview.promise.then(
      (value) => {
        if (active) setState(value);
      },
      (error: unknown) => {
        if (active) setState({ error: errorMessage(error) });
      },
    );
    return () => {
      active = false;
      preview.release();
    };
  }, [context, key, full, retry]);
  // A dialog opens with its picture.
  useWhole(!full || state.url !== undefined || state.error !== undefined);
  const shape =
    size?.width && size.height
      ? ({ "--shape": `${size.width} / ${size.height}` } as CSSProperties)
      : undefined;
  if (state.error)
    return (
      <span
        className="chat-image-unavailable"
        title={state.error}
        role={full ? "status" : undefined}
      >
        <ImageOff size={20} />
        <span>Image unavailable</span>
        {full && context ? (
          <button
            type="button"
            className="g-button g-button-28"
            onClick={() => setRetry(retry + 1)}
          >
            <RotateCcw size={14} />
            Retry
          </button>
        ) : null}
      </span>
    );
  if (!state.url)
    return (
      <span
        className="chat-image-loading"
        style={shape}
        data-shaped={shape ? "" : undefined}
        role={full ? "status" : undefined}
        aria-hidden={full ? undefined : true}
      >
        <span className="g-slow">Loading image…</span>
      </span>
    );
  const picture = (
    <img
      src={state.url}
      alt={full ? name : ""}
      width={state.width}
      height={state.height}
      style={shape}
      decoding="async"
      onError={() => setState({ error: "The image could not be displayed." })}
    />
  );
  return zoomable && state.width && state.height ? (
    <ZoomImage width={state.width} height={state.height}>
      {picture}
    </ZoomImage>
  ) : (
    picture
  );
}

export function ZoomImage({
  width,
  height,
  children,
}: {
  readonly width: number;
  readonly height: number;
  readonly children: ReactNode;
}) {
  const [scale, setScale] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  const stage = useRef<HTMLDivElement>(null);
  const center = useRef({ x: 0.5, y: 0.5 });
  useLayoutEffect(() => {
    const frame = stage.current;
    if (!frame) return;
    const update = () =>
      setFit(Math.min(frame.clientWidth / width, frame.clientHeight / height, 1));
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    update();
    return () => observer.disconnect();
  }, [width, height]);
  useLayoutEffect(() => {
    const frame = stage.current;
    if (!frame || scale === null) return;
    frame.scrollLeft = frame.scrollWidth * center.current.x - frame.clientWidth / 2;
    frame.scrollTop = frame.scrollHeight * center.current.y - frame.clientHeight / 2;
  }, [scale]);
  const zoom = (value: number | null) => {
    const frame = stage.current;
    if (frame)
      center.current = {
        x: (frame.scrollLeft + frame.clientWidth / 2) / frame.scrollWidth,
        y: (frame.scrollTop + frame.clientHeight / 2) / frame.scrollHeight,
      };
    setScale(value);
  };
  const step = (direction: 1 | -1) => {
    const next = (scale ?? fit) * (direction === 1 ? 1.5 : 1 / 1.5);
    zoom(Math.min(4, Math.max(0.1, next)));
  };
  const percentage = `${Math.round((scale ?? fit) * 100)}%`;
  return (
    <>
      <div className="chat-image-stage" ref={stage}>
        <button
          type="button"
          className="chat-image-canvas"
          data-zoomed={scale !== null ? "" : undefined}
          style={scale !== null ? { width: width * scale, height: height * scale } : undefined}
          onClick={() => zoom(scale === null ? (fit < 1 ? 1 : 2) : null)}
          aria-label={scale === null ? "Enlarge image" : "Fit image to window"}
        >
          {children}
        </button>
      </div>
      <div className="chat-image-tools">
        <span>
          {width} × {height}
        </span>
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28"
          disabled={scale === 0.1}
          aria-label="Zoom out"
          title="Zoom out"
          onClick={() => step(-1)}
        >
          <ZoomOut size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="g-button g-button-ghost g-button-28"
          title="View at actual size"
          aria-label={`${percentage}, view at actual size`}
          onClick={() => zoom(1)}
        >
          {percentage}
        </button>
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28"
          disabled={scale === 4}
          aria-label="Zoom in"
          title="Zoom in"
          onClick={() => step(1)}
        >
          <ZoomIn size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28"
          disabled={scale === null}
          aria-label="Fit to window"
          title="Fit to window"
          onClick={() => zoom(null)}
        >
          <Maximize2 size={16} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}

export function ChatImageTile({
  image,
  onRemove,
}: {
  readonly image: ChatImage;
  readonly onRemove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return (
    <span className="chat-image" data-draft={Boolean(onRemove)}>
      <button
        type="button"
        className="chat-image-open"
        ref={trigger}
        aria-haspopup="dialog"
        title={image.name}
        onClick={() => setOpen(true)}
      >
        <span className="sr-only">View </span>
        <Preview source={image.source} name={image.name} size={image} />{" "}
        <span className={showCaption(image.name) ? "chat-image-name" : "sr-only"}>
          {image.name}
        </span>
      </button>
      {onRemove ? (
        <button
          type="button"
          className="g-button g-button-icon g-button-24 chat-image-remove"
          aria-label={`Remove ${image.name}`}
          onClick={onRemove}
        >
          <X size={14} />
        </button>
      ) : null}
      {open ? (
        <Modal
          title={image.name}
          size="lg"
          className="chat-image-dialog"
          onClose={() => setOpen(false)}
        >
          <Preview source={image.source} name={image.name} full zoomable />
        </Modal>
      ) : null}
    </span>
  );
}

function showCaption(name: string) {
  return !/^(?:(?:attached |agent |pasted )?image(?: \d+)?(?:\.png)?|\[image\])$/i.test(name);
}

type TextFile = {
  readonly id?: string;
  readonly name: string;
  readonly bytes: number;
  readonly text?: string;
};

/** A sent file opens the exact visible text. A draft resolves its private, chat-owned copy. */
export function ChatFileTile({
  file,
  load,
  onRemove,
}: {
  readonly file: TextFile;
  readonly load?: (id: string) => Promise<string> | undefined;
  readonly onRemove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(file.text);
  const [error, setError] = useState<string | null>(null);
  const Icon = fileIcon(file.name);
  const extension = file.name.includes(".") ? file.name.split(".").at(-1)?.toUpperCase() : "Text";
  const extracted = extension === "PDF" || extension === "DOCX";
  const canOpen = file.text !== undefined || Boolean(load && file.id);
  const read = async () => {
    setOpen(true);
    if (file.text !== undefined || !load || !file.id) return;
    setError(null);
    try {
      const value = await load(file.id);
      if (value === undefined) throw new Error("The file preview is unavailable.");
      setText(value);
    } catch (error) {
      setError(errorMessage(error));
    }
  };
  return (
    <span className="chat-file-tile g-card">
      <button
        type="button"
        className="chat-file-open"
        disabled={!canOpen}
        onClick={read}
        title={file.name}
        aria-label={`View ${file.name}`}
        aria-haspopup="dialog"
      >
        <span className="g-tile-mark">
          <Icon size={18} aria-hidden="true" />
        </span>
        <span className="chat-file-caption">
          <strong>{file.name}</strong>
          <span>
            {extension}
            {extracted ? " text" : ""} ·{" "}
            {file.bytes < 1024 ? `${file.bytes} B` : formatBytes(file.bytes)}
          </span>
        </span>
      </button>
      {onRemove ? (
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-24"
          aria-label={`Remove ${file.name}`}
          onClick={onRemove}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
      {open ? (
        <Modal
          title={file.name}
          size="lg"
          className="chat-file-dialog g-dialog-stepped"
          waits={text === undefined && error === null}
          onClose={() => setOpen(false)}
        >
          {error ? (
            <div className="ui-row">
              <span className="ui-error" role="alert">
                {error}
              </span>
              <button type="button" className="g-button g-button-28" onClick={read}>
                Retry
              </button>
            </div>
          ) : text === undefined ? (
            <span className="ui-muted g-slow" role="status">
              Opening file…
            </span>
          ) : (
            <>
              {extracted ? (
                <p className="ui-muted">
                  Extracted text only. Pictures and formatting are omitted.
                </p>
              ) : null}
              <pre className="ui-pre chat-file-body">{text || "Empty file"}</pre>
              <footer className="g-dialog-actions">
                <CopyButton text={text} label="Copy file text" caption="Copy text" />
              </footer>
            </>
          )}
        </Modal>
      ) : null}
    </span>
  );
}

/** The same selection travels from the draft to a sent or steered message. */
export function AnnotationCard({
  label,
  note = "",
  details,
  source,
  onEdit,
  onRemove,
}: {
  readonly label: string;
  readonly note?: string;
  readonly details: string;
  readonly source?: ChatImageSource;
  readonly onEdit?: (note: string) => void;
  readonly onRemove?: () => void;
}) {
  const [open, setOpen] = useState<"preview" | "edit" | "details" | null>(null);
  const [draft, setDraft] = useState(note);
  const context = useContext(Context);
  const save = () => {
    onEdit?.(draft.trim());
    setOpen(null);
  };
  const html = details.includes("\n   HTML: ");
  return (
    <div className="g-card annotation-card" data-testid="annotation-card">
      <div className="g-card-row annotation-row">
        <button
          type="button"
          className="annotation-open"
          aria-label={`View selection: ${label}`}
          aria-haspopup="dialog"
          title="View annotation"
          onClick={() => setOpen("preview")}
        >
          <span className="annotation-thumb">
            {source && context ? (
              <Preview source={source} name={label} />
            ) : (
              <MousePointer2 size={20} aria-hidden="true" />
            )}
          </span>
        </button>
        <span className="annotation-label" title={label}>
          {label}
        </span>
        {note ? <span className="annotation-note">{note}</span> : null}
        <div className="annotation-actions">
          <button
            type="button"
            className="g-button g-button-ghost g-button-24"
            aria-label={`${html ? "HTML and details" : "Details"} for ${label}`}
            title="View element details"
            aria-haspopup="dialog"
            onClick={() => setOpen("details")}
          >
            <CodeXml size={14} aria-hidden="true" />
            {html ? "HTML" : "Details"}
          </button>
          {onEdit ? (
            <button
              type="button"
              className={`g-button g-button-ghost g-button-24${note ? " g-button-icon" : ""}`}
              aria-label={`${note ? "Edit" : "Add"} note for ${label}`}
              title={note ? "Edit note" : "Add note"}
              aria-haspopup="dialog"
              onClick={() => {
                setDraft(note);
                setOpen("edit");
              }}
            >
              <Pencil size={14} aria-hidden="true" />
              {note ? null : "Add note"}
            </button>
          ) : null}
          {onRemove ? (
            <button
              type="button"
              className="g-button g-button-ghost g-button-icon g-button-24"
              aria-label={`Remove selection: ${label}`}
              title="Remove annotation"
              onClick={onRemove}
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
      {open ? (
        <Modal
          title={label}
          size="md"
          className="chat-image-dialog annotation-dialog"
          onClose={() => setOpen(null)}
        >
          {open === "edit" ? (
            <textarea
              className="g-textarea"
              aria-label="Annotation note"
              data-autofocus=""
              rows={3}
              value={draft}
              placeholder="What should change here?"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  (event.metaKey || event.ctrlKey) &&
                  event.key === "Enter" &&
                  !composing(event.nativeEvent)
                ) {
                  event.preventDefault();
                  save();
                }
              }}
            />
          ) : note ? (
            <p className="annotation-full-note">{note}</p>
          ) : null}
          {source ? <Preview source={source} name={label} full /> : null}
          <details className="g-fold" open={open === "details" || !source}>
            <summary>Details</summary>
            <div className="g-fold-body">
              <AnnotationDetails details={details} />
            </div>
          </details>
          {open === "edit" ? (
            <footer className="g-dialog-actions">
              <button
                type="button"
                className="g-button g-button-ghost"
                onClick={() => setOpen(null)}
              >
                Cancel
              </button>
              <button type="button" className="g-button g-button-primary" onClick={save}>
                Save note
              </button>
            </footer>
          ) : null}
        </Modal>
      ) : null}
    </div>
  );
}

export function useMessageMedia(message?: ChatImageContext, revision?: string) {
  const context = useContext(Context);
  const [nonce, retry] = useState(0);
  const key = JSON.stringify(message);
  const request = useMemo(
    () => ({ key, context, name: JSON.stringify([context?.chatId, key, revision]), nonce }),
    [key, context, revision, nonce],
  );
  const [result, setResult] = useState<{
    request: typeof request;
    media: MessageMedia | null;
  } | null>(null);
  // Asked before the first paint: the answer is there with the next frame.
  useLayoutEffect(() => {
    const { context, key, name } = request;
    if (!context || !key) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A live turn or steering receipt may arrive a frame before its durable parts.
    const read = (attempt: number) => {
      void context.api.list(context.chatId, JSON.parse(key) as ChatImageContext).then(
        (value) => {
          lastMedia.set(context.api, name, value);
          if (active) setResult({ request, media: value });
        },
        () => {
          if (!active) return;
          if (attempt < 2) timer = setTimeout(() => read(attempt + 1), attempt ? 500 : 100);
          else setResult({ request, media: null });
        },
      );
    };
    read(0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [request]);
  const current = result?.request === request ? result : null;
  // The same message read once more, since it was delivered, keeps what it shows until then.
  const before =
    result && result.request.key === key && result.request.context === context
      ? result.media
      : null;
  const known = (context && key ? lastMedia.get(context.api, request.name) : undefined) ?? before;
  return {
    media: current ? current.media : (known ?? null),
    failed: current !== null && !current.media,
    pending: Boolean(context && key && !current && !known),
    retry: () => retry((value) => value + 1),
  };
}

export function MessageImages({
  media,
  cards,
}: {
  readonly media: MessageMedia;
  readonly cards: readonly MessageCard[];
}) {
  return (
    <>
      {media.annotations.length ? (
        <div className="chat-selections">
          {media.annotations.map((note, index) => (
            <AnnotationCard
              // biome-ignore lint/suspicious/noArrayIndexKey: labels can repeat and the list is immutable.
              key={index}
              label={note.label}
              note={note.note}
              details={note.details}
              source={note.image === null ? undefined : media.images[note.image]?.source}
            />
          ))}
        </div>
      ) : null}
      {cards.length ? (
        <ul className="chat-image-gallery" aria-label="Message attachments">
          {cards.map((card, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: files of the same name can repeat in an immutable message.
            <li key={index}>
              {card.type === "image" ? (
                <ChatImageTile image={card.image} />
              ) : (
                <ChatFileTile file={card} />
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
