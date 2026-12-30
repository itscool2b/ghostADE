import { setMotionPreference } from "@ghost/ui";
import {
  type AgentEntry,
  type ConfigChoice,
  commands,
  type DetectedEditors,
  type GeneralPreferences,
  type SetupAction,
  type SetupSnapshot,
} from "../bindings";
import { applySetupAppearance } from "./appearance";
import { applyStepsPreference } from "./chat/stepsPreference";
import { DEFAULT_FACTORY } from "./factory";
import { agentsList, settle } from "./ipc";

export interface SetupApi {
  readonly snapshot: () => Promise<SetupSnapshot>;
  readonly apply: (revision: number, action: SetupAction) => Promise<SetupSnapshot>;
  /**
   * What was last read or saved in this window: a page starts from it and reads again, so its
   * switches do not move by themselves a moment after it opens.
   */
  readonly last?: () => SetupSnapshot | null;
}

let last: SetupSnapshot | null = null;

function wear(snapshot: SetupSnapshot): SetupSnapshot {
  last = snapshot;
  void applySetupAppearance(snapshot.preferences);
  applyStepsPreference(snapshot.preferences);
  return snapshot;
}

export const setupApi: SetupApi = {
  snapshot: async () => {
    const snapshot = await settle(commands.setupSnapshot());
    // Nothing has been saved since: what the window shows may be a choice on its way to the disk.
    if (last?.preferences.revision === snapshot.preferences.revision) return snapshot;
    return wear(snapshot);
  },
  apply: async (revision, action) => wear(await settle(commands.setupApply(revision, action))),
  last: () => last,
};
export { setMotionPreference };

/** What is saved, as far as this window knows: what a page has read, or what another has since. */
export function newest(
  api: Pick<SetupApi, "last">,
  known: SetupSnapshot | null,
): SetupSnapshot | null {
  const seen = api.last?.() ?? null;
  if (!known || !seen) return known ?? seen;
  return seen.preferences.revision > known.preferences.revision ? seen : known;
}

/**
 * Saves one change over what is saved now. Preferences are saved against a revision, and each page
 * that changes one knows only its own, so this takes the newest the window has seen. A save that
 * another change overtook (a setting flipped in the same moment) reads again and tries once more; one
 * that fails with nothing saved in between has failed.
 *
 * `known` is what the page has read. `again` hears what was read again before the second try: a page
 * that shows a choice ahead of its save puts it back over that.
 */
export async function saveChange(
  api: Pick<SetupApi, "snapshot" | "apply" | "last">,
  action: SetupAction,
  known: SetupSnapshot | null = null,
  again: (now: SetupSnapshot) => void = () => {},
): Promise<SetupSnapshot> {
  const { revision } = (newest(api, known) ?? (await api.snapshot())).preferences;
  try {
    return await api.apply(revision, action);
  } catch (failure) {
    const now = await api.snapshot().catch(() => null);
    if (!now || now.preferences.revision === revision) throw failure;
    again(now);
    return api.apply(now.preferences.revision, action);
  }
}

/**
 * What Settings' General page lists: the detected agents, the models one has reported, and the
 * thinking levels a model offered (`null`: the model the agent starts on).
 */
export const generalApi = {
  agents: (): Promise<AgentEntry[]> => agentsList(),
  models: (agentId: string): Promise<ConfigChoice[]> => settle(commands.agentModels(agentId)),
  thinking: (agentId: string, model: string | null): Promise<ConfigChoice[]> =>
    settle(commands.agentThinkingLevels(agentId, model)),
  speeds: (agentId: string, model: string | null) => settle(commands.agentSpeeds(agentId, model)),
  /** The installed editors, for Settings > Chats > Open files in. */
  editors: (): Promise<DetectedEditors> => settle(commands.editorsDetected()),
};
export type GeneralApi = typeof generalApi;

/**
 * Which agent a fresh New chat selects from Settings' default: `"wait"` while detection has not
 * said whether that agent can run, the agent once it can, and `null` when there is no default,
 * the person already chose, or the agent cannot run here (New chat then waits for a choice).
 */
export function preselectAgent(
  defaultAgent: string | null,
  agents: readonly AgentEntry[] | null,
  chosen: string | null,
): string | "wait" | null {
  if (defaultAgent === null || chosen !== null) return null;
  const agent = agents?.find((entry) => entry.id === defaultAgent);
  if (agents === null || agent?.availability.state === "checking") return "wait";
  return agent?.availability.state === "ready" ? defaultAgent : null;
}

/**
 * Rust's defaults: full auto, background services on, automatic checkpoints off, Git-ignored
 * instruction files copied into new worktree chats, agents editing project memory directly, and the
 * Browser plugin on with saved sign-ins, and the Mobile plugin on.
 */
export const DEFAULT_GENERAL: GeneralPreferences = {
  default_agent: null,
  default_model: null,
  default_effort: null,
  default_speed: null,
  quick_shortcut: null,
  default_autonomy: "full_auto",
  default_autonomy_chosen: false,
  loose_chats_folder: null,
  automatic_checkpoints: false,
  extensions: false,
  auto_archive_days: 10,
  auto_delete_days: 0,
  notifications: true,
  sounds: false,
  keep_awake: true,
  close_to_tray: true,
  copy_instructions_to_worktrees: true,
  agent_memory_writes: true,
  keep_steps_open: false,
  editor: null,
  browser: true,
  browser_passwords: true,
  mobile: true,
  game: true,
  terminal: true,
  terminal_opens: true,
  automatic_updates: true,
  coordinated_projects: false,
  continue_on_another_account: false,
  wait_for_limit_reset: false,
  factory: DEFAULT_FACTORY,
  speech_voice: null,
};
