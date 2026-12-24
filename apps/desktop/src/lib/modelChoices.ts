import { useEffect, useState } from "react";
import type { ConfigChoice } from "../bindings";
import { onAgentsChanged } from "./agentChanges";
import type { RoleCatalog } from "./roles";

const NONE: readonly ConfigChoice[] = [];

/** A CLI update or a chat reporting a new list can arrive while the menu is open. Keep
 * focus through a refresh and ignore earlier replies, even for the same agent. `null` until the
 * catalog has answered for this agent and model. */
function useCatalog(
  read: RoleCatalog["models"] | RoleCatalog["thinking"],
  agentId: string | null,
  model?: string | null,
): readonly ConfigChoice[] | null {
  const [choices, setChoices] = useState<readonly ConfigChoice[] | null>(agentId ? null : NONE);
  useEffect(() => {
    setChoices(agentId ? null : NONE);
    if (!agentId) return;
    let request = 0;
    const refresh = () => {
      const id = ++request;
      read(agentId, model ?? null).then(
        (value) => {
          if (id === request) setChoices(value);
        },
        () => {
          if (id === request) setChoices(NONE);
        },
      );
    };
    const stop = onAgentsChanged(refresh);
    refresh();
    return () => {
      request++;
      stop();
    };
  }, [read, agentId, model]);
  return choices;
}

/** What a catalog lists for an agent, or for one of its models; nothing until it has answered. */
export function useCatalogChoices(
  read: RoleCatalog["models"] | RoleCatalog["thinking"],
  agentId: string | null,
  model?: string | null,
): readonly ConfigChoice[] {
  return useCatalog(read, agentId, model) ?? NONE;
}

/** An agent's models and one model's thinking levels, and whether each list has been answered. */
export function useModelChoices(
  catalog: RoleCatalog,
  agentId: string | null,
  model: string | null,
) {
  const models = useCatalog(catalog.models, agentId);
  const levels = useCatalog(catalog.thinking, agentId, model);
  return {
    models: models ?? NONE,
    levels: levels ?? NONE,
    modelsKnown: models !== null,
    levelsKnown: levels !== null,
  };
}
