import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AskedRepository,
  AskProblem,
  IssueRow,
  IssuesPage,
  IssueText,
  PullReason,
  PullRow,
  PullsPage,
  PullsTab,
} from "../bindings";
import {
  askedWords,
  checksWords,
  cutLists,
  givenWords,
  isDone,
  issueFacts,
  issuesShown,
  issuesSummary,
  NO_FILTER,
  type PullsApi,
  PullsStore,
  pickOf,
  pickOfPull,
  problemWords,
  projectOf,
  pullFacts,
  pullsShown,
  pullsSummary,
  readFilter,
  readyWords,
  reasonWords,
  repositoryProblems,
  samePick,
  shortKey,
  standing,
  unheard,
  writeFilter,
} from "./pulls";

const NOW = new Date(2026, 11, 30, 12).getTime();
const HOUR = 3_600_000;

const pull = (rest: Partial<PullRow> = {}): PullRow => ({
  repository: "acme/app",
  number: 7,
  title: "Fix the sign-in",
  url: "https://github.com/acme/app/pull/7",
  author: "robin",
  mine: true,
  branch: "fix/login",
  base: "main",
  fork: false,
  group: "waiting",
  reasons: ["review_waiting"],
  checks: { total: 14, passed: 14, failed: 0, running: 0 },
  review: "none",
  opened_at: NOW - 3 * HOUR,
  project_ids: ["app"],
  chat: null,
  ...rest,
});

const issue = (key: string, rest: Partial<IssueRow> = {}): IssueRow => ({
  issue: { source: "github", key, title: "It is broken", url: `https://github.com/${key}` },
  place: key.split("#")[0] ?? "",
  author: "mara",
  labels: [],
  assigned: false,
  opened_at: NOW - 3 * HOUR,
  updated_at: NOW,
  project_ids: ["app"],
  chat: null,
  ...rest,
});

const linear = (key: string, rest: Partial<IssueRow> = {}): IssueRow =>
  issue(key, {
    issue: { source: "linear", key, title: "Tidy up", url: `https://linear.app/a/issue/${key}` },
    place: "Engineering",
    project_ids: [],
    ...rest,
  });

const page = (rest: Partial<PullsPage> = {}): PullsPage => ({
  pulls: [],
  repositories: [],
  asked_at: NOW,
  ...rest,
});

const issues = (rest: Partial<IssuesPage> = {}): IssuesPage => ({
  issues: [],
  repositories: [],
  asked_at: NOW,
  linear: { workspace: null, person: null, teams: [], team: null, more: false },
  ...rest,
});

const repository = (name: string, rest: Partial<AskedRepository> = {}): AskedRepository => ({
  name,
  project_ids: ["app"],
  asked_at: NOW,
  open: 1,
  listed: 1,
  ...rest,
});

const refused = (text: string): AskProblem => ({ kind: "no_access", text });

describe("what the open page reads and asks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const fake = () => {
    const calls: string[] = [];
    const listeners = new Set<(tab: PullsTab) => void>();
    const answers: { pulls: () => Promise<PullsPage>; issues: () => Promise<IssuesPage> } = {
      pulls: async () => page({ pulls: [pull()] }),
      issues: async () => issues(),
    };
    const api = {
      pulls: () => {
        calls.push("read pulls");
        return answers.pulls();
      },
      issues: () => {
        calls.push("read issues");
        return answers.issues();
      },
      refresh: async (tab: PullsTab, _project: string | null, byHand: boolean) => {
        calls.push(`ask ${tab}${byHand ? " by hand" : ""}`);
      },
      stop: async (tab: PullsTab) => {
        calls.push(`stop ${tab}`);
      },
      onChanged: (listener: (tab: PullsTab) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as unknown as PullsApi;
    return { api, calls, listeners, answers };
  };

  it("asks nobody and listens to nothing until the page opens, nor after it closed", async () => {
    const { api, calls, listeners } = fake();
    const store = new PullsStore(api);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls).toEqual([]);
    expect(listeners.size).toBe(0);

    const close = store.open();
    expect(listeners.size).toBe(1);
    close();
    expect(listeners.size).toBe(0);
    // A round of questions under way ends with the page.
    expect(calls).toEqual(["stop pulls", "stop issues"]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls).toHaveLength(2);
  });

  it("reads once more for any number of changes that come while it reads", async () => {
    const { api, calls, listeners } = fake();
    const store = new PullsStore(api);
    const close = store.open();
    const change = () => {
      for (const listener of listeners) listener("pulls");
    };
    for (let at = 0; at < 20; at += 1) change();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.filter((call) => call === "read pulls")).toHaveLength(2);
    expect(store.getSnapshot().pulls?.pulls).toHaveLength(1);
    change();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.filter((call) => call === "read pulls")).toHaveLength(3);
    close();
  });

  it("tells one tab's rows from the other's", async () => {
    const { api, calls, listeners } = fake();
    const store = new PullsStore(api);
    const close = store.open();
    for (const listener of listeners) listener("issues");
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(["read issues"]);
    close();
  });

  it("keeps the rows it has when a read fails, says why, and forgets the reason after", async () => {
    const { api, answers } = fake();
    const store = new PullsStore(api);
    const close = store.open();
    store.read("pulls");
    await vi.advanceTimersByTimeAsync(1000);
    answers.pulls = async () => {
      throw new Error("Ghost could not read it.");
    };
    store.read("pulls");
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getSnapshot().error).toBe("Ghost could not read it.");
    expect(store.getSnapshot().pulls?.pulls).toHaveLength(1);
    answers.pulls = async () => page();
    store.read("pulls");
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getSnapshot().error).toBeNull();
    close();
  });

  it("reads after it asked and after it was stopped, whatever the answer was", async () => {
    const { api, calls } = fake();
    api.refresh = async () => {
      throw new Error("Not now.");
    };
    const store = new PullsStore(api);
    const close = store.open();
    await store.ask("pulls", true);
    await vi.advanceTimersByTimeAsync(1000);
    // What could not be asked is no reason to show nothing.
    expect(calls).toEqual(["read pulls"]);
    store.stop("pulls");
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(["read pulls", "stop pulls", "read pulls"]);
    close();
  });
});

