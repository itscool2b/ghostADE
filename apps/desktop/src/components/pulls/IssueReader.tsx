import { PixelLoader } from "@ghost/ui/graphite";
import { ExternalLink } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { IssuePick, IssueText } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { useClock } from "../../lib/hooks";
import { ago } from "../../lib/plugins/format";
import { givenWords, type PullsApi, shortKey, sourceName } from "../../lib/pulls";
import { Modal } from "../chat/Modal";
import { Notice } from "../settings/SettingsRow";
import { Awaited } from "../whole";
import { Apart } from "./Apart";
import "./pulls.css";

/**
 * What an issue or a pull request says, before an agent is given it: the same words, read by the
 * computer now, as plain text. Strangers wrote them. Nothing in them is a link, a picture or a
 * heading here; its own page is a press away.
 */
export function IssueReader({
  pick,
  api,
  action,
  onAction,
  onClose,
}: {
  readonly pick: IssuePick;
  readonly api: Pick<PullsApi, "read">;
  /** The one thing to do with it from here ("Start a chat"), or nothing where it is only read. */
  readonly action?: string;
  readonly onAction?: () => void;
  readonly onClose: () => void;
}) {
  const [read, setRead] = useState<IssueText | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { source, key, title, pull } = pick;
  const ask = useCallback(() => {
    let gone = false;
    setError(null);
    api.read({ source, key, title, pull }).then(
      (text) => {
        if (!gone) setRead(text);
      },
      (failure) => {
        if (!gone) setError(errorMessage(failure));
      },
    );
    return () => {
      gone = true;
    };
  }, [api, source, key, title, pull]);
  useEffect(ask, [ask]);
  const now = useClock(read !== null, 30_000);
  return (
    <Modal
      title={read?.issue.title || title || shortKey(key)}
      size="lg"
      className="issue-reader"
      onClose={onClose}
    >
      <div className="issue-reader-rows">
        <p className="issue-reader-about">
          <Apart
            words={[
              source === "github" ? key : `${sourceName(source)} ${key}`,
              ...(read?.author ? [`by ${read.author}`] : []),
              ...(read ? [`opened ${ago(read.opened_at, now)}`] : []),
            ]}
          />
        </p>
        {read ? (
          <>
            <div className="issue-reader-text" dir="auto" data-testid="issue-text">
              {read.text}
            </div>
            <p className="issue-reader-about">{givenWords(read)}</p>
          </>
        ) : error ? (
          <Notice
            tone="danger"
            role="alert"
            action={
              <button type="button" className="g-button g-button-outline g-button-28" onClick={ask}>
                Try again
              </button>
            }
          >
            <p>{error}</p>
          </Notice>
        ) : (
          <Awaited>
            <div className="pulls-wait g-slow" role="status" aria-busy="true">
              <PixelLoader />
              <p>Reading it on {sourceName(source)}</p>
            </div>
          </Awaited>
        )}
        <footer className="g-dialog-actions">
          {read ? (
            <a
              className="g-button g-button-ghost"
              href={read.issue.url}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={14} aria-hidden="true" />
              Open on {sourceName(source)}
            </a>
          ) : null}
          {action && onAction ? (
            <button
              type="button"
              className="g-button g-button-primary"
              data-testid="issue-reader-action"
              data-autofocus=""
              onClick={onAction}
            >
              {action}
            </button>
          ) : null}
        </footer>
      </div>
    </Modal>
  );
}
