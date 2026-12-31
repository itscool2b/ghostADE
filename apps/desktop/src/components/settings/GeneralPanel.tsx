import { AgentMark } from "@ghost/ui/graphite";
import { useEffect, useState, useSyncExternalStore } from "react";
import type {
  AgentEntry,
  AppearancePreference,
  AppInfo,
  Autonomy,
  ConfigChoice,
  DetectedEditors,
  ProjectEditor,
  ProjectSummary,
} from "../../bindings";
import { DEFAULT_TEXT_SIZE } from "../../lib/appearance";
import { AUTONOMIES, autonomyLabel, levelName } from "../../lib/chat/present";
import { chatImports } from "../../lib/chatImport";
import { chatInterfaces } from "../../lib/chatInterface";
import { useResolvedAppearance } from "../../lib/hooks";
import { useModelChoices, useSpeedChoices } from "../../lib/modelChoices";
import { editorName } from "../../lib/projectTools";
import { DEFAULT_GENERAL, type GeneralApi } from "../../lib/setup";
import { playNotice } from "../../lib/sounds";
import { speedLine } from "../../lib/speed";
import { Modal } from "../chat/Modal";
import { ImportDialog } from "../import/ImportDialog";
import { ChecksSetting } from "../project/ProjectChecks";
import { PromptLibrary } from "../prompts/PromptLibrary";
import { QuickSettings } from "../quick/QuickSettings";
import { Select } from "../Select";
import { useWhole } from "../whole";
import { AppearanceModes } from "./AppearanceModes";
import { LoosePlaceRow } from "./LoosePlace";
import type { Preferences } from "./preferences";
import { Card, Notice, Row, Section, Switch } from "./SettingsRow";

/** Whether the person has added an agent Ghost does not know itself (docs/more-agents.md). */
const addsAgents = (agents: readonly AgentEntry[] | null) =>
  agents?.some((agent) => agent.added != null) ?? false;

const LEVEL_DETAIL: Readonly<Record<Autonomy, string>> = {
  full_auto: "Agents work without asking, within their own rules.",
  auto_edit: "Each agent applies it within its own rules and asks for the rest.",
  ask: "Agents check with you before they act.",
};

/**
 * One line under Autonomy for the level chosen. Until one is, a chat without a folder starts on
 * another (startingAccess in lib/looseChats.ts), which the line says.
 */
export function autonomyDetail(autonomy: Autonomy, chosen = true, added = false): string {
  const detail = chosen
    ? LEVEL_DETAIL[autonomy]
    : `${LEVEL_DETAIL[autonomy]} Chats without a folder start on ${autonomyLabel(
        "auto_edit",
      )} until you choose a level here.`;
  return added && autonomy !== "ask" ? `${detail} An agent you added starts at Ask.` : detail;
}

/**
 * The agents Settings offers as the default: those that can run here, and the saved one even when
 * it is not found now, so the choice never silently changes.
 */
export function defaultAgentChoices(
  agents: readonly AgentEntry[],
  saved: string | null,
): { id: string; name: string }[] {
  const usable = agents
    .filter((agent) => agent.availability.state === "ready" || agent.id === saved)
    .map((agent) => ({
      id: agent.id,
      name: agent.availability.state === "ready" ? agent.name : `${agent.name} (not found)`,
    }));
  if (saved && !usable.some((agent) => agent.id === saved))
    usable.push({ id: saved, name: `${saved} (not found)` });
  return usable;
}

/** The models offered for the default agent: what it reported, and the saved one if it is not. */
export function defaultModelChoices(
  reported: readonly ConfigChoice[],
  saved: string | null,
): { value: string; name: string }[] {
  const choices = reported.map((choice) => ({ value: choice.value, name: choice.name }));
  if (saved && !choices.some((choice) => choice.value === saved))
    choices.push({ value: saved, name: saved });
  return choices;
}

/**
 * The thinking levels offered for the default model: what it offered (its own "default" is the
 * select's first entry already), and the saved one if it is not among them.
 */
