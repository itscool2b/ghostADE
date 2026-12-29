/**
 * How smoothly the app moves: the things a person does all day, each driven by hand in the browser
 * fixtures with the processor slowed to a quarter (an ordinary laptop, not the machine Ghost
 * is built on), the time between frames while it happens and the longest the page stood still for one
 * thing. Browser fixture evidence, no native window.
 *
 * It measures the app as it ships, and builds that itself: with the dev server's React, which checks
 * and records as it goes, a chat takes twice as long to open and long lists cost another share of it.
 *
 *   node apps/desktop/scripts/measure-smooth.mjs --label before
 *   node apps/desktop/scripts/measure-smooth.mjs --label after --against before
 *   node apps/desktop/scripts/measure-smooth.mjs --only tour,palette
 *
 * Each run writes target/smooth/<label>.json. With `--against` it prints the two side by side and
 * fails when something got slower than it was by more than the noise between two runs. Three
 * browsers share the scenes, so a run takes about a minute; keep the machine otherwise quiet. It is
 * run by hand before and after a change to how the app moves; a shared runner's frames say nothing,
 * so CI does not run it.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { build, preview } from "vite";
import { patience } from "./patience.mjs";

const { values } = parseArgs({
  options: {
    label: { type: "string", default: "now" },
    against: { type: "string" },
    only: { type: "string", default: "" },
    server: { type: "string" },
    port: { type: "string", default: "1487" },
    slow: { type: "string", default: "4" },
    rounds: { type: "string", default: "2" },
    lanes: { type: "string", default: "3" },
    theme: { type: "string", default: "light" },
  },
});

/** A frame is on time within half a frame of 60 a second, and long past three of them. */
const ON_TIME = 25;
const LONG = 50;
/** What a press or a click may keep the page for, at that speed. */
const AT_MOST = 100;

const button = (page, name, options = {}) =>
  page.getByRole("button", { name, exact: true, ...options }).first();
const pause = (page, ms) => page.waitForTimeout(ms);
/** A hand is over what it presses before it presses it. */
const press = async (page, what) => {
  await what.hover();
  await pause(page, 100);
  await what.click();
};

const openChat = async (page) => {
  await page.getByText("Fix the checkout total", { exact: true }).first().click();
  await page.locator('[data-tour="terminal"]').first().waitFor();
};

const longChat = (page) => page.getByText("Now the whole year, month by month.").first().waitFor();

