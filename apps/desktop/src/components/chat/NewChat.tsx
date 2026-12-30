import { usePrefersReducedMotion } from "@ghost/ui";
import { AgentMark, Ghost, type GhostHandle, PixelLoader } from "@ghost/ui/graphite";
import { ArrowUp, Check, ChevronDown, Folder, FolderPlus, RefreshCw, Search } from "lucide-react";
import {
  type CSSProperties,
  Fragment,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  AgentAuthStatus,
  AgentEntry,
  AgentInstallation,
  ChatCreatePreview,
  ChatSummary,
  FolderMatches,
  ManagedWorktree,
  SessionLists,
} from "../../bindings";
import { agentLineup } from "../../lib/chat/agentLineup";
import { agentChoice, type NewChatDraft } from "../../lib/chat/appStore";
import { holdFirstMessage } from "../../lib/chat/firstMessage";
import { chosenMatch, projectSourceFolder } from "../../lib/chat/newChatContext";
import { WorktreeChoice } from "../../lib/chat/worktreeChoice";
import { type ChatInterface, chatInterfaces, terminalSupported } from "../../lib/chatInterface";
import { type StagingTransport, stagingApi } from "../../lib/composer";
import { composing } from "../../lib/composing";
import { errorMessage } from "../../lib/errors";
import { fitTextarea } from "../../lib/fitTextarea";
import { blockersFromChats, type FolderBusyApi, folderBusyApi } from "../../lib/folderBusy";
import { agentVersion, builtInPath } from "../../lib/format";
import { sameFolder } from "../../lib/gitWorkspace";
import { LOOSE, lastPlace, NO_FOLDER } from "../../lib/looseChats";
import { type PickStart, readyWords } from "../../lib/pulls";
import { promptSettings } from "../../lib/savedPrompts";
import type { TerminalTransport } from "../../lib/terminal";
import { EMPTY_WORKSPACE, listedProjects, type WorkspaceStore } from "../../lib/workspace";
import { type WorktreeChatApi, worktreeChatApi } from "../../lib/worktreeChat";
import { type WorktreeRecoveryApi, worktreeRecoveryApi } from "../../lib/worktreeRecovery";
import { Kept } from "../Kept";
import { usePromptBox } from "../prompts/usePromptBox";
import { IssueChip, PullsContext } from "../pulls/FromIssue";
import { TerminalSheet } from "../TerminalSheet";
import { ChatImagesProvider } from "./ChatImages";
import { projectName } from "./ChatList";
import { AddMenu } from "./Composer";
import { ContextChips, useComposerContext } from "./ComposerContext";
import {
  DictationBar,
  DictationButton,
  DictationGhost,
  revealDictation,
  useDictation,
} from "./Dictation";
import { FolderBusy } from "./FolderBusy";
import { FolderLine } from "./FolderLine";
import { NewChatControls } from "./NewChatControls";
import { closePopover, Popover } from "./Popover";
import { WorktreeChip, WorktreeNotes } from "./WorktreeChip";
import { needsRecovery, WorktreeRecoveryList, worktreesToReview } from "./WorktreeRecoveryList";
import "./new-chat.css";
import type { SeveralReport } from "../../bindings";
import { Select, type SelectChoice } from "../Select";
import { AnotherAgent, type OtherAgent } from "./AnotherAgent";
import { folderChoices } from "./folderChoices";

const noSubscribe = () => () => {};
const emptyWorkspace = () => EMPTY_WORKSPACE;

/** The last row of the folder's choice: it opens the computer's own folder picker. */
const PICK = "pick";

/** How fast the ghost comes up from the start screen, in pixels a second, and for how long, in ms. */
const RISE = { speed: 420, time: 340 } as const;
/** Whether the ghost is on its way here from the start screen (flyGhost). */
const ghostFlies = () =>
  typeof document !== "undefined" && document.documentElement.hasAttribute("data-ghost-flight");

/** How fast an example is written into the message box, in ms a letter. */
const LETTER_MS = 28;

/** The first prompt while the tour shows it (components/tour): an example, and nothing is sent. */
export interface PromptRehearsal {
  /** What is written into an empty box, once the tour stands at it. */
  readonly example: string | null;
  /** Send was pressed, or Enter. */
  readonly onSend: () => void;
}

/** The download consent sentence of an agent whose first start downloads its adapter. */
export function downloadNote(agent: AgentEntry): string | null {
  if (!agent.needs_download) return null;
  // `launch` reads "<package> <version> with your <binary>" for npm adapters.
  const what = agent.launch.split(" with your ")[0] || agent.launch;
  return `Creating this chat downloads ${what} from npm (one time).`;
}

/** Installation evidence is separate from whether the version command succeeds. */
export function InstallationStatus({ installation }: { readonly installation: AgentInstallation }) {
  const channel = installation.channel;
  const label =
    channel.type === "npm"
      ? "npm"
      : channel.type === "homebrew"
        ? "Homebrew"
        : channel.type === "vendor_standalone"
          ? "Standalone"
          : channel.type === "bundled"
            ? `Managed by ${channel.application}`
            : "Install channel unknown";
  const evidence = installation.verification;
  return (
    <span className="ui-muted" data-testid="agent-installation">
      {label}
      {installation.host.type === "wsl" ? ` · WSL ${installation.host.distro}` : null}
      {evidence.state === "untested" ? (
        <small
          title={
            evidence.last_verified === null
              ? "No verified baseline"
              : `Last verified: ${evidence.last_verified}`
          }
        >
          {" "}
          · Untested version
        </small>
      ) : null}
      {evidence.state === "verified" ? (
        <small title={evidence.scope}> · {evidence.scope}</small>
      ) : null}
      {evidence.state === "unknown" ? <small> · Compatibility unverified</small> : null}
    </span>
  );
}

export function authStatusText(status: AgentAuthStatus): string {
  switch (status.state) {
    case "credentials_present":
      return "The agent reports local sign-in credentials. Access is confirmed by the agent when it runs.";
    case "sign_in_required":
      return "Signed out.";
    case "unknown":
      return status.reason;
    case "unsupported":
      return "This agent has no supported sign-in status command.";
  }
}

/** What the selected agent will run, once detection found it. */
function readyLine(agent: AgentEntry): string | null {
  switch (agent.availability.state) {
    case "ready": {
      const path = builtInPath(agent.availability.path);
      return agent.availability.version === null
        ? path
        : `${agentVersion(agent.name, agent.availability.version)} (${path})`;
    }
    case "checking":
      return "Still checking this agent; the chat starts once it is found.";
    case "missing":
    case "broken":
      return null;
  }
}

/**
 * The selected agent in a few words, for the quiet line under the card: its name and version, or
 * that it is still being looked for. Its popover opens on the whole of `readyLine`.
 */
function factLine(agent: AgentEntry): string {
  switch (agent.availability.state) {
    case "ready":
      return agent.availability.version === null
        ? agent.name
        : `${agent.name} ${agentVersion(agent.name, agent.availability.version)}`;
    case "checking":
      return `Looking for ${agent.name}`;
    case "missing":
    case "broken":
      return agent.name;
  }
}

