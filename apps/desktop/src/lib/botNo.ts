import { useSyncExternalStore } from "react";
import type { RemoteBotAsk, RemoteBotCard, RemoteStatus } from "../bindings";
import { type AskedOn, askOf, askState, atStart, nothingCame } from "./botCard";
import { USUAL_RIGHTS } from "./botRights";
import type { RemoteApi } from "./remote";

/*
 * A no to a program that asks to be linked (docs/remote-sessions.md, "Linking a bot").
 *
 * What a no does is the computer's to decide and to remember: it ends the question and a link that a
 * yes made for it meanwhile, it can be said again as often as it takes, and the computer says whether
 * it is done. Here is only what this window asked it for and what it answered. It is kept beside the
 * card, so that one that was closed meanwhile is found as it was.
 */

/** A question as it stands on the screen, which is the one that is answered. */
export interface Drawn extends AskedOn {
  readonly ask: RemoteBotAsk;
  /** The bot its card was for. */
  readonly kind: string;
  /** When its address is over by itself. */
  readonly until: number;
}

/** The question on a card, for its answer. */
export function drawnOn(card: RemoteBotCard | null | undefined): Drawn | null {
  const ask = askOf(card);
  return card && ask ? { ask, kind: card.kind, code: card.code, until: card.expires_at } : null;
}

export interface No extends Drawn {
  /** The number on the page was another one. */
  readonly strange: boolean;
  /** On its way; done, by the computer's own word; or not done. */
  readonly stage: "ending" | "ended" | "failed";
  /** Why it is not done, as the computer says it. */
  readonly why: string | null;
  /** The question is over, and only its address could not be ended. */
  readonly address: boolean;
  /** What was not done is asked for once more. */
  readonly again: boolean;
}

/** What a no needs of the computer. */
export type NoApi = Pick<RemoteApi, "answerBotAsk" | "closeBotCard">;

/** Takes what the computer said. */
type Hear = (status: RemoteStatus) => void;

export class Noes {
  readonly #said = new Map<string, No>();
  readonly #listeners = new Set<() => void>();
  #all: readonly No[] = [];

  readonly subscribe = (changed: () => void): (() => void) => {
    this.#listeners.add(changed);
    return () => this.#listeners.delete(changed);
  };

  /** Every no that was said in this window, the last one first. */
  readonly all = (): readonly No[] => this.#all;

  /** Whether the question was refused here, however far that is: it takes no yes any more. */
  has(ask: string): boolean {
    return this.#said.has(ask);
  }

  /**
   * Says no to `drawn`, at once and whatever else is under way. Said twice it is one no, and the
   * number was another one if either of them says so. Resolves with whether it is done.
   */
  async say(api: NoApi, drawn: Drawn, strange: boolean, hear: Hear): Promise<boolean> {
    const said = this.#said.get(drawn.ask.id);
    if (!said) {
      const no = {
        ...drawn,
        strange,
        stage: "ending",
        why: null,
        address: false,
        again: false,
      } as const;
      return this.#send(api, no, hear);
    }
    if (strange && !said.strange) this.#set({ ...said, strange });
    return said.stage === "ended";
  }

  /** The same once more, for one that was not done. */
  again(api: NoApi, ask: string, hear: Hear): void {
    const said = this.#said.get(ask);
    if (said?.stage === "failed" && !said.again)
      void this.#send(api, { ...said, again: true }, hear);
  }

  #set(no: No): void {
    this.#said.set(no.ask.id, no);
    this.#all = [...this.#said.values()].reverse();
    for (const listener of [...this.#listeners]) listener();
  }

  async #send(api: NoApi, no: No, hear: Hear): Promise<boolean> {
    this.#set(no);
    const { id } = no.ask;
    let done = false;
    let over = false;
    let why: string | null = null;
    try {
      const status = await api.answerBotAsk(id, false, USUAL_RIGHTS, null);
      hear(status);
      // It is done where the computer says so of this very question, and nowhere else.
      over = nothingCame(askState(status.card, no));
      if (over) {
        // The address goes with its card.
        hear(await api.closeBotCard());
        done = true;
      }
    } catch (failure) {
      why = failure instanceof Error && failure.message ? failure.message : "Something went wrong.";
    }
    const strange = this.#said.get(id)?.strange ?? no.strange;
    const stage = done ? "ended" : "failed";
    this.#set({ ...no, strange, stage, why, address: over && !done, again: false });
    return done;
  }
}

/** The noes of this window. */
export const noes = new Noes();

export const useNoes = (store: Noes = noes): readonly No[] =>
  useSyncExternalStore(store.subscribe, store.all, store.all);

/**
 * How far a no is, with what the computer says by now. One it could not do can be done since: its
 * question was refused somewhere else, or its time is over.
 */
export function noStage(no: No, card: RemoteBotCard | null | undefined): No["stage"] {
  if (no.stage !== "failed" || no.address) return no.stage;
  return nothingCame(askState(card, no)) ? "ended" : "failed";
}

/** What is so while a no is not done, wherever that is said. `name` is the bot's. */
export function notSo(
  no: No,
  card: RemoteBotCard | null | undefined,
  name: string,
  now: number,
): { readonly title: string; readonly words: string } {
  if (askState(card, no)?.state === "approved")
    return {
      title: `${atStart(name)} is still linked`,
      words:
        "It was approved before Ghost could stop it, and the link could not be taken back. It works until that is done.",
    };
  if ((no.strange || no.address) && no.code !== "" && no.until > now) {
    const until = new Date(no.until).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    return {
      title: "This address still works",
      words: `Ghost could not end it. This address works until ${until}. Nothing is linked unless you approve it.`,
    };
  }
  return {
    title: "It is not refused yet",
    words:
      "Ghost could not refuse it. Nothing is linked unless you approve it, and the question ends by itself soon.",
  };
}
