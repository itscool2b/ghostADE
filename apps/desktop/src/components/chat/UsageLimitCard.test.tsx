import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentAccounts, AgentUsage, ConfigOption, LimitWindow } from "../../bindings";
import type { AgentAccountsApi } from "../../lib/agentAccounts";
import { type AfterLimit, continueOrder, otherModel, UsageLimitCard } from "./UsageLimitCard";

const limit = {
  message: "You've hit your 5-hour limit · resets 5:30pm (America/New_York)",
  resets_at: 1_793_572_200_000,
};

const NOW = 1_793_500_000_000;
const HOUR = 3_600_000;

const accounts: AgentAccounts = {
  agent_id: "claude",
  accounts: [
    { id: "work", name: "Work", added_at: 1 },
    { id: "side", name: "Side", added_at: 2 },
    { id: "spare", name: "Spare", added_at: 3 },
  ],
  active: null,
  unavailable: null,
};

const window = (kind: LimitWindow["kind"], used: number, model: string | null = null) => ({
  label: kind === "session" ? "5 hours" : "7 days",
  used_percent: used,
  resets_at: NOW + 5 * HOUR,
  kind,
  model,
  active: false,
});

const usage: AgentUsage = {
  agent_id: "claude",
  accounts: [
    { account_id: null, windows: [window("session", 100)], observed_at: NOW },
    { account_id: "work", windows: [window("session", 60), window("week", 20)], observed_at: NOW },
    { account_id: "side", windows: [window("session", 100)], observed_at: NOW },
  ],
};

const models: ConfigOption = {
  id: "model",
  name: "Model",
  description: null,
  category: "model",
  kind: {
    type: "select",
    current: "fable",
    choices: [
      { value: "default", name: "Default", description: "Fable 5.2 for most work", group: null },
      { value: "fable", name: "Fable 5.2", description: null, group: null },
      { value: "opus", name: "Opus 5.5", description: null, group: null },
      { value: "sonnet", name: "Sonnet 5.5", description: null, group: null },
    ],
  },
  pending: null,
};

const card = (props: Partial<Parameters<typeof UsageLimitCard>[0]> = {}) =>
  renderToStaticMarkup(
    <UsageLimitCard
      limit={limit}
      chatId="c1"
      agentId="claude"
      agentName="Claude Code"
      accountId={null}
      {...props}
    />,
  );

describe("the usage-limit card", () => {
  it("shows the agent's own words once, without a second reset time", () => {
    const html = card();
    expect(html).toContain("You&#x27;ve hit your 5-hour limit · resets 5:30pm (America/New_York)");
    expect(html).not.toContain("Resets at");
    expect(html).toContain("Once it resets, Send in the queue carries on where it stopped.");
    expect(html).not.toContain("Continue on");
  });

  it("says when the limit resets when the agent's words do not", () => {
    expect(
      card({ limit: { message: "Usage limit reached.", resets_at: limit.resets_at } }),
    ).toContain("Resets ");
  });

  it("offers another model as the one filled answer when only the chat's model ran out", () => {
    const html = card({
      limit: { ...limit, kind: "model", model: "Fable" },
      modelOption: models,
      onModel: async () => {},
    });
    expect(html).toContain("Only Fable&#x27;s own allowance is used up.");
    expect(html).toMatch(/class="g-button g-button-primary"[^>]*>Continue on Opus 5.5</u);
  });

  it("offers another agent as the filled answer when no account can take over", () => {
    const html = card({ otherAgent: { id: "codex", name: "Codex" }, onOtherAgent: () => {} });
    expect(html).toMatch(
      /class="g-button g-button-primary"[^>]*>Continue with (?:<!-- -->)?Codex</u,
    );
    expect(html).toContain("Continue with Codex, or wait for the reset");
  });

  it("becomes one live line while the agent starts again on the chosen account", () => {
    const html = card({
      status: "starting",
      pending: { account_id: "work", name: "Work", waiting: false },
    });
    expect(html).toContain('data-testid="usage-limit-switching"');
    expect(html).toContain("Starting Claude Code on Work…");
    expect(html).not.toContain("g-button");
    const waiting = card({
      status: "running",
      pending: { account_id: "work", name: "Work", waiting: true },
    });
    expect(waiting).toContain("Continues on Work when this turn ends.");
  });

  it("comes back with its choices under the reason when the start failed", () => {
    const html = card({
      status: "failed",
      pending: { account_id: "work", name: "Work", waiting: false },
      startError: "Claude Code could not start.",
      // Accounts come from the API after rendering; Retry needs only that there is one.
      api: {} as AgentAccountsApi,
      otherAgent: { id: "codex", name: "Codex" },
      onOtherAgent: () => {},
    });
    expect(html).not.toContain("usage-limit-switching");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Claude Code could not start.");
    // Retry on the account it was starting on is the one filled answer, and that account is not
    // offered a second time.
    expect(html).toMatch(
      /class="g-button g-button-primary" data-testid="usage-limit-retry" data-account="work"[^>]*>Retry on (?:<!-- -->)?Work</u,
    );
    expect(html.match(/g-button-primary/gu)).toHaveLength(1);
    expect(html).not.toContain('data-testid="usage-limit-account" data-account="work"');
    expect(html).toContain("Continue with Codex");
  });
});

