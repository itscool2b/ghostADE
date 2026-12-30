import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  AccountStatus,
  RemoteBot,
  RemoteBotKey,
  RemoteBotRights,
  RemoteStatus,
} from "../../bindings";
import { type AccountApi, NOBODY } from "../../lib/account";
import {
  alive,
  askOf,
  type BotChoice,
  becameOf,
  botOf,
  type CardView,
  calledBot,
  calledLink,
  cardState,
  cardView,
  choiceOf,
  kindOf,
  linkedBefore,
  soonOver,
  whoAsks,
} from "../../lib/botCard";
import { afterNo, drawnOn, noes, noStage, stillOpen, useNoes } from "../../lib/botNo";
import { coherent, rightsOf, USUAL_RIGHTS } from "../../lib/botRights";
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

/** The id of the question that is up, if one is. */
const askedIn = (status: RemoteStatus | null): string | null => askOf(status?.card)?.id ?? null;

/** The link that a yes to the question on the card renews: its bot had signed in there before. */
const renewedBy = (status: RemoteStatus | null): RemoteBot | null =>
  (askOf(status?.card) && status?.bots.find((bot) => bot.id === status.card?.renews)) || null;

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
  /** The question this card is about after a no to it. What was said is in lib/botNo.ts. */
  const [refused, setRefused] = useState<string | null>(null);
  const said = useNoes();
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

  /** What the computer said last, which is drawn a moment later: a press can come before that. */
  const latest = useRef<RemoteStatus | null>(null);
  /** How often it said something unasked. */
  const told = useRef(0);
  const hear = useCallback((next: RemoteStatus) => {
    latest.current = next;
    setStatus(next);
  }, []);
  /**
   * Takes the answer to what is asked for now. Every change is also told unasked, and the two ways
   * keep no order: an answer that was overtaken by news is older than that, and is not drawn.
   */
  const answer = useCallback(() => {
    const before = told.current;
    return (next: RemoteStatus) => {
      if (told.current === before) hear(next);
    };
  }, [hear]);

  useEffect(() => {
    let live = true;
    const stop = api.subscribe((next) => {
      told.current += 1;
      if (live) hear(next);
    });
    const take = answer();
    api.status().then(
      (first) => {
        if (live) take(first);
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
  }, [api, hear, answer]);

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
  const asking = askedIn(status);
  // Begun with what is up by then: a card for this bot is shown again, and not drawn anew. So is a
  // no that is not done yet: whichever it is where the bell led here, else the one said on that card.
  if (status && start !== null && start !== begun) {
    const same = start !== "up" && card?.kind === kindOf(start);
    const undone = said.find(
      (one) =>
        (start === "up" || (same && one.ask.id === card.question?.ask)) &&
        stillOpen(one, becameOf(status, one.ask.id)),
    );
    setBegun(start);
    setAsks(card ? choiceOf(card.kind) : null);
    setRefused(undone?.ask.id ?? null);
    setMine(start === "up" || undone !== undefined || (same && alive(card, Date.now())));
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

  /** The no this card is about: to the question that is up, or to the one it was said to last. */
  const no = said.find((one) => one.ask.id === (asking ?? refused)) ?? null;
  /** What became of that question, or of the one the card had, by the computer's own word. */
  const question = becameOf(status, no?.ask.id ?? card?.question?.ask ?? "");
  const stage = no && noStage(no, question);

  // The time is read while it changes what the card says, and never once nothing runs out.
  const waits = card?.state.state === "opening" || card?.state.state === "waiting";
  const [last, setLast] = useState(false);
  const now = useClock(waits || stage === "failed", last ? EACH_SECOND_MS : SELDOM_MS);
  const soon = card && waits ? soonOver(card, now) : null;
  const ending = soon !== null;
  useEffect(() => setLast(ending), [ending]);

  // -------------------------------------------------------------------------- what it shows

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
          replace,
          now,
        });
  const view = ((): Shown => {
    // A key is shown once: it stays until its bot has it, whatever comes meanwhile.
    if (made?.way === "key" && says !== "linked") return "key";
    // A no comes before all the rest until it is done. Its question is not offered again, and stands
    // as it was answered until the computer has said what became of it.
    if (stage === "ending") return "asked";
    if (stage === "failed") return "refused";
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

  /** The link that a no has not ended yet, by the computer's own word. */
  const kept = no && question?.state === "approved" ? question.bot : null;

  // The link a card leads to is remembered: a card ends sooner than its bot may take to call.
  const state = cardState(card, now);
  const leads = mine && (state?.state === "approved" || state?.state === "linked") ? state.bot : "";
  useEffect(() => {
    if (leads) setLink(leads);
  }, [leads]);

  /**
   * Runs what a press asked for. What goes wrong is said under it, and nothing else changes. A second
   * press meanwhile asks for nothing new. A no does not come through here: nothing keeps it back.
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
  const readLast = useRef<string | null>(null);
  /** The question that was answered here, from the press on. */
  const answered = useRef<string | null>(null);
  // Before it can be seen: a press that was on its way comes right with it.
  useLayoutEffect(() => {
    const read = readLast.current;
    readLast.current = asking;
    if (asking === read) return;
    const unanswered = read !== null && answered.current !== read;
    setAgain(asking !== null && unanswered);
    setLapsed(asking === null && unanswered);
    if (asking === null) return;
    since.current = performance.now();
    // What was chosen for one is not chosen for the next, and what went wrong before is over. One
    // whose bot had a link before stands as that link does: a yes sets all of it.
    const renews = renewedBy(latest.current);
    setRights(renews ? rightsOf(renews) : USUAL_RIGHTS);
    setReplace(true);
    setError(null);
    setTrouble(null);
  }, [asking]);

  /** The bot the card is about by now: a question may be another one's than it was opened for. */
  const about = no ? choiceOf(no.kind) : ask || (mine && card) ? choiceOf(card?.kind) : choice;
  const renews = renewedBy(status);
  /** Somebody asks who does not fit the bot of the card: nothing is given up for that one. */
  const stranger = card && ask ? whoAsks(card.kind, ask).prepared === "refuse" : false;
  // The link that came of this card is no older one, except for the question that comes after it.
  const older =
    status && !stranger && !renews
      ? linkedBefore(
          kindOf(about),
          status.bots.filter((bot) => ask !== null || bot.id !== link),
        )
      : null;
  const replaces = replace && older ? older.id : null;

  /**
   * Yes to the question that is drawn, and to no other: nothing is sent once another one took its
   * place or a no was said to it, and not for a press that was meant for what stood there before.
   * What was pressed before it comes first.
   */
  const approve = async () => {
    const yes = asking;
    if (!yes || answered.current === yes || performance.now() - since.current < SETTLES_MS) return;
    while (running.current) await running.current;
    if (askedIn(latest.current) !== yes || answered.current === yes || noes.has(yes)) return;
    answered.current = yes;
    await act(async () => {
      const take = answer();
      try {
        const next = await api.answerBotAsk(yes, true, coherent(rights), replaces);
        if (noes.has(yes)) return;
        take(next);
        setMine(true);
      } catch (failure) {
        // What became of a question after a no is not for the yes to say.
        if (noes.has(yes)) throw DROPPED;
        answered.current = null;
        throw failure;
      }
    });
  };
  /** The no that was said last here, until it is known whether it is done. */
  const saying = useRef<Promise<boolean> | null>(null);
  /**
   * No to the question that is drawn, at once and whatever else is under way. With `strange` the
   * number on the page is another one. What becomes of it is the computer's to say.
   */
  const refuse = (strange: boolean) => {
    const drawn = no ?? drawnOn(card);
    if (!drawn) return;
    const { id } = drawn.ask;
    const first = !noes.has(id);
    const done = noes.say(api, drawn, strange, answer());
    if (!first) return;
    saying.current = done;
    answered.current = id;
    setRefused(id);
    setMine(true);
    setError(null);
  };

  // -------------------------------------------------------------------------- an address

  const turnOn = useCallback(async () => {
    if (enabled) return;
    if (nothing) turnedOn.current = true;
    const take = answer();
    take(await api.setEnabled(true));
  }, [api, enabled, nothing, answer]);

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
      let take = answer();
      if (!known) return take(await api.status());
      // A bot on this computer is given no address.
      if (way === "here") return take(await api.closeBotCard());
      await turnOn();
      take = answer();
      const next = await api.openBotCard(kind);
      if (left.current) await end();
      else {
        setMine(true);
        take(next);
      }
    } catch (failure) {
      setTrouble(message(failure));
    } finally {
      opening.current = false;
    }
  }, [api, kind, known, way, turnOn, end, answer]);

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
    // A local link neither needs nor enables Remote access. Retire any unused address the
    // card opened before its owner chose this computer.
    if (turnedOn.current && nothing && !seen.current) await end();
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
    if (no && stage !== "ended") {
      // The no is with the computer. Its card is left to it, and closed only once that is done.
      const { code } = no;
      void saying.current?.then((done) => (done ? end(code) : undefined)).catch(() => {});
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

  /** The link that was made, once it is on the list. */
  const bot = status?.bots.find((one) => one.id === (kept ?? link)) ?? null;
  // It says itself what it is; until there is one it is the bot the card is about. One that was made
  // here for a bot Ghost does not name has a name that says nothing.
  const name = bot && (bot.client || bot.kind) ? calledLink(bot) : calledBot(about);

  return {
    status,
    card,
    view,
    way,
    changeWay,
    choice,
    /** The bot on the card, and what the words call it. */
    about: bot ? botOf(bot) : about,
    name,
    nobody,
    /** The question on the card, also while the no to it is under way, and the bot it is for. */
    ask: stage === "ending" && no ? no.ask : ask,
    askedFor: no?.kind ?? card?.kind ?? "",
    again,
    lapsed,
    /** The no that was said here, as far as it is by now, and what is so after one. */
    no: no && stage ? { ...no, stage } : null,
    after: afterNo(no, question, name, now),
    made,
    given,
    trouble,
    error,
    busy: slow,
    soon,
    now,
    program,
    bot,
    plus: who?.plan === "plus",
    signedIn: setWho,
    rights,
    setRights,
    renews,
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
    endAgain: () => no && noes.again(api, no.ask.id, answer()),
    linkHere,
    /** The same link for a command that is run by hand: nothing is copied yet. */
    command: () => void act(async () => void (await linkHere())),
    goBy,
    goBack,
    makeKey: () => void makeKey(),
    leave,
  };
}
