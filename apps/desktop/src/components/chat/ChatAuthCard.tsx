import { useEffect, useState } from "react";
import type { AuthPrompt } from "../../bindings";
import { authSignedIn } from "../../lib/agentAuth";
import type { Transport } from "../../lib/chat/transport";
import type { TerminalTransport } from "../../lib/terminal";
import { AddedSignIn } from "../setup/AddedSignIn";
import { type SheetOutcome, TerminalSheet } from "../TerminalSheet";
import { AuthCard } from "./AuthCard";

/**
 * The chat's "sign in again": Sign in opens the agent's own sign-in, and when that worked the chat
 * carries on by itself. Nobody is asked to press Retry after signing in (owner, 1 December 2026:
 * after being signed out "the UI isnt intuitive of what i should do"). A driver-supplied command
 * is display-only: Rust independently chooses the verified login. An agent the person added signs
 * in by the ways it names itself.
 */
export function ChatAuthCard({
  auth,
  agentId,
  agentName,
  added = false,
  transport,
  onRetry,
  loginTransport,
}: {
  readonly auth: AuthPrompt;
  readonly agentId: string;
  readonly agentName: string;
  /** The person added this agent. */
  readonly added?: boolean;
  readonly transport: Pick<Transport, "agentMaintenance"> &
    Partial<Pick<Transport, "agentAuthStatus" | "moreAgents">>;
  readonly onRetry: () => void;
  readonly loginTransport?: TerminalTransport;
}) {
  const [supported, setSupported] = useState(false);
  // Whether the agent has a status command: with one the sheet notices the sign-in by itself.
  const [checkable, setCheckable] = useState(false);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  useEffect(() => {
    let current = true;
    setSupported(false);
    setCheckable(false);
    setOpen(false);
    setNotice(null);
    setResuming(false);
    void transport.agentMaintenance(agentId).then(
      (value) => {
        if (!current) return;
        setSupported(value.login_available);
        setCheckable(value.auth_status);
      },
      () => {
        if (current)
          setNotice("Ghost cannot open this agent's sign-in here. Use the command below instead.");
      },
    );
    return () => {
      current = false;
    };
  }, [agentId, transport]);
  // A sign-in prompt that comes back after carrying on is a new one: its buttons work again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Keyed on the prompt itself.
  useEffect(() => {
    setResuming(false);
  }, [auth]);
  // Carrying on that changes nothing (the agent could not even be started) must not leave the
  // card with nothing to press.
  useEffect(() => {
    if (!resuming) return;
    const timer = setTimeout(() => setResuming(false), 8000);
    return () => clearTimeout(timer);
  }, [resuming]);
  const status = transport.agentAuthStatus;
  const more = transport.moreAgents;
  const ways = added && more ? (auth.methods ?? []) : [];
  const resume = () => {
    setResuming(true);
    setNotice(null);
    onRetry();
  };
  const closed = (outcome?: SheetOutcome) => {
    setOpen(false);
    // Signed in, or a sign-in that ended cleanly where nothing can check it: carry on.
    // A rejected retry brings this card back, which says more than a guess would.
    if (outcome === "passed") resume();
    else if (outcome === "failed")
      setNotice("The sign-in did not finish. Choose Sign in to try again.");
  };
  return (
    <>
      <AuthCard
        auth={auth}
        onRetry={onRetry}
        onSignIn={
          supported || ways.length > 0
            ? () => {
                setNotice(null);
                setOpen(true);
              }
            : undefined
        }
        busy={resuming}
      />
      {notice ? (
        <p className="conversation-notice" role="status">
          {notice}
        </p>
      ) : null}
      {open && more && ways.length > 0 ? (
        <AddedSignIn
          agentId={agentId}
          agentName={agentName}
          ways={ways}
          api={more}
          onClose={closed}
        />
      ) : supported && open ? (
        <TerminalSheet
          agentId={agentId}
          agentName={agentName}
          transport={loginTransport}
          // Sign in was the request: the sheet does not ask a second time.
          autoStart
          signedIn={checkable && status ? () => authSignedIn(status(agentId)) : undefined}
          onClose={closed}
        />
      ) : null}
    </>
  );
}
