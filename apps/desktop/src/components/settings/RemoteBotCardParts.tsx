import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { Check, Copy } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type BotChoice, linkDay } from "../../lib/botCard";
import { rightsOf, rightsToSee } from "../../lib/botRights";
import { copyText } from "../../lib/clipboard";
import { bringIntoView } from "../../lib/hooks";
import { remaining } from "../../lib/remote";
import { type BotMessage, messageText, type Part, runsHere, type Step } from "./botMessages";
import { ChoiceMark } from "./RemoteBotPicks";
import { RemoteRights, RightRow } from "./RemoteRights";
import { State, Switch } from "./SettingsRow";
import type { BotCard, Way } from "./useBotCard";

/*
 * What the card that links a bot is made of, whatever it shows (RemoteBotCard.tsx): the ghost and the
 * bot with the line between them, the message, what a link may do, and how the card stands.
 */

/** What is longer than this is a command, and stands on a line of its own as far as it goes. */
const LINE = 64;

/** Words with something exact among them, set apart as it is to be used. */
function Parts({ parts }: { readonly parts: Step }) {
  if (typeof parts === "string") return parts;
  return parts.map((part: Part, at) =>
    typeof part === "string" ? (
      part
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a sentence never change places.
      <code key={at} className="bot-exact" data-long={part.exact.length > LINE ? "" : undefined}>
        {part.exact}
      </code>
    ),
  );
}

export function Steps({ steps }: { readonly steps: readonly Step[] }) {
  return (
    <ol className="g-numbered">
      {steps.map((step, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: steps in a fixed order.
        <li key={at}>
          <Parts parts={step} />
        </li>
      ))}
    </ol>
  );
}

/** Longer than any card is open. */
const FOR_GOOD_S = 86_400;

/**
 * Ghost and the bot, and the line between them: dotted until there is a link, then whole and blue,
 * drawn once. The ghost floats everywhere else; here it stands still and looks at the bot.
 */
export function Pair({ bot, linked }: { readonly bot: BotChoice; readonly linked: boolean }) {
  const ghost = useRef<GhostHandle>(null);
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (mark.current) ghost.current?.watch(mark.current, FOR_GOOD_S);
  }, []);
  return (
    <div className="bot-pair" aria-hidden="true">
      <Ghost ref={ghost} className="bot-pair-ghost" calm />
      <svg className="bot-pair-line" viewBox="0 0 112 4" aria-hidden="true" focusable="false">
        {linked ? (
          <path className="bot-pair-whole" d="M1 2H111" pathLength={1} />
        ) : (
          <path className="bot-pair-dots" d="M2 2H112" />
        )}
      </svg>
      <span ref={mark} className="bot-pair-mark">
        <ChoiceMark bot={bot} size={48} />
      </span>
    </div>
  );
}

const squashed = (text: string): string => text.replace(/\s+/g, "");

/**
 * The message as the person sends it: theirs, so it stands as one of their own does in a chat. Some
 * of it copies as it is selected, and all of it as it is sent, with its numbers.
 */
export function Message({
  message,
  over = false,
  onTake,
}: {
  readonly message: BotMessage;
  /** The address in it is over. */
  readonly over?: boolean;
  /** It was copied by hand: whether that is all there is to do, or the card does it itself. */
  readonly onTake: () => boolean;
}) {
  const { opening, points, closing } = message;
  return (
    <div
      className="bot-message"
      data-testid="bot-message"
      data-over={over ? "" : undefined}
      onCopy={(event) => {
        const picked = squashed(window.getSelection()?.toString() ?? "");
        if (!picked) return;
        if (!onTake()) return event.preventDefault();
        if (picked !== squashed(event.currentTarget.textContent ?? "")) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", messageText(message));
      }}
    >
      <p>{opening}</p>
      <ol>
        {points.map((point, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the points of a message are in order.
          <li key={at}>
            <Parts parts={point} />
          </li>
        ))}
      </ol>
      <p>{closing}</p>
    </div>
  );
}

/** What went wrong with the last press, under what was pressed. */
export function Wrong({ card }: { readonly card: BotCard }) {
  return card.error ? (
    <p className="ui-error" role="alert">
      {card.error}
    </p>
  ) : null;
}

const WAYS: readonly (readonly [Way, string])[] = [
  ["here", "On this computer"],
  ["away", "Somewhere else"],
];

