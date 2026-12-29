/**
 * How the chat smoke run (`smokeChat.ts`) reads and drives the real UI.
 *
 * The chat screens mark what automation needs with two kinds of attribute: `data-testid` says what
 * an element is (`chat-row`, `composer-send`, a transcript `item`), and `data-test-*` carries the
 * state it shows (a chat's status, a tool's status, whether a queued prompt is held, who resolved a
 * card). Nothing here reads a class name, a style or a label's wording, and styles never select on
 * these attributes, so a restyle leaves the run alone as long as the attributes stay;
 * `components/chat/testIds.test.tsx` checks that every screen still carries them.
 *
 * Actions go through the DOM the way a user's would: clicks on the buttons, text set in a field
 * through the native value setter followed by an input event (so React sees a change), and Enter in
 * the message box. Waits poll until the page shows what they wait for, and fail with what they
 * waited for after a deadline, so a broken step ends the run instead of hanging it.
 *
 * What is in a menu is read and pressed without opening it. A menu draws what it holds as a hand
 * comes to its button (`components/chat/Popover.tsx`), so one comes to every menu (`reachForMenus`).
 */

/** How often waits look at the page again. */
export const POLL_MS = 25;

/** How long a step may wait for the page by default. */
export const STEP_TIMEOUT_MS = 20_000;

/** A step that found the page in a state it did not expect. */
export class StepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepError";
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Every element with this `data-testid` in `within`, in document order. */
export function all(testId: string, within: ParentNode = document): HTMLElement[] {
  return [...within.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
}

/** The first element with this `data-testid` in `within`, or `null`. */
export function one(testId: string, within: ParentNode = document): HTMLElement | null {
  return within.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

/** The value of `data-test-<name>`, or `""` when the element or the attribute is missing. */
export function attr(element: Element | null | undefined, name: string): string {
  return element?.getAttribute(`data-test-${name}`) ?? "";
}

/** The element's text, as it renders (for a `<pre>` exactly, whitespace included). */
export function text(element: Element | null | undefined): string {
  return element?.textContent ?? "";
}

function isFound<T>(value: T | null | undefined | false): value is T {
  return value !== null && value !== undefined && value !== false;
}

/**
 * Waits until `probe` returns something (not `null`, `undefined` or `false`) and returns it. A
 * probe that throws ends the wait with its error: the page showed something that can no longer
 * turn out right. `what` names what was awaited when the wait times out; as a function it is
 * asked then, so it can say what the page showed instead.
 *
 * The probe runs again whenever the page changes, and every `POLL_MS` besides. Polling alone is
 * not enough: a page whose window is hidden, covered or behind a locked screen gets its timers
 * slowed to one a second, while React keeps rendering at full speed, so a step could miss a state
 * that lasts a second or two (a prompt waiting behind a short turn).
 */
export function waitFor<T>(
  what: string | (() => string),
  probe: () => T | null | undefined | false,
  timeoutMs: number = STEP_TIMEOUT_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => check());
    const deadline = setTimeout(() => {
      const awaited = typeof what === "string" ? what : what();
      finish(() =>
        reject(new StepError(`timed out after ${formatSeconds(timeoutMs)} waiting for ${awaited}`)),
      );
    }, timeoutMs);
    function finish(settle: () => void): void {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(deadline);
      if (poll !== undefined) clearTimeout(poll);
      settle();
    }
    function check(): void {
      if (done) return;
      let found: T | null | undefined | false;
      try {
        found = probe();
      } catch (error) {
        finish(() => reject(error));
        return;
      }
      if (isFound(found)) {
        const value = found;
        finish(() => resolve(value));
      }
    }
    function tick(): void {
      check();
      if (!done) poll = setTimeout(tick, POLL_MS);
    }
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    tick();
  });
}

function formatSeconds(ms: number): string {
  return `${Math.round(ms / 100) / 10} s`;
}

function isDisabled(element: HTMLElement): boolean {
  return "disabled" in element && element.disabled === true;
}

