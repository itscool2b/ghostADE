import { CopyButton } from "@ghost/ui/graphite";
import {
  CodeXml,
  ImageOff,
  MousePointer2,
  Pencil,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from "lucide-react";
import {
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
import { formatBytes } from "../../lib/dataCleanup";
import { errorMessage } from "../../lib/errors";
import { AnnotationDetails } from "../browser/AnnotationDetails";
import { Modal } from "./Modal";
import { fileIcon } from "./FileLink";

const Context = createContext<{
  api: ChatImagesApi;
  chatId: string;
  previews: ImagePreviews;
} | null>(null);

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
    () => (api ? { api, chatId, previews: new ImagePreviews(api, chatId) } : null),
    [api, chatId],
  );
  useEffect(() => () => value?.previews.clear(), [value]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

function Preview({
  source,
  name,
  full = false,
  zoomable = false,
  onUnavailable,
}: {
  readonly source: ChatImageSource;
  readonly name: string;
  readonly full?: boolean;
  readonly zoomable?: boolean;
  readonly onUnavailable?: (unavailable: boolean) => void;
}) {
  const context = useContext(Context);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{
    url?: string;
    width?: number;
    height?: number;
    error?: string;
  }>({});
  useEffect(() => onUnavailable?.(Boolean(state.error)), [onUnavailable, state.error]);
  const key = JSON.stringify(source);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly invalidates a failed read.
  useEffect(() => {
    setState({});
    if (!context) {
      setState({ error: "Image previews are unavailable here." });
      return;
    }
    let active = true;
    const preview = context.previews.acquire(JSON.parse(key) as ChatImageSource, full);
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
  if (state.error)
    return (
      <span
        className="chat-image-unavailable"
        title={state.error}
        role={full ? "status" : undefined}
        aria-hidden={full ? undefined : true}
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
        role={full ? "status" : undefined}
        aria-hidden={full ? undefined : true}
      >
        <span>Loading image…</span>
      </span>
    );
  const picture = (
    <img
      src={state.url}
      alt={full ? name : ""}
      width={state.width}
      height={state.height}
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

function ZoomImage({
  width,
  height,
  children,
}: {
  readonly width: number;
  readonly height: number;
  readonly children: ReactNode;
}) {
  const [scale, setScale] = useState<number | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const step = (direction: 1 | -1) => {
    const frame = stage.current;
    const fit = frame ? Math.min(frame.clientWidth / width, frame.clientHeight / height, 1) : 1;
    const next = (scale ?? fit) * (direction === 1 ? 1.5 : 1 / 1.5);
    setScale(Math.min(4, Math.max(0.1, next)));
  };
  return (
    <>
      <div className="chat-image-stage" ref={stage}>
        <button
          type="button"
          className="chat-image-canvas"
          data-zoomed={scale !== null ? "" : undefined}
          style={scale !== null ? { width: width * scale, height: height * scale } : undefined}
          onClick={() => setScale(scale === null ? 1 : null)}
          aria-label={scale === null ? "View at actual size" : "Fit image to window"}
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
          aria-label="Actual size"
          onClick={() => setScale(1)}
        >
          {scale === null ? "100%" : `${Math.round(scale * 100)}%`}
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
          onClick={() => setScale(null)}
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
  const [unavailable, setUnavailable] = useState(false);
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
        aria-label={`View ${unavailable ? "Image unavailable " : ""}${image.name}`}
        onClick={() => setOpen(true)}
      >
        <Preview source={image.source} name={image.name} onUnavailable={setUnavailable} />
        {showCaption(image.name) ? <span className="chat-image-name">{image.name}</span> : null}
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
          className="chat-file-dialog"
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
            <span className="ui-muted" role="status">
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
                  !event.nativeEvent.isComposing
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
  const [media, setMedia] = useState<MessageMedia | null>(null);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState(0);
  const key = JSON.stringify(message);
  useEffect(() => {
    void request;
    void revision;
    setMedia(null);
    setFailed(false);
    if (!context || !key) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A live turn or steering receipt may arrive a frame before its durable parts.
    const read = (attempt: number) => {
      void context.api.list(context.chatId, JSON.parse(key) as ChatImageContext).then(
        (value) => {
          if (active) setMedia(value);
        },
        () => {
          if (!active) return;
          if (attempt < 2) timer = setTimeout(() => read(attempt + 1), attempt ? 500 : 100);
          else setFailed(true);
        },
      );
    };
    read(0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [context, key, request, revision]);
  return {
    media,
    failed,
    pending: Boolean(context && key && !media && !failed),
    retry: () => setRequest((value) => value + 1),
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
