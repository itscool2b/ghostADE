import { useEffect } from "react";
import type { PermissionDecision } from "../../bindings";
import { type AskedRow, asked } from "../../lib/chat/asked";
import type { RequestState } from "../../lib/chat/chatStore";
import { permissionResolutionLabel } from "../../lib/chat/present";
import type { PermissionItem } from "../../lib/chat/transcript";
import { useDisclosure } from "./DisclosureMemory";
import {
  longPlanBlob,
  type PlanApproval,
  PlanCard,
  planApproval,
  planFromStored,
} from "./PlanCard";

/** Handing an accepted plan to the chat's Build with (lib/roles.ts). */
export interface PlanBuild {
  /** The role as the button names it: "Codex · gpt-6-astra". */
  readonly label: string;
  readonly run: (requestId: string, approval: PlanApproval) => Promise<void>;
}

import { type BlobProps, EventDetails, Locations, ToolContentView } from "./ToolBlock";

/** One thing the request holds; a long text stands folded, and its button says how much there is. */
function InputRow({ row, id }: { readonly row: AskedRow; readonly id: string }) {
  const [open, setOpen] = useDisclosure(id, "input", false);
  return (
    <div>
      <dt>{row.key}</dt>
      <dd className="ui-mono">
        {row.more === null ? (
          row.text
        ) : (
          <>
            <div className="chat-asked-text" data-folded={!open}>
              {row.text}
            </div>
            <button
              type="button"
              className="chat-user-expand"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {open ? "Show less" : row.more}
            </button>
          </>
        )}
      </dd>
    </div>
  );
}

/** A decision as `data-test-decision` carries it: the chosen option's id, or `cancelled`. */
export function decisionMark(decision: PermissionDecision): string {
  return decision.type === "cancelled" ? "cancelled" : decision.option_id;
}

/**
 * The agent asks before it acts: title, input, content, one button per option, or Dismiss when
 * it offers none. Buttons disable while the answer is on its way; a resolved card says who closed
 * it (or the choice), and one the agent no longer waits for closes without a resolution.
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
  const plan = planApproval(ask, stored?.eof ? planFromStored(stored.text) : null);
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
  // What the title says is not said twice, but for the command: it is what will be run.
  const shown = rows.filter((row) => !row.said || row.key === "command");
  const closed = resolution !== null || request?.gone === true;
  const busy = request?.busy === true;
  return (
    <div
      className="chat-block"
      data-kind="permission"
      data-resolved={closed}
      data-testid="item"
      data-test-kind="permission"
      data-test-request-id={ask.request_id}
      data-test-resolved-by={resolution?.by ?? ""}
      data-test-decision={resolution === null ? "" : decisionMark(resolution.decision)}
      data-test-gone={String(request?.gone === true)}
    >
      <div className="chat-block-head">
        <span className="chat-block-title" data-testid="permission-title">
          {title.map(({ text, code }, at) =>
            // biome-ignore lint/suspicious/noArrayIndexKey: a title's parts are positional.
            code ? <code key={at}>{text}</code> : text,
          )}
        </span>
      </div>
      {shown.length > 0 ? (
        <dl className="chat-kv" data-testid="permission-input">
          {shown.map((row) => (
            <InputRow key={row.key} row={row} id={`permission:${ask.request_id}:in:${row.key}`} />
          ))}
        </dl>
      ) : null}
      {cut !== null ? (
        <p className="chat-resolution">
          Only the beginning is shown here, of {cut.toLocaleString()} bytes in all.
        </p>
      ) : null}
      <Locations locations={ask.locations} />
      {ask.content.map((content, index) => (
        <ToolContentView
          // biome-ignore lint/suspicious/noArrayIndexKey: a request's content is positional.
          key={index}
          asked
          content={content}
          disclosureKey={`permission:${ask.request_id}:${index}`}
          blobs={blobs}
          onLoadBlob={onLoadBlob}
        />
      ))}
      {ask.truncated ? (
        <EventDetails truncation={ask.truncated} blobs={blobs} onLoadBlob={onLoadBlob} />
      ) : null}
      {resolution !== null ? (
        <p className="chat-resolution" data-testid="permission-resolution">
          {permissionResolutionLabel(resolution, ask.options)}
        </p>
      ) : request?.gone ? (
        <p className="chat-resolution" data-testid="permission-resolution">
          This request is no longer waiting for an answer.
        </p>
      ) : (
        <div className="ui-row chat-answers">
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
              {option.label}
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
      )}
      {request?.error ? (
        <span role="alert" className="ui-error" data-testid="permission-error">
          {request.error}
        </span>
      ) : null}
    </div>
  );
}
