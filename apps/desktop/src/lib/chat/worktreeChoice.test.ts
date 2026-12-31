import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  IssuePick,
  WorktreeChatInput,
  WorktreeChatPlan,
  WorktreeChatPreview,
  WorktreeChatResult,
} from "../../bindings";
import type { WorktreeChatApi } from "../worktreeChat";
import {
  EXPIRY_MARGIN_MS,
  type IssueChatApi,
  REVIEW_DELAY_MS,
  startingBranch,
  startingLabel,
  WorktreeChoice,
} from "./worktreeChoice";

const BRANCHES = ["main", "release/1.4"];

function plan(input: WorktreeChatInput, token: string, overrides: Partial<WorktreeChatPlan> = {}) {
  const start = input.start_branch ?? "main";
  const branch = input.branch ?? `ghost/generated-${token}`;
  const value: WorktreeChatPlan = {
    token,
    source: {
      root: "/code/app",
      branch: "main",
      head: "abc",
      files: [],
      blockers: [],
      has_submodules: false,
      is_linked_worktree: false,
    },
    starting_branch: start,
    starting_commit: "abc",
    starting_remote: input.from_remote && !input.bring_changes ? `origin/${start}` : null,
    remote: "origin",
    start_note: null,
    branch,
    branch_generated: input.branch === null,
    path: `/worktrees/app-${token}`,
    bring_changes: input.bring_changes,
    local_branches: BRANCHES,
    setup: input.run_setup ? { files: [".env"], command: null } : null,
    chip: { mode: "worktree", starting_branch: start, branch, label: "" },
    warnings: [],
    expires_at: Date.now() + 600_000,
    ...overrides,
  };
  return value;
}

/** Rust's review, imitated: typed names that exist are refused; tokens count up. */
function fakeApi(answer?: (input: WorktreeChatInput) => WorktreeChatPreview | Error) {
  const inputs: WorktreeChatInput[] = [];
  const applied: string[] = [];
  let count = 0;
  const api: WorktreeChatApi = {
    preview: vi.fn(async (input: WorktreeChatInput) => {
      inputs.push(input);
      const custom = answer?.(input);
      if (custom instanceof Error) throw custom;
      if (custom) return custom;
      if (input.branch && BRANCHES.includes(input.branch))
        throw new Error("A branch with this name, or one that overlaps it, already exists.");
      return { type: "worktree" as const, plan: plan(input, `t${++count}`) };
    }),
    apply: vi.fn(async (token: string) => {
      applied.push(token);
      return { token } as unknown as WorktreeChatResult;
    }),
    start: vi.fn(async () => {}),
    setupTerminal: vi.fn(),
  };
  return { api, inputs, applied };
}

