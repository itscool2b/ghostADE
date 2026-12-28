/**
 * The website's film of the app (app/home/Film.tsx): one working day in the real app, in light, kept
 * as the parts of the window that change. The desktop's development preview (`?preview=film`: fixtures
 * only, no agent, nothing fetched) is worked through its own controls, and after every step what
 * changed is photographed by itself, without loss, at the densities screens need.
 *
 * The page lays the parts over one another in the order they were taken, so whatever moment of the
 * film is on, it is the app's own picture. `prove` lays them out the same way here and holds that
 * against the whole window: a step that would show anything the app does not, or leave out anything
 * it does, fails.
 *
 * The day is walked once more in an upright window, for the picture of each chapter's end that a
 * phone shows where nothing moves: there the app itself lays its pages out so that no word is cut.
 *
 * Writes public/product/film/<part>-2.webp and -3.webp (pixels to a point of the window), the
 * upright pictures as tall-<chapter>.webp, and app/film.json: where each part lies, where the hand
 * points, where each typed letter and each printed line ends, and how many pixels each upright
 * picture has. Run by product-images.mjs (`--only film`).
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";

const WIDTH = 1440;
const HEIGHT = 900;
/** Pixels to a point: it is never drawn larger than it is, on screens of up to three to one. */
const DENSITIES = [2, 3];
/**
 * The upright windows, in the shape of a phone's frame: the app whole, and nearer without its
 * sidebar, each as narrow as it is without shortening a word. They have more pixels than a phone of
 * three to one draws them with.
 */
const UPRIGHT = { width: 760, height: 912, density: 2 };
const NEARER = { width: 560, height: 672, density: 3 };
/** When the day is. Every "2 minutes ago" and the year of edits are told from here. */
const NOW = new Date("2026-12-22T15:42:10-05:00").getTime();
const SECOND = 1000;

const box = (x, y, w, h) => [x, y, w, h];
/** The window is cut where nothing is drawn: between its panes, and over the docked terminal. */
const CHAT = 250;
const FLOOR = 604;
/** Before the browser, and before Changes once it is as wide as it gets. */
const PAGE = 844;
const DIFF = 868;
const SIDE = box(0, 0, CHAT, HEIGHT);

/** The words typed in the film. They are the app's own pictures; the page only uncovers them. */
const NOTE = "Show it under the button, with the version.";
const COMMENT = "Round it to whole megabytes.";
const VARIABLE = ["RELEASES_URL", "https://releases.cadence.example"];
const COMMAND = "theme";

/** Which chapters one browser takes, so that several can work through the day at the same time. */
const SHIFTS = [
  ["window", "browser"],
  ["terminal", "changes"],
  ["project", "environment"],
  ["dashboard", "appearance"],
];

/**
 * Takes the film. `browser` is a Chromium without WebGL (a terminal's letters come out wrong at
 * more than one pixel to a point with it), `url` the desktop's development server. `only` takes
 * some chapters again and keeps the rest as they are; `png` keeps the whole window at every step in
 * a folder, to look at.
 */
