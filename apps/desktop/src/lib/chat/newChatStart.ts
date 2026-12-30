import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type {
  ConfigOption,
  ConfigValue,
  SessionControl,
  SessionControlChange,
  SessionLists,
  StartChoices,
} from "../../bindings";
import { errorMessage } from "../errors";
import type { Transport } from "./transport";

/**
 * What a chat starts with, chosen before there is one: the model, the thinking level, the speed, the
 * access and the agent's other options (New chat, docs/speed.md).
 *
 * The window keeps only what the person chose. What the chat would start with otherwise, and what the
 * agent offers, comes from Rust in the lists an open chat has, laid out by the same code that starts
 * the chat: what New chat shows is what its first turn runs with.
 */

/** Nothing chosen: the chat starts as the project and Settings say. */
export const NO_CHOICES: StartChoices = {};

export const withOption = (
  choices: StartChoices,
  id: string,
  value: ConfigValue,
): StartChoices => ({
  ...choices,
  options: { ...choices.options, [id]: value },
});

export const withControl = (choices: StartChoices, change: SessionControlChange): StartChoices =>
  change.type === "access"
    ? { ...choices, access: change.value }
    : { ...choices, workflow: change.value };

/** What goes along as the chat is made: nothing, where all of it is left to the defaults. */
export function startOf(choices: StartChoices | undefined): StartChoices | null {
  const chosen =
    choices !== undefined &&
    (Object.keys(choices.options ?? {}).length > 0 || choices.access || choices.workflow);
  return chosen ? choices : null;
}

function shownOption(option: ConfigOption, value: ConfigValue | undefined): ConfigOption {
  const { kind } = option;
  if (kind.type === "toggle" && value?.type === "toggle")
    return { ...option, kind: { ...kind, current: value.value } };
  if (
    kind.type === "select" &&
    value?.type === "choice" &&
    kind.choices.some((choice) => choice.value === value.value)
  )
    return { ...option, kind: { ...kind, current: value.value } };
  return option;
}

const shownControl = (
  control: SessionControl | undefined,
  value: string | null | undefined,
): SessionControl | undefined =>
  control && value && control.choices?.some((choice) => choice.value === value)
    ? { ...control, requested: value, effective: value }
    : control;

/**
 * `lists` standing at what was chosen since they were read, where they offer it, so that a press
 * shows at once. What follows from it (another model's levels and speeds) comes with the answer.
 */
export function shownWith(lists: SessionLists, choices: StartChoices): SessionLists {
  return {
    ...lists,
    options: lists.options.map((option) => shownOption(option, choices.options?.[option.id])),
    controls: lists.controls && {
      ...lists.controls,
      access: shownControl(lists.controls.access, choices.access),
      workflow: shownControl(lists.controls.workflow, choices.workflow),
    },
  };
}

/** What a chat opened in its agent's own terminal starts with: the interface keeps the rest. */
export const terminalLists = (lists: SessionLists): SessionLists => ({
  ...lists,
  options: lists.options.filter((option) => option.category === "model"),
  controls: lists.controls && { ...lists.controls, workflow: undefined },
});

export type NewChatStartApi = Pick<Transport, "newChatLists" | "onAgentsChanged">;

/** The chat somebody is about to start. */
export interface Wanted {
  readonly agentId: string;
  /** The project's folder it would work in, whose defaults it takes. */
  readonly folderId: string | null;
  readonly loose?: boolean;
  readonly choices: StartChoices;
  /** The agent is here and signed in, so it can be asked what it offers. */
  readonly answers: boolean;
}

export interface NewChatStartView {
  /** Whose lists these are. */
  readonly agentId: string | null;
  /** What an open chat would show; null until they were read. */
  readonly lists: SessionLists | null;
  /** The agent is being asked what it offers. Nothing waits for it, least of all sending. */
  readonly asking: boolean;
  readonly error: string | null;
}

const NOTHING: NewChatStartView = { agentId: null, lists: null, asking: false, error: null };

/** The last lists of each agent and folder with nothing chosen: what New chat opens on. */
const remembered = new Map<string, SessionLists>();
const placeOf = (wanted: Wanted) =>
  `${wanted.agentId}\n${wanted.loose ? "loose" : (wanted.folderId ?? "")}`;

/** How long the lists of the agent before stand while the next one's are read. */
export const HOLD_MS = 200;

/**
 * Reads what New chat shows as the agent, the folder and the choices change. Answers for what was
 * wanted before are dropped. An agent whose offer is not known yet is asked for it once while New
 * chat is open, and again when it is found or signed in.
 */
export class NewChatStartStore {
  readonly #api: NewChatStartApi;
  readonly #listeners = new Set<() => void>();
  #view: NewChatStartView = NOTHING;
  #wanted: Wanted | null = null;
  #turn = 0;
  #hold: ReturnType<typeof setTimeout> | null = null;
  readonly #asked = new Set<string>();
  readonly #waiting = new Set<string>();
  /** Agents whose offer is known, by the last answer. */
  readonly #known = new Set<string>();

