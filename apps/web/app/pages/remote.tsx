import {
  AgentMark,
  bezierEase,
  Ghost,
  type GhostHandle,
  PixelLoader,
  StatusDot,
  Wordmark,
} from "@ghost/ui/graphite";
import {
  type ChangeEvent,
  type FormEvent,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type {
  SessionStatus,
  UiAnswer,
  UiField,
  UiPrompt,
  UiQuestion,
  WorkspaceChat,
} from "../../../desktop/src/bindings";
import {
  ChatDrawing,
  FolderDrawing,
  RemoteDrawing,
} from "../../../desktop/src/components/art/Drawings";
import {
  type AskedRow,
  asked,
  askedContent,
  askedParts,
  askedPrompt,
  seen,
} from "../../../desktop/src/lib/chat/asked";
import {
  changeField,
  type FieldDraft,
  type FormDrafts,
  formAnswer,
  initialDrafts,
  pickChoice,
} from "../../../desktop/src/lib/chat/forms";
import { opener, type Pressed, windowEnd } from "../../../desktop/src/lib/chat/opening";
import { permissionResolutionLabel, settledQuestion } from "../../../desktop/src/lib/chat/present";
import { type SentPrompt, sentPrompt } from "../../../desktop/src/lib/chat/projectEvent";
import {
  chooseQuestionOption,
  EMPTY_QUESTION_DRAFT,
  type QuestionDraft,
  type QuestionDrafts,
  questionsAnswer,
  writeQuestionText,
} from "../../../desktop/src/lib/chat/questions";
import { diagnosticText, failureReason } from "../../../desktop/src/lib/chat/stepText";
import { groupResult, toolPhrase, toolsSummary } from "../../../desktop/src/lib/chat/toolWords";
import {
  type PermissionItem,
  type QuestionItem,
  type RenderedItem,
  type RenderedSegment,
  renderCache,
  stopReasonLabel,
} from "../../../desktop/src/lib/chat/transcript";
import { workedLabel, workFold } from "../../../desktop/src/lib/chat/workFold";
import { formatDuration } from "../../../desktop/src/lib/format";
import { AroundPage, useAround, useHome, usePush } from "../remote/around";
import { broughtBack, useBack, useLayer } from "../remote/back";
import { ghostWindow, inGhost, joinWindow, onWindowLook, windowLook } from "../remote/bridge";
import {
  type Look,
  lookOf,
  type OpenChat,
  type Overview,
  parsePairing,
  RemoteClient,
  type State,
} from "../remote/client";
import { Home } from "../remote/home";
import {
  AgentMessage,
  PhotoPicker,
  PhotoStrip,
  SentMessage,
  StepOutput,
  UploadProgress,
} from "../remote/images";
import { CopyForApp, HomeOffer, PairByLink } from "../remote/install";
import { keptLook, LOOK_SCRIPT } from "../remote/lastLook";
import { chatShortcut, takePairingLink } from "../remote/link";
import { Markdown } from "../remote/markdown";
import { type Draft, draftFor } from "../remote/messages";
import { Notice } from "../remote/notice";
import { NotificationsQuestion, NotificationsRow } from "../remote/notifications";
import { ChatPickers } from "../remote/pickers";
import { Push } from "../remote/push";
import { Sheet } from "../remote/sheet";
import { keepsPairings, loadHosts, type SavedHost } from "../remote/storage";
import "../styles/remote.css";

export const meta = () => [
  { title: "Remote · Ghost" },
  { name: "robots", content: "noindex" },
  { name: "referrer", content: "no-referrer" },
  // Its name on an iPhone's home screen.
  { name: "apple-mobile-web-app-title", content: "Ghost" },
];

/** The relay is this site. A page served from this machine may name another, for development. */
function relayOrigin(): string {
  const local = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  const named = local ? new URLSearchParams(location.search).get("relay") : null;
  if (named && /^wss?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(named)) return named;
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
}

/** What the page is as an app (root.tsx names it too). */
const MANIFEST = "/remote.webmanifest";

/** Until a computer has said how it looks, the page follows the phone, as the rest of the site does. */
const DEFAULT_LOOK: Look = { appearance: "system" };

/**
 * What the page wears: its computer's look. Until the pairings are read it is the look the page
 * opened in (remote/lastLook.ts), and with a computer that has not said, or none, Ghost's own.
 */
function wornLook(state: State): Look {
  const kept = state.host ? null : lookOf(keptLook());
  return state.look ?? kept ?? DEFAULT_LOOK;
}

/** The browser's own bars, where it asks the page for their colour, in the ground of the screen in front. */
function paintBars() {
  const ground = getComputedStyle(document.documentElement).getPropertyValue("--remote-ground");
  for (const tag of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
    if (ground) tag.content = ground.trim();
}

/**
 * Puts the computer's look on the page: light or dark (the phone's own when the computer follows its
 * system, followed live), and the browser's own bars in the ground of the screen in front.
 */
function useLook({ appearance }: Look, screen: string) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const look = appearance === "system" ? (query.matches ? "light" : "dark") : appearance;
      root.dataset.theme = look;
      paintBars();
      // As an app it opens on the ground its manifest names: there is one for each look.
      const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
      if (manifest) manifest.href = look === "dark" ? "/remote-dark.webmanifest" : MANIFEST;
    };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [appearance]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another screen has another ground.
  useLayoutEffect(paintBars, [screen]);
  useEffect(
    () => () => {
      // Leaving the page gives the site its own appearance back: the phone's (root.tsx).
      delete document.documentElement.dataset.theme;
    },
    [],
  );
}

/** A keyboard takes a good part of the screen; the browser's own bars coming and going do not. */
const KEYBOARD_PX = 120;

/**
 * Keeps the page the size and place of what the phone shows. An on-screen keyboard covers the
 * page's foot without resizing it (iOS), and the browser then scrolls the whole page to reveal the
 * field, which hides the header and leaves dead space under the message box. The page takes the
 * visible area's height and top instead, so the message box sits on the keyboard.
 */
function useVisibleArea() {
  useLayoutEffect(() => {
    const area = window.visualViewport;
    if (!area) return;
    const root = document.documentElement;
    const sync = () => {
      // Zoomed in with two fingers, the visible area is a part of the page: leave the page be.
      if (area.scale > 1.01) return;
      root.style.setProperty("--remote-height", `${area.height}px`);
      root.style.setProperty("--remote-top", `${area.offsetTop}px`);
      root.toggleAttribute("data-remote-keyboard", window.innerHeight - area.height > KEYBOARD_PX);
    };
    sync();
    area.addEventListener("resize", sync);
    area.addEventListener("scroll", sync);
    return () => {
      area.removeEventListener("resize", sync);
      area.removeEventListener("scroll", sync);
      root.style.removeProperty("--remote-height");
      root.style.removeProperty("--remote-top");
      root.removeAttribute("data-remote-keyboard");
    };
  }, []);
}

/** The session with the computer, and what is round it (remote/around.ts). */
interface Page {
  readonly client: RemoteClient;
  readonly home: Home;
  readonly push: Push;
}

export default function RemotePage() {
  useVisibleArea();
  useBack();
  const [page, setPage] = useState<Page | null>(null);
  // A pairing link waits for a tap. Opening the page pairs nothing by itself, so a program that
  // only opens links (a mail or chat scanner) cannot spend the link or become a device.
  const [asking, setAsking] = useState<string | null>(null);
  // Whether the client has started: a link on a fresh page waits for the tap before anything
  // connects, and "Not now" then connects to what is already paired.
  const started = useRef(false);
  useEffect(() => {
    // Development only: `/remote?fixture` stands in for a paired computer, so the page can be
    // looked at without one (remote/fixture.ts). A build drops this branch and its module.
    if (import.meta.env.DEV && new URLSearchParams(location.search).has("fixture")) {
      let wanted = true;
      const search = new URLSearchParams(location.search);
      void import("../remote/fixture").then(({ fixturePage }) => {
        if (!wanted) return;
        setPage(fixturePage(search));
        if (search.get("view") === "pair") setAsking("fixture");
        else started.current = true;
      });
      return () => {
        wanted = false;
      };
    }
    const next = new RemoteClient(relayOrigin());
    const home = new Home();
    const push = new Push(next, home);
    const link = takePairingLink(window);
    const shortcut = chatShortcut(link);
    if (link === "" || shortcut) {
      started.current = true;
      void next.start("", shortcut);
    } else setAsking(link);
    setPage({ client: next, home, push });
    // A link can also arrive while the page is open: a scanned code or a pasted link changes only
    // the part after the `#`, which reloads nothing. It asks the same question over whatever is on
    // screen.
    const arrived = () => {
      const fresh = takePairingLink(window);
      const chat = chatShortcut(fresh);
      if (chat) {
        if (next.getState().hosts.some((entry) => entry.hostId === chat.computer)) {
          next.show(chat.computer, chat.chat);
        }
      } else if (fresh !== "") setAsking(fresh);
    };
    // Back in front, the network back or gone, or restored from the back-forward cache: check the
    // session, and see whether a notification was pressed.
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      next.wake();
      push.wake();
      home.wake();
    };
    const shown = () => {
      arrived();
      wake();
    };
    window.addEventListener("hashchange", arrived);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("offline", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", shown);
    return () => {
      window.removeEventListener("hashchange", arrived);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", shown);
      push.stop();
      home.stop();
      next.stop();
    };
  }, []);
  const around = useMemo(() => page && { ...page, pair: setAsking }, [page]);
  const client = page?.client;
  // In the window of a Ghost on another computer, the page tells that window how it stands.
  useEffect(() => {
    const ghost = client && ghostWindow();
    return ghost ? joinWindow(client, ghost) : undefined;
  }, [client]);
  return (
    <main id="main" className="remote">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed, hashed script. */}
      <script dangerouslySetInnerHTML={{ __html: LOOK_SCRIPT }} />
      <AroundPage value={around}>
        {client && asking !== null ? (
          <Themed client={client}>
            <PairQuestion
              link={asking}
              client={client}
              under={started.current}
              onPair={() => {
                setAsking(null);
                started.current = true;
                void client.pair(asking);
              }}
              onNotNow={() => {
                setAsking(null);
                // On a fresh page nothing has connected yet; on a page in use, nothing changes.
                if (!started.current) {
                  started.current = true;
                  void client.start("");
                }
              }}
            />
          </Themed>
        ) : client ? (
          <Themed client={client}>
            <Remote client={client} />
          </Themed>
        ) : (
          <Centered title="Remote">
            <p className="script-loading">Connecting to your computer.</p>
            <noscript>
              <p>This page needs JavaScript: it encrypts everything in your browser.</p>
            </noscript>
          </Centered>
        )}
      </AroundPage>
    </main>
  );
}

