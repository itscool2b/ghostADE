import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountStatus, RemoteBotKey, RemoteBotRights, RemoteStatus } from "../../bindings";
import { type AccountApi, NOBODY } from "../../lib/account";
import {
  alive,
  askOf,
  type BotChoice,
  type CardView,
  cardState,
  cardView,
  choiceOf,
  kindOf,
  linkedBefore,
  soonOver,
} from "../../lib/botCard";
import { refusals, useRefusals } from "../../lib/botRefusal";
import { coherent, USUAL_RIGHTS } from "../../lib/botRights";
import { copyText } from "../../lib/clipboard";
import { useClock, useLasting } from "../../lib/hooks";
import type { RemoteApi, RemoteProject } from "../../lib/remote";
import { type Given, type HereAt, runsHere } from "./botMessages";
import { message } from "./RemoteParts";

/*
 * What stands behind the card that links a bot (RemoteBotCard.tsx): what the computer says of it,
 * what the person chose in it, and what a press does. Nothing here is drawn.
 */

/**
 * What was asked for in place of the sign-in: a key, or for a bot on this computer that Ghost does
 * not name its helper. Each is shown before it is made and after.
 */
export type Instead = "key" | "helper";

/** What the card shows: what the computer says of it (`cardView`), and what only this window knows. */
export type Shown =
  | CardView
  /** Which bot it is to be. */
  | "choose"
  | Instead;

/** Where the bot runs: on this computer, which it reaches by itself, or anywhere else. */
export type Way = "here" | "away";

/** What was made without a question: a command for a bot on this computer, or a key. */
export type Made =
  | { readonly way: "here"; readonly at: HereAt }
  | { readonly way: "key"; readonly key: RemoteBotKey };

/**
 * The addresses that were given out from this window. One that somebody may be using by now lives
 * on when its card is closed; one that nobody has ends with it.
 */
const handed = new Set<string>();

/** A press right after a question came was meant for what stood there before. */
const SETTLES_MS = 700;

/** How often the time is read: while an address has minutes left, and in the last of them. */
const SELDOM_MS = 10_000;
const EACH_SECOND_MS = 1000;

/** How much reaches this computer from outside, all of it together. */
const added = (status: RemoteStatus): number =>
  status.devices.length + status.bots.length + status.automations.length;

/** An address that is still to come, for what was pressed before it did. */
interface Coming {
  readonly promise: Promise<string>;
  readonly keep: (address: string) => void;
  readonly fail: (why: unknown) => void;
}

/** Why nothing came of a press that the person themselves went away from. It is not said. */
const DROPPED = Symbol("dropped");

function coming(): Coming {
  let keep: Coming["keep"] = () => {};
  let fail: Coming["fail"] = () => {};
  const promise = new Promise<string>((done, not) => {
    keep = done;
    fail = not;
  });
  promise.catch(() => {});
  return { promise, keep, fail };
}

export type BotCard = ReturnType<typeof useBotCard>;

/**
 * `start` is the bot the card is for, `"up"` for the question that is up, whoever asks, and nothing
 * while a bot is still being chosen.
 *
 * Asking for an address turns remote access on, as pairing a device does; closing the card before
 * anything was given out puts it back as it was.
 */
