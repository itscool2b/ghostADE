/**
 * New chat in the development harness: agents arrive the way detection reports them. The list is
 * looked for first, then Codex is still being checked, then it is found and settles in. The query
 * `agents=loading` holds the search and `agents=one` shows only the demo agent. Codex reports a
 * missing sign-in when its sign-in is checked. No process, network or native call runs.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentEntry,
  AgentInstallation,
  ComposerAttachment,
  ManagedWorktree,
} from "../bindings";
import { NewChat } from "../components/chat/NewChat";
import { NewChatDraft } from "../lib/chat/appStore";
import { shownWith } from "../lib/chat/newChatStart";
import { FakeTransport, lists } from "../lib/chat/testing";
import type { StagingTransport } from "../lib/composer";
import type { TerminalTransport } from "../lib/terminal";
import { worktreeRecoveryApi } from "../lib/worktreeRecovery";
import { FIXTURE_FOLDER, type NewChatScenario, newChatFixture } from "./newChatWorktreeFixture";
import { withPreviewContext } from "./previewContext";
import { SPEED_MODEL, speedCase } from "./speedFixture";

const mode = new URLSearchParams(location.search).get("agents");

/**
 * `&retained=<n>`: worktrees kept from n chats that are gone, as the profile's registry lists
 * them (no saved chat holds them); `&retained=broken` adds one whose creation stopped half way;
 * `&retained=never`: the list never arrives, and nothing may wait for it.
 */
function retainedRecords(): ManagedWorktree[] {
  const asked = new URLSearchParams(location.search).get("retained");
  if (asked === null) return [];
  const count = asked === "broken" ? 2 : Number(asked) || 0;
  const records: ManagedWorktree[] = Array.from({ length: count }, (_, index) => ({
    id: `kept-${index}`,
    chat_id: `deleted-chat-${index}`,
    source: FIXTURE_FOLDER,
    path: `C:\\Users\\me\\AppData\\Local\\si.auracode.desktop\\profiles\\local\\worktrees\\${(0x420476c6724f + index * 7919).toString(16)}`,
    branch: `ghost/${(0xebf0f061 + index * 977).toString(16)}`,
    base_commit: "abc",
    state: "ready",
    detail: null,
    recovery: null,
    created_at: 1_800_000_000_000 - index * 3_600_000,
  }));
  if (asked === "broken")
    records.push({
      ...(records[0] as ManagedWorktree),
      id: "broken",
      chat_id: "deleted-chat-broken",
      branch: "ghost/5c1e0b9d",
      state: "recovery_required",
      detail: "The chat could not be saved. Rollback retained changed files.",
      recovery: { type: "create" },
    });
  return records;
}

function installation(
  id: string,
  version: string,
  channel: AgentInstallation["channel"],
): AgentInstallation {
  return {
    agent_id: id,
    provider: id,
    host: { type: "native" },
    launch_path: `/usr/local/bin/${id}`,
    resolved_path: null,
    version,
    channel,
    verification: { state: "verified", version, scope: "Verified with Ghost" },
  };
}

function agents(base: AgentEntry, stage: number): readonly AgentEntry[] | null {
  if (mode === "one") return [base];
  if (mode === "loading" || stage === 0) return null;
  return [
    {
      ...base,
      availability: { state: "ready", version: "2.1.310", path: "/usr/local/bin/claude" },
      latest_release: { version: "2.1.312", source: "npm", checked_at: null, stale: false },
      installation: installation("claude", "2.1.310", {
        type: "npm",
        package: "@anthropic-ai/claude-code",
      }),
    },
    {
      ...base,
      id: "codex",
      name: "Codex",
      description: "Your installed Codex CLI",
      availability:
        stage === 1
          ? { state: "checking" }
          : { state: "ready", version: "0.170.0", path: "/opt/homebrew/bin/codex" },
      installation:
        stage === 1
          ? null
          : installation("codex", "0.170.0", { type: "homebrew", formula: "codex" }),
    },
    {
      ...base,
      id: "opencode",
      name: "OpenCode",
      description: "Your installed OpenCode CLI",
      availability: { state: "ready", version: "1.4.2", path: "/usr/local/bin/opencode" },
    },
    {
      ...base,
      id: "cursor",
      name: "Cursor",
      availability: { state: "missing", reason: "cursor-agent is not on your PATH." },
    },
    {
      ...base,
      id: "hermes",
      name: "Hermes",
      availability: { state: "broken", reason: "hermes --version exited with code 1." },
    },
  ];
}

