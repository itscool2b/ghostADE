import { botKind } from "@ghost/ui/graphite";
import { Copy } from "lucide-react";
import type { ReactNode } from "react";
import { linkDay, whereItGoes } from "../../lib/botCard";
import {
  addressMessage,
  type BotHere,
  byHand,
  byHandHere,
  givenWords,
  HERMES_SKILL,
  helperCommand,
  hereCommand,
  hereMessage,
  keyPlace,
  messageText,
  opens,
  ownPage,
  runsHere,
} from "./botMessages";
import { CardFold, Message, RightsFold, Steps, Waiting, Wrong } from "./RemoteBotCardParts";
import { CopyField } from "./RemoteParts";
import { State } from "./SettingsRow";
import type { BotCard } from "./useBotCard";

/*
 * What a bot is given so that it links itself, on the card that links one (RemoteBotCard.tsx): the
 * message, the steps on its own page where it takes none, and the ways round both for a bot that can
 * do neither. Every word a bot is told is in botMessages.ts.
 */

interface Shows {
  readonly card: BotCard;
  /** What the words call the bot. */
  readonly name: string;
}

/** An address that is not there yet keeps its place in the message. */
const COMING = "https://onghost.dev/mcp/\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022";

export function Send({ card, name }: Shows) {
  const { choice } = card;
  if (card.way === "here" && runsHere(choice))
    return <SendHere card={card} name={name} bot={choice} />;
  return <SendAway card={card} name={name} />;
}

/** To a bot that reaches this computer through its address: a message, or the steps on its page. */
function SendAway({ card, name }: Shows) {
  const { choice, given } = card;
  const over = card.view === "ended";
  const page = ownPage(choice);
  const app = opens(choice);
  // An address that is over still stands in its message, so it is seen what ended.
  const message = addressMessage(choice, card.address ?? (over ? card.past : null) ?? COMING);
  const send = (open: boolean) => {
    const at = card.addressed();
    const words = (address: string) =>
      page ? address : messageText(addressMessage(choice, address));
    void card.give(typeof at === "string" ? words(at) : at.then(words), open ? choice : null);
  };
  return (
    <>
      <p className="bot-says" role="status">
        {over
          ? "This address ended. Make another."
          : card.lapsed
            ? `Nobody answered that sign-in in time. Ask ${name} to try again.`
            : givenWords(choice, name, given)}
      </p>
      {page ? (
        <div className="g-plate bot-page" data-over={over ? "" : undefined}>
          <Steps steps={page.steps} />
          {page.note ? <p className="remote-fine">{page.note}</p> : null}
        </div>
      ) : (
        <Message
          message={message}
          over={over}
          onTake={() => {
            card.hand();
            return true;
          }}
        />
      )}
      <Wrong card={card} />
      <GiveRow
        card={card}
        name={name}
        over={over}
        first={app ? (page?.filled ? `Open ${app}` : `Copy and open ${app}`) : "Copy"}
        copies={!page?.filled}
        onGive={() => send(app !== null)}
        onCopy={() => send(false)}
      />
      {over ? null : <ByHand card={card} />}
    </>
  );
}

/**
 * The card's one line to act on: how it stands, and its button. Once that did its part the next step
 * is the bot's, so the button steps down and is there to do the same again. It stays one button from
 * the message to the address that is over, so the keyboard stays on it.
 */
