import { ChevronRight, CircleAlert, CircleSlash, CircleStop, Image } from "lucide-react";
import { diagnosticText, failureReason } from "../../lib/chat/stepText";
import { imageToolTitle, isImageTool } from "../../lib/chat/toolViews";
import { groupResult, toolsSummary } from "../../lib/chat/toolWords";
import type { RenderedItem } from "../../lib/chat/transcript";
import { type Reads, steady } from "../../lib/steady";
import { TOOL_ICON, ToolPhraseText, toolTooltip } from "./ToolBlock";

type RenderedTool = Extract<RenderedItem, { kind: "tool" }>;

interface GroupProps {
  readonly tools: readonly RenderedTool[];
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly agentName: string;
  readonly byline: boolean;
}

/** The list is gathered anew with every piece of its turn; the calls in it stay the same. */
const CALLS: Reads<GroupProps> = { tools: (tools) => tools };

/** The kinds a stretch's header shows as icons, at most. */
const KINDS_SHOWN = 2;

/**
 * The header of a stretch of work: every call the agent made between two pieces of its text or
 * reasoning, one or many, behind one disclosure. Its kinds lead it as their icons, a few at most,
 * in the order they first ran. One call reads as its own line ("Searched for useState"); more read
 * as one sentence of counts ("Read 3 files and searched for 2 patterns"), in the progressive with
 * a sheen passing over it while any still runs (owner, 19 November 2026). Opened, the calls
 * follow as separate virtual rows on a spine, even for a thousand-call run; a single call shows
 * its output directly. What failed, was declined or stopped shows at the end; otherwise the end
 * speaks only to screen readers.
 */
export const ToolGroup = steady(function ToolGroup({
  tools,
  expanded,
  onToggle,
  agentName,
  byline,
}: GroupProps) {
  const single = tools.length === 1 ? tools[0] : undefined;
  const result = groupResult(tools);
  const failed = tools.findLast((tool) => tool.display === "failed");
  const reason = failed && !expanded ? failureReason(failed) : null;
  const running = tools.some(
    (tool) => tool.display === "pending" || tool.display === "in_progress",
  );
  const kinds = [...new Set(tools.map((tool) => tool.toolKind))].slice(0, KINDS_SHOWN);
  return (
    <div className="chat-tool-group" data-single={single ? "" : undefined}>
      {byline ? <span className="sr-only">{agentName}</span> : null}
      <button
        type="button"
        className="chat-tool-group-toggle"
        data-tour="tool-results"
        aria-expanded={expanded}
        onClick={onToggle}
        title={single ? toolTooltip(single) : undefined}
        data-testid="tool-group"
        data-test-count={tools.length}
      >
        <span className="chat-gutter">
          <ChevronRight className="chat-disclosure" size={12} aria-hidden="true" />
        </span>
        <span className="chat-tool-group-kinds" aria-hidden="true">
          {kinds.map((kind) => {
            const Icon = single && isImageTool(single) ? Image : TOOL_ICON[kind];
            return <Icon key={kind} size={14} strokeWidth={1.5} />;
          })}
        </span>
        {single ? (
          <ToolPhraseText
            title={diagnosticText(imageToolTitle(single))}
            kind={single.toolKind}
            display={single.display}
            sheen={running}
          />
        ) : (
          <span className="chat-tool-group-summary" data-sheen={running ? "" : undefined}>
            {toolsSummary(tools)}
          </span>
        )}
        <span className="chat-tool-group-result" data-tone={result.tone}>
          {reason ? <span className="chat-tool-reason">{reason}</span> : null}
          {result.tone === "failed" ? (
            <CircleAlert size={14} aria-hidden="true" />
          ) : result.tone === "declined" ? (
            <CircleSlash size={14} aria-hidden="true" />
          ) : result.tone === "stopped" ? (
            <CircleStop size={14} aria-hidden="true" />
          ) : null}
          {result.text}
        </span>
      </button>
    </div>
  );
}, CALLS);