/**
 * Asks before a pairing link is used. A computer this browser is already paired with is named: the
 * link pairs it again, with a new key that replaces the old one.
 */
function PairQuestion({
  link,
  client,
  under,
  onPair,
  onNotNow,
}: {
  readonly link: string;
  readonly client: RemoteClient;
  /** Whether it stands over a page that was in use, which Back leads to. */
  readonly under: boolean;
  readonly onPair: () => void;
  readonly onNotNow: () => void;
}) {
  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState);
  const [{ way }] = useHome();
  useLayer(under, onNotNow);
  const hostId = parsePairing(link)?.hostId ?? null;
  const [saved, setSaved] = useState<readonly SavedHost[]>(state.hosts);
  useEffect(() => {
    let live = true;
    void loadHosts().then((hosts) => {
      if (live) setSaved(hosts);
    });
    return () => {
      live = false;
    };
  }, []);
  const known = hostId ? saved.find((host) => host.hostId === hostId) : undefined;
  return (
    <Centered
      title={known ? "Pair this browser again?" : "Pair this browser?"}
      drawing={<RemoteDrawing state="asking" />}
    >
      {known ? (
        <p>
          This browser is already paired with {known.hostName}. Pairing again gives it a new key
          there, and the old one stops working.
        </p>
      ) : (
        <p>
          This link pairs this browser with your computer. Once paired, it can read your chats there
          and direct your agents, which can edit files and run commands.
        </p>
      )}
      <p>Go on only if you opened this link from your own computer just now.</p>
      <p className="remote-card-actions">
        <button type="button" className="g-button g-button-primary remote-button" onClick={onPair}>
          {known ? "Pair again" : "Pair this browser"}
        </button>
        <button type="button" className="g-button remote-button remote-quiet" onClick={onNotNow}>
          Not now
        </button>
      </p>
      {way === "steps" ? <CopyForApp link={link} /> : null}
    </Centered>
  );
}

function Themed({
  client,
  children,
}: {
  readonly client: RemoteClient;
  readonly children: ReactNode;
}) {
  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState);
  const inside = state.chat !== null || state.opening !== null;
  // In Ghost's own window the page wears that window's look, whatever its computer has on.
  const around = useSyncExternalStore(onWindowLook, windowLook, () => null);
  useLook(
    around ? { appearance: around } : wornLook(state),
    inside ? `chat ${state.phase.name}` : state.phase.name,
  );
  return children;
}

function Remote({ client }: { readonly client: RemoteClient }) {
  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState);
  // Why the last chat tapped did not open. Kept here, not in the list: the list is off screen
  // while a chat opens, so what it held of a failed open was gone when it came back, and the
  // tap looked as if it had done nothing.
  const [unopened, setUnopened] = useState<{ device?: string; message: string }>();
  const setError = (message: string) => setUnopened({ device: state.deviceId, message });
  const [{ installed, device }] = useHome();
  const { pair } = useAround();
  // A chat comes in from the right, and the list it was opened from comes back from the left.
  const inside = Boolean(state.chat || state.opening);
  useLayer(inside, () => client.close());
  const last = useRef(inside);
  const back = last.current && !inside;
  useEffect(() => {
    last.current = inside;
  }, [inside]);
  if (state.phase.name === "empty")
    return (
      <Centered title="Reach your computer from here." drawing={<RemoteDrawing state="off" />}>
        <p>
          In Ghost on your computer, open Settings, then Remote access, and choose Pair a device.{" "}
          {!installed
            ? "Scan the code it shows with this device, or open its link here."
            : device === "apple"
              ? "Scan the code it shows, choose Copy link where it opens, and paste it here."
              : "Copy its link and paste it here."}
        </p>
        {installed ? (
          <PairByLink onLink={pair} />
        ) : (
          <p>
            <a className="g-button remote-button remote-quiet" href="/download">
              Get Ghost
            </a>
          </p>
        )}
      </Centered>
    );
  if (state.phase.name === "ended") {
    const ended = state.phase;
    const back = ended.back ? state.hosts.find((host) => host.hostId === ended.back) : undefined;
    const first = back ?? state.hosts[0];
    return (
      <Centered title="This pairing is over." drawing={<RemoteDrawing state="off" />}>
        <p role="status">{ended.reason}</p>
        {/* What there is to do now, one under the other and all as wide as the widest. */}
        <div className="remote-stack">
          {ended.refused ? (
            <Refused client={client} hostId={ended.refused} />
          ) : first ? (
            <button
              type="button"
              className="g-button g-button-primary remote-button"
              onClick={() => client.use(first.hostId)}
            >
              {back ? "Back to" : "Open"} {first.hostName}
            </button>
          ) : null}
          {state.hosts
            .filter((host) => host.hostId !== (ended.refused ?? first?.hostId))
            .map((host) => (
              <button
                key={host.hostId}
                type="button"
                className="g-button remote-button remote-quiet"
                onClick={() => client.use(host.hostId)}
              >
                Switch to {host.hostName}
              </button>
            ))}
        </div>
        {installed && !ended.refused && !first ? <PairByLink onLink={pair} /> : null}
      </Centered>
    );
  }
  if (inside)
    return (
      <ChatScreen
        key={JSON.stringify([state.deviceId, state.chat?.id ?? state.opening])}
        client={client}
        state={state}
      />
    );
  return (
    <ListScreen
      key={state.deviceId}
      client={client}
      state={state}
      error={(unopened?.device === state.deviceId && unopened?.message) || state.closed || ""}
      setError={setError}
      back={back}
    />
  );
}

/** A computer turned this browser away: try again, or delete its key here. */
function Refused({ client, hostId }: { readonly client: RemoteClient; readonly hostId: string }) {
  return (
    <>
      <button
        type="button"
        className="g-button g-button-primary remote-button"
        onClick={() => client.use(hostId)}
      >
        Try again
      </button>
      <button
        type="button"
        className="g-button remote-button remote-quiet"
        onClick={() => void client.discard(hostId)}
      >
        Forget this computer
      </button>
    </>
  );
}

/**
 * A screen with one thing to say, in the middle of it: the ghost (or a drawing of what the screen is
 * about, which has the ghost in it), a statement in the display face, its words, and at most one
 * filled button. The name at its head leads to the site, but not out of the page as an app.
 */
function Centered({
  title,
  drawing,
  children,
}: {
  readonly title: string;
  readonly drawing?: ReactNode;
  readonly children: ReactNode;
}) {
  const app = useContext(AroundPage)?.home.getState().installed;
  return (
    <div className="remote-centered">
      {app ? (
        <span className="remote-home">
          <Wordmark size={17} />
        </span>
      ) : (
        <a className="remote-home" href="/">
          <Wordmark size={17} />
        </a>
      )}
      <div className="remote-said">
        <div className="remote-art">
          {drawing ?? <Ghost className="remote-art-ghost" look mood="wait" />}
        </div>
        <h1 className="g-statement">{title}</h1>
        {children}
      </div>
    </div>
  );
}

/** Where the session stands, in a word or two. */
function linkWords(state: State): { readonly text: string; readonly tone: "ok" | "wait" | "away" } {
  if (state.unreachable && state.phase.name !== "ready")
    return { text: "Not reachable", tone: "away" };
  switch (state.phase.name) {
    case "ready":
      return { text: "Connected", tone: "ok" };
    case "away":
      return { text: "Computer is away", tone: "away" };
    default:
      return { text: "Connecting", tone: "wait" };
  }
}

/** The connection's state as a dot and its words; a loader while it connects. */
function LinkState({ state }: { readonly state: State }) {
  const link = linkWords(state);
  return (
    <p className="remote-link" data-tone={link.tone} role="status">
      {link.tone === "wait" ? (
        <PixelLoader size={10} tempo="tool" />
      ) : (
        <span className="remote-link-dot" aria-hidden="true" />
      )}
      <span className="remote-link-words">{link.text}</span>
    </p>
  );
}

/** The ghost at the head of the list is how the connection stands: it waits, it is up, it sleeps. */
function LinkGhost({ state }: { readonly state: State }) {
  const ghost = useRef<GhostHandle>(null);
  const { tone } = linkWords(state);
  const last = useRef(tone);
  useEffect(() => {
    // Glad that the computer answers, when it had not.
    if (tone === "ok" && last.current !== "ok") ghost.current?.cheer();
    last.current = tone;
  }, [tone]);
  return (
    <Ghost
      ref={ghost}
      small
      calm
      mood={tone === "ok" ? "idle" : tone === "away" ? "asleep" : "wait"}
    />
  );
}

type Tone = "working" | "attention" | "idle" | "failed";

function statusWords(chat: WorkspaceChat["chat"]): { readonly text: string; readonly tone: Tone } {
  if (chat.needs_attention) return { text: "Needs you", tone: "attention" };
  const words: Record<SessionStatus, readonly [string, Tone]> = {
    running: ["Working", "working"],
    starting: ["Starting", "working"],
    cancelling: ["Stopping", "working"],
    stopping: ["Stopping", "working"],
    ready: ["Idle", "idle"],
    stopped: ["Stopped", "idle"],
    failed: ["Failed", "failed"],
    auth_required: ["Needs sign-in on the computer", "failed"],
  };
  const [text, tone] = words[chat.status];
  return { text, tone };
}

