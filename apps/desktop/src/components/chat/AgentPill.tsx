import { AgentMark } from "@ghost/ui/graphite";
import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { AgentEntry, AgentMaintenance } from "../../bindings";
import { authSignedIn } from "../../lib/agentAuth";
import { installsHere } from "../../lib/agentInstall";
import { agentLineup } from "../../lib/chat/agentLineup";
import type { Transport } from "../../lib/chat/transport";
import { agentVersion } from "../../lib/format";
import { agentGone } from "../../lib/moreAgents";
import type { TerminalTransport } from "../../lib/terminal";
import { AddedSignIn } from "../setup/AddedSignIn";
import { InstallAgent } from "../setup/InstallAgent";
import { TerminalSheet } from "../TerminalSheet";
import { focusPickerChoice, movePickerFocus } from "./PickerChoices";
import { closePopover, Popover } from "./Popover";

/**
 * The letter that jumps to an agent in the open menu, by the agent's id. Grok Build's id is
 * `grok` and oh-my-pi's is `omp`; this table named them by their brand until December 2026, so
 * G and M did nothing.
 */
export const AGENT_KEYS: Readonly<Record<string, string>> = {
  claude: "c",
  codex: "x",
  grok: "g",
  cursor: "u",
  pi: "p",
  omp: "m",
  opencode: "o",
  hermes: "h",
  antigravity: "a",
};

/** Where the chat's agent stands, as its pill shows it. New chat may have none yet. */
export type AgentPillState = "none" | "ready" | "signin" | "missing" | "broken" | "checking";

/**
 * The chat's agent as the pill reads it: not installed or unavailable by detection, signed out by
 * what the session said (it stopped on a sign-in), ready otherwise. Unknown agents read as ready:
 * the list may not have arrived yet, and a chat is never shown as broken on a guess.
 */
export function agentPillState(agent: AgentEntry | null, signedOut: boolean): AgentPillState {
  switch (agent?.availability.state) {
    case "missing":
      return "missing";
    case "broken":
      return "broken";
    case "checking":
      return "checking";
    default:
      return signedOut ? "signin" : "ready";
  }
}

/** The state in a few words, for the pill's name and tip. */
const STATE_WORDS: Readonly<Record<AgentPillState, string>> = {
  none: "none chosen",
  ready: "ready",
  signin: "needs sign-in",
  missing: "not installed",
  broken: "unavailable",
  checking: "looking for it",
};

/** Why another agent's row cannot be chosen, in two words. */
const ROW_STATE: Readonly<Record<string, string>> = {
  missing: "Not installed",
  broken: "Unavailable",
  checking: "Looking…",
};

/**
 * The chat's agent, its own pill beside the model (owner, December 2026): its mark and name, a
 * dot when it cannot answer yet, and a menu that says why with the way on (Sign in, Install) and
 * lists the agents this chat can switch to. Switching is the chat's own switch (ChatView's
 * `chooseAgent`): at once when nothing is under way, asked first otherwise. The same pill sits in
 * the Terminal view's bar, so a chat open in its agent's own interface switches there too, and in
 * New chat (`fresh`), where it chooses who answers.
 *
 * Keys: the menu opens on the chat's agent; up and down move, Home and End jump, a letter jumps
 * to its agent, Enter chooses, Escape closes and gives focus back to the pill.
 */
