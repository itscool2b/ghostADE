/**
 * Development-only fixture of the first minute whole (`?preview=first-run`): the real setup and, as in
 * the app, the real window it opens, where the ghost flies on from where setup left it and offers the
 * tour. Both halves are the previews of their own (setupPreview.tsx, tourPreview.tsx) and take their
 * flags: `&nochats` is a profile without a chat, as a first launch is. `&toured` has nothing to
 * offer, so the ghost goes home by itself.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { InstallApiContext } from "../lib/setup-actions/api";
import { installFixture } from "./installFixture";
import { SetupWindow } from "./setupPreview";

export async function mountFirstRunPreview(container: HTMLElement): Promise<void> {
  // The window offers the tour by itself, and as setup's end does: its fixture reads its address.
  const params = new URLSearchParams(location.search);
  if (!params.has("toured")) params.set("offer", "");
  params.set("arrive", "");
  history.replaceState(null, "", `?${params}`);
  const { prepareTourPreview, TourWindow } = await import("./tourPreview");
  prepareTourPreview();
  createRoot(container).render(
    <StrictMode>
      <InstallApiContext.Provider value={installFixture()}>
        <SetupWindow next={<TourWindow />} />
      </InstallApiContext.Provider>
    </StrictMode>,
  );
}
