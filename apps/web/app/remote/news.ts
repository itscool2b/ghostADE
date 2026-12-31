/**
 * What a computer tells this browser, once the browser has opened its seal, and how a notification
 * says it. It says what the iPhone app's says (`NotificationWords` in apps/ios), and a kind of news
 * this page does not know yet is a plain line. The page and its worker (worker.ts) both use it.
 */

/** One piece of news (`Payload` in crates/ghost-remote/src/push.rs). */
export interface News {
  readonly id: string;
  /** When it was sent, in Unix milliseconds. */
  readonly at: number;
  /** The computer it is from: its id at the relay, and its name. */
  readonly computer: string;
  readonly host: string;
  readonly kind: string;
  readonly chat?: string;
  /** The chat's title. */
  readonly title?: string;
  readonly project?: string;
  readonly agent?: string;
  /** What happened or what is asked. */
  readonly line?: string;
}

/** A text that says something; its ends mean nothing. */
const text = (value: unknown): string | undefined =>
  (typeof value === "string" && value.trim()) || undefined;

/** Reads news out of what was sent, or out of a notification that stands. None: it is not news. */
export function newsFrom(value: unknown): News | null {
  if (value === null || typeof value !== "object") return null;
  const said = value as Partial<Record<keyof News, unknown>>;
  const [id, kind] = [text(said.id), text(said.kind)];
  if (!id || !kind) return null;
  return {
    id,
    at: typeof said.at === "number" && Number.isFinite(said.at) ? said.at : 0,
    computer: text(said.computer) ?? "",
    host: text(said.host) ?? "",
    kind,
    chat: text(said.chat),
    title: text(said.title),
    project: text(said.project),
    agent: text(said.agent),
    line: text(said.line),
  };
}

export function newsOf(sent: string): News | null {
  try {
    return newsFrom(JSON.parse(sent));
  } catch {
    return null;
  }
}

export interface Words {
  readonly title: string;
  readonly body: string;
  /** It makes no sound and does not come up: something is over. */
  readonly quiet: boolean;
}

const clip = (words: string, most: number): string => {
  const letters = [...words];
  return letters.length > most ? `${letters.slice(0, most - 1).join("")}…` : words;
};

/** Without Markdown's marks: a notification draws plain text. */
const plain = (words: string): string => words.replaceAll("`", "").replaceAll("**", "");

/** What happened, in the computer's words or ours. */
function said({ kind, line, host }: News): string {
  switch (kind) {
    case "asking":
      return line ?? "Waiting on you.";
    case "finished":
      return line ?? "Done.";
    case "failed":
      return line ?? "It stopped with an error.";
    case "reviewed":
      return line ?? "The review is in.";
    case "pull_request":
      return line ?? "The pull request changed.";
    case "queued_failed":
      return line ? `Could not start: ${line}` : "Work queued for tonight could not start.";
    case "resolved":
      return line ?? "Answered on the computer.";
    case "test":
      return line ?? `Notifications from ${host || "your computer"} arrive here.`;
    default:
      return line ?? "Something changed on your computer.";
  }
}

/**
 * The words of a notification: the chat's title, what happened, and under it whose it is. The
 * computer is named only to a browser that has `several`.
 */
export function wordsOf(news: News, several: boolean): Words {
  const whose = [news.project, news.agent, several ? news.host : ""].filter(Boolean).join(" · ");
  const words = said(news);
  return {
    title: plain(clip(news.title ?? (news.host || "Ghost"), 120)),
    // What is asked stays as the computer wrote it: a mark may belong to a command, and what is cut
    // says so already.
    body: [news.kind === "asking" ? words : clip(plain(words), 400), whose]
      .filter(Boolean)
      .join("\n"),
    quiet: news.kind === "resolved",
  };
}

export const tagFor = (computer: string, chat: string): string => `${computer}:${chat}`;

/** A chat has one notification, and the next takes its place; so has a test. */
export const tagOf = ({ computer, chat, kind, id }: News): string =>
  tagFor(computer, chat ?? (kind === "test" ? kind : id));

/** Some WebKit registrations support workers but cannot list notifications. */
export async function notifications(
  worker: ServiceWorkerRegistration,
  tag?: string,
): Promise<Notification[]> {
  if (typeof worker.getNotifications !== "function") return [];
  try {
    return await worker.getNotifications(tag === undefined ? undefined : { tag });
  } catch {
    return [];
  }
}

/** The number on the page's icon, where a browser draws one: how many chats stand there asking. */
export async function countAsking(worker: ServiceWorkerRegistration): Promise<void> {
  if (!("setAppBadge" in navigator)) return;
  try {
    const standing = await notifications(worker);
    const asking = standing.filter(({ data }) => newsFrom(data)?.kind === "asking").length;
    await (asking > 0 ? navigator.setAppBadge(asking) : navigator.clearAppBadge());
  } catch {
    // A browser that draws none, or not for this page.
  }
}

/** What the worker tells the open pages. */
export interface Told {
  /** `news`: a notification came up, with this tag. `next`: one was pressed (kept.ts holds it). */
  readonly ghost: "news" | "next";
  readonly tag?: string;
}
