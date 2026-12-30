import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountStatus, RemotePlan } from "../bindings";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: object): Promise<unknown> => null),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {}, isTauri: () => false }));

import {
  accountApi,
  accountDay,
  billingLine,
  FREE_FOR_NOW,
  freeForNow,
  noRoom,
  parseStanding,
  planLine,
  planName,
  planShare,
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

describe("how much of a plan is taken", () => {
  const counted: RemotePlan = {
    required: false,
    signed_in: true,
    settled: true,
    name: "free",
    limit: 2,
    computers: 1,
    no_room: false,
    paused: [],
    pairing_paused: false,
  };
  /** Before the paywall a free account has room for as many as Ghost Plus. */
  const before = { ...free, limit: 25, paywall_from: null };

  it("is said in computers, once the relay counted them", () => {
    expect(planLine(free, counted)).toBe("Free · 1 of 2 computers");
    expect(planLine(plus, { ...counted, name: "plus", limit: 25, computers: 3 })).toBe(
      "Ghost Plus · 3 of 25 computers",
    );
    expect(planLine({ ...free, limit: 1 }, { ...counted, limit: 1 })).toBe(
      "Free · 1 of 1 computer",
    );
    expect(planShare(free, counted)).toBe(0.5);
    expect(planShare(free, { ...counted, computers: 3 })).toBe(1);
  });

  it("is what the plan has room for until then, and with a relay that counts something else", () => {
    for (const plan of [
      null,
      { ...counted, settled: false },
      { ...counted, computers: null },
      { ...counted, computers: null, no_room: true },
    ]) {
      expect(planLine(free, plan)).toBe("Free · 2 computers at once");
      expect(planLine(plus, plan)).toBe("Ghost Plus · 25 computers at once");
      expect(planShare(free, plan)).toBeNull();
    }
  });

  it("names no limit while remote access is free for everyone", () => {
    expect(planLine(before, null)).toBe("Free for now");
    expect(planLine(before, { ...counted, limit: 25 })).toBe("Free for now · 1 computer");
    expect(planLine(before, { ...counted, limit: 25, computers: 2 })).toBe(
      "Free for now · 2 computers",
    );
    expect(planShare(before, { ...counted, limit: 25 })).toBeNull();
    // Whoever pays already has a limit to see.
    expect(planLine({ ...plus, paywall_from: null }, { ...counted, limit: 25 })).toBe(
      "Ghost Plus · 1 of 25 computers",
    );
  });

  it("refuses a computer in one sentence, and never for what is on it", () => {
    const full = { ...counted, computers: 2, no_room: true, paused: ["device", "bot"] };
    expect(noRoom(full)).toBe(
      "Your plan has room for 2 computers. Sign out on one of them, or get Ghost Plus.",
    );
    expect(noRoom({ ...full, name: "plus", limit: 25, computers: 25 })).toBe(
      "Your plan has room for 25 computers. Sign out on one of them.",
    );
    expect(noRoom({ ...full, computers: null })).toBe(
      "Ghost could not check your plan just now. It asks again by itself.",
    );
    // This computer has one of the places: the last of them, or among more than there are now.
    for (const computers of [1, 2, 3]) expect(noRoom({ ...counted, computers })).toBeNull();
    // A relay from before computers were counted pauses single things. It refuses no computer.
    expect(noRoom({ ...counted, computers: null, paused: ["device"] })).toBeNull();
    expect(noRoom({ ...full, settled: false })).toBeNull();
    expect(noRoom(null)).toBeNull();
    expect(noRoom(undefined)).toBeNull();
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
  it("says until when, for how many computers, and what never counts", () => {
    expect(FREE_FOR_NOW).toBe(
      "Remote access is free for now. From late January or early February 2027, more than 2 computers at once will need a paid plan. Phones and bots never count.",
    );
  });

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
