import type { AgentBrandId } from "@ghost/ui";

/**
 * The plan each agent signs in with, by the name its maker sells it under. Where each maker says so
 * is in docs/design/checkpoint-2026-12-22-site.md.
 */
export const PLANS: readonly { agent: AgentBrandId; name: string }[] = [
  { agent: "claude-code", name: "Claude" },
  { agent: "codex", name: "ChatGPT" },
  { agent: "cursor", name: "Cursor" },
  { agent: "grok", name: "SuperGrok" },
  { agent: "antigravity", name: "Google AI" },
  { agent: "opencode", name: "OpenCode Go" },
];
