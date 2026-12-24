import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountStatus } from "../bindings";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: object): Promise<unknown> => null),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {}, isTauri: () => false }));

import {
  accountApi,
  accountDay,
  billingLine,
  freeForNow,
  parseStanding,
  planName,
} from "./account";

const free: AccountStatus = {
  available: true,
  signed_in: true,
  email: "person@example.com",
  plan: "free",
  limit: 2,
  free_limit: 2,
  plus_limit: 25,
  paywall_from: 1_700_000_000,
  billing: {
    status: "none",
    interval: null,
    period_end: null,
    cancel_at: null,
    grace_ends: null,
    can_manage: false,
    available: true,
  },
  computers: [],
  max_computers: 5,
  problem: null,
};
const plus: AccountStatus = {
  ...free,
  plan: "plus",
  limit: 25,
  billing: { ...free.billing, status: "active", interval: "year", period_end: 1_800_000_000 },
};

describe("the account's lines", () => {
  it("names the two plans, and anything else as the free one", () => {
    expect(planName("plus")).toBe("Ghost Plus");
    expect(planName("free")).toBe("Free");
    expect(planName("gold")).toBe("Free");
  });

  it("says nothing about billing on a free account", () => {
    expect(billingLine(free)).toBeNull();
  });

  it("says when a subscription renews, and how often it is billed", () => {
    expect(billingLine(plus)).toBe(`Billed yearly. Renews on ${accountDay(1_800_000_000)}.`);
    expect(billingLine({ ...plus, billing: { ...plus.billing, interval: "month" } })).toBe(
      `Billed monthly. Renews on ${accountDay(1_800_000_000)}.`,
    );
  });

  it("says when a cancelled subscription ends instead of when it renews", () => {
    const cancelled = { ...plus, billing: { ...plus.billing, cancel_at: 1_800_000_000 } };
    expect(billingLine(cancelled)).toBe(`Canceled. It ends on ${accountDay(1_800_000_000)}.`);
  });

  it("puts a failed payment before everything else", () => {
    const late = {
      ...plus,
      billing: { ...plus.billing, status: "past_due", grace_ends: 1_790_000_000 },
    };
    expect(billingLine(late)).toBe(
      `A payment failed. Ghost Plus stays until ${accountDay(1_790_000_000)} while your card is tried again.`,
    );
  });
});

describe("how the account stood when the site last answered", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is kept for the page's next opening, without whose account it is", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
    });
    expect(accountApi.standing?.()).toBeNull();
    invoke.mockResolvedValueOnce(plus);
    await accountApi.status();
    const standing = { available: true, signed_in: true, paywall_from: 1_700_000_000 };
    expect(accountApi.standing?.()).toEqual(standing);
    expect([...kept.values()].join()).not.toContain("example.com");
    // Signing out is known at once as well.
    invoke.mockResolvedValueOnce({ ...free, signed_in: false, email: null });
    await accountApi.signOut();
    expect(accountApi.standing?.()).toEqual({ ...standing, signed_in: false });
    // An answer that never came changes nothing.
    invoke.mockRejectedValueOnce(new Error("offline"));
    await expect(accountApi.status()).rejects.toThrow();
    expect(accountApi.standing?.()).toEqual({ ...standing, signed_in: false });
  });

  it("costs nothing where nothing can be kept", async () => {
    const refuse = () => {
      throw new Error("denied");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse });
    invoke.mockResolvedValueOnce(free);
    expect(await accountApi.status()).toEqual(free);
    expect(accountApi.standing?.()).toBeNull();
  });

  it("is not guessed from something else that was kept there", () => {
    for (const text of [null, "", "{", "null", "[]", '"yes"', '{"available":true}'])
      expect(parseStanding(text)).toBeNull();
    expect(parseStanding('{"available":"yes","signed_in":true,"paywall_from":1}')).toBeNull();
    expect(parseStanding('{"available":true,"signed_in":false,"paywall_from":"soon"}')).toEqual({
      available: true,
      signed_in: false,
      paywall_from: null,
    });
  });
});

describe("whether remote access is free for now", () => {
  it("is, where the site has no accounts or no paywall date, or one still to come", () => {
    const now = 1_800_000_000_000;
    expect(freeForNow(null, now)).toBe(true);
    expect(freeForNow({ ...free, available: false }, now)).toBe(true);
    expect(freeForNow({ ...free, paywall_from: null }, now)).toBe(true);
    expect(freeForNow({ ...free, paywall_from: now / 1000 + 60 }, now)).toBe(true);
  });

  it("is not, once the paywall date has come", () => {
    const now = 1_800_000_000_000;
    expect(freeForNow({ ...free, paywall_from: now / 1000 }, now)).toBe(false);
    expect(freeForNow(free, now)).toBe(false);
  });
});