export function useBotCard({
  api,
  account,
  start,
  onClose,
}: {
  readonly api: RemoteApi;
  readonly account: AccountApi;
  readonly start: BotChoice | "up" | null;
  readonly onClose: () => void;
}) {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  /** The Ghost account as the site says now, and how it stood when it last answered here. */
  const [who, setWho] = useState<AccountStatus | null>(null);
  const [before] = useState(() => account.standing?.() ?? null);
  const [unheard, setUnheard] = useState(false);
  const [projects, setProjects] = useState<readonly RemoteProject[]>([]);
  /** The bots Ghost finds on this computer; nothing until it has looked. */
  const [found, setFound] = useState<readonly string[] | null>(null);
  const [program, setProgram] = useState<string | null>(null);
  const [chosenWay, setChosenWay] = useState<Way | null>(null);

  /** What the card was last begun for, and the bot of the question that was up then. */
  const [begun, setBegun] = useState<BotChoice | "up" | null>(null);
  const [asks, setAsks] = useState<BotChoice | null>(null);
  /** The card that is up is this one's: opened, found up or answered here. */
  const [mine, setMine] = useState(false);
  /** The link that came of it. */
  const [link, setLink] = useState<string | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [given, setGiven] = useState<Given | null>(null);
  const [instead, setInstead] = useState<Instead | null>(null);
  /** The question this card said no to. What becomes of that is in lib/botRefusal.ts. */
  const [refused, setRefused] = useState<string | null>(null);
  const nos = useRefusals();
  /** Why there is no address, in a sentence. */
  const [trouble, setTrouble] = useState<string | null>(null);
  /** Why what was just pressed did not happen. The card stays as it is. */
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A press that takes its time says so. One that is answered at once does not. */
  const slow = useLasting(busy);
  const [rights, setRights] = useState<RemoteBotRights>(USUAL_RIGHTS);
  const [replace, setReplace] = useState(true);

  const opening = useRef(false);
  /** What a press set going, until it is over. */
  const running = useRef<Promise<void> | null>(null);
  const left = useRef(false);
  /** The address stood there to be read, on its own: whoever saw it may have written it down. */
  const seen = useRef(false);
  /** Remote access was off with nothing to let in, and is on because of this card. */
  const turnedOn = useRef(false);

  // -------------------------------------------------------------------------- what is so

  // What the computer said last is what counts: an answer to the first question may come after it.
  useEffect(() => {
    let live = true;
    let told = false;
    const stop = api.subscribe((next) => {
      told = true;
      if (live) setStatus(next);
    });
    api.status().then(
      (first) => {
        if (live && !told) setStatus(first);
      },
      (failure) => {
        if (live) setTrouble(message(failure));
      },
    );
    api.projects().then(
      (value) => {
        if (live) setProjects(value);
      },
      () => {},
    );
    return () => {
      live = false;
      stop();
    };
  }, [api]);

  // Asked of the site as the page asks it (RemotePanel.tsx): now, and when the window comes back.
  useEffect(() => {
    let live = true;
    const ask = () =>
      account.status().then(
        (value) => {
          if (!live) return;
          setWho(value);
          setUnheard(false);
        },
        () => {
          if (live) setUnheard(true);
        },
      );
    void ask();
    const stop = account.subscribe((value) => {
      if (live) setWho(value);
    });
    window.addEventListener("focus", ask);
    return () => {
      live = false;
      stop();
      window.removeEventListener("focus", ask);
    };
  }, [account]);

  const card = status?.card ?? null;
  const ask = askOf(card);
  const asking = ask?.id ?? null;
  // Begun with what is up by then: a card for this bot is shown again, and not drawn anew.
  if (status && start !== null && start !== begun) {
    setBegun(start);
    setAsks(card ? choiceOf(card.kind) : null);
    setMine(start === "up" || (card?.kind === kindOf(start) && alive(card, Date.now())));
  }
  const choice = start === "up" ? (asks ?? "other") : (start ?? "other");
  const kind = kindOf(choice);

  const local = runsHere(choice);
  useEffect(() => {
    if (!local) return;
    let live = true;
    api.botsHere().then(
      (value) => {
        if (live) setFound(value);
      },
      () => {
        if (live) setFound([]);
      },
    );
    api.localProgram().then(
      (value) => {
        if (live) setProgram(value);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, local]);
  /** Where the bot runs; nothing while Ghost still looks for it here. */
  const way: Way | null = local
    ? (chosenWay ?? (found === null ? null : found.includes(kind) ? "here" : "away"))
    : "away";

  const nothing = status !== null && added(status) === 0;
  const enabled = status?.enabled ?? false;
  // As the page has it: before the site was ever asked, nobody is signed in where nothing reaches
  // this computer yet. Once it cannot be asked, the relay says what it wants.
  const stands = who ?? before ?? (nothing && !enabled && !unheard ? NOBODY : null);
  const heard = who !== null || before !== null || unheard;

  // The time is read while it changes what the card says, and never once nothing runs out.
  const waits = card?.state.state === "opening" || card?.state.state === "waiting";
  const [last, setLast] = useState(false);
  const now = useClock(waits, last ? EACH_SECOND_MS : SELDOM_MS);
  const soon = card && waits ? soonOver(card, now) : null;
  const ending = soon !== null;
  useEffect(() => setLast(ending), [ending]);

  // -------------------------------------------------------------------------- what it shows

  /**
   * The no this card is about: to the question that is up, to the one it was said to here, or one
   * from before that is not so yet, whose address or link is still there.
   */
  const no =
    nos.find((one) => one.ask.id === (asking ?? refused)) ??
    (mine
      ? nos.find(
          (one) =>
            one.stage !== "ended" &&
            (one.link !== null || (one.code !== "" && one.code === card?.code)),
        )
      : undefined) ??
    null;
  /** It was opened for a question, and nobody asks any more. */
  const nobody = start === "up" && begun === "up" && !card && asks === null;
  const says: CardView =
    (way === null || begun !== start) && !ask
      ? "reading"
      : cardView({
          status,
          account: stands,
          kind,
          mine,
          link,
          here: way === "here",
          now,
        });
  const view = ((): Shown => {
    // A key is shown once: it stays until its bot has it, whatever comes meanwhile.
    if (made?.way === "key" && says !== "linked") return "key";
    // A no that is not so yet comes before all the rest. Its question is not offered again, and
    // stands as it was answered until the computer has said what became of it.
    if (no?.stage === "ending") return "asked";
    if (no?.stage === "failed") return "refused";
    // Then a question, before all that only this window knows.
    if (says === "asked" && !no) return "asked";
    if (start === null || nobody) return "choose";
    // A link that is there is said to be there, whatever was refused before it.
    if (no && says !== "approved" && says !== "linked") return "refused";
    if (instead && says !== "linked") return instead;
    if (trouble !== null) return "failed";
    // What was copied for a bot on this computer stays, to be copied again, until it calls.
    if (made && says === "approved") return "send";
    return says;
  })();

  // The link a card leads to is remembered: a card ends sooner than its bot may take to call.
  const state = cardState(card, now);
  const leads = mine && (state?.state === "approved" || state?.state === "linked") ? state.bot : "";
  useEffect(() => {
    if (leads) setLink(leads);
  }, [leads]);

  /**
   * Runs what a press asked for. What goes wrong is said under it, and nothing else changes. A second
   * press meanwhile asks for nothing new. An answer to a question does not come through here as it
   * is: a yes waits for its turn (`approve`), and a no is never kept back (`refuse`).
   */
  const act = useCallback((action: () => Promise<void>): Promise<void> => {
    if (running.current) return running.current;
    setBusy(true);
    setError(null);
    const run = (async () => {
      try {
        await action();
      } catch (failure) {
        if (failure !== DROPPED) setError(message(failure));
      } finally {
        running.current = null;
        setBusy(false);
      }
    })();
    running.current = run;
    return run;
  }, []);

  // -------------------------------------------------------------------------- a question

  /** Another question took the place of one that was still being read. */
  const [again, setAgain] = useState(false);
  /** A question ended without an answer, and its address is still up. */
  const [lapsed, setLapsed] = useState(false);
  const since = useRef(0);
  const question = useRef<string | null>(null);
  const answered = useRef<string | null>(null);
  useEffect(() => {
    const read = question.current;
    question.current = asking;
    if (asking === read) return;
    const unanswered = read !== null && answered.current !== read;
    setAgain(asking !== null && unanswered);
    setLapsed(asking === null && unanswered);
    if (asking === null) return;
    since.current = performance.now();
    // What was chosen for one is not chosen for the next, and what went wrong before is over.
    setRights(USUAL_RIGHTS);
    setReplace(true);
    setError(null);
    setTrouble(null);
  }, [asking]);

  /** The bot the card is about by now: a question may be another one's than it was opened for. */
  const about = no ? choiceOf(no.kind) : ask || (mine && card) ? choiceOf(card?.kind) : choice;
  const older = status
    ? linkedBefore(
        kindOf(about),
        status.bots.filter((bot) => bot.id !== link),
      )
    : null;
  const replaces = replace && older ? older.id : null;

  /**
   * Yes to the question on the card: not to one that came under the hand that moment. What was
   * pressed before it comes first, and a no that is said while it waits is what counts.
   */
  const approve = async () => {
    const yes = asking;
    if (!yes || performance.now() - since.current < SETTLES_MS) return;
    while (running.current) await running.current;
    if (question.current !== yes || answered.current === yes || refusals.has(yes)) return;
    await act(async () => {
      const next = await api.answerBotAsk(yes, true, coherent(rights), replaces);
      answered.current = yes;
      setMine(true);
      setStatus(next);
    });
  };
  /**
   * No, whatever else is under way. With `strange` the number on the page is another one, and the
   * address somebody else may have ends with the question.
   */
  const refuse = (strange: boolean) => {
    if (no) {
      if (strange) refusals.stranger(no.ask.id);
      return;
    }
    if (!status || !asking) return;
    answered.current = asking;
    setRefused(asking);
    setMine(true);
    setError(null);
    refusals.refuse({ api, status, strange, after: running.current, heard: setStatus });
  };

  // -------------------------------------------------------------------------- an address

  const turnOn = useCallback(async () => {
    if (enabled) return;
    if (nothing) turnedOn.current = true;
    setStatus(await api.setEnabled(true));
  }, [api, enabled, nothing]);

  /**
   * Closes the card, and puts remote access back where the card alone turned it on for nothing. With
   * a `code` that is some time after it was left: only that card is closed, and not under a question.
   */
  const end = useCallback(
    async (code: string | null = null) => {
      let next = code === null ? await api.closeBotCard() : await api.status();
      if (code !== null && next.card?.code === code && !askOf(next.card))
        next = await api.closeBotCard();
      if (turnedOn.current && !next.card && added(next) === 0) await api.setEnabled(false);
    },
    [api],
  );

  /** The card from its beginning, with an address of its own, which ends the one before. */
  const known = status !== null;
  const open = useCallback(async () => {
    if (opening.current) return;
    opening.current = true;
    seen.current = false;
    // Not a word is left of what became of the one before.
    setTrouble(null);
    setError(null);
    setRefused(null);
    setLapsed(false);
    setInstead(null);
    setMine(false);
    setLink(null);
    setMade(null);
    setGiven(null);
    try {
      if (!known) return setStatus(await api.status());
      // A bot on this computer is given no address.
      if (way === "here") return setStatus(await api.closeBotCard());
      await turnOn();
      const next = await api.openBotCard(kind);
      if (left.current) await end();
      else {
        setMine(true);
        setStatus(next);
      }
    } catch (failure) {
      setTrouble(message(failure));
    } finally {
      opening.current = false;
    }
  }, [api, kind, known, way, turnOn, end]);

  // The card opens on what the bot is given, so its address is asked for as soon as it can be.
  const wants = view === "send" && way === "away" && !mine && heard;
  useEffect(() => {
    if (wants) void open();
  }, [wants, open]);

  // Until the relay has it, the computer may yet have to draw another one.
  const up = mine && state?.state === "waiting" ? card : null;
  const address = up?.address ?? null;
  const code = up?.code ?? null;
  const upCode = useRef<string | null>(null);
  upCode.current = code;
  /** The last one there was, for a message whose address is over. */
  const past = useRef<string | null>(null);
  if (address) past.current = address;
  const awaited = useRef<Coming>(undefined);
  /** The address, now or in a moment: a press may be quicker than the relay. */
  const addressed = (): string | Promise<string> => {
    if (address) return address;
    awaited.current ??= coming();
    return awaited.current.promise;
  };
  const lost = trouble !== null || view === "ended";
  useEffect(() => {
    if (address) awaited.current?.keep(address);
    else if (lost) awaited.current?.fail(new Error("There is no address yet. Try again."));
    else return;
    awaited.current = undefined;
  }, [address, lost]);

  /** Somebody may have the address from here on. */
  const hand = () => {
    seen.current = true;
    if (upCode.current) handed.add(upCode.current);
  };

  /**
   * Hands over what the bot needs: on the clipboard first, within the press, and then the bot is
   * opened (`opens`, its kind), with the same in its box where it takes it.
   */
  const give = (text: string | Promise<string>, opens: string | null) =>
    act(async () => {
      try {
        await copyText(text);
      } catch {
        // It is the words that never came, or the clipboard that refused them.
        await text;
        throw new Error("Could not copy. Select the text and copy it instead.");
      }
      setLapsed(false);
      if (way === "away") hand();
      if (opens === null) return setGiven("copied");
      try {
        setGiven((await api.openBot(opens, await text)) ? "along" : "opened");
      } catch {
        setGiven("unopened");
      }
    });

  // ------------------------------------------------------------------- without a question

  const changeWay = (next: Way) => {
    if (next === way) return;
    setChosenWay(next);
    setTrouble(null);
    setError(null);
    setGiven(null);
    if (!made) return;
    // What was made for the other way is on the list, and is offered to be replaced.
    setMade(null);
    setLink(null);
    setMine(false);
  };

  /** The link of a bot on this computer, made with the press that asks for its command. */
  const linkHere = async (): Promise<HereAt> => {
    if (made?.way === "here") return made.at;
    await turnOn();
    const { bot, program, file } = await api.linkBotHere(kind, coherent(rights), replaces);
    const at = { program, file };
    setMine(true);
    setLink(bot);
    setMade({ way: "here", at });
    return at;
  };

  /** Another way in than the sign-in. It takes the place of an approved link that never came through. */
  const goBy = (other: Instead) => {
    awaited.current?.fail(DROPPED);
    awaited.current = undefined;
    setInstead(other);
    setError(null);
    if (view !== "approved") return;
    setLink(null);
    setMine(false);
  };
  const goBack = () => {
    setInstead(null);
    setError(null);
  };
  const makeKey = () =>
    act(async () => {
      await turnOn();
      const key = await api.makeBotKey(kind, coherent(rights), replaces);
      setMine(true);
      setLink(key.bot);
      setMade({ way: "key", key });
    });

  // -------------------------------------------------------------------------- the end

  const leave = () => {
    left.current = true;
    if (no && no.stage !== "ended") {
      // The no goes on by itself. What is left to do here comes after it.
      const { ask, code } = no;
      void refusals
        .ended(ask.id)
        .then(() => end(code))
        .catch(() => {});
      return onClose();
    }
    const now = cardState(card, Date.now())?.state;
    // A question stays for the bell and the phone, an approved bot is on its way in, and an address
    // somebody has is good until its time is over.
    const goesOn =
      now === "asked" ||
      now === "approved" ||
      ((now === "opening" || now === "waiting") &&
        card !== null &&
        (seen.current || handed.has(card.code)));
    if (!goesOn && ((card && mine) || turnedOn.current)) void end().catch(() => {});
    onClose();
  };

  return {
    status,
    card,
    view,
    way,
    changeWay,
    choice,
    about,
    nobody,
    /** The question on the card, also while the no to it is under way, and the bot it is for. */
    ask: no?.stage === "ending" ? no.ask : ask,
    askedFor: no?.kind ?? card?.kind ?? "",
    again,
    lapsed,
    no,
    made,
    given,
    trouble,
    error,
    busy: slow,
    soon,
    now,
    program,
    /** The link that was made, once it is on the list. */
    bot: status?.bots.find((one) => one.id === (no?.link ?? link)) ?? null,
    plus: who?.plan === "plus",
    signedIn: setWho,
    rights,
    setRights,
    older,
    replace,
    setReplace,
    projects,
    address,
    past: past.current,
    code,
    addressed,
    hand,
    give,
    open: () => void open(),
    turnOn: () => void act(turnOn),
    approve: () => void approve(),
    refuse: () => refuse(false),
    different: () => refuse(true),
    endAgain: () => no && refusals.again(no.ask.id),
    linkHere,
    /** The same link for a command that is run by hand: nothing is copied yet. */
    command: () => void act(async () => void (await linkHere())),
    goBy,
    goBack,
    makeKey: () => void makeKey(),
    leave,
  };
}