/** An agent's mark with the chat's state in its place, as the desktop's sidebar shows it. */
function Mark({ chat, size }: { readonly chat: WorkspaceChat["chat"]; readonly size: number }) {
  const { tone } = statusWords(chat);
  const state =
    tone === "attention"
      ? "waiting"
      : tone === "working"
        ? "tool"
        : tone === "failed"
          ? "error"
          : "idle";
  return (
    <AgentMark
      agent={chat.agent_id}
      size={size}
      state={state}
      label={`${chat.agent_name}, ${statusWords(chat).text}`}
    />
  );
}

function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 30
    ? `${days}d`
    : new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });
}

const message = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong.";

function ListScreen({
  client,
  state,
  error,
  setError,
  back,
}: {
  readonly client: RemoteClient;
  readonly state: State;
  /** Why a chat did not open, or closed by itself. */
  readonly error: string;
  readonly setError: (words: string) => void;
  /** Whether a chat was on screen just before. */
  readonly back: boolean;
}) {
  // What a swipe already brought back does not come in once more.
  const [cameBack] = useState(back && !broughtBack());
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase();
  const [menu, setMenu] = useState(false);
  const [{ installed, way, settled }] = useHome();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const overview = state.overview;
  // Decided as the list is first drawn: the offer never moves a row that is about to be pressed.
  const offered = useRef<boolean | null>(null);
  if (overview) offered.current ??= way !== null && settled === false;
  const away = state.phase.name === "away" || (state.phase.name !== "ready" && state.unreachable);
  const name = state.host?.name || overview?.host_name || "Your computer";
  const matches = useMemo(() => {
    if (!overview) return [];
    const names = new Map(overview.projects.map((project) => [project.id, project.name]));
    return overview.chats.filter(
      ({ chat, project_id, archived }) =>
        !archived &&
        (!search ||
          [chat.title, chat.agent_name, names.get(project_id)].some((value) =>
            value?.toLocaleLowerCase().includes(search),
          )),
    );
  }, [overview, search]);
  const groups = useMemo(() => {
    if (!overview) return [];
    return overview.projects
      .map((project) => ({
        project,
        chats: matches.filter(
          (entry) => entry.project_id === project.id && !entry.chat.needs_attention,
        ),
      }))
      .filter((group) => group.chats.length > 0)
      .sort((a, b) => (b.chats[0]?.chat.updated_at ?? 0) - (a.chats[0]?.chat.updated_at ?? 0));
  }, [overview, matches]);
  const waiting = matches.filter((entry) => entry.chat.needs_attention);
  const projectName = (id: string) =>
    overview?.projects.find((project) => project.id === id)?.name ?? "";
  const folders = overview?.projects.flatMap((project) => project.folders) ?? [];
  const open = (id: string) => {
    setError("");
    client.open(id).catch((failure) => setError(message(failure)));
  };
  const row = (chat: WorkspaceChat["chat"], project?: string) => {
    const status = statusWords(chat);
    return (
      <li key={chat.id}>
        <button
          type="button"
          className="remote-chat-row"
          data-tone={status.tone}
          onClick={() => open(chat.id)}
        >
          <Mark chat={chat} size={28} />
          <span className="remote-chat-text">
            <strong>{chat.title || "Untitled chat"}</strong>
            <span>
              {chat.agent_name} · {status.text}
              {project ? ` · ${project}` : ""}
            </span>
          </span>
          <time dateTime={new Date(chat.updated_at).toISOString()}>
            {ago(chat.updated_at, now)}
          </time>
        </button>
      </li>
    );
  };
  return (
    <div className="remote-screen remote-list-screen" data-back={cameBack ? "" : undefined}>
      {/* In Ghost's window that window heads the page, with the computer's name, how it stands, and
          what becomes of its pairing. */}
      {inGhost() ? (
        <h1 className="sr-only">{name}</h1>
      ) : (
        <header className="remote-bar">
          {installed ? (
            <span className="remote-mark">
              <LinkGhost state={state} />
            </span>
          ) : (
            <a className="remote-mark" href="/" aria-label="Ghost">
              <LinkGhost state={state} />
            </a>
          )}
          <div className="remote-bar-title">
            <h1>{name}</h1>
            <LinkState state={state} />
          </div>
          <button
            type="button"
            className="remote-icon"
            aria-label="This computer"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <Dots />
          </button>
        </header>
      )}
      {menu ? <HostMenu client={client} state={state} onClose={() => setMenu(false)} /> : null}
      <div className="remote-list">
        {overview && overview.chats.length > 5 && (
          <input
            type="search"
            className="g-input remote-filter"
            aria-label="Find a chat"
            placeholder="Find a chat, project or agent"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        )}
        {error ? (
          <Notice tone="danger" role="alert">
            {error}
          </Notice>
        ) : null}
        {away ? (
          <Notice
            tone="warning"
            action={
              <button
                type="button"
                className="g-button g-button-ghost g-button-44"
                onClick={() => client.wake()}
              >
                Reconnect
              </button>
            }
          >
            {state.unreachable
              ? "Your computer is not reachable from here. Check that this device is online. This page connects by itself once it is."
              : state.held === "signed_out"
                ? "Ghost on your computer is not signed in to its Ghost account. Sign in there, under Settings, Remote access. This page connects by itself once it is."
                : state.held === "paused"
                  ? "Your Ghost plan has no room for your computer right now, or could not be checked. Open Ghost there, under Settings, Remote access, to see which. This page connects by itself once it can."
                  : "Your computer is not answering. Check that Ghost is open, awake and online. This page reconnects automatically."}
          </Notice>
        ) : null}
        {offered.current ? <HomeOffer /> : null}
        {overview && matches.length === 0 ? (
          search ? (
            <div className="g-empty">
              <ChatDrawing />
              <strong className="g-empty-title">No matching chats</strong>
              <button
                type="button"
                className="g-button g-button-ghost g-button-44"
                onClick={() => setQuery("")}
              >
                Clear search
              </button>
            </div>
          ) : folders.length > 0 ? (
            <div className="g-empty">
              <ChatDrawing />
              <strong className="g-empty-title">No chats yet</strong>
              <p>Start one with New chat.</p>
            </div>
          ) : (
            <div className="g-empty">
              <FolderDrawing />
              <strong className="g-empty-title">No projects yet</strong>
              <p>Add one in Ghost on your computer.</p>
            </div>
          )
        ) : null}
        {!overview && !away ? <ListSkeleton /> : null}
        {waiting.length > 0 ? (
          <section aria-labelledby="remote-waiting">
            <h2 id="remote-waiting">Needs you</h2>
            <ul className="remote-chats">
              {waiting.map((entry) => row(entry.chat, projectName(entry.project_id)))}
            </ul>
          </section>
        ) : null}
        {groups.map(({ project, chats }) => (
          <section key={project.id} aria-labelledby={`remote-project-${project.id}`}>
            <h2 id={`remote-project-${project.id}`}>{project.name}</h2>
            <ul className="remote-chats">{chats.map((entry) => row(entry.chat))}</ul>
          </section>
        ))}
      </div>
      {overview && folders.length > 0 ? (
        <div className="remote-dock">
          <button
            type="button"
            className="g-button g-button-primary remote-button remote-new"
            disabled={state.phase.name !== "ready"}
            onClick={() => setCreating(true)}
          >
            <Plus />
            New chat
          </button>
        </div>
      ) : null}
      {creating && overview ? (
        <NewChat
          client={client}
          state={state}
          overview={overview}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </div>
  );
}

/** Where the chats will be, while the computer reads them. */
function ListSkeleton() {
  return (
    <div className="remote-skeleton" role="status" aria-label="Reading your chats">
      {[0, 1, 2, 3].map((index) => (
        <span
          key={index}
          className="remote-skeleton-row"
          style={{ animationDelay: `${index * 90}ms` }}
        />
      ))}
    </div>
  );
}

function HostMenu({
  client,
  state,
  onClose,
}: {
  readonly client: RemoteClient;
  readonly state: State;
  readonly onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [{ installed }] = useHome();
  const { pair } = useAround();
  useLayer(true, onClose);
  const others = state.hosts.filter((host) => host.hostId !== state.host?.id);
  return (
    <div className="remote-menu">
      <p>
        {state.host?.name || "This computer"} · {linkWords(state).text}
      </p>
      {confirming ? (
        <>
          <p>
            Forgetting this computer unpairs this browser. You’ll need a new pairing link to use it
            here again.
          </p>
          <div className="remote-card-actions">
            <button
              type="button"
              className="g-button g-button-outline g-button-44"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="g-button remote-button remote-quiet remote-danger"
              onClick={() => {
                onClose();
                void client.forget();
              }}
            >
              Unpair
            </button>
          </div>
        </>
      ) : (
        <>
          {others.map((host) => (
            <button
              key={host.hostId}
              type="button"
              className="g-button remote-button remote-host remote-quiet"
              onClick={() => {
                onClose();
                client.use(host.hostId);
              }}
            >
              Switch to {host.hostName}
            </button>
          ))}
          <NotificationsRow state={state} />
          {installed ? (
            <button
              type="button"
              className="g-button remote-button remote-host remote-quiet"
              aria-haspopup="dialog"
              onClick={() => setPairing(true)}
            >
              Pair another computer
            </button>
          ) : null}
          {pairing ? (
            <Sheet onClose={() => setPairing(false)}>
              {(titleId) => (
                <div className="remote-pairing">
                  <h2 id={titleId}>Pair another computer</h2>
                  <p className="remote-hint">
                    In Ghost on that computer, open Settings, then Remote access, and choose Pair a
                    device. Copy its link and paste it here.
                  </p>
                  <PairByLink onLink={pair} />
                </div>
              )}
            </Sheet>
          ) : null}
          <button
            type="button"
            className="g-button g-button-ghost remote-button remote-host remote-danger"
            onClick={() => setConfirming(true)}
          >
            Forget this computer
          </button>
          {!keepsPairings() && <p>This browser keeps pairings only until the page closes.</p>}
        </>
      )}
    </div>
  );
}

function NewChat({
  client,
  state,
  overview,
  onClose,
}: {
  readonly client: RemoteClient;
  readonly overview: Overview;
  readonly state: State;
  readonly onClose: () => void;
}) {
  const folders = overview.projects.flatMap((project) =>
    project.folders.map((folder) => ({ project, folder })),
  );
  const agents = overview.agents.filter((agent) => agent.available);
  const [, push] = usePush();
  const device = state.deviceId ?? "";
  const draft = draftFor(client, device, null);
  const value = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const { agent, pending: busy, text, error } = value;
  const folder = value.folder || folders[0]?.folder.id || "";
  const ids = useId();
  const project = folders.find((entry) => entry.folder.id === folder)?.project;
  const usual = project?.default_agent ?? overview.default_agent;
  const usualName = agents.find((entry) => entry.id === usual)?.name;
  const canStart =
    !busy &&
    state.phase.name === "ready" &&
    (text.trim() || value.files.length) &&
    project &&
    (!agent || agents.some((entry) => entry.id === agent));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canStart) return;
    if (!value.folder) draft.edit({ folder });
    const current = draft.begin();
    if (!current) return;
    try {
      const result = await client.create(folder, current, draft.progress);
      const chatId = result.chat.chat.id;
      if (result.unsent) {
        const unsent = draftFor(client, device, chatId);
        unsent.edit({ text, files: current.files });
        unsent.fail(result.unsent);
      }
      draft.clear();
      if (client.getState().deviceId !== state.deviceId) return;
      onClose();
      await client.follow(chatId);
      if (!result.unsent) void push.sent();
    } catch (failure) {
      draft.fail(failure);
    }
  };
  return (
    <Sheet busy={busy} onClose={onClose}>
      {(titleId, leave) => (
        <form onSubmit={(event) => void submit(event)}>
          <h2 id={titleId}>New chat</h2>
          <div className="remote-fields">
            <div className="remote-field">
              <label htmlFor={`${ids}-folder`}>Folder</label>
              <select
                id={`${ids}-folder`}
                className="g-select"
                value={folder}
                disabled={busy}
                onChange={(event) => draft.edit({ folder: event.currentTarget.value, agent: "" })}
              >
                {!project && (
                  <option value={folder} disabled>
                    Choose another folder
                  </option>
                )}
                {folders.map(({ project: owner, folder: entry }) => (
                  <option key={entry.id} value={entry.id}>
                    {owner.name === entry.display_name
                      ? entry.display_name
                      : `${owner.name} · ${entry.display_name}`}
                  </option>
                ))}
              </select>
            </div>
            <div className="remote-field">
              <label htmlFor={`${ids}-agent`}>Agent</label>
              <select
                id={`${ids}-agent`}
                className="g-select"
                value={agent}
                disabled={busy}
                onChange={(event) => draft.edit({ agent: event.currentTarget.value })}
              >
                {agent && !agents.some((entry) => entry.id === agent) && (
                  <option value={agent} disabled>
                    Choose another agent
                  </option>
                )}
                <option value="">{usualName ? `${usualName} (usual)` : "The usual one"}</option>
                {agents
                  .filter((entry) => entry.id !== usual)
                  .map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>
          <label htmlFor={`${ids}-text`}>Message</label>
          <textarea
            id={`${ids}-text`}
            className="g-textarea"
            rows={4}
            value={text}
            placeholder="What should the agent do?"
            disabled={busy}
            onChange={(event) => draft.edit({ text: event.currentTarget.value })}
          />
          <PhotoStrip draft={draft} value={value} />
          <UploadProgress value={value} />
          {error ? (
            <p className="remote-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="remote-dialog-actions">
            {state.features.includes("chat_images_v1") && (
              <PhotoPicker draft={draft} disabled={busy} />
            )}
            <button
              type="button"
              className="g-button remote-button remote-quiet"
              disabled={busy}
              onClick={leave}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="g-button g-button-primary remote-button"
              disabled={!canStart}
            >
              {busy ? "Starting" : "Start chat"}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

function ChatScreen({ client, state }: { readonly client: RemoteClient; readonly state: State }) {
  const chat = state.chat;
  const summary =
    chat?.snapshot.chat ??
    state.overview?.chats.find((entry) => entry.chat.id === state.opening)?.chat ??
    null;
  const status = summary ? statusWords(summary) : null;
  // A turn is under way, whether the agent is working or waiting on an answer.
  const running = summary ? ["running", "starting", "cancelling"].includes(summary.status) : false;
  const working = running && !summary?.needs_attention;
  const [error, setError] = useState("");
  /** How often the person has sent something here. */
  const [said, setSaid] = useState(0);
  const [picking, setPicking] = useState(false);
  const ready = state.phase.name === "ready" && !state.opening;
  const pickers = state.features.includes("pickers") && ready;
  const images = state.features.includes("chat_images_v1") && ready;
  const [stopping, setStopping] = useState(false);
  const [computers, setComputers] = useState(false);
  const [, push] = usePush();
  const stop = async () => {
    if (!chat || !ready || stopping) return;
    setStopping(true);
    setError("");
    try {
      await client.interrupt(chat.id);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setStopping(false);
    }
  };
  return (
    <div className="remote-screen remote-chat-screen">
      <header className="remote-bar">
        <button
          type="button"
          className="remote-icon"
          aria-label="All chats"
          onClick={() => client.close()}
        >
          <Back />
        </button>
        {summary ? <Mark chat={summary} size={24} /> : null}
        <div className="remote-bar-title">
          <h1>{summary?.title || "Untitled chat"}</h1>
          {ready ? (
            <p className="remote-link" data-tone={status?.tone ?? "idle"} role="status">
              <span className="remote-link-words">
                {[summary?.agent_name, status?.text].filter(Boolean).join(" · ")}
              </span>
            </p>
          ) : (
            <LinkState state={state} />
          )}
        </div>
        {state.hosts.length > 1 && (
          <button
            type="button"
            className="remote-icon"
            aria-label="This computer"
            aria-expanded={computers}
            onClick={() => setComputers(!computers)}
          >
            <Dots />
          </button>
        )}
        {chat && summary && pickers ? (
          <button
            type="button"
            className="remote-icon"
            aria-label="Model and agent"
            aria-haspopup="dialog"
            onClick={() => setPicking(true)}
          >
            <Sliders />
          </button>
        ) : null}
      </header>
      {computers && <HostMenu client={client} state={state} onClose={() => setComputers(false)} />}
      {picking && pickers && chat && summary ? (
        <ChatPickers
          client={client}
          chatId={chat.id}
          agentId={summary.agent_id}
          agentName={summary.agent_name}
          agents={state.overview?.agents ?? []}
          key={summary.agent_id}
          running={running || summary.status === "stopping" || summary.needs_attention}
          onClose={() => setPicking(false)}
        />
      ) : null}
      {chat ? (
        <ChatBody
          client={client}
          chat={chat}
          said={said}
          working={working && ready}
          ready={ready}
          images={images}
          error={error}
          onError={setError}
        />
      ) : (
        <div className="remote-transcript">
          <div className="remote-column">
            <p className="remote-opening" role="status">
              <PixelLoader size={12} tempo="tool" />
              {ready ? "Opening the chat." : `Waiting for ${state.host?.name || "your computer"}.`}
            </p>
          </div>
        </div>
      )}
      {chat ? <NotificationsQuestion state={state} /> : null}
      {chat ? (
        <Composer
          key={chat.id}
          disabled={!ready}
          working={running}
          asking={summary?.needs_attention ?? false}
          stopping={stopping || summary?.status === "cancelling"}
          draft={draftFor(client, state.deviceId ?? "", chat.id)}
          images={images}
          onSend={(draft) => {
            setSaid((times) => times + 1);
            const sending = client.send(chat.id, draft.read(), draft.progress);
            void sending.then(() => push.sent()).catch(() => {});
            return sending;
          }}
          onStop={() => void stop()}
        />
      ) : null}
    </div>
  );
}

function ChatBody({
  client,
  chat,
  said,
  working,
  ready,
  images,
  error,
  onError,
}: {
  readonly client: RemoteClient;
  readonly chat: OpenChat;
  /** How often the person has sent something here. */
  readonly said: number;
  readonly working: boolean;
  readonly ready: boolean;
  readonly images: boolean;
  readonly error: string;
  readonly onError: (message: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  /** Whether the reader is at the newest words: only then does new text pull the view down. */
  const pinned = useRef(true);
  /**
   * They were there, and have opened something above: its line stays where they pressed it. They
   * are there again once it is closed, or once they send something.
   */
  const held = useRef(false);
  /** The part whose line was pressed, while the view goes along to show what opens in it. */
  const opening = useRef<(Pressed & { readonly part: Element; readonly since: number }) | null>(
    null,
  );
  const along = useRef(0);
  /** While older messages load: how far from the bottom the reader is, to keep their place. */
  const anchor = useRef<number | null>(null);
  /**
   * The heights the view was last put right for. A scroll that comes with others is not the reader's:
   * as work folds and a keyboard comes, the browser moves the view by itself and says so first. Nor
   * is one before there are any, which is how the page itself went to the newest words.
   */
  const settled = useRef<{ readonly view: number; readonly content: number } | null>(null);
  const [below, setBelow] = useState(false);
  /** Whether there is a way back to the newest words to offer: it does not change on the way. */
  const tell = useCallback((node: HTMLElement) => {
    if (opening.current === null)
      setBelow(!pinned.current && toEnd(node) >= 80 && !answering(node));
  }, []);
  /** Reads off the view whether the reader is at the newest words. */
  const look = useCallback(
    (node: HTMLElement) => {
      if (anchor.current !== null) anchor.current = node.scrollHeight - node.scrollTop;
      else if (opening.current === null) {
        pinned.current = toEnd(node) < (held.current ? AT_END : 80);
        if (pinned.current) held.current = false;
      }
      tell(node);
    },
    [tell],
  );
  /** The reader does something else than what they opened, or it is open. */
  const letBe = useCallback(() => {
    cancelAnimationFrame(along.current);
    opening.current = null;
  }, []);
  useEffect(() => letBe, [letBe]);
  const goAlong = () => {
    const node = scroller.current;
    const pressed = opening.current;
    if (!node || !pressed) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const time = still ? 1 : (performance.now() - pressed.since) / GLIDE_MS;
    const end = windowEnd(pressed, {
      row: placeOf(pressed.part, node),
      total: node.scrollHeight,
      window: node.clientHeight,
      part: glide(Math.min(1, time)),
      glides: false,
      rest: 0,
      running: working,
    });
    if (pressed.part.isConnected && end > node.scrollTop + node.clientHeight)
      node.scrollTop = end - node.clientHeight;
    if (time < 1) along.current = requestAnimationFrame(goAlong);
    else {
      letBe();
      look(node);
    }
  };
  const press = (target: EventTarget) => {
    const node = scroller.current;
    const line = opener(target);
    if (!node || !line) return;
    letBe();
    // "Show all" goes down with what it opens: its part begins where it did.
    const part = line.parentElement ?? line;
    const { height } = line.getBoundingClientRect();
    const place = placeOf(line, node);
    const head = place - placeOf(part, node);
    opening.current = {
      part,
      since: performance.now(),
      head,
      foot: head + height,
      below: node.scrollHeight - place - height,
      room: node.scrollTop + node.clientHeight - place,
      followed: pinned.current,
    };
    held.current ||= pinned.current;
    pinned.current = false;
    along.current = requestAnimationFrame(goAlong);
  };
  const replies = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const alive = chat.snapshot.chat.status !== "stopped" && chat.snapshot.chat.status !== "failed";
  // Each turn keeps its rendering until it changes, so a streamed word redraws one turn.
  const [cache] = useState(renderCache);
  const segments = useMemo(() => cache(chat.transcript, alive), [cache, chat.transcript, alive]);
  const heard = useRef(said);
  useLayoutEffect(() => {
    if (heard.current === said) return;
    heard.current = said;
    letBe();
    held.current = false;
    pinned.current = true;
  }, [said, letBe]);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    if (anchor.current !== null && !chat.loadingEarlier) {
      node.scrollTop = node.scrollHeight - anchor.current;
      anchor.current = null;
      return;
    }
    // Nobody's field goes away under their fingers as an agent writes on.
    if (pinned.current && !fieldIn(node)) node.scrollTop = node.scrollHeight;
    if (!chat.loadingEarlier) tell(node);
  });
  // The keyboard opening makes the transcript shorter: a reader at the newest words stays there.
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const watch = new ResizeObserver(() => {
      const before = settled.current?.view ?? 0;
      const covered = before - node.clientHeight;
      settled.current = { view: node.clientHeight, content: node.scrollHeight };
      // What was opened is closed as the keyboard comes: the end is back where it was, under it.
      if (held.current && opening.current === null && toEnd(node) - covered < AT_END) {
        held.current = false;
        pinned.current = true;
      }
      const field = fieldIn(node, before);
      if (pinned.current && !field) {
        node.scrollTop = node.scrollHeight;
        tell(node);
        return;
      }
      // Only a keyboard moves what is being filled in: into the view, and at the end with what is
      // under it.
      if (field && covered > 0) {
        const to = pinned.current ? node.scrollHeight : node.scrollTop;
        node.scrollTop = withField(field, node, to);
      }
      // The end may have come to the reader, or gone from them, with nothing that scrolled.
      look(node);
    });
    watch.observe(node);
    if (node.firstElementChild) watch.observe(node.firstElementChild);
    return () => watch.disconnect();
  }, [look, tell]);
  const reply = useCallback(
    (request: string, act: () => Promise<void>) => {
      if (!ready || replies.current.has(request)) return;
      onError("");
      replies.current.add(request);
      setPending(new Set(replies.current));
      void act()
        .catch((failure) => onError(message(failure)))
        .finally(() => {
          replies.current.delete(request);
          setPending(new Set(replies.current));
        });
    },
    [ready, onError],
  );
  const onPermission = useCallback(
    (request: string, option: string | null) =>
      reply(request, () => client.permission(chat.id, request, option)),
    [client, chat.id, reply],
  );
  const onAnswer = useCallback(
    (request: string, answer: UiAnswer | null) =>
      reply(request, () => client.answer(chat.id, request, answer)),
    [client, chat.id, reply],
  );
  return (
    <div className="remote-transcript-wrap">
      <div
        className="remote-transcript"
        ref={scroller}
        onClickCapture={(event) => press(event.target)}
        onWheel={() => {
          letBe();
          held.current = false;
        }}
        onTouchMove={() => {
          letBe();
          held.current = false;
        }}
        onScroll={(event) => {
          const node = event.currentTarget;
          const at = settled.current;
          if (at?.view === node.clientHeight && at.content === node.scrollHeight) look(node);
        }}
      >
        <div className="remote-column">
          {chat.hasMore ? (
            <button
              type="button"
              className="g-button remote-button remote-quiet remote-earlier"
              disabled={!ready || chat.loadingEarlier}
              onClick={() => {
                const node = scroller.current;
                pinned.current = false;
                held.current = false;
                anchor.current = node ? node.scrollHeight - node.scrollTop : null;
                onError("");
                client.loadEarlier().catch((failure) => {
                  anchor.current = null;
                  onError(message(failure));
                });
              }}
            >
              {chat.loadingEarlier ? "Loading" : "Earlier messages"}
            </button>
          ) : null}
          {segments.length === 0 && chat.snapshot.queue.length === 0 && !working ? (
            <div className="g-empty">
              <ChatDrawing />
              <strong className="g-empty-title">Nothing here yet</strong>
              <p>Send a message.</p>
            </div>
          ) : null}
          {segments.map((segment) => (
            <Turn
              key={segment.key}
              segment={segment}
              client={client}
              chatId={chat.id}
              ready={ready}
              images={images}
              pending={pending}
              onPermission={onPermission}
              onAnswer={onAnswer}
            />
          ))}
          {chat.snapshot.queue.map((entry) => (
            <div key={entry.prompt_id} className="remote-sending" data-queued="">
              <p className="remote-pending">{entry.preview || "Image"}</p>
              <span>{entry.held ? "Held on the computer" : "Queued"}</span>
            </div>
          ))}
          {working ? <WorkingLine segment={segments.at(-1)} /> : null}
          {!ready && (
            <Notice
              tone="warning"
              role="status"
              action={
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-44"
                  onClick={() => client.wake()}
                >
                  Reconnect
                </button>
              }
            >
              Waiting for the computer. Your draft will stay here.
            </Notice>
          )}
          {error && (
            <Notice
              tone="danger"
              role="alert"
              action={
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-44"
                  disabled={!ready}
                  onClick={() => {
                    onError("");
                    void client.follow(chat.id);
                  }}
                >
                  Refresh chat
                </button>
              }
            >
              {error}
            </Notice>
          )}
        </div>
      </div>
      {below ? (
        <button
          type="button"
          className="remote-latest"
          onClick={() => {
            const node = scroller.current;
            letBe();
            held.current = false;
            pinned.current = true;
            setBelow(false);
            node?.scrollTo({ top: node.scrollHeight, behavior: "instant" });
          }}
        >
          <Down />
          Latest
        </button>
      ) : null}
    </div>
  );
}

/** How far the end of a scroller lies below its view. */
const toEnd = (node: Element): number => node.scrollHeight - node.scrollTop - node.clientHeight;

/** Nearer than this is at the end: the heights a browser says are rounded each for itself. */
const AT_END = 2.5;

/** Where a part stands in what its scroller scrolls. */
const placeOf = (part: Element, node: Element): number =>
  part.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop;

/**
 * Whether what they are to fill in is in the view. It is often taller than that, and who is in the
 * middle of it is not further up: there is no way back to offer, over the fields.
 */
function answering(node: Element): boolean {
  const view = node.getBoundingClientRect();
  return Array.from(node.getElementsByClassName("remote-card-form")).some((form) => {
    const { top, bottom } = form.getBoundingClientRect();
    return top < view.bottom && bottom > view.top;
  });
}

/** The field that is being filled in, while any of it is in the view, or was when that was `view` high. */
function fieldIn(node: Element, view = 0): Element | null {
  const field = document.activeElement;
  if (!field?.matches(":is(input, textarea):enabled") || !node.contains(field)) return null;
  const top = placeOf(field, node) - node.scrollTop;
  const seen = top < Math.max(view, node.clientHeight) && top + field.clientHeight > 0;
  return seen ? field : null;
}

/**
 * Where the view goes on its way to `top` for a field to be in it, with its question and what is
 * said about it where there is room for them. A keyboard leaves less than half of a phone, and a
 * form is often taller than that.
 */
function withField(field: Element, node: Element, top: number): number {
  // The first of several choices stands right under what they answer.
  const part = field.closest(".remote-choice:not(:first-child), [data-field]") ?? field;
  let to = top;
  for (const [box, room] of [
    [part, 12],
    [field, 2],
  ] as const) {
    const from = placeOf(box, node) - room;
    const end = from + box.getBoundingClientRect().height + 2 * room - node.clientHeight;
    to = Math.min(from, Math.max(end, to));
  }
  return to;
}

/** The view goes along as everything glides: --g-dur-glide and --g-ease. */
const GLIDE_MS = 240;
const glide = bezierEase(0.2, 0, 0, 1);

type Step = Extract<RenderedItem, { kind: "tool" | "thought" }>;
type Tool = Extract<Step, { kind: "tool" }>;

function stepName(item: Tool) {
  const phrase = toolPhrase(
    diagnosticText(item.title || item.toolName || "Step"),
    item.toolKind,
    item.display,
  );
  return [phrase.verb, phrase.object].filter(Boolean).join(" ");
}

/** One live line, using what the agent actually reported. */
function WorkingLine({ segment }: { segment?: RenderedSegment }) {
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const active =
    !segment?.end &&
    segment?.items.findLast((item) =>
      item.kind === "thought"
        ? item.thinking
        : item.kind === "tool" && (item.display === "pending" || item.display === "in_progress"),
    );
  const label =
    active && active.kind === "tool"
      ? stepName(active)
      : active && active.kind === "thought"
        ? "Thinking"
        : "Working";
  return (
    <p className="remote-working" role="status">
      <PixelLoader size={12} tempo="tool" />
      <span className="remote-steps-name">{label}</span>
      {now > started && (
        <span className="remote-working-time" aria-hidden="true">
          {formatDuration(now - started)}
        </span>
      )}
    </p>
  );
}

interface TurnProps {
  readonly segment: RenderedSegment;
  readonly client: RemoteClient;
  readonly chatId: string;
  readonly images: boolean;
  readonly ready: boolean;
  readonly pending: ReadonlySet<string>;
  readonly onPermission: (requestId: string, optionId: string | null) => void;
  readonly onAnswer: (requestId: string, answer: UiAnswer | null) => void;
}

/** Reuse the desktop policy. Errors, steering, and requests awaiting answers stay visible. */
const Turn = memo(function Turn(props: TurnProps) {
  const { segment, onPermission, onAnswer, client, chatId, images, ready, pending } = props;
  const fold = workFold(segment);
  const ended = segment.end && segment.end.stopReason !== "end_turn" ? segment.end : null;
  const render = (items: readonly RenderedItem[], inside = false) => {
    const rows: ReactNode[] = [];
    let steps: Step[] = [];
    const flush = () => {
      if (steps.length)
        rows.push(
          <Steps
            key={steps[0]?.key}
            steps={steps}
            inside={inside}
            client={client}
            chatId={chatId}
            images={images}
          />,
        );
      steps = [];
    };
    let previous: RenderedItem | undefined;
    for (const item of items) {
      if (
        item.kind === "notice" &&
        item.level === "info" &&
        previous?.kind === "notice" &&
        previous.level === "info" &&
        previous.message === item.message
      )
        continue;
      if (
        item.kind === "thought" &&
        previous?.kind === "thought" &&
        item.text.trim() &&
        item.text.trim() === previous.text.trim()
      )
        continue;
      previous = item;
      if (item.kind === "tool" || item.kind === "thought") {
        steps.push(item);
        continue;
      }
      flush();
      switch (item.kind) {
        case "user": {
          const sent = sentPrompt(item.text, item.origin);
          const context = item.steering
            ? { type: "steering" as const, message_id: item.key.slice("user:".length) }
            : segment.turnId
              ? { type: "turn" as const, turn_id: segment.turnId }
              : null;
          rows.push(
            sent.kind === "person" ? (
              <div key={item.key} className="remote-user">
                {images && context ? (
                  <SentMessage client={client} chatId={chatId} context={context} text={item.text} />
                ) : (
                  item.text
                )}
              </div>
            ) : (
              <GhostSent key={item.key} sent={sent} text={item.text} />
            ),
          );
          break;
        }
        case "message":
          rows.push(
            <AgentMessage
              key={item.key}
              client={client}
              chatId={chatId}
              text={item.text}
              images={images}
            />,
          );
          break;
        case "permission":
        case "question": {
          const request = item.request.request_id;
          const busy = pending.has(request);
          const disabled = !ready || busy;
          // A form can be filled in while the computer is away: only its answers wait.
          const form = item.kind === "question" && item.request.prompt.type === "form";
          rows.push(
            item.kind === "permission" ? (
              <PermissionCard
                key={item.key}
                item={item}
                disabled={disabled}
                onChoose={(option) => onPermission(request, option)}
              />
            ) : (
              <fieldset key={item.key} className="remote-request" disabled={form ? busy : disabled}>
                <QuestionCard
                  name={`${chatId} ${request}`}
                  prompt={item.request.prompt}
                  resolution={item.resolution}
                  away={!ready}
                  onAnswer={(answer) => onAnswer(request, answer)}
                />
              </fieldset>
            ),
          );
          break;
        }
        case "error":
          rows.push(
            <Notice key={item.key} tone="danger" className="remote-failure">
              <strong>{diagnosticText(item.message)}</strong>
              {item.detail && (
                <details>
                  <summary>Details</summary>
                  <pre>{diagnosticText(item.detail)}</pre>
                </details>
              )}
              {item.recoverable && <p>Check the last message before trying again.</p>}
            </Notice>,
          );
          break;
        case "notice":
          rows.push(
            <p key={item.key} className="remote-notice">
              {item.message}
            </p>,
          );
          break;
        case "gap":
          rows.push(
            <p key={item.key} className="remote-notice">
              Part of this turn is still being saved on the computer.
            </p>,
          );
          break;
      }
    }
    flush();
    return rows;
  };
  const failed = segment.items.filter(
    (item) => item.kind === "tool" && item.display === "failed",
  ).length;
  return (
    <div className="remote-turn">
      {fold ? (
        <>
          {render(segment.items.slice(0, fold.from))}
          <details className="remote-steps remote-work">
            <summary>
              <Chevron />
              <span className="remote-steps-name">
                {workedLabel(fold.steps, segment.end?.durationMs ?? null, formatDuration)}
              </span>
              {failed > 0 && <span className="remote-error">{failed} failed</span>}
            </summary>
            <div className="remote-work-list">
              {render(segment.items.slice(fold.from, fold.to), true)}
            </div>
          </details>
          {render(segment.items.slice(fold.to))}
        </>
      ) : (
        render(segment.items)
      )}
      {ended &&
        !(ended.stopReason === "error" && segment.items.some((item) => item.kind === "error")) && (
          <p className="remote-notice remote-ended">{stopReasonLabel(ended)}</p>
        )}
    </div>
  );
});

/**
 * A prompt Ghost sent, not the person: a Software Factory event (a task, an assignment, a worker's
 * report, a routine) or the carry-on after a usage limit. One quiet line at the right that opens
 * what was sent, as the desktop shows it, never the person's bubble.
 */
function GhostSent({ sent, text }: { readonly sent: SentPrompt; readonly text: string }) {
  const title =
    sent.kind === "event"
      ? sent.event.title === "Software Factory"
        ? sent.event.title
        : `Software Factory: ${sent.event.title}`
      : "Carry on after the usage limit";
  const body = sent.kind === "event" ? sent.event.body : text;
  return (
    <details className="remote-steps remote-sent">
      <summary>
        <Chevron />
        <span className="remote-steps-name">{title}</span>
      </summary>
      {body ? <p className="remote-sent-body">{body}</p> : null}
    </details>
  );
}

function Steps({
  steps,
  inside,
  client,
  chatId,
  images,
}: Pick<TurnProps, "client" | "chatId" | "images"> & { steps: readonly Step[]; inside: boolean }) {
  const tools = steps.filter((step) => step.kind === "tool");
  const state = groupResult(tools);
  const one = tools.length === 1 ? tools[0] : undefined;
  const title = one
    ? diagnosticText(one.title || one.toolName || "Step")
    : tools.length
      ? toolsSummary(tools)
      : "Agent thoughts";
  const content = (
    <ul className="remote-step-list">
      {steps.map((step) => {
        if (step.kind === "thought") {
          const duration = step.durationMs ? ` · ${formatDuration(step.durationMs)}` : "";
          return (
            <li key={step.key}>
              <span className="remote-notice">Agent thoughts{duration}</span>
              {step.text.trim() && <Markdown text={step.text} />}
            </li>
          );
        }
        const details = step.content
          .map((content) => {
            switch (content.type) {
              case "text":
                return content.text;
              case "terminal":
                return content.output;
              case "diff":
                return [content.path, content.new_text].join("\n");
              default:
                return "";
            }
          })
          .filter(Boolean)
          .join("\n");
        const reason = step.display === "failed" ? failureReason(step) : null;
        const label = (
          <>
            <span>{stepName(step)}</span>
            <span>{reason ?? groupResult([step]).text}</span>
          </>
        );
        return (
          <li key={step.key} data-state={step.display}>
            {details ? (
              <details className="remote-output">
                <summary>
                  <Chevron />
                  {label}
                </summary>
                <StepOutput
                  client={client}
                  chatId={chatId}
                  text={step.display === "failed" ? diagnosticText(details) : details}
                  images={images}
                />
              </details>
            ) : (
              <span className="remote-step-label">{label}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
  return inside ? (
    content
  ) : (
    <details className="remote-steps">
      <summary>
        <Chevron />
        <span className="remote-steps-name">{title}</span>
        {state.tone !== "quiet" && (
          <span className={state.tone === "failed" ? "remote-error" : "remote-steps-state"}>
            {one && state.tone === "failed" ? (failureReason(one) ?? state.text) : state.text}
          </span>
        )}
      </summary>
      {content}
    </details>
  );
}

/** One thing a request holds, under the agent's name for it; a long text stands folded. */
function AskedText({ row }: { readonly row: AskedRow }) {
  const [open, setOpen] = useState(false);
  // A change is read line by line, each behind its sign.
  const text = row.change
    ? row.text.split("\n").map((line, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a change's lines are positional.
        <span key={at} data-op={line[0] === "+" ? "add" : line[0] === "-" ? "remove" : undefined}>
          {line}
        </span>
      ))
    : row.text;
  return (
    <div>
      <dt>{row.key}</dt>
      <dd>
        <div className="remote-asked-text" data-folded={row.more !== null && !open}>
          {text}
        </div>
        {row.more === null ? null : (
          <button
            type="button"
            className="remote-asked-more"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? "Show less" : row.more}
          </button>
        )}
      </dd>
    </div>
  );
}

/**
 * What an agent asks before it acts, and once that is answered, one line among the steps that says
 * what became of it and opens to all it asked for.
 */
function PermissionCard({
  item,
  disabled,
  onChoose,
}: {
  readonly item: PermissionItem;
  /** No answer can leave now; what is asked can still be read to its end. */
  readonly disabled: boolean;
  readonly onChoose: (optionId: string | null) => void;
}) {
  const { request, resolution } = item;
  const { options } = request;
  const { title, rows, cut } = asked(request);
  const words = title.map(({ text, code }, at) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: a title's parts are positional.
    code ? <code key={at}>{text}</code> : text,
  );
  // Its title is often the agent's own words for it: what would really be done stands below.
  const held = [...rows, ...askedContent(request)].filter((row) => !row.said);
  const partly = cut !== null || request.truncated;
  const whole = (
    <>
      {held.length > 0 ? (
        <dl className="remote-asked">
          {held.map((row, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a request's rows never change places.
            <AskedText key={at} row={row} />
          ))}
        </dl>
      ) : null}
      {partly ? (
        <p className="remote-notice">
          {cut === null
            ? "This is not all of it."
            : `This is only the beginning of ${cut.toLocaleString()} bytes.`}{" "}
          Read the rest on your computer.
        </p>
      ) : null}
    </>
  );
  if (resolution !== null) {
    const line = (
      <>
        <span>
          {permissionResolutionLabel(resolution, options)} · {words}
        </span>
      </>
    );
    return held.length > 0 || partly ? (
      <details className="remote-steps remote-settled">
        <summary>
          <Chevron />
          {line}
        </summary>
        {whole}
      </details>
    ) : (
      <p className="remote-steps remote-settled">{line}</p>
    );
  }
  return (
    <section className="remote-card" aria-label="The agent asks for permission">
      <p className="remote-card-head">
        <StatusDot tone="volt" size={7} />
        Waiting on you
      </p>
      <p className="remote-card-title">{words}</p>
      {whole}
      <fieldset className="remote-request remote-card-actions" disabled={disabled}>
        {options.map((option) => (
          <button
            key={option.option_id}
            type="button"
            // Allow once is the one filled answer, as on the desktop; the rest are quiet.
            className={
              option.kind === "allow_once"
                ? "g-button g-button-primary remote-button"
                : "g-button remote-button remote-quiet"
            }
            onClick={() => onChoose(option.option_id)}
          >
            {seen(option.label)}
          </button>
        ))}
        {options.length === 0 ? (
          <button
            type="button"
            className="g-button remote-button remote-quiet"
            onClick={() => onChoose(null)}
          >
            Decline
          </button>
        ) : null}
      </fieldset>
    </section>
  );
}

/** What an agent asks, and once it is answered, one line that opens to each part and its answer. */
function QuestionCard({
  name,
  prompt,
  resolution,
  away,
  onAnswer,
}: {
  /** Its chat and request: what a form's fields hold is kept under it. */
  readonly name: string;
  readonly prompt: UiPrompt;
  readonly resolution: QuestionItem["resolution"];
  /** No answer can leave now. */
  readonly away: boolean;
  readonly onAnswer: (answer: UiAnswer | null) => void;
}) {
  const [text, setText] = useState("");
  const waits = resolution === null;
  useEffect(() => {
    if (!waits) filledIn.delete(name);
  }, [name, waits]);
  const shown = askedPrompt(prompt);
  const words = shown.message;
  if (prompt.type === "notify") return <p className="remote-notice">{words}</p>;
  if (resolution !== null) {
    const { words, title, over, source, address, rows } = settledQuestion(prompt, resolution);
    return (
      <details className="remote-steps remote-settled" data-kind="question">
        <summary>
          <Chevron />
          <span>
            {words} · {title}
          </span>
        </summary>
        {over === null ? null : (
          <p className="remote-answered-over">
            <Paragraphs words={over} />
          </p>
        )}
        {source === null ? null : <p>From the {source} MCP server.</p>}
        {address === null ? null : <p className="remote-answered-address">{address}</p>}
        {rows.length > 0 ? (
          <dl className="remote-answered">
            {rows.map((row, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a question's parts are positional.
              <div key={at}>
                <dt>
                  <Paragraphs words={row.asked} />
                </dt>
                <dd data-none={row.answer === null ? "" : undefined}>
                  {row.answer ?? "No answer"}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </details>
    );
  }
  const dismiss = (
    <button
      type="button"
      className="g-button remote-button remote-quiet"
      disabled={away}
      onClick={() => onAnswer(null)}
    >
      Dismiss
    </button>
  );
  return (
    <section className="remote-card" aria-label="The agent asks a question">
      <p className="remote-card-head">
        <StatusDot tone="volt" size={7} />
        Waiting on you
      </p>
      <p className="remote-card-title">
        <Paragraphs words={words} />
      </p>
      {prompt.type === "confirm" ? (
        <div className="remote-card-actions">
          <button
            type="button"
            className="g-button g-button-primary remote-button"
            onClick={() => onAnswer({ type: "confirm", yes: true })}
          >
            Yes
          </button>
          <button
            type="button"
            className="g-button remote-button remote-quiet"
            onClick={() => onAnswer({ type: "confirm", yes: false })}
          >
            No
          </button>
        </div>
      ) : null}
      {prompt.type === "select" ? (
        <div className="remote-card-actions remote-card-choices">
          {prompt.options.map((option, index) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: the answer is the option's index.
              key={index}
              type="button"
              className="g-button remote-button remote-quiet"
              onClick={() => onAnswer({ type: "select", index })}
            >
              {seen(option)}
            </button>
          ))}
          {dismiss}
        </div>
      ) : null}
      {prompt.type === "input" ? (
        <form
          className="remote-card-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) onAnswer({ type: "input", text });
          }}
        >
          <input
            className="g-input"
            aria-label="Your answer"
            value={text}
            placeholder={seen(prompt.placeholder ?? "")}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <div className="remote-card-actions">
            <button
              type="submit"
              className="g-button g-button-primary remote-button"
              disabled={!text.trim()}
            >
              Answer
            </button>
            {dismiss}
          </div>
        </form>
      ) : null}
      {prompt.type === "questions" ? (
        <Questions questions={prompt.questions} onAnswer={onAnswer} dismiss={dismiss} />
      ) : null}
      {shown.type === "form" ? (
        <FormFields
          name={name}
          source={shown.source}
          fields={shown.fields}
          away={away}
          onAnswer={onAnswer}
          dismiss={dismiss}
        />
      ) : null}
      {prompt.type === "link" ? (
        <>
          <p className="remote-notice">Answer this one on your computer, or dismiss it here.</p>
          <div className="remote-card-actions">{dismiss}</div>
        </>
      ) : null}
    </section>
  );
}

/** What an agent asks: its first paragraph as a heading, and what follows it as text to read. */
function Paragraphs({
  words,
  optional = false,
}: {
  readonly words: string;
  /** It may be left without an answer, and says so. */
  readonly optional?: boolean;
}) {
  const [head, rest] = askedParts(words);
  return (
    <>
      {head}
      {optional ? <span className="remote-optional"> (optional)</span> : null}
      {rest === null ? null : <span className="remote-asked-rest">{rest}</span>}
    </>
  );
}

function Questions({
  questions,
  onAnswer,
  dismiss,
}: {
  readonly questions: readonly UiQuestion[];
  readonly onAnswer: (answer: UiAnswer) => void;
  readonly dismiss: ReactNode;
}) {
  // As the desktop fills them in: words of one's own take the place of a choice, and a choice of
  // them. A question with one choice that got both would be refused on the computer.
  const [drafts, setDrafts] = useState<QuestionDrafts>(() => new Map());
  const answer = questionsAnswer(questions, drafts);
  return (
    <form
      className="remote-card-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (answer !== null) onAnswer(answer);
      }}
    >
      {questions.map((question) => {
        const draft = drafts.get(question.id) ?? EMPTY_QUESTION_DRAFT;
        const change = (next: QuestionDraft) =>
          setDrafts((current) => new Map(current).set(question.id, next));
        const words = seen(question.question);
        return (
          <fieldset key={question.id}>
            <legend>
              <Paragraphs words={words} />
            </legend>
            <div className="g-choices">
              {question.options.map((option, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the answer is the option's index.
                <label key={index} className="remote-choice">
                  <input
                    type={question.multi_select ? "checkbox" : "radio"}
                    name={`question-${question.id}`}
                    checked={draft.selected.includes(index)}
                    onChange={() => change(chooseQuestionOption(question, draft, index))}
                  />
                  <span>
                    <strong>{seen(option.label)}</strong>
                    {option.description ? <span>{seen(option.description)}</span> : null}
                  </span>
                </label>
              ))}
              {question.allow_free_text ? (
                <input
                  className="g-input"
                  aria-label={
                    question.options.length > 0
                      ? `Another answer to: ${words}`
                      : `Your answer to: ${words}`
                  }
                  placeholder={question.options.length > 0 ? "Something else" : "Your answer"}
                  value={draft.text}
                  onChange={(event) =>
                    change(writeQuestionText(question, draft, event.currentTarget.value))
                  }
                />
              ) : null}
            </div>
          </fieldset>
        );
      })}
      <div className="remote-card-actions">
        <button
          type="submit"
          className="g-button g-button-primary remote-button"
          disabled={answer === null}
        >
          Answer
        </button>
        {dismiss}
      </div>
    </form>
  );
}

/**
 * What was filled in for each form that still waits. Its card is drawn anew as a phone wakes or its
 * chat opens again, and an answer may not get through. In this tab alone, as a message's draft.
 */
const filledIn = new Map<string, FormDrafts>();

const FIELD_TYPE = {
  email: "email",
  uri: "url",
  date: "date",
  date_time: "datetime-local",
} as const;

/** A long text opens this tall, and scrolls: the answers under it stay in reach. */
const MOST_LINES = 8;

/**
 * A whole form, an MCP server's or an agent's own, as the desktop asks it (FormAnswers.tsx): each
 * field as its kind is answered. Its mistakes stand at their fields once an answer was tried.
 */
function FormFields({
  name,
  source,
  fields,
  away,
  onAnswer,
  dismiss,
}: {
  readonly name: string;
  readonly source: string | null;
  readonly fields: readonly UiField[];
  readonly away: boolean;
  readonly onAnswer: (answer: UiAnswer) => void;
  readonly dismiss: ReactNode;
}) {
  const ids = useId();
  const [drafts, setDrafts] = useState<FormDrafts>(
    () => filledIn.get(name) ?? initialDrafts(fields),
  );
  useEffect(() => {
    filledIn.set(name, drafts);
  }, [name, drafts]);
  const [tried, setTried] = useState(false);
  const { answer, errors } = formAnswer(fields, drafts);
  const bring = (field: Element) => {
    const view = field.closest(".remote-transcript");
    if (view) view.scrollTop = withField(field, view, view.scrollTop);
  };
  return (
    <form
      className="remote-card-form remote-form"
      noValidate
      // Tab, or the arrow over a phone's keyboard, brings a field into the view without its question.
      onFocus={({ target }) => {
        if (target.matches(":focus-visible")) bring(target);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (answer !== null) {
          onAnswer(answer);
          return;
        }
        // Every mistake is said, and the first of them is gone to, with its question.
        const form = event.currentTarget;
        flushSync(() => setTried(true));
        const first = fields.findIndex((field) => errors.has(field.id));
        const field = form
          .querySelectorAll("[data-field]")
          [first]?.querySelector<HTMLElement>("input, textarea");
        if (!field) return;
        field.focus({ preventScroll: true });
        bring(field);
      }}
    >
      {source ? <p className="remote-notice">From the {source} MCP server.</p> : null}
      {fields.map((field, at) => (
        <FormField
          key={field.id}
          id={`${ids}-${at}`}
          field={field}
          draft={drafts.get(field.id)}
          error={tried ? errors.get(field.id) : undefined}
          onChange={(draft) => setDrafts((all) => changeField(fields, all, field.id, draft))}
        />
      ))}
      <div className="remote-card-actions">
        <button type="submit" className="g-button g-button-primary remote-button" disabled={away}>
          Answer
        </button>
        <button
          type="button"
          className="g-button remote-button remote-quiet"
          disabled={away}
          onClick={() => onAnswer({ type: "form", accept: false, values: [] })}
        >
          Decline
        </button>
        {dismiss}
      </div>
    </form>
  );
}

function FormField({
  id,
  field,
  draft,
  error,
  onChange,
}: {
  readonly id: string;
  readonly field: UiField;
  readonly draft: FieldDraft | undefined;
  readonly error: string | undefined;
  readonly onChange: (draft: FieldDraft) => void;
}) {
  const { kind, label, description, required } = field;
  const about =
    [description ? `${id}-note` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") ||
    undefined;
  const wrong = error ? (
    <p id={`${id}-error`} className="remote-error" role="alert">
      {error}
    </p>
  ) : null;
  const after = (
    <>
      {description ? (
        <p id={`${id}-note`} className="remote-notice">
          {description}
        </p>
      ) : null}
      {wrong}
    </>
  );
  if (kind.type === "boolean")
    return (
      <div className="remote-field" data-field="">
        <label className="remote-choice">
          <input
            type="checkbox"
            checked={draft?.kind === "flag" && draft.value === true}
            aria-labelledby={`${id}-name`}
            aria-describedby={about}
            onChange={(event) => onChange({ kind: "flag", value: event.currentTarget.checked })}
          />
          {/* A box can always be left unticked, so it says nothing of being optional. */}
          <span>
            <strong id={`${id}-name`}>
              <Paragraphs words={label} />
            </strong>
            {description ? <span id={`${id}-note`}>{description}</span> : null}
          </span>
        </label>
        {wrong}
      </div>
    );
  if (kind.type === "choice") {
    const picked = draft?.kind === "choices" ? draft.selected : [];
    return (
      <fieldset data-field="" aria-describedby={about}>
        <legend>
          <Paragraphs words={label} optional={!required} />
        </legend>
        <div className="remote-field">
          <div className="g-choices">
            {kind.options.map((option, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the answer is the option's position.
              <label key={index} className="remote-choice">
                <input
                  type={kind.multiple ? "checkbox" : "radio"}
                  name={id}
                  checked={picked.includes(index)}
                  onChange={() => onChange(pickChoice(field, draft, index))}
                />
                <span>
                  <strong>{option}</strong>
                </span>
              </label>
            ))}
          </div>
          {after}
        </div>
      </fieldset>
    );
  }
  const written = {
    id,
    value: draft?.kind === "text" ? draft.text : "",
    required,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": about,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange({ kind: "text", text: event.currentTarget.value }),
  };
  // A line cannot hold a text of several: it would run them into one, and send that.
  const lines = kind.type === "text" ? (kind.default?.split("\n").length ?? 1) : 1;
  return (
    <div className="remote-field" data-field="">
      <label htmlFor={id}>
        <Paragraphs words={label} optional={!required} />
      </label>
      {kind.type === "number" ? (
        // Typed as text, as in the window, but no spin button: an iPhone's screen reader would not
        // say that it can be typed in. A phone's number pad has no minus: it comes where none is
        // needed.
        <input
          {...written}
          className="g-input"
          type="text"
          inputMode={
            kind.minimum === null || kind.minimum < 0
              ? undefined
              : kind.integer
                ? "numeric"
                : "decimal"
          }
          autoComplete="off"
        />
      ) : lines > 1 ? (
        <textarea
          {...written}
          className="g-textarea"
          rows={Math.min(Math.max(lines, 3), MOST_LINES)}
          maxLength={kind.max_length ?? undefined}
        />
      ) : (
        <input
          {...written}
          className="g-input"
          type={kind.format ? FIELD_TYPE[kind.format] : "text"}
          autoComplete={kind.format === "email" ? "email" : undefined}
          maxLength={kind.max_length ?? undefined}
        />
      )}
      {after}
    </div>
  );
}

/** Keep the draft in its pairing and chat until the computer acknowledges it. */
function Composer({
  disabled,
  working,
  asking,
  stopping,
  draft,
  images,
  onSend,
  onStop,
}: {
  readonly disabled: boolean;
  readonly working: boolean;
  /** The agent waits on an answer: that answer is the filled button, and Stop is a quiet one. */
  readonly asking: boolean;
  readonly stopping: boolean;
  readonly draft: Draft;
  readonly images: boolean;
  readonly onSend: (draft: Draft) => Promise<unknown>;
  readonly onStop: () => void;
}) {
  const value = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const { text, pending, files, error } = value;
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, window.innerHeight / 3)}px`;
  });
  const submit = () => {
    if (disabled || !draft.begin()) return;
    void onSend(draft).then(
      () => draft.clear(),
      (failure) => draft.fail(failure),
    );
  };
  const empty = !text.trim() && files.length === 0;
  return (
    <form
      className="remote-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
      <div className="remote-composer-box">
        <PhotoStrip draft={draft} value={value} />
        <textarea
          ref={field}
          className="g-textarea"
          rows={1}
          aria-label="Message"
          placeholder={working ? "Add to the queue" : "Message the agent"}
          value={text}
          readOnly={pending}
          enterKeyHint="send"
          onChange={(event) => draft.edit({ text: event.currentTarget.value })}
          onPaste={(event) => {
            if (!images || pending || !event.clipboardData.files.length) return;
            event.preventDefault();
            draft.edit({ files: [...files, ...Array.from(event.clipboardData.files)] });
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              (event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="remote-composer-controls">
          {images && <PhotoPicker draft={draft} disabled={pending} />}
          <UploadProgress value={value} />
          {working && (
            <button
              type="button"
              className={
                empty && !asking
                  ? "g-button g-button-primary remote-stop"
                  : "g-button remote-stop remote-quiet"
              }
              aria-label="Stop"
              disabled={disabled || stopping}
              onClick={onStop}
            >
              <Square />
              <span>{stopping ? "Stopping" : "Stop"}</span>
            </button>
          )}
          {(!working || !empty) && (
            <button
              type="submit"
              className="g-button g-button-accent g-button-icon remote-send"
              aria-label="Send"
              disabled={disabled || empty || pending}
            >
              <Up />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

function Dots() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="4" cy="10" r="1.6" fill="currentColor" />
      <circle cx="10" cy="10" r="1.6" fill="currentColor" />
      <circle cx="16" cy="10" r="1.6" fill="currentColor" />
    </svg>
  );
}

/** Two sliders: what a chat runs on can be changed here. */
function Sliders() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path
        d="M3 6.5h6.5M13.5 6.5H17M3 13.5h3.5M10.5 13.5H17"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="11.5" cy="6.5" r="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="8.5" cy="13.5" r="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

function Back() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path
        d="M12.5 4.5 7 10l5.5 5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Up() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 13V3.5M3.5 8 8 3.5 12.5 8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Down() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 3v9.5M3.5 8 8 12.5 12.5 8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Square() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <rect x="1" y="1" width="8" height="8" rx="1.5" fill="currentColor" />
    </svg>
  );
}

function Plus() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 3v10M3 8h10"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Chevron() {
  return (
    <svg className="remote-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M4.5 2.5 8 6l-3.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