export async function film({ browser, url, out, data, png, only }) {
  const before = only ? JSON.parse(await readFile(data, "utf8")) : {};
  const { parts = {}, marks = {}, ends = {}, tall = {} } = before;
  const states = [];
  if (png) await mkdir(png, { recursive: true });
  await mkdir(out, { recursive: true });

  const shift = async (chapters, upright = false) => {
    let view = upright ? UPRIGHT : { width: WIDTH, height: HEIGHT };
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      reducedMotion: "reduce",
      colorScheme: "light",
      locale: "en-US",
      timezoneId: "America/New_York",
    });
    // A file saved meanwhile must not reload the day.
    await context.routeWebSocket(/^ws:/, () => {});
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.clock.setFixedTime(NOW);
    await page.goto(`${url}/?preview=film&theme=light&palette=aura`);
    await page.getByTestId("composer-input").waitFor({ state: "attached" });
    // The page draws its own caret. And a terminal spreads the fraction of a point a line has left over
    // its letters, which comes out a hair differently from one walk to the next: here it does not.
    // Its bar is gone a second and a half after its last line: a picture has it as it is at rest.
    await page.addStyleTag({
      content: `
        *, *::before, *::after { caret-color: transparent !important; }
        .xterm-rows span { letter-spacing: 0 !important; }
        .xterm .scrollbar { visibility: hidden !important; }
      `,
    });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1200);
    const session = await context.newCDPSession(page);

    /** What the window shows now: the parts laid over one another, by name. */
    let shown = [];
    let chapter = "";
    let step = 0;
    const mine = () => chapters.includes(chapter);

    const densest = Math.max(...DENSITIES);
    const at = async (density, { width, height } = view) => {
      await session.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: density,
        mobile: false,
      });
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      await page.waitForTimeout(320);
      const { data: picture } = await session.send("Page.captureScreenshot", {
        format: "png",
        clip: { x: 0, y: 0, width, height, scale: 1 },
      });
      return Buffer.from(picture, "base64");
    };
    // A terminal measures its letters by the screen it is opened on: the same one in every shift.
    await at(densest);

    const photograph = async (densities = DENSITIES) => {
      await page.evaluate(() => {
        if (
          document.activeElement instanceof HTMLElement &&
          !document.activeElement.matches("input, textarea")
        )
          document.activeElement.blur();
      });
      await page.waitForTimeout(120);
      const shots = {};
      for (const density of densities) shots[density] = await at(density);
      return shots;
    };

    const day = {
      page,
      upright,
      /** The pointer goes where nothing is under it. */
      away: () => page.mouse.move(view.width - 1, view.height - 1),
      /** The upright window comes nearer, for the rest of the day. */
      async nearer() {
        view = NEARER;
        await at(densest);
      },
      /** The window as it is now, at its densest. */
      now: () => at(densest),
      /** A chapter begins with these parts of the window, all taken before. */
      open(name, base) {
        chapter = name;
        step = 0;
        shown = [...base];
      },
      /**
       * Photographs what a step changed: `taken` names the parts and says where they are, `gone`
       * those the window no longer shows. Answers with the whole window's pictures.
       */
      async see(taken, { gone = [], density = 2 } = {}) {
        shown = [...shown.filter((name) => !gone.includes(name)), ...Object.keys(taken)];
        if (upright || !mine()) return null;
        const shots = await photograph();
        const cuts = Object.entries(taken).map(([name, part]) => ({
          name,
          ...(Array.isArray(part) ? { box: part } : part),
        }));
        await Promise.all(
          DENSITIES.flatMap((density) =>
            cuts.map((part) =>
              cut(shots[density], density, part, resolve(out, `${part.name}-${density}.webp`)),
            ),
          ),
        );
        for (const { name, ...part } of cuts) parts[name] = part;
        step += 1;
        const label = `${chapter}-${step}`;
        if (png) await writeFile(resolve(png, `${label}.png`), shots[2]);
        states.push({ label, shown: [...shown], shot: shots[density], density });
        return shots;
      },
      /**
       * The whole window as it is now, for whoever sees the page without the film. A phone shows the
       * upright one, or the pane of the wide one that begins at `pane`, in a window of that shape.
       */
      async still(pane) {
        if (!mine() || (upright && pane)) return;
        const stand = async (shot, density, box) => {
          const name = `tall-${chapter}`;
          await cut(shot, density, { name, box }, resolve(out, `${name}.webp`));
          tall[chapter] = box.slice(2).map((n) => n * density);
        };
        const { width, height, density } = view;
        if (upright) {
          const { [density]: shot } = await photograph([density]);
          await stand(shot, density, box(0, 0, width, height));
          return;
        }
        const shots = await photograph();
        const name = `still-${chapter}`;
        const whole = { box: box(0, 0, width, height) };
        await Promise.all(
          DENSITIES.map((density) =>
            cut(
              shots[density],
              density,
              { name, ...whole },
              resolve(out, `${name}-${density}.webp`),
            ),
          ),
        );
        parts[name] = whole;
        if (pane) {
          const wide = width - pane;
          const high = Math.round((wide * UPRIGHT.height) / UPRIGHT.width);
          await stand(
            await at(densest, { width, height: high }),
            densest,
            box(pane, 0, wide, high),
          );
        }
      },
      /** Remembers where something is, for the hand and for what is drawn over the pictures. */
      async mark(name, locator, within) {
        if (upright || !mine()) return;
        const at = await locator.boundingBox();
        if (!at) throw new Error(`${name} is not on screen.`);
        marks[name] = [at.x, at.y, at.width, at.height].map((n) => Math.round(n * 100) / 100);
        if (within) await within(marks[name]);
      },
      /** Where the words of a field lie. Nobody asks upright, where they may take two lines. */
      words: async (field) => (upright ? { box: [], ends: [] } : line(field)),
      /** Where each letter of a part's words ends, and each printed line. */
      ends(name, list) {
        if (!upright && mine()) ends[name] = list.map((n) => Math.round(n * 100) / 100);
      },
      async later(ms) {
        now += ms;
        await page.clock.setFixedTime(now);
        // What tells the time tells it again within the second.
        await page.waitForTimeout(1100);
      },
    };
    let now = NOW;
    await work(day);
    await context.close();
  };

  await Promise.all(
    [...SHIFTS.map((chapters) => [chapters]), [SHIFTS.flat(), true]]
      .map(([chapters, upright]) => [
        chapters.filter((name) => !only || only.includes(name)),
        upright,
      ])
      .filter(([chapters]) => chapters.length > 0)
      .map(([chapters, upright]) => shift(chapters, upright)),
  );

  await Promise.all(
    states.map(({ label, shown, shot, density }) =>
      prove(
        label,
        shown.map((name) => ({ ...parts[name], file: resolve(out, `${name}-${density}.webp`) })),
        shot,
        density,
      ),
    ),
  );
  // A part that is no longer taken is no longer kept.
  const kept = new Set([
    ...Object.keys(parts).flatMap((name) => DENSITIES.map((d) => `${name}-${d}.webp`)),
    ...Object.keys(tall).map((name) => `tall-${name}.webp`),
  ]);
  for (const file of await readdir(out)) if (!kept.has(file)) await rm(resolve(out, file));

  const sorted = (record) =>
    Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
  await writeFile(
    data,
    `${told({
      width: WIDTH,
      height: HEIGHT,
      densities: DENSITIES,
      parts: sorted(parts),
      marks: sorted(marks),
      ends: sorted(ends),
      tall: sorted(tall),
    })}\n`,
  );
  console.log(`film: ${Object.keys(parts).length} parts, ${states.length} moments proven`);
}

