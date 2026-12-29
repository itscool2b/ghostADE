import { AGENT_BRAND_IDS, type AgentBrandId } from "@ghost/ui";
import { agentLogo, LogoSymbol, logoSide } from "@ghost/ui/graphite";

/** A tile whose size follows the type it stands in, one em wide. */
export function AgentTile({ agent }: { agent: AgentBrandId }) {
  const side = `${logoSide(100)}%`;
  return (
    <span className="g-agent-mark agent-tile" data-agent={agent} data-state="idle" data-logo="">
      <svg
        className="g-agent-mark-logo"
        width={side}
        height={side}
        aria-hidden="true"
        focusable="false"
      >
        <use href={`#${symbolId(agent)}`} />
      </svg>
    </span>
  );
}

/** Every agent Ghost runs, in brand order. */
export const AGENTS: readonly AgentBrandId[] = AGENT_BRAND_IDS.filter((id) => id !== "generic");

const symbolId = (agent: string) => `agent-logo-${agent}`;

/** A bare mark beside the agent name, on the site's white ground. */
export function AgentSymbol({ id }: { id: AgentBrandId }) {
  return (
    <svg
      className="agent-symbol"
      data-brand={id}
      width="24"
      height="24"
      aria-hidden="true"
      focusable="false"
    >
      <use href={`#${symbolId(id)}`} />
    </svg>
  );
}

/**
 * Each agent's own mark, defined once for the whole page. The home page shows the marks dozens of
 * times; drawing every copy inline made the HTML four times heavier (one mark is 50 KB of paths).
 */
export function AgentSprite() {
  return (
    <svg className="sprite" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        {AGENTS.map((agent) => {
          const logo = agentLogo(agent);
          return logo ? <LogoSymbol key={agent} logo={logo} id={symbolId(agent)} /> : null;
        })}
      </defs>
    </svg>
  );
}

/**
 * An agent's tile, as the desktop's AgentMark draws it at rest, pointing at the sprite. Decorative:
 * the agent's name always sits beside it.
 */
export function SpriteMark({ agent, size = 24 }: { agent: AgentBrandId; size?: number }) {
  const side = logoSide(size);
  return (
    <span
      className="g-agent-mark"
      data-agent={agent}
      data-state="idle"
      data-logo=""
      aria-hidden="true"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: `${Math.max(3, Math.round(size * 0.22))}px`,
      }}
    >
      <svg
        className="g-agent-mark-logo"
        width={side}
        height={side}
        aria-hidden="true"
        focusable="false"
      >
        <use href={`#${symbolId(agent)}`} />
      </svg>
    </span>
  );
}