/** How often the run looks for menus that hold nothing yet, besides every time the page changes. */
const REACH_MS = 100;

/** Brings a hand to every menu that has not drawn what it holds, until the answer is called. */
export function reachForMenus(): () => void {
  const reach = () => {
    for (const button of document.querySelectorAll("details > summary"))
      if (button.nextElementSibling?.childElementCount === 0)
        button.dispatchEvent(new PointerEvent("pointerenter"));
  };
  const changes = new MutationObserver(reach);
  changes.observe(document, { subtree: true, childList: true });
  const again = setInterval(reach, REACH_MS);
  reach();
  return () => {
    changes.disconnect();
    clearInterval(again);
  };
}

/** Clicks an element that is there and enabled now. */
export function click(element: HTMLElement | null, what: string): void {
  if (element === null) throw new StepError(`${what} is not on the page`);
  if (isDisabled(element)) throw new StepError(`${what} is disabled`);
  element.click();
}

/** Waits until `find` returns an enabled element, then clicks it. */
export async function clickWhenEnabled(
  what: string,
  find: () => HTMLElement | null | undefined,
  timeoutMs: number = STEP_TIMEOUT_MS,
): Promise<void> {
  const element = await waitFor(
    `${what} to be enabled`,
    () => {
      const found = find();
      return found && !isDisabled(found) ? found : null;
    },
    timeoutMs,
  );
  element.click();
}

/**
 * Sets a field's value as typing would: through the prototype's setter, so React's own record of
 * the value does not swallow the change, then the event React listens for (`change` for a select,
 * `input` for text).
 */
export function setValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const prototype =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
  const event = element instanceof HTMLSelectElement ? "change" : "input";
  element.dispatchEvent(new Event(event, { bubbles: true }));
}

/** Presses Enter in an element (the message box sends on Enter). */
export function pressEnter(element: HTMLElement): void {
  element.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
  );
}

// ---------- the transcript ----------

/** One item of a transcript segment as the page shows it. */
export interface ItemView {
  /** `data-test-kind`: user, message, thought, tool, permission, question, notice, error, gap. */
  readonly kind: string;
  /** The kind with the state that matters, as `itemSignature` writes it. */
  readonly signature: string;
  readonly text: string;
  readonly element: HTMLElement;
}

/** The data a segment is compared by, without its elements. */
export interface SegmentShape {
  readonly kind: "turn" | "outside";
  /** The user's prompt; `""` between turns. */
  readonly prompt: string;
  /** Why the turn ended; `""` while it runs, and between turns. */
  readonly stopReason: string;
  /** The items after the prompt, by signature. */
  readonly items: readonly string[];
  /** The plan's entries, by status. */
  readonly plan: readonly string[];
}

/** One segment of the transcript (a turn, or what came between turns) as the page shows it. */
export interface SegmentView extends SegmentShape {
  readonly recovered: boolean;
  /** Every item, the prompt included. */
  readonly views: readonly ItemView[];
  readonly element: HTMLElement;
}

/**
 * An item's kind with the state that matters for comparing transcripts: `tool:read:completed`,
 * `permission:user:allow` (or `permission:open` while it waits), `question:user:select:1`,
 * `notice:warning`, `error:agent_error`, `thought` (or `thought:open` while it streams), and the
 * bare kind for the rest.
 */
export function itemSignature(kind: string, read: (name: string) => string): string {
  switch (kind) {
    case "tool":
      return `tool:${read("tool-kind")}:${read("status")}`;
    case "permission": {
      const by = read("resolved-by");
      return by === "" ? "permission:open" : `permission:${by}:${read("decision")}`;
    }
    case "question": {
      const by = read("resolved-by");
      return by === "" ? "question:open" : `question:${by}:${read("answer")}`;
    }
    case "notice":
      return `notice:${read("level")}`;
    case "error":
      return `error:${read("error-kind")}`;
    case "thought":
      return read("completed") === "true" ? "thought" : "thought:open";
    default:
      return kind;
  }
}

