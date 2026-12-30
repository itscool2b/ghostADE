import { Ghost, PixelLoader } from "@ghost/ui/graphite";
import { listen } from "@tauri-apps/api/event";
import { ArrowUp, Scan, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { commands, type QuickRequest } from "../../bindings";
import { setAppearancePreference, setTextSizePreference } from "../../lib/appearance";
import { agentLineup } from "../../lib/chat/agentLineup";
import { type AppStore, NewChatDraft } from "../../lib/chat/appStore";
import { tauriTransport } from "../../lib/chat/transport";
import { type StagingTransport, stagingApi } from "../../lib/composer";
import { composing } from "../../lib/composing";
import { errorMessage } from "../../lib/errors";
import { fitTextarea } from "../../lib/fitTextarea";
import { getAppInfo, settle } from "../../lib/ipc";
import { LOOSE, lastPlace, NO_FOLDER } from "../../lib/looseChats";
import { setMotionPreference } from "../../lib/setup";
import { listedProjects, workspaceApi } from "../../lib/workspace";
import { ChatImagesProvider } from "../chat/ChatImages";
import { AddMenu } from "../chat/Composer";
import { ContextChips, useComposerContext } from "../chat/ComposerContext";
import { DictationBar, DictationButton, DictationGhost, useDictation } from "../chat/Dictation";
import { NewChatControls } from "../chat/NewChatControls";
import { Select } from "../Select";
import { ScreenCrop } from "./ScreenCrop";
import "./quick.css";

type Place = { id: string; name: string; agent: string | null };
interface QuickApi {
  load: () => Promise<{ places: Place[]; defaultAgent: string | null; profile: string }>;
  ready: () => Promise<void>;
  shown: (wake: () => void) => Promise<() => void>;
  hide: () => Promise<void>;
  open: () => Promise<void>;
  capture: () => Promise<string>;
  submit: (request: QuickRequest) => Promise<void>;
}
const native: QuickApi = {
  load: async () => {
    const [info, settings, snapshot] = await Promise.all([
      getAppInfo(),
      settle(commands.setupSnapshot()),
      workspaceApi.snapshot(),
    ]);
    setAppearancePreference(settings.preferences.appearance);
    setTextSizePreference(settings.preferences.text_size);
    setMotionPreference(settings.preferences.motion);
    return {
      places: listedProjects(snapshot).flatMap((p) =>
        p.folders
          .filter((f) => f.path)
          .map((f) => ({
            id: f.id,
            name: p.folders.length > 1 ? `${p.name} / ${f.path}` : p.name,
            agent: p.default_agent,
          })),
      ),
      defaultAgent: settings.preferences.general.default_agent,
      profile: info.profile?.id ?? "local",
    };
  },
  shown: (wake) => listen("quick-shown", wake),
  ready: async () => {
    await settle(commands.quickReady());
  },
  hide: async () => {
    await settle(commands.quickHide());
  },
  open: async () => {
    await settle(commands.quickOpen());
  },
  capture: async () => `data:image/png;base64,${await settle(commands.quickCapture())}`,
  submit: async (request) => {
    await settle(commands.quickSubmit(request));
  },
};

export function QuickWindow({
  app,
  draft,
  api,
  stage,
}: {
  app: AppStore;
  draft: NewChatDraft;
  api: QuickApi;
  stage: StagingTransport;
}) {
  const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  const data = useSyncExternalStore(app.subscribe, app.getSnapshot);
  const [initial, setInitial] = useState<Awaited<ReturnType<QuickApi["load"]>> | null>(null);
  const [place, choosePlace] = useState<string | null>(null);
  const places = initial?.places ?? [];
  const folder = places.find(
    (p) => p.id === (place ?? (initial ? lastPlace.of(`quick.${initial.profile}`) : LOOSE)),
  );
  const agents = agentLineup(data.agents ?? []).products;
  const selected = agents.find((a) => a.id === state.agentId) ?? null;
  const wanted = folder?.agent ?? initial?.defaultAgent;
  const first = agents.find((a) => a.id === wanted) ?? agents[0];
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const [screen, changeScreen] = useState<string | null>(null);
  const [crop, editScreen] = useState(false);
  const [error, report] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, success] = useState<string | null>(null);
  const [away, leave] = useState(false);
  const picking = useRef(false);
  useEffect(() => {
    const picker = file.current;
    const done = () => {
      picking.current = false;
    };
    picker?.addEventListener("cancel", done);
    return () => picker?.removeEventListener("cancel", done);
  });
  const context = useComposerContext(undefined, stage, busy);
  const { text, setText } = context;
  const dictation = useDictation({ api: stage.dictation, input, text, setText, away });
  const dictating = dictation?.busy ?? false;
  const disabled = context.busy || busy || dictating;
  const canSend =
    !!selected &&
    !!initial &&
    !disabled &&
    (!!text.trim() || !!screen || !!context.attachments.length);
  useEffect(() => {
    if (!selected && first && initial) draft.chooseAgent(first.id);
  }, [draft, first, initial, selected]);
  useEffect(() => {
    let live = true;
    const load = () =>
      api.load().then(
        (value) => {
          if (live) setInitial(value);
        },
        (cause) => {
          if (live) report(errorMessage(cause));
        },
      );
    const wake = () => {
      if (!live) return;
      leave(false);
      success(null);
      void load();
      requestAnimationFrame(() => input.current?.focus());
    };
    const stop = api.shown(wake);
    void Promise.all([load(), stop]).then(() => {
      if (!live) return;
      delete document.documentElement.dataset.opening;
      input.current?.focus();
      void api.ready().catch((cause) => report(errorMessage(cause)));
    });
    return () => {
      live = false;
      void stop.then((dispose) => dispose());
    };
  }, [api]);
  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => {
      success(null);
      leave(true);
      void api.hide();
    }, 2000);
    return () => clearTimeout(timer);
  }, [sent, api]);
  const hide = () => {
    leave(true);
    void api.hide();
  };
  useEffect(() => {
    const blur = () => {
      if (picking.current || busy) return;
      leave(true);
      void api.hide();
    };
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, [api, busy]);
  useLayoutEffect(() => {
    if (input.current && !sent && input.current.value === text) fitTextarea(input.current, 48, 90);
  }, [sent, text]);
  const take = async () => {
    if (disabled) return;
    setBusy(true);
    report(null);
    try {
      changeScreen(await api.capture());
    } catch (cause) {
      report(errorMessage(cause));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };
  const send = async (open: boolean) => {
    if (!selected || !initial || !canSend) return;
    setBusy(true);
    report(null);
    let staged: string | null = null;
    const attachments = context.attachments.map((f) => f.id);
    try {
      if (screen) {
        const bytes = atob(screen.slice(screen.indexOf(",") + 1));
        if (bytes.length > 12 * 1024 * 1024)
          throw new Error("Crop this screen to less than 12 MB.");
        staged = (
          await stage.paste(
            "",
            Array.from(bytes, (byte) => byte.charCodeAt(0)),
            "Screen.png",
          )
        ).id;
        attachments.push(staged);
      }
      await api.submit({
        agent_id: selected.id,
        folder_id: folder?.id ?? null,
        choices: draft.start() ?? {},
        text,
        attachments,
      });
      lastPlace.set(`quick.${initial.profile}`, folder?.id ?? LOOSE);
      context.consume({ text, attachments, mentions: [] });
      changeScreen(null);
      if (open) {
        leave(true);
        void api.open().catch((cause) => report(errorMessage(cause)));
      } else success(selected.name);
    } catch (cause) {
      if (staged) void stage.finish(null, staged).catch(() => {});
      report(errorMessage(cause));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };
  return (
    <main
      className="quick-window"
      data-testid="quick-window"
      aria-label="Quick window"
      onKeyDown={(event) => {
        if (composing(event.nativeEvent) || event.defaultPrevented || crop) return;
        if (event.key === "Escape" && !document.querySelector("details[open],dialog[open]")) {
          event.preventDefault();
          if (dictating) dictation?.cancel();
          else hide();
        }
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === "KeyP") {
          event.preventDefault();
          void take();
        }
      }}
    >
      <header>
        <Ghost />
        <span className="sr-only">Quick window</span>
        <button
          type="button"
          className="g-button g-button-ghost g-button-24"
          aria-label="Hide quick window"
          title="Hide (Esc)"
          onClick={hide}
        >
          <X size={14} />
        </button>
      </header>
      {sent ? (
        <div className="quick-sent" role="status">
          <span>Sent to {sent}</span>
          <button
            className="g-button g-button-primary g-button-28"
            type="button"
            onClick={() => {
              success(null);
              void api.open();
            }}
          >
            Open
          </button>
        </div>
      ) : (
        <>
          <div className="chat-composer new-chat-card quick-composer" {...context.drop}>
            <ChatImagesProvider chatId="" api={stage.images}>
              <ContextChips context={context} readOnly={busy} />
            </ChatImagesProvider>
            {screen ? (
              <div className="quick-picture">
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-24"
                  onClick={() => editScreen(true)}
                >
                  Crop screen
                </button>
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-24"
                  aria-label="Remove screen"
                  onClick={() => changeScreen(null)}
                >
                  <X size={14} />
                </button>
              </div>
            ) : null}
            <div className="chat-composer-field" data-ghost={dictation?.ghost ? "" : undefined}>
              <textarea
                ref={input}
                className="g-textarea"
                data-testid="quick-message"
                rows={2}
                aria-label="Message"
                placeholder={selected ? `Ask ${selected.name} to…` : "What should the agent do?"}
                value={text}
                readOnly={busy || dictating}
                onPaste={context.onPaste}
                onChange={(event) => {
                  dictation?.interrupt();
                  setText(event.currentTarget.value);
                }}
                onKeyDown={(event) => {
                  if (composing(event.nativeEvent) || event.key !== "Enter" || event.shiftKey)
                    return;
                  event.preventDefault();
                  if (dictating) dictation?.finish();
                  else void send(event.ctrlKey || event.metaKey);
                }}
              />
              {dictation?.ghost ? (
                <DictationGhost
                  key={dictation.ghost.key}
                  ghost={dictation.ghost}
                  node={ghost}
                  onSettled={dictation.settled}
                />
              ) : null}
            </div>
            <input
              ref={file}
              hidden
              type="file"
              multiple
              onChange={(event) => {
                picking.current = false;
                context.addFiles(Array.from(event.target.files ?? []));
                event.target.value = "";
              }}
            />
            {dictation?.open ? (
              <DictationBar dictation={dictation} />
            ) : (
              <div className="chat-composer-controls new-chat-controls">
                <AddMenu
                  tour={null}
                  attachDisabled={disabled}
                  onAttach={() => {
                    picking.current = true;
                    file.current?.click();
                  }}
                />
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-28"
                  aria-label="Take a picture of the screen"
                  title="Capture the screen behind Ghost (Ctrl+Shift+P). On Mac, allow Screen Recording for this picture."
                  disabled={disabled}
                  onClick={() => void take()}
                >
                  <Scan size={16} />
                </button>
                <NewChatControls
                  compact
                  draft={draft}
                  agent={selected}
                  state={state}
                  loose={!folder}
                  folderId={folder?.id ?? null}
                  terminal={false}
                >
                  <span />
                </NewChatControls>
                <div className="new-chat-send">
                  {dictation ? <DictationButton dictation={dictation} disabled={disabled} /> : null}
                  <button
                    type="button"
                    className="g-button g-button-accent new-chat-start"
                    data-with-message={canSend ? "" : undefined}
                    aria-label="Send"
                    title="Enter sends. Ctrl+Enter sends and opens the chat."
                    disabled={!canSend}
                    onClick={() => void send(false)}
                  >
                    {busy ? <PixelLoader size={16} tempo="tool" /> : <ArrowUp size={16} />}
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="quick-place">
            <Select
              className="new-chat-place"
              aria-label="Project folder"
              value={folder?.id ?? LOOSE}
              disabled={busy}
              onChange={(event) => choosePlace(event.currentTarget.value)}
            >
              <option value={LOOSE}>{NO_FOLDER}</option>
              {places.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Select
              className="new-chat-place"
              aria-label="Agent"
              value={selected?.id ?? ""}
              onChange={(event) => draft.chooseAgent(event.currentTarget.value)}
              disabled={busy || !agents.length}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
          {error || context.error ? (
            <p className="ui-error" role="alert">
              {error ?? context.error}
            </p>
          ) : null}
          {crop && screen ? (
            <ScreenCrop source={screen} apply={changeScreen} close={() => editScreen(false)} />
          ) : null}
        </>
      )}
    </main>
  );
}

export function mountQuick(container: HTMLElement, store: AppStore) {
  createRoot(container).render(
    <QuickWindow
      app={store}
      draft={new NewChatDraft(tauriTransport)}
      api={native}
      stage={stagingApi}
    />,
  );
}
