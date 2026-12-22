import { useEffect, useState } from "react";
import type { ConfigChoice } from "../bindings";
import { onAgentsChanged } from "./agentChanges";
import type { RoleCatalog } from "./roles";

/** A CLI update or a chat reporting a new list can arrive while the menu is open. Keep
 * focus through a refresh and ignore earlier replies, even for the same agent. */
export function useCatalogChoices(
  read: RoleCatalog["models"] | RoleCatalog["thinking"],
  agentId: string | null,
  model?: string | null,
): readonly ConfigChoice[] {
  const [choices, setChoices] = useState<readonly ConfigChoice[]>([]);
  useEffect(() => {
    setChoices([]);
    if (!agentId) return;
    let request = 0;
    const refresh = () => {
      const id = ++request;
      read(agentId, model ?? null).then(
        (value) => {
          if (id === request) setChoices(value);
        },
        () => {
          if (id === request) setChoices([]);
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

export function useModelChoices(
  catalog: RoleCatalog,
  agentId: string | null,
  model: string | null,
) {
  const models = useCatalogChoices(catalog.models, agentId);
  const levels = useCatalogChoices(catalog.thinking, agentId, model);
  return { models, levels };
}
