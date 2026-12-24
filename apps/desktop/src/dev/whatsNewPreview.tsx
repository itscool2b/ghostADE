/**
 * What's new over a preview (`&whats-new=<case>`, on any `?preview=`), from the changelog this
 * build carries and an invented record of what was seen. Nothing is read from or written to a data
 * folder: `document.body.dataset.whatsNewCalls` lists what the card asked to record.
 *
 * - `update` (the default): an update from 0.16.1 that brought the three newest changes.
 * - `one`: an update that brought one change.
 * - `skipped`: several versions skipped in one go, more changes than the card lists.
 * - `first`: an update from a version before the card, which kept no record.
 * - `none`: nothing new since the record, so no card.
 * - `look`: the update that brought Ghost's look; `&palette=claude` wears another theme, which
 *   the card then offers it to, and `&save=fails` has the save fail.
 * - `moved`: the same, for a profile the update took off Gruvbox, the default before.
 */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { SetupSnapshot, ThemePreference, WhatsNewStatus } from "../bindings";
import { WhatsNewCard } from "../components/whatsNew/WhatsNew";
import { getAppearancePreference, setLook } from "../lib/appearance";
import type { SetupApi } from "../lib/setup";
import { loadWhatsNew, markSeen, NEW_LOOK, type WhatsNew, type WhatsNewApi } from "../lib/whatsNew";
import built from "../lib/whatsNewData";

const CURRENT = "0.17.0";

/** What the record says for `kind`: everything but the newest `fresh` changes, or none. */
function status(kind: string): WhatsNewStatus {
  if (kind === "first") return { current: CURRENT, seen: null, moved_from: null };
  const look = kind === "look" || kind === "moved";
  const fresh = { one: 1, skipped: 20, none: 0 }[kind] ?? 3;
  const newest = new Set(built.changes.slice(0, fresh).map((change) => change.pull));
  return {
    current: look ? NEW_LOOK : CURRENT,
    seen: {
      version: look ? "0.29.2" : kind === "skipped" ? "0.12.0" : "0.16.1",
      changes: built.known.filter((pull) => !newest.has(pull)),
    },
    moved_from: kind === "moved" ? "gruvbox" : null,
  };
}

/** Preferences that keep a theme for as long as the page is open, and wear it. */
function preferences(called: (what: string) => void): Pick<SetupApi, "snapshot" | "apply"> {
  let revision = 0;
  const fails = new URLSearchParams(location.search).get("save") === "fails";
  const snapshot = async () => ({ preferences: { revision } }) as SetupSnapshot;
  return {
    snapshot,
    apply: async (_revision, action) => {
      if (fails) throw new Error("The preview was asked to fail.");
      const { value: theme } = action as { readonly value: ThemePreference };
      revision += 1;
      called(`theme:${theme}`);
      void setLook(getAppearancePreference(), theme);
      return snapshot();
    },
  };
}

export function mountWhatsNewPreview(kind: string): void {
  const calls: string[] = [];
  const called = (what: string) => {
    calls.push(what);
    document.body.dataset.whatsNewCalls = calls.join(",");
  };
  const api: WhatsNewApi = {
    status: async () => status(kind),
    seen: async (changes) => {
      called(`seen:${changes.length}`);
      return null;
    },
  };
  const setup = preferences(called);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  void loadWhatsNew(true, api).then((found) => {
    document.body.dataset.whatsNewLoaded = found ? "card" : "none";
    if (found)
      root.render(<Host found={found} api={api} setup={setup} onTour={() => called("tour")} />);
  });
}

function Host({
  found,
  api,
  setup,
  onTour,
}: {
  readonly found: WhatsNew;
  readonly api: WhatsNewApi;
  readonly setup: Pick<SetupApi, "snapshot" | "apply">;
  readonly onTour: () => void;
}) {
  const [open, setOpen] = useState(true);
  const close = () => {
    setOpen(false);
    void markSeen(api);
  };
  return open ? (
    <WhatsNewCard
      found={found}
      setup={setup}
      onClose={close}
      onTour={() => {
        close();
        onTour();
      }}
    />
  ) : null;
}
