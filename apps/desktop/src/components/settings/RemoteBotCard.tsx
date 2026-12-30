import { type ReactNode, useEffect, useRef, useState } from "react";
import { type AccountApi, accountApi } from "../../lib/account";
import {
  atStart,
  type BotChoice,
  botOf,
  calledBot,
  calledLink,
  digits,
  letIn,
  whoAsks,
} from "../../lib/botCard";
import { notSo } from "../../lib/botNo";
import { type RemoteApi, remoteApi } from "../../lib/remote";
import { Modal } from "../chat/Modal";
import { SignInForm } from "./RemoteAccount";
import { Approved, Asked, Linked, Refused } from "./RemoteBotAnswer";
import { Pair, WhereSwitch, Wrong } from "./RemoteBotCardParts";
import { RemoteBotPicks } from "./RemoteBotPicks";
import { HelperInstead, KeyInstead, Send } from "./RemoteBotSend";
import { Notice } from "./SettingsRow";
import { type BotCard, type Shown, useBotCard } from "./useBotCard";
import "./remote.css";
import "./remote-bot-card.css";

/** What the card opens on: a bot, the choice of one, or the question that is up, whoever asks. */
export type LinkStart = BotChoice | "choose" | "up";

/**
 * The card that links a bot (docs/remote-sessions.md, "Linking a bot"): one card from the message its
 * person sends it to its first call. It opens on the message, turns to the question by itself once
 * the bot asks, and says "linked" once the bot really called.
 *
 * Whatever opens it (Settings, setup, the palette, the light, the bell) draws it over its own page:
 * what stands behind it is in useBotCard.ts, so a card that was closed is found as it was.
 */
export function LinkBot({
  api = remoteApi,
  account = accountApi,
  start,
  onRemote,
  onClose,
}: {
  readonly api?: RemoteApi;
  readonly account?: AccountApi;
  readonly start: LinkStart;
  /** Leads to Settings' Remote access, where what is linked is removed; absent on that page. */
  readonly onRemote?: () => void;
  readonly onClose: () => void;
}) {
  const [picked, setPicked] = useState<BotChoice | "up" | null>(start === "choose" ? null : start);
  const card = useBotCard({ api, account, start: picked, onClose });
  const { view, bot } = card;
  // A link that was made says itself what it is; until then it is the bot the card is about. One that
  // was made here for a bot Ghost does not name has a name that says nothing.
  const about = bot ? botOf(bot) : card.about;
  const name = bot && (bot.client || bot.kind) ? calledLink(bot) : calledBot(about);
  /** A no that is not done yet: nothing but that is to be looked at. */
  const notYet = view === "refused" && card.no?.stage === "failed";
  const asker = view === "asked" && card.ask ? whoAsks(card.askedFor, card.ask) : null;
  const title = asker?.title ?? titleOf(card, name);
  const block = useRef<HTMLDivElement>(null);

  // The keyboard goes with what is shown: to its next step, or where that is a yes, a key to be
  // kept or nothing at all, to all of it, which says what it is. So nothing that comes by itself
  // puts a button under a hand that was about to press another one.
  const shown = [view, card.made ? "made" : "", notYet ? "not yet" : ""].join(" ");
  useEffect(() => {
    const node = block.current;
    if (!node || shown.startsWith("reading")) return;
    node.closest(".g-dialog-body")?.scrollTo({ top: 0 });
    const next = node.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)");
    (next ?? node).focus({ preventScroll: true });
  }, [shown]);

  return (
    <Modal title={title} className="bot-card" waits={view === "reading"} onClose={card.leave}>
      {PAIRED.has(view) && !notYet ? <Pair bot={about} linked={view === "linked"} /> : null}
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset has a legend, and this has the title. */}
      <div
        ref={block}
        className="bot-card-body"
        role="group"
        aria-label={
          asker && card.ask
            ? `${title}. The number is ${digits(card.ask.number)}. ${asker.warning ?? ""}`
            : title
        }
        tabIndex={-1}
        data-view={view}
      >
        {WHERE.has(view) ? <WhereSwitch card={card} name={name} /> : null}
        <View card={card} name={name} account={account} onRemote={onRemote} onPick={setPicked} />
      </div>
    </Modal>
  );
}

/** Where Ghost and the bot stand over it: everywhere but where something else is to be looked at. */
const PAIRED: ReadonlySet<Shown> = new Set<Shown>([
  "reading",
  "account",
  "remote-access",
  "room",
  "send",
  "ended",
  "approved",
  "linked",
  "refused",
  "failed",
  "helper",
]);

