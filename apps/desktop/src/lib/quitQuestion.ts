import { emit, listen } from "@tauri-apps/api/event";
import { inTauri } from "./ipc";

/**
 * What Rust asks before Ghost closes, or says while it waits (src-tauri/src/quit): which chats and
 * terminals that ends, a commit that is being finished, messages that are not saved yet.
 */
export interface QuitQuestion {
  readonly token: string;
  readonly title: string;
  /** One fact a paragraph, with a blank line between them. */
  readonly message: string;
  /** The choice that goes on at once, such as "Quit now"; `null` where nothing can be hurried. */
  readonly quit: string | null;
  /** The default, focused choice: "Keep Ghost open". */
  readonly keep: string;
}

/**
 * The event names Rust uses (quit/question.rs): the question, that it shows, the choice, that
 * nobody waits for one any more, and that this page is ready to show one.
 */
export const QUIT_QUESTION_EVENT = "auracode-quit-question";
export const QUIT_QUESTION_SHOWN_EVENT = "auracode-quit-question-shown";
export const QUIT_ANSWER_EVENT = "auracode-quit-answer";
export const QUIT_QUESTION_DONE_EVENT = "auracode-quit-question-done";
export const QUIT_QUESTION_READY_EVENT = "auracode-quit-question-ready";

export interface QuitChannel {
  /**
   * Calls `ask` for every question Rust sends, again under its token when its words change, and
   * `done` with a token nobody waits for any more; returns how to stop listening.
   */
  readonly listen: (
    ask: (question: QuitQuestion) => void,
    done: (token: string) => void,
  ) => () => void;
  readonly shown: (token: string) => void;
  readonly answer: (token: string, quit: boolean) => void;
}

export const tauriQuitChannel: QuitChannel = {
  listen: (ask, done) => {
    let stopped = false;
    const stops: (() => void)[] = [];
    Promise.all([
      listen<string>(QUIT_QUESTION_DONE_EVENT, (event) => done(event.payload)),
      listen<QuitQuestion>(QUIT_QUESTION_EVENT, (event) => ask(event.payload)),
    ])
      .then((unlisten) => {
        stops.push(...unlisten);
        if (stopped) for (const stop of stops) stop();
        // One may stand already: this page was loaded again under it.
        else return emit(QUIT_QUESTION_READY_EVENT);
      })
      .catch(() => {
        /* Rust falls back to the system dialog when the question is never shown. */
      });
    return () => {
      stopped = true;
      for (const stop of stops) stop();
    };
  },
  shown: (token) => void emit(QUIT_QUESTION_SHOWN_EVENT, { token }).catch(() => {}),
  answer: (token, quit) => void emit(QUIT_ANSWER_EVENT, { token, quit }).catch(() => {}),
};

/**
 * The open question, one at a time (Rust closes Ghost once at a time; a newer question replaces an
 * older one). Under the token it has, a question takes new words where it stands. The dialog
 * reports that it shows the question once it is on screen, and every way of closing it but the
 * button that goes on keeps Ghost open. Once nobody waits for the answer any more it goes by itself.
 */
export class QuitQuestions {
  #current: QuitQuestion | null = null;
  /** Answered already: new words for it crossed the answer on their way. */
  #answered: string | null = null;
  readonly #listeners = new Set<() => void>();
  readonly #channel: QuitChannel;

  constructor(channel: QuitChannel) {
    this.#channel = channel;
  }

  start(): () => void {
    return this.#channel.listen(
      (question) => {
        if (question.token !== this.#answered) this.#show(question);
      },
      (token) => {
        if (this.#current?.token === token) this.#show(null);
      },
    );
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): QuitQuestion | null => this.#current;

  /** The dialog is on screen: Rust waits for the choice instead of asking natively. */
  shown(token: string): void {
    if (this.#current?.token === token) this.#channel.shown(token);
  }

  answer(token: string, quit: boolean): void {
    if (this.#current?.token !== token) return;
    this.#answered = token;
    this.#channel.answer(token, quit);
    this.#show(null);
  }

  #show(question: QuitQuestion | null): void {
    this.#current = question;
    for (const listener of this.#listeners) listener();
  }
}

/** Whether the native shell can ask: only inside Tauri. */
export function quitQuestionsAvailable(): boolean {
  return inTauri();
}
