import { type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ChatSummary, ProjectSummary, WorkspaceSnapshot } from "../../bindings";
import { busyElsewhere, moveChat } from "../../lib/chatMove";
import { errorMessage } from "../../lib/errors";
import { restoreFocusSoon } from "../../lib/focusReturn";
import type { LooseAct } from "../../lib/looseChats";
import type { TerminalPanels } from "../../lib/terminalPanel";
import { isLoose, listedProjects, type WorkspaceStore } from "../../lib/workspace";
import { Select } from "../Select";
import { MoveBusyWarning } from "./ChatActionsDialog";
import { folderChoices } from "./folderChoices";
import { Modal } from "./Modal";

/** Why this cannot be done to the chat at the moment, as the core would refuse it, or nothing. */
export function staysFor(
  chat: Pick<ChatSummary, "status" | "needs_attention">,
  then: "move" | "delete",
): string | null {
  if (chat.needs_attention) return `It waits for your answer. Answer it, then ${then} it.`;
  return ["starting", "running", "cancelling", "stopping"].includes(chat.status)
    ? `It is working. Wait until it is done, or stop it, then ${then} it.`
    : null;
}

/** The frame of all three: what is asked, what went wrong, and the two answers. */
function Question({
  title,
  answer,
  answering,
  danger = false,
  ready = true,
  onAnswer,
  onClose,
  children,
}: {
  readonly title: string;
  readonly answer: string;
  /** What the button says while it is being done. */
  readonly answering: string;
  readonly danger?: boolean;
  readonly ready?: boolean;
  /** Does it, and answers why it could not be done. */
  readonly onAnswer: () => Promise<string | null>;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [doing, setDoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(false);
  return (
    <Modal title={title} onClose={onClose} closeDisabled={doing}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (asked.current || !ready) return;
          asked.current = true;
          setDoing(true);
          setError(null);
          void onAnswer().then((why) => {
            asked.current = false;
            setDoing(false);
            setError(why);
          });
        }}
      >
        {children}
        {error ? (
          <p role="alert" className="ui-error">
            {error}
          </p>
        ) : null}
        <div className="g-dialog-actions">
          <button
            type="button"
            className="g-button g-button-ghost"
            data-autofocus={danger ? "" : undefined}
            disabled={doing}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className={danger ? "g-button g-button-danger" : "g-button g-button-primary"}
            disabled={doing || !ready}
          >
            {doing ? answering : answer}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** What becomes of its files, and where they are: a path can be long, so it has its own line. */
function Files({ said, at }: { readonly said: string; readonly at: string }) {
  return (
    <p className="ui-muted">
      {said}
      <br />
      <span className="ui-mono">{at}</span>
    </p>
  );
}

interface Asked {
  readonly chat: ChatSummary;
  readonly store: WorkspaceStore;
  readonly onClose: () => void;
}

/** Move to a project: which of its folders, and what becomes of the memory and the files. */
function MoveIt({
  chat,
  store,
  projects,
  projectOf,
  onMoved,
  onClose,
}: Asked & {
  readonly projects: readonly ProjectSummary[];
  readonly projectOf: (chatId: string) => string | null;
  readonly onMoved: (chat: ChatSummary) => void;
}) {
  // A worktree is another chat's. It is not a folder to move into.
  const places = projects.map((project) => ({
    ...project,
    folders: project.folders.filter((folder) => !folder.worktree_of),
  }));
  const choices = folderChoices(places);
  const [folderId, setFolderId] = useState(() => {
    const here = choices.filter((choice) => !choice.disabled);
    return here.length === 1 ? (here[0]?.value ?? "") : "";
  });
  const [busy, setBusy] = useState<readonly ChatSummary[]>([]);
  const [anyway, setAnyway] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  // Looked at again once the chats in its way were stopped.
  const [look, setLook] = useState(0);
  useEffect(() => {
    void look;
    let current = true;
    setBusy([]);
    setAnyway(false);
    setCheckError(null);
    if (folderId)
      void store.api.preview(folderId).then(
        (preview) => {
          if (current) setBusy(busyElsewhere(preview, chat.id));
        },
        (reason) => {
          if (current) setCheckError(errorMessage(reason));
        },
      );
    return () => {
      current = false;
    };
  }, [folderId, store, chat.id, look]);
  const stays = staysFor(chat, "move");
  const projectId = places.find((project) =>
    project.folders.some((folder) => folder.id === folderId),
  )?.id;
  return (
    <Question
      title="Move to a project"
      answer="Move chat"
      answering="Moving…"
      ready={projectId !== undefined && stays === null && (busy.length === 0 || anyway)}
      onClose={onClose}
      onAnswer={async () => {
        if (projectId === undefined) return null;
        const outcome = await store.perform(() =>
          moveChat(store.api, chat.id, { projectId, folderId }, anyway),
        );
        if (!outcome.ok) return outcome.error;
        if (outcome.value.kind === "busy") setBusy(outcome.value.busy);
        else onMoved(outcome.value.chat.chat);
        return null;
      }}
    >
      <p>
        The chat goes on in the project’s folder, and {chat.agent_name} remembers everything said so
        far.
      </p>
      <label className="ui-field">
        Project folder
        <Select
          className="g-select"
          data-testid="loose-move-folder"
          data-autofocus=""
          value={folderId}
          choices={choices}
          face={folderId === "" ? "Choose a project" : undefined}
          onChange={(event) => setFolderId(event.currentTarget.value)}
        />
      </label>
      <MoveBusyWarning
        busy={busy}
        acknowledged={anyway}
        onAcknowledge={setAnyway}
        projectOf={projectOf}
        onStopped={() => setLook((value) => value + 1)}
      />
      {checkError ? (
        <p role="alert" className="ui-error">
          {checkError}
        </p>
      ) : null}
      {stays ? <p role="status">{stays}</p> : null}
      <Files
        said={`Its files stay where they are, and ${chat.agent_name} is told where.`}
        at={chat.folder}
      />
    </Question>
  );
}

/** Make it a project: a name, and that nothing moves. */
function MakeProject({ chat, store, onClose }: Asked) {
  const [name, setName] = useState(chat.title ?? "");
  return (
    <Question
      title="Make it a project"
      answer="Make project"
      answering="Making it…"
      ready={name.trim() !== ""}
      onClose={onClose}
      onAnswer={async () => {
        const { makeProject } = store.api;
        if (!makeProject) return null;
        const outcome = await store.perform(async () => {
          const made = await makeProject(chat.id, name.trim());
          store.reveal(made.project_id);
        });
        if (!outcome.ok) return outcome.error;
        onClose();
        // Its row stands under the new project now, and the one whose menu asked is gone.
        restoreFocusSoon();
        return null;
      }}
    >
      <label className="ui-field">
        Project name
        <input
          className="g-input"
          data-autofocus=""
          value={name}
          maxLength={256}
          required
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </label>
      <Files
        said="This chat and its files stay where they are. Other chats can start there from now on."
        at={chat.folder}
      />
    </Question>
  );
}

/** What the chat screen lends its chats without a folder. */
interface Screen {
  readonly store: WorkspaceStore | undefined;
  readonly workspace: WorkspaceSnapshot | null;
  /** The chats as they are now, by id. */
  readonly live: ReadonlyMap<string, ChatSummary>;
  /** The chat in the pane. Its own view would keep a chat from being deleted, so that goes first. */
  readonly selected: string | null;
  readonly show: (chatId: string | null) => void;
  readonly open: (chatId: string) => unknown;
  readonly terminals: TerminalPanels | null;
  /** The chat's folder or project is another one now, or the chat is gone. */
  readonly onChanged: (chat: ChatSummary | null) => void;
}

/**
 * What the menus of a chat without a folder do, wherever they are (`act`), and the dialog that one
 * of them has open.
 */
export function useLooseChats({
  store,
  workspace,
  live,
  selected,
  show,
  open,
  terminals,
  onChanged,
}: Screen): {
  /** Absent where a chat without a folder can only be looked at. */
  readonly act: ((chatId: string, what: LooseAct) => void) | undefined;
  readonly dialog: ReactNode;
} {
  const [asked, setAsked] = useState<{
    readonly chatId: string;
    readonly what: LooseAct;
    /** Why its folder could not be shown. */
    readonly error?: string;
  } | null>(null);
  const { makeProject, deleteLoose, showFiles } = store?.api ?? {};
  if (!store || !makeProject || !deleteLoose || !showFiles) return { act: undefined, dialog: null };
  const act = (chatId: string, what: LooseAct) => {
    if (what !== "files") {
      setAsked({ chatId, what });
      return;
    }
    showFiles(chatId).catch((reason: unknown) =>
      setAsked({ chatId, what, error: errorMessage(reason) }),
    );
  };
  const entry = workspace?.chats.find((entry) => entry.chat.id === asked?.chatId);
  if (!asked || !entry || !isLoose(entry)) return { act, dialog: null };
  const chat = live.get(asked.chatId) ?? entry.chat;
  const close = () => setAsked(null);
  const done = (chat: ChatSummary | null) => {
    onChanged(chat);
    close();
    // The row whose menu asked has gone elsewhere, or for good.
    restoreFocusSoon();
  };
  const props = { chat, store, onClose: close };
  if (asked.what === "move")
    return {
      act,
      dialog: (
        <MoveIt
          key={chat.id}
          {...props}
          projects={listedProjects(workspace)}
          projectOf={(chatId) => {
            const project = workspace?.chats.find((entry) => entry.chat.id === chatId)?.project_id;
            return workspace?.projects.find((entry) => entry.id === project)?.name ?? null;
          }}
          onMoved={done}
        />
      ),
    };
  if (asked.what === "project")
    return { act, dialog: <MakeProject key={chat.id} {...props} onClose={close} /> };
  if (asked.what === "files")
    return {
      act,
      dialog: (
        <Modal title="Show its files" onClose={close}>
          <p role="alert" className="ui-error">
            {asked.error}
          </p>
          <Files said="The chat keeps its files here:" at={chat.folder} />
        </Modal>
      ),
    };
  const shells = terminals?.panel(chat.id).tabs ?? [];
  const stays = staysFor(chat, "delete");
  return {
    act,
    dialog: (
      <Question
        key={chat.id}
        title="Delete this chat?"
        answer="Delete chat"
        answering="Deleting…"
        danger
        ready={stays === null}
        onClose={close}
        onAnswer={async () => {
          const inThePane = selected === chat.id;
          if (inThePane) flushSync(() => show(null));
          const outcome = await store.perform(() => deleteLoose(chat.id));
          if (!outcome.ok) {
            if (inThePane) open(chat.id);
            return outcome.error;
          }
          for (const shell of shells) void terminals?.closeTab(shell);
          done(null);
          return null;
        }}
      >
        <p>
          {chat.title || "This chat"} and everything said in it are removed from this profile
          {shells.length > 0 ? ", and its terminals close" : ""}. You cannot undo this.
        </p>
        {stays ? <p role="status">{stays}</p> : null}
        <Files said="Its files stay where they are." at={chat.folder} />
      </Question>
    ),
  };
}
