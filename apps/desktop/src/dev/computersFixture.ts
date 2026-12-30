import type {
  BrowserRect,
  ComputerState,
  ComputersEvent,
  ComputerTarget,
  OtherComputer,
  WaitingThere,
} from "../bindings";
import type { ComputersApi } from "../lib/computers";

/**
 * The person's other computers for development previews (docs/remote-sessions.md, "From another
 * computer"): nothing connects anywhere. A same-origin frame stands in for each computer's page. It
 * is laid where the window asks and drawn above every element, as the native page is, so its place,
 * what opens over it and who has the keyboard can be looked at. `window.computersFixture` plays the
 * other side and records what the window asked for.
 *
 * `?computers=` says which there are and how each stands, `name:state:waiting` by commas
 * (`studio:ready:2,attic:away`); `none` is a window without one, as is every preview but their own
 * and Remote access with `?remote=on`. `?computers-off` is a system that
 * cannot show them. `?computer-page=` draws that address in the frames instead, for a look at the
 * remote page itself from the site's own server.
 */
export interface ComputersFixture {
  readonly computers: () => readonly OtherComputer[];
  /** What the window asked for, in order: `add`, `show:studio:chat-1`, `remove:attic`. */
  readonly calls: () => readonly string[];
  readonly placements: { id: string; rect: BrowserRect | null; visible: boolean }[];
  /** Each computer whose page was given the keyboard, in order. */
  readonly focused: string[];
  /** How often the keyboard was taken back from a page. */
  readonly taken: () => number;
  readonly dark: () => boolean | null;
  /** How many follow how the computers stand. */
  readonly following: () => number;
  /** A computer says how it stands now. */
  readonly say: (id: string, change: Partial<OtherComputer>) => void;
  /** So many of its chats wait for the person. */
  readonly waits: (id: string, count: number) => void;
  /** One of Ghost's own shortcuts was pressed in a page. */
  readonly press: (key: string) => void;
  /** A notification of another computer was pressed. */
  readonly notified: (computer: string, chat: string) => void;
  /** The page that stands in for a computer's, once it was laid. */
  readonly page: (id: string) => HTMLIFrameElement | null;
  /** What each `show` answers from now on: a sentence refuses it. */
  refuses: string | null;
  /** Hold a slow opening until its state has been inspected, regardless of browser load. */
  readonly holdOpening: () => void;
  readonly finishOpening: () => void;
  /** How long a computer takes to answer when it is opened or added. */
  takes: number;
}

declare global {
  interface Window {
    computersFixture?: ComputersFixture;
  }
}

const MINUTE = 60_000;
const WANTS = [
  "Codex wants to run a command",
  "Claude Code has a question",
  "Grok Build wants to change files",
  "Claude Code has a plan for you",
] as const;
const waiting = (count: number, since = Date.now()): WaitingThere[] =>
  Array.from({ length: count }, (_, at) => ({
    chat: `there-${at + 1}`,
    text: WANTS[at % WANTS.length] ?? "An agent needs you",
    since,
  }));

/** The states in which its page is loaded. */
const LOADED: ReadonlySet<ComputerState> = new Set([
  "connecting",
  "ready",
  "away",
  "signed_out",
  "paused",
  "elsewhere",
  "removed",
  "version",
  "unpaired",
  "quiet",
]);
/** How long ago one that is not there now was. */
const SEEN: Partial<Record<ComputerState, number>> = {
  asleep: 12 * MINUTE,
  away: 3 * 60 * MINUTE,
  removed: 26 * 60 * MINUTE,
  unreached: 5 * MINUTE,
};

const idOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

function computer(name: string, state: ComputerState, waits = 0): OtherComputer {
  return {
    id: idOf(name),
    name,
    state,
    seen_at: Date.now() - (SEEN[state] ?? 0),
    open: LOADED.has(state),
    chat: null,
    waiting: state === "ready" ? waiting(waits) : [],
  };
}

