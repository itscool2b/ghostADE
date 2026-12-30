import { getBrand } from "@ghost/ui";
import { AgentMark } from "@ghost/ui/graphite";
import { ChevronRight } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  ChatImportAsk,
  ChatImportChat,
  ChatImportFolder,
  ChatImportFound,
  ChatImportStatus,
} from "../../bindings";
import {
  age,
  type ChatImportApi,
  type ChatImportStore,
  type Choices,
  cameIn,
  chatCount,
  chatsIn,
  chatsOf,
  choiceOf,
  lookedAt,
  parentOf,
  picksOf,
  shortfalls,
  span,
  takenIn,
  takenOf,
  takes,
  useChatImport,
  withChat,
  withFolders,
} from "../../lib/chatImport";
import { errorMessage } from "../../lib/errors";
import { FolderDrawing, SearchDrawing } from "../art/Drawings";
import { Modal } from "../chat/Modal";
import { Empty, Fold, Notice } from "../settings/SettingsRow";
import "./import.css";

/** Rows drawn at a time: folders here, and the chats of one as the core hands them out. */
const PAGE = 100;
/** Agents' marks a folder shows before it says how many more there are. */
const MARKS = 4;

const nameOf = (agent: string) => getBrand(agent).name;

/**
 * Bringing older chats in, from the look to what came of it (docs/chat-import.md). Opening it is
 * the asking, so it looks at once. Chats on their way go on coming without it, and it shows how
 * far that is wherever it is opened again.
 */
