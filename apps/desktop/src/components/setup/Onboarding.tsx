import { usePrefersReducedMotion } from "@ghost/ui";
import { BotMark } from "@ghost/ui/bot-mark";
import {
  BOTS,
  type BotId,
  botNamed,
  type GhostHandle,
  Keycap,
  LOCKUP,
  LOGO_VIEWBOX,
  Wordmark,
} from "@ghost/ui/graphite";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  ChevronRight,
  FolderOpen,
  GitBranch,
  RefreshCw,
  Smartphone,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  AgentEntry,
  AppearancePreference,
  ProjectSummary,
  SetupAction,
  SetupSnapshot,
  SetupStep,
} from "../../bindings";
import { type ResolvedAppearance, returnToLook, setLook } from "../../lib/appearance";
import { realAgents } from "../../lib/chat/agentLineup";
import type { AppStore } from "../../lib/chat/appStore";
import type { Transport } from "../../lib/chat/transport";
import { composing } from "../../lib/composing";
import { errorMessage } from "../../lib/errors";
import { inTauri } from "../../lib/ipc";
import { acceptLegal, PRIVACY_URL, TERMS_URL, usePublishedLegal } from "../../lib/legal";
import { type RemoteApi, remoteApi } from "../../lib/remote";
import { type SetupApi, setMotionPreference, setupApi } from "../../lib/setup";
import { type CloneApi, cloneApi } from "../../lib/setup-actions/api";
import type { CloneDraft } from "../../lib/setup-actions/clone";
import { listedProjects, type WorkspaceStore } from "../../lib/workspace";
import { projectName } from "../chat/ChatList";
import { phoneReady, SetupPhone } from "../mobile/SetupPhone";
import { Select } from "../Select";
import { AppearanceModes } from "../settings/AppearanceModes";
import { type BotChoice, BotDialog } from "../settings/RemoteBotDialog";
import { Notice } from "../settings/SettingsRow";
import { AgentRoster } from "./AgentsScreen";
import { CloneBody, cloneHeading, useClone } from "./CloneProject";
import { type GhostStage, SetupGhost, type SetupGhostHandle } from "./SetupGhost";
import { type MapFocus, SetupMap, type SetupMapHandle } from "./SetupMap";
import { useLetters } from "./useLetters";
import "./setup.css";
import "./onboarding.css";

/** Optional tools live under Project, so older versions can still read every saved step. */
type Page = Exclude<SetupStep, "motion"> | "extras";
type Extra = "bots" | "phone";
const STEPS: readonly { id: Page; label: string }[] = [
  { id: "welcome", label: "Welcome" },
  { id: "agents", label: "Agents" },
  { id: "project", label: "Project" },
  { id: "extras", label: "Extras" },
];
const saves = (page: Page): SetupStep => (page === "extras" ? "project" : page);

/** The lockup as the sheet sets it. The ghost itself flies in, so its room is kept by a perch. */
const LOCKUP_STYLE = {
  "--setup-lockup-ghost": `${LOCKUP.before.ghost}em`,
  "--setup-lockup-gap": `${LOCKUP.before.gap}em`,
  "--setup-lockup-shape": LOGO_VIEWBOX.join(" / "),
} as CSSProperties;

/** The first launch draws the ghost in about 1.2 s. The page never waits longer than this. */
const INTRO_MOST_MS = 2600;
/** A save that takes longer than this says that it is saving, and what waits for it looks off. */
const SLOW_MS = 300;

/** Setups saved before motion left the steps resume at the step that followed it. */
function current(step: SetupStep | undefined): Page {
  if (step === undefined) return "welcome";
  return step === "motion" ? "project" : step;
}

/**
 * Setup, the first minute with Ghost: a welcome with the look to choose, the agents found on this
 * computer, a first project and two optional tools. One living ghost goes through all of it
 * (SetupGhost.tsx), beside a picture that fills in (SetupMap.tsx), and leaves for the window at the
 * end. Every page works from its first frame, with Enter alone if somebody likes.
 */
