import { useSyncExternalStore } from "react";
import type { RemoteBotAsk, RemoteBotCard, RemoteBotQuestion, RemoteStatus } from "../bindings";
import { askOf, atStart, becameOf, nothingLeft } from "./botCard";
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
export interface Drawn {
  readonly ask: RemoteBotAsk;
  /** The bot its card was for. */
  readonly kind: string;
  /** The code of its address; empty where it came by the one everybody has. */
  readonly code: string;
  /** When that address is over by itself. */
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
  /** Why it is not done, where the call itself failed. */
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
      over = nothingLeft(becameOf(status, id));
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
 * How far a no is, with what became of its question by now (`becameOf`). One that was not done with
 * its call can be done since: the computer goes on with it by itself.
 */
export function noStage(no: No, question: RemoteBotQuestion | null): No["stage"] {
  if (no.stage !== "failed" || no.address) return no.stage;
  return nothingLeft(question) ? "ended" : "failed";
}

/**
 * Whether somebody could still come in by what a no was said to: it is on its way, or was not done.
 * A link the computer is ending by itself is no such thing. Nothing can be done with it any more.
 */
export const stillOpen = (no: No, question: RemoteBotQuestion | null): boolean =>
  noStage(no, question) !== "ended" && question?.state !== "ending";

/** What is so after a no, as it is told. */
export interface AfterNo {
  /** Nothing is left of the question. Nothing else is said to be over. */
  readonly done: boolean;
  /** What is so instead, while it is not done. */
  readonly title: string | null;
  readonly words: string;
  /** What it waits for, or why it could not be done. */
  readonly why: string | null;
  /** Somebody could still come in by what is left of it. */
  readonly open: boolean;
}

/**
 * What is so after a no, wherever that is said. `no` is what this window knows of it, and nothing
 * where it was said somewhere else; `question` is what the computer says of it; `name` is the bot's.
 */
export function afterNo(
  no: No | null,
  question: RemoteBotQuestion | null,
  name: string,
  now: number,
): AfterNo {
  const strange = no?.strange ?? false;
  const done = no ? noStage(no, question) === "ended" : nothingLeft(question);
  if (done) {
    // A link was there for a moment: that is not hidden.
    const linked = question?.state === "ended";
    const who = no ? "You refused it" : "It was refused";
    const words = strange
      ? `Somebody else may have opened this address${linked ? ". It was approved before Ghost could stop it, so Ghost ended that link as well. Nothing is left of it." : ", so Ghost ended it. Nothing was linked."}`
      : linked
        ? `${who} after it was approved, so Ghost ended the link. Nothing is left of it.`
        : `${who}. Nothing was linked.`;
    return { done, title: null, words, why: null, open: false };
  }
  const why = question?.reason ?? no?.why ?? null;
  if (question?.state === "ending")
    return {
      done,
      title: "Ghost is still ending the link",
      words:
        "It was approved before Ghost could stop it. Nothing can be done with the link any more, and Ghost goes on until all of it is ended.",
      why,
      open: false,
    };
  if (question?.state === "approved")
    return {
      done,
      title: `${atStart(name)} is still linked`,
      words:
        "It was approved before Ghost could stop it, and the link could not be taken back. It works until that is done.",
      why,
      open: true,
    };
  if (no && (no.strange || no.address) && no.code !== "" && no.until > now) {
    const until = new Date(no.until).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    return {
      done,
      title: "This address still works",
      words: `Ghost could not end it. This address works until ${until}. Nothing is linked unless you approve it.`,
      why,
      open: true,
    };
  }
  return {
    done,
    title: "It is not refused yet",
    words:
      "Ghost could not refuse it. Nothing is linked unless you approve it, and the question ends by itself soon.",
    why,
    open: true,
  };
}
