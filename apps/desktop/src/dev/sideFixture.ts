import type { ConfigChoice, SideAsker, SideChat, SideChoice, SideExchange } from "../bindings";
import { checkClaim, type SideApi } from "../lib/sideChats";

const row = (value: string, name: string): ConfigChoice => ({
  value,
  name,
  description: null,
  group: null,
});

export function sideFixture(mode: string | null): SideApi {
  const ready = mode !== "none";
  const readers: SideAsker[] = [
    {
      agent_id: "codex",
      name: "Codex",
      models: [row("mini", "GPT Mini"), row("full", "GPT")],
      levels: {},
      speeds: { full: [row("standard", "Standard"), row("fast", "Fast")] },
      ready,
      reason: ready ? null : "Sign in to Codex from Agents in Settings.",
    },
    {
      agent_id: "claude",
      name: "Claude Code",
      models: [row("haiku", "Haiku"), row("sonnet", "Sonnet")],
      levels: {},
      speeds: {},
      ready,
      reason: ready ? null : "Sign in to Claude Code from Agents in Settings.",
    },
  ];
  for (const reader of readers)
    for (const model of reader.models)
      reader.levels[model.value] = [row("low", "Low"), row("high", "High")];
  let choice: SideChoice | null = ready
    ? { agent_id: "codex", model: "mini", effort: "low" }
    : null;
  let fail = mode === "fail";
  const chats = new Map<string, SideChat>();
  const history = new Map<string, SideExchange[]>();
  const stops = new Map<string, () => void>();
  return {
    list: async (about) => ({
      about,
      chats: Array.from(chats.values())
        .filter((chat) => chat.about === about)
        .sort((a, b) => b.updated_at - a.updated_at),
      askers: readers,
      choice,
    }),
    models: async (id) => {
      const reader = readers.find((r) => r.agent_id === id);
      if (!reader) throw new Error("No such agent.");
      return reader;
    },
    history: async (_, id) => history.get(id) ?? [],
    stop: async (about) => stops.get(about)?.(),
    ask: async (ask) => {
      const { about, question } = ask;
      const next = ask.choice ?? choice;
      if (!next) throw new Error("Sign in to an agent first.");
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, mode === "slow" ? 30000 : 500);
          stops.set(about, () => {
            clearTimeout(timer);
            reject(new Error("Stopped."));
          });
        });
        if (fail) {
          fail = false;
          throw new Error("The agent stopped before it answered.");
        }
        const id = ask.side_chat_id ?? crypto.randomUUID();
        const before = chats.get(id);
        choice = next;
        const answer = {
          side_chat_id: id,
          prompt_id: crypto.randomUUID(),
          agent_id: choice.agent_id,
          text: ask.check
            ? "**Done**\n\nThe search now matches names without checking the case.\n\n**Missing**\n\nThe last test was still running. I can’t confirm that it passed."
            : "It’s checking why a search for **Ghost** misses names written in lowercase. It changed how the two names are compared, and is testing the result now.",
        };
        chats.set(id, {
          chat_id: id,
          about,
          choice,
          title: before?.title ?? question.split("\n")[0] ?? checkClaim,
          created_at: before?.created_at ?? Date.now(),
          updated_at: Date.now(),
        });
        history.set(id, [...(history.get(id) ?? []), { answer, question }]);
        return answer;
      } finally {
        stops.delete(about);
      }
    },
  };
}
