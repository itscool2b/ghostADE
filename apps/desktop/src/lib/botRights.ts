import type { RemoteBot, RemoteBotRights } from "../bindings";

/*
 * What a bot link may do, in one table: the card that links a bot and the bot's own page read their
 * names, their order and their words from it. Whether a call is allowed is decided by the computer
 * for every call (crates/ghost-remote), never here: this keeps the switches on screen true to what
 * the link then has.
 */

export type RightId =
  | "chats"
  | "full"
  | "ship"
  | "ship_unasked"
  | "approve"
  | "forms"
  | "full_access";

export interface Right {
  readonly id: RightId;
  readonly name: string;
  /** What it lets the bot do. */
  readonly on: string;
  /** What is so without it, where that is more than its opposite. */
  readonly off?: string;
  /** The right it is nothing without. */
  readonly needs?: RightId;
}

export const RIGHTS: readonly Right[] = [
  {
    id: "chats",
    name: "Work with your chats",
    on: "Start tasks, steer, queue and stop.",
    off: "Off: it reads your chats and changes nothing.",
  },
  {
    id: "full",
    name: "Full control",
    on: "Change chat settings, review history and use the browser.",
    needs: "chats",
  },
  {
    id: "ship",
    name: "Commit and open pull requests",
    on: "You see each one before it leaves.",
    needs: "chats",
  },
  {
    id: "ship_unasked",
    name: "Ship without asking",
    on: "This bot can commit, push and open pull requests on its own.",
    off: "Ghost asks you before each commit, push and pull request.",
    needs: "ship",
  },
  {
    id: "approve",
    name: "Answer for you",
    on: "It says yes to what your agents ask for.",
    off: "Off: agents ask you, here or on your phone.",
    needs: "chats",
  },
  {
    id: "forms",
    name: "Approve in its own chat",
    on: "Ghost trusts this app to show your choice. It can’t see who pressed the button.",
    off: "Keep questions in Ghost. Full access always excludes forms.",
    needs: "approve",
  },
  {
    id: "full_access",
    name: "Full access",
    on: "A chat it starts may run without asking.",
    needs: "full",
  },
];

/** The rights that are asked about when a bot is linked. The rest are on its page, for later. */
export const FIRST_RIGHTS: readonly RightId[] = ["chats", "full", "ship", "approve"];

/** What a new link may do unless its owner says otherwise: work with chats, in every project. */
export const USUAL_RIGHTS: RemoteBotRights = {
  read_only: false,
  full: false,
  ship: false,
  ship_unasked: false,
  approve: false,
  forms: false,
  brief_hour: null,
  ask_assistant: false,
  full_access: false,
  projects: null,
  day_limit: null,
};

/** What a link may do now, as it is chosen anew. */
export const rightsOf = (link: RemoteBot): RemoteBotRights => ({
  read_only: link.read_only,
  full: link.full,
  ship: link.ship ?? false,
  ship_unasked: link.ship_unasked ?? false,
  approve: link.approve,
  forms: link.forms ?? false,
  brief_hour: link.brief_hour ?? null,
  ask_assistant: link.ask_assistant ?? false,
  full_access: link.full_access,
  projects: link.projects ?? null,
  // A link without a limit has none. A choice without one takes Ghost's own, and says none with 0.
  day_limit: link.day_limit ?? 0,
});

export const right = (id: RightId): Right => RIGHTS.find((one) => one.id === id) as Right;

/** Whether a right was chosen, whatever it needs beside it. */
const chosen = (rights: RemoteBotRights, id: RightId): boolean =>
  id === "chats" ? !rights.read_only : rights[id];

/** The right that is missing for this one to count, or none. */
export function missing(rights: RemoteBotRights, id: RightId): Right | null {
  if (id === "full_access" && has(rights, "full") && !has(rights, "approve")) {
    return right("approve");
  }
  const needs = right(id).needs;
  if (!needs) return null;
  return missing(rights, needs) ?? (chosen(rights, needs) ? null : right(needs));
}

/** Whether the link has this right: chosen, with everything it needs. */
export const has = (rights: RemoteBotRights, id: RightId): boolean =>
  chosen(rights, id) && missing(rights, id) === null;

/** The same choice with one right turned on or off. The others stay as they were chosen. */
export const withRight = (rights: RemoteBotRights, id: RightId, on: boolean): RemoteBotRights =>
  id === "chats" ? { ...rights, read_only: !on } : { ...rights, [id]: on };

/** The rights a link is shown with where it is approved anew: the usual ones, and every one it has. */
export const rightsToSee = (rights: RemoteBotRights): readonly RightId[] =>
  RIGHTS.map(({ id }) => id).filter((id) => FIRST_RIGHTS.includes(id) || has(rights, id));

/** What the link then has: only rights that have what they need. This is what is sent. */
export function coherent(rights: RemoteBotRights): RemoteBotRights {
  return {
    ...rights,
    full: has(rights, "full"),
    ship: has(rights, "ship"),
    ship_unasked: has(rights, "ship_unasked"),
    approve: has(rights, "approve"),
    forms: has(rights, "forms"),
    ask_assistant: !rights.read_only && !!rights.ask_assistant,
    full_access: has(rights, "full_access"),
  };
}

/** A right's line as it stands: what it lets the bot do, what is so without it, or what it needs. */
export function rightLine(rights: RemoteBotRights, id: RightId): string {
  const one = right(id);
  const needs = missing(rights, id);
  if (needs) return `Needs ${needs.name}.`;
  if (id === "ship" && has(rights, "ship_unasked")) return right("ship_unasked").on;
  return has(rights, id) ? one.on : (one.off ?? one.on);
}

/** The projects a link sees, for the button that opens the choice: "All", "web", "2 of 5", "None". */
export function projectsLabel(
  chosenProjects: readonly string[] | null,
  projects: readonly { readonly id: string; readonly name: string }[],
): string {
  if (chosenProjects === null) return "All";
  const known = projects.filter((project) => chosenProjects.includes(project.id));
  if (known.length === 0) return "None";
  return known.length === 1 && known[0] ? known[0].name : `${known.length} of ${projects.length}`;
}