export function defaultLevelChoices(
  reported: readonly ConfigChoice[],
  saved: string | null,
): { value: string; name: string }[] {
  const choices = reported
    .filter((choice) => choice.value !== "default")
    .map((choice) => ({ value: choice.value, name: levelName(choice) }));
  if (saved && !choices.some((choice) => choice.value === saved))
    choices.push({ value: saved, name: levelName({ value: saved, name: saved }) });
  return choices;
}

/**
 * Settings' General page: what new chats start with, what Ghost does while agents work in the
 * background, and setup. One control per row; each change shows at once and saves in turn. Looking
 * for a newer Ghost is About's, with the rest of what updates it.
 */
export function GeneralPage({
  info,
  prefs,
  lists,
  onSetup,
  onTour,
}: {
  readonly info: AppInfo;
  readonly prefs: Preferences;
  readonly lists: GeneralApi;
  readonly onSetup: () => void;
  /** Takes the tour. Without it (a view with no chats behind it) the row is not offered. */
  readonly onTour?: () => void;
}) {
  const [agents, setAgents] = useState<readonly AgentEntry[] | null>(null);
  useEffect(() => {
    let live = true;
    lists.agents().then(
      (value) => {
        if (live) setAgents(value);
      },
      () => {
        // The agent list is a convenience here; without it the saved choice still shows.
        if (live) setAgents([]);
      },
    );
    return () => {
      live = false;
    };
  }, [lists]);
  const general = prefs.shown?.general ?? DEFAULT_GENERAL;
  const agentId = general.default_agent;
  const { models, levels, modelsKnown, levelsKnown } = useModelChoices(
    lists,
    agentId,
    general.default_model,
  );
  const speed = useSpeedChoices(lists, agentId, general.default_model);
  const savedSpeed = general.default_speed;
  useWhole(
    speed !== undefined &&
      (prefs.saved !== null || prefs.error !== null) &&
      agents !== null &&
      modelsKnown &&
      levelsKnown,
  );
  // Only loading disables a control: a save in flight never takes keyboard focus away.
  const disabled = !prefs.saved;
  const agentChoices = defaultAgentChoices(agents ?? [], agentId);
  const agentName = agentChoices.find((agent) => agent.id === agentId)?.name ?? agentId ?? "";
  const modelChoices = defaultModelChoices(models, general.default_model);
  const levelChoices = defaultLevelChoices(levels, general.default_effort);
  const tray = info.os === "macos" ? "menu bar" : "tray";
  // The window cannot make a sound here (Linux without GStreamer's plugins): Sounds says why once,
  // and its switch waits until it can.
  const silent = info.media === false;
  return (
    <>
      <Section title="New chats" id="settings-new-chats" note="A project's own model comes first.">
        <Card>
          <Row title="Agent" detail="New chat starts with this agent selected.">
            <span className="settings-control settings-agent-choice">
              {/* The chosen agent's mark; the select's own text names it. */}
              {agentId ? (
                <span className="settings-agent-mark" aria-hidden="true">
                  <AgentMark agent={agentId} size={16} />
                </span>
              ) : null}
              <Select
                className="g-select settings-select"
                aria-label="Default agent"
                data-testid="settings-default-agent"
                value={agentId ?? ""}
                disabled={disabled}
                onChange={(event) =>
                  prefs.change({
                    type: "default_agent",
                    agent_id: event.currentTarget.value || null,
                  })
                }
              >
                <option value="">Choose each time</option>
                {agentChoices.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </Select>
            </span>
          </Row>
          {agentId ? (
            <Row
              title="Model"
              detail={
                modelChoices.length > 0 || !modelsKnown
                  ? `New ${agentName} chats start on this model.`
                  : `${agentName} lists its models once one of its chats starts.`
              }
            >
              {/* A list that is still being read keeps its place: another agent or model is a
                  frame or two away. */}
              {modelChoices.length > 0 || !modelsKnown ? (
                <Select
                  className="g-select settings-control settings-select"
                  aria-label="Default model"
                  data-testid="settings-default-model"
                  value={general.default_model ?? ""}
                  disabled={disabled || !modelsKnown}
                  onChange={(event) =>
                    prefs.change({
                      type: "default_model",
                      model: event.currentTarget.value || null,
                    })
                  }
                >
                  <option value="">The agent's default</option>
                  {modelChoices.map((model) => (
                    <option key={model.value} value={model.value}>
                      {model.name}
                    </option>
                  ))}
                </Select>
              ) : null}
            </Row>
          ) : null}
          {agentId && (levelChoices.length > 0 || modelChoices.length > 0) ? (
            <Row
              title="Thinking"
              detail={
                levelChoices.length > 0 || !levelsKnown
                  ? `New ${agentName} chats start at this thinking level.`
                  : `${agentName} lists this model's thinking levels once it has run it.`
              }
            >
              {levelChoices.length > 0 || !levelsKnown ? (
                <Select
                  className="g-select settings-control settings-select"
                  aria-label="Default thinking level"
                  data-testid="settings-default-thinking"
                  value={general.default_effort ?? ""}
                  disabled={disabled || !levelsKnown}
                  onChange={(event) =>
                    prefs.change({
                      type: "default_effort",
                      effort: event.currentTarget.value || null,
                    })
                  }
                >
                  <option value="">The model's default</option>
                  {levelChoices.map((level) => (
                    <option key={level.value} value={level.value}>
                      {level.name}
                    </option>
                  ))}
                </Select>
              ) : null}
            </Row>
          ) : null}
          {agentId && (speed || savedSpeed) ? (
            <Row
              title="Speed"
              detail={
                speed
                  ? (speedLine(speed) ?? "Faster answers may use more of your allowance.")
                  : "This speed is no longer listed for the model."
              }
            >
              <Select
                className="g-select settings-control settings-select"
                aria-label="Default speed"
                data-testid="settings-default-speed"
                value={savedSpeed ?? ""}
                disabled={disabled || speed === undefined}
                onChange={(event) =>
                  prefs.change({ type: "default_speed", speed: event.currentTarget.value || null })
                }
              >
                <option value="">The model's default</option>
                {savedSpeed && !speed?.choices.some((choice) => choice.key === savedSpeed) ? (
                  <option value={savedSpeed} disabled>
                    {savedSpeed}
                  </option>
                ) : null}
                {speed?.choices.map((choice) => (
                  <option
                    key={choice.key}
                    value={choice.key}
                    disabled={choice.faster && !!speed.unavailable}
                  >
                    {choice.name}
                  </option>
                ))}
              </Select>
            </Row>
          ) : null}
          <Row
            title="Autonomy"
            detail={autonomyDetail(
              general.default_autonomy,
              general.default_autonomy_chosen,
              addsAgents(agents),
            )}
          >
            <fieldset className="g-segmented settings-control" disabled={disabled}>
              <legend className="sr-only">Autonomy</legend>
              {[...AUTONOMIES].reverse().map((value) => (
                <label key={value} className="g-segment">
                  <input
                    type="radio"
                    name="settings-autonomy"
                    value={value}
                    checked={general.default_autonomy === value}
                    onChange={() => prefs.change({ type: "default_autonomy", value })}
                    // The level that stands unchosen can be chosen as well, and says no change.
                    onClick={() => {
                      if (!general.default_autonomy_chosen && general.default_autonomy === value)
                        prefs.change({ type: "default_autonomy", value });
                    }}
                  />
                  {autonomyLabel(value)}
                </label>
              ))}
            </fieldset>
          </Row>
        </Card>
      </Section>
      <QuickSettings prefs={prefs} mac={info.os === "macos"} />
      <Section title="While agents work" id="settings-background">
        <Card>
          <Row
            title="Notifications"
            detail="When a chat you are not looking at finishes, fails or needs you."
          >
            <Switch
              label="Notifications"
              testId="settings-notifications"
              checked={general.notifications}
              disabled={disabled}
              onChange={(enabled) => prefs.change({ type: "notifications", enabled })}
            />
          </Row>
          <Row
            title="Sounds"
            detail={
              silent
                ? (info.media_notice ?? "Sounds cannot play here.")
                : "A short sound when a chat finishes, fails or needs you."
            }
          >
            <Switch
              label="Sounds"
              testId="settings-sounds"
              checked={general.sounds}
              disabled={disabled || silent}
              onChange={(enabled) => {
                // Turning them on plays one, so the choice is heard as it is made.
                if (enabled) playNotice("finished");
                prefs.change({ type: "sounds", enabled });
              }}
            />
          </Row>
          <Row
            title="Keep awake"
            detail="No idle sleep while an agent works. The screen can still turn off."
          >
            <Switch
              label="Keep awake"
              testId="settings-keep-awake"
              checked={general.keep_awake}
              disabled={disabled}
              onChange={(enabled) => prefs.change({ type: "keep_awake", enabled })}
            />
          </Row>
          <Row
            title={`Keep running in the ${tray}`}
            setting="Keep running in the background"
            detail="Closing the window leaves agents working. Off, closing quits."
          >
            <Switch
              label={`Keep running in the ${tray}`}
              testId="settings-close-to-tray"
              checked={general.close_to_tray}
              disabled={disabled}
              onChange={(enabled) => prefs.change({ type: "close_to_tray", enabled })}
            />
          </Row>
        </Card>
      </Section>
      <Section title="Setup" id="settings-setup">
        <Card>
          <Row
            title="Welcome and setup"
            detail="Review your agents and pick a first project again."
          >
            <button
              className="g-button g-button-outline g-button-28"
              type="button"
              onClick={onSetup}
            >
              Run setup
            </button>
          </Row>
          {onTour ? (
            <Row title="Tour" detail="Replay the introduction or choose a topic.">
              <button
                className="g-button g-button-outline g-button-28"
                type="button"
                data-testid="settings-tour"
                onClick={onTour}
              >
                Take the tour
              </button>
            </Row>
          ) : null}
        </Card>
      </Section>
      {prefs.saved?.notice ? <p className="settings-footnote">{prefs.saved.notice}</p> : null}
      <PreferencesError prefs={prefs} />
    </>
  );
}

/**
 * Settings' Appearance page: light or dark as two pictures of the window, and whether Ghost follows
 * the computer instead; then motion and text size. How terminals draw their text is Settings >
 * Terminal's.
 */
export function AppearancePage({ prefs }: { readonly prefs: Preferences }) {
  const shown = prefs.shown;
  const disabled = !prefs.saved;
  const worn = useResolvedAppearance();
  const appearance = shown?.appearance ?? worn;
  const choose = (value: AppearancePreference) => prefs.change({ type: "appearance", value });
  return (
    <>
      <Section title="Light or dark" setting="Light or dark">
        <AppearanceModes value={appearance} disabled={disabled} onChange={choose} />
        <Card>
          <Row
            title="Follow my computer"
            detail="Ghost turns light or dark when your computer does."
          >
            <Switch
              label="Follow my computer"
              checked={appearance === "system"}
              disabled={disabled}
              onChange={(follow) => choose(follow ? "system" : worn)}
              testId="settings-appearance-follow"
            />
          </Row>
        </Card>
      </Section>
      <Section title="Motion and text">
        <Card>
          <Row title="Motion" detail="Full still follows your system's reduced motion setting.">
            <fieldset className="g-segmented settings-control" disabled={disabled}>
              <legend className="sr-only">Motion</legend>
              {(["full", "reduced", "off"] as const).map((value) => (
                <label key={value} className="g-segment">
                  <input
                    type="radio"
                    name="settings-motion"
                    value={value}
                    checked={shown?.motion === value}
                    onChange={() => prefs.change({ type: "motion", value })}
                  />
                  {value === "full" ? "Full" : value === "reduced" ? "Reduced" : "Off"}
                </label>
              ))}
            </fieldset>
          </Row>
          <Row
            title="Text size"
            detail="Compact fits more of a chat on screen. Comfortable sets its text larger."
          >
            <fieldset
              className="g-segmented settings-control"
              disabled={disabled}
              data-testid="settings-text-size"
            >
              <legend className="sr-only">Text size</legend>
              {(["compact", "comfortable"] as const).map((value) => (
                <label key={value} className="g-segment">
                  <input
                    type="radio"
                    name="settings-text-size"
                    value={value}
                    checked={(shown?.text_size ?? DEFAULT_TEXT_SIZE) === value}
                    onChange={() => prefs.change({ type: "text_size", value })}
                  />
                  {value === "compact" ? "Compact" : "Comfortable"}
                </label>
              ))}
            </fieldset>
          </Row>
        </Card>
      </Section>
      <PreferencesError prefs={prefs} />
    </>
  );
}

/**
 * Settings' Chats page: where a new chat and a chat's files open and where a chat without a folder
 * keeps its own, then what each turn keeps (its steps on the face, a checkpoint before each message).
 */
export function ChatsPage({
  projects,
  prefs,
  editors,
  pickFolder,
}: {
  readonly prefs: Preferences;
  readonly projects?: readonly ProjectSummary[];
  /** The installed editors; without it the page has no editor row. */
  readonly editors?: () => Promise<DetectedEditors>;
  /** The computer's folder picker, for where chats without a folder keep their files. */
  readonly pickFolder?: () => Promise<string | null>;
}) {
  const general = prefs.shown?.general ?? DEFAULT_GENERAL;
  const disabled = !prefs.saved;
  const [importing, setImporting] = useState(false);
  const [deleteDays, reviewDelete] = useState<number | null>(null);
  const [installed, setInstalled] = useState<readonly ProjectEditor[] | null>(null);
  // New chats' interface is this device's choice (lib/chatInterface.ts), not a saved preference.
  useSyncExternalStore(
    chatInterfaces.subscribe,
    chatInterfaces.getVersion,
    chatInterfaces.getVersion,
  );
  const newChatInterface = chatInterfaces.defaultInterface();
  useEffect(() => {
    let live = true;
    editors?.().then(
      (found) => {
        if (live) setInstalled(found.editors);
      },
      () => {
        if (live) setInstalled([]);
      },
    );
    return () => {
      live = false;
    };
  }, [editors]);
  useWhole(!editors || installed !== null);
  // A saved editor that is no longer installed shows as the one files now open in.
  const chosen =
    installed && general.editor !== null && installed.includes(general.editor)
      ? general.editor
      : (installed?.[0] ?? null);
  return (
    <>
      <Section title="Opening">
        <Card>
          <Row
            title="Open new chats in"
            detail={
              newChatInterface === "terminal"
                ? "Agents open in their own interface, in Ghost's terminal. Any chat switches back from its header. This device only."
                : "Ghost's chat. Any chat can switch to its agent's own interface from the header."
            }
          >
            <Select
              className="g-select settings-control settings-select"
              aria-label="Open new chats in"
              data-testid="settings-new-chat-interface"
              value={newChatInterface}
              onChange={(event) =>
                chatInterfaces.setDefault(
                  event.currentTarget.value === "terminal" ? "terminal" : "chat",
                )
              }
            >
              <option value="chat">Chat</option>
              <option value="terminal">Terminal</option>
            </Select>
          </Row>
          {installed ? (
            <Row
              title="Open files in"
              detail={
                chosen
                  ? "File names in answers, steps and Changes open in this editor, at their line."
                  : "No supported editor was found in its standard location (Cursor, Visual Studio Code, Zed or a JetBrains IDE). File names stay text until one is installed."
              }
            >
              {chosen ? (
                <Select
                  className="g-select settings-control settings-select"
                  aria-label="Open files in"
                  data-testid="settings-editor"
                  value={chosen}
                  disabled={disabled}
                  onChange={(event) =>
                    prefs.change({
                      type: "editor",
                      editor: event.currentTarget.value as ProjectEditor,
                    })
                  }
                >
                  {installed.map((editor) => (
                    <option key={editor} value={editor}>
                      {editorName[editor]}
                    </option>
                  ))}
                </Select>
              ) : null}
            </Row>
          ) : null}
          <LoosePlaceRow prefs={prefs} pickFolder={pickFolder} />
        </Card>
      </Section>
      <Section
        title="Each turn"
        note="Checkpoints apply from the next message in this profile. Saved checkpoints remain available in Changes."
      >
        <Card>
          <Row
            title="Keep steps open"
            detail={
              general.keep_steps_open
                ? "A finished turn shows its messages, tools and thinking above its answer."
                : "A finished turn folds its work under Worked for, above its answer."
            }
          >
            <Switch
              label="Keep steps open"
              testId="settings-keep-steps-open"
              checked={general.keep_steps_open}
              disabled={disabled}
              onChange={(enabled) => prefs.change({ type: "keep_steps_open", enabled })}
            />
          </Row>
          <ChecksSetting projects={projects} />
          <Row
            title="Automatic checkpoints"
            detail={
              general.automatic_checkpoints
                ? "Save workspace files before each message for per-turn file undo in Changes. Saving delays sending."
                : "Send without saving a checkpoint first. Ghost's per-turn file undo is unavailable for new messages."
            }
          >
            <Switch
              label="Automatic checkpoints"
              testId="settings-automatic-checkpoints"
              checked={general.automatic_checkpoints}
              disabled={disabled}
              onChange={(enabled) => prefs.change({ type: "automatic_checkpoints", enabled })}
            />
          </Row>
        </Card>
      </Section>
      <Section
        title="Chat history"
        note="Ghost skips pinned and open chats, drafts and work in progress."
      >
        <Card>
          <Row
            title="Import chats"
            detail="Choose conversations your agents saved on this computer."
          >
            <button
              type="button"
              className="g-button g-button-outline g-button-28"
              disabled={disabled}
              data-testid="settings-import-chats"
              onClick={() => setImporting(true)}
            >
              Choose chats
            </button>
          </Row>
          <Row
            title="Auto-archive"
            detail="Move inactive chats to Archived. Restore them from the sidebar."
          >
            <Select
              className="g-select settings-control settings-select"
              aria-label="Auto-archive"
              data-testid="settings-auto-archive"
              value={String(general.auto_archive_days)}
              disabled={disabled}
              onChange={(event) =>
                prefs.change({ type: "auto_archive_days", days: Number(event.currentTarget.value) })
              }
            >
              {[0, 3, 7, 10, 14, 30, 60, 90].map((days) => (
                <option key={days} value={days}>
                  {days ? `After ${days} days` : "Never"}
                </option>
              ))}
            </Select>
          </Row>
          <Row
            title="Auto-delete"
            detail="Count from automatic archiving. Chats you archive yourself stay saved."
          >
            <Select
              className="g-select settings-control settings-select"
              aria-label="Auto-delete"
              data-testid="settings-auto-delete"
              value={String(general.auto_delete_days)}
              disabled={disabled}
              onChange={(event) => {
                const days = Number(event.currentTarget.value);
                if (days && (!general.auto_delete_days || days < general.auto_delete_days)) {
                  reviewDelete(days);
                } else {
                  prefs.change({ type: "auto_delete_days", days });
                }
              }}
            >
              {[0, 7, 14, 30, 60, 90, 180].map((days) => (
                <option key={days} value={days}>
                  {days ? `After ${days} days` : "Never"}
                </option>
              ))}
            </Select>
          </Row>
        </Card>
      </Section>
      {importing ? <ImportDialog store={chatImports} onClose={() => setImporting(false)} /> : null}
      <PromptLibrary />
      {deleteDays !== null ? (
        <Modal title="Delete old chats automatically?" onClose={() => reviewDelete(null)}>
          <p>
            Ghost will permanently delete chats it archived at least {deleteDays} days ago,
            including chats already in Archived. Their messages and unshared attachments will be
            removed from this profile. This cannot be undone.
          </p>
          <p>Restore or pin any chats you want to keep before turning this on.</p>
          <div className="g-dialog-actions">
            <button
              type="button"
              className="g-button"
              data-autofocus=""
              onClick={() => reviewDelete(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="g-button g-button-danger"
              onClick={() => {
                prefs.change({ type: "auto_delete_days", days: deleteDays });
                reviewDelete(null);
              }}
            >
              Set auto-delete
            </button>
          </div>
        </Modal>
      ) : null}
      <PreferencesError prefs={prefs} />
    </>
  );
}

/** A preference that would not load or save, with the way back to what is saved. */
export function PreferencesError({ prefs }: { readonly prefs: Preferences }) {
  if (!prefs.error) return null;
  return (
    <Notice tone="danger" role="alert" className="settings-error">
      <p>{prefs.error}</p>
      <button className="g-button g-button-28" type="button" onClick={prefs.reload}>
        Reload preferences
      </button>
    </Notice>
  );
}
