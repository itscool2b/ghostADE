import { createContext, useContext, useSyncExternalStore } from "react";
import type { Home, HomeState } from "./home";
import type { Push, PushState } from "./push";

/** What the page has round the computer it shows: itself as an app, and its notifications. */
export interface Around {
  readonly home: Home;
  readonly push: Push;
  /** Asks whether to pair with the computer a link names, in place of what is on screen. */
  readonly pair: (link: string) => void;
}

export const AroundPage = createContext<Around | null>(null);

export function useAround(): Around {
  const around = useContext(AroundPage);
  if (!around) throw new Error("Nothing is round the page");
  return around;
}

export function useHome(): readonly [state: HomeState, home: Home] {
  const { home } = useAround();
  return [useSyncExternalStore(home.subscribe, home.getState, home.getState), home];
}

export function usePush(): readonly [state: PushState, push: Push] {
  const { push } = useAround();
  return [useSyncExternalStore(push.subscribe, push.getState, push.getState), push];
}
