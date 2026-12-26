import { ChevronRight, Shield, ShieldCheck, ShieldX } from "lucide-react";
import { type ReactNode, useEffect, useMemo } from "react";
import type { PermissionDecision } from "../../bindings";
import { asked, repeated, seen } from "../../lib/chat/asked";
import type { RequestState } from "../../lib/chat/chatStore";
import { permissionResolutionLabel } from "../../lib/chat/present";
import { outcome, type PermissionItem } from "../../lib/chat/transcript";
import { AskedRows } from "./AskedRows";
import { longPlanBlob, type PlanApproval, PlanCard, planApproval, withStored } from "./PlanCard";
import { useReveal } from "./useReveal";

/** Handing an accepted plan to the chat's Build with (lib/roles.ts). */
export interface PlanBuild {
  /** The role as the button names it: "Codex · gpt-6-astra". */
  readonly label: string;
  readonly run: (requestId: string, approval: PlanApproval) => Promise<void>;
}

import { type BlobProps, EventDetails, Locations, ToolContentView } from "./ToolBlock";

/** A decision as `data-test-decision` carries it: the chosen option's id, or `cancelled`. */
export function decisionMark(decision: PermissionDecision): string {
  return decision.type === "cancelled" ? "cancelled" : decision.option_id;
}

const OUTCOME_ICON = { allowed: ShieldCheck, refused: ShieldX, closed: Shield } as const;

/**
 * A request that no longer waits, as one line among the steps around it: what became of it, then
 * what it was for. It opens to all that was asked.
 */
function Settled({
  id,
  as,
  words,
  title,
  children,
}: {
  readonly id: string;
  readonly as: keyof typeof OUTCOME_ICON;
  /** What became of it: the choice made, or who closed it. */
  readonly words: string;
  readonly title: ReactNode;
  /** What was asked; `null` where its title says all of it. */
  readonly children: ReactNode;
}) {
  const { details, summary, reveal } = useReveal(`permission:${id}`, "settled");
  const Icon = OUTCOME_ICON[as];
  const line = (
    <>
      <span className="chat-gutter">
        {children ? (
          <ChevronRight className="chat-disclosure" size={12} aria-hidden="true" />
        ) : null}
      </span>
      <Icon className="chat-settled-icon" size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="chat-settled-words" data-testid="permission-resolution">
        {words}
      </span>
      <span className="chat-settled-title" data-testid="permission-title">
        {title}
      </span>
    </>
  );
  if (!children)
    return (
      <div className="chat-tool-head chat-settled-head" data-static="">
        {line}
      </div>
    );
  return (
    <details {...details}>
      <summary
        className="chat-tool-head chat-settled-head"
        data-testid="permission-toggle"
        {...summary}
      >
        {line}
      </summary>
      <div className="chat-reveal" {...reveal}>
        <div className="chat-reveal-clip">
          <div className="chat-tool-well">
            <p className="chat-block-title">{title}</p>
            {children}
          </div>
        </div>
      </div>
    </details>
  );
}

/**
 * The agent asks before it acts: title, input, content, one button per option, or Dismiss when
 * it offers none. Buttons disable while the answer is on its way. Once it is answered, or the agent
 * no longer waits for it, it is one line that says so.
 */