export function ImportDialog({
  store,
  onClose,
}: {
  readonly store: ChatImportStore;
  readonly onClose: () => void;
}) {
  const { status } = useChatImport(store);
  const step = status?.step ?? null;
  /** It was told to look, or something goes on already. */
  const [begun, setBegun] = useState(false);
  /** What was found, with the change that said so: an agent's answer adds to it. */
  const [found, setFound] = useState<{ at: number; what: ChatImportFound } | null>(null);
  const [choices, setChoices] = useState<Choices>(() => new Map());
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const foot = useRef<HTMLDivElement>(null);

  const go = useCallback(
    async (next: (api: ChatImportApi) => Promise<ChatImportStatus>) => {
      setError(null);
      try {
        await store.go(next);
      } catch (failure) {
        setError(errorMessage(failure));
      }
    },
    [store],
  );
  const look = useCallback(async () => {
    setFound(null);
    setChoices(new Map());
    await go((api) => api.look());
  }, [go]);

  useEffect(() => {
    let live = true;
    void (async () => {
      await store.read().catch(() => {});
      if (!live) return;
      // What an earlier look found may be old by now.
      const at = store.getSnapshot()?.step.type ?? "idle";
      if (at === "idle" || at === "ready") await look();
      if (live) setBegun(true);
    })();
    return () => {
      live = false;
    };
  }, [store, look]);

  const ready = begun && step?.type === "ready" ? status?.revision : undefined;
  useEffect(() => {
    if (ready === undefined) return;
    let live = true;
    store.api.found().then(
      (what) => {
        if (live) setFound({ at: ready, what });
      },
      (failure: unknown) => {
        if (live) setError(errorMessage(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [store, ready]);

  const close = () => {
    store.leave().catch(() => {});
    onClose();
  };
  const stop = () => void go((api) => api.stop());
  const asking = step?.type === "looking" ? step.asking : null;
  const folders = found?.what.folders ?? [];
  const taken = takenIn(choices, folders);

  // What it says first, what it shows, and its one or two answers.
  let at = step?.type ?? "idle";
  let lead = "";
  let shown: ReactNode = null;
  let quiet: Answer | null = null;
  let main: Answer | null = null;
  if (found && (step?.type === "ready" || asking !== null)) {
    at = "ready";
    shown = (
      <Choosing
        store={store}
        found={found.what}
        revision={found.at}
        choices={choices}
        asking={asking}
        now={now}
        onChoose={setChoices}
        onAsk={(agent) => void go((api) => api.ask(agent))}
        onStop={stop}
      />
    );
    quiet = { label: folders.length > 0 ? "Cancel" : "Close", act: close };
    if (folders.length > 0) {
      lead = "Ghost copies what was said. The agents' own files stay as they are.";
      main = {
        label: `Bring in ${chatCount(taken)}`,
        primary: true,
        disabled: taken === 0 || asking !== null,
        act: () => void go((api) => api.bring(picksOf(choices, folders))),
      };
    }
  } else if (step?.type === "bringing") {
    lead = step.stopping ? "Stopping after this chat" : "Bringing in your chats";
    shown = (
      <Amount
        label="Chats brought in"
        done={step.done}
        total={step.total}
        said={chatsOf(step.done, step.total)}
      >
        You can close this and go on. The chats appear in the sidebar as they come.
      </Amount>
    );
    quiet = { label: "Stop", act: stop, disabled: step.stopping };
    main = { label: "Close", act: close };
  } else if (step?.type === "done") {
    lead = cameIn(step.result.brought);
    shown = <Came brought={step.result.brought} missing={shortfalls(step.result)} />;
    main = { label: "Done", primary: true, act: close };
  } else if (step?.type === "removing") {
    lead = "Removing the chats you brought in";
    shown = (
      <Amount
        label="Chats removed"
        done={step.done}
        total={step.total}
        said={chatsOf(step.done, step.total)}
      />
    );
    quiet = { label: "Close", act: close };
  } else if (!begun || step?.type === "looking" || (step?.type === "ready" && !error)) {
    at = "looking";
    lead = "Looking through your agents' folders";
    const [files, chats] = step?.type === "looking" ? [step.files, step.chats] : [0, 0];
    shown = <Amount label={lead} said={files > 0 ? lookedAt(files, chats) : ""} />;
    quiet = { label: "Cancel", act: close };
  } else {
    at = "idle";
    if (!error) lead = "Ghost could not look through your agents' folders to the end.";
    quiet = { label: "Close", act: close };
    main = { label: "Look again", primary: true, act: () => void look() };
  }

  // An answer that went away with its step takes the keyboard with it.
  useLayoutEffect(() => {
    void at;
    const dialog = foot.current?.closest("dialog");
    if (dialog?.open && !dialog.contains(document.activeElement))
      foot.current?.querySelector<HTMLElement>("button:last-of-type")?.focus();
  }, [at]);

  return (
    <Modal
      title="Bring in old chats"
      size="md"
      className="g-dialog-stepped"
      waits={!begun}
      onClose={close}
    >
      <div className="import" data-testid="import-dialog" data-step={at}>
        <p className="import-lead" role="status">
          {lead}
        </p>
        {shown}
        {error ? (
          <p className="ui-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="g-dialog-actions" ref={foot}>
          {quiet ? <Press answer={quiet} first /> : null}
          {main ? <Press answer={main} /> : null}
        </div>
      </div>
    </Modal>
  );
}

interface Answer {
  readonly label: string;
  readonly act: () => void;
  readonly primary?: boolean;
  readonly disabled?: boolean;
}

/**
 * One of the dialog's answers. The same button answers the step after it too, so the keyboard stays
 * where it is; the second click of a double one was meant for the step before.
 */
function Press({ answer, first }: { readonly answer: Answer; readonly first?: boolean }) {
  return (
    <button
      type="button"
      className={answer.primary ? "g-button g-button-primary" : "g-button"}
      data-autofocus={first ? "" : undefined}
      disabled={answer.disabled}
      onClick={(event) => {
        if (event.detail < 2) answer.act();
      }}
    >
      {answer.label}
    </button>
  );
}

/** How far it is, as a line and in words. Without `total` nobody knows how much there is. */
function Amount({
  label,
  done,
  total,
  said,
  children,
}: {
  readonly label: string;
  readonly done?: number;
  readonly total?: number;
  readonly said: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="import-amount">
      <progress
        className="g-meter"
        aria-label={label}
        {...(total === undefined ? {} : { value: done, max: Math.max(1, total) })}
      />
      <p className="import-note" data-testid="import-amount">
        {said}
      </p>
      {children ? <p className="import-note">{children}</p> : null}
    </div>
  );
}

/** What came, where it is, and what did not come and why. */
function Came({
  brought,
  missing,
}: {
  readonly brought: number;
  readonly missing: readonly string[];
}) {
  return (
    <>
      {brought > 0 ? (
        <p className="import-note">
          {brought === 1
            ? "It is in its folder's project, with its old date, and search finds it. Write in it to go on."
            : "They are in their folders' projects, with their old dates, and search finds them. Write in one to go on with it."}
        </p>
      ) : null}
      {missing.length > 0 ? (
        <Notice tone="warning" testId="import-missing">
          {missing.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </Notice>
      ) : null}
    </>
  );
}

/** What was found, to choose from: the folders with their chats, and the agents to be asked. */
function Choosing({
  store,
  found,
  revision,
  choices,
  asking,
  now,
  onChoose,
  onAsk,
  onStop,
}: {
  readonly store: ChatImportStore;
  readonly found: ChatImportFound;
  readonly revision: number;
  readonly choices: Choices;
  readonly asking: string | null;
  readonly now: number;
  readonly onChoose: (choices: Choices) => void;
  readonly onAsk: (agent: string) => void;
  readonly onStop: () => void;
}) {
  const { folders, ask, closed } = found;
  const allId = useId();
  const here = folders.filter((folder) => folder.place === "here");
  const away = folders.filter((folder) => folder.place !== "here");
  const notes = leftOut(found);
  const list = (some: readonly ChatImportFolder[], label: string) => (
    <Folders label={label} folders={some}>
      {(folder) => (
        <FolderRow
          key={folder.key}
          store={store}
          folder={folder}
          revision={revision}
          choices={choices}
          now={now}
          onChoose={onChoose}
        />
      )}
    </Folders>
  );
  return (
    <>
      {folders.length === 0 ? (
        <Empty
          title={found.known > 0 ? "Nothing new to bring in" : "No older chats found"}
          art={found.known > 0 ? <FolderDrawing /> : <SearchDrawing />}
          testId="import-none"
        >
          {found.known > 0
            ? "Ghost has the chats your agents keep on this computer already."
            : "Ghost looked where Claude Code, Codex, Grok Build, Pi, Oh My Pi and Cursor keep theirs on this computer."}
        </Empty>
      ) : (
        <div className="import-found">
          <div className="import-head">
            {here.length > 1 ? (
              <label htmlFor={allId}>
                <Tick
                  id={allId}
                  taken={takenIn(choices, here)}
                  of={chatsIn(here)}
                  onChange={(all) => onChoose(withFolders(choices, here, all))}
                />
                All folders
              </label>
            ) : null}
            <span className="import-count" data-testid="import-count">
              {chatsOf(takenIn(choices, folders), chatsIn(folders))}
            </span>
          </div>
          {here.length > 0 ? list(here, "Folders") : null}
          {away.length > 0 ? (
            <Fold summary={awayWords(away)} rows>
              {list(away, "Folders that are gone or temporary")}
              {away.some((folder) => folder.place === "gone") ? (
                <p className="import-note">
                  A chat of a folder that is gone can be read. Choose where the folder is now to go
                  on with it.
                </p>
              ) : null}
            </Fold>
          ) : null}
        </div>
      )}
      {ask.length + closed.length > 0 ? (
        <ul className="g-card" aria-label="Agents that keep their chats to themselves">
          {ask.map((one) => (
            <AskRow
              key={one.agent}
              ask={one}
              asking={asking}
              any={folders.some((folder) => folder.agents.includes(one.agent))}
              onAsk={() => onAsk(one.agent)}
              onStop={onStop}
            />
          ))}
          {closed.map((agent) => (
            <AgentRow
              key={agent}
              agent={agent}
              line={`Only ${nameOf(agent)} can read its chats, so they stay there.`}
            />
          ))}
        </ul>
      ) : null}
      {notes.length > 0 ? (
        <Fold summary="What is not in this list">
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </Fold>
      ) : null}
    </>
  );
}

function awayWords(away: readonly ChatImportFolder[]): string {
  const gone = away.filter((folder) => folder.place === "gone").length;
  const what = gone === away.length ? "gone" : gone === 0 ? "temporary" : "gone or temporary";
  return away.length === 1 ? `1 folder that is ${what}` : `${away.length} folders that are ${what}`;
}

/** What the look left out, a sentence each. */
function leftOut({ known, unreadable, more }: ChatImportFound): string[] {
  const said: string[] = [];
  if (known === 1) said.push("1 session that Ghost has already, or started itself.");
  if (known > 1)
    said.push(
      `${known.toLocaleString("en-US")} sessions that Ghost has already, or started itself.`,
    );
  if (unreadable === 1)
    said.push("1 session file that is damaged, or of a kind Ghost does not know.");
  if (unreadable > 1)
    said.push(
      `${unreadable.toLocaleString("en-US")} session files that are damaged, or of a kind Ghost does not know.`,
    );
  if (more) said.push("Older sessions: Ghost goes through the newest 50,000.");
  return said;
}

/** A tick for some chats. It stands between on and off while only some of them are taken. */
function Tick({
  id,
  taken,
  of,
  label,
  onChange,
}: {
  readonly id: string;
  readonly taken: number;
  readonly of: number;
  readonly label?: string;
  readonly onChange: (all: boolean) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  // Only a script can say so, and the browser takes it back with every press.
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = taken > 0 && taken < of;
  });
  return (
    <input
      id={id}
      ref={box}
      type="checkbox"
      aria-label={label}
      checked={taken === of}
      onChange={() => onChange(taken < of)}
    />
  );
}

/** A card of folders, a page at a time: somebody who runs agents from scripts has thousands. */
function Folders({
  label,
  folders,
  children,
}: {
  readonly label: string;
  readonly folders: readonly ChatImportFolder[];
  readonly children: (folder: ChatImportFolder) => ReactNode;
}) {
  const [drawn, setDrawn] = useState(PAGE);
  return (
    <>
      <ul className="g-card" aria-label={label}>
        {folders.slice(0, drawn).map(children)}
      </ul>
      <More left={folders.length - drawn} onMore={() => setDrawn(drawn + PAGE)} />
    </>
  );
}

function More({
  left,
  disabled,
  onMore,
}: {
  readonly left: number;
  readonly disabled?: boolean;
  readonly onMore: () => void;
}) {
  return left > 0 ? (
    <button
      type="button"
      className="g-button g-button-ghost g-button-28 import-more"
      disabled={disabled}
      onClick={onMore}
    >
      Show {Math.min(left, PAGE)} more
    </button>
  ) : null;
}

/** A folder: a tick for all of it, and a row that opens to its chats. */
function FolderRow({
  store,
  folder,
  revision,
  choices,
  now,
  onChoose,
}: {
  readonly store: ChatImportStore;
  readonly folder: ChatImportFolder;
  readonly revision: number;
  readonly choices: Choices;
  readonly now: number;
  readonly onChoose: (choices: Choices) => void;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const taken = takenOf(choices, folder);
  const facts = [
    { here: "", gone: "Gone", temporary: "Temporary" }[folder.place],
    span(folder.first_at, folder.last_at, now),
    folder.project && folder.project !== folder.name ? `Goes into ${folder.project}` : "",
    parentOf(folder.path),
  ];
  const more = folder.agents.length - MARKS;
  return (
    <li className="import-folder" data-testid="import-folder">
      <label className="import-tick" htmlFor={`${panel}-check`}>
        <Tick
          id={`${panel}-check`}
          taken={taken}
          of={folder.chats}
          label={`Bring in ${folder.name}`}
          onChange={(all) => onChoose(withFolders(choices, [folder], all))}
        />
      </label>
      <button
        type="button"
        className="g-card-open"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        title={folder.path}
        onClick={() => setOpen(!open)}
      >
        <span className="import-text">
          <span className="g-card-name">{folder.name}</span>
          <span className="g-card-line">{facts.filter(Boolean).join(" · ")}</span>
        </span>
        <span className="g-card-open-end">
          <span className="import-marks">
            {folder.agents.slice(0, MARKS).map((agent) => (
              <AgentMark key={agent} agent={agent} size={16} label={nameOf(agent)} />
            ))}
            {more > 0 ? <span>+{more}</span> : null}
          </span>
          <span className="import-amounts">
            {taken === 0 || taken === folder.chats
              ? chatCount(folder.chats)
              : chatsOf(taken, folder.chats)}
          </span>
          <ChevronRight size={14} aria-hidden="true" />
        </span>
      </button>
      {open ? (
        <FolderChats
          id={panel}
          store={store}
          folder={folder}
          revision={revision}
          choices={choices}
          now={now}
          onChoose={onChoose}
        />
      ) : null}
    </li>
  );
}

/** A folder's chats, the newest first, each to be left out or taken. */
function FolderChats({
  id,
  store,
  folder,
  revision,
  choices,
  now,
  onChoose,
}: {
  readonly id: string;
  readonly store: ChatImportStore;
  readonly folder: ChatImportFolder;
  readonly revision: number;
  readonly choices: Choices;
  readonly now: number;
  readonly onChoose: (choices: Choices) => void;
}) {
  const [chats, setChats] = useState<readonly ChatImportChat[]>([]);
  const [reading, setReading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Counts what was asked for: only the last answer is shown. */
  const turn = useRef(0);
  const key = folder.key;
  const read = useCallback(
    (from: number) => {
      turn.current += 1;
      const mine = turn.current;
      const answered = (then: () => void) => {
        if (mine !== turn.current) return;
        setReading(false);
        then();
      };
      setReading(true);
      setError(null);
      store.api.chats(key, from).then(
        (page) => answered(() => setChats((held) => [...held.slice(0, from), ...page.chats])),
        (failure: unknown) => answered(() => setError(errorMessage(failure))),
      );
    },
    [store, key],
  );
  useEffect(() => {
    // An agent that answered may have had some in this folder too.
    void revision;
    read(0);
    return () => {
      turn.current += 1;
    };
  }, [read, revision]);
  const choice = choiceOf(choices, folder);
  return (
    <fieldset id={id} className="import-chats" aria-busy={reading}>
      <legend className="sr-only">Chats in {folder.name}</legend>
      {chats.map((chat) => (
        <label key={chat.key} className="import-chat">
          <input
            type="checkbox"
            checked={takes(choice, chat.key)}
            onChange={() => onChoose(withChat(choices, folder, chat.key))}
          />
          <AgentMark agent={chat.agent} size={16} label={nameOf(chat.agent)} />
          <span className="import-title" title={chat.title}>
            {chat.title}
          </span>
          {chat.worktree ? <span className="import-worktree">{chat.worktree}</span> : null}
          <span className="import-age">{age(chat.last_at, now)}</span>
        </label>
      ))}
      {error ? (
        <p className="ui-error" role="alert">
          {error}
        </p>
      ) : null}
      {chats.length > 0 ? (
        <More
          left={folder.chats - chats.length}
          disabled={reading}
          onMore={() => read(chats.length)}
        />
      ) : null}
    </fieldset>
  );
}

/** An agent that keeps its chats to itself: its mark and name, one line, and what can be done. */
function AgentRow({
  agent,
  line,
  children,
}: {
  readonly agent: string;
  readonly line: string;
  readonly children?: ReactNode;
}) {
  return (
    <li className="g-card-row" data-testid={`import-agent-${agent}`}>
      <div className="g-card-text">
        <span className="g-tile-mark" aria-hidden="true">
          <AgentMark agent={agent} size={20} />
        </span>
        <div>
          <strong className="g-card-name">{nameOf(agent)}</strong>
          <p className="g-card-line">{line}</p>
        </div>
      </div>
      {children}
    </li>
  );
}

/** One that answers for its chats itself. It is asked when the person says so, and not before. */
function AskRow({
  ask,
  asking,
  any,
  onAsk,
  onStop,
}: {
  readonly ask: ChatImportAsk;
  /** The agent that is being asked now. */
  readonly asking: string | null;
  /** Some of its chats are in the list. */
  readonly any: boolean;
  readonly onAsk: () => void;
  readonly onStop: () => void;
}) {
  const name = nameOf(ask.agent);
  const mine = asking === ask.agent;
  const lines = {
    not_asked: "Only its own command reads its chats. Ghost runs it when you ask.",
    asked: any ? "Its chats are in the list." : "It has no older chats to bring in.",
    failed: `${name} gave no answer.`,
  };
  return (
    <AgentRow
      agent={ask.agent}
      line={mine ? "Asking it for its chats. This can take a minute." : lines[ask.answer]}
    >
      {ask.answer === "asked" && !mine ? null : (
        <button
          type="button"
          className="g-button g-button-28"
          disabled={asking !== null && !mine}
          onClick={mine ? onStop : onAsk}
        >
          {mine ? "Stop" : ask.answer === "failed" ? "Ask again" : `Ask ${name}`}
        </button>
      )}
    </AgentRow>
  );
}
