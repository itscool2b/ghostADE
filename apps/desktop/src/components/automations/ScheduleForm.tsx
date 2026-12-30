import { AgentMark } from "@ghost/ui/graphite";
import { Clock3 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  AgentEntry,
  Autonomy,
  GeneralPreferences,
  Schedule,
  ScheduleList,
  SchedulePreview,
  ScheduleWhen,
} from "../../bindings";
import { agentLineup, DEMO } from "../../lib/chat/agentLineup";
import { errorMessage } from "../../lib/errors";
import { useSame } from "../../lib/hooks";
import { useModelChoices } from "../../lib/modelChoices";
import type { RoleCatalog } from "../../lib/roles";
import {
  DAYS,
  DAYS_SHORT,
  inputOf,
  nameFrom,
  type Often,
  type Place,
  placeOf,
  previewWords,
  type ScheduleDraft,
  type SchedulesApi,
  type SchedulesStore,
  startingAccess,
  startingAgent,
  startingFolder,
  WEEKDAYS,
  whenMissing,
  whenOf,
} from "../../lib/schedules";
import { ACCESS_DESCRIPTION, ACCESS_LABEL } from "../chat/AccessPicker";
import { PromptInsert } from "../prompts/PromptInsert";
import { Select } from "../Select";
import { defaultLevelChoices, defaultModelChoices } from "../settings/GeneralPanel";
import { Notice } from "../settings/SettingsRow";

/** What a schedule's form reads of the Ghost it is in. */
export interface ScheduleWorld {
  readonly store: SchedulesStore;
  readonly list: ScheduleList;
  readonly places: readonly Place[];
  /** The project that was open when the page was. */
  readonly projectId: string | null;
  /** Null while they are looked for. */
  readonly agents: readonly AgentEntry[] | null;
  /** What new chats start with. */
  readonly general: GeneralPreferences;
  readonly catalog: RoleCatalog;
  /** Makes a project, for a Ghost that has none. */
  readonly onProject: () => void;
  readonly onAgents: () => void;
}

/** From the one that asks most to the one that asks nothing. */
const LEVELS: readonly Autonomy[] = ["ask", "auto_edit", "full_auto"];
/** What a place and an agent offer does not hang on when it starts: any time asks for it. */
const ANY_TIME: ScheduleWhen = { type: "at", hour: 9, minute: 0, days: [...WEEKDAYS] };
/** What is typed is asked about once it stands still for a moment. */
const TYPED_MS = 200;
/** "Next: in 12 minutes" goes on being true while the form is open. */
const AGAIN_MS = 30_000;

/** What a place and an agent offer, as the core says. */
interface Offer {
  readonly folderId: string | null;
  readonly agentId: string | null;
  /** Whether it can have a worktree. Null when that could not be asked. */
  readonly git: boolean | null;
  readonly access: readonly Autonomy[];
}

/** The last answer stands until the one for another place or agent is there. */
function useOffer(
  api: SchedulesApi,
  folderId: string | null,
  agentId: string | null,
): Offer | null {
  const [offer, setOffer] = useState<Offer | null>(null);
  useEffect(() => {
    let live = true;
    const said = (git: boolean | null, access: readonly Autonomy[]) => {
      if (live) setOffer({ folderId, agentId, git, access });
    };
    api.preview(null, ANY_TIME, folderId, agentId).then(
      (answer) => said(answer.git, answer.access),
      () => said(null, LEVELS),
    );
    return () => {
      live = false;
    };
  }, [api, folderId, agentId]);
  return offer;
}

/** When it would start, or why it cannot: the core's answer for one `when`, and when it came. */
interface Start {
  readonly when: ScheduleWhen;
  readonly at: number;
  readonly preview: SchedulePreview | null;
  readonly error: string | null;
}

