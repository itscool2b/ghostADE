import { PixelLoader } from "@ghost/ui/graphite";
import { RefreshCw, Square } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { AskProblem, IssuePick, IssueRow, PullRow, PullsTab } from "../../bindings";
import type { AppStore } from "../../lib/chat/appStore";
import { errorMessage } from "../../lib/errors";
import { useClock, usePageVisible } from "../../lib/hooks";
import {
  ASK_EVERY_MS,
  askedWords,
  cutLists,
  isDone,
  issuesShown,
  issuesSummary,
  PAGE_LINES,
  type PickStart,
  type PullsApi,
  type PullsFilter,
  PullsStore,
  pickOf,
  pickOfPull,
  problemTitle,
  problemWords,
  projectOf,
  pullKey,
  pullsApi,
  pullsShown,
  pullsSummary,
  readFilter,
  repositoryProblems,
  unheard,
  writeFilter,
} from "../../lib/pulls";
import { EMPTY_WORKSPACE, type WorkspaceStore } from "../../lib/workspace";
import { PullsDrawing, SearchDrawing } from "../art/Drawings";
import { MakeRoom } from "../MakeRoom";
import { type OverlayHandle, OverlayPanel } from "../OverlayPanel";
import type { RowMenuItem } from "../RowMenu";
import { Select } from "../Select";
import { Empty, Fold, Notice } from "../settings/SettingsRow";
import { panelId, Tabs, tabId } from "../Tabs";
import { Awaited } from "../whole";
import { IssueReader } from "./IssueReader";
import { IssueSections } from "./IssueRows";
import { LinearKeyDialog } from "./LinearKeyDialog";
import { DonePulls, PullGroups, pullAction, type RowPress } from "./PullRows";
import "../settings/settings.css";
import "./pulls.css";

const deviceStorage = typeof localStorage === "undefined" ? null : localStorage;
const noSubscribe = () => () => {};
const emptyWorkspace = () => EMPTY_WORKSPACE;

/** The page follows a chat that begins or ends its work, this long after the last of them did. */
const CHATS_SETTLE_MS = 400;

/** What moves when a row comes, goes or changes its group. */
const ROOM_PARTS = ".g-section, .pulls-row, .pulls-done, .pulls-foot";

/** What the reader shows, and what can be done with it from there. */
interface Reading {
  readonly pick: IssuePick;
  readonly action?: string;
  readonly onAction: () => void;
}

/**
 * The page of pull requests and issues (docs/pull-requests.md): one row for each open pull request of
 * the person's projects, in groups that say what to do about it, and the issues work could begin
 * with, GitHub's and Linear's. It opens over the window as the Dashboard does. It shows what was
 * heard last at once, asks again by itself every two minutes while it is open and in view, and
 * nothing asks while it is closed.
 */