export function AgentPill({
  agentId,
  agentName,
  agent,
  agents,
  signedOut,
  onChoose,
  busy = false,
  fresh = null,
  transport,
  onSignedIn,
  onRefreshAgents,
  onOpenAgents,
  loginTransport,
}: {
  /** Null only in New chat, until one is chosen. */
  readonly agentId: string | null;
  readonly agentName: string;
  /** The chat's agent's entry, once the agents list has it. */
  readonly agent: AgentEntry | null;
  readonly agents: readonly AgentEntry[] | null;
  /** The session stopped on a sign-in. */
  readonly signedOut: boolean;
  /** Switches the chat's agent; without it the menu only says where the agent stands. */
  readonly onChoose?: (agentId: string) => void;
  /** A switch is under way: nothing else can be chosen until it ends. */
  readonly busy?: boolean;
  /** The chat is not made yet (New chat): the agents it can start with, and nothing is handed over. */
  readonly fresh?: { readonly agents: readonly AgentEntry[] } | null;
  readonly transport?: Pick<Transport, "agentMaintenance"> &
    Partial<Pick<Transport, "agentAuthStatus" | "moreAgents">>;
  /** The sign-in worked: the chat carries on (its queue, or a fresh start). */
  readonly onSignedIn?: () => void;
  /** Detects the agents again, after an installation. */
  readonly onRefreshAgents?: () => unknown;
  /** Opens Settings > Agents, for what cannot be done from here. */
  readonly onOpenAgents?: () => void;
  readonly loginTransport?: TerminalTransport;
}) {
  // One the person added and has removed: not here, and nothing to install from this menu.
  const gone = agentId !== null && agentGone(agents, agentId);
  const state = agentId === null ? "none" : gone ? "missing" : agentPillState(agent, signedOut);
  const panel = useRef<HTMLDivElement>(null);
  const [maintenance, setMaintenance] = useState<AgentMaintenance | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  // The installation's sheet stays until it is closed, whatever detection finds behind it.
  const [installing, setInstalling] = useState(false);
  // Whether Ghost can open the agent's own sign-in is asked only once it is needed.
  useEffect(() => {
    setMaintenance(null);
    if (state !== "signin" || !transport || agentId === null) return;
    let live = true;
    void transport.agentMaintenance(agentId).then(
      (value) => {
        if (live) setMaintenance(value);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [state, agentId, transport]);
  // An agent the person added signs in by the ways it named itself.
  const more = transport?.moreAgents;
  const ways = (more && agent?.added?.answer?.sign_in) || [];
  const canSignIn = maintenance?.login_available === true || ways.length > 0;
  const authStatus = transport?.agentAuthStatus?.bind(transport);
  const lineup = fresh?.agents ?? (agents?.length ? agentLineup(agents).products : []);
  const offered = onChoose
    ? [...(agent && !lineup.some((entry) => entry.id === agent.id) ? [agent] : []), ...lineup]
    : [];
  const installable = agent !== null && installsHere(agent);
  const sentence =
    fresh && (state === "none" || state === "ready")
      ? "Who answers in this chat. You can switch later."
      : state === "signin"
        ? canSignIn
          ? `${agentName} is signed out. Sign in and the chat carries on.`
          : `${agentName} is signed out. Sign in with its own command in a terminal, or from Agents.`
        : state === "missing"
          ? gone
            ? `${agentName} is not among your agents any more. Add it again on the Agents page, or switch.`
            : `${agentName} is not installed on this computer.`
          : state === "broken"
            ? agent?.availability.state === "broken"
              ? agent.availability.reason
              : `${agentName} cannot start here.`
            : state === "checking"
              ? `Looking for ${agentName} on this computer…`
              : offered.length > 1
                ? "Switching hands the chat to the other agent with a summary of what was said."
                : "No other agent is installed to switch to.";
  const jump = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey || !/^[a-z]$/i.test(event.key)) return;
    const row = event.currentTarget.querySelector<HTMLButtonElement>(
      `button[data-agent-key="${event.key.toLowerCase()}"]:not(:disabled)`,
    );
    if (row) {
      event.preventDefault();
      row.focus();
    }
  };
  return (
    <>
      <Popover
        label="Agent"
        // Named by its own words, so speech control finds it by the name it shows; the mark's
        // letters (an agent without a logo) stay out of the name.
        triggerLabel={null}
        tip={
          state === "none"
            ? agentName
            : state === "ready"
              ? `Agent: ${agentName}`
              : `${agentName}: ${STATE_WORDS[state]}`
        }
        className="chat-agent-pill"
        tour={fresh ? undefined : "chat-agent"}
        onOpenChange={(open) => {
          if (open) requestAnimationFrame(() => focusPickerChoice(panel.current ?? undefined));
          else setInstallError(null);
        }}
        trigger={
          <span className="chat-agent-pill-face" data-testid="agent-pill" data-state={state}>
            {agentId === null ? null : (
              <span aria-hidden="true" className="chat-agent-pill-mark">
                <AgentMark agent={agentId} size={14} />
              </span>
            )}
            <span className="chat-pill-agent">{agentName}</span>
            <span className="sr-only" data-testid="agent-pill-words">
              {`, ${STATE_WORDS[state]}. Agent`}
            </span>
            {state === "ready" || state === "none" ? null : (
              <span className="chat-agent-dot" data-state={state} aria-hidden="true" />
            )}
            <ChevronDown size={12} aria-hidden="true" />
          </span>
        }
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the letters jump between the rows inside; each row is its own button. */}
        <div ref={panel} className="chat-agent-menu" onKeyDown={jump}>
          <header className="chat-control-heading">
            <strong>Agent</strong>
            <p data-testid="agent-pill-state">{sentence}</p>
          </header>
          {state === "signin" && canSignIn ? (
            <div className="chat-agent-way">
              <button
                type="button"
                className="g-button g-button-outline g-button-28"
                data-testid="agent-pill-sign-in"
                onClick={(event) => {
                  closePopover(event.currentTarget, true);
                  setSigningIn(true);
                }}
              >
                Sign in
              </button>
            </div>
          ) : null}
          {(installing || (state === "missing" && installable)) &&
          onRefreshAgents &&
          agentId !== null ? (
            <div className="chat-agent-way">
              <InstallAgent
                agentId={agentId}
                agentName={agentName}
                availability={agent?.availability}
                onRefresh={onRefreshAgents}
                label="Install"
                ariaLabel={`Install ${agentName}`}
                className="g-button g-button-outline g-button-28"
                onError={(message) => {
                  setInstallError(message);
                  // A press in the sheet closed the menu, and this is where the reason shows.
                  panel.current?.closest("details")?.setAttribute("open", "");
                }}
                onSheet={(open) => {
                  setInstalling(open);
                  // As after Sign in: the menu is done, and the keyboard is on its pill.
                  if (!open && installError === null) closePopover(panel.current, true);
                }}
              />
            </div>
          ) : (state === "missing" || state === "broken" || (state === "signin" && !canSignIn)) &&
            onOpenAgents ? (
            <div className="chat-agent-way">
              <button
                type="button"
                className="g-button g-button-outline g-button-28"
                data-testid="agent-pill-agents"
                onClick={(event) => {
                  closePopover(event.currentTarget);
                  onOpenAgents();
                }}
              >
                {state === "missing" && !gone ? "Install from Agents" : "Open Agents"}
              </button>
            </div>
          ) : null}
          {installError ? (
            <p className="chat-agent-error ui-error" role="alert">
              {installError}
            </p>
          ) : null}
          {offered.length ? (
            <fieldset
              className="picker-choices chat-agent-list"
              data-glide=""
              aria-label="Agents"
              onKeyDown={movePickerFocus}
            >
              {offered.map((entry) => {
                const availability = entry.availability;
                const ready = availability.state === "ready";
                const detail =
                  availability.state === "ready"
                    ? availability.version === null
                      ? "Installed"
                      : agentVersion(entry.name, availability.version)
                    : (ROW_STATE[availability.state] ?? availability.state);
                const current = entry.id === agentId;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    aria-pressed={current}
                    data-testid="agent-pill-choice"
                    data-picker-value={entry.id}
                    data-agent-key={AGENT_KEYS[entry.id]}
                    // One still looked for can be chosen for a chat that is not made yet: it
                    // starts once the agent is found.
                    disabled={
                      busy || (!ready && !current && !(fresh && availability.state === "checking"))
                    }
                    onClick={(event) => {
                      closePopover(event.currentTarget, true);
                      if (!current) onChoose?.(entry.id);
                    }}
                  >
                    <AgentMark agent={entry.id} size={16} />
                    <span className="picker-choice-copy">
                      <strong>{entry.name}</strong>
                      <small>{detail}</small>
                    </span>
                    {current ? <Check size={14} aria-label="Selected" /> : null}
                  </button>
                );
              })}
            </fieldset>
          ) : null}
        </div>
      </Popover>
      {signingIn && agentId !== null && more && ways.length > 0 ? (
        <AddedSignIn
          agentId={agentId}
          agentName={agentName}
          ways={ways}
          api={more}
          onClose={(outcome) => {
            setSigningIn(false);
            if (outcome === "passed") onSignedIn?.();
          }}
        />
      ) : signingIn && agentId !== null ? (
        <TerminalSheet
          agentId={agentId}
          agentName={agentName}
          transport={loginTransport}
          // Sign in was the request: the sheet does not ask a second time.
          autoStart
          signedIn={
            maintenance?.auth_status && authStatus
              ? () => authSignedIn(authStatus(agentId))
              : undefined
          }
          onClose={(outcome) => {
            setSigningIn(false);
            if (outcome === "passed") onSignedIn?.();
          }}
        />
      ) : null}
    </>
  );
}