/** Where it is still asked where the bot runs. */
const WHERE: ReadonlySet<Shown> = new Set<Shown>(["send", "ended", "failed", "account"]);

function titleOf({ view, no, older, card, now }: BotCard, name: string): string {
  switch (view) {
    case "choose":
      return "Link a bot";
    case "approved":
      return `Linking ${name}`;
    case "linked":
      return `${atStart(name)} is linked`;
    case "refused":
      if (no?.stage === "failed") return notSo(no, card, name, now).title;
      // The link it had before is as good as it was.
      return older
        ? `${atStart(calledLink(older))} is linked as before`
        : `${atStart(name)} is not linked`;
    case "key":
      return `Link ${name} with a key`;
    default:
      return `Link ${name}`;
  }
}

function View({
  card,
  name,
  account,
  onRemote,
  onPick,
}: {
  readonly card: BotCard;
  readonly name: string;
  readonly account: AccountApi;
  readonly onRemote?: () => void;
  readonly onPick: (bot: BotChoice) => void;
}): ReactNode {
  switch (card.view) {
    case "reading":
      return (
        <p className="bot-says" role="status">
          Checking…
        </p>
      );
    case "choose":
      return (
        <>
          {card.nobody ? (
            <p className="bot-says" role="status">
              That question is over. Ask your bot to sign in again, or pick it here.
            </p>
          ) : null}
          <RemoteBotPicks
            testId="bot-pick"
            focus
            linked={card.status?.bots.map(botOf).filter((bot) => bot !== "other")}
            onPick={onPick}
          />
        </>
      );
    case "account":
      return <SignInForm api={account} focus onChange={card.signedIn} />;
    case "remote-access":
      return <TurnOn card={card} name={name} />;
    case "room":
      return <NoRoom card={card} onRemote={onRemote} />;
    case "send":
    case "ended":
      return <Send card={card} name={name} />;
    case "key":
      return <KeyInstead card={card} name={name} />;
    case "helper":
      return <HelperInstead card={card} name={name} />;
    case "asked":
      return <Asked card={card} />;
    case "approved":
      return <Approved card={card} name={name} />;
    case "linked":
      return <Linked card={card} />;
    case "refused":
      return <Refused card={card} name={name} onRemote={onRemote} />;
    case "failed":
      return <Failed card={card} />;
  }
}

/** Remote access is off, and somebody else would come in with it: the person decides that first. */
function TurnOn({ card, name }: { readonly card: BotCard; readonly name: string }) {
  return (
    <>
      <p className="bot-says">
        Remote access is off, and {name} needs it.
        {card.status ? ` Turning it on also lets back in ${letIn(card.status)}.` : ""}
      </p>
      <Wrong card={card} />
      <div className="g-dialog-actions">
        <button
          className="g-button g-button-primary"
          type="button"
          data-autofocus=""
          data-testid="bot-turn-on"
          aria-disabled={card.busy || undefined}
          onClick={card.turnOn}
        >
          Turn on remote access
        </button>
      </div>
    </>
  );
}

/** Every connection of the plan is taken, and the relay would let no other in. */
function NoRoom({ card, onRemote }: { readonly card: BotCard; readonly onRemote?: () => void }) {
  const limit = card.status?.plan?.limit ?? 0;
  return (
    <>
      <p className="bot-says">
        {limit === 1 ? "The one connection" : `All ${limit} connections`} of your plan{" "}
        {limit === 1 ? "is" : "are"} in use. Remove one{card.plus ? "" : ", or upgrade,"} to link
        another.
      </p>
      <div className="g-dialog-actions">
        <button
          className="g-button g-button-primary"
          type="button"
          data-autofocus=""
          data-testid="bot-no-room"
          onClick={() => {
            card.leave();
            onRemote?.();
          }}
        >
          {onRemote ? "Open Remote access" : "Close"}
        </button>
      </div>
    </>
  );
}

/** There is no address, or it broke: why, and once more. */
function Failed({ card }: { readonly card: BotCard }) {
  const state = card.card?.state;
  return (
    <>
      <Notice tone="danger" role="alert">
        {card.trouble ?? (state?.state === "failed" ? state.reason : "Something went wrong.")}
      </Notice>
      <div className="g-dialog-actions">
        <button
          className="g-button g-button-primary"
          type="button"
          data-autofocus=""
          data-testid="bot-again"
          onClick={card.open}
        >
          Try again
        </button>
      </div>
    </>
  );
}
