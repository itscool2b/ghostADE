import { KeyRound, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import type { IssueRow, LinearState } from "../../bindings";
import { issueFacts, problemWords, sourceName } from "../../lib/pulls";
import { RowMenu } from "../RowMenu";
import { Select } from "../Select";
import { Card, Notice, Row, Section } from "../settings/SettingsRow";
import { type RowPress, WorkCard, WorkRow } from "./PullRows";

/** What can be done about Linear from the page. */
export interface LinearActions {
  /** Opens the dialog that takes a key. */
  readonly onKey: () => void;
  readonly onForget: () => void;
  readonly onTeam: (team: string | null) => void;
  readonly onMore: () => void;
  readonly onAsk: () => void;
}

/** The issues, those that are the person's first, then what is open around them, then Linear's. */
export function IssueSections({
  assigned,
  open,
  linear,
  hidden,
  state,
  asking,
  now,
  press,
  actions,
  onOpenChat,
  onStart,
  onRead,
}: {
  readonly assigned: readonly IssueRow[];
  readonly open: readonly IssueRow[];
  readonly linear: readonly IssueRow[];
  /** "Only mine" leaves out what Linear has. */
  readonly hidden: boolean;
  readonly state: LinearState;
  readonly asking: boolean;
  readonly now: number;
  readonly press: RowPress | null;
  readonly actions: LinearActions;
  readonly onOpenChat: (chatId: string) => void;
  readonly onStart: (row: IssueRow) => void;
  readonly onRead: (row: IssueRow) => void;
}) {
  const draw = (row: IssueRow) => {
    const key = `${row.issue.source}:${row.issue.key}`;
    const { facts, labels } = issueFacts(row, now);
    return (
      <WorkRow
        key={key}
        testId="issue-row"
        title={row.issue.title}
        source={sourceName(row.issue.source)}
        url={row.issue.url}
        standing={null}
        facts={facts}
        labels={labels}
        chat={row.chat}
        action="Start a chat"
        another="Start another chat"
        press={press?.key === key ? press : null}
        onOpenChat={onOpenChat}
        onStart={() => onStart(row)}
        onRead={() => onRead(row)}
      />
    );
  };
  return (
    <>
      {assigned.length > 0 ? (
        <Section title="Assigned to you">
          <WorkCard rows={assigned} draw={draw} testId="issues-assigned" />
        </Section>
      ) : null}
      {open.length > 0 ? (
        <Section title="Open in your projects">
          <WorkCard rows={open} draw={draw} testId="issues-open" />
        </Section>
      ) : null}
      <LinearSection
        rows={linear}
        hidden={hidden}
        state={state}
        asking={asking}
        now={now}
        draw={draw}
        actions={actions}
      />
    </>
  );
}

const MINE = "";

/** Linear's part: a row that offers it, or its issues, whose they are and what stands in the way. */
function LinearSection({
  rows,
  hidden,
  state,
  asking,
  now,
  draw,
  actions,
}: {
  readonly rows: readonly IssueRow[];
  readonly hidden: boolean;
  readonly state: LinearState;
  readonly asking: boolean;
  readonly now: number;
  readonly draw: (row: IssueRow) => ReactNode;
  readonly actions: LinearActions;
}) {
  if (state.workspace === null)
    return (
      <Section title="Linear">
        <Card testId="linear-off">
          <Row
            title="Issues from Linear"
            detail={
              state.unavailable ??
              "With a key of yours, the issues assigned to you there stand here too."
            }
          >
            {state.unavailable ? null : (
              <button
                type="button"
                className="g-button g-button-outline g-button-28"
                data-testid="linear-add-key"
                onClick={actions.onKey}
              >
                Add a key
              </button>
            )}
          </Row>
        </Card>
      </Section>
    );
  const team = state.teams.find(({ id }) => id === state.team);
  return (
    <Section
      title="Linear"
      note={
        <>
          {team ? (
            <>
              The open issues of <bdi>{team.name}</bdi>
            </>
          ) : (
            "The open issues assigned to you"
          )}{" "}
          in <bdi>{state.workspace}</bdi>
          {state.person ? (
            <>
              , with the key of <bdi>{state.person}</bdi>
            </>
          ) : null}
          .
        </>
      }
      action={
        <div className="g-card-aside">
          {state.teams.length > 0 ? (
            <Select
              className="g-select pulls-team"
              aria-label="Whose issues to list"
              data-testid="linear-team"
              value={state.team ?? MINE}
              onChange={(event) => actions.onTeam(event.currentTarget.value || null)}
            >
              <option value={MINE}>Assigned to me</option>
              {state.teams.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          ) : null}
          <RowMenu
            label="More for Linear"
            testId="linear-more"
            items={[
              { label: "Use another key", icon: KeyRound, onSelect: actions.onKey },
              {
                label: "Remove the key",
                icon: Trash2,
                danger: true,
                onSelect: actions.onForget,
                testId: "linear-remove-key",
              },
            ]}
          />
        </div>
      }
    >
      {state.problem ? (
        <Notice
          tone="warning"
          testId="linear-problem"
          action={
            state.problem.kind === "signed_out" ? (
              <button
                type="button"
                className="g-button g-button-outline g-button-28"
                onClick={actions.onKey}
              >
                Use another key
              </button>
            ) : (
              <button
                type="button"
                className="g-button g-button-outline g-button-28"
                disabled={asking}
                onClick={actions.onAsk}
              >
                Ask again
              </button>
            )
          }
        >
          <p>{problemWords(state.problem, now)}</p>
        </Notice>
      ) : null}
      {rows.length > 0 ? (
        <>
          <WorkCard key={state.team ?? MINE} rows={rows} draw={draw} testId="issues-linear" />
          {state.more ? (
            <button
              type="button"
              className="g-button g-button-ghost g-button-28 pulls-more"
              data-testid="linear-show-more"
              disabled={asking}
              onClick={actions.onMore}
            >
              Show 50 more
            </button>
          ) : null}
        </>
      ) : state.problem ? null : (
        <Card>
          <p className="g-card-row pulls-none" role="status">
            {hidden
              ? "None of its open issues is assigned to you."
              : asking
                ? "Asking Linear"
                : team
                  ? "This team has no open issues."
                  : "No open issue is assigned to you there."}
          </p>
        </Card>
      )}
    </Section>
  );
}
