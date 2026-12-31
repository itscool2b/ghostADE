/** A link uses the same Run tab as the person. No command or terminal id crosses the event. */
import { emit, listen } from "@tauri-apps/api/event";
import type { TerminalPanels } from "./terminalPanel";
import type { WorktreeRunApi } from "./worktreeRun";

type RunRequest = {
  profile: string;
  chat: string;
  action: "status" | "start" | "stop";
  reply: string;
  expires: number;
};
type Reply = "running" | "starting" | "stopped" | "already_running" | "unavailable";

function status(panels: TerminalPanels, id: string | null): Reply {
  const state = id && panels.getSnapshot().tabs.get(id)?.status.state;
  switch (state) {
    case "running":
    case "starting":
      return state;
    case "failed":
      return "unavailable";
    default:
      return "stopped";
  }
}

function started(panels: TerminalPanels, id: string): Promise<Reply> {
  return new Promise((resolve) => {
    const finish = (reply: Reply) => {
      clearTimeout(timeout);
      stop();
      resolve(reply);
    };
    const stop = panels.subscribe(() => {
      const observed = status(panels, id);
      if (observed !== "starting") finish(observed);
    });
    const timeout = setTimeout(() => finish(status(panels, id)), 16_000);
    const observed = status(panels, id);
    if (observed !== "starting") finish(observed);
  });
}

export async function botRun(
  panels: TerminalPanels,
  api: WorktreeRunApi,
  { chat, action }: Pick<RunRequest, "chat" | "action">,
  available: () => boolean,
): Promise<Reply> {
  if (!available()) return "unavailable";
  const current = panels.runningTab(chat);
  if (action === "status") return status(panels, current);
  if (action === "stop") {
    if (current) await panels.closeTab(current);
    return "stopped";
  }
  if (action !== "start") return "unavailable";
  if (current) return "already_running";
  const run = await api.info(chat);
  if (!run?.command || !available()) return "unavailable";
  if (panels.runningTab(chat)) return "already_running";
  // Loading xterm or reserving its slot can outlast the request. Check again
  // immediately before issuing the native launch, even for a background tab.
  const terminal = api.terminal(chat);
  panels.runTab(
    chat,
    {
      ...terminal,
      start: async (id, agent, size) => {
        if (!available()) throw new Error("The Run request expired. Ask again.");
        return terminal.start(id, agent, size);
      },
    },
    run.folder,
    `http://localhost:${run.port}`,
  );
  const tab = panels.runningTab(chat);
  if (!tab) return "unavailable";
  try {
    await panels.runtime(tab)?.startDetached?.();
    if (!available() && !panels.getSnapshot().tabs.get(tab)?.started) {
      await panels.closeTab(tab);
      return "unavailable";
    }
    return started(panels, tab);
  } catch {
    await panels.closeTab(tab);
    return "unavailable";
  }
}

export function followRunRequests(panels: TerminalPanels, api: WorktreeRunApi, profile: string) {
  let live = true;
  const off = listen<RunRequest>("ghost-run-request", ({ payload }) => {
    if (!live || payload.profile !== profile || !/^ghost-run-[a-f0-9-]{36}$/.test(payload.reply))
      return;
    const available = () => live && Date.now() <= payload.expires;
    void botRun(panels, api, payload, available)
      .catch(() => "unavailable")
      .then((result) => emit(payload.reply, result))
      .catch(() => {});
  }).catch(() => undefined);
  return () => {
    live = false;
    void off.then((stop) => stop?.());
  };
}