async function settle() {
  await vi.advanceTimersByTimeAsync(REVIEW_DELAY_MS + 10);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-27T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the new chat's worktree choice", () => {
  it("defaults to a reviewed worktree from the latest default branch with nothing to click", async () => {
    const { api, inputs } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    expect(choice.getSnapshot().kind).toBe("checking");
    await settle();
    const view = choice.getSnapshot();
    expect(view.kind).toBe("git");
    expect(view.options.mode).toBe("worktree");
    expect(view.plan?.token).toBe("t1");
    expect(startingBranch(view)).toBe("main");
    // The chip names where the commit comes from: the remote branch, fetched first.
    expect(startingLabel(view)).toBe("origin/main");
    expect(inputs).toEqual([
      {
        folder_id: "folder",
        agent_id: "claude",
        start_branch: null,
        branch: null,
        title: null,
        bring_changes: false,
        run_setup: true,
        from_remote: true,
      },
    ]);
    expect(view.setupSaved).toBe(true);
    await expect(choice.resolve()).resolves.toEqual({ type: "worktree", plan: view.plan });
  });

  it("keeps the generated branch name while other options change", async () => {
    const { api, inputs } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    const generated = choice.getSnapshot().plan?.branch;
    choice.propose({ startBranch: "release/1.4" }, "start");
    expect(choice.getSnapshot().pending).toBe(true);
    await settle();
    expect(inputs[1]).toMatchObject({ start_branch: "release/1.4", branch: generated });
    expect(choice.getSnapshot().plan?.branch).toBe(generated);
    expect(startingBranch(choice.getSnapshot())).toBe("release/1.4");
  });

  it("reuses a fresh review for options it has already seen", async () => {
    const { api } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    choice.propose({ fromRemote: false }, "remote");
    await settle();
    choice.propose({ fromRemote: true }, "remote");
    await settle();
    choice.propose({ mode: "local" }, "mode");
    choice.propose({ mode: "worktree" }, "mode");
    await settle();
    // The first review, then the local start; the rest came from the cache.
    expect(api.preview).toHaveBeenCalledTimes(2);
    expect(choice.getSnapshot().plan?.token).toBe("t1");
  });

  it("puts a refused branch name back and shows why beside the field", async () => {
    const { api } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    const reviewed = choice.getSnapshot().plan;
    choice.propose({ branch: "main" }, "branch");
    await settle();
    const view = choice.getSnapshot();
    expect(view.error).toEqual({
      field: "branch",
      message: "A branch with this name, or one that overlaps it, already exists.",
    });
    expect(view.options.branch).toBeNull();
    expect(view.plan).toBe(reviewed);
    // Create never applies other options while a refusal shows.
    await expect(choice.resolve()).resolves.toEqual({ type: "stop" });
    choice.propose({ branch: "ghost/my-name" }, "branch");
    await settle();
    expect(choice.getSnapshot().error).toBeNull();
    expect(choice.getSnapshot().plan?.branch).toBe("ghost/my-name");
  });

  it("names a branch at once, without waiting for the review delay", async () => {
    const { api } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    choice.propose({ branch: "ghost/typed" }, "branch");
    await vi.advanceTimersByTimeAsync(0);
    expect(api.preview).toHaveBeenCalledTimes(2);
  });

  it("works directly in a plain folder", async () => {
    const { api } = fakeApi(() => ({
      type: "not_git_repository",
      folder: "/code/notes",
      message: "This folder is not a Git repository.",
      chip: { mode: "direct", starting_branch: null, branch: null, label: "Direct in notes" },
    }));
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    expect(choice.getSnapshot()).toMatchObject({ kind: "plain", plan: null });
    await expect(choice.resolve()).resolves.toEqual({ type: "local" });
  });

  it("falls back to Local with the reason when the folder cannot have a worktree", async () => {
    const { api } = fakeApi(() => new Error("The starting branch has no commit yet."));
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    // Create during the first review stops, so the reason is seen before a local chat is made.
    await expect(choice.resolve()).resolves.toEqual({ type: "stop" });
    expect(choice.getSnapshot()).toMatchObject({
      kind: "git",
      options: { mode: "local" },
      unavailable: "The starting branch has no commit yet.",
    });
    await expect(choice.resolve()).resolves.toEqual({ type: "local" });
    // Trying Worktree again keeps Local and says why beside the switch.
    choice.propose({ mode: "worktree" }, "mode");
    await settle();
    expect(choice.getSnapshot()).toMatchObject({
      options: { mode: "local" },
      error: { field: "mode", message: "The starting branch has no commit yet." },
    });
  });

  it("drops answers for a folder that is no longer chosen", async () => {
    const resolvers: ((value: WorktreeChatPreview) => void)[] = [];
    const api = fakeApi().api;
    api.preview = vi.fn(
      (input: WorktreeChatInput) =>
        new Promise<WorktreeChatPreview>((resolve) => {
          resolvers.push((value) => resolve(value));
          void input;
        }),
    );
    const choice = new WorktreeChoice(api);
    choice.target("first", "claude");
    await settle();
    choice.target("second", "claude");
    await settle();
    const answer = (token: string, folder: string): WorktreeChatPreview => ({
      type: "worktree",
      plan: plan(
        {
          folder_id: folder,
          agent_id: "claude",
          start_branch: null,
          branch: null,
          title: null,
          bring_changes: false,
          run_setup: true,
          from_remote: true,
        },
        token,
      ),
    });
    resolvers[1]?.(answer("second", "second"));
    await vi.advanceTimersByTimeAsync(0);
    resolvers[0]?.(answer("first", "first"));
    await vi.advanceTimersByTimeAsync(0);
    expect(choice.getSnapshot().plan?.token).toBe("second");
  });

  it("reviews a plan again before Create when it is about to expire", async () => {
    const { api } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    vi.setSystemTime(Date.now() + 600_000 - EXPIRY_MARGIN_MS + 1);
    const decision = choice.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await expect(decision).resolves.toMatchObject({ type: "worktree", plan: { token: "t2" } });
  });

  it("creates from the reviewed token, and reviews again after a refusal", async () => {
    const { api, applied } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    const first = choice.getSnapshot().plan as WorktreeChatPlan;
    api.apply = vi.fn(async (token: string) => {
      applied.push(token);
      throw new Error("This worktree chat preview expired or was already used. Review it again.");
    });
    await expect(choice.create(first)).rejects.toThrow("expired");
    expect(choice.getSnapshot().creating).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    const fresh = choice.getSnapshot().plan as WorktreeChatPlan;
    expect(fresh.token).toBe("t2");
    expect(applied).toEqual(["t1"]);
  });

  it("chooses Local at once, and turns off bringing changes from another branch", async () => {
    const { api } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    choice.propose({ bringChanges: true }, "bring");
    await settle();
    choice.propose({ startBranch: "release/1.4" }, "start");
    expect(choice.getSnapshot().options).toMatchObject({
      startBranch: "release/1.4",
      bringChanges: false,
    });
    choice.propose({ mode: "local" }, "mode");
    expect(choice.getSnapshot()).toMatchObject({ pending: false, options: { mode: "local" } });
    await expect(choice.resolve()).resolves.toEqual({ type: "local" });
  });

  it("brings changes from the folder's own branch as it is, never from the latest", async () => {
    const { api, inputs } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    choice.propose({ startBranch: "release/1.4" }, "start");
    await settle();
    // Bringing changes moves the start to where they are: the current branch, not fetched.
    choice.propose({ bringChanges: true }, "bring");
    expect(choice.getSnapshot().options).toMatchObject({
      startBranch: "main",
      fromRemote: false,
      bringChanges: true,
    });
    await settle();
    expect(inputs.at(-1)).toMatchObject({
      start_branch: "main",
      bring_changes: true,
      from_remote: false,
    });
    expect(startingLabel(choice.getSnapshot())).toBe("main");
    // Asking for the latest again leaves the changes behind.
    choice.propose({ fromRemote: true }, "remote");
    expect(choice.getSnapshot().options).toMatchObject({ fromRemote: true, bringChanges: false });
    await settle();
    expect(startingLabel(choice.getSnapshot())).toBe("origin/main");
  });

  it("shows the branch a change asks for until its review comes back", async () => {
    const { api } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    choice.propose({ startBranch: "release/1.4" }, "start");
    expect(startingLabel(choice.getSnapshot())).toBe("release/1.4");
    await settle();
    expect(startingLabel(choice.getSnapshot())).toBe("origin/release/1.4");
  });

  describe("with what the chat begins with", () => {
    const ISSUE: IssuePick = { source: "github", key: "acme/app#12", title: "", pull: false };
    const PULL: IssuePick = { source: "github", key: "acme/app#7", title: "", pull: true };
    const OTHER: IssuePick = { ...PULL, key: "acme/app#8" };

    /** Rust's reviews for an issue or a pull request: their tokens say what they were made for. */
    function fakeIssues(answer?: (pick: IssuePick) => WorktreeChatPreview | Error | undefined) {
      const asked: [WorktreeChatInput, string][] = [];
      const applied: [string, string][] = [];
      let count = 0;
      const issues: IssueChatApi = {
        preview: vi.fn(async (input: WorktreeChatInput, pick: IssuePick) => {
          asked.push([input, pick.key]);
          const custom = answer?.(pick);
          if (custom instanceof Error) throw custom;
          if (custom) return custom;
          const branch = pick.pull ? "fix/login" : "ghost/issue-12";
          const token = `${pick.key} ${++count}`;
          return {
            type: "worktree" as const,
            plan: plan(input, token, input.branch ? {} : { branch }),
          };
        }),
        apply: vi.fn(async (token: string, pick: IssuePick) => {
          applied.push([token, pick.key]);
          return { token } as unknown as WorktreeChatResult;
        }),
      };
      return { issues, asked, applied };
    }

    async function chosen(
      answer?: (pick: IssuePick) => WorktreeChatPreview | Error | undefined,
      ordinary = fakeApi(),
    ) {
      const rust = fakeIssues(answer);
      const choice = new WorktreeChoice(ordinary.api, rust.issues);
      choice.target("folder", "claude");
      await settle();
      return { ...ordinary, ...rust, choice, appliedPlain: ordinary.applied };
    }

    it("asks for the branch again for an issue, and keeps what the person chose", async () => {
      const { choice, asked, applied, appliedPlain } = await chosen();
      choice.propose({ startBranch: "release/1.4", runSetup: false }, "start");
      await settle();
      choice.begins(ISSUE);
      expect(choice.getSnapshot()).toMatchObject({ kind: "git", pending: true });
      await settle();
      // The generated name went with what it was made for; the start and the setup are the person's.
      expect(asked).toHaveLength(1);
      expect(asked[0]?.[0]).toMatchObject({
        start_branch: "release/1.4",
        branch: null,
        run_setup: false,
      });
      const decision = await choice.resolve();
      if (decision.type !== "worktree") throw new Error(decision.type);
      expect(decision.plan.branch).toBe("ghost/issue-12");
      await choice.create(decision.plan);
      // Rust is told what the plan is for, and holds it against what it reviewed.
      expect(applied).toEqual([["acme/app#12 1", "acme/app#12"]]);
      expect(appliedPlain).toEqual([]);
    });

    it("keeps a branch name the person typed", async () => {
      const { choice, asked } = await chosen();
      choice.propose({ branch: "ghost/mine" }, "branch");
      await settle();
      choice.begins(ISSUE);
      await settle();
      expect(asked.at(-1)?.[0]).toMatchObject({ branch: "ghost/mine" });
    });

    it("leaves the folder itself alone for an issue", async () => {
      const { choice, issues } = await chosen();
      choice.propose({ mode: "local" }, "mode");
      choice.begins(ISSUE);
      await settle();
      expect(issues.preview).not.toHaveBeenCalled();
      await expect(choice.resolve()).resolves.toEqual({ type: "local" });
      // A worktree after all is the issue's.
      choice.propose({ mode: "worktree" }, "mode");
      await settle();
      expect(choice.getSnapshot().plan?.branch).toBe("ghost/issue-12");
    });

    it("lets a pull request decide the branch, whatever was chosen before", async () => {
      const { choice, asked, applied } = await chosen();
      choice.propose({ mode: "local" }, "mode");
      choice.begins(PULL);
      expect(choice.getSnapshot()).toMatchObject({ kind: "checking", plan: null });
      await settle();
      expect(asked.at(-1)?.[0]).toMatchObject({
        start_branch: null,
        branch: null,
        bring_changes: false,
      });
      const decision = await choice.resolve();
      if (decision.type !== "worktree") throw new Error(decision.type);
      await choice.create(decision.plan);
      expect(applied).toEqual([["acme/app#7 1", "acme/app#7"]]);
    });

    it("asks nothing again for the same one", async () => {
      const { choice, issues } = await chosen();
      choice.begins(PULL);
      await settle();
      choice.begins({ ...PULL, key: "Acme/App#7", title: "Another spelling" });
      await settle();
      expect(issues.preview).toHaveBeenCalledTimes(1);
      expect(choice.getSnapshot().pending).toBe(false);
    });

    it("never lets a plan that was asked for before it become a pull request's", async () => {
      // The ordinary review takes its time; the pull request is chosen meanwhile.
      const waiting: ((value: WorktreeChatPreview) => void)[] = [];
      const ordinary = fakeApi();
      ordinary.api.preview = vi.fn(
        () => new Promise<WorktreeChatPreview>((resolve) => waiting.push(resolve)),
      );
      const { choice, asked, applied, appliedPlain } = await chosen(undefined, ordinary);
      expect(waiting).toHaveLength(1);
      choice.begins(PULL);
      const input = {
        folder_id: "folder",
        agent_id: "claude",
        start_branch: null,
        branch: null,
        title: null,
        bring_changes: false,
        run_setup: true,
        from_remote: true,
      };
      // It answers after the choice, with the same options as the pull request's own review has.
      waiting[0]?.({ type: "worktree", plan: plan(input, "ordinary") });
      await vi.advanceTimersByTimeAsync(0);
      expect(choice.getSnapshot()).toMatchObject({ kind: "checking", plan: null });
      await settle();
      expect(asked.map(([, key]) => key)).toEqual(["acme/app#7"]);
      const decision = await choice.resolve();
      if (decision.type !== "worktree") throw new Error(decision.type);
      expect(decision.plan.token).toBe("acme/app#7 1");
      await choice.create(decision.plan);
      expect(applied).toEqual([["acme/app#7 1", "acme/app#7"]]);
      expect(appliedPlain).toEqual([]);
    });

    it("never lets one pull request's plan become another's, nor an ordinary chat's", async () => {
      const waiting: ((value: WorktreeChatPreview) => void)[] = [];
      const { choice, issues, inputs, asked } = await chosen();
      const answered = issues.preview;
      issues.preview = vi.fn(
        () => new Promise<WorktreeChatPreview>((resolve) => waiting.push(resolve)),
      );
      choice.begins(PULL);
      await settle();
      expect(waiting).toHaveLength(1);
      issues.preview = answered;
      choice.begins(OTHER);
      const late = plan(inputs[0] as WorktreeChatInput, "of the first");
      waiting[0]?.({ type: "worktree", plan: late });
      await settle();
      expect(asked.map(([, key]) => key)).toEqual(["acme/app#8"]);
      expect(choice.getSnapshot().plan?.token).toBe("acme/app#8 1");
      choice.begins(null);
      await settle();
      expect(choice.getSnapshot().plan?.token).toBe("t2");
    });

    it("starts nothing at all when a pull request's branch cannot be had", async () => {
      let refuse = true;
      const { choice } = await chosen(() =>
        refuse ? new Error("Pull request 7 of acme/app is no longer open.") : undefined,
      );
      choice.begins(PULL);
      await settle();
      expect(choice.getSnapshot()).toMatchObject({
        options: { mode: "worktree" },
        plan: null,
        pending: false,
        unavailable: "Pull request 7 of acme/app is no longer open.",
      });
      // Never the folder itself instead, however often Create is pressed.
      await expect(choice.resolve()).resolves.toEqual({ type: "stop" });
      await expect(choice.resolve()).resolves.toEqual({ type: "stop" });
      refuse = false;
      choice.again();
      expect(choice.getSnapshot()).toMatchObject({ kind: "checking", unavailable: null });
      await settle();
      await expect(choice.resolve()).resolves.toMatchObject({ type: "worktree" });
    });

    it("works in the folder when that is where the pull request's branch is", async () => {
      const message =
        "fix/login is checked out in the project's own folder, so the chat works there.";
      const { choice } = await chosen(() => ({
        type: "in_folder",
        folder: "/code/app",
        message,
        chip: {
          mode: "direct",
          starting_branch: null,
          branch: "fix/login",
          label: "Direct in app",
        },
      }));
      choice.begins(PULL);
      await settle();
      expect(choice.getSnapshot()).toMatchObject({ kind: "plain", plain: message });
      await expect(choice.resolve()).resolves.toEqual({ type: "local" });
    });

    it("gives the folder its options back once the pull request is taken out", async () => {
      const { choice } = await chosen(() => new Error("No."));
      choice.begins(PULL);
      await settle();
      choice.begins(null);
      expect(choice.getSnapshot()).toMatchObject({ kind: "checking", unavailable: null });
      await settle();
      expect(choice.getSnapshot()).toMatchObject({ kind: "git", unavailable: null });
      choice.propose({ mode: "local" }, "mode");
      await expect(choice.resolve()).resolves.toEqual({ type: "local" });
    });
  });

  it("starts over for another folder and forgets everything when left", async () => {
    const { api } = fakeApi();
    const choice = new WorktreeChoice(api);
    choice.target("folder", "claude");
    await settle();
    choice.propose({ mode: "local" }, "mode");
    choice.target("other", "claude");
    expect(choice.getSnapshot()).toMatchObject({ kind: "checking", options: { mode: "worktree" } });
    choice.target(null, null);
    expect(choice.getSnapshot().kind).toBe("none");
    await settle();
    expect(choice.getSnapshot().kind).toBe("none");
  });
});
