import { AgentMark } from "@ghost/ui/graphite";
import { ChevronDown, Plus, Search } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { AddingAgent, AgentEntry, MoreAgents as List, OfferedAgent } from "../../bindings";
import {
  byLine,
  FIRST_ROWS,
  inOrder,
  listDay,
  type MoreAgentsApi,
  type MoreAgentsState,
  matching,
  moreAgentsStore,
  stepShare,
  stepWords,
} from "../../lib/moreAgents";
import { Empty, Notice, Section, State } from "../settings/SettingsRow";
import { AddAgentDialog } from "./AddAgentDialog";
import { AddedSignIn } from "./AddedSignIn";
import { OwnAgentDialog } from "./OwnAgentDialog";
import "./more-agents.css";

/** The public list and what is on its way in, for a page that shows them. */
export function useMoreAgents(api: MoreAgentsApi): MoreAgentsState {
  const store = moreAgentsStore(api);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  // The list is read when a person opens the page it is on, and at no other time.
  useEffect(() => void store.read(), [store]);
  return state;
}

/**
 * "More agents": every other agent that speaks the Agent Client Protocol, from its public list, and
 * one's own command (docs/more-agents.md). A press adds one, after a sheet that says who made the
 * program and where it comes from; then it stands among the agents above.
 */
export function MoreAgents({
  api,
  agents,
  onOpen,
}: {
  readonly api: MoreAgentsApi;
  /** The person's agents: what one of them answered is said in the sheet that added it. */
  readonly agents: readonly AgentEntry[] | null;
  /** Opens an agent in the list above, in view. */
  readonly onOpen: (agentId: string) => void;
}) {
  const { list, error, refreshing, adding } = useMoreAgents(api);
  const store = moreAgentsStore(api);
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [sheet, setSheet] = useState<
    { of: "agent"; id: string } | { of: "own" } | { of: "sign-in"; id: string } | null
  >(null);
  const close = useCallback(() => setSheet(null), []);
  const own = () => setSheet({ of: "own" });
  const chosen =
    sheet?.of === "agent" ? (list?.agents.find((agent) => agent.id === sheet.id) ?? null) : null;
  const entry = (id: string) => agents?.find((agent) => agent.id === id) ?? null;
  const signIn = sheet?.of === "sign-in" ? entry(sheet.id) : null;
  return (
    <Section
      title="More agents"
      id="settings-more-agents"
      setting="More agents"
      note="Any other agent that speaks the Agent Client Protocol. Ghost keeps the ones you add in a folder of its own."
      action={
        <button
          type="button"
          className="g-button g-button-outline g-button-28"
          data-testid="own-agent-add"
          onClick={own}
        >
          <Plus size={14} aria-hidden="true" /> Add your own
        </button>
      }
    >
      <Offered
        list={list}
        error={error}
        refreshing={refreshing}
        adding={adding}
        query={query}
        all={all}
        onQuery={setQuery}
        onAll={setAll}
        onRead={() => void store.read(true)}
        onAdd={(id) => setSheet({ of: "agent", id })}
        onStop={(id) => void api.stopAdding(id).catch(() => {})}
        onOwn={own}
      />
      {chosen ? (
        <AddAgentDialog
          agent={chosen}
          entry={entry(chosen.id)}
          adding={adding.find((step) => step.id === chosen.id) ?? null}
          api={api}
          onRead={() => void store.read()}
          onSignIn={() => setSheet({ of: "sign-in", id: chosen.id })}
          onClose={close}
          onDone={() => {
            close();
            onOpen(chosen.id);
          }}
        />
      ) : null}
      {sheet?.of === "own" ? (
        <OwnAgentDialog
          api={api}
          onClose={close}
          onSaved={(id) => {
            close();
            onOpen(id);
          }}
        />
      ) : null}
      {signIn?.added ? (
        <AddedSignIn
          agentId={signIn.id}
          agentName={signIn.name}
          ways={signIn.added.answer?.sign_in ?? []}
          api={api}
          onClose={() => {
            close();
            onOpen(signIn.id);
          }}
        />
      ) : null}
    </Section>
  );
}