/** Where a bot runs that can run anywhere: a quiet switch, set to where Ghost found it. */
export function WhereSwitch({ card }: { readonly card: BotCard }) {
  if (!runsHere(card.choice) || !card.way) return null;
  return (
    <fieldset className="g-segmented bot-where">
      <legend className="sr-only">Where {card.name} runs</legend>
      {WAYS.map(([way, label]) => (
        <label key={way} className="g-segment">
          <input
            type="radio"
            name="bot-where"
            data-testid={`bot-where-${way}`}
            checked={card.way === way}
            onChange={() => card.changeWay(way)}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

/**
 * What the link may do, and under it the link that was there before. One that is renewed stands here
 * with everything it has: what its person sees is what it may do from then on.
 */
export function Rights({ card }: { readonly card: BotCard }) {
  const { older, renews } = card;
  const replaces = older ? `Replace the link from ${linkDay(older.created_at, card.now)}` : "";
  return (
    <RemoteRights
      rights={card.rights}
      projects={card.projects}
      ids={renews ? rightsToSee(rightsOf(renews)) : undefined}
      onChange={card.setRights}
    >
      {renews ? (
        <RightRow
          name={`Renews the link from ${linkDay(renews.created_at, card.now)}`}
          line={renews.signed_out?.reason ?? "Its bot signs in again at the address it had."}
        />
      ) : null}
      {older ? (
        <RightRow
          name={replaces}
          line={card.replace ? "The old one stops working." : "Both of them work."}
        >
          <Switch
            label={replaces}
            checked={card.replace}
            disabled={false}
            testId="bot-replace"
            onChange={card.setReplace}
          />
        </RightRow>
      ) : null}
    </RemoteRights>
  );
}

/** The same folded, where a link is made without a question, or where there is no room for it. */
export function RightsFold({ card }: { readonly card: BotCard }) {
  return (
    <CardFold
      summary={card.renews ? "What it can do, as before" : "What it can do"}
      testId="bot-rights-fold"
    >
      <Rights card={card} />
    </CardFold>
  );
}

/** What is there for the one who looks for it. In a low window it opens under the edge: it is shown. */
export function CardFold({
  summary,
  testId,
  open,
  onOpen,
  children,
}: {
  readonly summary: string;
  readonly testId: string;
  /** Open from the start. */
  readonly open?: boolean;
  readonly onOpen?: () => void;
  readonly children: ReactNode;
}) {
  return (
    <details
      className="g-fold bot-fold"
      data-testid={testId}
      open={open}
      onToggle={(event) => {
        if (!event.currentTarget.open) return;
        onOpen?.();
        bringIntoView(event.currentTarget);
      }}
    >
      <summary>{summary}</summary>
      <div className="bot-fold-body">{children}</div>
    </details>
  );
}

/** How the card stands while the next step is the bot's, at the other end of the button's line. */
export function Waiting({ card }: { readonly card: BotCard }) {
  if (card.status?.link.state === "offline")
    return <State tone="amber">Not connected. Trying again.</State>;
  if (card.way === "away" && !card.made && !card.address)
    return (
      <State tone="off" className="g-slow">
        Getting an address…
      </State>
    );
  return (
    <State tone="amber">
      {card.soon === null ? (
        `Waiting for ${card.name}`
      ) : (
        <span className="bot-left">Waiting · {remaining(card.now + card.soon, card.now)} left</span>
      )}
    </State>
  );
}

/** How long a copied line says so. */
const SAID_MS = 1600;

/** One line to say to a bot: the whole of it is the button that copies it. */
export function SayThis({ words }: { readonly words: string }) {
  const [state, setState] = useState<"ready" | "copied" | "failed">("ready");
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(reset.current), []);
  const copy = async () => {
    clearTimeout(reset.current);
    try {
      await copyText(words);
      setState("copied");
    } catch {
      setState("failed");
    }
    reset.current = setTimeout(() => setState("ready"), SAID_MS);
  };
  return (
    <button
      type="button"
      className="bot-say"
      data-state={state === "ready" ? undefined : state}
      onClick={() => void copy()}
    >
      <span>
        <span className="sr-only">Copy: </span>
        {words}
      </span>
      <span className="bot-say-end">
        <span aria-live="polite">
          {state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : ""}
        </span>
        {state === "copied" ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
      </span>
    </button>
  );
}
