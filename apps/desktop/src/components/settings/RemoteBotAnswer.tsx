import { atStart, calledBot, choiceOf, digits, whereItGoes, whoAsks } from "../../lib/botCard";
import { type Refusal, stillThere } from "../../lib/botRefusal";
import { useLasting, useMediaQuery } from "../../lib/hooks";
import { FIRST_WORDS } from "./botMessages";
import { Rights, RightsFold, SayThis, Wrong } from "./RemoteBotCardParts";
import { Notice, State } from "./SettingsRow";
import type { BotCard } from "./useBotCard";

/*
 * The question on the card that links a bot (RemoteBotCard.tsx), and what became of it. Every word
 * about who asks is worked out in lib/botCard.ts, from nothing but what the sign-in saw.
 */

/** Where a question that says a word of doubt still has room for the rows of what it would be let do. */
const ROOM = "(min-height: 760px)";

/**
 * A program asks: the number, who it is as far as that is proven, and what it would be let do. The
 * filled button is the answer that fits what is known of it: neither is, while nothing proves it.
 */
export function Asked({ card }: { readonly card: BotCard }) {
  const { ask, no } = card;
  const room = useMediaQuery(ROOM);
  // The question stands as it was answered while the no to it is under way.
  const ending = no?.stage === "ending";
  const slow = useLasting(ending);
  if (!ask) return null;
  const asker = whoAsks(card.askedFor, ask);
  const { prepared } = asker;
  // A no is never kept back, not by a yes that is under way either.
  const refuse = (
    <button
      key="refuse"
      className={prepared === "refuse" ? "g-button g-button-primary" : "g-button"}
      type="button"
      data-testid="bot-refuse"
      onClick={card.refuse}
    >
      {slow && !no?.strange ? "Refusing…" : "Refuse"}
    </button>
  );
  const approve = (
    <button
      key="approve"
      className={prepared === "approve" ? "g-button g-button-primary" : "g-button"}
      type="button"
      data-testid="bot-approve"
      aria-disabled={card.busy || ending || undefined}
      onClick={card.approve}
    >
      {prepared === "refuse" ? "Approve anyway" : "Approve"}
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
      {asker.warning ? (
        <Notice tone="warning" testId="bot-warning">
          {asker.warning}
        </Notice>
      ) : null}
      {prepared === "approve" || (prepared === null && room) ? (
        <div>
          <h3>What it can do</h3>
          <Rights card={card} />
        </div>
      ) : (
        <RightsFold card={card} />
      )}
      <p className="remote-fine">{whereItGoes(asker.bot)}</p>
      <Wrong card={card} />
      <div className="g-dialog-actions">
        <button
          className="g-button bot-different"
          type="button"
          data-testid="bot-different"
          onClick={card.different}
        >
          {slow && no?.strange ? "Ending the address…" : "The number is different"}
        </button>
        {prepared === "refuse" ? [approve, refuse] : [refuse, approve]}
        <span className="sr-only" role="status">
          {slow ? (no?.strange ? "Ending the address…" : "Refusing…") : ""}
        </span>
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

/** What is so after a no that did not work, in the words of the card and of what tells of it. */
export function notSo(
  no: Refusal,
  name: string,
): { readonly title: string; readonly words: string } {
  switch (stillThere(no, Date.now())) {
    case "link":
      return {
        title: `${atStart(name)} is still linked`,
        words:
          "It was approved before Ghost could stop it, and the link could not be taken back. It works until that is done.",
      };
    case "address": {
      const until = new Date(no.until).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      });
      return {
        title: "This address still works",
        words: `Ghost could not end it. This address works until ${until}. Nothing is linked unless you approve it.`,
      };
    }
    case "question":
      return {
        title: "It is not refused yet",
        words:
          "Ghost could not refuse it. Nothing is linked unless you approve it, and the question ends by itself soon.",
      };
  }
}

/** The no is not so: what is still there, why, and once more. Ghost goes on trying by itself too. */
function NotSo({
  card,
  no,
  name,
  onRemote,
}: {
  readonly card: BotCard;
  readonly no: Refusal;
  readonly name: string;
  readonly onRemote?: () => void;
}) {
  return (
    <>
      <Notice tone="danger" role="alert" testId="bot-not-so">
        {notSo(no, name).words}
      </Notice>
      {no.why ? <p className="remote-fine">{no.why}</p> : null}
      <div className="g-dialog-actions">
        {no.link && onRemote ? (
          <button
            className="g-button"
            type="button"
            onClick={() => {
              card.leave();
              onRemote();
            }}
          >
            Open Remote access
          </button>
        ) : null}
        <button
          className="g-button g-button-primary"
          type="button"
          data-autofocus=""
          data-testid="bot-end-again"
          aria-disabled={no.again || undefined}
          onClick={card.endAgain}
        >
          {no.again ? "Trying…" : "Try again"}
        </button>
      </div>
    </>
  );
}

/** What went with a no that came after a yes. */
const gone = (no: Refusal): string =>
  `${no.undone ? " The link that was made for it is gone again." : " Nothing was linked."}${
    no.lost ? ` So is the one you had: link ${calledBot(choiceOf(no.kind))} again.` : ""
  }`;

/**
 * No link came of it: refused, or the number was another one. It is said only once the computer
 * said it (lib/botRefusal.ts); until then what is so instead.
 */
export function Refused({
  card,
  name,
  onRemote,
}: {
  readonly card: BotCard;
  readonly name: string;
  readonly onRemote?: () => void;
}) {
  const { no } = card;
  if (no && no.stage !== "ended")
    return <NotSo card={card} no={no} name={name} onRemote={onRemote} />;
  const strange = no?.strange ?? false;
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
      {no && strange ? (
        <Notice tone="warning" testId="bot-so">
          Somebody else may have opened this address, so Ghost ended it.{gone(no)}
        </Notice>
      ) : (
        <p className="bot-says" data-testid="bot-so">
          {no ? "You refused it." : "It was refused."}
          {no ? gone(no) : " Nothing was linked."}
        </p>
      )}
      <Wrong card={card} />
      <div className="g-dialog-actions">{strange ? [done, again] : [again, done]}</div>
    </>
  );
}