/** The list under its search field, in whatever state it is. */
export function Offered({
  list,
  error,
  refreshing,
  adding,
  query,
  all,
  onQuery,
  onAll,
  onRead,
  onAdd,
  onStop,
  onOwn,
}: {
  readonly list: List | null;
  readonly error: string | null;
  readonly refreshing: boolean;
  readonly adding: readonly AddingAgent[];
  readonly query: string;
  readonly all: boolean;
  readonly onQuery: (query: string) => void;
  readonly onAll: (all: boolean) => void;
  readonly onRead: () => void;
  readonly onAdd: (agentId: string) => void;
  readonly onStop: (agentId: string) => void;
  readonly onOwn: () => void;
}) {
  const again = (
    <button
      type="button"
      className="g-button g-button-outline g-button-28"
      disabled={refreshing}
      onClick={onRead}
    >
      {refreshing ? "Trying…" : "Try again"}
    </button>
  );
  if (list === null || list.agents.length === 0) {
    const why = error ?? list?.notice ?? null;
    if (why === null && list === null)
      return (
        <p className="g-section-note g-slow more-agents-wait" role="status">
          Reading the list of agents.
        </p>
      );
    return (
      <Empty title="The list did not load" action={again} testId="more-agents-none">
        {why ?? "The list came without an agent."} Your own agent can be added without it.
      </Empty>
    );
  }
  const ordered = inOrder(list.agents);
  const searching = query.trim() !== "";
  const found = searching ? matching(ordered, query) : ordered;
  const shown = searching || all ? found : found.slice(0, FIRST_ROWS);
  const old = error ?? list.notice;
  return (
    <>
      {old ? (
        <Notice tone="warning" role="status" action={again} testId="more-agents-old">
          {old}
          {list.read_at === null ? "" : ` This is the list of ${listDay(list.read_at)}.`}
        </Notice>
      ) : null}
      <div className="settings-search more-agents-search">
        <Search size={14} className="settings-search-icon" aria-hidden="true" />
        <input
          className="settings-search-input"
          type="search"
          aria-label="Search agents"
          placeholder={`Search ${list.agents.length} agents`}
          spellCheck={false}
          value={query}
          onChange={(event) => onQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !query) return;
            // It clears the search; the next Escape leaves the page.
            event.preventDefault();
            event.stopPropagation();
            onQuery("");
          }}
        />
      </div>
      <p className="sr-only" role="status">
        {searching ? `${found.length} of ${list.agents.length} agents match.` : ""}
      </p>
      {found.length === 0 ? (
        <Empty
          title={`No agent matches “${query.trim()}”`}
          testId="more-agents-no-match"
          action={
            <button type="button" className="g-button g-button-28" onClick={onOwn}>
              Add your own
            </button>
          }
        >
          If it speaks the Agent Client Protocol, its command is all Ghost needs.
        </Empty>
      ) : (
        <ul className="g-card settings-group more-agents-list" aria-label="More agents">
          {shown.map((agent) => (
            <OfferedRow
              key={agent.id}
              agent={agent}
              adding={adding.find((step) => step.id === agent.id) ?? null}
              onAdd={() => onAdd(agent.id)}
              onStop={() => onStop(agent.id)}
            />
          ))}
          {!searching && ordered.length > FIRST_ROWS ? (
            <li className="agent-list-more">
              <button type="button" aria-expanded={all} onClick={() => onAll(!all)}>
                {all ? "Show fewer" : `Show all ${ordered.length}`}
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </li>
          ) : null}
        </ul>
      )}
    </>
  );
}

/** One agent of the list: what it is, who made it, and Add or how far that is. */
function OfferedRow({
  agent,
  adding,
  onAdd,
  onStop,
}: {
  readonly agent: OfferedAgent;
  readonly adding: AddingAgent | null;
  readonly onAdd: () => void;
  readonly onStop: () => void;
}) {
  const step = adding?.step ?? null;
  const failed = step?.step === "failed" ? step.message : null;
  const by = byLine(agent);
  let control: ReactNode;
  let line = agent.description;
  if (failed !== null)
    control = (
      <span className="g-card-aside">
        <button
          type="button"
          className="g-button g-button-ghost g-button-28"
          aria-label={`Put away why ${agent.name} was not added`}
          onClick={onStop}
        >
          Dismiss
        </button>
        <AddButton name={agent.name} label="Try again" onAdd={onAdd} />
      </span>
    );
  else if (step !== null)
    control = (
      <span className="g-card-aside">
        <span className="more-agent-step">{stepWords(step)}</span>
        <button
          type="button"
          className="g-button g-button-outline g-button-28"
          aria-label={`Stop adding ${agent.name}`}
          onClick={onStop}
        >
          Stop
        </button>
      </span>
    );
  else if (agent.offer.state === "added") control = <State tone="green">Added</State>;
  else if (agent.offer.state === "closed") line = agent.offer.reason;
  else control = <AddButton name={agent.name} label="Add" onAdd={onAdd} />;
  return (
    <li
      className="g-card-row more-agent"
      data-agent={agent.id}
      data-offer={agent.offer.state}
      data-testid="offered-agent"
    >
      <div className="g-card-text">
        <span className="more-agent-mark" aria-hidden="true">
          <AgentMark agent={agent.id} size={32} />
        </span>
        <div>
          <span className="more-agent-name">
            <strong className="g-card-name">{agent.name}</strong>
            {by ? <span className="more-agent-by">{by}</span> : null}
          </span>
          <span className="g-card-line more-agent-line" title={line}>
            {line}
          </span>
        </div>
      </div>
      {control}
      {step !== null && failed === null ? (
        <Progress step={step} label={`Adding ${agent.name}`} />
      ) : null}
      {failed !== null ? (
        <p className="g-card-span ui-error more-agent-failed" role="alert">
          {failed}
        </p>
      ) : null}
    </li>
  );
}

function AddButton({
  name,
  label,
  onAdd,
}: {
  readonly name: string;
  readonly label: string;
  readonly onAdd: () => void;
}) {
  return (
    <button
      type="button"
      className="g-button g-button-outline g-button-28"
      aria-label={label === "Add" ? `Add ${name}` : `${label}: ${name}`}
      onClick={onAdd}
    >
      {label}
    </button>
  );
}

/** How much of an agent has arrived, on a line across the row or the sheet it is said in. */
export function Progress({
  step,
  label,
}: {
  readonly step: AddingAgent["step"];
  readonly label: string;
}) {
  const share = stepShare(step);
  return (
    <progress
      className="g-meter g-card-span"
      aria-label={label}
      aria-valuetext={stepWords(step)}
      max={1}
      {...(share === null ? {} : { value: share })}
      style={{ "--g-meter": share ?? 0 } as CSSProperties}
    />
  );
}