/** Visible virtual pieces grouped by their stable segment identity. */
export function readTranscript(within: ParentNode = document): SegmentView[] {
  const transcript = one("transcript", within);
  if (transcript === null) return [];
  const groups = new Map<string, HTMLElement[]>();
  // A pending permission moves to the composer dock while retaining its original segment.
  for (const element of within.querySelectorAll<HTMLElement>("[data-test-segment-key]")) {
    const key = attr(element, "segment-key");
    const group = groups.get(key) ?? [];
    group.push(element);
    groups.set(key, group);
  }
  return [...groups.values()].map((parts) => {
    const first = parts[0];
    if (!first) throw new StepError("empty transcript segment");
    const views = parts.flatMap((element) =>
      [...element.querySelectorAll<HTMLElement>(':scope > [data-testid="item"]')].map(
        (item): ItemView => {
          const kind = attr(item, "kind");
          return {
            kind,
            signature: itemSignature(kind, (name) => attr(item, name)),
            text: text(kind === "user" ? (one("prompt-text", item) ?? item) : item),
            element: item,
          };
        },
      ),
    );
    // A snapshot container supports static assertions across separately mounted virtual pieces.
    // Actionable ItemViews still point to the actual controls on the page.
    const element = document.createElement("div");
    for (const part of parts) element.append(part.cloneNode(true));
    return {
      kind: attr(first, "kind") === "turn" ? "turn" : "outside",
      prompt: attr(first, "prompt"),
      stopReason: attr(first, "stop-reason"),
      recovered: attr(first, "recovered") === "true",
      items: views.filter((view) => view.kind !== "user").map((view) => view.signature),
      plan: parts.flatMap((part) => all("plan-entry", part).map((entry) => attr(entry, "status"))),
      views,
      element,
    };
  });
}