/** JSON as the repository's formatter writes it: a list of numbers on as few lines as it needs. */
function told(value, indent = "") {
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    const whole = `[${value.join(", ")}]`;
    if (whole.length < 80) return whole;
    const lines = [""];
    for (const [at, number] of value.entries()) {
      const next = `${number}${at < value.length - 1 ? "," : ""}`;
      const line = lines.at(-1);
      if (line && inner.length + line.length + 1 + next.length > 100) lines.push(next);
      else lines[lines.length - 1] = line ? `${line} ${next}` : next;
    }
    return `[\n${lines.map((line) => inner + line).join("\n")}\n${indent}]`;
  }
  if (typeof value !== "object") return JSON.stringify(value);
  const lines = Object.entries(value).map(
    ([name, held]) => `${inner}${JSON.stringify(name)}: ${told(held, inner)}`,
  );
  return `{\n${lines.join(",\n")}\n${indent}}`;
}

// ------------------------------------------------------------------------------ the day

/** An element as a part of its own, with its corners and its shadow. */
async function piece(locator) {
  const at = await locator.boundingBox();
  if (!at) throw new Error("A piece of the film is not on screen.");
  const [radius, shadow] = await locator.evaluate((node) => {
    const { borderTopLeftRadius, boxShadow } = getComputedStyle(node);
    return [Number.parseFloat(borderTopLeftRadius), boxShadow];
  });
  return {
    // The app draws its edges on the nearest whole points.
    box: box(
      Math.round(at.x),
      Math.round(at.y),
      Math.round(at.x + at.width) - Math.round(at.x),
      Math.round(at.y + at.height) - Math.round(at.y),
    ),
    radius,
    // What is drawn inside its edge is in the picture already.
    shadow: shadow
      .split(/,(?![^(]*\))/)
      .map((one) => one.trim())
      .filter((one) => !one.includes("inset"))
      .join(", "),
  };
}

/**
 * Takes away the shade an element throws on what is round it, which the page draws itself: what
 * lies there is photographed without it. Answers with the element as a piece, its shade told.
 */