/**
 * A line whose words flip up into place one after another (new-chat.css, after X Money's opening),
 * read as one line by everyone else. `from` continues the count of a line that runs on.
 */
function Words({ text, from = 0 }: { readonly text: string; readonly from?: number }) {
  return text.split(" ").map((word, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a word's place in a fixed line is its identity
    <Fragment key={index}>
      {index > 0 ? " " : null}
      <span className="new-chat-word" style={{ "--word": from + index } as CSSProperties}>
        {word}
      </span>
    </Fragment>
  ));
}

/** An agent choice's state: still detected, found, or waiting on the person to sign in. */
type ChoiceState = "detecting" | "ready" | "sign-in";

const STATE_LABEL: Record<ChoiceState, string> = {
  detecting: "looking for it",
  ready: "ready",
  "sign-in": "needs sign-in",
};

/**
 * New chat, after Grok's start screen: the logo, one sentence, and one composer card holding the
 * agents that can run here (each showing whether it is still being looked for, ready, or waiting
 * on a sign-in) and Create. Agents that cannot run here wait under "Other agents" with their
 * reason. Creating the chat starts its agent; errors show under the card.
 *
 * Nothing has to be chosen first. The line under the card says where the chat works and changes it:
 * without a folder (Ghost makes it an empty one of its own), in a project's folder, or in one picked
 * now. It opens on what was used last, and in the project a chat was started from.
 *
 * In a Git project folder the chat gets its own worktree by default (the Codex app's per-thread
 * Worktree mode): one chip in that line says so, and its popover changes it. A plain folder shows
 * nothing extra and the chat works in it directly.
 */
