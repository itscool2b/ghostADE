/**
 * The page of pull requests and issues over an empty pane (`?preview=pulls`), with a button that
 * opens it as the sidebar's does (`&closed` starts closed). `&case=` names what GitHub answers and
 * `&linear=` what Linear does (pullsFixture.ts); `&tab=issues` opens the second tab. Nothing is asked
 * over the net. `window.pullsFixture` says what the page asked for and what it handed on, and moves a
 * chat (`scripts/check-pulls.mjs`).
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { useDashboardButton } from "../components/dashboard/useDashboardButton";
import { PullsPage } from "../components/pulls/PullsPage";
import type { AppStore } from "../lib/chat/appStore";
import type { PickStart } from "../lib/pulls";
import type { WorkspaceStore } from "../lib/workspace";
import { late } from "./late";
import { type PullsFixture, pullsFixture } from "./pullsFixture";

declare global {
  interface Window {
    pullsFixture?: {
      readonly calls: PullsFixture["calls"];
      readonly listening: () => number;
      /** What a press handed on: the chat that was opened, or what New chat begins with. */
      readonly handed: () => readonly (string | PickStart)[];
      readonly work: (chatId: string, working: boolean) => void;
    };
  }
}

export function mountPullsPreview(container: HTMLElement): void {
  const params = new URLSearchParams(location.search);
  const fixture = pullsFixture(params.get("case"), params.get("linear"));
  const handed: (string | PickStart)[] = [];
  const listeners = new Set<() => void>();
  let state = { chats: [] as { id: string; status: string; needs_attention: boolean }[] };
  const app = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
  } as unknown as AppStore;
  const organization = {
    data: {
      projects: [
        { id: "shop", name: "storefront", color: null, folders: [] },
        { id: "docs", name: "handbook", color: null, folders: [] },
      ],
      chats: [],
    },
    error: null,
    cached: false,
    pending: 0,
  };
  const workspace = {
    subscribe: () => () => {},
    getSnapshot: () => organization,
  } as unknown as WorkspaceStore;
  window.pullsFixture = {
    calls: fixture.calls,
    listening: () => fixture.count.listening,
    handed: () => [...handed],
    work: (id, working) => {
      fixture.work(id, working);
      state = { chats: [{ id, status: working ? "running" : "ready", needs_attention: false }] };
      for (const listener of listeners) listener();
    },
  };
  container.style.height = "100vh";
  createRoot(container).render(
    <StrictMode>
      <Pane
        app={app}
        workspace={workspace}
        api={late(fixture.api)}
        initialTab={params.get("tab") === "issues" ? "issues" : "pulls"}
        closed={params.has("closed")}
        hand={(what) => handed.push(what)}
      />
    </StrictMode>,
  );
}

function Pane({
  closed,
  hand,
  ...page
}: Pick<Parameters<typeof PullsPage>[0], "app" | "workspace" | "api" | "initialTab"> & {
  readonly closed: boolean;
  readonly hand: (what: string | PickStart) => void;
}) {
  const [open, setOpen] = useState(!closed);
  // The sidebar's button takes focus back the same way (ChatList.tsx).
  const button = useDashboardButton(open);
  return (
    <div className="pane-shell g-root">
      <main
        style={{
          flex: 1,
          padding: "var(--g-space-24)",
          borderRadius: "var(--ui-pane-radius)",
          background: "var(--ui-pane-fill)",
        }}
      >
        <button
          ref={button}
          type="button"
          className="g-button g-button-ghost g-button-28"
          data-testid="pulls-button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          Pull requests
        </button>
      </main>
      {open ? (
        <PullsPage {...page} onClose={() => setOpen(false)} onOpenChat={hand} onStart={hand} />
      ) : null}
    </div>
  );
}