export function PullsPage({
  app,
  workspace,
  api = pullsApi,
  storage = deviceStorage,
  initialTab = "pulls",
  more,
  onClose,
  onOpenChat,
  onStart,
}: {
  readonly app: AppStore;
  readonly workspace?: WorkspaceStore;
  readonly api?: PullsApi;
  /** Remembers the filter on this device. */
  readonly storage?: Storage | null;
  readonly initialTab?: PullsTab;
  /** What else a pull request's menu offers. */
  readonly more?: (row: PullRow) => readonly RowMenuItem[];
  /** Called once the page has gone; the caller then unmounts it. */
  readonly onClose: () => void;
  readonly onOpenChat: (chatId: string) => void;
  /** Opens New chat with an issue or a pull request. */
  readonly onStart: (start: PickStart) => void;
}) {
  const overlay = useRef<OverlayHandle | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const base = useId();
  const [store] = useState(() => new PullsStore(api));
  const { pulls, issues, error } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const [tab, setTab] = useState<PullsTab>(initialTab);
  const [filter, setFilter] = useState<PullsFilter>(() => readFilter(storage));
  /** The person stopped the round: nothing asks until they, or the clock, say so. */
  const [stopped, setStopped] = useState(false);
  const [press, setPress] = useState<RowPress | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [key, setKey] = useState(false);
  const [linearError, setLinearError] = useState<string | null>(null);
  const visible = usePageVisible();
  const now = useClock(true, 30_000);
  const organization = useSyncExternalStore(
    workspace?.subscribe ?? noSubscribe,
    workspace?.getSnapshot ?? emptyWorkspace,
    workspace?.getSnapshot ?? emptyWorkspace,
  ).data;

  useEffect(() => {
    const close = store.open();
    store.read("pulls");
    store.read("issues");
    return close;
  }, [store]);
  const ask = useCallback(
    (byHand: boolean) => {
      setStopped(false);
      void store.ask(tab, byHand);
    },
    [store, tab],
  );
  useEffect(() => {
    if (!visible) return;
    ask(false);
    const timer = setInterval(() => ask(false), ASK_EVERY_MS);
    return () => clearInterval(timer);
  }, [ask, visible]);
  // A chat that begins, ends or asks moves its pull request to another group.
  const chats = useSyncExternalStore(app.subscribe, app.getSnapshot, app.getSnapshot).chats;
  const beat = useMemo(
    () => (chats ?? []).map((chat) => `${chat.id}:${chat.status}:${chat.needs_attention}`).join(),
    [chats],
  );
  const heard = useRef(beat);
  useEffect(() => {
    if (heard.current === beat) return;
    const timer = setTimeout(() => {
      heard.current = beat;
      store.read("pulls");
      store.read("issues");
    }, CHATS_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [beat, store]);

  const page = tab === "pulls" ? pulls : issues;
  const names = new Map(organization?.projects.map(({ id, name }) => [id, name]) ?? []);
  const projects = [
    ...new Set(
      [...(pulls?.repositories ?? []), ...(issues?.repositories ?? [])].flatMap(
        ({ project_ids }) => project_ids,
      ),
    ),
  ]
    .flatMap((id) => {
      const name = names.get(id);
      return name === undefined ? [] : [{ id, name }];
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
  // A project that is gone, or has no repository any more, hides nothing.
  const known = projects.some(({ id }) => id === filter.projectId);
  const shown: PullsFilter = known ? filter : { ...filter, projectId: null };
  const choose = (next: PullsFilter) => {
    setFilter(next);
    writeFilter(storage, next);
  };

  const leaveFor = (then: () => void) => overlay.current?.close(then);
  const openChat = (chatId: string) => leaveFor(() => onOpenChat(chatId));
  const startPull = async (row: PullRow) => {
    const pick = pickOfPull(row);
    setPress({ key: pick.key, failed: null });
    try {
      const at = await api.start(pick, shown.projectId);
      setPress(null);
      leaveFor(() =>
        onStart({ pick, projectId: at.project_id, folderId: at.folder_id, fork: at.fork }),
      );
    } catch (failure) {
      setPress({ key: pick.key, failed: errorMessage(failure) });
    }
  };
  const startIssue = (row: IssueRow) =>
    leaveFor(() =>
      onStart({
        pick: pickOf(row.issue),
        projectId: projectOf(row, shown),
        folderId: null,
        fork: false,
      }),
    );
  const read = (
    pick: IssuePick,
    chat: PullRow["chat"],
    action: string | undefined,
    start: () => void,
  ) => {
    const then = chat ? () => openChat(chat.id) : start;
    setReading({
      pick,
      action: chat ? "Open chat" : action,
      onAction: () => {
        setReading(null);
        then();
      },
    });
  };

  const everyPull = pulls?.pulls ?? [];
  const rows = pullsShown(everyPull, shown);
  const parts = issuesShown(issues?.issues ?? [], shown);
  const open = rows.filter((row) => !isDone(row));
  const count = tab === "pulls" ? open.length : parts.assigned.length + parts.open.length;
  const hidden =
    (shown.mine || shown.projectId !== null) &&
    (tab === "pulls"
      ? everyPull.some((row) => !isDone(row))
      : (issues?.issues ?? []).some((row) => row.issue.source !== "linear"));
  const order =
    tab === "pulls"
      ? rows.map((row) => `${row.group}:${pullKey(row)}`).join()
      : [parts.assigned, parts.open, parts.linear]
          .map((part) => part.map((row) => row.issue.key).join())
          .join("|");
  const asking = Boolean(page?.asking);
  const trouble = page && count === 0 ? unheard(page, shown) : null;
  const problems = page && !page.problem ? repositoryProblems(page.repositories, shown, now) : [];
  const pullRows = {
    now,
    press,
    more,
    onOpenChat: openChat,
    onStart: (row: PullRow) => void startPull(row),
    onRead: (row: PullRow) =>
      read(pickOfPull(row), row.chat, pullAction(row), () => void startPull(row)),
  };
  // "Nothing is open" is said only when everybody was asked, answered, and no filter hides any.
  const counted = count > 0 || (tab === "issues" && parts.linear.length > 0);
  const settled = page !== null && page.asked_at !== null && !trouble && !hidden;
  const summary =
    !counted && !settled
      ? PAGE_LINES[tab]
      : tab === "pulls"
        ? pullsSummary(rows)
        : issuesSummary([...parts.assigned, ...parts.open, ...parts.linear]);
  const own = async (work: Promise<void>) => {
    setLinearError(null);
    try {
      await work;
    } catch (failure) {
      setLinearError(errorMessage(failure));
    }
    store.read("issues");
  };

  return (
    <OverlayPanel
      title="Pull requests"
      summary={summary}
      summaryTestId="pulls-summary"
      closeLabel="Close Pull requests"
      testId="pulls-page"
      className="pulls-panel"
      size="page"
      handle={overlay}
      onClose={onClose}
      actions={
        <>
          <span className="pulls-asked" role="status" data-testid="pulls-asked">
            {askedWords(page, now)}
          </span>
          <button
            type="button"
            className="g-button g-button-ghost g-button-icon g-button-28"
            aria-label={asking ? "Stop asking" : "Ask again"}
            title={asking ? "Stop asking" : "Ask again"}
            data-testid={asking ? "pulls-stop" : "pulls-refresh"}
            onClick={() => {
              if (asking) {
                setStopped(true);
                store.stop(tab);
              } else ask(true);
            }}
          >
            {asking ? (
              <Square size={14} aria-hidden="true" />
            ) : (
              <RefreshCw size={16} aria-hidden="true" />
            )}
          </button>
        </>
      }
      under={
        <div className="pulls-bar">
          <Tabs
            label="Pull requests and issues"
            base={base}
            value={tab}
            onChange={(next) => {
              setTab(next);
              setPress(null);
            }}
            items={[
              { id: "pulls", label: "Pull requests", testId: "pulls-tab-pulls" },
              { id: "issues", label: "Issues", testId: "pulls-tab-issues" },
            ]}
          />
          <div className="pulls-filter">
            <label className="pulls-mine">
              <input
                type="checkbox"
                role="switch"
                className="g-switch"
                aria-checked={shown.mine}
                checked={shown.mine}
                data-testid="pulls-mine"
                onChange={(event) => choose({ ...shown, mine: event.currentTarget.checked })}
              />
              Only mine
            </label>
            {projects.length > 1 ? (
              <Select
                className="g-select pulls-project"
                aria-label="Project"
                data-testid="pulls-project"
                value={shown.projectId ?? ""}
                onChange={(event) =>
                  choose({ ...shown, projectId: event.currentTarget.value || null })
                }
              >
                <option value="">All projects</option>
                {projects.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
        </div>
      }
      page={{
        className: "pulls-page",
        role: "tabpanel",
        id: panelId(base),
        "aria-labelledby": tabId(base, tab),
      }}
    >
      {error || linearError ? (
        <Notice tone="danger" role="alert" className="overlay-notice" testId="pulls-error">
          <p>{linearError ?? error}</p>
        </Notice>
      ) : null}
      {page === null ? (
        error ? null : (
          <Waiting>Reading what was heard last</Waiting>
        )
      ) : (
        <div
          className="pulls-list"
          ref={list}
          // Another tab or another filter shows other rows: they stand there, and do not travel.
          key={`${tab}:${shown.projectId}:${shown.mine}`}
        >
          <MakeRoom list={list} parts={ROOM_PARTS} order={order} />
          {page.problem && count > 0 ? (
            <Notice
              tone="warning"
              className="overlay-notice"
              testId="pulls-problem"
              action={<AskAgain asking={asking} onAsk={() => ask(true)} />}
            >
              <p>{problemWords(page.problem, now)}</p>
            </Notice>
          ) : null}
          {tab === "pulls" ? <PullGroups rows={open} {...pullRows} /> : null}
          {count > 0 ? null : trouble ? (
            <Trouble problem={trouble} now={now} asking={asking} onAsk={() => ask(true)} />
          ) : page.asked_at === null ? (
            stopped ? (
              <Empty
                title="Nothing was asked yet"
                art={<PullsDrawing />}
                testId="pulls-stopped"
                action={<AskAgain asking={asking} onAsk={() => ask(true)} />}
              >
                You stopped Ghost before the first answer.
              </Empty>
            ) : (
              <Waiting>Asking GitHub</Waiting>
            )
          ) : hidden ? (
            <Empty
              title="Nothing here with this filter"
              art={<SearchDrawing />}
              testId="pulls-filtered"
              action={
                <button
                  type="button"
                  className="g-button g-button-outline g-button-28"
                  onClick={() => choose({ projectId: null, mine: false })}
                >
                  Show everything
                </button>
              }
            >
              {tab === "pulls"
                ? "Other pull requests are open."
                : "Other issues are open in your projects."}
            </Empty>
          ) : (
            <Empty
              title={tab === "pulls" ? "No pull request is open" : "No issue is open"}
              art={<PullsDrawing />}
              testId="pulls-empty"
            >
              {tab === "pulls"
                ? "Those of your projects' repositories stand here once there are some."
                : "Those of your projects' repositories on GitHub stand here once there are some."}
            </Empty>
          )}
          {tab === "pulls" ? <DonePulls rows={rows.filter(isDone)} {...pullRows} /> : null}
          {tab === "issues" && issues ? (
            <IssueSections
              assigned={parts.assigned}
              open={parts.open}
              linear={parts.linear}
              hidden={
                parts.linear.length === 0 &&
                issues.issues.some((row) => row.issue.source === "linear")
              }
              state={issues.linear}
              asking={asking}
              now={now}
              press={press}
              actions={{
                onKey: () => setKey(true),
                onForget: () => void own(api.linearDisconnect()),
                onTeam: (team) => void own(api.linearTeam(team)),
                onMore: () => void own(api.linearMore()),
                onAsk: () => ask(true),
              }}
              onOpenChat={openChat}
              onStart={startIssue}
              onRead={(row) =>
                read(pickOf(row.issue), row.chat, "Start a chat", () => startIssue(row))
              }
            />
          ) : null}
          <Foot
            cut={cutLists(page.repositories, shown, tab === "pulls" ? "pull requests" : "issues")}
            // What stands in the middle of the page is not said a second time under it.
            problems={trouble && problems.length === 1 ? [] : problems}
          />
        </div>
      )}
      {reading ? (
        <IssueReader
          pick={reading.pick}
          api={api}
          action={reading.action}
          onAction={reading.onAction}
          onClose={() => setReading(null)}
        />
      ) : null}
      {key ? (
        <LinearKeyDialog
          api={api}
          replaces={issues?.linear.workspace != null}
          onClose={() => setKey(false)}
          onAdded={() => {
            setKey(false);
            ask(false);
          }}
        />
      ) : null}
    </OverlayPanel>
  );
}

function Waiting({ children }: { readonly children: ReactNode }) {
  return (
    <Awaited>
      <div className="pulls-wait g-slow" role="status" aria-busy="true" data-testid="pulls-waiting">
        <PixelLoader />
        <p>{children}</p>
      </div>
    </Awaited>
  );
}

function AskAgain({ asking, onAsk }: { readonly asking: boolean; readonly onAsk: () => void }) {
  return (
    <button
      type="button"
      className="g-button g-button-outline g-button-28"
      disabled={asking}
      onClick={onAsk}
    >
      {asking ? "Asking" : "Ask again"}
    </button>
  );
}

/** Why there is nothing to show: a title of its own for each, and what to do about it. */
function Trouble({
  problem,
  now,
  asking,
  onAsk,
}: {
  readonly problem: AskProblem;
  readonly now: number;
  readonly asking: boolean;
  readonly onAsk: () => void;
}) {
  return (
    <Empty
      title={problemTitle(problem.kind)}
      art={<PullsDrawing />}
      testId={`pulls-trouble-${problem.kind}`}
      action={
        <div className="g-actions">
          {problem.kind === "no_program" ? (
            <a
              className="g-button g-button-outline g-button-28"
              href="https://cli.github.com"
              target="_blank"
              rel="noreferrer"
            >
              Get GitHub CLI
            </a>
          ) : null}
          {problem.kind === "no_repository" ? null : <AskAgain asking={asking} onAsk={onAsk} />}
        </div>
      }
    >
      {problemWords(problem, now)}
    </Empty>
  );
}

/** What the lists leave out, and which repositories did not answer. */
function Foot({
  cut,
  problems,
}: {
  readonly cut: readonly string[];
  readonly problems: readonly string[];
}) {
  if (cut.length === 0 && problems.length === 0) return null;
  return (
    <div className="pulls-foot">
      {problems.length > 0 ? (
        <Fold
          summary={
            problems.length === 1
              ? "One repository could not be asked"
              : `${problems.length} repositories could not be asked`
          }
        >
          {problems.map((problem) => (
            <p key={problem}>
              <bdi>{problem}</bdi>
            </p>
          ))}
        </Fold>
      ) : null}
      {cut.map((words) => (
        <p key={words}>
          <bdi>{words}</bdi>
        </p>
      ))}
    </div>
  );
}
