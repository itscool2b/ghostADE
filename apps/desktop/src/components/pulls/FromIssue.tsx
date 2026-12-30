import { CircleDot, X } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import type { IssuePick, IssueSearch } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { inTauri } from "../../lib/ipc";
import { type PullsApi, pickOf, problemWords, pullsApi } from "../../lib/pulls";
import { Modal } from "../chat/Modal";
import { closePopover } from "../chat/Popover";
import "./pulls.css";

export const PullsContext = createContext<PullsApi | null>(null);

export function IssueChip({
  pick,
  remove,
}: {
  readonly pick: IssuePick;
  readonly remove?: () => void;
}) {
  return (
    <span className="chat-issue-chip" title={pick.title} data-testid="issue-chip">
      <CircleDot size={14} aria-hidden="true" />
      <span>
        {pick.key}
        {pick.title ? " · " : ""}
        {pick.title}
      </span>
      {remove ? (
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-24"
          aria-label="Remove issue"
          onClick={remove}
        >
          <X size={14} />
        </button>
      ) : null}
    </span>
  );
}

export function FromIssue({
  choose,
  disabled,
}: {
  readonly choose?: (pick: IssuePick) => void;
  readonly disabled: boolean;
}) {
  const api = useContext(PullsContext) ?? (inTauri() ? pullsApi : null);
  const [open, setOpen] = useState(false);
  if (!api || !choose) return null;
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={(event) => {
          closePopover(event.currentTarget);
          setOpen(true);
        }}
      >
        <CircleDot size={16} aria-hidden="true" />
        <span className="picker-choice-copy">
          <strong>From an issue…</strong>
        </span>
      </button>
      {open ? <IssuePicker api={api} close={() => setOpen(false)} choose={choose} /> : null}
    </>
  );
}

function IssuePicker({
  api,
  close,
  choose,
}: {
  readonly api: PullsApi;
  readonly close: () => void;
  readonly choose: (pick: IssuePick) => void;
}) {
  const [words, setWords] = useState("");
  const [value, setValue] = useState<IssueSearch | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setValue(null);
    setError(null);
    const timer = window.setTimeout(
      () => {
        void api.search(words.trim(), null).then(
          (result) => {
            if (active) setValue(result);
          },
          (failure) => {
            if (active) setError(errorMessage(failure));
          },
        );
      },
      words.trim() ? 250 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api, words]);
  return (
    <Modal title="From an issue" onClose={close}>
      <input
        className="g-input"
        type="search"
        aria-label="Find an issue"
        placeholder="Search by title, number or URL"
        value={words}
        onChange={(event) => setWords(event.currentTarget.value)}
      />
      <p className="ui-muted">Ghost quotes the issue and its comments when you send.</p>
      {error ? (
        <p role="alert" className="ui-error">
          {error}
        </p>
      ) : !value ? (
        <p role="status" className="ui-muted g-slow">
          Looking for issues…
        </p>
      ) : (
        <>
          {value.problems.length ? (
            <p className="ui-muted">
              {value.problems.map((item) => problemWords(item, Date.now())).join(" ")}
            </p>
          ) : null}
          {!value.issues.length ? (
            <p>No matching issues. Refresh Issues on the Pull requests page.</p>
          ) : null}
          {value.issues.map(({ issue }) => (
            <button
              key={issue.key}
              className="g-menu-item"
              type="button"
              onClick={() => {
                choose(pickOf(issue));
                close();
              }}
            >
              <IssueChip pick={issue} />
            </button>
          ))}
        </>
      )}
    </Modal>
  );
}