function GiveRow({
  card,
  name,
  over,
  first,
  copies = true,
  onGive,
  onCopy,
}: Shows & {
  /** Nothing is waited for any more. */
  readonly over: boolean;
  /** What it says before it was pressed. */
  readonly first: string;
  /** It says that it copies. */
  readonly copies?: boolean;
  /** Copies it, and opens the bot where it can be opened. */
  readonly onGive: () => void;
  readonly onCopy: () => void;
}) {
  const { given } = card;
  const done = !over && given !== null && given !== "unopened";
  const says = over
    ? "Make another"
    : given === null
      ? first
      : given === "along"
        ? "Open it again"
        : given === "unopened"
          ? "Try again"
          : "Copy again";
  const act = over ? card.open : given === "opened" || given === "copied" ? onCopy : onGive;
  return (
    <div className="bot-foot">
      {over ? <State tone="off">Not linked</State> : <Waiting card={card} name={name} />}
      <button
        className={done ? "g-button" : "g-button g-button-primary"}
        type="button"
        data-autofocus=""
        data-testid={over ? "bot-again" : "bot-give"}
        aria-disabled={card.busy || undefined}
        onClick={act}
      >
        {over || (given === null ? !copies : given === "along" || given === "unopened") ? null : (
          <Copy size={14} aria-hidden="true" />
        )}
        {says}
      </button>
    </div>
  );
}

/** The same without the message: the address, where it goes, and the ways round the sign-in. */
function ByHand({ card }: { readonly card: BotCard }) {
  const { choice, address } = card;
  const hand = byHand(choice, address ?? "");
  return (
    <CardFold summary="Set it up by hand" testId="bot-by-hand" onOpen={card.hand}>
      {address ? (
        <CopyField value={hand.copy} label={hand.label} whole={hand.command} />
      ) : (
        <p className="remote-note">Getting an address…</p>
      )}
      {ownPage(choice) ? null : <Steps steps={hand.steps} />}
      {card.code ? (
        <p className="remote-note">
          If a page asks for a code, it is <code className="bot-exact">{card.code}</code>.
        </p>
      ) : null}
      <Round
        words="Your bot does not finish the sign-in?"
        action="Use a key instead"
        testId="bot-use-key"
        onGo={() => card.goBy("key")}
      />
      {choice === "other" ? (
        <Round
          words="Your bot runs on this computer?"
          action="Use Ghost's helper"
          testId="bot-use-helper"
          onGo={() => card.goBy("helper")}
        />
      ) : null}
    </CardFold>
  );
}

/** A way round, for the one it is for: a line that asks, and where it leads. */
function Round({
  words,
  action,
  testId,
  onGo,
}: {
  readonly words: string;
  readonly action: string;
  readonly testId: string;
  readonly onGo: () => void;
}) {
  return (
    <div className="bot-round">
      <span>{words}</span>
      <button className="g-button g-button-28" type="button" data-testid={testId} onClick={onGo}>
        {action}
      </button>
    </div>
  );
}

/** To a bot on this computer: its message carries Ghost's helper, and copying it makes the link. */
function SendHere({ card, name, bot }: Shows & { readonly bot: BotHere }) {
  const { made, older } = card;
  const over = card.view === "ended";
  const ready = made?.way === "here";
  const at = ready ? made.at : { program: card.program ?? "ghost", file: "\u2026" };
  const send = () =>
    void card.give(
      ready
        ? messageText(hereMessage(bot, at))
        : card.linkHere().then((there) => messageText(hereMessage(bot, there))),
      null,
    );
  const says = over
    ? "This link was removed. Make another."
    : card.given === "copied"
      ? `Copied. Send it to ${name} on this computer.`
      : ready
        ? `The link is made. Send this to ${name} on this computer.`
        : older && card.replace
          ? `Copying this replaces the link from ${linkDay(older.created_at, card.now)}.`
          : `Send this to ${name}. Copying it makes the link.`;
  return (
    <>
      <p className="bot-says" role="status">
        {says}
      </p>
      <Message
        message={hereMessage(bot, at)}
        over={over}
        // Before it is made, what stands here names no file yet: a copy by hand is the card's own.
        onTake={() => {
          if (!ready) send();
          return ready;
        }}
      />
      {ready || over ? null : <RightsFold card={card} />}
      <Wrong card={card} />
      <GiveRow card={card} name={name} over={over} first="Copy" onGive={send} onCopy={send} />
      {over ? null : (
        <CardFold summary="Set it up by hand" testId="bot-by-hand">
          {ready ? (
            <CopyField value={hereCommand(bot, at)} label={`Command for ${name}`} whole />
          ) : (
            <button
              className="g-button g-button-28 bot-make"
              type="button"
              data-testid="bot-make-command"
              aria-disabled={card.busy || undefined}
              onClick={card.command}
            >
              Make the command
            </button>
          )}
          <Steps steps={byHandHere(bot)} />
          {bot === "hermes" ? (
            <>
              <p className="remote-note">Then teach it Ghost:</p>
              <CopyField value={HERMES_SKILL} label="Command that teaches Hermes Ghost" />
            </>
          ) : null}
        </CardFold>
      )}
      <p className="remote-fine">{whereItGoes(botKind(bot), true)}</p>
    </>
  );
}

