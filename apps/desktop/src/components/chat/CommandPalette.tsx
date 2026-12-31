import { Keycap } from "@ghost/ui/graphite";
import { File, Folder, MessageSquare, Search, Terminal } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { FileMention, SearchResults } from "../../bindings";
import type { Transport } from "../../lib/chat/transport";
import { composerDraft } from "../../lib/composerDraft";
import { composing } from "../../lib/composing";
import { errorMessage } from "../../lib/errors";
import { holdsWords } from "../../lib/typed";
import { promptPalette } from "../prompts/usePromptBox";
import { Modal } from "./Modal";

export interface PaletteCommand {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  /** Shown only once something typed finds it, so a list of many stays out of the empty view. */
  readonly searchOnly?: boolean;
  readonly run: () => void;
}
type Scope = "All" | "Chats" | "Projects" | "Files" | "Commands";

/** Whether a command shows for what is typed: its title or detail holds it, ignoring case. */
export function commandMatches(command: PaletteCommand, query: string): boolean {
  if (command.searchOnly && query.trim() === "") return false;
  return `${command.title} ${command.detail}`.toLowerCase().includes(query.toLowerCase());
}
/** What a search found, and what was asked for it. */
interface Found extends SearchResults {
  readonly ask: string;
  readonly files: readonly FileMention[];
}
const NOTHING = { chats: [], projects: [], files: [] };
/** A search waits for the keys to pause so long. */
const TYPING_MS = 120;
type Result = {
  id: string;
  title: string;
  detail: string;
  kind: "chat" | "project" | "file" | "command";
  run: () => void;
};