  constructor(api: NewChatStartApi) {
    this.#api = api;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): NewChatStartView => this.#view;

  want(wanted: Wanted | null): void {
    const before = this.#wanted;
    this.#wanted = wanted;
    if (!wanted) {
      this.#turn++;
      this.#release();
      this.#publish(NOTHING);
      return;
    }
    if (!wanted.answers) this.#asked.delete(wanted.agentId);
    const shown = this.#view.agentId === wanted.agentId ? this.#view.lists : null;
    const another = !before || placeOf(before) !== placeOf(wanted);
    const kept = (another && remembered.get(placeOf(wanted))) || shown;
    if (kept) this.#show(wanted.agentId, shownWith(kept, wanted.choices));
    else if (this.#view.lists) this.#holdOn();
    void this.#read();
  }

  /** Reads them again: Settings, the agents or their models may have changed. */
  refresh(): void {
    if (this.#wanted) void this.#read();
  }

  dispose(): void {
    this.#turn++;
    this.#wanted = null;
    this.#release();
    this.#listeners.clear();
  }

  async #read(): Promise<void> {
    const wanted = this.#wanted;
    if (!wanted) return;
    const turn = ++this.#turn;
    try {
      const { agentId, folderId, choices } = wanted;
      const answer = await this.#api.newChatLists(agentId, folderId, choices, false, wanted.loose);
      if (startOf(choices) === null) remembered.set(placeOf(wanted), answer.lists);
      if (turn !== this.#turn) return;
      if (answer.known) this.#known.add(agentId);
      else this.#known.delete(agentId);
      if (answer.can_ask) this.#ask(wanted);
      this.#show(agentId, answer.lists);
    } catch (error) {
      if (turn !== this.#turn) return;
      this.#release();
      const mine = this.#view.agentId === wanted.agentId;
      this.#publish({
        agentId: wanted.agentId,
        lists: mine ? this.#view.lists : null,
        asking: false,
        error: errorMessage(error),
      });
    }
  }

  /** One that is known answers at once; Rust asks no agent for what it said lately. */
  #ask({ agentId, folderId, answers, loose }: Wanted): void {
    if (!answers || this.#asked.has(agentId)) return;
    this.#asked.add(agentId);
    this.#waiting.add(agentId);
    const done = () => {
      this.#waiting.delete(agentId);
      if (this.#wanted?.agentId === agentId) void this.#read();
    };
    this.#api.newChatLists(agentId, folderId, NO_CHOICES, true, loose).then(done, done);
  }

  #show(agentId: string, lists: SessionLists): void {
    this.#release();
    this.#publish({
      agentId,
      lists,
      asking: this.#waiting.has(agentId) && !this.#known.has(agentId),
      error: null,
    });
  }

  /** The other agent's stand until the answer, a moment later, but not for one that takes long. */
  #holdOn(): void {
    this.#release();
    this.#hold = setTimeout(() => {
      this.#hold = null;
      this.#publish(NOTHING);
    }, HOLD_MS);
  }

  #release(): void {
    if (this.#hold !== null) clearTimeout(this.#hold);
    this.#hold = null;
  }

  #publish(view: NewChatStartView): void {
    this.#view = view;
    for (const listener of [...this.#listeners]) listener();
  }
}

/** What New chat's controls show, and what a press on one of them does. */
export interface NewChatStart extends NewChatStartView {
  readonly onSetOption: (optionId: string, value: ConfigValue) => void;
  readonly onSetControl: (change: SessionControlChange) => void;
}

/**
 * What a chat with this agent, in this folder, would start with once `choices` are laid over the
 * defaults. The choices stay with whoever calls it (`onChoose`): New chat keeps them with its draft,
 * and what makes several chats at once keeps one for each.
 */
export function useNewChatStart({
  api,
  agentId,
  folderId,
  loose = false,
  choices,
  answers = true,
  active = true,
  onChoose,
}: {
  readonly api: NewChatStartApi;
  readonly agentId: string | null;
  readonly folderId: string | null;
  readonly loose?: boolean;
  readonly choices: StartChoices;
  readonly answers?: boolean;
  /** Out of sight it reads nothing; coming back it reads again, as Settings may have changed. */
  readonly active?: boolean;
  readonly onChoose: (choices: StartChoices) => void;
}): NewChatStart {
  const [store] = useState(() => new NewChatStartStore(api));
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  // Before the frame is painted: another agent never stands beside nothing where its lists are here.
  useLayoutEffect(() => {
    if (active) store.want(agentId ? { agentId, folderId, choices, answers, loose } : null);
  }, [store, agentId, folderId, choices, answers, active, loose]);
  useEffect(() => api.onAgentsChanged?.(() => store.refresh()), [api, store]);
  useEffect(() => () => store.want(null), [store]);
  // Lists that are still another agent's take no choice.
  const mine = view.agentId === agentId;
  const onSetOption = useCallback(
    (id: string, value: ConfigValue) => {
      if (mine) onChoose(withOption(choices, id, value));
    },
    [mine, choices, onChoose],
  );
  const onSetControl = useCallback(
    (change: SessionControlChange) => {
      if (mine) onChoose(withControl(choices, change));
    },
    [mine, choices, onChoose],
  );
  return { ...view, onSetOption, onSetControl };
}