/** A key, for a bot that cannot sign in: what it may do first, then the key, once. */
export function KeyInstead({ card, name }: Shows) {
  const { made, choice } = card;
  if (made?.way !== "key")
    return (
      <Before
        card={card}
        words="For a bot that cannot sign in. The key works like a password and is shown once."
        goes={whereItGoes(botKind(choice))}
        action="Make a key"
        testId="bot-make-key"
        onMake={card.makeKey}
      />
    );
  const { key } = made;
  return (
    <>
      <p className="remote-note">{keyPlace(choice)}</p>
      <div className="remote-group">
        <Labelled label="Address">
          <CopyField value={key.address} label="Address" />
        </Labelled>
        <Labelled label="Key, shown once">
          <CopyField value={key.key} label="Key" />
        </Labelled>
      </div>
      <CardFold
        summary="One address with the key in it"
        testId="bot-key-url"
        open={choice === "dots"}
      >
        <p className="remote-note">
          For a program that takes an address and nothing else. It works like a password.
        </p>
        <CopyField value={key.url} label="Address with the key in it" />
      </CardFold>
      <After card={card} name={name} />
    </>
  );
}

/** Ghost's helper, for a program on this computer that Ghost does not name. */
export function HelperInstead({ card, name }: Shows) {
  const { made } = card;
  if (made?.way !== "here")
    return (
      <Before
        card={card}
        words="For a program on this computer that starts MCP servers itself: Ghost's helper is one."
        goes={whereItGoes(null, true)}
        action="Make the command"
        testId="bot-make-command"
        onMake={card.command}
      />
    );
  return (
    <>
      <p className="remote-note">
        Add this command where {name} keeps its MCP servers, as a local one (stdio).
      </p>
      <CopyField value={helperCommand(made.at)} label="Command" whole />
      <After card={card} name={name} />
    </>
  );
}

/** Before a link is made without a question: what it is for, what it may do, and the yes. */
function Before({
  card,
  words,
  goes,
  action,
  testId,
  onMake,
}: {
  readonly card: BotCard;
  readonly words: string;
  readonly goes: string;
  readonly action: string;
  readonly testId: string;
  readonly onMake: () => void;
}) {
  return (
    <>
      <p className="remote-note">{words}</p>
      <RightsFold card={card} />
      <p className="remote-fine">{goes}</p>
      <Wrong card={card} />
      <div className="g-dialog-actions">
        <button className="g-button" type="button" onClick={card.goBack}>
          Back
        </button>
        <button
          className="g-button g-button-primary"
          type="button"
          data-autofocus=""
          data-testid={testId}
          aria-disabled={card.busy || undefined}
          onClick={onMake}
        >
          {action}
        </button>
      </div>
    </>
  );
}

/** And after: its first call is what is still to come, and the card need not stay for that. */
function After({ card, name }: Shows) {
  return (
    <div className="g-dialog-actions">
      <span className="bot-stands">
        <Waiting card={card} name={name} />
      </span>
      <button className="g-button g-button-primary" type="button" onClick={card.leave}>
        Done
      </button>
    </div>
  );
}

function Labelled({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="bot-labelled">
      <span aria-hidden="true">{label}</span>
      {children}
    </div>
  );
}