async function lifted(locator) {
  const taken = await piece(locator);
  await locator.evaluate((node) => {
    node.style.boxShadow = getComputedStyle(node)
      .boxShadow.split(/,(?![^(]*\))/)
      .filter((one) => one.includes("inset"))
      .join(",");
  });
  return taken;
}

/** Where a field's words lie: the box of its line, and where each letter ends in it. */
async function line(field) {
  return field.evaluate((node) => {
    const style = getComputedStyle(node);
    const at = node.getBoundingClientRect();
    const twin = document.createElement("div");
    for (const name of [
      "fontFamily",
      "fontSize",
      "fontStyle",
      "fontWeight",
      "fontStretch",
      "fontOpticalSizing",
      "fontFeatureSettings",
      "fontVariationSettings",
      "fontKerning",
      "letterSpacing",
      "wordSpacing",
      "textRendering",
      "lineHeight",
    ])
      twin.style[name] = style[name];
    Object.assign(twin.style, {
      position: "fixed",
      left: "0",
      top: "0",
      whiteSpace: "pre",
      margin: "0",
    });
    twin.textContent = node.value;
    document.body.append(twin);
    const range = document.createRange();
    const text = twin.firstChild;
    const ends = [];
    for (let to = 1; to <= node.value.length; to += 1) {
      range.setStart(text, 0);
      range.setEnd(text, to);
      ends.push(range.getBoundingClientRect().right);
    }
    const height = twin.getBoundingClientRect().height;
    twin.remove();
    const left =
      at.left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft);
    // A line of text stands in the middle of an input, and at the top of a box of text.
    const top =
      node.localName === "input"
        ? at.top + (at.height - height) / 2
        : at.top + Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.paddingTop);
    if (Math.ceil(ends.at(-1)) > at.right - left)
      throw new Error("The words need more than a line.");
    const x = Math.floor(left);
    const y = Math.floor(top) - 1;
    return {
      box: [x, y, Math.ceil(ends.at(-1) + left - x) + 1, Math.ceil(height) + 2],
      ends: ends.map((end) => end + left - x),
    };
  });
}

/** A field's words are there, but not to be seen, while `then` looks at everything round them. */
async function unwritten(field, then) {
  await field.evaluate((node) => {
    node.style.webkitTextFillColor = "transparent";
  });
  await then();
  await field.evaluate((node) => {
    node.style.webkitTextFillColor = "";
  });
}