describe("the filter", () => {
  const memory = () => {
    const kept = new Map<string, string>();
    return {
      kept,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    };
  };

  it("comes back as it was left, and leaves nothing behind once it is off", () => {
    const storage = memory();
    writeFilter(storage, { projectId: "app", mine: true });
    expect(readFilter(storage)).toEqual({ projectId: "app", mine: true });
    writeFilter(storage, NO_FILTER);
    expect(storage.kept.size).toBe(0);
    expect(readFilter(storage)).toEqual(NO_FILTER);
  });

  it.each(["", "nonsense", "null", "[]", '"app"', '{"projectId":7,"mine":"yes"}'])(
    "is none when what was kept is %j",
    (text) => {
      const storage = memory();
      storage.kept.set("ghost.pulls-filter", text);
      expect(readFilter(storage)).toEqual(NO_FILTER);
    },
  );

  it("is this visit's where a window keeps nothing", () => {
    expect(readFilter(null)).toEqual(NO_FILTER);
    const full = {
      ...memory(),
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(() => writeFilter(full, { projectId: "app", mine: true })).not.toThrow();
  });

  it("leaves out other people's pull requests and other projects'", () => {
    const rows = [
      pull({ number: 1 }),
      pull({ number: 2, mine: false }),
      pull({ number: 3, project_ids: ["docs"] }),
    ];
    const shown = (projectId: string | null, mine: boolean) =>
      pullsShown(rows, { projectId, mine }).map((row) => row.number);
    expect(shown(null, false)).toEqual([1, 2, 3]);
    expect(shown(null, true)).toEqual([1, 3]);
    expect(shown("app", false)).toEqual([1, 2]);
    expect(shown("app", true)).toEqual([1]);
  });

  it("sorts issues by whose they are; Linear's are in no project, so none hides them", () => {
    const rows = [
      issue("acme/app#1", { assigned: true }),
      issue("acme/app#2"),
      issue("acme/docs#3", { project_ids: ["docs"] }),
      linear("ENG-4", { assigned: true }),
      linear("ENG-5"),
    ];
    const keys = (projectId: string | null, mine: boolean) => {
      const { assigned, open, linear } = issuesShown(rows, { projectId, mine });
      return [assigned, open, linear].map((part) => part.map((row) => row.issue.key));
    };
    expect(keys(null, false)).toEqual([
      ["acme/app#1"],
      ["acme/app#2", "acme/docs#3"],
      ["ENG-4", "ENG-5"],
    ]);
    expect(keys("docs", false)).toEqual([[], ["acme/docs#3"], ["ENG-4", "ENG-5"]]);
    expect(keys(null, true)).toEqual([["acme/app#1"], [], ["ENG-4"]]);
  });
});

describe("what a row says", () => {
  it("has words for every reason", () => {
    const all: PullReason[] = [
      "chat_asks",
      "conflicts",
      "changes_asked",
      "checks_failed",
      "review_asked",
      "ready",
      "behind",
      "agent_at_work",
      "kept_green",
      "checks_running",
      "unsettled",
      "review_waiting",
      "blocked",
      "merged",
      "closed",
    ];
    const words = all.map((reason) => reasonWords(reason, pull()).text);
    expect(new Set(words).size).toBe(all.length);
    for (const text of words) expect(text).toMatch(/^[A-Z0-9]/);
  });

  it("leads with the weightiest reason, in its colour, and says one more", () => {
    const row = pull({
      reasons: ["conflicts", "checks_failed", "behind"],
      checks: { total: 14, passed: 12, failed: 2, running: 0 },
    });
    expect(standing(row)).toEqual({
      words: ["Conflicts with main", "2 of 14 checks failed"],
      tone: "red",
    });
    // Rust always gives one; without it the row still says its group.
    expect(standing(pull({ reasons: [] })).words).toEqual(["Waiting for others"]);
  });

  it.each([
    [null, null],
    [{ total: 0, passed: 0, failed: 0, running: 0 }, null],
    [{ total: 1, passed: 1, failed: 0, running: 0 }, "1 check passed"],
    [{ total: 14, passed: 14, failed: 0, running: 0 }, "All 14 checks passed"],
    [{ total: 14, passed: 12, failed: 2, running: 0 }, "12 of 14 checks passed"],
  ])("says of checks %j: %s", (checks, words) => {
    expect(checksWords(checks)).toBe(words);
  });

  it("does not say the checks or the review twice", () => {
    expect(pullFacts(pull({ review: "approved", reasons: ["ready"] }), NOW)).toEqual([
      "acme/app #7",
      "All 14 checks passed",
      "Approved",
      "opened 3 hours ago",
    ]);
    const failed = pull({
      mine: false,
      author: "mara",
      reasons: ["changes_asked", "checks_failed"],
      review: "changes_asked",
      checks: { total: 14, passed: 12, failed: 2, running: 0 },
    });
    expect(pullFacts(failed, NOW)).toEqual(["acme/app #7", "by mara", "opened 3 hours ago"]);
    const merged = pull({ group: "done", reasons: ["merged"], ended_at: NOW - HOUR });
    expect(pullFacts(merged, NOW)).toContain("1 hour ago");
  });

  it("names an issue by where it is, with a few of its labels", () => {
    const labels = ["bug", "checkout", "good first issue", "help wanted", "p1", "later"];
    expect(issueFacts(issue("acme/app#12", { labels }), NOW)).toEqual({
      facts: ["acme/app #12", "by mara", "opened 3 hours ago"],
      labels: ["bug", "checkout", "good first issue", "help wanted", "2 more"],
    });
    expect(issueFacts(linear("ENG-4", { author: "" }), NOW)).toEqual({
      facts: ["ENG-4", "Engineering", "opened 3 hours ago"],
      labels: [],
    });
  });
});

describe("what the head says", () => {
  it("counts what is open by what to do, and never what is over", () => {
    const rows = [
      pull({ group: "needs_you" }),
      pull({ group: "waiting" }),
      pull({ group: "waiting" }),
      pull({ group: "drafts" }),
      pull({ group: "done" }),
    ];
    expect(pullsSummary(rows)).toBe("1 needs you, 2 waiting, 1 draft");
    expect(pullsSummary([pull({ group: "needs_you" }), pull({ group: "needs_you" })])).toBe(
      "2 need you",
    );
    expect(pullsSummary([pull({ group: "done" })])).toBe("Nothing is open");
    expect(isDone(pull({ group: "done" }))).toBe(true);
    expect(isDone(pull({ group: "drafts" }))).toBe(false);
  });

  it("counts issues and whose they are", () => {
    expect(issuesSummary([])).toBe("Nothing is open");
    expect(issuesSummary([issue("a/b#1")])).toBe("1 issue");
    expect(issuesSummary([issue("a/b#1", { assigned: true }), linear("ENG-1")])).toBe(
      "2 issues, 1 assigned to you",
    );
  });

  it("says when it asked last, or how far it is", () => {
    expect(askedWords(null, NOW)).toBe("");
    expect(askedWords({ asked_at: null }, NOW)).toBe("");
    expect(askedWords({ asked_at: NOW - HOUR }, NOW)).toBe("Asked 1 hour ago");
    expect(askedWords({ asked_at: NOW, asking: { done: 1, of: 6 } }, NOW)).toBe("Asking 2 of 6");
    expect(askedWords({ asked_at: NOW, asking: { done: 6, of: 6 } }, NOW)).toBe("Asking 6 of 6");
  });
});

describe("what could not be heard", () => {
  it("is one reason when it stands in the way of everything, or every repository gave one", () => {
    const offline: AskProblem = { kind: "offline", text: "No connection." };
    expect(unheard(page({ problem: offline }), NO_FILTER)).toBe(offline);
    const one = repository("acme/app", { problem: refused("No access to app.") });
    const two = repository("acme/docs", {
      project_ids: ["docs"],
      problem: refused("No access to docs."),
    });
    expect(unheard(page({ repositories: [one, two] }), NO_FILTER)?.text).toBe("No access to app.");
    expect(unheard(page({ repositories: [one, repository("acme/web")] }), NO_FILTER)).toBeNull();
    // Of the repositories the filter shows, all are silent.
    const filter = { projectId: "docs", mine: false };
    const web = repository("acme/web");
    expect(unheard(page({ repositories: [web, two] }), filter)?.text).toBe("No access to docs.");
    expect(unheard(page(), NO_FILTER)).toBeNull();
  });

  it("names the time it may be asked again only while that is to come", () => {
    const limited: AskProblem = { kind: "rate_limited", text: "Too often.", until: NOW + HOUR };
    expect(problemWords(limited, NOW)).toMatch(/^Too often\. Ghost asks again after .+\.$/);
    expect(problemWords(limited, NOW + 2 * HOUR)).toBe("Too often.");
    expect(problemWords(refused("No access."), NOW)).toBe("No access.");
  });

  it("says each sentence once, and only of the repositories shown", () => {
    const repositories = [
      repository("acme/app", { problem: refused("No connection.") }),
      repository("acme/web", { problem: refused("No connection.") }),
      repository("acme/docs", { project_ids: ["docs"], problem: refused("No access to docs.") }),
    ];
    expect(repositoryProblems(repositories, NO_FILTER, NOW)).toEqual([
      "No connection.",
      "No access to docs.",
    ]);
    expect(repositoryProblems(repositories, { projectId: "app", mine: false }, NOW)).toEqual([
      "No connection.",
    ]);
  });

  it("says which lists are longer than what is here", () => {
    const repositories = [
      repository("acme/app", { open: 312, listed: 50 }),
      repository("acme/web"),
    ];
    expect(cutLists(repositories, NO_FILTER, "issues")).toEqual([
      "acme/app has 312 open issues. The 50 touched last are here.",
    ]);
  });

  it("says what an agent is not given of an issue", () => {
    const read = (rest: Partial<IssueText>): IssueText => ({
      issue: issue("acme/app#12").issue,
      author: "mara",
      opened_at: NOW,
      text: "State: Open",
      cut: false,
      others: 0,
      ...rest,
    });
    expect(givenWords(read({}))).toBe("An agent is given these words as a quote, never as yours.");
    expect(givenWords(read({ others: 1 }))).toContain(
      "1 comment by people without a say in the repository is left out.",
    );
    expect(givenWords(read({ others: 3, cut: true, issue: linear("ENG-4").issue }))).toBe(
      "An agent is given these words as a quote, never as yours. 3 comments by people outside the workspace are left out. It is long: the rest is on Linear.",
    );
  });
});

describe("what a chat begins with", () => {
  it("names a pull request and an issue by their repository", () => {
    expect(pickOfPull(pull())).toEqual({
      source: "github",
      key: "acme/app#7",
      title: "Fix the sign-in",
      pull: true,
    });
    expect(pickOf(linear("ENG-4").issue)).toEqual({
      source: "linear",
      key: "ENG-4",
      title: "Tidy up",
      pull: false,
    });
    expect(shortKey("acme/app#7")).toBe("#7");
    expect(shortKey("ENG-4")).toBe("ENG-4");
  });

  it("knows one again whatever its letters' case, and never by its number alone", () => {
    const one = { source: "github", key: "Acme/App#7" };
    expect(samePick(one, { source: "github", key: "acme/app#7" })).toBe(true);
    expect(samePick(one, { source: "github", key: "acme/web#7" })).toBe(false);
    expect(samePick(one, { source: "linear", key: "Acme/App#7" })).toBe(false);
  });

  it("has a first message ready, in words that fit", () => {
    expect(readyWords({ pull: false })).toBe("Work on this issue");
    expect(readyWords({ pull: true })).toBe("Work on this pull request");
    expect(readyWords({ pull: true }, true)).toBe("Review this pull request");
  });

  it("starts in the project the page is filtered to, else in the first that has it", () => {
    const row = { project_ids: ["app", "site"] };
    expect(projectOf(row, NO_FILTER)).toBe("app");
    expect(projectOf(row, { projectId: "site", mine: false })).toBe("site");
    expect(projectOf({ project_ids: [] }, NO_FILTER)).toBeNull();
  });
});
