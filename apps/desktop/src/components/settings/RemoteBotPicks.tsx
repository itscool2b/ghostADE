import { BotMark } from "@ghost/ui/bot-mark";
import { ASSISTANTS } from "@ghost/ui/graphite";
import { Bot, Check } from "lucide-react";
import type { RemoteBot } from "../../bindings";
import { type BotChoice, botOf } from "../../lib/botCard";

/** The mark of a bot, or the plain glyph of one Ghost does not name. */
export function ChoiceMark({ bot, size }: { readonly bot: BotChoice; readonly size: number }) {
  return bot === "other" ? (
    <span className="bot-glyph" style={{ width: `${size}px`, height: `${size}px` }}>
      <Bot size={Math.round(size / 2)} aria-hidden="true" />
    </span>
  ) : (
    <BotMark bot={bot} size={size} />
  );
}

/** The mark of a link in a list: its bot's, or the plain glyph other rows wear. */
export function LinkMark({ link }: { readonly link: Pick<RemoteBot, "name" | "kind" | "client"> }) {
  const bot = botOf(link);
  return bot === "other" ? <Bot size={18} /> : <BotMark bot={bot} size={36} />;
}

const CHOICES: readonly {
  readonly id: BotChoice;
  readonly name: string;
  readonly about?: string;
}[] = [...ASSISTANTS, { id: "other", name: "Another", about: "Any that takes MCP" }];

/**
 * Every bot a link can be made for, each a tile that opens its card at once: Settings' Bots page
 * with nothing linked, the choice behind "Link a bot", and setup's step.
 */
export function RemoteBotPicks({
  linked = [],
  small = false,
  disabled = false,
  focus = false,
  testId,
  onPick,
}: {
  /** The ones that are linked already: they can be linked again. */
  readonly linked?: readonly BotChoice[];
  /** Three to a row in a narrow column, where each says its name alone. */
  readonly small?: boolean;
  readonly disabled?: boolean;
  /** The choice is what its dialog opens on. */
  readonly focus?: boolean;
  /** What each is found by in a check: `<testId>-grok`. */
  readonly testId: string;
  readonly onPick: (bot: BotChoice) => void;
}) {
  return (
    <ul className="bot-picks" data-small={small || undefined}>
      {CHOICES.map(({ id, name, about }, at) => {
        const has = linked.includes(id);
        return (
          <li key={id} data-hint={`bot-${id}`}>
            <button
              className="bot-pick"
              type="button"
              data-testid={`${testId}-${id}`}
              data-autofocus={focus && at === 0 ? "" : undefined}
              disabled={disabled}
              onClick={() => onPick(id)}
            >
              <ChoiceMark bot={id} size={small ? 24 : 32} />
              <span className="bot-pick-text">
                <strong>{name}</strong>
                {has ? <span>Linked</span> : about && !small ? <span>{about}</span> : null}
              </span>
              {has && !small ? (
                <Check className="bot-pick-linked" size={16} aria-hidden="true" />
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