async function work(day) {
  const { page, upright, nearer, away, now, open, see, still, mark, words, ends, later } = day;
  const wait = (ms) => page.waitForTimeout(ms);
  const button = (name, exact = true) => page.getByRole("button", { name, exact });

  // The answer has come. The terminal docks under it, with the server that has been running.
  open("window", []);
  await see({ side: SIDE, chat: box(CHAT, 0, WIDTH - CHAT, HEIGHT) });
  const dock = page.getByRole("button", { name: /^Terminal panel/ });
  await mark("dock", dock);
  await dock.click();
  await wait(500);
  await see({
    "chat-docked": box(CHAT, 0, WIDTH - CHAT, FLOOR),
    terminal: box(CHAT, FLOOR, WIDTH - CHAT, HEIGHT - FLOOR),
  });
  // Upright, a line of the answer would be half under the bar that says what was asked: the terminal
  // stands a step lower, and the line is out in the open.
  const edge = page.getByRole("separator", { name: "Resize terminal panel" });
  if (upright) await edge.press("ArrowDown");
  await still();
  if (upright) {
    await button("Collapse sidebar").click();
    await nearer();
  }

  // The page it built opens beside the chat, and gets a note on its Download button.
  open("browser", ["side", "chat-docked", "terminal"]);
  await mark("globe", page.getByTestId("chat-browser"));
  await page.getByTestId("chat-browser").click();
  const inside = page.frameLocator("iframe[data-fixture-page]");
  await inside.locator("h1").waitFor();
  await inside.locator("body").evaluate(() => document.fonts.ready);
  await wait(700);
  await see({
    beside: box(CHAT, 0, PAGE - CHAT, FLOOR),
    "terminal-beside": box(CHAT, FLOOR, PAGE - CHAT, HEIGHT - FLOOR),
    page: box(PAGE, 0, WIDTH - PAGE, HEIGHT),
  });
  await mark("annotate", page.getByTestId("browser-annotate"));
  await mark("heading", inside.locator("h1"));
  await mark("lead", inside.locator(".lead"));
  await mark("download", inside.locator("button.download"));
  await page.getByTestId("browser-annotate").click();
  await wait(300);
  await see({ annotating: box(976, 8, 456, 76) });
  // The app holds the page still as a picture while a note is written. This is that picture.
  const frame = await page.locator("iframe[data-fixture-page]").boundingBox();
  await page.evaluate(
    async ({ source, frame, density }) => {
      const image = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${source}`)).blob(),
      );
      const canvas = document.createElement("canvas");
      canvas.width = frame.width * density;
      canvas.height = frame.height * density;
      canvas.getContext("2d").drawImage(image, -frame.x * density, -frame.y * density);
      window.browserFixture.picture = canvas.toDataURL("image/png");
    },
    { source: (await now()).toString("base64"), frame, density: 3 },
  );
  await page.evaluate(() => window.browserFixture.pick("button.download"));
  const note = page.getByTestId("browser-note");
  const wish = note.getByRole("textbox");
  await wish.waitFor();
  await wait(500);
  const picked = await page.locator(".browser-mark").boundingBox();
  const noted = await lifted(note);
  const number = 12;
  // That picture is the page dot for dot only where it was taken, at three to a point.
  const held = { density: 3 };
  await see(
    {
      picked: box(
        Math.floor(picked.x) - number,
        Math.floor(picked.y) - number,
        Math.ceil(picked.width) + 2 * number,
        Math.ceil(picked.height) + 2 * number,
      ),
      note: noted,
      noting: box(976, 8, 456, 40),
    },
    held,
  );
  await mark("send-note", note.locator(".browser-note-send"));
  await wish.fill(NOTE);
  await unwritten(wish, () => see({ "note-ready": noted }, held));
  const wished = await words(wish);
  await see({ "note-text": { box: wished.box } }, held);
  ends("note-text", wished.ends);
  await still();
  await wish.press("Enter");
  await note.waitFor({ state: "detached" });
  await wait(500);
  const written = ["picked", "noting", "note", "note-ready", "note-text"];
  await see({ sent: box(CHAT, 0, PAGE - CHAT, FLOOR) }, { gone: written });
  await later(3 * SECOND);
  await page.evaluate(() => window.film.work("read"));
  await wait(400);
  const chat = box(CHAT, 48, PAGE - CHAT, FLOOR - 48);
  await see({ read: chat });

  // The agent changes the page and runs the tests where they can be watched.
  open("terminal", ["side", "terminal-beside", "page", "annotating", "sent", "read"]);
  await later(4 * SECOND);
  await page.evaluate(() => window.film.work("edit"));
  await wait(400);
  await mark("version", inside.locator("small"));
  const small = await inside.locator("small").boundingBox();
  await see({
    edited: chat,
    version: box(
      Math.floor(small.x) - 6,
      Math.floor(small.y) - 2,
      240,
      Math.ceil(small.height) + 4,
    ),
  });
  // Upright, the page lies over the chat and its terminal: it is put away for them.
  if (upright) await page.getByTestId("chat-browser").click();
  await later(2 * SECOND);
  await page.evaluate(() => window.film.work("run"));
  await wait(500);
  // They run in a tab of their own, behind the one in front until it is asked for.
  const docked = box(CHAT, FLOOR, PAGE - CHAT, HEIGHT - FLOOR);
  await see({ run: chat, "run-tab": box(CHAT, FLOOR, PAGE - CHAT, 48) });
  const tests = page.locator(".terminal-panel-tab", { hasText: "pnpm test" }).first();
  await mark("tests", tests);
  await tests.click();
  await wait(600);
  await see({ tests: docked });
  await page.evaluate(() => window.film.tests());
  await wait(500);
  const rows = await page
    .locator(".terminal-panel .xterm-rows > div")
    .evaluateAll((all) =>
      all
        .filter((row) => row.getClientRects().length > 0)
        .map((row) => row.getBoundingClientRect().bottom),
    );
  const top = FLOOR + 48;
  await see({
    "tests-tabs": box(CHAT, FLOOR, PAGE - CHAT, 48),
    "tests-lines": box(CHAT, top, PAGE - CHAT, HEIGHT - top),
  });
  ends(
    "tests-lines",
    rows.map((bottom) => bottom - top).filter((bottom) => bottom > 0),
  );
  await later(6 * SECOND);
  await page.evaluate(() => window.film.work("done"));
  await wait(700);
  await see({ answered: box(CHAT, 0, PAGE - CHAT, FLOOR), "tests-ended": docked });
  await still();

  // What it changed is read, and one line gets a comment.
  open("changes", ["side", "page", "annotating", "version", "answered", "tests-ended"]);
  await mark("changes", button("Changes"));
  await button("Changes").click();
  await page.getByRole("table", { name: "File line changes" }).waitFor();
  // It is made as wide as it gets, for the lines of code. Upright it has one width.
  if (!upright) {
    await page.getByRole("separator", { name: "Resize Changes panel" }).focus();
    for (let press = 0; press < 12; press += 1) await page.keyboard.press("ArrowLeft");
  }
  await wait(500);
  await see({
    "beside-diff": box(CHAT, 0, DIFF - CHAT, FLOOR),
    "terminal-diff": box(CHAT, FLOOR, DIFF - CHAT, HEIGHT - FLOOR),
    diff: box(DIFF, 0, WIDTH - DIFF, HEIGHT),
  });
  const seventh = button("Comment on line 7");
  await seventh.hover();
  await wait(200);
  const cell = await seventh.boundingBox();
  await mark("seventh", seventh);
  await see({ hovered: box(cell.x, cell.y, cell.width, cell.height) });
  await seventh.click();
  await wait(300);
  // Everything under the line makes room for the comment.
  const under = cell.y + cell.height;
  const room = box(DIFF, under, WIDTH - DIFF, 250);
  await see({ comment: room });
  const thought = page.locator(".chat-diff textarea");
  await thought.fill(COMMENT);
  await mark("post", button("Add comment"));
  await unwritten(thought, () => see({ "comment-ready": room }));
  const said = await words(thought);
  await see({ "comment-text": { box: said.box } });
  ends("comment-text", said.ends);
  await page.keyboard.press("Enter");
  await page.getByTestId("diff-comment").first().waitFor();
  await away();
  await wait(300);
  await see(
    { posted: room, "posted-foot": box(DIFF, 800, WIDTH - DIFF, HEIGHT - 800) },
    { gone: ["hovered", "comment", "comment-ready", "comment-text"] },
  );
  // A phone shows the changes alone, whose lines are whole there, and later pages without them.
  await still(DIFF);
  if (upright) await button("Changes").click();

  // A project's page lies over the window: its numbers, then its chats.
  const reviewed = ["side", "beside-diff", "terminal-diff", "diff", "posted", "posted-foot"];
  open("project", reviewed);
  const name = button("cadence").first();
  if (upright) await button("Expand sidebar").click();
  await mark("cadence", name);
  await name.click();
  const panel = page.locator(".overlay-panel");
  await panel.waitFor();
  if (upright) await button("Collapse sidebar").evaluate((node) => node.click());
  await wait(700);
  const over = async () => ({
    ...(await piece(panel)),
    over: await scrim(page.locator(".overlay")),
  });
  await see({ project: await over() });
  await still();
  const tab = (label) => page.getByRole("tab", { name: label });
  await mark("chats", tab(/^Chats/));
  await tab(/^Chats/).click();
  await wait(500);
  await see({ "project-chats": await over() }, { gone: ["project"] });

  // One of its variables is added, for every chat it has.
  open("environment", [...reviewed, "project-chats"]);
  await mark("variables", tab(/^Variables/));
  await tab(/^Variables/).click();
  await wait(500);
  await see({ variables: await over() }, { gone: ["project-chats"] });
  await mark("add", page.getByTestId("project-env-add"));
  await page.getByTestId("project-env-add").click();
  await wait(500);
  await see({ adding: await over() }, { gone: ["variables"] });
  const fields = page.getByTestId("project-env-form");
  const [first, second] = [
    fields.locator("input").nth(0),
    fields.locator("input, textarea").nth(1),
  ];
  const form = await fields.boundingBox();
  const inner = box(
    Math.round(form.x) + 4,
    Math.round(form.y) + 4,
    Math.round(form.width) - 8,
    Math.round(form.height) - 8,
  );
  await mark("value", second);
  await first.fill(VARIABLE[0]);
  await unwritten(first, () => see({ "name-ready": inner }));
  const named = await words(first);
  await see({ "name-text": { box: named.box } });
  ends("name-text", named.ends);
  await second.fill(VARIABLE[1]);
  await unwritten(second, () =>
    see({ "value-ready": inner }, { gone: ["name-ready", "name-text"] }),
  );
  const valued = await words(second);
  await see({ "value-text": { box: valued.box } });
  ends("value-text", valued.ends);
  await mark("save", page.getByTestId("project-env-save"));
  await page.getByTestId("project-env-save").click();
  await fields.waitFor({ state: "detached" });
  await away();
  await wait(500);
  await see({ added: await over() }, { gone: ["adding", "value-ready", "value-text"] });
  const row = page.getByTestId("project-env-row").filter({ hasText: VARIABLE[0] });
  await mark("row", row);
  await still();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });

  // Every chat there is, and a year of what they changed.
  open("dashboard", reviewed);
  const board = page.getByRole("button", { name: /^Dashboard/ });
  await mark("dashboard", board);
  await board.click();
  await panel.waitFor();
  await wait(900);
  // Its row in the sidebar is lit behind it, as far as the panel leaves it in sight.
  await see({ dashboard: await over(), "dashboard-row": box(8, 90, 120, 38) });
  await mark("waiting", panel.locator(".dashboard-card-head").first());
  await still();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });

  // A word typed in the palette finds the themes, and Settings opens on them.
  open("appearance", reviewed);
  await mark("search", button("Search"));
  await button("Search").click();
  const palette = page.locator(".command-palette");
  await palette.waitFor();
  await away();
  await wait(500);
  const asked = async () => ({ ...(await piece(palette)), over: await scrim(palette) });
  await see({ palette: await asked() });
  const typed = ["palette", ...Array.from(COMMAND, (_, at) => `palette-${at + 1}`)];
  for (const [at, letter] of Array.from(COMMAND).entries()) {
    await page.keyboard.press(letter);
    await wait(400);
    await see({ [typed[at + 1]]: await asked() }, { gone: [typed[at]] });
  }
  await mark("command", palette.getByRole("option", { selected: true }));
  await page.keyboard.press("Enter");
  const gallery = page.getByTestId("settings-themes");
  await gallery.waitFor();
  await page.locator('[data-setting="Theme"][data-found]').waitFor();
  await page.locator("[data-found]").waitFor({ state: "detached" });
  await page.evaluate(() => document.activeElement?.blur());
  await wait(500);
  const all = box(0, 0, WIDTH, HEIGHT);
  await see({ settings: all }, { gone: typed });

  // The drawing over the tiles wears the one the pointer is on. Chosen, the whole window does.
  const tile = (theme) => page.getByTestId(`theme-${theme}`);
  const drawing = async () => whole(await page.locator(".theme-preview").boundingBox());
  const point = async (theme, gone = []) => {
    await mark(theme, tile(theme));
    await tile(theme).hover();
    await wait(300);
    const taken = {
      [`${theme}-drawn`]: await drawing(),
      [`${theme}-tile`]: whole(await tile(theme).boundingBox()),
    };
    await see(taken, { gone });
    return Object.keys(taken);
  };
  const claude = await point("claude");
  const gruvbox = await point("gruvbox", claude);
  const orchid = await point("orchid", gruvbox);
  const bone = await point("bone", orchid);
  await tile("bone").click();
  await page.locator('html[data-palette="bone"][data-theme="light"]').waitFor();
  await wait(900);
  await see({ bone: all }, { gone: bone });
  if (upright) await gallery.evaluate(toItsTop);
  await still();
  await point("aura");
}

/** Whatever an element is scrolled in goes to its top. */
const toItsTop = (node) => {
  for (let up = node; up; up = up.parentElement) up.scrollTop = 0;
};

/** What lies between the window and what stands over it. */
const scrim = (dialog) =>
  dialog.evaluate((node) => getComputedStyle(node, "::backdrop").backgroundColor);

/** The whole points an element lies in. */
const whole = ({ x, y, width, height }) =>
  box(
    Math.floor(x),
    Math.floor(y),
    Math.ceil(x + width) - Math.floor(x),
    Math.ceil(y + height) - Math.floor(y),
  );

// ------------------------------------------------------------------------------ the pictures

/**
 * Cuts one part out of the whole window and keeps it as WebP, without loss: flat colour and sharp
 * letters come out smaller that way than with any.
 */
async function cut(shot, density, { name, box, radius }, file) {
  const [left, top, width, height] = box.map((n) => n * density);
  const part = sharp(shot).extract({ left, top, width, height });
  if (radius) {
    const corners = `<svg width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius * density}"/></svg>`;
    const cutout = await part
      .ensureAlpha()
      .composite([{ input: Buffer.from(corners), blend: "dest-in" }])
      .png()
      .toBuffer();
    await writeFile(file, await sharp(cutout).webp({ lossless: true, effort: 6 }).toBuffer());
    return;
  }
  const was = await part.removeAlpha().raw().toBuffer();
  const kept = await sharp(was, { raw: { width, height, channels: 3 } })
    .webp({ lossless: true, effort: 6 })
    .toBuffer();
  if (!was.equals(await sharp(kept).removeAlpha().raw().toBuffer()))
    throw new Error(`${name} loses something as WebP.`);
  await writeFile(file, kept);
}

