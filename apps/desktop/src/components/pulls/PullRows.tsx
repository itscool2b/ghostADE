import { BookOpen, ExternalLink, MessageSquarePlus } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { PullGroup, PullRow } from "../../bindings";
import {
  GROUP_TITLES,
  GROUPS,
  isDone,
  pullFacts,
  pullKey,
  type Standing,
  standing,
} from "../../lib/pulls";
import { RowMenu, type RowMenuItem } from "../RowMenu";
import { Fold, Notice, Section, State } from "../settings/SettingsRow";
import { Apart } from "./Apart";

/** So many rows of a part are shown until more are asked for. */
export const ROWS_SHOWN = 40;

/** What a press on a row led to: it waits for an answer, or it could not be done. */
export interface RowPress {
  readonly key: string;
  readonly failed: string | null;
}

/** What a row offers for work that has a chat, or could have one. */
export interface RowActions {
  readonly onOpenChat: (chatId: string) => void;
  /** Opens New chat with it. */
  readonly onStart: () => void;
  /** Opens what it says, as plain text. */
  readonly onRead: () => void;
}

/**
 * One thing of GitHub's or Linear's: its name, which opens what it says, one line of how it stands
 * and what it is, one action and the rest in a menu. Everything in it was written by strangers. It
 * is drawn as text, cut at two lines, and kept apart from the words around it (`<bdi>`), so a
 * title that is written from right to left turns nothing else around.
 */
export function WorkRow({
  testId,
  title,
  source,
  url,
  standing: how,
  facts,
  labels = [],
  chat,
  action,
  another,
  press,
  more = [],
  onOpenChat,
  onStart,
  onRead,
}: RowActions & {
  readonly testId: string;
  readonly title: string;
  /** Where its page is: "GitHub" or "Linear". */
  readonly source: string;
  readonly url: string;
  readonly standing: Standing | null;
  readonly facts: readonly string[];
  readonly labels?: readonly string[];
  readonly chat: PullRow["chat"];
  /** What starting a chat on it is called; nothing, where there is nothing left to work on. */
  readonly action?: string;
  /** What starting one more is called, where there can be more than one. */
  readonly another?: string;
  readonly press: RowPress | null;
  /** What else its menu holds, before the rest. */
  readonly more?: readonly RowMenuItem[];
}) {
  const waits = press !== null && press.failed === null;
  const named = chat?.title && chat.title !== title ? chat.title : null;
  return (
    <li className="g-card-row pulls-row" data-testid={testId}>
      <div className="g-card-text">
        <div>
          <button type="button" className="g-card-name pulls-title" onClick={onRead}>
            <bdi>{title}</bdi>
          </button>
          <p className="g-card-line pulls-line">
            {how ? (
              <State tone={how.tone} className="pulls-standing">
                <span>
                  <Apart words={how.words} />
                </span>
              </State>
            ) : null}
            <span>
              <Apart words={facts} />
            </span>
            {labels.length > 0 ? (
              <span>
                <Apart words={labels} by=", " />
              </span>
            ) : null}
            {named ? (
              <span>
                Chat: <bdi>{named}</bdi>
              </span>
            ) : null}
          </p>
        </div>
      </div>
      <div className="g-card-aside">
        {chat || action ? (
          <button
            type="button"
            className="g-button g-button-outline g-button-28"
            data-testid={chat ? "work-open-chat" : "work-start-chat"}
            disabled={waits}
            aria-busy={waits || undefined}
            // The same words stand on every row: read aloud, they say which one.
            aria-label={`${chat ? "Open chat" : action}: ${title}`}
            onClick={() => (chat ? onOpenChat(chat.id) : onStart())}
          >
            {chat ? "Open chat" : action}
          </button>
        ) : null}
        <RowMenu
          label={`More for ${title}`}
          testId="work-more"
          items={[
            ...more,
            { label: "Read it here", icon: BookOpen, onSelect: onRead },
            ...(chat && another
              ? [{ label: another, icon: MessageSquarePlus, onSelect: onStart }]
              : []),
            { label: `Open on ${source}`, icon: ExternalLink, href: url },
          ]}
        />
      </div>
      {press?.failed ? (
        <Notice tone="danger" role="alert" className="g-card-span" testId="work-failed">
          <p>{press.failed}</p>
        </Notice>
      ) : null}
    </li>
  );
}

/** A card of rows, the first forty until the rest is asked for. */
export function WorkCard<T>({
  rows,
  draw,
  testId,
}: {
  readonly rows: readonly T[];
  readonly draw: (row: T) => ReactNode;
  readonly testId?: string;
}) {
  const [shown, setShown] = useState(ROWS_SHOWN);
  const rest = rows.length - shown;
  return (
    <>
      <ul className="g-card" data-testid={testId}>
        {rows.slice(0, shown).map(draw)}
      </ul>
      {rest > 0 ? (
        <button
          type="button"
          className="g-button g-button-ghost g-button-28 pulls-more"
          data-testid="work-show-more"
          onClick={() => setShown(shown + ROWS_SHOWN)}
        >
          {rest === 1 ? "Show 1 more" : `Show ${Math.min(rest, ROWS_SHOWN)} more`}
        </button>
      ) : null}
    </>
  );
}

interface PullsDrawn {
  readonly rows: readonly PullRow[];
  readonly now: number;
  readonly press: RowPress | null;
  /** What else a pull request's menu offers. */
  readonly more?: (row: PullRow) => readonly RowMenuItem[];
  readonly onOpenChat: (chatId: string) => void;
  readonly onStart: (row: PullRow) => void;
  readonly onRead: (row: PullRow) => void;
}

/** What starting a chat on a pull request is called. One that is over has nothing left to do. */
export const pullAction = (row: PullRow): string | undefined =>
  isDone(row) ? undefined : row.fork ? "Review in a chat" : "Start a chat";

function PullLine({ row, drawn }: { readonly row: PullRow; readonly drawn: PullsDrawn }) {
  const { now, press, more, onOpenChat, onStart, onRead } = drawn;
  return (
    <WorkRow
      testId="pull-row"
      title={row.title}
      source="GitHub"
      url={row.url}
      standing={standing(row)}
      facts={pullFacts(row, now)}
      chat={row.chat}
      action={pullAction(row)}
      // A branch is in one folder at a time, so only what is read beside it has a second chat.
      another={row.fork && !isDone(row) ? "Review in another chat" : undefined}
      press={press?.key === pullKey(row) ? press : null}
      more={more?.(row)}
      onOpenChat={onOpenChat}
      onStart={() => onStart(row)}
      onRead={() => onRead(row)}
    />
  );
}

/** The open pull requests in groups that say what to do. */
export function PullGroups(drawn: PullsDrawn) {
  return GROUPS.map((group: PullGroup) => {
    const rows = drawn.rows.filter((row) => row.group === group);
    return rows.length > 0 ? (
      <Section key={group} title={GROUP_TITLES[group]}>
        <WorkCard
          rows={rows}
          draw={(row) => <PullLine key={pullKey(row)} row={row} drawn={drawn} />}
          testId={`pulls-${group}`}
        />
      </Section>
    ) : null;
  });
}

/** What was merged or closed lately, folded under what is open. */
export function DonePulls(drawn: PullsDrawn) {
  if (drawn.rows.length === 0) return null;
  return (
    <div className="pulls-done">
      <Fold rows summary={`${drawn.rows.length} merged or closed in the last seven days`}>
        <WorkCard
          rows={drawn.rows}
          draw={(row) => <PullLine key={pullKey(row)} row={row} drawn={drawn} />}
          testId="pulls-done"
        />
      </Fold>
    </div>
  );
}