/** name, address, what must be there first, and what is done while the frames are counted. */
const SCENES = [
  {
    // None of what draws a chat has run yet: every round is a window that has just been opened.
    name: "first-chat",
    query: "preview=tour",
    cold: true,
    act: async (page) => {
      await press(page, page.getByText("Add search to the catalog", { exact: true }).first());
      await pause(page, 420);
    },
  },
  {
    name: "chats",
    query: "preview=tour",
    act: async (page) => {
      for (const title of ["Add search to the catalog", "Rewrite the onboarding guide"]) {
        await page.getByText(title, { exact: true }).first().click();
        await pause(page, 420);
      }
      await page.getByText("Fix the checkout total", { exact: true }).first().click();
      await pause(page, 420);
    },
  },
  {
    name: "new-chat",
    query: "preview=tour",
    act: async (page) => {
      await page.locator('[data-tour="new-chat"]').first().click();
      await pause(page, 900);
      await page.getByText("Fix the checkout total", { exact: true }).first().click();
      await pause(page, 420);
    },
  },
  {
    name: "palette",
    query: "preview=tour",
    act: async (page) => {
      await page.keyboard.press("Control+k");
      await page.getByRole("combobox").first().waitFor();
      await page.keyboard.type("check", { delay: 40 });
      await pause(page, 260);
      await page.keyboard.press("Escape");
      await pause(page, 260);
    },
  },
  {
    name: "settings",
    query: "preview=settings&page=general",
    act: async (page) => {
      for (const name of ["Appearance", "Chats", "Agents", "General"]) {
        await button(page, name).click();
        await pause(page, 320);
      }
    },
  },
  {
    name: "look",
    query: "preview=settings&page=appearance",
    act: async (page) => {
      for (const name of [/^Light/, /^Dark/, /^Light/]) {
        await page.getByRole("radio", { name }).first().click({ force: true });
        await pause(page, 620);
      }
    },
  },
  {
    name: "sidebar",
    query: "preview=settled",
    act: async (page) => {
      await button(page, "Collapse sidebar").click();
      await pause(page, 420);
      await button(page, "Expand sidebar").click();
      await pause(page, 420);
    },
  },
  {
    name: "menu",
    query: "preview=settled",
    act: async (page) => {
      const model = page.locator('summary[aria-label*="Model and"]').first();
      for (let time = 0; time < 2; time += 1) {
        await press(page, model);
        await pause(page, 320);
        await page.keyboard.press("Escape");
        await pause(page, 220);
      }
    },
  },
  {
    name: "streaming",
    query: "preview=streaming",
    act: async (page) => {
      await page.getByRole("textbox", { name: "Message" }).click();
      await page.keyboard.type("And then run the layout checks again, please.", { delay: 45 });
      await pause(page, 400);
    },
  },
  // A chat of a long day: thirty turns, and one that goes on past its four hundredth step.
  {
    name: "long-grows",
    query: "preview=calm&chat=calm-long",
    first: longChat,
    act: (page) => page.evaluate(() => window.calm.work("calm-long", 2400)),
  },
  {
    name: "long-words",
    query: "preview=calm&chat=calm-long",
    first: longChat,
    act: async (page) => {
      const work = page.evaluate(() => window.calm.work("calm-long", 2400));
      // As dictation writes them: the whole draft again with every word.
      await page.evaluate(async () => {
        const box = document.querySelector('[data-testid="composer-input"]');
        const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
        for (let words = 1; words <= 24; words += 1) {
          set.call(box, "and the month after ".repeat(words));
          box.dispatchEvent(new Event("input", { bubbles: true }));
          await new Promise((done) => setTimeout(done, 90));
        }
      });
      await work;
    },
  },
  {
    name: "long-status",
    query: "preview=calm&chat=calm-long",
    first: longChat,
    act: async (page) => {
      for (const status of ["cancelling", "running", "cancelling", "running"]) {
        await page.evaluate((status) => window.calm.status("calm-long", status), status);
        await pause(page, 300);
      }
    },
  },
  {
    name: "long-joined",
    query: "preview=calm&chat=calm-long",
    first: longChat,
    act: async (page) => {
      for (let time = 0; time < 2; time += 1) {
        await page.evaluate(() => window.calm.lose("calm-long"));
        await pause(page, 600);
      }
    },
  },
  {
    name: "scroll",
    query: "preview=working-long",
    act: async (page) => {
      const box = await page.locator(".chat-transcript").boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let step = 0; step < 36; step += 1) {
        await page.mouse.wheel(0, step < 18 ? -240 : 240);
        await pause(page, 32);
      }
    },
  },
  {
    name: "browser",
    query: "preview=browser",
    act: async (page) => {
      const toggle = page.locator('[data-tour="browser"]').first();
      for (let time = 0; time < 2; time += 1) {
        await toggle.click();
        await pause(page, 480);
      }
    },
  },
  {
    name: "terminal",
    query: "preview=tour",
    first: openChat,
    act: async (page) => {
      const toggle = page.locator('[data-tour="terminal"]').first();
      for (let time = 0; time < 2; time += 1) {
        await toggle.click();
        await pause(page, 520);
      }
    },
  },
  {
    name: "tour",
    query: "preview=tour&offer",
    first: (page) => page.getByTestId("tour-offer").waitFor(),
    act: async (page) => {
      await page.getByRole("button", { name: "Take the tour" }).click();
      for (let stop = 0; stop < 4; stop += 1) {
        await page.locator('[data-testid="tour-card"][data-placed]').waitFor();
        await pause(page, 1100);
        if (stop < 3) await page.getByTestId("tour-next").click();
      }
    },
  },
  {
    name: "dashboard",
    query: "preview=tour",
    act: async (page) => {
      await page.locator('[data-tour="dashboard"]').first().click();
      await pause(page, 1000);
    },
  },
];

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/smooth");
const url = values.server ?? `http://127.0.0.1:${values.port}`;
const only = values.only.split(",").filter(Boolean);
const wanted = SCENES.filter((scene) => only.length === 0 || only.includes(scene.name));
if (wanted.length === 0) throw new Error(`No scene matches --only ${values.only}`);

/** The app as it ships, with the previews in it that the scenes show. */
async function serve() {
  const built = { outDir: resolve(out, "app"), emptyOutDir: true };
  await build({
    root: app,
    logLevel: "error",
    define: { "import.meta.env.DEV": "true" },
    build: built,
  });
  return preview({
    root: app,
    configFile: false,
    logLevel: "error",
    build: built,
    preview: { host: "127.0.0.1", port: Number(values.port), strictPort: true },
  });
}

