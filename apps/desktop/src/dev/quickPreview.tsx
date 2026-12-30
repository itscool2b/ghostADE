import { createRoot } from "react-dom/client";
import type { AgentEntry, QuickRequest } from "../bindings";
import { QuickWindow } from "../components/quick/QuickWindow";
import { AppStore, NewChatDraft } from "../lib/chat/appStore";
import { shownWith } from "../lib/chat/newChatStart";
import { FakeTransport, lists } from "../lib/chat/testing";
import { withPreviewContext } from "./previewContext";
import { SPEED_MODEL, speedCase } from "./speedFixture";

export function mountQuickPreview(container: HTMLElement) {
  const args = new URLSearchParams(location.search);
  const mock: AgentEntry = {
    id: "claude",
    name: "Claude Code",
    description: "",
    availability: { state: "ready", version: "2.1.310", path: "Fixture" },
    launch: "claude",
    needs_download: false,
    last_verified: "2026-10-26",
    installation: null,
    latest_release: null,
  };
  const api = withPreviewContext(
    new FakeTransport({
      agentsList: async () => [mock, { ...mock, id: "codex", name: "Codex" }],
      newChatLists: async (_agent, _folder, choices) => {
        const speed = speedCase();
        const model = {
          id: "model",
          name: "Model",
          category: "model" as const,
          description: null,
          pending: null,
          kind: {
            type: "select" as const,
            current: SPEED_MODEL,
            choices: [
              { value: SPEED_MODEL, name: "Opus 5.5", group: null, description: null },
              { value: "small", name: "Small", group: null, description: null },
            ],
          },
        };
        return {
          known: true,
          can_ask: false,
          lists: shownWith(lists(1, { options: [model, ...(speed ? [speed] : [])] }), choices),
        };
      },
    }),
  );
  const app = new AppStore(api);
  app.start();
  const requests: QuickRequest[] = [];
  const sample = () => {
    const canvas = document.createElement("canvas");
    canvas.width = 360;
    canvas.height = 160;
    const draw = canvas.getContext("2d");
    if (draw) {
      draw.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--g-chosen");
      draw.fillRect(0, 0, 360, 160);
      draw.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--g-fg-1");
      draw.fillText("The selected part goes into your message.", 12, 42);
    }
    return canvas.toDataURL("image/png");
  };
  const calls = { requests, opened: 0, hidden: 0, wake: () => {} };
  Object.assign(window, { quickFixture: calls });
  createRoot(container).render(
    <QuickWindow
      app={app}
      draft={new NewChatDraft(api)}
      stage={{
        ...api.composer,
        paste: async (_, bytes, name) => ({
          id: "picture",
          name: name ?? "Example",
          mime: "image/png",
          bytes: bytes.length,
          image: true,
        }),
        finish: async () => null,
        images: {
          list: async () => ({ images: [], annotations: [] }),
          preview: async () => ({
            png_base64: sample().split(",")[1] ?? "",
            width: 360,
            height: 160,
          }),
        },
      }}
      api={{
        load: async () => ({
          profile: "quick-demo",
          defaultAgent: "claude",
          places: [{ id: "website", name: "Website", agent: "codex" }],
        }),
        shown: async (wake) => {
          calls.wake = wake;
          return () => {};
        },
        ready: async () => {},
        hide: async () => {
          calls.hidden++;
        },
        open: async () => {
          calls.opened++;
        },
        capture: async () => {
          if (args.has("denied")) throw new Error("Screen recording was refused.");
          return sample();
        },
        submit: async (request) => {
          requests.push(request);
          if (args.has("blocked")) throw new Error("The folder is busy.");
        },
      }}
    />,
  );
}