function useStart(api: SchedulesApi, id: string | null, when: ScheduleWhen | null): Start | null {
  const [start, setStart] = useState<Start | null>(null);
  const [round, setRound] = useState(0);
  const asked = useRef(false);
  useEffect(() => {
    const timer = setInterval(() => setRound((count) => count + 1), AGAIN_MS);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    // Another round asks the same again.
    void round;
    if (when === null) return;
    let live = true;
    const ask = () => {
      asked.current = true;
      api.preview(id, when, null, null).then(
        (preview) => {
          if (live) setStart({ when, at: Date.now(), preview, error: null });
        },
        (failure) => {
          if (live) setStart({ when, at: Date.now(), preview: null, error: errorMessage(failure) });
        },
      );
    };
    const timer = setTimeout(ask, asked.current ? TYPED_MS : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, id, when, round]);
  return start;
}

/** A schedule as it is written, with what the core says to it. */
export interface ScheduleForm {
  readonly world: ScheduleWorld;
  /** The one that is changed. */
  readonly saved: Schedule | null;
  /** What is chosen, and what it starts with where nothing was. */
  readonly draft: ScheduleDraft;
  readonly change: (change: Partial<ScheduleDraft>) => void;
  /** The agents it can go to. */
  readonly agents: readonly AgentEntry[];
  readonly agentName: string | null;
  /** The chosen one can work here. */
  readonly agentReady: boolean;
  /** The access levels its agent has. */
  readonly levels: readonly Autonomy[];
  /** Its folder has Git, so it can have a worktree. */
  readonly git: boolean;
  /** Its first answers are there: a dialog waits for them. */
  readonly known: boolean;
  /** What will happen, or what is wrong with when; and the line that says it, by id. */
  readonly next: { readonly text: string; readonly wrong: boolean };
  readonly nextId: string;
  /** Every choice of "What it does" is made. */
  readonly said: boolean;
  /** It can be saved, as far as the form can tell. */
  readonly ready: boolean;
  readonly busy: boolean;
  /** Why the core did not save it. */
  readonly refused: string | null;
  /** Saves it and answers its id, or null for one the core refused. */
  readonly save: () => Promise<string | null>;
}

export function useScheduleForm(
  world: ScheduleWorld,
  written: ScheduleDraft,
  onDraft: (draft: ScheduleDraft) => void,
  saved: Schedule | null = null,
): ScheduleForm {
  const { store, places, general, list } = world;
  const { api } = store;
  const { products: agents, usable } = agentLineup(world.agents ?? []);
  // What is not there any more: a saved schedule says so and keeps it until the person chooses, and
  // a new one starts where any does.
  const placed =
    written.folderId !== undefined &&
    (saved !== null || written.folderId === null || placeOf(places, written.folderId) !== null);
  const folderId = placed ? (written.folderId ?? null) : startingFolder(places, world.projectId);
  const place = placeOf(places, folderId);
  const chosen =
    written.agentId !== null &&
    (saved !== null || agents.some((agent) => agent.id === written.agentId));
  const agentId = chosen
    ? written.agentId
    : startingAgent(world.agents ?? [], [place?.project.default_agent, general.default_agent]);
  const agentName =
    world.agents?.find((agent) => agent.id === agentId)?.name ??
    (saved?.agent_id === agentId ? saved?.agent_name : agentId) ??
    null;

  const offer = useOffer(api, folderId, agentId);
  const settled = offer !== null && offer.folderId === folderId && offer.agentId === agentId;
  const levels = LEVELS.filter((level) => (offer?.access ?? LEVELS).includes(level));
  const draft: ScheduleDraft = {
    ...written,
    folderId,
    agentId,
    // Another agent has other models, and other names for how hard to think.
    ...(chosen ? {} : { model: null, effort: null }),
    access:
      written.access !== null && levels.includes(written.access)
        ? written.access
        : startingAccess(written.access ?? general.default_autonomy, levels),
  };

  const when = useSame(whenOf(draft));
  const start = useStart(api, draft.id, when);
  const text =
    when === null
      ? whenMissing(draft)
      : start === null
        ? ""
        : (start.error ??
          previewWords(
            start.preview ?? { next_at: null, rests: false },
            {
              agentName: agentId === DEMO ? null : agentName,
              runsADay: list.runs_a_day,
              off: saved !== null && !saved.enabled && saved.stopped === null,
            },
            start.at,
          ));

  const nextId = useId();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const said =
    draft.message.trim() !== "" &&
    (place !== null || (folderId === null && list.without_folder)) &&
    agentId !== null &&
    draft.access !== null;
  const save = async () => {
    const input = inputOf(draft, offer?.git ?? true);
    if (busy || input === null) return null;
    setBusy(true);
    setRefused(null);
    try {
      return await store.change(() => api.save(input));
    } catch (failure) {
      setRefused(errorMessage(failure));
      return null;
    } finally {
      setBusy(false);
    }
  };
  return {
    world,
    saved,
    draft,
    change: (change) => onDraft({ ...written, ...change }),
    agents,
    agentName,
    agentReady: usable.some((agent) => agent.id === agentId),
    levels,
    git: offer?.git ?? false,
    known: world.agents !== null && offer !== null && (start !== null || when === null),
    // The last answer stands until the next is there, in its own colour.
    next: { text, wrong: when === null || (start?.error ?? null) !== null },
    nextId,
    said,
    ready:
      said && settled && !busy && when !== null && !(start?.when === when && start.error !== null),
    busy,
    refused,
    save,
  };
}

const HOW_OFTEN: readonly { readonly value: Often; readonly name: string }[] = [
  { value: "daily", name: "Every day" },
  { value: "weekdays", name: "Weekdays" },
  { value: "days", name: "On chosen days" },
  { value: "hours", name: "Every few hours" },
  { value: "minutes", name: "Every few minutes" },
];

/**
 * What a run may do, and what that means while nobody is there. Each is one line in the dialog, so
 * choosing another level moves nothing.
 */
function accessWords(access: Autonomy | null, agentName: string | null): string {
  if (access === null)
    return `${agentName ?? "This agent"} always works with full access. Choose it here to go on.`;
  return access === "full_auto"
    ? `${ACCESS_DESCRIPTION.full_auto} You may not be there.`
    : `${ACCESS_DESCRIPTION[access]} A run that asks waits for you.`;
}

/** What it is told, where it works, who does it and what that one may do. */
export function WhatFields({ form }: { readonly form: ScheduleForm }) {
  const { world, saved, draft, change, agents, agentName, levels } = form;
  const { places, list } = world;
  const id = useId();
  const models = useModelChoices(world.catalog, draft.agentId, draft.model);
  const modelChoices = defaultModelChoices(models.models, draft.model);
  const levelChoices = defaultLevelChoices(models.levels, draft.effort);
  const place = placeOf(places, draft.folderId ?? null);
  const nowhere = places.length === 0 && !list.without_folder && !draft.folderId;
  const real = agents.some((agent) => agent.id !== DEMO);
  return (
    <>
      <div className="settings-field">
        <div className="prompt-field-title">
          <label htmlFor={`${id}-message`}>What to do</label>
          <PromptInsert
            project={place?.project.id ?? null}
            apply={(message) => change({ message })}
          />
        </div>
        <textarea
          id={`${id}-message`}
          className="g-textarea"
          rows={4}
          value={draft.message}
          placeholder="Read the issues opened since yesterday, label them, and tell me which ones need me."
          data-autofocus=""
          data-testid="schedule-message"
          onChange={(event) => change({ message: event.currentTarget.value })}
        />
      </div>
      {nowhere ? (
        <Notice
          testId="schedule-no-project"
          action={
            <button
              type="button"
              className="g-button g-button-outline g-button-28"
              onClick={world.onProject}
            >
              New project
            </button>
          }
        >
          A schedule works in a project, and there is none yet.
        </Notice>
      ) : null}
      <div className="automation-pair">
        {nowhere ? null : (
          <label className="settings-field" htmlFor={`${id}-place`}>
            <span>Project</span>
            <Select
              id={`${id}-place`}
              className="g-select"
              data-testid="schedule-place"
              value={draft.folderId ?? ""}
              onChange={(event) => change({ folderId: event.currentTarget.value || null })}
            >
              {list.without_folder ? <option value="">No project</option> : null}
              {place === null && draft.folderId ? (
                <option value={draft.folderId}>
                  {saved?.project_name ?? "Its project"} (no longer in Ghost)
                </option>
              ) : null}
              {places.flatMap(({ project, folders }) =>
                folders.map((folder) => (
                  <option
                    key={folder.id}
                    value={folder.id}
                    disabled={folder.folder_state !== "ok" && folder.id !== draft.folderId}
                  >
                    {folders.length > 1 ? `${project.name} / ${folder.display_name}` : project.name}
                    {folder.folder_state === "ok" ? "" : " (folder not found)"}
                  </option>
                )),
              )}
            </Select>
          </label>
        )}
        <label className="settings-field" htmlFor={`${id}-agent`}>
          <span>Agent</span>
          <span className="settings-route-agent">
            {draft.agentId ? (
              <span className="settings-agent-mark" aria-hidden="true">
                <AgentMark agent={draft.agentId} size={16} />
              </span>
            ) : null}
            <Select
              id={`${id}-agent`}
              className="g-select"
              data-testid="schedule-agent"
              value={draft.agentId ?? ""}
              disabled={agents.length === 0 && draft.agentId === null}
              onChange={(event) =>
                change({ agentId: event.currentTarget.value, model: null, effort: null })
              }
            >
              {draft.agentId === null ? <option value="">No agent</option> : null}
              {draft.agentId !== null && !agents.some((agent) => agent.id === draft.agentId) ? (
                <option value={draft.agentId}>
                  {agentName}
                  {form.agentReady ? "" : " (not ready here)"}
                </option>
              ) : null}
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </Select>
          </span>
        </label>
        <label className="settings-field" htmlFor={`${id}-model`}>
          <span>Model</span>
          <Select
            id={`${id}-model`}
            className="g-select"
            data-testid="schedule-model"
            value={draft.model ?? ""}
            disabled={modelChoices.length === 0}
            onChange={(event) =>
              change({
                // A model is one agent's: choosing it chooses that agent.
                agentId: draft.agentId,
                model: event.currentTarget.value || null,
                effort: null,
              })
            }
          >
            <option value="">Default model</option>
            {modelChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="settings-field" htmlFor={`${id}-thinking`}>
          <span>Thinking</span>
          <Select
            id={`${id}-thinking`}
            className="g-select"
            data-testid="schedule-thinking"
            value={draft.effort ?? ""}
            disabled={levelChoices.length === 0}
            onChange={(event) =>
              change({
                agentId: draft.agentId,
                model: draft.model,
                effort: event.currentTarget.value || null,
              })
            }
          >
            <option value="">Default thinking</option>
            {levelChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.name}
              </option>
            ))}
          </Select>
        </label>
        {models.modelsKnown && modelChoices.length === 0 && real && agentName ? (
          <p className="g-card-line automation-span">
            {agentName} lists its models once one of its chats has started.
          </p>
        ) : null}
      </div>
      {world.agents !== null && !real ? (
        <Notice
          testId="schedule-no-agent"
          action={
            <button
              type="button"
              className="g-button g-button-outline g-button-28"
              onClick={world.onAgents}
            >
              Open Agents
            </button>
          }
        >
          {agents.length > 0
            ? "No agent is ready on this computer. The demo only shows how a run looks."
            : "No agent is ready on this computer."}
        </Notice>
      ) : null}
      <div className="settings-field">
        <span id={`${id}-access`}>Access</span>
        <div>
          <fieldset
            className="g-segmented"
            aria-labelledby={`${id}-access`}
            aria-describedby={`${id}-access-line`}
          >
            {levels.map((level) => (
              <label key={level} className="g-segment">
                <input
                  type="radio"
                  name={`${id}-access`}
                  data-testid={`schedule-access-${level}`}
                  checked={draft.access === level}
                  onChange={() => change({ access: level })}
                />
                {ACCESS_LABEL[level]}
              </label>
            ))}
          </fieldset>
        </div>
        <p className="g-card-line automation-line" id={`${id}-access-line`}>
          {accessWords(draft.access, agentName)}
        </p>
      </div>
    </>
  );
}