/**
 * Runs in the page: keeps the time of every frame, and how long the page was kept by each long task,
 * until it is asked for them.
 */
const record = () => {
  const times = [];
  const tasks = [];
  let going = true;
  const tick = (time) => {
    times.push(time);
    if (going) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const keep = (list) => tasks.push(...list.map(({ duration }) => duration));
  const watch = new PerformanceObserver((list) => keep(list.getEntries()));
  watch.observe({ type: "longtask" });
  window.__smooth = () => {
    going = false;
    keep(watch.takeRecords());
    watch.disconnect();
    return { times, tasks };
  };
};

const round = (value) => Math.round(value * 10) / 10;
const at = (sorted, share) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

/** A window of its own, in which nothing has run yet. */
async function openWindow(browser) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: values.theme,
  });
  const page = await context.newPage();
  patience(page, 20000);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  return { context, page, cdp };
}

async function measure(browser, scene) {
  const gaps = [];
  let busy = 0;
  let longest = 0;
  let open = await openWindow(browser);
  try {
    // The first round only warms the engine up, at full speed. A cold scene has a new window for
    // every round after it, and waits until that has arrived.
    for (let turn = 0; turn <= Number(values.rounds); turn += 1) {
      if (scene.cold && turn > 0) {
        await open.context.close();
        open = await openWindow(browser);
      }
      const { page, cdp } = open;
      const cost = async () => {
        const { metrics } = await cdp.send("Performance.getMetrics");
        const by = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
        return by.TaskDuration * 1000;
      };
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await page.goto(`${url}/?${scene.query}`);
      await scene.first?.(page);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await pause(page, scene.cold ? 1600 : 700);
      if (turn > 0) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(values.slow) });
      const before = await cost();
      await page.evaluate(record);
      await scene.act(page);
      const { times, tasks } = await page.evaluate(() => window.__smooth());
      if (turn === 0) continue;
      busy += (await cost()) - before;
      longest = Math.max(longest, ...tasks);
      for (let i = 1; i < times.length; i += 1) gaps.push(times[i] - times[i - 1]);
    }
  } finally {
    await open.context.close();
  }
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    frames: gaps.length,
    onTime: round((100 * gaps.filter((gap) => gap <= ON_TIME).length) / Math.max(1, gaps.length)),
    p95: round(at(sorted, 0.95)),
    worst: round(sorted.at(-1) ?? 0),
    task: Math.round(longest),
    long: gaps.filter((gap) => gap > LONG).length,
    busy: Math.round(busy / Number(values.rounds)),
  };
}

const server = values.server ? null : await serve();
try {
  const found = {};
  const queue = [...wanted];
  await Promise.all(
    Array.from({ length: Number(values.lanes) }, async () => {
      const browser = await chromium.launch();
      try {
        for (let scene = queue.shift(); scene; scene = queue.shift()) {
          found[scene.name] = await measure(browser, scene);
          console.log(scene.name.padEnd(12), JSON.stringify(found[scene.name]));
        }
      } finally {
        await browser.close();
      }
    }),
  );
  const result = Object.fromEntries(wanted.map(({ name }) => [name, found[name]]));
  await mkdir(out, { recursive: true });
  await writeFile(resolve(out, `${values.label}.json`), `${JSON.stringify(result, null, 2)}\n`);
  if (values.against) {
    const before = JSON.parse(await readFile(resolve(out, `${values.against}.json`), "utf8"));
    const slower = [];
    const heads = ["on time %", "95th ms", "worst ms", "longest task", "long frames", "busy ms"];
    console.log(`\n${"".padEnd(12)}${heads.map((head) => head.padEnd(16)).join("")}`);
    for (const [name, now] of Object.entries(result)) {
      const then = before[name];
      if (!then) continue;
      const pair = (key) => `${then[key] ?? "?"} > ${now[key]}`.padEnd(16);
      const parts = ["onTime", "p95", "worst", "task", "long", "busy"].map(pair).join("");
      console.log(`${name.padEnd(12)}${parts}`);
      if (now.onTime < then.onTime - 4 && now.busy > then.busy * 1.15) slower.push(name);
    }
    if (slower.length > 0) {
      console.error(`Slower than ${values.against}: ${slower.join(", ")}`);
      process.exitCode = 1;
    }
  }
  const kept = Object.entries(result).filter(([, { task }]) => task > AT_MOST);
  if (kept.length > 0)
    console.log(
      `Kept the page for more than ${AT_MOST} ms: ${kept.map(([name, { task }]) => `${name} ${task}`).join(", ")}`,
    );
} finally {
  await server?.close();
}