describe("going on after the limit", () => {
  const soon = Date.now() + 2 * HOUR;
  const days = Date.now() + 96 * HOUR;
  const waits = (props: Partial<AfterLimit> = {}): AfterLimit => ({
    goesOn: null,
    queued: true,
    held: true,
    onPlan: async () => {},
    onNow: async () => {},
    onRetry: async () => {},
    ...props,
  });
  const message = "Usage limit reached.";
  const until = (at: number | null) => ({ message, resets_at: at });
  const codex = { otherAgent: { id: "codex", name: "Codex" }, onOtherAgent: () => {} };
  const filled = (html: string) =>
    [...html.matchAll(/g-button-primary" data-testid="([^"]+)"/gu)].map((match) => match[1]);
  const buttons = (html: string) =>
    [...html.matchAll(/<button[^>]*data-testid="([^"]+)"/gu)].map((match) => match[1]);

  it("offers the time in one press, filled where nothing gets on sooner", () => {
    const html = card({ limit: until(soon - 120_000), after: waits({ goesOn: { at: soon } }) });
    expect(html).toMatch(/data-testid="usage-limit-wait"[^>]*>Go on (?:at|tomorrow at) /u);
    expect(filled(html)).toEqual(["usage-limit-wait"]);
    expect(html).toContain("This chat can go on by itself once the limit resets");
  });

  it("puts a wait of hours before another agent, and another agent before a wait of days", () => {
    const hours = card({ limit: until(soon), after: waits({ goesOn: { at: soon } }), ...codex });
    expect(filled(hours)).toEqual(["usage-limit-wait"]);
    expect(buttons(hours)).toEqual(["usage-limit-wait", "usage-limit-agent"]);
    const long = card({ limit: until(days), after: waits({ goesOn: { at: days } }), ...codex });
    expect(filled(long)).toEqual(["usage-limit-agent"]);
    expect(buttons(long)).toEqual(["usage-limit-agent", "usage-limit-wait"]);
  });

  it("keeps the other model as the filled answer where only the chat's model ran out", () => {
    const html = card({
      limit: { ...until(days), kind: "model", model: "Fable" },
      modelOption: models,
      onModel: async () => {},
      after: waits({ goesOn: { at: days } }),
    });
    expect(filled(html)).toEqual(["usage-limit-model"]);
    expect(buttons(html)).toEqual(["usage-limit-model", "usage-limit-wait"]);
  });

  it("says when it goes on, with Go on now and Cancel, and fills nothing", () => {
    const html = card({
      limit: until(soon - 120_000),
      after: waits({ goesOn: { at: soon, planned: true } }),
      ...codex,
    });
    expect(html).toMatch(/Goes on (?:at|tomorrow at) [^<]* and picks up where it stopped\./u);
    expect(filled(html)).toEqual([]);
    expect(buttons(html)).toEqual(["usage-limit-now", "usage-limit-cancel", "usage-limit-agent"]);
    // The reset is not said beside the time it goes on.
    expect(html).not.toContain("Resets ");
  });

  it("says that another account takes over when its room comes sooner", () => {
    const html = card({
      limit: until(days),
      after: waits({ goesOn: { at: soon, planned: true } }),
    });
    expect(html).toMatch(/ on another account and picks up where it stopped\./u);
  });

  it("explains a time later than the reset the agent named", () => {
    for (const planned of [false, true]) {
      const html = card({ limit: until(soon), after: waits({ goesOn: { at: days, planned } }) });
      expect(html).toContain("Another limit of this account lasts until then.");
    }
  });

  it("offers to go on now once the limit is over", () => {
    const past = Date.now() - HOUR;
    const html = card({ limit: until(past), after: waits({ goesOn: { at: past } }), ...codex });
    expect(filled(html)).toEqual(["usage-limit-now"]);
    expect(html).toContain("The limit is over.");
    expect(html).not.toContain("Resets ");
  });

  it("offers nothing it could not keep when the agent named no reset, and says so", () => {
    const html = card({ limit: until(null), after: waits() });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain(
      "Claude Code did not say when the limit ends, so this chat cannot go on by itself.",
    );
    expect(html).toContain("Send in the queue carries on where it stopped.");
  });

  it("is one live line while it goes on, and offers Retry when its agent did not start", () => {
    const going = card({ status: "starting", after: waits({ held: false }) });
    expect(going).toContain('data-testid="usage-limit-going"');
    expect(going).toContain("Going on where it stopped…");
    expect(buttons(going)).toEqual([]);
    const failed = card({
      status: "failed",
      startError: "Claude Code could not start.",
      after: waits({ held: false }),
      ...codex,
    });
    expect(filled(failed)).toEqual(["usage-limit-again"]);
    expect(failed).toContain("Claude Code could not start.");
  });

  it("points at nothing in the queue once what waited there is gone", () => {
    const html = card({ after: waits({ queued: false, held: false }) });
    expect(html).toContain("Once it resets, write again to carry on.");
    expect(html).not.toContain("Send in the queue");
  });
});

describe("the accounts a limited chat continues on", () => {
  it("puts the roomiest first, the unreported next and the used up last, never the limited one", () => {
    expect(continueOrder(accounts, usage, "spare", null, NOW)).toEqual([
      { id: "work", used: 60 },
      { id: null, used: 100 },
      { id: "side", used: 100 },
    ]);
    expect(continueOrder(accounts, usage, null, null, NOW).map((choice) => choice.id)).toEqual([
      "work",
      "spare",
      "side",
    ]);
  });

  it("reads each account by the window that limits this chat's model", () => {
    const fable: AgentUsage = {
      agent_id: "claude",
      accounts: [
        {
          account_id: "work",
          windows: [window("session", 10), window("model", 100, "Fable")],
          observed_at: NOW,
        },
      ],
    };
    expect(continueOrder(accounts, fable, null, "opus Opus 5.5", NOW)[0]).toEqual({
      id: "work",
      used: 10,
    });
    expect(continueOrder(accounts, fable, null, "fable Fable 5.2", NOW).at(-1)).toEqual({
      id: "work",
      used: 100,
    });
  });
});

describe("another model to continue on", () => {
  it("takes the first model the limit does not name, past the default alias", () => {
    expect(otherModel(models, "Fable")).toEqual({
      optionId: "model",
      value: "opus",
      name: "Opus 5.5",
    });
    expect(otherModel(models, "Opus")).toEqual({
      optionId: "model",
      value: "fable",
      name: "Fable 5.2",
    });
    expect(otherModel(models, null)).toBeNull();
    expect(otherModel(null, "Fable")).toBeNull();
  });
});