/** When it starts, where each run goes on, and its name. */
export function WhenFields({ form }: { readonly form: ScheduleForm }) {
  const { draft, change, git, next, nextId } = form;
  const id = useId();
  const timed = draft.often !== "hours" && draft.often !== "minutes";
  const every = draft.often === "hours" ? "hours" : "minutes";
  return (
    <>
      <div className="automation-pair">
        <label className="settings-field" htmlFor={`${id}-often`}>
          <span>How often</span>
          <Select
            id={`${id}-often`}
            className="g-select"
            data-autofocus=""
            data-testid="schedule-often"
            value={draft.often}
            onChange={(event) => change({ often: event.currentTarget.value as Often })}
          >
            {HOW_OFTEN.map(({ value, name }) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </Select>
        </label>
        {timed ? (
          <label className="settings-field" htmlFor={`${id}-time`}>
            <span>At</span>
            <input
              id={`${id}-time`}
              type="time"
              className="g-input automation-time"
              data-testid="schedule-time"
              value={draft.time}
              aria-invalid={(next.wrong && draft.often !== "days") || undefined}
              aria-describedby={nextId}
              onChange={(event) => change({ time: event.currentTarget.value })}
            />
          </label>
        ) : (
          <label className="settings-field" htmlFor={`${id}-every`}>
            <span>{every === "hours" ? "Hours between two runs" : "Minutes between two runs"}</span>
            <input
              id={`${id}-every`}
              className="g-input"
              inputMode="numeric"
              maxLength={5}
              data-testid="schedule-every"
              value={draft[every]}
              aria-invalid={next.wrong || undefined}
              aria-describedby={nextId}
              onChange={(event) => change({ [every]: event.currentTarget.value })}
            />
          </label>
        )}
      </div>
      {draft.often === "days" ? (
        <div>
          <fieldset
            className="g-segmented automation-days"
            aria-label="Days"
            aria-describedby={nextId}
            data-testid="schedule-days"
          >
            {DAYS_SHORT.map((name, day) => (
              <label key={name} className="g-segment">
                <input
                  type="checkbox"
                  aria-label={DAYS[day]}
                  checked={draft.days.includes(day)}
                  onChange={(event) =>
                    change({
                      days: event.currentTarget.checked
                        ? [...draft.days, day]
                        : draft.days.filter((one) => one !== day),
                    })
                  }
                />
                {name}
              </label>
            ))}
          </fieldset>
        </div>
      ) : null}
      <div className="settings-field">
        <span id={`${id}-chat`}>Each run goes to</span>
        <div>
          <fieldset
            className="g-segmented"
            aria-labelledby={`${id}-chat`}
            aria-describedby={`${id}-chat-line`}
          >
            {(["new", "same"] as const).map((chat) => (
              <label key={chat} className="g-segment">
                <input
                  type="radio"
                  name={`${id}-chat`}
                  data-testid={`schedule-chat-${chat}`}
                  checked={draft.chat === chat}
                  onChange={() => change({ chat })}
                />
                {chat === "new" ? "A new chat" : "The same chat"}
              </label>
            ))}
          </fieldset>
        </div>
        <p className="g-card-line automation-line" id={`${id}-chat-line`}>
          {draft.chat === "new"
            ? "Every run is a chat of its own, in the sidebar with the others."
            : "Every run goes on in one chat, which remembers the ones before it."}
        </p>
      </div>
      {git ? (
        <label className="settings-check">
          <input
            type="checkbox"
            data-testid="schedule-worktree"
            aria-labelledby={`${id}-worktree`}
            aria-describedby={`${id}-worktree-line`}
            checked={draft.worktree}
            onChange={(event) => change({ worktree: event.currentTarget.checked })}
          />
          <span>
            <span id={`${id}-worktree`}>In a worktree of its own</span>
            <span className="g-card-line" id={`${id}-worktree-line`}>
              On a branch of its own, so it never touches what you have open in the project.
            </span>
          </span>
        </label>
      ) : null}
      <label className="settings-field" htmlFor={`${id}-name`}>
        <span>Name</span>
        <input
          id={`${id}-name`}
          className="g-input"
          maxLength={80}
          data-testid="schedule-name"
          value={draft.name}
          placeholder={nameFrom(draft.message)}
          onChange={(event) => change({ name: event.currentTarget.value })}
        />
      </label>
    </>
  );
}

/** The last lines of the form, over the dialog's foot: what will happen, and why it was not saved. */
export function Outcome({ form }: { readonly form: ScheduleForm }) {
  const { next, refused } = form;
  return (
    <>
      <p
        className="automation-next"
        id={form.nextId}
        role="status"
        data-wrong={next.wrong ? "" : undefined}
        data-testid="schedule-next"
      >
        <Clock3 size={16} aria-hidden="true" />
        <span>{next.text}</span>
      </p>
      {refused ? (
        <p className="ui-error" role="alert">
          {refused}
        </p>
      ) : null}
    </>
  );
}