export function NewChat({
  agents,
  refreshing,
  draft,
  onRefreshAgents,
  onCreated,
  onSeveral,
  begin,
  workspace,
  profile = "local",
  worktreeApi = worktreeChatApi,
  recoveryApi = worktreeRecoveryApi,
  folderBusy = folderBusyApi,
  loginTransport,
  attachmentsApi = stagingApi,
  rehearsal,
}: {
  readonly agents: readonly AgentEntry[] | null;
  readonly refreshing: boolean;
  readonly draft: NewChatDraft;
  readonly onRefreshAgents: () => void;
  /** The chat is made. This page stays as it was sent until the promise settles. */
  readonly begin?: PickStart;
  readonly onSeveral?: (report: SeveralReport) => void;
  readonly onCreated: (chat: ChatSummary) => void | Promise<void>;
  readonly workspace?: WorkspaceStore;
  /** Whose last place New chat opens on. */
  readonly profile?: string;
  readonly worktreeApi?: WorktreeChatApi;
  readonly recoveryApi?: WorktreeRecoveryApi;
  /** Stops the chats working in the chosen folder ("Stop these chats"). */
  readonly folderBusy?: Pick<FolderBusyApi, "stop">;
  /** The terminal an agent's sign-in runs in; previews give a synthetic one. */
  readonly loginTransport?: TerminalTransport;
  readonly attachmentsApi?: StagingTransport;
  /** The tour stands here and shows how a first prompt goes. */
  readonly rehearsal?: PromptRehearsal;
}) {
  const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const organization = useSyncExternalStore(
    workspace?.subscribe ?? noSubscribe,
    workspace?.getSnapshot ?? emptyWorkspace,
    workspace?.getSnapshot ?? emptyWorkspace,
  );
  const group = useId();
  // Null keeps what New chat opens on apart from a choice made here: a folder's id, no folder at
  // all (`LOOSE`), or "" for the folder picked now.
  const [folderId, setFolderId] = useState<string | null>(null);
  const [usedLast] = useState(() => draft.place ?? lastPlace.of(profile));
  const [madeBefore] = useState(organization.createdProjectId);
  const canBeLoose = workspace?.api.createLoose !== undefined;
  const [agentQuery, setAgentQuery] = useState("");
  const [retained, setRetained] = useState<ManagedWorktree[]>([]);
  const [retainedLoaded, setRetainedLoaded] = useState(!workspace);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  useEffect(() => {
    void recoveryRevision;
    if (!workspace) return;
    setRetainedLoaded(false);
    let current = true;
    void recoveryApi.list(null).then(
      (records) => {
        if (current) {
          setRetained(records);
          setRetainedLoaded(true);
          setRecoveryError(null);
        }
      },
      (error) => {
        // A failed list says so and stops waiting: Rust still refuses a managed worktree.
        if (current) {
          setRecoveryError(errorMessage(error));
          setRetainedLoaded(true);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [workspace, recoveryApi, recoveryRevision]);
  const [preview, setPreview] = useState<ChatCreatePreview | null>(null);
  const [allowBusy, setAllowBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // Read again once the chats working in the folder were stopped.
  const [previewRevision, setPreviewRevision] = useState(0);
  const pulls = useContext(PullsContext);
  const [targetIssue, setTargetIssue] = useState(begin);
  const [issue, setIssue] = useState(begin?.pick ?? null);
  const folderChoice = useMemo(
    () => new WorktreeChoice(worktreeApi, pulls ?? undefined),
    [worktreeApi, pulls],
  );
  const worktree = useSyncExternalStore(
    folderChoice.subscribe,
    folderChoice.getSnapshot,
    folderChoice.getSnapshot,
  );
  const openChip = useRef<(() => void) | null>(null);
  const adding = useRef<string | null>(null);
  // This form's own work: the picked folder joining the workspace, and Create. Nothing another
  // screen runs disables it; one Create at a time is enforced here, and Rust validates each.
  const [addingFolder, setAddingFolder] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submitted = useRef(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // What Rust found the picked folder to be (the project folders it already is, however it was
  // spelled, or a managed worktree), for the path it was asked about.
  const [match, setMatch] = useState<{
    readonly path: string;
    readonly found: FolderMatches;
  } | null>(null);
  useEffect(() => {
    const path = state.folder;
    if (!workspace || !path) return;
    let current = true;
    void workspace.api.folderMatches(path).then(
      (found) => {
        if (current) setMatch({ path, found });
      },
      () => {
        // Unreadable here: adding the folder says why, in Rust's words.
        if (current) setMatch({ path, found: { path, matches: [], worktree: null } });
      },
    );
    return () => {
      current = false;
    };
  }, [workspace, state.folder]);
  // Agents whose detection finished while this screen was open settle in once; first paint does not.
  const seen = useRef<ReadonlyMap<string, string> | "waiting" | null>(null);
  const [found, setFound] = useState<ReadonlySet<string>>(() => new Set());
  useLayoutEffect(() => {
    if (agents === null) {
      if (seen.current === null) seen.current = "waiting";
      return;
    }
    const before = seen.current;
    const settled = agents
      .filter(
        (agent) =>
          agent.availability.state === "ready" &&
          (before === "waiting" || (before !== null && before.get(agent.id) === "checking")),
      )
      .map((agent) => agent.id);
    seen.current = new Map(agents.map((agent) => [agent.id, agent.availability.state]));
    if (settled.length > 0) setFound((current) => new Set([...current, ...settled]));
  }, [agents]);
  // The project folder this chat would use: chosen under Projects, or the picked folder's own. A
  // worktree is never offered: a chat starts from the folder it was made from.
  const sourceFolder = (folder: { path: string | null; worktree_of?: string | null }) =>
    !folder.worktree_of &&
    (!folder.path || !retained.some((record) => sameFolder(record.path, folder.path as string)));
  // Rust's answer for the folder picked now: the project folder it already is (the draft's
  // project first, then the one used last), so another spelling of it never makes a new project.
  const answer = match && match.path === state.folder ? match.found : null;
  const matched = chosenMatch(answer, draft.context?.projectId ?? null);
  const projects = workspace
    ? listedProjects(organization.data)
        .map((project) => ({ ...project, folders: project.folders.filter(sourceFolder) }))
        .filter((project) => project.folders.length > 0)
    : [];
  const folders = projects.flatMap((project) => project.folders);
  const picked = state.folder ? folders.find((folder) => folder.path === state.folder) : undefined;
  const loaded = organization.data !== null;
  // Where New chat opens: in the project it was started from, else where the last one works, or in
  // a project added while it is open. That folder may be gone by now, which only the workspace says,
  // and then it is no folder again.
  const made = organization.createdProjectId;
  const opensOn =
    (made !== madeBefore && projects.find((project) => project.id === made)?.folders[0]?.id) ||
    usedLast;
  const stillThere = folders.some(
    (folder) => folder.id === opensOn && folder.folder_state === "ok",
  );
  const last = stillThere ? opensOn : canBeLoose && (loaded || opensOn === LOOSE) ? LOOSE : null;
  const automatic = draft.context
    ? projectSourceFolder(draft.context, organization.data, retained)
    : last;
  const requestedFolder = folderId ?? (state.folder ? "" : automatic) ?? "";
  const loose = canBeLoose && requestedFolder === LOOSE;
  const knownFolder = loose
    ? ""
    : (folders.some((folder) => folder.id === requestedFolder) ? requestedFolder : "") ||
      matched?.folder_id ||
      picked?.id ||
      "";
  const retainedPick =
    !loose && !knownFolder && state.folder
      ? retained.find((record) => sameFolder(record.path, state.folder as string))
      : undefined;
  const managedPicked =
    !loose && !knownFolder && state.folder ? (answer?.worktree ?? retainedPick) : undefined;
  // A picked folder waits for Rust's answer before it is used or added, so it never joins twice.
  const pickPending = Boolean(workspace && state.folder && !folderId && !answer);

  // A picked folder in no project joins the workspace by itself (the effect below). Create waits
  // for exactly that, from Rust's answer until the folder is in the workspace (and while the
  // workspace still loads, before the effect can add it), so a click never adds the folder a
  // second time or reviews one still joining. A failed add ends the wait: Create then tries
  // itself and says why if it still cannot.
  const joining = Boolean(
    workspace &&
      state.folder &&
      !folderId &&
      answer &&
      answer.matches.length === 0 &&
      !managedPicked &&
      !picked &&
      adding.current !== state.folder,
  );
  useEffect(() => {
    void previewRevision;
    let current = true;
    setAllowBusy(false);
    setPreview(null);
    setPreviewError(null);
    if (knownFolder && workspace)
      void workspace.api.preview(knownFolder).then(
        (value) => {
          if (current) setPreview(value);
        },
        (error) => {
          if (current) setPreviewError(errorMessage(error));
        },
      );
    return () => {
      current = false;
    };
  }, [knownFolder, workspace, previewRevision]);
  // A picked folder joins the workspace as its own project at once (as a project is added in the
  // Codex app), so its Git state is reviewed before Create. A failure leaves it to Create.
  useEffect(() => {
    const path = state.folder;
    if (
      !workspace ||
      !path ||
      folderId ||
      !loaded ||
      !answer ||
      answer.matches.length > 0 ||
      managedPicked ||
      picked ||
      adding.current === path
    )
      return;
    adding.current = path;
    setAddingFolder(true);
    void workspace
      .perform(async () => {
        if (draft.context) return workspace.api.addFolder(draft.context.projectId, path);
        const project = await workspace.createProject({
          project: {
            name: projectName(path),
            color: null,
            default_agent: draft.getSnapshot().agentId,
            default_model: null,
          },
          folder: path,
        });
        return project.folders[0] ?? null;
      })
      .then((outcome) => {
        if (adding.current === path) setAddingFolder(false);
        if (!outcome.ok) {
          // Create adds the folder itself then, and says why if it still cannot.
          if (draft.getSnapshot().folder === path) setCreateError(outcome.error);
          return;
        }
        const id = outcome.value?.id;
        if (id && draft.getSnapshot().folder === path) setFolderId(id);
      });
  }, [workspace, state.folder, folderId, loaded, answer, managedPicked, picked, draft]);
  // The one lineup every agent list reads, so "Other agents" counts the same everywhere.
  const { usable: available, others: unavailable } = agentLineup(agents ?? []);
  const selected = available.find((agent) => agent.id === state.agentId) ?? null;
  // Chat or Terminal for the new chat, starting from this device's default (Settings > Chats).
  const [interfaceChoice, setInterfaceChoice] = useState<ChatInterface>(() =>
    chatInterfaces.defaultInterface(),
  );
  const terminalOffered = selected !== null && terminalSupported(selected.id, agents);
  const terminalMode = !issue && terminalOffered && interfaceChoice === "terminal";
  // Type first: what the person writes before choosing goes to the chat this makes.
  const [message, setMessage] = useState(() => (begin ? readyWords(begin.pick, begin.fork) : ""));
  const messageBox = useRef<HTMLTextAreaElement>(null);
  const sendingText = useRef<string | null>(null);
  const ghostNode = useRef<HTMLDivElement>(null);
  const dictation = useDictation({
    api: attachmentsApi.dictation,
    input: messageBox,
    text: message,
    setText: setMessage,
    away: terminalMode,
  });
  const dictating = dictation?.busy ?? false;
  const starting = state.creating || worktree.creating || submitting;
  const context = useComposerContext(undefined, attachmentsApi, terminalMode || starting);
  /** The files as they were sent, on the page until the chat they went to takes its place. */
  const [sent, setSent] = useState<typeof context | null>(null);
  const files = sent ?? context;
  const hasMessage = !terminalMode && (message.trim() !== "" || files.attachments.length > 0);
  // The box takes the keyboard as the page opens, so typing starts at once.
  useEffect(() => {
    messageBox.current?.focus({ preventScroll: true });
  }, []);
  // The box grows with its words, up to 240px (new-chat.css). Where the engine cannot do that by
  // itself, as WebKit before macOS 26, it is sized here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The words change its height after React commits them.
  useLayoutEffect(() => {
    const field = messageBox.current;
    if (!field) return;
    const ghost = ghostNode.current;
    fitTextarea(field, 64, 240, () =>
      ghost && ghost.dataset.mode !== "set" ? ghost.scrollHeight : 0,
    );
    if (ghost) revealDictation(ghost, field);
  }, [message, terminalMode, dictation?.layout]);
  // In the tour an example writes itself into an empty box, and goes again with the tour if it was
  // left as it is. From the first letter you type the words are yours.
  const example = useRef<string | null>(null);
  const written = rehearsal?.example ?? null;
  const reduced = usePrefersReducedMotion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once for each example.
  useEffect(() => {
    if (written === null || messageBox.current?.value !== "") return;
    const write = (letters: number) => {
      example.current = written.slice(0, letters);
      setMessage(example.current);
    };
    write(reduced ? written.length : 1);
    const timer = setInterval(() => {
      const letters = example.current?.length ?? written.length;
      if (letters < written.length) write(letters + 1);
      else clearInterval(timer);
    }, LETTER_MS);
    return () => {
      clearInterval(timer);
      if (example.current !== null) setMessage("");
      example.current = null;
    };
  }, [written]);
  // From the start screen the ghost is carried up here; from anywhere else it rises into place with
  // the rest of the page (new-chat.css). Either way it is set down.
  const ghost = useRef<GhostHandle>(null);
  const [flown] = useState(ghostFlies);
  useEffect(() => {
    if (flown) ghost.current?.carry(0, -RISE.speed);
    const landing = setTimeout(
      () => {
        ghost.current?.carry(0, 0);
        ghost.current?.land();
      },
      flown ? RISE.time : 0,
    );
    return () => clearTimeout(landing);
  }, [flown]);
  // Every way a chat is made ends here: it opens as chosen, Chat for agents without a terminal,
  // and a chat that opens as Chat sends the words it was started with (its view sends them, and
  // keeps them in its message box if they cannot go).
  const created = async (chat: ChatSummary) => {
    const opensIn = !issue && terminalSupported(chat.agent_id, agents) ? interfaceChoice : "chat";
    chatInterfaces.set(chat.id, opensIn);
    if (opensIn === "chat") {
      holdFirstMessage(chat.id, sendingText.current ?? message, {
        issue,
        files: context.attachments,
        api: attachmentsApi,
      });
      setSent(context);
      // The new chat now owns the selection. Do not release those ids on unmount.
      context.consume({
        text: "",
        attachments: context.attachments.map((file) => file.id),
        mentions: [],
      });
    }
    await onCreated(chat);
    setSent(null);
  };
  // Rust reviews the worktree for the chosen agent, or the first one that can run until one is.
  const reviewAgent = selected?.id ?? available[0]?.id ?? null;
  useEffect(() => {
    folderChoice.begins(issue);
    folderChoice.target(workspace && knownFolder ? knownFolder : null, reviewAgent);
  }, [folderChoice, workspace, knownFolder, reviewAgent, issue]);
  // Leaving New chat drops every review on its way.
  useEffect(() => () => folderChoice.target(null, null), [folderChoice]);
  const [repoChoice, setRepoChoice] = useState<{ primary: string; ids: string[] } | null>(null);
  const [others, setOthers] = useState<OtherAgent[]>([]);
  const grouped = others.length > 0;
  const eligible = available.filter((agent) => agent.availability.state === "ready");
  const nextAgent =
    eligible.find(
      (agent) => agent.id !== state.agentId && !others.some((item) => item.agent_id === agent.id),
    ) ?? eligible[0];
  const worktreeMode = worktree.kind === "git" && worktree.options.mode === "worktree";
  const groupReady =
    !issue &&
    !!workspace?.api.several &&
    !terminalMode &&
    (loose || (!!knownFolder && worktreeMode && !worktree.options.fromRemote));
  const choiceState = (agent: AgentEntry): ChoiceState =>
    agent.availability.state === "checking"
      ? "detecting"
      : agent.id === state.agentId && state.auth?.state === "sign_in_required"
        ? "sign-in"
        : "ready";
  const [signIn, setSignIn] = useState(false);
  // Signed out, and Ghost can open the agent's own sign-in: one press, here.
  const signedOut = selected !== null && state.auth?.state === "sign_in_required";
  const canSignIn = signedOut && state.maintenance?.login_available === true;
  const note = selected ? downloadNote(selected) : null;
  const ready = selected ? readyLine(selected) : null;
  // A worktree chat never shares the project folder, so only Local waits on its running chats.
  const busy = !worktreeMode && preview !== null && preview.busy_chats.length > 0;
  const projectOfChat = (chatId: string) => {
    const saved = organization.data?.chats.find((entry) => entry.chat.id === chatId);
    return (
      organization.data?.projects.find((project) => project.id === saved?.project_id)?.name ?? null
    );
  };
  // The worktree chip's "Stop these chats": stop the chats working in the folder, then look again.
  const stopBusy = () => {
    if (!preview || preview.busy_chats.length === 0) return;
    folderBusy.stop(preview.busy_chats.map((chat) => chat.id)).then(
      () => setPreviewRevision((value) => value + 1),
      (error: unknown) => setPreviewError(errorMessage(error)),
    );
  };
  // Nothing waits for the retained list: Rust marks worktree folders in the workspace, and says
  // whether a picked folder is one.
  const canCreate =
    (!issue ||
      (hasMessage && (!issue.pull || (knownFolder === targetIssue?.folderId && !loose)))) &&
    (!grouped ||
      (groupReady &&
        hasMessage &&
        others.every((item) => eligible.some((agent) => agent.id === item.agent_id)))) &&
    selected !== null &&
    !pickPending &&
    !joining &&
    !managedPicked &&
    (loose || state.folder !== null || knownFolder !== "") &&
    !addingFolder &&
    !submitting &&
    (terminalMode || (!context.busy && !dictating)) &&
    !worktree.creating &&
    !state.creating &&
    state.maintenanceBusy !== "update";
  const chosenFolder = loose
    ? null
    : (preview?.folder.path ??
      folders.find((folder) => folder.id === knownFolder)?.path ??
      state.folder);
  const selectedProject = projects.find((project) =>
    project.folders.some((folder) => folder.id === knownFolder),
  );
  const repoIds =
    repoChoice?.primary === knownFolder
      ? repoChoice.ids
      : (selectedProject?.folders
          .filter((folder) => folder.id !== knownFolder && folder.path && !folder.worktree_of)
          .slice(0, 32)
          .map((folder) => folder.id) ?? []);
  const canScope =
    !!workspace?.api.repos &&
    !!knownFolder &&
    !!selectedProject &&
    !worktreeMode &&
    !terminalMode &&
    !grouped &&
    !loose;
  /** What the line over the box adds to "New chat": the project it starts in. */
  const startsIn = loose ? null : (selectedProject?.name ?? draft.context?.projectName ?? null);
  const reported = useRef<SessionLists | null>(null);
  const prompts = usePromptBox({
    input: messageBox,
    text: message,
    setText: setMessage,
    disabled: terminalMode || starting || dictating,
    scope: {
      project: loose ? null : (selectedProject?.id ?? draft.context?.projectId ?? null),
      projectName: startsIn,
      agent: selected?.id ?? null,
      choices: draft.start() ?? {},
      fresh: true,
      capture: () => (reported.current ? promptSettings(reported.current) : (draft.start() ?? {})),
      apply: (id, choices) => {
        if (!available.some((a) => a.id === id))
          return "The saved agent is unavailable. Choose an agent here.";
        if (id !== state.agentId) draft.chooseAgent(id);
        draft.choose(id, choices);
        return null;
      },
    },
  });
  const places: SelectChoice[] = [
    ...(canBeLoose
      ? [
          {
            value: LOOSE,
            label: NO_FOLDER,
            disabled: false,
            icon: <Folder size={16} aria-hidden="true" />,
          },
        ]
      : []),
    ...folderChoices(projects).map((choice, at) =>
      at === 0 && canBeLoose ? { ...choice, line: true } : choice,
    ),
    {
      value: PICK,
      label: state.picking ? "Choosing…" : "Choose a folder…",
      disabled: state.picking,
      icon: <FolderPlus size={16} aria-hidden="true" />,
      acts: true,
    },
  ];
  const choosePlace = (place: string) => {
    if (place === PICK) {
      void draft.chooseFolder().then((folder) => {
        if (folder !== null) setFolderId("");
      });
      return;
    }
    setFolderId(place);
    // The project's agent fills an empty choice only: an agent already picked here stays picked when
    // the folder changes.
    const agent = projects.find((project) =>
      project.folders.some((folder) => folder.id === place),
    )?.default_agent;
    if (agent && draft.getSnapshot().agentId === null) draft.chooseAgent(agent);
  };
  const recoveries = worktreesToReview(
    retainedLoaded ? retained : [],
    organization.data ? new Set(organization.data.chats.map((entry) => entry.chat.id)) : null,
    (record) =>
      // Without a folder they are none of this chat's: only what stopped half way is brought up.
      (loose && needsRecovery(record)) ||
      (!loose && !selectedProject) ||
      selectedProject?.folders.some(
        (folder) => folder.path !== null && sameFolder(folder.path, record.source),
      ) === true,
  );
  const selectedState = selected ? choiceState(selected) : null;
  const startLabel = starting
    ? "Starting…"
    : hasMessage
      ? "Start chat and send"
      : terminalMode
        ? "Open terminal"
        : "Start chat";
  return (
    <form
      className="new-chat"
      aria-label="New chat"
      data-testid="new-chat"
      onSubmit={(event) => {
        event.preventDefault();
        if (rehearsal) {
          rehearsal.onSend();
          return;
        }
        if (!canCreate || (busy && !allowBusy) || submitted.current) return;
        sendingText.current = prompts.prepare();
        if (sendingText.current === null) return;
        if (!workspace) {
          submitted.current = true;
          setSubmitting(true);
          void draft
            .create()
            .then((chat) => (chat ? created(chat) : undefined))
            .finally(() => {
              submitted.current = false;
              setSubmitting(false);
            });
          return;
        }
        const agentId = state.agentId;
        const start = draft.start();
        submitted.current = true;
        setSubmitting(true);
        setCreateError(null);
        const several = workspace.api.several;
        if (grouped && several && agentId) {
          const attachments = context.attachments.map((file) => file.id);
          const text = sendingText.current;
          void workspace
            .perform(() =>
              several.create({
                folder_id: loose ? null : knownFolder,
                start_branch: loose ? null : worktree.options.startBranch,
                agents: [
                  { agent_id: agentId, start: start ?? {} },
                  ...others.map(({ agent_id, start }) => ({ agent_id, start })),
                ],
                text,
                attachments,
              }),
            )
            .then(async (outcome) => {
              if (!outcome.ok) {
                setCreateError(outcome.error);
                return;
              }
              const report = outcome.value;
              onSeveral?.(report);
              const first = report.chats[0];
              if (first) {
                lastPlace.set(profile, loose ? LOOSE : knownFolder);
                setSent(context);
                context.consume({ text: "", attachments, mentions: [] });
                await onCreated(first);
                setSent(null);
              }
            })
            .finally(() => {
              submitted.current = false;
              setSubmitting(false);
            });
          return;
        }
        void workspace
          .perform(async () => {
            if (loose && agentId && workspace.api.createLoose) {
              const entry = await workspace.api.createLoose(agentId, start);
              return { type: "local" as const, entry, place: LOOSE };
            }
            let destination = knownFolder;
            let added = false;
            if (!destination && state.folder) {
              if (draft.context) {
                const folder = await workspace.api.addFolder(draft.context.projectId, state.folder);
                destination = folder.id;
              } else {
                const project = await workspace.createProject({
                  project: {
                    name: projectName(state.folder),
                    color: null,
                    default_agent: agentId,
                    default_model: null,
                  },
                  folder: state.folder,
                });
                destination = project.folders[0]?.id ?? "";
              }
              added = true;
              setFolderId(destination);
            }
            if (!destination || !agentId) return null;
            // The latest review decides: a worktree (zero clicks by default) or the folder itself.
            folderChoice.target(destination, agentId);
            const decision = await folderChoice.resolve();
            if (decision.type === "stop") {
              if (folderChoice.getSnapshot().error) openChip.current?.();
              return null;
            }
            if (decision.type === "worktree") {
              // A folder first reviewed by this Create shows its worktree before making one.
              if (added) return null;
              const result = await folderChoice.create(decision.plan, start);
              return { type: "worktree" as const, result, place: destination };
            }
            const checked = await workspace.api.preview(destination);
            setPreview(checked);
            if (checked.busy_chats.length > 0 && !allowBusy) return null;
            const request = {
              folder_id: destination,
              agent_id: agentId,
              allow_busy_folder: allowBusy,
            };
            const entry =
              canScope &&
              workspace.api.repos &&
              (repoChoice?.primary === knownFolder || repoIds.length)
                ? await workspace.api.repos.create(request, start, repoIds)
                : await workspace.api.createChat(request, start);
            return { type: "local" as const, entry, place: destination };
          })
          .then(async (outcome) => {
            const made = outcome.ok ? outcome.value : null;
            // Rust persisted a worktree's setup admission before exposing its chat.
            if (made) {
              lastPlace.set(profile, made.place);
              await created(made.type === "local" ? made.entry.chat : made.result.chat.chat);
            }
            submitted.current = false;
            setSubmitting(false);
            if (!outcome.ok) setCreateError(outcome.error);
          });
      }}
    >
      {/*
       * The ghost, alive (it floats, blinks and watches the pointer), over one line in two tones:
       * "New chat" in ink and where it starts in grey (owner, 26 November 2026: "wayyyy sexier,
       * wayyyy sleeker"). The message box's own words say what to do, so no sentence repeats them.
       */}
      <header className="new-chat-hero">
        <div className="new-chat-ghost" data-flown={flown ? "" : undefined}>
          <Ghost ref={ghost} look />
        </div>
        <h1 className="new-chat-title">
          <Words text="New chat" />
          {startsIn !== null ? (
            <span className="new-chat-tone">
              {" "}
              <Words text={`in ${startsIn}`} from={2} />
            </span>
          ) : null}
        </h1>
      </header>
      {/*
       * Type first (owner, 17 November 2026): the message box leads, as the Grok Bot app's new
       * chat does, with the agent and Chat or Terminal as chips under the words.
       */}
      <div
        className="new-chat-card chat-composer"
        data-layout="type-first"
        data-tour={terminalMode ? undefined : "first-message"}
        {...context.drop}
      >
        {!terminalMode ? (
          <ChatImagesProvider chatId="" api={attachmentsApi.images}>
            {issue ? (
              <>
                <IssueChip pick={issue} remove={starting ? undefined : () => setIssue(null)} />
                {issue.pull && targetIssue?.fork ? (
                  <p className="ui-muted">
                    Review this fork on a separate branch. Ghost leaves the author’s branch alone.
                  </p>
                ) : null}
              </>
            ) : null}
            <ContextChips context={files} readOnly={starting} />
          </ChatImagesProvider>
        ) : null}
        {prompts.view}
        {terminalMode ? (
          <p className="new-chat-terminal-note" data-testid="new-chat-terminal-note">
            {selected?.name ?? "The agent"} opens in its own terminal here: type to it there once it
            starts.
          </p>
        ) : (
          <div className="chat-composer-field" data-ghost={dictation?.ghost ? "" : undefined}>
            <textarea
              ref={messageBox}
              className="g-textarea new-chat-message"
              data-testid="new-chat-message"
              aria-label="First message"
              aria-controls={prompts.menu}
              placeholder={selected ? `Ask ${selected.name} to…` : "What should the agent do?"}
              rows={3}
              value={message}
              readOnly={starting || dictating}
              onPaste={context.onPaste}
              onChange={(event) => {
                dictation?.interrupt();
                example.current = null;
                setMessage(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (prompts.keys(event)) return;
                // Enter sends, as in a chat; Shift+Enter starts a new line.
                if (event.key !== "Enter" || event.shiftKey || composing(event.nativeEvent)) return;
                event.preventDefault();
                if (dictating) dictation?.finish();
                else event.currentTarget.form?.requestSubmit();
              }}
            />
            {prompts.overlay}
            {dictation?.ghost ? (
              <DictationGhost
                key={dictation.ghost.key}
                ghost={dictation.ghost}
                node={ghostNode}
                onSettled={dictation.settled}
              />
            ) : null}
          </div>
        )}
        <Kept className="chat-composer-controls new-chat-controls" away={dictation?.open ?? false}>
          {!terminalMode ? (
            <AddMenu
              onIssue={
                !grouped && !issue
                  ? (pick) => {
                      if (pick.pull && pulls) {
                        setSubmitting(true);
                        setCreateError(null);
                        void pulls
                          .start(pick, null)
                          .then(
                            (place) => {
                              setFolderId(place.folder_id);
                              setTargetIssue({
                                pick,
                                folderId: place.folder_id,
                                projectId: place.project_id,
                                fork: place.fork,
                              });
                              setIssue(pick);
                              if (!message.trim()) setMessage(readyWords(pick, place.fork));
                            },
                            (cause) => setCreateError(errorMessage(cause)),
                          )
                          .finally(() => setSubmitting(false));
                        return;
                      }
                      setIssue(pick);
                      if (!message.trim()) setMessage(readyWords(pick));
                    }
                  : undefined
              }
              prompts={prompts.actions}
              tour={null}
              onAttach={() => void context.pick()}
              attachDisabled={starting || context.busy}
            />
          ) : null}
          <NewChatControls
            reported={reported}
            agent={selected}
            draft={draft}
            state={state}
            folderId={knownFolder || null}
            loose={loose}
            terminal={terminalMode}
          >
            <div className="new-chat-agents" data-testid="new-chat-agent" data-tour="agents">
              {agents === null ? (
                <span className="new-chat-scan" role="status">
                  <span className="new-chat-scan-pulse" aria-hidden="true">
                    <span className="ui-pulse" />
                  </span>
                  Looking for agents
                </span>
              ) : available.length === 0 ? (
                <span className="new-chat-none">No agent can run here yet.</span>
              ) : (
                <Popover
                  label="Choose agent"
                  triggerLabel={`${selected?.name ?? "Select an agent"}. Choose agent`}
                  className="new-chat-agent-picker"
                  trigger={
                    <>
                      {selected ? <AgentMark agent={selected.id} size={14} /> : null}
                      <span className="new-chat-selected-name chat-pill-agent">
                        {selected?.name ?? "Select an agent"}
                      </span>
                      <ChevronDown size={14} />
                    </>
                  }
                  onOpenChange={(open) => {
                    if (!open) setAgentQuery("");
                  }}
                >
                  <label className="new-chat-agent-search">
                    <Search size={14} aria-hidden="true" />
                    <input
                      className="g-input"
                      type="search"
                      aria-label="Search agents"
                      placeholder="Search agents…"
                      value={agentQuery}
                      onChange={(event) => setAgentQuery(event.currentTarget.value)}
                    />
                  </label>
                  <fieldset className="new-chat-choices">
                    <legend className="sr-only">Agent</legend>
                    {available
                      .filter((agent) =>
                        agent.name.toLowerCase().includes(agentQuery.toLowerCase()),
                      )
                      .map((agent) => {
                        const checked = agent.id === state.agentId;
                        const choice = choiceState(agent);
                        return (
                          <label
                            key={agent.id}
                            className="new-chat-agent"
                            data-state={choice}
                            data-found={found.has(agent.id) ? "" : undefined}
                          >
                            <input
                              type="radio"
                              name={group}
                              value={agent.id}
                              checked={checked}
                              aria-label={`${agent.name}, ${STATE_LABEL[choice]}`}
                              onChange={(event) => {
                                draft.chooseAgent(agent.id);
                                const popup = event.currentTarget.closest("details");
                                closePopover(event.currentTarget);
                                popup?.querySelector("summary")?.focus();
                              }}
                            />
                            {/* Still looked for: the mark waits dimmed inside a soft circular pulse. */}
                            <span className="new-chat-agent-mark">
                              <AgentMark
                                agent={agent.id}
                                size={24}
                                state={choice === "sign-in" ? "waiting" : "idle"}
                              />
                            </span>
                            <span className="new-chat-agent-name">{agent.name}</span>
                            <small>{STATE_LABEL[choice]}</small>
                            {checked ? <Check size={14} aria-hidden="true" /> : null}
                          </label>
                        );
                      })}
                  </fieldset>
                  {workspace?.api.several && !terminalMode && others.length < 2 ? (
                    <>
                      <button
                        type="button"
                        className="g-button g-button-ghost g-button-28"
                        disabled={!groupReady || starting || !nextAgent}
                        onClick={(event) => {
                          if (!nextAgent) return;
                          setOthers((items) => [
                            ...items,
                            { agent_id: nextAgent.id, start: {}, key: crypto.randomUUID() },
                          ]);
                          closePopover(event.currentTarget);
                        }}
                      >
                        Add another agent
                      </button>
                      {!groupReady ? (
                        <p className="chat-picker-empty">
                          Choose No folder or a Git worktree from a local branch.
                        </p>
                      ) : null}
                    </>
                  ) : null}
                  {!available.some((agent) =>
                    agent.name.toLowerCase().includes(agentQuery.toLowerCase()),
                  ) ? (
                    <p className="chat-picker-empty">No matching agents.</p>
                  ) : null}
                </Popover>
              )}
            </div>
          </NewChatControls>
          <div className="new-chat-send">
            {!terminalMode && dictation ? (
              <DictationButton dictation={dictation} disabled={starting || context.busy} />
            ) : null}
            <button
              type="submit"
              className="g-button g-button-accent new-chat-start"
              data-testid="new-chat-create"
              data-with-message={hasMessage ? "" : undefined}
              disabled={!rehearsal && (!canCreate || (busy && !allowBusy))}
              aria-label={startLabel}
              title={hasMessage && !starting ? `${startLabel} (Enter)` : undefined}
            >
              {starting && hasMessage ? (
                // The disc has no room for the word its name says.
                <PixelLoader size={16} tempo="tool" />
              ) : starting ? (
                "Starting…"
              ) : hasMessage ? (
                <ArrowUp size={16} strokeWidth={2.25} aria-hidden="true" />
              ) : terminalMode ? (
                "Open terminal"
              ) : (
                "Start chat"
              )}
            </button>
          </div>
        </Kept>
        {others.map((other) => (
          <AnotherAgent
            key={other.key}
            draft={draft}
            agents={eligible}
            folder={knownFolder || null}
            loose={loose}
            other={other}
            onChange={(value) =>
              setOthers((items) => items.map((item) => (item.key === value.key ? value : item)))
            }
            onRemove={() => setOthers((items) => items.filter((item) => item.key !== other.key))}
          />
        ))}
        {grouped ? (
          <p className="several-note">
            {!groupReady
              ? "Choose No folder or a Git worktree from a local branch."
              : loose
                ? "Each agent gets its own empty folder."
                : "Each agent gets its own worktree. Setup commands are skipped."}{" "}
            Each run is billed separately.
          </p>
        ) : null}
        {dictation?.open ? <DictationBar dictation={dictation} /> : null}
      </div>
      {/*
       * Under the card, one quiet line: where the chat works, by the folder's name (the whole path in
       * its tooltip) and what happens there, then at the right the agent's facts and the agents that
       * cannot run here, each a popover. Consent, warnings and errors follow under the line.
       */}
      <div className="new-chat-context">
        <div className="new-chat-where">
          <Select
            className="new-chat-place"
            disabled={!!issue?.pull}
            aria-label="Project folder"
            data-testid="new-chat-place"
            data-tour="no-folder"
            value={loose ? LOOSE : knownFolder}
            choices={places}
            onChange={(event) => choosePlace(event.currentTarget.value)}
            face={
              <>
                <Folder className="new-chat-folder-icon" size={14} aria-hidden="true" />
                <span
                  className="new-chat-path"
                  data-testid="new-chat-folder"
                  data-test-folder={loose ? "" : (state.folder ?? "")}
                  data-empty={loose || chosenFolder ? undefined : ""}
                  title={chosenFolder ?? undefined}
                >
                  {loose ? NO_FOLDER : chosenFolder ? projectName(chosenFolder) : "Choose a folder"}
                </span>
              </>
            }
          />
          {loose ? (
            <span className="new-chat-where-mode">
              {grouped ? null : "Ghost makes an empty one for this chat"}
            </span>
          ) : chosenFolder && (worktree.kind === "none" || worktree.kind === "plain") ? (
            <span className="new-chat-where-mode">Starts in this folder</span>
          ) : null}
        </div>
        {grouped && groupReady ? null : (
          <WorktreeChip
            view={worktree}
            busyChats={preview?.busy_chats.length ?? 0}
            onStopBusy={stopBusy}
            openRef={openChip}
            onPropose={(change, field) => folderChoice.propose(change, field)}
            onClearError={() => folderChoice.clearError()}
          />
        )}
        {terminalOffered && !grouped && !issue ? (
          <span className="new-chat-interface" data-testid="new-chat-interface">
            <fieldset className="g-segmented new-chat-interface-choice" aria-label="Open in">
              {(["chat", "terminal"] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="g-segment"
                  aria-pressed={interfaceChoice === choice}
                  data-test-interface={choice}
                  onClick={() => setInterfaceChoice(choice)}
                >
                  {choice === "chat" ? "Chat" : "Terminal"}
                </button>
              ))}
            </fieldset>
          </span>
        ) : null}
        {selected || unavailable.length > 0 ? (
          <span className="new-chat-facts">
            {selected ? (
              <Popover
                label={`About ${selected.name}`}
                triggerLabel={`${factLine(selected)}. Details`}
                className="new-chat-more"
                trigger={
                  <>
                    <span className="new-chat-more-line" data-state={selectedState ?? undefined}>
                      {factLine(selected)}
                    </span>
                    <ChevronDown size={12} aria-hidden="true" />
                  </>
                }
              >
                <div className="new-chat-more-body">
                  {ready ? <p className="new-chat-more-ready">{ready}</p> : null}
                  {selected.description ? <p>{selected.description}</p> : null}
                  {selected.installation ? (
                    <InstallationStatus installation={selected.installation} />
                  ) : null}
                  {selected.latest_release?.version ? (
                    <small className="ui-muted">
                      Latest on {selected.latest_release.source}: {selected.latest_release.version}
                      {selected.latest_release.stale ? " (cached; refresh unavailable)" : null}
                    </small>
                  ) : null}
                  {selected.installation ? (
                    <section className="new-chat-maintenance" aria-label="Agent maintenance">
                      {state.maintenanceBusy === "checking" ? (
                        <small className="ui-muted">Checking available actions…</small>
                      ) : null}
                      {state.maintenance?.auth_status ||
                      state.maintenance?.update_unavailable === null ? (
                        <div className="new-chat-actions">
                          {canSignIn ? (
                            <button
                              type="button"
                              className="g-button g-button-outline g-button-28"
                              disabled={state.maintenanceBusy !== null}
                              onClick={(event) => {
                                closePopover(event.currentTarget);
                                setSignIn(true);
                              }}
                            >
                              Sign in
                            </button>
                          ) : state.maintenance?.auth_status ? (
                            <button
                              type="button"
                              className="g-button g-button-outline g-button-28"
                              disabled={state.maintenanceBusy !== null}
                              onClick={() => void draft.checkAuth()}
                            >
                              {state.maintenanceBusy === "auth"
                                ? "Checking sign-in…"
                                : "Check sign-in"}
                            </button>
                          ) : null}
                          {state.maintenance?.update_unavailable === null ? (
                            <button
                              type="button"
                              className="g-button g-button-outline g-button-28"
                              disabled={state.maintenanceBusy !== null || state.creating}
                              onClick={() => void draft.updateAgent().then(() => onRefreshAgents())}
                            >
                              {state.maintenanceBusy === "update"
                                ? "Updating agent…"
                                : "Update agent"}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                      {state.maintenance?.update_unavailable ? (
                        <small className="ui-muted">{state.maintenance.update_unavailable}</small>
                      ) : null}
                      {state.auth ? (
                        <span
                          role="status"
                          className="new-chat-auth"
                          data-state={
                            state.auth.state === "sign_in_required" ? "sign-in" : undefined
                          }
                        >
                          {authStatusText(state.auth)}
                        </span>
                      ) : null}
                      {state.maintenanceMessage ? (
                        <span role="status">{state.maintenanceMessage}</span>
                      ) : null}
                      {state.maintenanceError ? (
                        <span role="alert" className="ui-error">
                          {state.maintenanceError}
                        </span>
                      ) : null}
                    </section>
                  ) : null}
                </div>
              </Popover>
            ) : null}
            {unavailable.length > 0 ? (
              <Popover
                label="Other agents"
                triggerLabel={`Other agents ${unavailable.length}`}
                className="new-chat-more"
                trigger={
                  <>
                    <span className="new-chat-more-label">Other agents</span>{" "}
                    <span className="new-chat-more-count">{unavailable.length}</span>
                    <ChevronDown size={12} aria-hidden="true" />
                  </>
                }
              >
                <ul className="new-chat-unavailable">
                  {unavailable.map((agent) => (
                    <li key={agent.id} data-test-unavailable={agent.id}>
                      <AgentMark
                        agent={agent.id}
                        size={24}
                        ghost={agent.availability.state === "missing"}
                        state={agent.availability.state === "broken" ? "error" : "idle"}
                        label={agent.availability.state === "broken" ? "Failed" : "Not available"}
                      />
                      <span>
                        <strong>{agent.name}</strong>
                        <span>{agentChoice(agent).reason}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </Popover>
            ) : null}
          </span>
        ) : null}
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28 new-chat-refresh"
          data-testid="new-chat-refresh"
          aria-label={refreshing ? "Refreshing…" : "Refresh agents"}
          title="Refresh agents"
          disabled={refreshing}
          onClick={onRefreshAgents}
        >
          {refreshing ? (
            <PixelLoader size={12} tempo="thinking" />
          ) : (
            <RefreshCw size={14} aria-hidden="true" />
          )}
        </button>
      </div>
      <div className="new-chat-below">
        {canScope && selectedProject && workspace ? (
          <FolderLine
            key={knownFolder}
            project={selectedProject.id}
            primary={knownFolder}
            folders={selectedProject.folders}
            selected={repoIds}
            change={(ids) => setRepoChoice({ primary: knownFolder, ids })}
            workspace={workspace}
            agentName={selected?.id === "claude" ? null : (selected?.name ?? null)}
            disabled={starting}
          />
        ) : null}
        {!terminalMode && context.error ? (
          <div className="ui-error new-chat-error" role="alert">
            {context.error}
          </div>
        ) : null}
        <WorktreeNotes view={worktree} />
        {managedPicked ? (
          <p className="ui-error" role="alert">
            This folder is a managed worktree on {managedPicked.branch}. Choose its original project
            folder: {managedPicked.source}.
          </p>
        ) : null}
        {matched &&
        knownFolder === matched.folder_id &&
        draft.context &&
        matched.project_id !== draft.context.projectId ? (
          <p className="new-chat-note" data-testid="new-chat-folder-project">
            This folder is in {matched.project_name}, so the chat starts there.
          </p>
        ) : null}
        {recoveryError ? (
          <p role="alert" className="ui-error">
            Could not load retained worktrees: {recoveryError}
          </p>
        ) : null}
        {recoveries.length > 0 ? (
          // One quiet line, as Other agents is; it opens by itself only when an operation stopped
          // half way and needs a look.
          <details
            className="new-chat-more"
            data-testid="new-chat-retained"
            open={recoveries.some(needsRecovery) || undefined}
          >
            <summary>
              <span className="new-chat-more-label">Retained worktrees</span>
              <span className="new-chat-more-count">{recoveries.length}</span>
            </summary>
            <div className="new-chat-more-body">
              <p>
                Folders kept from chats that are gone, or whose last change needs a review. Their
                files and branches are untouched.
              </p>
              <WorktreeRecoveryList
                records={recoveries}
                api={recoveryApi}
                heading={false}
                onChanged={() => setRecoveryRevision((value) => value + 1)}
              />
            </div>
          </details>
        ) : null}
        {preview && busy ? (
          <FolderBusy
            className="new-chat-busy"
            heading="This folder has active work"
            blockers={blockersFromChats(preview.busy_chats, projectOfChat)}
            api={folderBusy}
            onStopped={() => setPreviewRevision((value) => value + 1)}
          >
            <label>
              <input
                type="checkbox"
                checked={allowBusy}
                onChange={(event) => setAllowBusy(event.currentTarget.checked)}
              />
              Start another chat in this folder. Agents may edit the same files.
            </label>
          </FolderBusy>
        ) : null}
        {signedOut && selected ? (
          <p className="new-chat-note new-chat-signed-out" role="status">
            <span>
              {selected.name} is signed out
              {canSignIn ? "." : ". Sign in with its own command in a terminal."}
            </span>
            {canSignIn ? (
              <button
                type="button"
                className="g-button g-button-outline g-button-24"
                onClick={() => setSignIn(true)}
              >
                Sign in
              </button>
            ) : null}
          </p>
        ) : null}
        {note !== null ? <p className="new-chat-note">{note}</p> : null}
        {(previewError ?? createError ?? organization.error) ? (
          <p role="alert" className="ui-error new-chat-error">
            {previewError ?? createError ?? organization.error}
          </p>
        ) : null}
        {state.error !== null ? (
          <p role="alert" className="ui-error new-chat-error" data-testid="new-chat-error">
            {state.error}
          </p>
        ) : null}
      </div>
      {signIn && selected ? (
        <TerminalSheet
          agentId={selected.id}
          agentName={selected.name}
          transport={loginTransport}
          // Sign in was the request: the sheet does not ask a second time.
          autoStart
          signedIn={() => draft.signedIn()}
          onClose={() => {
            setSignIn(false);
            void draft.checkAuth();
          }}
        />
      ) : null}
    </form>
  );
}