export function CommandPalette({
  transport,
  chatId,
  commands,
  onChat,
  onProject,
  onClose,
}: {
  readonly transport: Transport;
  readonly chatId: string | null;
  readonly commands: readonly PaletteCommand[];
  readonly onChat: (id: string) => void;
  readonly onProject?: (id: string) => void;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("All");
  const [archived, setArchived] = useState(false);
  const [found, setFound] = useState<Found>({ ...NOTHING, ask: "" });
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  /** Entered before anything was there to run: what it asks for runs with the answer to it. */
  const entered = useRef<string | null>(null);
  const listId = useId();
  useEffect(() => {
    input.current?.focus();
  }, []);
  const ask = JSON.stringify([scope === "Files" && chatId, archived, query]);
  const answered = found.ask === ask;
  const busy = !answered && scope !== "Commands";
  const searched = useRef(query);
  useEffect(() => {
    setError(null);
    if (scope === "Commands") return;
    let stale = false;
    const answer = (rows: Partial<Found>) => {
      if (!stale) setFound({ ...NOTHING, ...rows, ask });
    };
    const typing = searched.current !== query;
    searched.current = query;
    const search = () => {
      const work: Promise<Partial<Found>> | undefined =
        scope === "Files"
          ? chatId
            ? transport.composer?.mentions(chatId, query).then((files) => ({ files }))
            : undefined
          : transport.search?.search(query, archived);
      void (work ?? Promise.resolve({})).then(answer, (failure) => {
        answer({});
        if (!stale) setError(errorMessage(failure));
      });
    };
    const timer = setTimeout(search, typing ? TYPING_MS : 0);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [ask, query, scope, archived, chatId, transport]);
  // Until the answer to what is typed is there, only what shows it stands: Enter once opened a
  // chat of the search before (lib/typed.ts).
  const stands = (...shown: (string | null)[]) => answered || holdsWords(shown.join(" "), query);
  const mention = (path: string) => {
    if (!chatId || !transport.composer) return;
    const draft = composerDraft(chatId, transport.composer);
    const current = draft.getSnapshot();
    if (!current.ready) {
      setError("The draft is still opening. Try again in a moment.");
      return;
    }
    if (current.mentions.length >= 32 && !current.mentions.includes(path)) {
      setError("This message already has 32 file mentions.");
      return;
    }
    draft.update({ mentions: [...new Set([...current.mentions, path])] });
    onClose();
  };
  const results: Result[] = [
    ...(scope === "All" || scope === "Chats"
      ? found.chats
          .filter(
            (chat) =>
              (archived || !chat.archived) && stands(chat.title, chat.project, chat.snippet),
          )
          .map(
            (chat): Result => ({
              id: `chat:${chat.id}`,
              title: chat.title,
              detail: chat.snippet ?? `${chat.project}${chat.archived ? " · Archived" : ""}`,
              kind: "chat",
              run: () => {
                onChat(chat.id);
                onClose();
              },
            }),
          )
      : []),
    ...(onProject && (scope === "All" || scope === "Projects")
      ? found.projects
          .filter((project) => stands(project.name))
          .map(
            (project): Result => ({
              id: `project:${project.id}`,
              title: project.name,
              detail: "Its page: overview, chats, variables and settings",
              kind: "project",
              run: () => {
                onProject(project.id);
                onClose();
              },
            }),
          )
      : []),
    ...(scope === "Files"
      ? found.files
          .filter((file) => stands(file.path))
          .map(
            (file): Result => ({
              id: `file:${file.path}`,
              title: file.path,
              detail: "Add a file mention to the current draft",
              kind: "file",
              run: () => mention(file.path),
            }),
          )
      : []),
    ...(scope === "All" || scope === "Commands"
      ? [...commands, ...promptPalette()]
          .filter((command) => commandMatches(command, query))
          .map(
            (command): Result => ({
              ...command,
              id: `command:${command.id}`,
              kind: "command",
              run: () => {
                onClose();
                command.run();
              },
            }),
          )
      : []),
  ];
  const current = Math.min(active, Math.max(0, results.length - 1));
  const rowId = (index: number) => `${listId}-${index}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Scroll the active result when its position or count changes.
  useEffect(() => {
    document.getElementById(rowId(current))?.scrollIntoView({ block: "nearest" });
  }, [current, results.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once, as the answer to it is there.
  useEffect(() => {
    if (busy || entered.current !== ask) return;
    entered.current = null;
    results[current]?.run();
  }, [busy, ask]);
  const scopes: Scope[] = [
    "All",
    "Chats",
    ...(onProject ? ["Projects" as const] : []),
    ...(chatId && transport.composer ? ["Files" as const] : []),
    "Commands",
  ];
  return (
    <Modal
      title="Search and commands"
      size="lg"
      className="command-palette"
      scroll="own"
      // The chats stand before the commands: drawn without them, the list went down as they came.
      waits={found.ask === ""}
      onClose={onClose}
    >
      <div className="palette-input">
        <Search size={18} />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Search and commands"
          aria-controls={listId}
          aria-expanded={true}
          aria-autocomplete="list"
          aria-activedescendant={results.length ? rowId(current) : undefined}
          placeholder="Find a chat, project, or command…"
          maxLength={128}
          value={query}
          onChange={(event) => {
            entered.current = null;
            setQuery(event.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (composing(event.nativeEvent)) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (results.length)
                setActive(
                  (current + (event.key === "ArrowDown" ? 1 : -1) + results.length) %
                    results.length,
                );
            } else if (event.key === "Enter") {
              event.preventDefault();
              // What is seen runs. Before there is anything to see, the words say what is meant, and
              // without a word nothing is.
              const seen = !event.currentTarget.closest("[data-waits]") && results[current];
              if (seen) seen.run();
              else if (busy && query.trim()) entered.current = ask;
            }
          }}
        />
      </div>
      <section className="palette-scopes" data-glide="" aria-label="Search scope">
        {scopes.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={scope === value}
            onClick={() => {
              setScope(value);
              setActive(0);
              input.current?.focus();
            }}
          >
            {value}
          </button>
        ))}
        {scope === "All" || scope === "Chats" ? (
          <label>
            <input
              type="checkbox"
              checked={archived}
              onChange={(event) => setArchived(event.currentTarget.checked)}
            />
            Archived
          </label>
        ) : null}
      </section>
      {error ? (
        <p className="ui-error palette-notice" role="alert">
          {error}
        </p>
      ) : null}
      <div
        className="palette-results"
        data-glide=""
        id={listId}
        role="listbox"
        aria-label="Search results"
        aria-busy={busy}
      >
        {results.map((result, index) => {
          const Icon = { chat: MessageSquare, project: Folder, file: File, command: Terminal }[
            result.kind
          ];
          return (
            <div
              id={rowId(index)}
              key={result.id}
              role="option"
              aria-selected={index === current}
              tabIndex={-1}
              onMouseMove={() => setActive(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={result.run}
              onKeyDown={(event) => {
                if (event.key === "Enter") result.run();
              }}
            >
              <Icon size={16} />
              <span>
                <strong>{result.title}</strong>
                <small>{result.detail}</small>
              </span>
              {index === current ? <Keycap>↵</Keycap> : null}
            </div>
          );
        })}
      </div>
      {!results.length ? (
        <p className="palette-notice" role="status">
          {busy ? "Searching…" : "No matches. Try a different search."}
        </p>
      ) : null}
    </Modal>
  );
}
