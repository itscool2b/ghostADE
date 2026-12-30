import { atStart, digits, whereItGoes, whoAsks } from "../../lib/botCard";
import { useLasting } from "../../lib/hooks";
import { FIRST_WORDS } from "./botMessages";
import { Rights, RightsFold, SayThis, Wrong } from "./RemoteBotCardParts";
import { Notice, State } from "./SettingsRow";
import type { BotCard } from "./useBotCard";

/*
 * The question on the card that links a bot (RemoteBotCard.tsx), and what became of it. Every word
 * about who asks is worked out in lib/botCard.ts, from nothing but what the sign-in saw.
 */

/** A program asks: the number, who it is as far as that is known, and what it would be let do. */
export function Asked({ card }: { readonly card: BotCard }) {
  const { ask, busy } = card;
  if (!ask) return null;
  const asker = whoAsks(card.card?.kind ?? "", ask);
  const wary = asker.warning !== null;
  const waits = busy || undefined;
  const refuse = (
    <button
      key="refuse"
      className={wary ? "g-button g-button-primary" : "g-button"}
      type="button"
      data-testid="bot-refuse"
      aria-disabled={waits}
      onClick={card.refuse}
    >
      Refuse
    </button>
  );
  const approve = (
    <button
      key="approve"
      className={wary ? "g-button" : "g-button g-button-primary"}
      type="button"
      data-testid="bot-approve"
      aria-disabled={waits}
      onClick={card.approve}
    >
      {wary ? "Approve anyway" : "Approve"}
    </button>
  );
  return (
    <>
      <div className="bot-number" data-testid="bot-number">
        <strong>
          <span aria-hidden="true">{ask.number}</span>
          <span className="sr-only">{digits(ask.number)}</span>
        </strong>
        <p>
          {card.again ? "This is another sign-in than before. " : ""}
          {asker.number} {asker.known}
        </p>
      </div>
      {asker.warning ? <Notice tone="warning">{asker.warning}</Notice> : null}
      {wary ? (
        <RightsFold card={card} />
      ) : (
        <div>
          <h3>What it can do</h3>
          <Rights card={card} />
        </div>
      )}
      <p className="remote-fine">{whereItGoes(asker.bot)}</p>
      <Wrong card={card} />
      <div className="g-dialog-actions">
        <button
          className="g-button bot-different"
          type="button"
          data-testid="bot-different"
          aria-disabled={waits}
          onClick={card.different}
        >
          The number is different
        </button>
        {wary ? [approve, refuse] : [refuse, approve]}
      </div>
    </>
  );
}

/** How long a bot may take for its first call before it is said what to look at. */
const SLOW_MS = 30_000;

/** It is approved, or its link was made: its first call is what is still to come. */
export function Approved({ card, name }: { readonly card: BotCard; readonly name: string }) {
  const slow = useLasting(true, SLOW_MS);
  // A link that was made without a question has nobody who signed in for it.
  const asked = !card.bot || (card.bot.client ?? null) !== null;
  return (
    <>
      <p className="bot-says" role="status">
        <State tone="amber">
          {asked
            ? `Approved. ${atStart(name)} is signing in.`
            : `The link is made. ${atStart(name)} has not called yet.`}
        </State>
      </p>
      {slow ? (
        <>
          <p className="remote-note" role="status">
            Nothing came yet. Look at {name}: it may wait for you there. If it does not, ask it:
          </p>
          <div className="g-card">
            <SayThis words={FIRST_WORDS[0] ?? ""} />
          </div>
          <Wrong card={card} />
          <div className="g-dialog-actions">
            <button className="g-button" type="button" onClick={card.open}>
              Start over
            </button>
            {asked ? (
              <button
                className="g-button"
                type="button"
                data-testid="bot-use-key"
                onClick={() => card.goBy("key")}
              >
                Use a key instead
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  );
}

/** Its first call came: what to say to it, each line copied by one press. */
export function Linked({ card }: { readonly card: BotCard }) {
  // The message asks it to look into the inbox first. What else was given it asks for nothing.
  const inbox = card.given !== null && card.made?.way !== "key";
  return (
    <>
      <p className="bot-says">
        <State tone="green">
          {inbox ? "It just asked what needs you." : "Its first call just came."}
        </State>
      </p>
      <div>
        <h3>Say this to it</h3>
        <div className="g-card" data-testid="bot-first-words">
          {FIRST_WORDS.map((words) => (
            <SayThis key={words} words={words} />
          ))}
        </div>
      </div>
      <div className="g-dialog-actions">
        <button
          className="g-button g-button-primary"
          type="button"
          data-testid="bot-done"
          onClick={card.leave}
        >
          Done
        </button>
      </div>
    </>
  );
}

/** No link came of it: refused, or the number was another one. */
export function Refused({ card }: { readonly card: BotCard }) {
  const { strange } = card;
  const again = (
    <button
      key="again"
      className={strange ? "g-button g-button-primary" : "g-button"}
      type="button"
      data-autofocus={strange ? "" : undefined}
      data-testid="bot-again"
      onClick={card.open}
    >
      Make a new address
    </button>
  );
  const done = (
    <button
      key="done"
      className={strange ? "g-button" : "g-button g-button-primary"}
      type="button"
      data-autofocus={strange ? undefined : ""}
      data-testid="bot-done"
      onClick={card.leave}
    >
      Done
    </button>
  );
  return (
    <>
      {strange ? (
        <Notice tone="warning">
          Somebody else may have opened this address, so Ghost ended it. Nothing was linked.
        </Notice>
      ) : (
        <p className="bot-says">You refused it, and nothing was linked.</p>
      )}
      <Wrong card={card} />
      <div className="g-dialog-actions">{strange ? [done, again] : [again, done]}</div>
    </>
  );
}