/** A colour as the browser computes it. */
function paint(css) {
  const [, kind, body] = /^(\w+)\((.*)\)$/.exec(css);
  const [r, g, b, alpha = 1] = body
    .replace(/^srgb\s+/, "")
    .split(/[\s,/]+/)
    .map(Number);
  const unit = kind === "color" ? 255 : 1;
  return { r: r * unit, g: g * unit, b: b * unit, alpha };
}

/** Lays the parts over one another and holds that against the whole window. */
async function prove(label, parts, shot, density) {
  const [width, height] = [WIDTH * density, HEIGHT * density];
  const layers = parts.flatMap(({ file, box, over }) => [
    ...(over
      ? [
          {
            input: { create: { width, height, channels: 4, background: paint(over) } },
            left: 0,
            top: 0,
          },
        ]
      : []),
    { input: file, left: box[0] * density, top: box[1] * density },
  ]);
  const ground = sharp({ create: { width, height, channels: 3, background: "#000000" } });
  const [mine, theirs] = await Promise.all([
    ground.composite(layers).removeAlpha().raw().toBuffer(),
    sharp(shot).removeAlpha().raw().toBuffer(),
  ]);
  // Round a piece and in its cut-off corners its shadow falls, which the page draws with CSS: that
  // is not held against it here.
  const reach = 72 * density;
  const shaded = parts
    .filter(({ shadow }) => shadow)
    .map(({ box, radius }) => ({ box: box.map((n) => n * density), radius: radius * density }));
  const inShade = (x, y) =>
    shaded.some(({ box: [left, top, w, h], radius }) => {
      // How far past the piece's edges, and how far into the square its corner is cut from.
      const past = Math.max(left - x, x - (left + w - 1), top - y, y - (top + h - 1));
      if (past > 0) return past <= reach;
      const across = Math.max(left + radius - x, x - (left + w - 1 - radius), 0);
      const down = Math.max(top + radius - y, y - (top + h - 1 - radius), 0);
      return Math.hypot(across, down) > radius - 1.5;
    });
  const tiles = new Map();
  let [off, worst] = [0, 0];
  for (let at = 0; at < mine.length; at += 3) {
    const by = Math.max(
      Math.abs(mine[at] - theirs[at]),
      Math.abs(mine[at + 1] - theirs[at + 1]),
      Math.abs(mine[at + 2] - theirs[at + 2]),
    );
    if (by <= 3) continue;
    const x = (at / 3) % width;
    const y = Math.floor(at / 3 / width);
    if (inShade(x, y)) continue;
    off += 1;
    worst = Math.max(worst, by);
    const tile = [x, y].map((n) => Math.floor(n / density / 16) * 16).join();
    tiles.set(tile, (tiles.get(tile) ?? 0) + 1);
  }
  // The edge of a rounded corner comes out a shade off, a few dots at each.
  if (off > 25 * density ** 2) {
    const where = [...tiles]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([tile, count]) => `${tile} (${count})`);
    throw new Error(
      `${label}: the film would not show what the app does: ${off} pixels, up to ${worst} off, at ${where.join("; ")}`,
    );
  }
  console.log(`film ${label}: proven${off ? ` (${off} dots at rounded corners)` : ""}`);
}