export function Onboarding({
  app,
  transport,
  workspace,
  restart = false,
  onProject,
  onDone,
  onDemo,
  api = setupApi,
  remote = remoteApi,
  clone,
}: {
  readonly app: AppStore;
  readonly transport: Transport;
  readonly workspace?: WorkspaceStore;
  readonly restart?: boolean;
  /** The first project was added, or chosen among those there are. */
  readonly onProject?: (project: ProjectSummary) => void;
  readonly onDone: () => void;
  readonly onDemo: () => void;
  readonly api?: SetupApi;
  /** Remote access, for the page that links an assistant. */
  readonly remote?: RemoteApi;
  /** The clone's commands, and a form to open the project step on (previews). */
  readonly clone?: { readonly api?: CloneApi; readonly draft?: CloneDraft };
}) {
  const reduced = usePrefersReducedMotion();
  const agentsState = useSyncExternalStore(app.subscribe, app.getSnapshot, app.getSnapshot);
  const [saved, setSaved] = useState<SetupSnapshot | null>(null);
  // Continuing accepts the Terms and Privacy the site shows now: their version, asked as setup opens.
  const legalPublished = usePublishedLegal(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A save is over before a word about it could be read, so until then nothing on the page looks
  // different: a press is only not taken (`run`, `free`).
  const [slow, setSlow] = useState(false);
  const late = busy && slow;
  const [cinematic, setCinematic] = useState(!restart);
  const [skipped, setSkipped] = useState(false);
  // The ghost is at its place on the page: flown there from the opening, or popped out of the air.
  const [arrived, setArrived] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [look, setChosenLook] = useState<AppearancePreference | null>(null);
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [existing, setExisting] = useState<readonly ProjectSummary[]>([]);
  // The project step's clone, in place of the folder choice until it is added or left.
  const [cloning, setCloning] = useState(clone?.draft !== undefined);
  // Back out of it: the project page comes from the side it left to.
  const [uncloned, setUncloned] = useState(false);
  // The repository Git is copying, for the picture.
  const [copying, setCopying] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const shell = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const ghost = useRef<GhostHandle>(null);
  const flown = useRef<SetupGhostHandle>(null);
  const picture = useRef<SetupMapHandle>(null);
  const started = useRef<Promise<SetupSnapshot> | null>(null);
  const latest = useRef<SetupSnapshot | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const wanted = useRef<{ readonly look: AppearancePreference } | null>(null);
  const lock = useRef(false);
  const [extras, setExtras] = useState(false);
  const [expanded, setExpanded] = useState<Extra | null>(null);
  const [linking, setLinking] = useState<BotChoice | null>(null);
  const [links, setLinks] = useState<readonly string[]>([]);
  /** Made in the dialog that is open. They join the page as it closes, where the line can be seen. */
  const made = useRef<readonly string[]>([]);
  const agents = agentsState.agents ?? [];
  const saving = current(saved?.preferences.step);
  const step: Page = saving === "project" && extras ? "extras" : saving;
  // The phone the agents test on, for its page and the picture.
  const mobile = transport.mobile ?? null;
  useSyncExternalStore(
    mobile?.subscribe ?? noSubscribe,
    mobile?.getVersion ?? noVersion,
    mobile?.getVersion ?? noVersion,
  );
  const phoneStatus = mobile?.status() ?? null;
  const phone = phoneReady(phoneStatus);
  const download = phoneStatus?.setup.fetch.state;
  const phoneAction =
    step === "extras" && expanded === "phone" && (download === "offer" || download === "failed");
  const selectedID = saved?.preferences.first_project_id;
  const chosen =
    project?.id === selectedID
      ? project
      : folder
        ? null
        : (existing.find((item) => item.id === selectedID) ?? null);
  const adding = step === "project" && folder !== "" && !chosen;
  const index = STEPS.findIndex((item) => item.id === step);
  // Which way the last move went, so the page glides in from that side, and how far setup has come,
  // so the picture keeps the places it has opened.
  const [travel, setTravel] = useState({ from: index, to: index, furthest: index });
  if (travel.to !== index)
    setTravel({ from: travel.to, to: index, furthest: Math.max(travel.furthest, index) });
  const back = travel.to < travel.from;
  const furthest = STEPS[Math.max(travel.furthest, index)]?.id;
  const readingSetup = saved !== null && !saved.preferences.completed;
  // Only the first launch draws the ghost. Later ones, and a computer that likes it still, open.
  const drawing = cinematic && saved?.cold_start === true && !reduced && readingSetup;
  const stage: GhostStage = drawing ? "drawing" : cinematic ? "waiting" : "there";

  const keep = (value: SetupSnapshot) => {
    latest.current = value;
    setSaved(value);
    setMotionPreference(value.preferences.motion);
  };
  useEffect(() => {
    if (!readingSetup) return;
    let live = true;
    // A setup that is run again shows the links it already has. Nothing is turned on by looking.
    void remote.status().then(
      (status) => {
        if (live) setLinks(status.bots.map((bot) => bot.name));
      },
      () => {
        // Remote access cannot be read (a preview without it): the page still offers the four.
      },
    );
    return () => {
      live = false;
    };
  }, [readingSetup, remote]);
  useEffect(() => {
    app.start();
    return () => app.stop();
  }, [app]);
  useEffect(() => {
    let live = true;
    // A StrictMode remount joins the first request, including an explicit Restart mutation.
    started.current ??= api
      .snapshot()
      .then((value) =>
        restart ? api.apply(value.preferences.revision, { type: "restart" }) : value,
      );
    void started.current.then(
      (value) => {
        if (!live) return;
        setMotionPreference(value.preferences.motion);
        latest.current = value;
        setSaved(value);
      },
      (reason) => {
        if (live) {
          setError(errorMessage(reason));
          setCinematic(false);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [api, restart]);
  useEffect(() => {
    if (!saved || !cinematic) return;
    if (!drawing) {
      setCinematic(false);
      return;
    }
    const timer = setTimeout(() => setCinematic(false), INTRO_MOST_MS);
    return () => clearTimeout(timer);
  }, [saved, cinematic, drawing]);

  // Finished: everything folds into the ghost, which is left where it stands for whoever comes on
  // next in the window (handover.ts), and setup is gone. A setup finished before just opens Ghost.
  const completed = saved?.preferences.completed === true;
  const seen = useRef(false);
  if (readingSetup && !cinematic) seen.current = true;
  const closing = useRef(false);
  useEffect(() => {
    if (!completed || cinematic || closing.current) return;
    closing.current = true;
    if (!seen.current || reduced) {
      onDone();
      return;
    }
    setLeaving(true);
    void Promise.race([
      picture.current?.fold() ?? pause(GONE_MS),
      // A window that is hidden meanwhile draws nothing, and nobody waits for it.
      pause(FOLD_MS * 2),
    ]).then(() => {
      flown.current?.leave();
      onDone();
    });
  }, [completed, cinematic, reduced, onDone]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Moving to a different step must announce its heading.
  useLayoutEffect(() => {
    // A page opens at its top, also in a window so small that the one before it was scrolled.
    if (shell.current) shell.current.scrollTop = 0;
    // The clone form opens on its address field instead.
    if (!cinematic && !cloning) heading.current?.focus({ preventScroll: true });
  }, [step, cinematic, cloning]);
  useEffect(() => {
    if (error) content.current?.querySelector(".setup-error")?.scrollIntoView({ block: "nearest" });
  }, [error]);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [busy]);
  const drawn = useCallback(() => setCinematic(false), []);
  const there = useCallback(() => setArrived(true), []);
  const skipIntro = useCallback(() => {
    setSkipped(true);
    setCinematic(false);
  }, []);
  useEffect(() => {
    if (!cinematic) return;
    const skip = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter") skipIntro();
    };
    window.addEventListener("keydown", skip);
    return () => window.removeEventListener("keydown", skip);
  }, [cinematic, skipIntro]);
  useEffect(() => {
    if (!workspace || !readingSetup || (step !== "project" && !selectedID)) return;
    let live = true;
    void workspace.api.snapshot().then(
      (value) => {
        if (!live) return;
        setExisting(listedProjects(value));
      },
      (reason) => {
        if (live) setError(errorMessage(reason));
      },
    );
    return () => {
      live = false;
    };
  }, [step, workspace, selectedID, readingSetup]);
  useEffect(() => {
    if (step !== "project" || cloning || !inTauri()) return;
    let live = true;
    const stops: (() => void)[] = [];
    const hear = <T,>(event: string, heard: (payload: T) => void) =>
      void listen<T>(event, ({ payload }) => {
        if (live) heard(payload);
      }).then(
        (stop) => {
          if (live) stops.push(stop);
          else stop();
        },
        (reason) => {
          if (live) setError(errorMessage(reason));
        },
      );
    hear("tauri://drag-enter", () => setOver(true));
    hear("tauri://drag-leave", () => setOver(false));
    hear<{ paths: string[] }>("tauri://drag-drop", ({ paths }) => {
      setOver(false);
      if (lock.current) return;
      if (paths.length !== 1) {
        setError("Drop one project folder at a time.");
        return;
      }
      const path = paths[0];
      if (path) {
        setFolder(path);
        setName(projectName(path));
        setProject(null);
      }
    });
    return () => {
      live = false;
      setOver(false);
      for (const stop of stops) stop();
    };
  }, [step, cloning]);
  // A row under the pointer, or under the keyboard, has its tile in the picture come forward.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each page is a node of its own.
  useEffect(() => {
    const page = content.current;
    if (!page) return;
    let shown: Element | null = null;
    const show = (row: Element | null | undefined) => {
      const key = row instanceof HTMLElement ? row.dataset.hint : undefined;
      const tile = key ? shell.current?.querySelector(`[data-tile="${CSS.escape(key)}"]`) : null;
      if (tile === shown) return;
      shown?.removeAttribute("data-hinted");
      shown = tile ?? null;
      if (!tile) return;
      tile.setAttribute("data-hinted", "");
      ghost.current?.watch(tile, 3);
    };
    const hint = ({ target }: Event) =>
      show(target instanceof Element ? target.closest("[data-hint]") : null);
    const over = () => show(null);
    page.addEventListener("pointerover", hint);
    page.addEventListener("focusin", hint);
    page.addEventListener("pointerleave", over);
    return () => {
      show(null);
      page.removeEventListener("pointerover", hint);
      page.removeEventListener("focusin", hint);
      page.removeEventListener("pointerleave", over);
    };
  }, [step, cloning]);
  useLetters(shell, step === "welcome" ? "heading" : "corner", reduced || cinematic);

  const run = async (operation: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  /** A press that is not taken while the one before it is still being saved. */
  const free = (act: () => void) => () => {
    if (!lock.current) act();
  };
  /** Saves one change after another, so a look that is still being saved never blocks a button. */
  const apply = (action: SetupAction) => {
    const next = queue.current.then(async () => {
      if (!latest.current) return;
      const value = await api.apply(latest.current.preferences.revision, action);
      keep(value);
      // The answer paints what was saved; a look chosen since then stays.
      if (wanted.current) setLook(wanted.current.look);
    });
    queue.current = next.catch(() => {});
    return next;
  };
  /** The look shows at once, the window turning to it from the hand, and is saved behind it. */
  const choose = (value: ResolvedAppearance) => {
    if (!latest.current) return;
    const choice = { look: value };
    wanted.current = choice;
    setChosenLook(value);
    setError(null);
    setLook(value);
    ghost.current?.cheer();
    // One chosen since then stays, and says for itself how its own save went.
    const answered = () => {
      if (wanted.current !== choice) return false;
      wanted.current = null;
      setChosenLook(null);
      return true;
    };
    void apply({ type: "appearance", value }).then(answered, (reason) => {
      if (!answered()) return;
      setError(errorMessage(reason));
      const before = latest.current?.preferences;
      if (before) returnToLook(before.appearance);
    });
  };
  /** Change pages only after the profile has acknowledged the new step. */
  const open = (page: Page) =>
    void run(async () => {
      // Leaving the first page is continuing, which the page says accepts the Terms and Privacy.
      acceptLegal(undefined, legalPublished);
      if (saves(page) !== saving) await apply({ type: "visit", step: saves(page) });
      setExtras(page === "extras");
      setExpanded(null);
      setUncloned(false);
    });
  const advance = () => {
    const next = STEPS[index + 1]?.id;
    if (next) open(next);
    else {
      acceptLegal(undefined, legalPublished);
      void run(() => apply({ type: "finish" }));
    }
  };
  const pick = () =>
    void run(async () => {
      const path = await transport.pickFolder();
      if (path) {
        setFolder(path);
        setName(projectName(path));
        setProject(null);
      }
    });
  const addProject = (path: string, title: string, created: ProjectSummary | null) =>
    void run(async () => {
      if (!workspace || !saved) return;
      // Keep the created project in memory if saving setup subsequently fails. Retrying cannot
      // create a second project, and the existing-project list makes it recoverable after restart.
      const selected =
        created ??
        (await workspace.api.createProject({
          folder: path,
          project: { name: title, color: null, default_agent: null, default_model: null },
        }));
      setProject(selected);
      await apply({ type: "project", project_id: selected.id });
      onProject?.(selected);
      await workspace.refresh();
    });
  const saveProject = () => addProject(folder, name, project);
  // A finished clone becomes the first project at once: the folder is new, so there is nothing
  // to choose. A failure leaves the folder and name chosen, with Add project to retry.
  const cloned = (path: string, title: string) => {
    setFolder(path);
    setName(title);
    setProject(null);
    setCloning(false);
    addProject(path, title, null);
  };
  const roster = primaryAgents(agents);
  const installed = roster.filter((agent) => agent.availability.state === "ready").length;
  const looking = roster.filter((agent) => agent.availability.state === "checking").length;
  const absent = roster.length - installed - looking;
  useEffect(() => {
    // The clone has its own primary (Clone) and must not finish setup under a running Git.
    if (cinematic || busy || !saved || leaving || cloning || phoneAction) return;
    const next = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        composing(event) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      // A chosen look has nothing of its own for Enter to do, so there it goes on too.
      if (
        event.target instanceof Element &&
        event.target.closest(
          "button, input:not([type=radio]), select, textarea, a, dialog, [role=menu], [contenteditable=true]",
        )
      )
        return;
      event.preventDefault();
      if (adding) {
        if (name.trim()) saveProject();
      } else advance();
    };
    window.addEventListener("keydown", next);
    return () => window.removeEventListener("keydown", next);
  });
  const headings: Record<Exclude<Page, "welcome">, string> = {
    agents:
      agentsState.agents === null || looking > 0
        ? "Looking for agents."
        : installed === 0
          ? "No agents found."
          : `Found ${installed} ${installed === 1 ? "agent" : "agents"}.`,
    project: "Add a first project.",
    extras: "Optional tools",
  };
  const focus: MapFocus =
    step === "extras" ? (expanded ?? "extras") : step === "welcome" ? "agents" : step;
  const previous = STEPS[index - 1];
  const handoff = !cinematic && !arrived;

  const notices = (
    <>
      {saved?.notice ? (
        <p className="setup-footnote" role="status">
          {saved.notice}
        </p>
      ) : null}
      {error ? (
        <Notice tone="danger" role="alert" className="setup-error">
          <p>{error}</p>
          <div className="g-actions">
            <button
              type="button"
              className="g-button g-button-28"
              onClick={() => void run(async () => keep(await api.snapshot()))}
            >
              Reload saved setup
            </button>
            <button type="button" className="g-button g-button-ghost g-button-28" onClick={onDone}>
              Continue without saving setup
            </button>
          </div>
        </Notice>
      ) : null}
    </>
  );
  const main = (
    <button
      type={adding ? "submit" : "button"}
      form={adding ? "setup-project-form" : undefined}
      className={`g-button setup-next ${phoneAction ? "g-button-ghost" : "g-button-primary"}`}
      disabled={late || !saved || (adding && !name.trim())}
      aria-busy={busy || undefined}
      onClick={adding ? undefined : advance}
    >
      {late
        ? "Saving…"
        : adding
          ? project
            ? "Save selection"
            : "Add project"
          : step === "welcome"
            ? "Get started"
            : step === "extras"
              ? "Open Ghost"
              : "Continue"}
      {phoneAction ? null : (
        <span className="setup-enter" aria-hidden="true">
          <Keycap>↵</Keycap>
        </span>
      )}
    </button>
  );
  const travels = back || (uncloned && step === "project") ? "back" : "forward";

  return (
    <main
      ref={shell}
      className="setup-shell onboarding g-root"
      data-page={step}
      data-mode={drawing ? "live" : undefined}
      data-cinematic={cinematic || undefined}
      data-handoff={handoff || undefined}
      data-leaving={leaving || undefined}
      inert={leaving}
    >
      <div className="setup-drag" data-tauri-drag-region="" />
      <header className="setup-top">
        <span className="setup-corner">
          {step === "welcome" ? null : (
            <span className="setup-letters" data-letters="">
              <Wordmark mark={false} size={15} />
            </span>
          )}
        </span>
        <nav aria-label="Setup steps" className="setup-steps">
          <ol>
            {STEPS.map((item, at) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="setup-step"
                  data-state={at < index ? "done" : at === index ? "current" : "next"}
                  aria-current={at === index ? "step" : undefined}
                  aria-label={`${item.label}, step ${at + 1} of ${STEPS.length}`}
                  disabled={late || !saved || cloning || at === index}
                  onClick={() => open(item.id)}
                >
                  <span className="setup-step-bar" aria-hidden="true" />
                  {item.label}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <button
          type="button"
          className="g-button g-button-ghost g-button-28 setup-skip"
          disabled={late}
          onClick={free(() => {
            acceptLegal(undefined, legalPublished);
            if (saved) void run(() => apply({ type: "finish" }));
            else onDone();
          })}
        >
          Skip setup
        </button>
      </header>
      {step === "welcome" ? (
        <section className="setup-column setup-welcome" aria-label="Set up Ghost">
          <div ref={content} className="setup-content" data-page={step} data-travel={travels}>
            <h1 ref={heading} tabIndex={-1} className="setup-heading setup-hello g-statement">
              <span className="setup-hello-line">Welcome to</span>{" "}
              <span className="setup-lockup" style={LOCKUP_STYLE}>
                <span className="setup-perch" data-perch="" aria-hidden="true" />
                <span className="setup-letters" data-letters="">
                  <Wordmark mark={false} />
                </span>
              </span>
            </h1>
            <p className="setup-lead">
              Run coding agents side by side in one project. Each agent keeps its own sign-in. You
              can start without a Ghost account.
            </p>
            <div className="setup-looks">
              <AppearanceModes
                value={look ?? saved?.preferences.appearance ?? "system"}
                disabled={!saved}
                onChange={choose}
              />
            </div>
            <div className="setup-actions setup-navigation">{main}</div>
            <p className="setup-footnote setup-legal" data-testid="setup-legal">
              By continuing, you agree to Ghost’s{" "}
              <a href={TERMS_URL} target="_blank" rel="noreferrer noopener">
                Terms of Service
              </a>{" "}
              and{" "}
              <a href={PRIVACY_URL} target="_blank" rel="noreferrer noopener">
                Privacy Policy
              </a>
              .
            </p>
            {notices}
          </div>
        </section>
      ) : (
        <section className="setup-column" aria-label="Set up Ghost">
          <div className="setup-panel">
            {step === "project" && cloning ? (
              <ProjectClone
                heading={heading}
                api={clone?.api ?? cloneApi}
                draft={clone?.draft}
                pickParent={() => transport.pickFolder()}
                onBack={() => {
                  setUncloned(true);
                  setCloning(false);
                }}
                onCloned={cloned}
                onCopying={setCopying}
              />
            ) : (
              <>
                <div
                  ref={content}
                  className="setup-content setup-scroll"
                  key={step}
                  data-page={step}
                  data-travel={travels}
                >
                  <h1 ref={heading} tabIndex={-1} className="setup-heading g-statement">
                    {headings[step]}
                  </h1>
                  {step === "extras" ? (
                    <>
                      <p className="setup-lead">
                        You can set these up now or come back to them in Settings.
                      </p>
                      <div className="g-card setup-extras">
                        <OptionalTool
                          title="Link an assistant"
                          detail={
                            links.length
                              ? `${links.length} linked`
                              : "Send tasks to this computer while you’re away."
                          }
                          icon={<Bot size={18} />}
                          open={expanded === "bots"}
                          onToggle={() => setExpanded(expanded === "bots" ? null : "bots")}
                        >
                          <ul className="remote-bot-picks setup-bots">
                            {BOTS.map((bot) => {
                              const linked = links.some((name) => botNamed(name) === bot.id);
                              return (
                                <li key={bot.id} data-hint={`bot-${bot.id}`}>
                                  <button
                                    className="remote-bot-pick"
                                    type="button"
                                    data-testid={`setup-link-${bot.id}`}
                                    disabled={late}
                                    onClick={free(() => setLinking(bot.id))}
                                  >
                                    <BotMark bot={bot.id} size={28} />
                                    <span>
                                      <strong>{bot.name}</strong>
                                      {linked || bot.maker !== bot.name ? (
                                        <span>{linked ? "Linked" : bot.maker}</span>
                                      ) : null}
                                    </span>
                                    {linked ? (
                                      <Check
                                        className="setup-bot-linked"
                                        size={16}
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                          <div className="setup-inline">
                            <button
                              type="button"
                              className="g-button g-button-ghost g-button-28 setup-refresh"
                              disabled={late}
                              onClick={free(() => setLinking("other"))}
                            >
                              Link another assistant
                            </button>
                          </div>
                        </OptionalTool>
                        <OptionalTool
                          title="Test mobile apps"
                          detail={
                            phone
                              ? "Ready to run apps beside your chat."
                              : "Give your agents a phone to test on beside the chat."
                          }
                          icon={<Smartphone size={18} />}
                          open={expanded === "phone"}
                          onToggle={() => setExpanded(expanded === "phone" ? null : "phone")}
                        >
                          <SetupPhone store={mobile} />
                        </OptionalTool>
                      </div>
                    </>
                  ) : null}
                  {step === "agents" ? (
                    <>
                      <div className="setup-agent-summary">
                        <p className="setup-lead" aria-live="polite">
                          {agentsState.agents === null
                            ? "Checking this computer."
                            : looking
                              ? `${installed} found so far. Checking ${looking} more.`
                              : installed === 0
                                ? "Install an agent or try the local demo."
                                : absent
                                  ? `${absent} more available to install.`
                                  : "All available agents are installed."}
                        </p>
                        <button
                          type="button"
                          className="g-button g-button-ghost g-button-28 setup-refresh"
                          disabled={agentsState.agentsRefreshing}
                          onClick={() => void app.refreshAgents()}
                        >
                          <RefreshCw size={14} aria-hidden="true" />
                          {agentsState.agentsRefreshing ? "Refreshing…" : "Refresh"}
                        </button>
                      </div>
                      <AgentRoster
                        agents={roster}
                        transport={transport}
                        onRefresh={() => app.refreshAgents()}
                      />
                    </>
                  ) : null}
                  {step === "project" ? (
                    <>
                      <p className="setup-lead">
                        Choose a folder to work in or clone a repository.
                      </p>
                      <button
                        type="button"
                        className="setup-folder"
                        data-hint="project"
                        data-chosen={folder ? true : undefined}
                        data-over={over || undefined}
                        disabled={late || !workspace}
                        onClick={pick}
                      >
                        <FolderOpen size={20} aria-hidden="true" />
                        <span>
                          <strong>{folder ? projectName(folder) : "Choose a folder"}</strong>
                          <small className={folder ? "setup-path" : undefined}>
                            {folder || "or drop it here"}
                          </small>
                        </span>
                      </button>
                      {adding ? (
                        <form
                          id="setup-project-form"
                          className="setup-project-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            saveProject();
                          }}
                        >
                          <label className="setup-field">
                            Project name
                            <input
                              className="g-input"
                              required
                              maxLength={128}
                              value={name}
                              disabled={late}
                              readOnly={busy || project !== null}
                              onChange={(event) => setName(event.currentTarget.value)}
                            />
                          </label>
                        </form>
                      ) : null}
                      {chosen ? (
                        <p role="status" className="setup-project-saved">
                          <Check size={14} aria-hidden="true" /> {chosen.name} is ready.
                        </p>
                      ) : null}
                      <div className="setup-project-more">
                        <button
                          type="button"
                          className="g-button g-button-ghost g-button-28 setup-clone"
                          disabled={late || !workspace}
                          onClick={free(() => {
                            setError(null);
                            setCloning(true);
                          })}
                        >
                          <GitBranch size={14} aria-hidden="true" />
                          Clone a repository
                        </button>
                        {existing.length > 0 ? (
                          <Select
                            className="g-select setup-existing"
                            aria-label="Or choose a project"
                            disabled={late}
                            value={chosen?.id ?? ""}
                            onChange={(event) => {
                              const selected = existing.find(
                                (item) => item.id === event.currentTarget.value,
                              );
                              if (selected) {
                                void run(async () => {
                                  await apply({ type: "project", project_id: selected.id });
                                  onProject?.(selected);
                                  setProject(selected);
                                  setFolder("");
                                });
                              }
                            }}
                          >
                            <option value="">Or choose a project</option>
                            {existing.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name}
                              </option>
                            ))}
                          </Select>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                  {notices}
                </div>
                <div className="setup-actions setup-navigation">
                  {previous ? (
                    <button
                      type="button"
                      className="g-button g-button-ghost"
                      disabled={late}
                      onClick={() => open(previous.id)}
                    >
                      <ArrowLeft size={14} aria-hidden="true" /> Back
                    </button>
                  ) : null}
                  {step === "agents" &&
                  installed === 0 &&
                  agentsState.agents !== null &&
                  looking === 0 ? (
                    <button
                      type="button"
                      className="g-button g-button-outline"
                      disabled={late}
                      onClick={free(() => {
                        onDemo();
                        if (saved) void run(() => apply({ type: "finish" }));
                        else onDone();
                      })}
                    >
                      Explore the local demo <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                  {adding ? (
                    <button
                      type="button"
                      className="g-button g-button-ghost"
                      disabled={late}
                      onClick={advance}
                    >
                      Skip project
                    </button>
                  ) : null}
                  {main}
                </div>
              </>
            )}
          </div>
          <aside className="setup-side">
            <SetupMap
              ref={picture}
              focus={focus}
              reached={furthest === "extras" || furthest === "project" ? furthest : "agents"}
              agents={roster}
              linked={links
                .map((name) => botNamed(name))
                .filter((bot): bot is BotId => bot !== null)}
              phone={phone}
              project={chosen?.name ?? null}
              adding={adding ? name.trim() || projectName(folder) : cloning ? copying : null}
              ghost={ghost}
            />
          </aside>
        </section>
      )}
      <SetupGhost
        ref={flown}
        stage={stage}
        perch={step === "welcome" ? "heading" : "picture"}
        hurried={skipped}
        mood={
          step === "agents" && (agentsState.agents === null || looking > 0) ? "wait" : undefined
        }
        ghost={ghost}
        onDrawn={drawn}
        onThere={there}
      />
      {linking ? (
        <BotDialog
          initial={linking}
          create={async (name, rights) => {
            // Remote access turns on when the link is made, as in Settings.
            if (!(await remote.status()).enabled) await remote.setEnabled(true);
            const link = await remote.createBot(name, rights);
            made.current = [...made.current, link.name];
            return link;
          }}
          onClose={() => {
            const names = made.current;
            made.current = [];
            setLinking(null);
            if (names.length > 0) setLinks((before) => [...before, ...names]);
          }}
        />
      ) : null}
      {drawing ? (
        <button
          type="button"
          className="g-button g-button-ghost g-button-28 setup-skip-intro"
          onClick={skipIntro}
        >
          Skip intro <Keycap>Esc</Keycap>
        </button>
      ) : null}
    </main>
  );
}

/** How long the picture takes to fold into the ghost, in ms. */
const FOLD_MS = 340;
/** How long the words take to go (onboarding.css, leaving), where there is no picture. */
const GONE_MS = 180;
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * One optional tool: its row, and what it opens on. What closes stays until it has folded, so the
 * rows under it glide up instead of jumping.
 */
function OptionalTool({
  title,
  detail,
  icon,
  open,
  onToggle,
  children,
}: {
  readonly title: string;
  readonly detail: string;
  readonly icon: ReactNode;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const reduced = usePrefersReducedMotion();
  const [kept, setKept] = useState(open);
  if (open && !kept) setKept(true);
  if (!open && kept && reduced) setKept(false);
  return (
    <div>
      <button type="button" className="g-card-open" aria-expanded={open} onClick={onToggle}>
        <span className="g-card-text">
          <span className="g-tile-mark" aria-hidden="true">
            {icon}
          </span>
          <span>
            <strong className="g-card-name">{title}</strong>
            <span className="g-card-line">{detail}</span>
          </span>
        </span>
        <span className="g-card-open-end">
          <ChevronRight size={14} aria-hidden="true" />
        </span>
      </button>
      {kept ? (
        <div
          className="setup-fold"
          data-open={open || undefined}
          inert={!open}
          onAnimationEnd={(event) => {
            if (event.animationName === "setup-fold-shut") setKept(false);
          }}
        >
          <div>
            <div className="g-card-detail">{children}</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const noSubscribe = () => () => {};
const noVersion = () => 0;

/** The project step's clone, a page like the others: its heading follows Git. */
function ProjectClone({
  heading,
  api,
  draft,
  pickParent,
  onBack,
  onCloned,
  onCopying,
}: {
  readonly heading: RefObject<HTMLHeadingElement | null>;
  readonly api: CloneApi;
  readonly draft?: CloneDraft;
  readonly pickParent: () => Promise<string | null>;
  readonly onBack: () => void;
  readonly onCloned: (path: string, name: string) => void;
  /** The repository Git is copying right now, or null. */
  readonly onCopying: (repository: string | null) => void;
}) {
  const { controller, view } = useClone(api, draft);
  const [title, rest] = cloneHeading(view);
  const copying = view.phase === "running" ? (view.record?.repository ?? "Project") : null;
  useEffect(() => {
    onCopying(copying);
    return () => onCopying(null);
  }, [copying, onCopying]);
  return (
    <CloneBody
      controller={controller}
      view={view}
      pickParent={pickParent}
      layout="inline"
      head={
        <>
          <h1 ref={heading} tabIndex={-1} className="setup-heading g-statement">
            {title}
          </h1>
          <p className="setup-lead">{rest}</p>
        </>
      }
      onBack={onBack}
      onCloned={onCloned}
    />
  );
}

/**
 * Setup's roster: one row per agent, as Rust reports them (an adapter or a text fallback is a
 * connection of its agent, not a row), without the scripted demo.
 */
export function primaryAgents(agents: readonly AgentEntry[]): readonly AgentEntry[] {
  return realAgents(agents);
}
