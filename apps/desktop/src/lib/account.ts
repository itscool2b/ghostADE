import { listen } from "@tauri-apps/api/event";
import { type AccountStatus, commands } from "../bindings";
import { inTauri, settle } from "./ipc";

/**
 * The Ghost account (docs/accounts.md): the one thing remote access through the relay needs once
 * the site has accounts. Its only surface in the app is Settings > Remote access, and only where
 * the site has accounts at all.
 */
export interface AccountApi {
  /** How the account stands, asked of the site now. */
  readonly status: () => Promise<AccountStatus>;
  /** Mails a sign-in code. Signing up and signing in are the same step. */
  readonly start: (email: string) => Promise<void>;
  readonly verify: (email: string, code: string) => Promise<AccountStatus>;
  readonly signOut: () => Promise<AccountStatus>;
  /** Opens Stripe's Checkout for Ghost Plus in the browser. */
  readonly checkout: (interval: "month" | "year") => Promise<void>;
  /** Opens Stripe's portal in the browser: invoices, the card, cancelling. */
  readonly portal: () => Promise<void>;
  /** Takes a computer off the account. */
  readonly forget: (computer: string) => Promise<AccountStatus>;
  /** Deletes the account, with a fresh code mailed by `start`. */
  readonly remove: (code: string) => Promise<AccountStatus>;
  readonly subscribe: (changed: (status: AccountStatus) => void) => () => void;
  /** How the account stood when the site last answered on this device. */
  readonly standing?: () => AccountStanding | null;
}

/** What the shape of the account's page hangs on. */
export type AccountStanding = Pick<AccountStatus, "available" | "signed_in" | "paywall_from">;

/** Nobody is signed in, as far as is known: how the account stands before it was ever asked for. */
export const NOBODY: AccountStanding = { available: true, signed_in: false, paywall_from: null };

const STANDING_KEY = "ghost.account-standing";

/** What was kept of an earlier answer, where it can be read. */
export function parseStanding(text: string | null): AccountStanding | null {
  if (!text) return null;
  try {
    const { available, signed_in, paywall_from } = JSON.parse(text) ?? {};
    if (typeof available !== "boolean" || typeof signed_in !== "boolean") return null;
    return {
      available,
      signed_in,
      paywall_from: Number.isFinite(paywall_from) ? paywall_from : null,
    };
  } catch {
    return null;
  }
}

/**
 * Keeps how the account stands for the page's next opening, which has its shape from the first
 * frame on: the site takes a fifth of a second to answer. Whose account it is is not kept.
 */
function kept(status: AccountStatus): AccountStatus {
  const { available, signed_in, paywall_from } = status;
  try {
    localStorage.setItem(STANDING_KEY, JSON.stringify({ available, signed_in, paywall_from }));
  } catch {
    // Without storage the page makes room when the site has answered.
  }
  return status;
}

/**
 * What Ghost Plus costs, as the site's page and Stripe have it (docs/accounts.md). The page
 * that takes the money is Stripe's and shows the amount itself; this is what the app says
 * before it opens.
 */
export const PLUS_PRICE = { month: "$5 a month", year: "$48 a year" } as const;

/** How many connections a free account holds, as the site has it (docs/accounts.md). */
export const FREE_CONNECTIONS = 2;

/**
 * What the page says while accounts are not turned on (owner, 1 December 2026: "offer free
 * tunnels but say by later jan early feb it wont be available will need to pay for more than 2
 * connections"). Remote access is free and needs no account until then.
 */
export const FREE_FOR_NOW = `Remote access is free for now. From late January or early February 2027, more than ${FREE_CONNECTIONS} connections at once will need a paid plan.`;

/**
 * Whether remote access is still free for everyone: the site has no accounts, or has them with
 * no paywall date yet, or one still to come. From then on a free account holds
 * `FREE_CONNECTIONS`.
 */
export function freeForNow(
  status: Pick<AccountStatus, "available" | "paywall_from"> | null,
  now = Date.now(),
): boolean {
  if (status?.available !== true) return true;
  return status.paywall_from === null || status.paywall_from * 1000 > now;
}

export const accountApi: AccountApi = {
  status: async () => kept(await settle(commands.accountStatus())),
  start: async (email) => {
    await settle(commands.accountStart(email));
  },
  verify: async (email, code) => kept(await settle(commands.accountVerify(email, code))),
  signOut: async () => kept(await settle(commands.accountSignOut())),
  checkout: async (interval) => {
    await settle(commands.accountCheckout(interval));
  },
  portal: async () => {
    await settle(commands.accountPortal());
  },
  forget: (computer) => settle(commands.accountForget(computer)),
  remove: async (code) => kept(await settle(commands.accountDelete(code))),
  standing: () => {
    try {
      return parseStanding(localStorage.getItem(STANDING_KEY));
    } catch {
      return null;
    }
  },
  subscribe: (changed) => {
    if (!inTauri()) return () => {};
    let stopped = false;
    let stop: (() => void) | null = null;
    void listen<AccountStatus>("ghost-account-changed", (event) =>
      changed(kept(event.payload)),
    ).then(
      (unlisten) => {
        if (stopped) unlisten();
        else stop = unlisten;
      },
      () => {},
    );
    return () => {
      stopped = true;
      stop?.();
    };
  },
};

/** A day as the account's lines say it: "8 December 2026". `seconds` since 1970. */
export function accountDay(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** The plan's name as a person reads it. */
export function planName(plan: string): string {
  return plan === "plus" ? "Ghost Plus" : "Free";
}

/**
 * One line on how the subscription stands, or nothing for a free account: when it renews, when
 * it ends once cancelled, or that a payment failed and when the limit drops if none goes through.
 */
export function billingLine(status: AccountStatus): string | null {
  const { billing } = status;
  if (billing.grace_ends != null)
    return `A payment failed. Ghost Plus stays until ${accountDay(billing.grace_ends)} while your card is tried again.`;
  if (status.plan !== "plus") return null;
  if (billing.cancel_at != null) return `Canceled. It ends on ${accountDay(billing.cancel_at)}.`;
  if (billing.period_end != null) {
    const every = billing.interval === "year" ? "yearly" : "monthly";
    return `Billed ${every}. Renews on ${accountDay(billing.period_end)}.`;
  }
  return null;
}