async function waitForPaint(): Promise<void> {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

/** A DOM click skips scrolling. Let the scroll finish before opening a menu anchored to the row. */
export async function clickInView(element: HTMLElement | null, what: string): Promise<void> {
  if (!element) throw new StepError(`${what} is not on the page`);
  element.scrollIntoView({ block: "nearest", behavior: "instant" });
  await waitForPaint();
  const box = element.getBoundingClientRect();
  if (!box.width || box.bottom <= 0 || box.top >= window.innerHeight)
    throw new StepError(`${what} is outside the window`);
  click(element, what);
}

function atBottom(transcript: HTMLElement): boolean {
  return transcript.scrollTop + transcript.clientHeight >= transcript.scrollHeight - 2;
}

/** A row of the virtual list that is on the page: its place in the list, and where it stands. */
export interface DrawnRow {
  readonly index: number;
  readonly top: number;
  readonly bottom: number;
}

const rowsInView = (rows: readonly DrawnRow[], top: number, bottom: number): number[] =>
  rows.filter((row) => row.bottom > top && row.top < bottom).map((row) => row.index);

/**
 * Whether every row that belongs between `top` and `bottom` is drawn. The list keeps a few rows
 * beyond each edge of its view, so the view is whole when the rows in it follow one another and
 * each edge has its neighbor or the list's own end.
 */
export function rowsFillView(
  rows: readonly DrawnRow[],
  count: number,
  top: number,
  bottom: number,
): boolean {
  if (count === 0) return true;
  const drawn = new Set(rows.map((row) => row.index));
  const inView = rowsInView(rows, top, bottom);
  if (inView.length === 0) return false;
  const first = Math.min(...inView);
  const last = Math.max(...inView);
  for (let index = Math.max(0, first - 1); index <= Math.min(count - 1, last + 1); index++)
    if (!drawn.has(index)) return false;
  return true;
}

/** The rows on the page, and how many the list has. */
function drawnRows(transcript: HTMLElement): { rows: DrawnRow[]; count: number } {
  const list = one("virtual-transcript", transcript);
  const rows = [...(list?.querySelectorAll<HTMLElement>("[data-row-key]") ?? [])];
  return {
    count: Number(list?.dataset.rowCount) || 0,
    rows: rows.map((row) => {
      const box = row.getBoundingClientRect();
      return { index: Number(row.dataset.index), top: box.top, bottom: box.bottom };
    }),
  };
}

function viewIsDrawn(transcript: HTMLElement): boolean {
  const { rows, count } = drawnRows(transcript);
  if (count === 0) return true;
  const view = transcript.getBoundingClientRect();
  if (atBottom(transcript) && !rows.some((row) => row.index === count - 1)) return false;
  return rowsFillView(rows, count, view.top, view.bottom);
}

/** The first row that has not been read: `count` once all have. */
export function firstUnread(read: Iterable<number>, count: number): number {
  const known = new Set(read);
  let index = 0;
  while (index < count && known.has(index)) index += 1;
  return index;
}

/**
 * Waits until the rows in view are drawn, and opens the stretches of work among them. The scroll
 * offset moves at once, and React draws the rows of the new place later: two frames were enough
 * until a Linux runner drew eleven a second, and the sweep went past three turns it never saw.
 */
async function waitForTranscriptRows(transcript: HTMLElement): Promise<void> {
  const drawn = () => viewIsDrawn(transcript);
  await waitForPaint();
  await waitFor("the transcript to draw the rows in view", drawn);
  const closed = all("tool-group", transcript).filter(
    (node) => node.getAttribute("aria-expanded") === "false",
  );
  if (closed.length === 0) return;
  for (const group of closed) group.click();
  await waitFor("the stretches of work in view to open", () =>
    closed.every((group) => !group.isConnected || group.getAttribute("aria-expanded") === "true"),
  );
  await waitForPaint();
  await waitFor("the transcript to draw the rows of an opened stretch", drawn);
}

/** Where the transcript stands, and where its end is. */
export interface TranscriptPlace {
  readonly top: number;
  readonly end: number;
}

function placeOf(transcript: HTMLElement | null): TranscriptPlace {
  if (!transcript) throw new StepError("the transcript is not on the page");
  return { top: transcript.scrollTop, end: transcript.scrollHeight - transcript.clientHeight };
}

const samePlace = (a: TranscriptPlace, b: TranscriptPlace): boolean =>
  Math.abs(a.top - b.top) <= 2 && Math.abs(a.end - b.end) <= 2;

const inWords = ({ top, end }: TranscriptPlace): string =>
  `${Math.round(top)} of ${Math.round(end)}`;

/** Where the transcript has come to rest: in one place at two looks, with its rows drawn. */
export async function transcriptAtRest(): Promise<TranscriptPlace> {
  const transcript = one("transcript");
  let place = placeOf(transcript);
  for (let look = 0; look < 100; look++) {
    await waitForPaint();
    const now = placeOf(transcript);
    if (transcript && samePlace(now, place) && viewIsDrawn(transcript)) return now;
    place = now;
  }
  throw new StepError(`the transcript does not come to rest: it stands at ${inWords(place)}`);
}

/**
 * Settings hides the chats and does not close them (App.tsx). The first frame after it shows the
 * transcript as it was left, with its rows drawn.
 */
export async function expectTranscriptLeftAt(place: TranscriptPlace): Promise<void> {
  await waitForPaint();
  const transcript = one("transcript");
  const now = placeOf(transcript);
  if (transcript && samePlace(now, place) && viewIsDrawn(transcript)) return;
  throw new StepError(
    `the transcript was left at ${inWords(place)} and came back at ${inWords(now)}, its rows not all drawn or in another place`,
  );
}

/** Finds an actionable item by walking the loaded history, including offscreen virtual rows. */
export async function revealTranscriptItem(prompt: string, kind: string): Promise<HTMLElement> {
  const transcript = one("transcript");
  if (!transcript) throw new StepError("the transcript is not on the page");
  const find = () =>
    readTranscript()
      .find((turn) => turn.prompt === prompt)
      ?.views.find((view) => view.kind === kind)?.element;
  transcript.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
  transcript.scrollTop = 0;
  for (let page = 0; page < 1000; page++) {
    await waitForTranscriptRows(transcript);
    const item = find();
    if (item) {
      item.scrollIntoView({ block: "center" });
      await waitForPaint();
      const shown = find();
      if (shown) return shown;
    }
    if (atBottom(transcript)) break;
    transcript.scrollTop += Math.max(100, transcript.clientHeight * 0.7);
  }
  throw new StepError(`the loaded history for "${prompt}" shows no ${kind}`);
}

/**
 * Walks the real scroll surface and opens groups before reading a complete DOM snapshot. The list
 * may go past rows as it puts right where it stands. Then it goes back for them, as a reader would,
 * and says so when it cannot find them.
 */
export async function readFullTranscript(): Promise<SegmentView[]> {
  const transcript = one("transcript");
  if (!transcript) return [];
  const pieces = new Map<string, { index: number; element: HTMLElement }>();
  // A reader scroll, so incoming content cannot drag the sweep back to the bottom.
  transcript.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
  transcript.scrollTop = 0;
  for (let page = 0; page < 1000; page++) {
    await waitForTranscriptRows(transcript);
    for (const row of transcript.querySelectorAll<HTMLElement>("[data-row-key]")) {
      const key = row.dataset.rowKey;
      if (key)
        pieces.set(key, {
          index: Number(row.dataset.index),
          element: row.cloneNode(true) as HTMLElement,
        });
    }
    const { rows, count } = drawnRows(transcript);
    const { top, bottom } = transcript.getBoundingClientRect();
    const read = [...pieces.values()].map((piece) => piece.index);
    const unread = firstUnread(read, count);
    const passed = unread < Math.min(count, ...rowsInView(rows, top, bottom));
    if (atBottom(transcript) && !passed) break;
    if (page === 999)
      throw new StepError(
        passed
          ? `the transcript goes past row ${unread + 1} of its ${count} and never shows it`
          : "the transcript did not reach its end in 1,000 scroll steps",
      );
    transcript.scrollTop += Math.max(100, transcript.clientHeight * 0.7) * (passed ? -0.5 : 1);
  }
  const snapshot = document.createElement("div");
  const content = document.createElement("div");
  content.dataset.testid = "transcript";
  for (const piece of [...pieces.values()].sort((a, b) => a.index - b.index))
    content.append(piece.element);
  snapshot.append(content);
  one("jump-latest")?.click();
  await waitForPaint();
  return readTranscript(snapshot);
}
/** A segment in one line, to compare with what a script expects and to show when they differ. */
export function describeSegment(segment: SegmentShape): string {
  const head =
    segment.kind === "outside"
      ? "between turns"
      : `turn "${segment.prompt}" ${segment.stopReason === "" ? "running" : `ended ${segment.stopReason}`}`;
  const plan = segment.plan.length > 0 ? `; plan ${segment.plan.join(", ")}` : "";
  return `${head}: ${segment.items.join(", ") || "nothing"}${plan}`;
}

/**
 * Where two transcripts first differ, or `null` when they are the same. Both are lists of
 * `describeSegment` lines.
 */
export function firstDifference(
  expected: readonly string[],
  actual: readonly string[],
): string | null {
  const length = Math.max(expected.length, actual.length);
  for (let index = 0; index < length; index += 1) {
    const want = expected[index];
    const got = actual[index];
    if (want === got) continue;
    const place = `segment ${index + 1} of ${expected.length}`;
    if (want === undefined) return `${place}: nothing expected, but the page shows ${got}`;
    if (got === undefined) return `${place}: expected ${want}, but the transcript ends before it`;
    return `${place}: expected ${want}, but the page shows ${got}`;
  }
  return null;
}