export function PermissionCard({
  item,
  request,
  onRespond,
  blobs,
  onLoadBlob,
  agentId,
  agentName = "The agent",
  onAddToPlan,
  onAcceptPlanEdited,
  planNotes = false,
  planBuild,
}: {
  readonly item: PermissionItem;
  readonly request: RequestState | undefined;
  /** The option chosen; `null` dismisses the card (the agent hears `cancelled`). */
  readonly onRespond: (optionId: string | null) => void;
  /** Names the agent on a plan card. */
  readonly agentId?: string;
  readonly agentName?: string;
  /** A plan card's ways back: decline it with words the agent keeps planning with. */
  readonly onAddToPlan?: (
    requestId: string,
    declineOptionId: string,
    text: string,
  ) => Promise<void>;
  /** A plan card's Accept edited plan, where the agent takes an edited plan. */
  readonly onAcceptPlanEdited?: (
    requestId: string,
    acceptOptionId: string,
    plan: string,
  ) => Promise<void>;
  /** The agent reads a note with the declined plan itself, in the same turn. */
  readonly planNotes?: boolean;
  /** A plan card's Accept and build with: the chat's Build with takes the accepted plan. */
  readonly planBuild?: PlanBuild;
} & BlobProps) {
  const { request: ask, resolution } = item;
  // A long plan's text is stored apart from its event: it is read in before the card is drawn,
  // page by page, so the plan is never shown as a tool's cut-off input.
  const planBlob = longPlanBlob(ask);
  const stored = planBlob === null ? undefined : blobs.get(planBlob);
  const storedWaiting = planBlob !== null && !stored?.eof && !stored?.loading && !stored?.error;
  useEffect(() => {
    if (planBlob !== null && storedWaiting) onLoadBlob(planBlob);
  }, [planBlob, storedWaiting, onLoadBlob]);
  const whole = stored?.eof ? stored.text : null;
  const plan = useMemo(
    () => planApproval(whole === null ? ask : withStored(ask, whole)),
    [ask, whole],
  );
  if (plan === null && planBlob !== null && !stored?.eof && !stored?.error)
    return (
      <div
        className="chat-plan chat-plan-loading g-slow"
        data-kind="permission"
        data-testid="item"
        data-test-kind="permission"
        data-test-request-id={ask.request_id}
        aria-busy="true"
      >
        <p className="chat-resolution" data-testid="plan-loading">
          <span className="g-progress" aria-hidden="true" /> Loading the plan…
        </p>
      </div>
    );
  if (plan)
    return (
      <PlanCard
        item={item}
        approval={plan}
        request={request}
        agentId={agentId}
        agentName={agentName}
        onRespond={onRespond}
        onAddToPlan={
          onAddToPlan
            ? (declineOptionId, text) => onAddToPlan(ask.request_id, declineOptionId, text)
            : undefined
        }
        onAcceptEdited={
          onAcceptPlanEdited
            ? (acceptOptionId, edited) => onAcceptPlanEdited(ask.request_id, acceptOptionId, edited)
            : undefined
        }
        notesInline={planNotes}
        build={
          planBuild && resolution === null
            ? { label: planBuild.label, onBuild: () => planBuild.run(ask.request_id, plan) }
            : undefined
        }
      />
    );
  const { title, rows, cut } = asked(ask);
  // What the title says is not said twice, but for the command: it is what will be run. Nor is a
  // note that says a row again.
  const shown = rows.filter((row) => !row.said || row.key === "command");
  const again = repeated(ask);
  const closed = resolution !== null || request?.gone === true;
  const busy = request?.busy === true;
  const words = title.map(({ text, code }, at) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: a title's parts are positional.
    code ? <code key={at}>{text}</code> : text,
  );
  const marks = {
    "data-kind": "permission",
    "data-resolved": closed,
    "data-testid": "item",
    "data-test-kind": "permission",
    "data-test-request-id": ask.request_id,
    "data-test-resolved-by": resolution?.by ?? "",
    "data-test-decision": resolution === null ? "" : decisionMark(resolution.decision),
    "data-test-gone": String(request?.gone === true),
  };
  const held = (
    <>
      <AskedRows rows={shown} id={`permission:${ask.request_id}:in`} />
      {cut !== null ? (
        <p className="chat-resolution">
          Only the beginning is shown here, of {cut.toLocaleString()} bytes in all.
        </p>
      ) : null}
      <Locations locations={ask.locations} />
      {ask.content.map((content, index) =>
        again(content) ? null : (
          <ToolContentView
            // biome-ignore lint/suspicious/noArrayIndexKey: a request's content is positional.
            key={index}
            asked
            content={content}
            disclosureKey={`permission:${ask.request_id}:${index}`}
            blobs={blobs}
            onLoadBlob={onLoadBlob}
          />
        ),
      )}
      {ask.truncated ? (
        <EventDetails asked truncation={ask.truncated} blobs={blobs} onLoadBlob={onLoadBlob} />
      ) : null}
    </>
  );
  if (closed) {
    const more =
      shown.length > 0 ||
      cut !== null ||
      ask.truncated !== null ||
      ask.locations.length > 0 ||
      ask.content.some((content) => !again(content));
    return (
      <div className="chat-settled" {...marks}>
        <Settled
          id={ask.request_id}
          as={outcome(item)}
          words={
            resolution === null
              ? "This request is no longer waiting for an answer."
              : permissionResolutionLabel(resolution, ask.options)
          }
          title={words}
        >
          {more ? held : null}
        </Settled>
      </div>
    );
  }
  return (
    <div className="chat-block" {...marks}>
      <div className="chat-block-head">
        <span className="chat-block-title" data-testid="permission-title">
          {words}
        </span>
      </div>
      {held}
      <div className="ui-row chat-answers">
        {request?.error ? (
          <span role="alert" className="ui-error" data-testid="permission-error">
            {request.error}
          </span>
        ) : null}
        {ask.options.map((option) => (
          <button
            key={option.option_id}
            type="button"
            className={option.kind === "allow_once" ? "g-button g-button-primary" : "g-button"}
            data-testid="permission-option"
            data-test-option-id={option.option_id}
            data-test-option-kind={option.kind}
            disabled={busy}
            onClick={() => onRespond(option.option_id)}
          >
            {seen(option.label)}
          </button>
        ))}
        {ask.options.length === 0 ? (
          <button
            type="button"
            className="g-button"
            data-testid="permission-dismiss"
            disabled={busy}
            onClick={() => onRespond(null)}
          >
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  );
}