function asked(): OtherComputer[] {
  const query = new URLSearchParams(location.search);
  const has = query.get("preview") === "computers" || query.get("remote") === "on";
  const given = query.get("computers") ?? (has ? "studio:ready:2,attic:asleep" : "none");
  if (given === "none") return [];
  return given.split(",").map((part) => {
    const [name = "studio", state = "ready", waits = "0"] = part.split(":");
    return computer(name, state as ComputerState, Number(waits));
  });
}

/** A computer's remote page as this window sees it: its list, on the ground of the pane around it. */
const PAGE = (
  name: string,
) => `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title><style>
  html { height: 100%; --ground: #ffffff; --ink: #1c1c1c; --soft: #6b6b6b; --line: #ececec; }
  html[data-look="dark"] { --ground: #101010; --ink: #ededed; --soft: #9b9b9b; --line: #262626; }
  * { box-sizing: border-box; }
  body { min-height: 100%; margin: 0; font: 14px/1.5 system-ui, sans-serif; color: var(--ink); background: var(--ground); }
  main { max-width: 720px; margin: 0 auto; padding: 20px 20px 40px; }
  h2 { margin: 20px 0 6px; font-size: 13px; font-weight: 500; color: var(--soft); }
  ul { margin: 0; padding: 0; list-style: none; }
  li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; }
  small { color: var(--soft); font-size: 12px; }
  input { width: 100%; margin-top: 24px; padding: 10px 14px; border: 1px solid var(--line); border-radius: 14px; color: inherit; background: transparent; font: inherit; }
</style></head><body><main>
  <h2>Needs you</h2>
  <ul><li>Tighten the nightly build <small>Codex</small></li></ul>
  <h2>storefront</h2>
  <ul><li>Fix the checkout total <small>4m</small></li><li>Add search to the catalog <small>2h</small></li><li>Measure the cold start <small>1d</small></li></ul>
  <h2>handbook</h2>
  <ul><li>Rewrite the onboarding guide <small>1d</small></li></ul>
  <input aria-label="Message" placeholder="Message">
</main></body></html>`;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The page as a picture: what it holds, drawn by the browser itself. */
function drawn(frame: HTMLIFrameElement): string | null {
  const page = frame.contentDocument?.documentElement;
  const { clientWidth: width, clientHeight: height } = frame;
  if (!page || !width || !height) return null;
  const inside = new XMLSerializer().serializeToString(page);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${inside}</foreignObject></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function computersFixture(): ComputersApi {
  const query = new URLSearchParams(location.search);
  const unavailable = query.has("computers-off")
    ? "Using another computer from this window needs macOS 14 or later."
    : null;
  const address = query.get("computer-page");
  // Where none can be shown, none is open.
  let computers = unavailable ? asked().map(({ name }) => computer(name, "asleep")) : asked();
  let dark: boolean | null = null;
  let taken = 0;
  let cancelled = false;
  let target: ComputerTarget | null = null;
  const calls: string[] = [];
  const listeners = new Set<(event: ComputersEvent) => void>();
  const frames = new Map<string, HTMLIFrameElement>();
  const placements: ComputersFixture["placements"] = [];
  const focused: string[] = [];

  const tell = (event: ComputersEvent) => {
    for (const listener of [...listeners]) listener(structuredClone(event));
  };
  const change = (next: OtherComputer[]) => {
    computers = next;
    tell({ type: "changed", computers });
  };
  const say = (id: string, part: Partial<OtherComputer>) =>
    change(computers.map((entry) => (entry.id === id ? { ...entry, ...part } : entry)));
  const paint = (frame: HTMLIFrameElement) => {
    const page = frame.contentDocument?.documentElement;
    if (page) page.dataset.look = dark ? "dark" : "light";
  };

  let opening: Promise<void> | null = null;
  let resume: (() => void) | null = null;
  const fixture: ComputersFixture = {
    computers: () => structuredClone(computers),
    calls: () => [...calls],
    placements,
    focused,
    taken: () => taken,
    dark: () => dark,
    following: () => listeners.size,
    say,
    waits: (id, count) => say(id, { waiting: waiting(count) }),
    press: (key) => tell({ type: "key", key }),
    notified: (at, chat) => {
      target = { computer: at, chat };
      tell({ type: "open" });
    },
    page: (id) => frames.get(id) ?? null,
    holdOpening: () => {
      opening ??= new Promise<void>((resolve) => {
        resume = resolve;
      });
    },
    finishOpening: () => {
      resume?.();
      resume = null;
      opening = null;
    },
    refuses: null,
    takes: 60,
  };
  window.computersFixture = fixture;

  /** Its page opens, and the computer answers. */
  const wake = async (id: string) => {
    say(id, { state: "opening", open: false });
    await (opening ?? sleep(fixture.takes));
    say(id, { state: "connecting", open: true });
    await sleep(fixture.takes);
    say(id, { state: "ready", seen_at: Date.now() });
  };

  return {
    list: async () => ({ unavailable, computers: structuredClone(computers) }),
    add: async (link) => {
      calls.push("add");
      cancelled = false;
      if (unavailable) throw new Error(unavailable);
      const code = /[\w-]{22}\.[\w-]{11}\.[\w-]{43}/.exec(link)?.[0];
      if (!code)
        throw new Error(
          "That is not a pairing link. On the other computer, open Settings, Remote access, press Pair a device, and copy the link it shows.",
        );
      await sleep(fixture.takes * 5);
      if (cancelled) throw new Error("Cancelled.");
      // A letter of the link says what comes of it: nothing else here could.
      if (code.startsWith("o"))
        throw new Error(
          "The other computer does not answer. Open Ghost there, check that Remote access is on, then try again.",
        );
      const quiet = code.startsWith("q");
      const added = quiet
        ? computer("Another computer", "quiet")
        : { ...computer("workshop", "ready"), seen_at: Date.now() };
      change([...computers.filter(({ id }) => id !== added.id), added]);
      return structuredClone(added);
    },
    cancelAdd: async () => {
      calls.push("cancel-add");
      cancelled = true;
    },
    show: async (id, chat, again) => {
      calls.push(["show", id, chat, again ? "again" : null].filter(Boolean).join(":"));
      const row = computers.find((entry) => entry.id === id);
      if (!row) throw new Error("This computer is not on the list any more.");
      if (unavailable) throw new Error(unavailable);
      if (fixture.refuses !== null) {
        say(id, { state: "stopped", open: false });
        throw new Error(fixture.refuses);
      }
      if (["asleep", "unreached", "stopped"].includes(row.state) || again) void wake(id);
    },
    place: async (id, rect, visible) => {
      placements.push({ id, rect, visible });
      for (const [other, frame] of frames) if (other !== id) frame.style.display = "none";
      let frame = frames.get(id);
      if (!frame) {
        if (!rect || !visible) return;
        frame = document.createElement("iframe");
        const made = frame;
        frame.title = "Page";
        frame.setAttribute("data-fixture-computer", id);
        // The native page is no stop in the window's own tab order.
        frame.tabIndex = -1;
        frame.addEventListener("load", () => paint(made));
        if (address) frame.src = address;
        else frame.srcdoc = PAGE(computers.find((entry) => entry.id === id)?.name ?? id);
        Object.assign(frame.style, { position: "fixed", zIndex: "2147483000", border: "0" });
        document.body.append(frame);
        frames.set(id, frame);
      }
      if (!rect || !visible) {
        frame.style.display = "none";
        return;
      }
      Object.assign(frame.style, {
        display: "block",
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
    },
    picture: async (id) => {
      calls.push(`picture:${id}`);
      const frame = frames.get(id);
      return frame ? drawn(frame) : null;
    },
    focus: async (id) => {
      focused.push(id);
    },
    takeKeyboard: async () => {
      taken += 1;
    },
    look: async (next) => {
      dark = next;
      for (const frame of frames.values()) paint(frame);
    },
    remove: async (id) => {
      calls.push(`remove:${id}`);
      const row = computers.find((entry) => entry.id === id);
      // One that is not there cannot be told, and that takes a while to find out.
      await sleep(fixture.takes * 3);
      frames.get(id)?.remove();
      frames.delete(id);
      change(computers.filter((entry) => entry.id !== id));
      return { told: row?.state === "ready" };
    },
    takeNavigation: async () => {
      const there = target;
      target = null;
      return there;
    },
    listen: async (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
