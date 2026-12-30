import { ArrowUp, Eye, Plus, Reply, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  AgentEntry,
  SideAsk,
  SideAsker,
  SideChats,
  SideChoice,
  SideExchange,
} from "../../bindings";
import { composing } from "../../lib/composing";
import type { DictationApi } from "../../lib/dictation";
import { errorMessage } from "../../lib/errors";
import { fitTextarea } from "../../lib/fitTextarea";
import { checkClaim, quoteSide, type SideApi, sideLists, sideOption } from "../../lib/sideChats";
import { Answer } from "../Markdown";
import { RowMenu } from "../RowMenu";
import { AgentPill } from "./AgentPill";
import { CopyAction } from "./CopyAction";
import { DictationBar, DictationButton, useDictation } from "./Dictation";
import { Pickers } from "./Pickers";
import "./side-chat.css";

const starters = ["What is it doing?", "Why did it do that?", checkClaim];
const icon = "g-button g-button-ghost g-button-icon g-button-28";
const plain = "g-button g-button-ghost g-button-28";

/** Each draft lives as long as this ChatView, including while a tool takes the pane. */
export interface SideDrafts {
  open?: string | null;
  readonly drafts: Map<string, string>;
}

export function SideChatPanel({
  about,
  api,
  drafts,
  narrow,
  active,
  agents,
  dictationApi,
  onClose,
  onAdd,
}: {
  readonly about: string;
  readonly api: SideApi;
  readonly drafts: SideDrafts;
  readonly narrow: boolean;
  readonly active: boolean;
  readonly agents: readonly AgentEntry[] | null;
  readonly dictationApi?: DictationApi;
  readonly onClose: () => void;
  readonly onAdd: (text: string) => boolean;
}) {
  const [list, setList] = useState<SideChats | null>(null);
  const [reload, setReload] = useState(0);
  const [choice, choose] = useState<SideChoice | null>(null);
  const [reader, setReader] = useState<SideAsker | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [history, setHistory] = useState<SideExchange[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<SideAsk | null>(null);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState<SideAsk | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const running = useRef(false);
  const alive = useRef(true);
  const generation = useRef(0);
  const dictation = useDictation({ api: dictationApi, input, text, setText, away: !active });
  const busy = pending !== null || loading || !!dictation?.open;
  const agent = choice?.agent_id;
  const current =
    reader?.agent_id === agent ? reader : list?.askers.find((a) => a.agent_id === agent);
  const available =
    agents?.filter((a) => list?.askers.some((asker) => asker.agent_id === a.id && asker.ready)) ??
    [];
  const ready = !!current?.ready && !!choice && !loading;
  const focus = () => requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
      if (running.current) void api.stop(about).catch(() => {});
    };
  }, [about, api]);

  useEffect(() => {
    void reload;
    const request = ++generation.current;
    setLoading(true);
    setError(null);
    setRetry(null);
    void (async () => {
      try {
        const data = await api.list(about);
        if (generation.current !== request) return;
        const chat =
          drafts.open === undefined
            ? data.chats[0]
            : data.chats.find((c) => c.chat_id === drafts.open);
        const prior = chat ? await api.history(about, chat.chat_id) : [];
        if (generation.current !== request) return;
        const key = chat?.chat_id ?? null;
        drafts.open = key;
        setList(data);
        setHistory(prior);
        setId(key);
        setText(drafts.drafts.get(key ?? "") ?? "");
        choose(chat?.choice ?? data.choice);
      } catch (e) {
        if (generation.current === request) {
          setList(null);
          setError(errorMessage(e));
        }
      } finally {
        if (generation.current === request) setLoading(false);
      }
    })();
  }, [reload, about, api, drafts]);

  useEffect(() => {
    if (!agent || !list?.askers.some((a) => a.agent_id === agent && a.ready)) return;
    let ignore = false;
    void api.models(agent).then(
      (result) => {
        if (!ignore) setReader(result);
      },
      () => {
        /* Keep the last known choices. */
      },
    );
    return () => {
      ignore = true;
    };
  }, [agent, api, list]);

  useLayoutEffect(() => {
    if (loading || !list) return;
    if (text) drafts.drafts.set(id ?? "", text);
    else drafts.drafts.delete(id ?? "");
    if (input.current) fitTextarea(input.current, 48, 160, () => 0);
  }, [text, id, drafts, loading, list]);

  useLayoutEffect(() => {
    if (active && ready) input.current?.focus({ preventScroll: true });
  }, [active, ready]);
  const last = history.at(-1)?.answer.prompt_id;
  useLayoutEffect(() => {
    void last;
    void pending;
    void error;
    if (active) end.current?.scrollIntoView({ block: "end" });
  }, [last, pending, error, active]);

  function open(key: string | null) {
    drafts.open = key;
    setReload((n) => n + 1);
  }

  async function ask(request: SideAsk) {
    if (!ready || busy || running.current || !request.question.trim()) return;
    running.current = true;
    setPending(request);
    setRetry(null);
    setStopped(false);
    setError(null);
    if (request.question === text.trim()) setText("");
    try {
      const answer = await api.ask(request);
      if (!alive.current) return;
      const key = answer.side_chat_id;
      drafts.open = key;
      drafts.drafts.delete(id ?? "");
      setId(key);
      setHistory((items) => [...items, { question: request.question, answer }]);
      const chosen = request.choice;
      if (chosen) {
        const now = Date.now();
        setList(
          (data) =>
            data && {
              ...data,
              choice: chosen,
              chats: [
                {
                  ...(data.chats.find((c) => c.chat_id === key) ?? {
                    created_at: now,
                    about,
                    chat_id: key,
                    title: request.question.split("\n")[0]?.slice(0, 100) ?? null,
                  }),
                  updated_at: now,
                  choice: chosen,
                },
                ...data.chats.filter((c) => c.chat_id !== key),
              ],
            },
        );
      }
    } catch (e) {
      if (!alive.current) return;
      setText((draft) => draft || request.question);
      setError(errorMessage(e));
      setRetry(request);
    } finally {
      running.current = false;
      if (alive.current) {
        setPending(null);
        focus();
      }
    }
  }

  function send(question: string) {
    const value = question.trim();
    void ask({
      about,
      side_chat_id: id,
      question: value,
      choice,
      check: value === checkClaim ? { turn_id: null } : null,
    });
  }

  function stop() {
    setStopped(true);
    void api.stop(about).catch((e) => {
      setError(errorMessage(e));
      setStopped(false);
    });
  }

  const actions =
    list?.chats.map((chat) => ({
      label: chat.title || "Side chat",
      disabled: id === chat.chat_id,
      onSelect: () => open(chat.chat_id),
    })) ?? [];
  return (
    <aside
      className="ui-pane side-chat-panel"
      aria-label="Side chat"
      data-full={narrow ? "" : undefined}
      data-testid="side-chat"
      onDrop={(event) => {
        if (event.dataTransfer.files.length) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <header className="ui-pane-head">
        <h2 className="ui-pane-title">Side chat</h2>
        <div className="ui-pane-head-end">
          {actions.length ? (
            <RowMenu
              label="Side chat history"
              items={actions}
              disabled={busy}
              testId="side-history"
            />
          ) : null}
          <button
            type="button"
            className={icon}
            aria-label="New side chat"
            title="New side chat"
            disabled={busy || !id}
            onClick={() => open(null)}
          >
            <Plus size={16} />
          </button>
          <button
            type="button"
            className={icon}
            aria-label="Close side chat"
            title="Close side chat"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
      </header>
      <div className="side-chat-history">
        {loading ? (
          <p role="status">Opening side chat…</p>
        ) : list ? (
          <>
            {!history.length && !pending && ready ? (
              <div className="side-chat-starters">
                <p>Ask about this chat or its files while the agent works.</p>
                {starters.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className={plain}
                    disabled={busy}
                    onClick={() => send(q)}
                  >
                    {q}
                  </button>
                ))}
              </div>
            ) : null}
            {history.map(({ question, answer }) => (
              <article key={answer.prompt_id} className="side-chat-exchange">
                <p className="side-chat-question">{question}</p>
                <div className="task-panel-prose">
                  <Answer text={answer.text} />
                </div>
                <div className="side-chat-actions">
                  <button
                    type="button"
                    className={plain}
                    onClick={() => {
                      if (!onAdd(quoteSide(answer.text)))
                        setError("The chat’s message box isn’t ready. Try again in a moment.");
                    }}
                  >
                    <Reply size={14} />
                    Add to chat
                  </button>
                  <CopyAction text={answer.text} label="Copy side answer" />
                </div>
              </article>
            ))}
            {pending ? (
              <>
                <p className="side-chat-question">{pending.question}</p>
                <p role="status">{stopped ? "Stopping…" : "Reading the chat…"}</p>
              </>
            ) : null}
            {!ready ? (
              <div className="side-chat-starters">
                <p>
                  {current?.reason ??
                    list.askers.find((r) => r.reason)?.reason ??
                    "Choose a signed-in agent that can answer without editing files."}
                </p>
                {list.askers
                  .filter((a) => a.ready)
                  .map((a) => (
                    <button
                      key={a.agent_id}
                      type="button"
                      className={plain}
                      onClick={() => choose({ agent_id: a.agent_id })}
                    >
                      {a.name}
                    </button>
                  ))}
                <button type="button" className={plain} onClick={() => setReload((n) => n + 1)}>
                  Check again
                </button>
              </div>
            ) : null}
          </>
        ) : null}
        {error ? (
          <div className="side-chat-notice" role="alert">
            <p>{error}</p>
            {retry || !list ? (
              <button
                type="button"
                className={plain}
                disabled={busy}
                onClick={() => (retry ? void ask({ ...retry, choice }) : setReload((n) => n + 1))}
              >
                Try again
              </button>
            ) : null}
          </div>
        ) : null}
        <div ref={end} />
      </div>
      <footer className="side-chat-footer">
        <p className="side-chat-lock">
          <Eye size={14} />
          Can read, cannot change anything.
        </p>
        <div className="chat-composer">
          <div className="chat-composer-field">
            <textarea
              ref={input}
              className="g-textarea"
              rows={1}
              value={text}
              data-testid="side-input"
              placeholder="Ask about this chat"
              aria-label="Ask about this chat"
              disabled={!ready}
              onChange={(event) => {
                dictation?.interrupt();
                setText(event.currentTarget.value);
                setError(null);
                setRetry(null);
              }}
              onKeyDown={(event) => {
                if (composing(event.nativeEvent)) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  if (dictation?.open) dictation.interrupt();
                  else onClose();
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (dictation?.open) dictation.finish();
                  else send(text);
                }
              }}
            />
          </div>
          {dictation?.open ? (
            <DictationBar dictation={dictation} />
          ) : (
            <div className="chat-composer-controls">
              {ready && choice && current ? (
                <Pickers
                  compact
                  fresh={{ asking: false }}
                  lists={sideLists(current, choice)}
                  autonomy="ask"
                  status="ready"
                  error={null}
                  onSetAutonomy={() => {}}
                  modelNote="The model reads the conversation for each question at its own rate."
                  scope={`side:${choice.agent_id}`}
                  onSetOption={(key, next) => choose(sideOption(choice, key, next))}
                  agentControl={
                    <AgentPill
                      agentId={choice.agent_id}
                      agentName={current.name}
                      agent={available.find((a) => a.id === agent) ?? null}
                      agents={available}
                      signedOut={false}
                      onChoose={(agent_id) => choose({ agent_id })}
                      fresh={{ agents: available }}
                    />
                  }
                />
              ) : null}
              <div className="chat-composer-actions">
                {dictation ? (
                  <DictationButton dictation={dictation} disabled={!ready || !!pending} />
                ) : null}
                {pending ? (
                  <button
                    type="button"
                    className="g-button g-button-icon chat-send"
                    disabled={stopped}
                    aria-label="Stop side question"
                    onClick={stop}
                  >
                    <Square size={14} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="g-button g-button-accent g-button-icon chat-send"
                    disabled={!ready || !text.trim()}
                    aria-label="Ask side question"
                    onClick={() => send(text)}
                  >
                    <ArrowUp size={16} />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </footer>
    </aside>
  );
}