export function NewChatPreview({
  base,
  onCreated,
  scenario = null,
  projectContext = false,
}: {
  readonly base: AgentEntry;
  readonly onCreated: () => void;
  /** A project folder already chosen, with Rust's worktree review imitated (newChatWorktreeFixture). */
  readonly scenario?: NewChatScenario | null;
  readonly projectContext?: boolean;
}) {
  const [stage, setStage] = useState(scenario ? 2 : 0);
  const [refreshing, setRefreshing] = useState(false);
  // Codex starts signed out; its synthetic sign-in waits at a prompt while the "browser" finishes.
  const signedIn = useRef(false);
  const loginTransport = useMemo<TerminalTransport>(() => {
    let prompted = false;
    return {
      reserve: async () => "fixture-sign-in",
      start: async (id) => {
        prompted = false;
        setTimeout(() => {
          signedIn.current = true;
        }, 1500);
        return id;
      },
      read: async () => {
        const first = !prompted;
        prompted = true;
        if (!first) await new Promise((done) => setTimeout(done, 200));
        return {
          bytes: first
            ? Array.from(
                new TextEncoder().encode(
                  "Opening your browser to sign in…\r\nPaste code here if prompted > ",
                ),
              )
            : [],
          done: false,
          exit_code: null,
          truncated: false,
        };
      },
      write: async () => {},
      resize: async () => {},
      close: async () => {},
    };
  }, []);
  useEffect(() => {
    if (mode !== null || scenario) return;
    const timers = [setTimeout(() => setStage(1), 900), setTimeout(() => setStage(2), 2400)];
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [scenario]);
  const draft = useMemo(
    () =>
      new NewChatDraft(
        new FakeTransport({
          pickFolder: async () => FIXTURE_FOLDER,
          newChatLists: async (id, _folder, choices, _wait, loose) => {
            const option = speedCase();
            const access = loose ? "legacy:auto_edit" : "legacy:full_auto";
            const offered = lists(1, {
              controls: {
                access: {
                  requested: access,
                  effective: access,
                  choices: [
                    {
                      value: "legacy:ask",
                      name: "Ask for approval",
                      description: null,
                      legacy_autonomy: "ask",
                    },
                    {
                      value: "legacy:auto_edit",
                      name: "Allow edits",
                      description: null,
                      legacy_autonomy: "auto_edit",
                    },
                    {
                      value: "legacy:full_auto",
                      name: "Full access",
                      description: null,
                      legacy_autonomy: "full_auto",
                    },
                  ],
                },
                workflow: {
                  effective: "execute",
                  choices: [
                    { value: "execute", name: "Execute", description: null, legacy_autonomy: null },
                    { value: "plan", name: "Plan", description: null, legacy_autonomy: null },
                  ],
                },
              },
              options: [
                {
                  id: "model",
                  name: "Model",
                  category: "model",
                  description: null,
                  pending: null,
                  kind: {
                    type: "select",
                    current: SPEED_MODEL,
                    choices: [
                      {
                        value: SPEED_MODEL,
                        name: id === "codex" ? "GPT-5.5 Codex" : "Opus 5.5",
                        description: null,
                        group: null,
                      },
                      { value: "small", name: "Small", description: null, group: null },
                    ],
                  },
                },
                {
                  id: "effort",
                  name: "Thinking",
                  category: "effort",
                  description: null,
                  pending: null,
                  kind: {
                    type: "select",
                    current: "medium",
                    choices: ["low", "medium", "high"].map((value) => ({
                      value,
                      name: value,
                      description: null,
                      group: null,
                    })),
                  },
                },
                ...(option && choices.options?.model?.value !== "small" ? [option] : []),
              ],
            });
            return { known: true, can_ask: false, lists: shownWith(offered, choices) };
          },
          agentMaintenance: async (id) => ({
            auth_status: true,
            login_available: id === "codex",
            update_unavailable: id === "claude" ? null : "Updates come from Homebrew.",
          }),
          agentAuthStatus: async (id) =>
            id === "codex" && !signedIn.current
              ? { state: "sign_in_required" }
              : { state: "credentials_present" },
        }),
        projectContext
          ? {
              projectId: "project-auracode",
              projectName: "auracode",
              folderId: "folder-auracode",
              defaultAgent: "claude",
            }
          : null,
      ),
    [projectContext],
  );
  const fixture = useMemo(() => (scenario ? newChatFixture(scenario) : null), [scenario]);
  // Keep previews independent of the native picker, filesystem and clipboard transport.
  const attachmentsApi = useMemo<StagingTransport>(() => {
    const files = new Map<string, ComposerAttachment>();
    const add = (name: string, bytes: number) => {
      const image = name.endsWith(".png");
      const file = {
        id: crypto.randomUUID(),
        name,
        bytes,
        image,
        mime: image ? "image/png" : "text/plain",
      };
      files.set(file.id, file);
      return file;
    };
    return {
      ...withPreviewContext(new FakeTransport()).composer,
      pick: async () => ["Screen.png", "Brief.docx"],
      import: async (_, name) => add(name, 2048),
      paste: async (_, bytes, name) => add(name ?? "Pasted image.png", bytes.length),
      text: async () => "Review the new screen.",
      finish: async (id, key) => {
        const file = files.get(key);
        files.delete(key);
        if (!file || !id) return null;
        fixture?.calls.push(`attach:${id}:${file.name}`);
        return file;
      },
      images: {
        list: async () => ({ images: [], annotations: [] }),
        preview: async () => {
          const canvas = document.createElement("canvas");
          canvas.width = 160;
          canvas.height = 100;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Canvas unavailable");
          context.fillStyle = "#dfe9ee";
          context.fillRect(0, 0, 160, 100);
          context.fillStyle = "#152e3a";
          context.fillRect(8, 8, 40, 84);
          context.fillStyle = "#ffffff";
          context.fillRect(54, 8, 98, 84);
          return {
            png_base64: canvas.toDataURL("image/png").split(",")[1] ?? "",
            width: 160,
            height: 100,
          };
        },
      },
    };
  }, [fixture]);
  const recoveryApi = useMemo(
    () => ({
      ...worktreeRecoveryApi,
      list:
        new URLSearchParams(location.search).get("retained") === "never"
          ? () => new Promise<ManagedWorktree[]>(() => {})
          : async () => retainedRecords(),
    }),
    [],
  );
  useEffect(() => {
    if (!fixture) return;
    Object.assign(window, { newChatFixture: { calls: () => [...fixture.calls] } });
    void fixture.workspace.refresh();
    draft.chooseAgent(base.id);
    if (!projectContext) void draft.chooseFolder();
  }, [fixture, draft, base.id, projectContext]);
  return (
    <NewChat
      attachmentsApi={attachmentsApi}
      agents={agents(base, stage)}
      refreshing={refreshing}
      draft={draft}
      onRefreshAgents={() => {
        setRefreshing(true);
        setTimeout(() => setRefreshing(false), 1200);
      }}
      onCreated={onCreated}
      workspace={fixture?.workspace}
      worktreeApi={fixture?.api}
      recoveryApi={recoveryApi}
      loginTransport={loginTransport}
    />
  );
}
