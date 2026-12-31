import { listen } from "@tauri-apps/api/event";
import {
  type AskedRepository,
  type AskProblem,
  type AskTrouble,
  commands,
  type IssueChatStart,
  type IssuePick,
  type IssueRef,
  type IssueRow,
  type IssueSearch,
  type IssuesPage,
  type IssueText,
  type PullChecks,
  type PullGroup,
  type PullReason,
  type PullRow,
  type PullsChanged,
  type PullsPage,
  type PullsTab,
  type StartChoices,
  type WorktreeChatInput,
  type WorktreeChatPreview,
  type WorktreeChatResult,
} from "../bindings";
import { errorMessage } from "./errors";
import { settle } from "./ipc";
import { ago } from "./plugins/format";
import { keep } from "./same";

/**
 * The page of pull requests and issues (docs/pull-requests.md), and chats that begin with one. Rust
 * asks GitHub and Linear, sorts the rows and reads what an agent is given; here is only what the
 * page says of it. What a row holds was written by strangers: it is drawn as text and nothing else.
 */

const PULLS_CHANGED = "ghost-pulls-changed";

export interface PullsApi {
  /** The rows as they were last heard of. Asks nobody. */
  pulls(): Promise<PullsPage>;
  issues(): Promise<IssuesPage>;
  /** Begins to ask again and answers at once; `byHand` asks whatever is known. */
  refresh(tab: PullsTab, projectId: string | null, byHand: boolean): Promise<void>;
  stop(tab: PullsTab): Promise<void>;
  search(words: string, projectId: string | null): Promise<IssueSearch>;
  read(pick: IssuePick): Promise<IssueText>;
  /** Where a chat on an issue of GitHub's or on a pull request would start. */
  start(pick: IssuePick, projectId: string | null): Promise<IssueChatStart>;
  /** Reviews a new chat's folder for an issue or a pull request, as New chat does for any other. */
  preview(input: WorktreeChatInput, pick: IssuePick): Promise<WorktreeChatPreview>;
  /** Makes the chat of a review that was made for this one; Rust refuses any other. */
  apply(token: string, pick: IssuePick, start?: StartChoices | null): Promise<WorktreeChatResult>;
  linearConnect(key: string): Promise<void>;
  linearDisconnect(): Promise<void>;
  /** Whose issues are listed: a team's, or with `null` those assigned to the person. */
  linearTeam(team: string | null): Promise<void>;
  linearMore(): Promise<void>;
  /** More is known than before. Answers how to stop listening. */
  onChanged(listener: (tab: PullsTab) => void): () => void;
}

const nothing = (answer: Promise<unknown>): Promise<void> => answer.then(() => undefined);

export const pullsApi: PullsApi = {
  pulls: () => settle(commands.pullsPage()),
  issues: () => settle(commands.issuesPage()),
  refresh: (tab, projectId, byHand) =>
    nothing(settle(commands.pullsRefresh(tab, projectId, byHand))),
  stop: (tab) => nothing(settle(commands.pullsStop(tab))),
  search: (words, projectId) => settle(commands.issuesSearch(words, projectId)),
  read: (pick) => settle(commands.issueRead(pick)),
  start: (pick, projectId) => settle(commands.issueChatStart(pick, projectId)),
  preview: (input, pick) => settle(commands.issueChatPreview(input, pick)),
  apply: (token, pick, start = null) => settle(commands.issueChatApply(token, pick, start)),
  linearConnect: (key) => nothing(settle(commands.linearConnect(key))),
  linearDisconnect: () => nothing(settle(commands.linearDisconnect())),
  linearTeam: (team) => nothing(settle(commands.linearTeam(team))),
  linearMore: () => nothing(settle(commands.linearMore())),
  onChanged: (listener) => {
    let stop: (() => void) | undefined;
    let stopped = false;
    void listen<PullsChanged>(PULLS_CHANGED, ({ payload }) => listener(payload.tab)).then(
      (unlisten) => {
        if (stopped) unlisten();
        else stop = unlisten;
      },
    );
    return () => {
      stopped = true;
      stop?.();
    };
  },
};

