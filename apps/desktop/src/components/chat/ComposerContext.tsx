import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { CircleAlert, File as FileIcon, Folder, RotateCcw, X } from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ComposerAttachment, FileMention } from "../../bindings";
import type { ComposerTransport, StagingTransport } from "../../lib/composer";
import { composerDraft } from "../../lib/composerDraft";
import { errorMessage } from "../../lib/errors";
import { useLasting } from "../../lib/hooks";
import { MakeRoom } from "../MakeRoom";
import { AnnotationCard, ChatFileTile, ChatImageTile } from "./ChatImages";

type Selection = string | File | ComposerAttachment;
type FailedImport = { readonly source: Selection; readonly name: string; readonly reason: string };
const LIMIT = "Send up to eight attachments and selections at a time.";

export function useComposerContext(
  chatId: string | undefined,
  api: ComposerTransport | undefined,
  disabled = false,
) {
  const [draft] = useState(() => composerDraft(chatId, api));
  const saved = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const { attachments, mentions } = saved;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<FailedImport[]>([]);
  const [dragging, setDragging] = useState(false);
  const queue = useRef(Promise.resolve());
  const active = useRef(true);
  const stage = !chatId && api && "finish" in api ? (api as StagingTransport) : null;
  const available = Boolean(api && (stage || chatId) && !disabled);
  const destination = chatId ?? "";
  const dropTarget = useRef<HTMLDivElement>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (stage)
        for (const file of draft.getSnapshot().attachments)
          void stage.finish(null, file.id).catch(() => {});
    };
  }, [stage, draft]);

  const run = (action: () => Promise<void>) => {
    if (!api || !draft.getSnapshot().ready) return Promise.resolve();
    setBusy(true);
    const work = queue.current.then(async () => {
      if (!active.current) return;
      setError(null);
      try {
        await action();
      } catch (error) {
        if (active.current) setError(errorMessage(error));
      }
    });
    queue.current = work;
    return work.finally(() => {
      if (active.current && queue.current === work) setBusy(false);
    });
  };
  const add = (item: ComposerAttachment, replace?: string | null) => {
    const current = draft.getSnapshot();
    const items = current.attachments.filter((file) => file.id !== replace);
    if (!active.current && stage) {
      void stage.finish(null, item.id).catch(() => {});
      return;
    }
    if (items.length + current.annotations.length >= 8) {
      if (stage) void stage.finish(null, item.id).catch(() => {});
      throw new Error(LIMIT);
    }
    if (!items.some((file) => file.id === item.id)) items.push(item);
    draft.update({ attachments: items });
  };
  const importAll = async (selection: readonly Selection[]) => {
    if (!api) return;
    const failures: FailedImport[] = [];
    let overLimit = selection.length > 8;
    for (const source of selection.slice(0, 8)) {
      if (!active.current) return;
      const current = draft.getSnapshot();
      if (current.attachments.length + current.annotations.length >= 8) {
        overLimit = true;
        break;
      }
      try {
        if (typeof source === "string") add(await api.import(destination, source));
        else if ("id" in source) add(source);
        else {
          if (source.size > 12 * 1024 * 1024) throw new Error("The file exceeds 12 MiB.");
          const name = source.name === "image.png" ? undefined : source.name;
          add(
            await api.paste(
              destination,
              Array.from(new Uint8Array(await source.arrayBuffer())),
              name,
            ),
          );
        }
      } catch (error) {
        const name = typeof source === "string" ? source.split(/[\\/]/).at(-1) : source.name;
        failures.push({ source, name: name || "Attachment", reason: errorMessage(error) });
      }
    }
    if (!active.current) return;
    if (overLimit) setError(LIMIT);
    // Another paste may already be waiting. Its successes must not erase earlier failures.
    if (failures.length) setFailed((previous) => [...previous, ...failures].slice(-8));
  };
  const addFiles = (selection: readonly Selection[]) => {
    if (!draft.getSnapshot().ready) {
      setError("Wait for the saved draft to open, then attach the files again.");
      return;
    }
    return run(() => importAll(selection));
  };
  const dismiss = (failed: FailedImport) =>
    setFailed((items) => items.filter((item) => item !== failed));
  const importRef = useRef(addFiles);
  importRef.current = addFiles;

  useEffect(() => {
    if (!available || !isTauri()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (disposed) return;
        if (payload.type === "leave") {
          setDragging(false);
          return;
        }
        const target = dropTarget.current;
        if (!target?.getClientRects().length || document.querySelector("dialog[open]")) return;
        // Native drops reach the whole window. A file over a private question belongs to neither draft.
        const scale = window.devicePixelRatio || 1;
        const under = document.elementFromPoint(
          payload.position.x / scale,
          payload.position.y / scale,
        );
        if (
          under?.closest(".side-chat-panel") ||
          (target.closest(".chat-main[data-beside]") &&
            under?.closest(".chat-view") !== target.closest(".chat-view"))
        ) {
          setDragging(false);
          return;
        }
        if (payload.type === "enter") setDragging(true);
        if (payload.type === "drop") {
          setDragging(false);
          void importRef.current(payload.paths);
        }
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [available]);

  return {
    attachments,
    drop: {
      ref: dropTarget,
      "data-dragging": dragging && available ? "" : undefined,
      onDragOver(event: DragEvent<HTMLDivElement>) {
        if (available && event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      },
      onDragLeave() {
        setDragging(false);
      },
      onDrop(event: DragEvent<HTMLDivElement>) {
        setDragging(false);
        if (!available || !event.dataTransfer.files.length) return;
        event.preventDefault();
        // Native drops arrive with full paths. Keep all path and credential checks on that route.
        if (!isTauri()) void addFiles(Array.from(event.dataTransfer.files));
      },
    },
    onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
      if (!available || !event.clipboardData?.files?.length) return;
      event.preventDefault();
      void addFiles(Array.from(event.clipboardData.files));
    },
    /** Files pasted for this chat before it had a message box. */
    addFiles(files: readonly File[]) {
      if (available && files.length > 0) void addFiles(files);
    },
    failed,
    dismiss,
    retry: (item: FailedImport) => {
      dismiss(item);
      void addFiles([item.source]);
    },
    dragging: dragging && available,
    fileText: api?.text ? (id: string) => api.text?.(destination, id) : undefined,
    issues: saved.issues,
    setIssues: (issues: readonly import("../../bindings").IssuePick[]) => draft.update({ issues }),
    annotations: saved.annotations,
    editAnnotation: (index: number, note: string) =>
      draft.update({
        annotations: draft
          .getSnapshot()
          .annotations.map((item, at) => (at === index ? { ...item, note } : item)),
      }),
    removeAnnotation: (index: number) =>
      draft.update({
        annotations: draft.getSnapshot().annotations.filter((_, at) => at !== index),
      }),
    mentions,
    text: saved.text,
    ready: saved.ready,
    busy: busy || !saved.ready,
    error: error ?? saved.error,
    saveError: saved.error,
    retrySave: () => (saved.ready ? draft.flush() : draft.load()),
    flush: () => draft.flush(),
    setText: (value: string | ((current: string) => string)) =>
      draft.update({ text: typeof value === "function" ? value(draft.getSnapshot().text) : value }),
    consume: (sent: import("../../bindings").ComposerInput, onlyMatching = false) => {
      draft.consume(sent, onlyMatching);
      setError(null);
      setFailed([]);
    },
    removeAttachment: (id: string) => {
      if (stage) void stage.finish(null, id).catch(() => {});
      draft.update({
        attachments: draft.getSnapshot().attachments.filter((item) => item.id !== id),
      });
    },
    removeMention: (path: string) =>
      draft.update({ mentions: draft.getSnapshot().mentions.filter((item) => item !== path) }),
    addMention: (path: string) => {
      if (mentions.length >= 32 && !mentions.includes(path)) {
        setError("Send up to 32 file mentions at a time.");
        return;
      }
      draft.update({ mentions: mentions.includes(path) ? mentions : [...mentions, path] });
    },
    pick: () =>
      run(async () => {
        if (!api || !available) return;
        const files = await api.pick(destination);
        if (files) await importAll(Array.isArray(files) ? files : [files]);
      }),
    /** Replace an existing canvas image only after its new version was saved. */
    pasteImage: async (
      bytes: Uint8Array,
      name: string,
      replace: string | null,
    ): Promise<string | null> => {
      if (!api || !chatId) return null;
      let added: string | null = null;
      await run(async () => {
        const item = await api.paste(chatId, Array.from(bytes), name);
        add(item, replace);
        added = item.id;
      });
      return added;
    },
  };
}

export function ContextChips({
  context,
  readOnly = false,
}: {
  readonly context: ReturnType<typeof useComposerContext>;
  readonly readOnly?: boolean;
}) {
  const tray = useRef<HTMLElement>(null);
  const focus = () =>
    tray.current?.parentElement?.querySelector("textarea")?.focus({ preventScroll: true });
  const count = context.annotations.length;
  const previous = useRef(0);
  useLayoutEffect(() => {
    if (count > previous.current) {
      tray.current
        ?.querySelectorAll(".annotation-card")
        [count - 1]?.scrollIntoView({ block: "nearest" });
    }
    previous.current = count;
  }, [count]);
  const files = context.attachments.length + context.failed.length;
  const previousFiles = useRef(files);
  useLayoutEffect(() => {
    const target = tray.current;
    if (target && files > previousFiles.current) target.scrollTop = target.scrollHeight;
    previousFiles.current = files;
  }, [files]);
  // A saved draft opens in a few milliseconds. Only one that takes long is said to be opening.
  const opening = !context.ready && !context.saveError;
  const slow = useLasting(opening);
  const busy = context.busy && (!opening || slow);
  if (!count && !files && !context.mentions.length && !busy && !context.dragging) return null;
  const held = [
    context.annotations.map((note) => note.label),
    context.attachments.map((item) => item.id),
    context.mentions,
    context.failed.map((item) => item.name),
  ].join("|");
  return (
    <section ref={tray} className="composer-context" aria-label="Message context">
      <MakeRoom list={tray} parts=".composer-context > *" order={held} />
      {context.annotations.map((note, index) => (
        <AnnotationCard
          // biome-ignore lint/suspicious/noArrayIndexKey: Multiple picks can describe the same element.
          key={`${note.label}-${index}`}
          label={note.label}
          note={note.note}
          onEdit={(text) => context.editAnnotation(index, text)}
          details={note.details}
          source={note.image ? { type: "attachment", id: note.image } : undefined}
          onRemove={() => context.removeAnnotation(index)}
        />
      ))}
      {context.attachments.map((item) =>
        item.image ? (
          <ChatImageTile
            key={item.id}
            image={{ name: item.name, source: { type: "attachment", id: item.id } }}
            onRemove={
              readOnly
                ? undefined
                : () => {
                    focus();
                    context.removeAttachment(item.id);
                  }
            }
          />
        ) : (
          <ChatFileTile
            key={item.id}
            file={item}
            load={context.fileText}
            onRemove={
              readOnly
                ? undefined
                : () => {
                    focus();
                    context.removeAttachment(item.id);
                  }
            }
          />
        ),
      )}
      {context.mentions.map((path) => (
        <span className="composer-context-chip" key={path} title={path}>
          <span>@{path}</span>
          <button
            type="button"
            aria-label={`Remove mention ${path}`}
            onClick={() => context.removeMention(path)}
          >
            <X size={12} />
          </button>
        </span>
      ))}
      {context.failed.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two failed clips can have the same name.
        <div key={`${item.name}-${index}`} className="chat-attachment-problem">
          <CircleAlert size={14} aria-hidden="true" />
          <span role="alert">
            <strong>{item.name}</strong> · {item.reason}
          </span>
          <button
            type="button"
            className="g-button g-button-ghost g-button-24"
            aria-label={`Retry ${item.name}`}
            disabled={readOnly || context.busy}
            onClick={() => {
              focus();
              context.retry(item);
            }}
          >
            <RotateCcw size={14} aria-hidden="true" />
            Retry
          </button>
          <button
            type="button"
            className="g-button g-button-ghost g-button-24 g-button-icon"
            aria-label={`Dismiss ${item.name}`}
            disabled={readOnly}
            onClick={() => {
              focus();
              context.dismiss(item);
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
      {context.dragging ? (
        <span className="composer-context-pending" role="status">
          Drop files to attach
        </span>
      ) : busy ? (
        <span className="composer-context-pending" role="status">
          {context.ready
            ? "Preparing attachment…"
            : opening
              ? "Opening draft…"
              : "Draft unavailable"}
        </span>
      ) : null}
    </section>
  );
}

export function MentionMenu({
  id,
  items,
  active,
  onChoose,
}: {
  readonly id: string;
  readonly items: readonly FileMention[];
  readonly active: number;
  readonly onChoose: (item: FileMention) => void;
}) {
  return (
    <section className="composer-mentions" id={id} aria-label="Project files">
      <span className="composer-mentions-heading">Files in this project</span>
      {items.map((item, index) => (
        <button
          type="button"
          key={item.path}
          className={index === active ? "is-active" : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(item)}
        >
          {item.directory ? <Folder size={14} /> : <FileIcon size={14} />}
          <span>{item.path}</span>
        </button>
      ))}
    </section>
  );
}