/** The page asks again by itself this often, while it is open and in view. */
export const ASK_EVERY_MS = 120_000;
/** Answers come in one repository after the other: the page is read again at most this often. */
export const READ_PAUSE_MS = 150;

export interface PullsView {
  readonly pulls: PullsPage | null;
  readonly issues: IssuesPage | null;
  /** Why Ghost itself had no answer. What GitHub and Linear could not say is on the pages. */
  readonly error: string | null;
}

/**
 * What the open page shows. It lives as long as the page: closed, nothing listens, nothing is read
 * and a round of questions under way is stopped.
 */
export class PullsStore {
  readonly #api: PullsApi;
  readonly #pause: number;
  readonly #listeners = new Set<() => void>();
  readonly #reading = new Map<PullsTab, "once" | "again">();
  #view: PullsView = { pulls: null, issues: null, error: null };
  #open = false;

  constructor(api: PullsApi, pause = READ_PAUSE_MS) {
    this.#api = api;
    this.#pause = pause;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): PullsView => this.#view;

  /** The page is open. Answers what closes it. */
  open(): () => void {
    this.#open = true;
    const deaf = this.#api.onChanged((tab) => this.read(tab));
    return () => {
      this.#open = false;
      deaf();
      for (const tab of ["pulls", "issues"] as const) void this.#api.stop(tab).catch(() => {});
    };
  }

  /** Reads a tab's rows again: one read at a time, and at most one more after it. */
  read(tab: PullsTab): void {
    if (this.#reading.has(tab)) this.#reading.set(tab, "again");
    else {
      this.#reading.set(tab, "once");
      void this.#read(tab);
    }
  }

  /** Asks GitHub (and Linear) again; the rows follow as they come in. */
  async ask(tab: PullsTab, byHand: boolean): Promise<void> {
    try {
      await this.#api.refresh(tab, null, byHand);
    } catch (error) {
      this.#set({ ...this.#view, error: errorMessage(error) });
    }
    this.read(tab);
  }

  stop(tab: PullsTab): void {
    void this.#api.stop(tab).then(
      () => this.read(tab),
      () => this.read(tab),
    );
  }

  async #read(tab: PullsTab): Promise<void> {
    for (;;) {
      try {
        if (tab === "pulls") {
          const pulls = keep(this.#view.pulls, await this.#api.pulls());
          this.#set({ ...this.#view, pulls, error: null });
        } else {
          const issues = keep(this.#view.issues, await this.#api.issues());
          this.#set({ ...this.#view, issues, error: null });
        }
      } catch (error) {
        this.#set({ ...this.#view, error: errorMessage(error) });
      }
      if (!this.#open || this.#reading.get(tab) !== "again") {
        this.#reading.delete(tab);
        return;
      }
      this.#reading.set(tab, "once");
      if (this.#pause > 0) await new Promise((next) => setTimeout(next, this.#pause));
    }
  }

  #set(view: PullsView): void {
    this.#view = view;
    for (const listener of this.#listeners) listener();
  }
}

/** The groups that are open, in the order they stand in. */
export const GROUPS = ["needs_you", "working", "waiting", "drafts"] as const;

export const GROUP_TITLES: Readonly<Record<PullGroup, string>> = {
  needs_you: "Needs you",
  working: "Working",
  waiting: "Waiting for others",
  drafts: "Drafts",
  done: "Merged and closed",
};

/** Which rows are shown. Remembered on this device. */
export interface PullsFilter {
  readonly projectId: string | null;
  readonly mine: boolean;
}

export const NO_FILTER: PullsFilter = { projectId: null, mine: false };

const FILTER_KEY = "ghost.pulls-filter";

type FilterStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readFilter(storage: FilterStorage | null): PullsFilter {
  try {
    const value: unknown = JSON.parse(storage?.getItem(FILTER_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return NO_FILTER;
    const { projectId, mine } = value as Record<string, unknown>;
    return {
      projectId: typeof projectId === "string" && projectId.length <= 128 ? projectId : null,
      mine: mine === true,
    };
  } catch {
    return NO_FILTER;
  }
}

export function writeFilter(storage: FilterStorage | null, filter: PullsFilter): void {
  try {
    if (filter.projectId === null && !filter.mine) storage?.removeItem(FILTER_KEY);
    else storage?.setItem(FILTER_KEY, JSON.stringify(filter));
  } catch {
    /* The filter is this visit's then. */
  }
}

const inProject = (row: { readonly project_ids: readonly string[] }, filter: PullsFilter) =>
  filter.projectId === null || row.project_ids.includes(filter.projectId);

export const pullsShown = (rows: readonly PullRow[], filter: PullsFilter): PullRow[] =>
  rows.filter((row) => inProject(row, filter) && (row.mine || !filter.mine));

/** Merged or closed in the last days: it folds under what is open and is counted nowhere. */
export const isDone = (row: Pick<PullRow, "group">): boolean => row.group === "done";

/** The issues by where they stand on the page. Linear's are in no project, so none leaves them out. */
export function issuesShown(
  rows: readonly IssueRow[],
  filter: PullsFilter,
): { assigned: IssueRow[]; open: IssueRow[]; linear: IssueRow[] } {
  const github = rows.filter((row) => row.issue.source !== "linear" && inProject(row, filter));
  return {
    assigned: github.filter((row) => row.assigned),
    open: filter.mine ? [] : github.filter((row) => !row.assigned),
    linear: rows.filter((row) => row.issue.source === "linear" && (row.assigned || !filter.mine)),
  };
}

type Tone = "green" | "amber" | "red" | "off" | "volt";

/** How a pull request stands, in one or two things said beside each other. */
export interface Standing {
  readonly words: readonly string[];
  readonly tone?: Tone;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One reason why a pull request stands where it stands, in a few words. */
export function reasonWords(
  reason: PullReason,
  { checks, base }: Pick<PullRow, "checks" | "base">,
): { readonly text: string; readonly tone?: Tone } {
  switch (reason) {
    case "chat_asks":
      return { text: "Its chat waits for your answer", tone: "volt" };
    case "conflicts":
      return { text: `Conflicts with ${base}`, tone: "red" };
    case "changes_asked":
      return { text: "Changes asked for", tone: "amber" };
    case "checks_failed":
      return {
        text: checks
          ? `${checks.failed} of ${count(checks.total, "check")} failed`
          : "Checks failed",
        tone: "red",
      };
    case "review_asked":
      return { text: "Your review is asked for", tone: "volt" };
    case "ready":
      return { text: "Ready to merge", tone: "green" };
    case "behind":
      return { text: `Behind ${base}`, tone: "amber" };
    case "agent_at_work":
      return { text: "Its agent is at work" };
    case "kept_green":
      return { text: "Ghost keeps at it until it is green" };
    case "checks_running":
      return {
        text: checks
          ? `${checks.running} of ${count(checks.total, "check")} running`
          : "Checks run",
        tone: "amber",
      };
    case "unsettled":
      return { text: "GitHub is still working it out" };
    case "review_waiting":
      return { text: "Waits for a review", tone: "amber" };
    case "blocked":
      return { text: "Held by its repository's rules", tone: "amber" };
    case "merged":
      return { text: "Merged" };
    case "closed":
      return { text: "Closed", tone: "off" };
  }
}

/** How many reasons a row says; the first gives it its colour. */
const SAID = 2;

/** How a pull request stands: its weightiest reasons, under the first one's colour. */
export function standing(row: PullRow): Standing {
  const said = row.reasons.slice(0, SAID).map((reason) => reasonWords(reason, row));
  if (said.length === 0) return { words: [GROUP_TITLES[row.group]] };
  return { words: said.map(({ text }) => text), tone: said[0]?.tone };
}

/** "12 of 14 checks passed", or nothing where a pull request has none. */
export function checksWords(checks: PullChecks | null): string | null {
  if (!checks || checks.total === 0) return null;
  if (checks.passed >= checks.total)
    return checks.total === 1 ? "1 check passed" : `All ${checks.total} checks passed`;
  return `${checks.passed} of ${checks.total} checks passed`;
}

const REVIEWS: Readonly<Record<PullRow["review"], string | null>> = {
  none: null,
  required: "Review required",
  approved: "Approved",
  changes_asked: "Changes asked for",
};

/** The reasons that say how the checks, or the review, stand: the facts then do not repeat it. */
const ABOUT_CHECKS: readonly PullReason[] = ["checks_failed", "checks_running"];
const ABOUT_REVIEW: readonly PullReason[] = ["changes_asked", "review_asked", "review_waiting"];

/** What else a row says of its pull request, in the order it is read. */
export function pullFacts(row: PullRow, now: number): string[] {
  const said = row.reasons.slice(0, SAID);
  const quiet = (about: readonly PullReason[]) => said.some((reason) => about.includes(reason));
  return [
    `${row.repository} #${row.number}`,
    row.mine ? null : `by ${row.author}`,
    quiet(ABOUT_CHECKS) ? null : checksWords(row.checks),
    quiet(ABOUT_REVIEW) ? null : REVIEWS[row.review],
    row.ended_at ? ago(row.ended_at, now) : `opened ${ago(row.opened_at, now)}`,
  ].filter((fact) => fact !== null);
}

/** At most this many labels are said of an issue. */
const LABELS = 4;

/** What a row says of its issue. Its labels are plain words after what it is. */
export function issueFacts(
  row: IssueRow,
  now: number,
): { readonly facts: string[]; readonly labels: string[] } {
  const more = row.labels.length - LABELS;
  return {
    facts: [
      ...(row.issue.source === "linear"
        ? [row.issue.key, row.place]
        : [`${row.place} ${shortKey(row.issue.key)}`]),
      row.author ? `by ${row.author}` : null,
      `opened ${ago(row.opened_at, now)}`,
    ].filter((fact): fact is string => Boolean(fact)),
    labels: [...row.labels.slice(0, LABELS), ...(more > 0 ? [`${more} more`] : [])],
  };
}

/**
 * What the head says as long as no count would be true: nobody answered yet, or a filter leaves out
 * all there is.
 */
export const PAGE_LINES: Readonly<Record<PullsTab, string>> = {
  pulls: "The open pull requests of your projects",
  issues: "The open issues of your projects",
};

/** "2 need you, 1 working, 5 waiting, 1 draft", or that there is nothing. */
export function pullsSummary(rows: readonly PullRow[]): string {
  const of = (group: PullGroup) => rows.filter((row) => row.group === group).length;
  const [needs, working, waiting, drafts] = GROUPS.map(of);
  const parts = [
    needs ? (needs === 1 ? "1 needs you" : `${needs} need you`) : null,
    working ? `${working} working` : null,
    waiting ? `${waiting} waiting` : null,
    drafts ? count(drafts, "draft") : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(", ") : "Nothing is open";
}

export function issuesSummary(rows: readonly IssueRow[]): string {
  if (rows.length === 0) return "Nothing is open";
  const mine = rows.filter((row) => row.assigned).length;
  return `${count(rows.length, "issue")}${mine > 0 ? `, ${mine} assigned to you` : ""}`;
}

/** When the page last heard, or how far it is: beside the button that asks again. */
export function askedWords(
  page: Pick<PullsPage, "asking" | "asked_at"> | null,
  now: number,
): string {
  if (page?.asking)
    return `Asking ${Math.min(page.asking.done + 1, page.asking.of)} of ${page.asking.of}`;
  return page?.asked_at ? `Asked ${ago(page.asked_at, now)}` : "";
}

const TROUBLE_TITLES: Readonly<Record<AskTrouble, string>> = {
  no_program: "Ghost needs GitHub CLI",
  signed_out: "Sign in to GitHub first",
  no_repository: "No repository on GitHub yet",
  no_access: "No access to it",
  rate_limited: "Asked too often",
  offline: "No connection to GitHub",
  failed: "GitHub did not answer",
};

/** What stands over the sentence that says it, where there is nothing else to show. */
export const problemTitle = (kind: AskTrouble): string => TROUBLE_TITLES[kind];

/**
 * Why nothing at all was heard: what stands in the way of every question, or what the one
 * repository, or each of those shown, said.
 */
export function unheard(
  page: Pick<PullsPage, "problem" | "repositories">,
  filter: PullsFilter,
): AskProblem | null {
  if (page.problem) return page.problem;
  const shown = page.repositories.filter((repository) => inProject(repository, filter));
  return shown.length > 0 && shown.every(({ problem }) => problem)
    ? (shown[0]?.problem ?? null)
    : null;
}

/** What went wrong, with the time it may be asked again, in the person's own clock. */
export function problemWords(problem: AskProblem, now: number): string {
  if (!problem.until || problem.until <= now) return problem.text;
  const at = new Date(problem.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `${problem.text} Ghost asks again after ${at}.`;
}

/** What single repositories did not say, each sentence once. */
export function repositoryProblems(
  repositories: readonly AskedRepository[],
  filter: PullsFilter,
  now: number,
): string[] {
  const words = repositories
    .filter((repository) => inProject(repository, filter))
    .flatMap(({ problem }) => (problem ? [problemWords(problem, now)] : []));
  return [...new Set(words)];
}

/** The repositories with more open ones than are listed. */
export function cutLists(
  repositories: readonly AskedRepository[],
  filter: PullsFilter,
  what: "pull requests" | "issues",
): string[] {
  return repositories
    .filter((repository) => inProject(repository, filter) && repository.open > repository.listed)
    .map(
      ({ name, open, listed }) =>
        `${name} has ${open} open ${what}. The ${listed} touched last are here.`,
    );
}

/** Where an issue or a pull request is. */
export const sourceName = (source: string): string => (source === "linear" ? "Linear" : "GitHub");

/** What an agent makes of the words in the reader, and what of them it is not given. */
export function givenWords({ cut, others, issue }: IssueText): string {
  const who =
    issue.source === "linear"
      ? "people outside the workspace"
      : "people without a say in the repository";
  return [
    "An agent is given these words as a quote, never as yours.",
    others > 0
      ? `${count(others, "comment")} by ${who} ${others === 1 ? "is" : "are"} left out.`
      : null,
    cut ? `It is long: the rest is on ${sourceName(issue.source)}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/** `#12` of `owner/repository#12`; a key of Linear's is short as it is. */
export function shortKey(key: string): string {
  const at = key.lastIndexOf("#");
  return at < 0 ? key : key.slice(at);
}

/** `owner/repository#214`: a number alone says nothing. */
export const pullKey = (row: Pick<PullRow, "repository" | "number">): string =>
  `${row.repository}#${row.number}`;

export const pickOfPull = (row: PullRow): IssuePick => ({
  source: "github",
  key: pullKey(row),
  title: row.title,
  pull: true,
});

export const pickOf = ({ source, key, title, pull }: IssueRef): IssuePick => ({
  source,
  key,
  title,
  pull: pull ?? false,
});

export const samePick = (
  a: Pick<IssuePick, "source" | "key">,
  b: Pick<IssuePick, "source" | "key">,
): boolean => a.source === b.source && a.key.toLowerCase() === b.key.toLowerCase();

/** A chat that is about to begin with an issue or a pull request. */
export interface PickStart {
  readonly pick: IssuePick;
  /** The project it starts in, and its folder where GitHub said which one has the repository. */
  readonly projectId: string | null;
  readonly folderId: string | null;
  /** A pull request from somebody else's copy: it is read and reviewed, never pushed to. */
  readonly fork: boolean;
}

/** What stands in the message box of a chat that begins with one, ready to be changed. */
export function readyWords(pick: Pick<IssuePick, "pull">, fork = false): string {
  if (!pick.pull) return "Work on this issue";
  return fork ? "Review this pull request" : "Work on this pull request";
}

/** The project an issue's chat starts in: the one the page is filtered to, else its first. */
export const projectOf = (
  row: { readonly project_ids: readonly string[] },
  filter: PullsFilter,
): string | null => filter.projectId ?? row.project_ids[0] ?? null;
